import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { unzipSync,strFromU8 } from 'fflate'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { setEnabled } from '../../apps/scheduler/src/cli.mjs'
import { wakeScheduled } from '../../apps/scheduler/src/automation.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'

const folder='output/playwright/automation'
await mkdir(folder,{recursive:true})
const fake=await readFile(new URL('automation-adapter.mjs',import.meta.url),'utf8')
const setup=[
  "import {mkdirSync,writeFileSync,appendFileSync} from 'node:fs'",
  "const dir=process.env.WORKTHINK_HOME+'/profiles/web'",
  "const mock=dir+'/node_modules/workthink-plan-test'",
  "mkdirSync(mock,{recursive:true})",
  "writeFileSync(mock+'/package.json',JSON.stringify({name:'workthink-plan-test',type:'module',exports:'./index.js'}))",
  "writeFileSync(mock+'/index.js',"+JSON.stringify(fake)+")",
  "appendFileSync(dir+'/workthink-local.yml',"+JSON.stringify([
    '- id: agent-default-model','  config:','    provider: test-plan','    model: local',
    '- insert:','    - id: plan-test','      name: workthink-plan-test','',
  ].join('\n'))+')',
].join('\n')

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const user=await employee(browser,lab,'internal-plan')
  const first=await row(user.name)
  const current=()=>row(user.name)
  let page
  try {
    await docker(['exec','-i',first.container_id,'node','--input-type=module'],{input:setup})
    await restartConfiguredWorkspace(cfg,pool,first)
    page=await user.open()
    const click=name=>page.getByRole('button',{name,exact:true}).click({timeout:9000})
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText('请安排一次合成报表核对。')
    await click('发送消息')
    const before=await until(async()=>{const r=await current();return r.automation_key&&r},'Missing schedule heartbeat',24000)
    assert.match(before.automation_key,/^[0-9a-f]{64}$/)
    console.log('Native schedule metadata received. No title or instruction stored in platform routing')
    await page.getByText('自动化任务',{exact:true}).first().click()
    await page.getByText('核对分区汇总',{exact:true}).first().click({timeout:8000})
    await click('暂停任务')
    await until(async()=>!(await current()).automation_key,'Pause did not remove the upcoming trigger',10000)
    await click('恢复任务')
    await until(async()=>(await current()).automation_key===before.automation_key,'Resume did not reinstate the occurrence',10000)
    await page.screenshot({path:folder+'/native.png'})
    await page.close()
    console.log('Paused and resumed in native UI. Browser closed')
    await until(async()=>!(await current()).runtime_busy,'Native task setup did not become idle',10000)
    await pool.query("UPDATE workspaces SET last_active_at=now()-interval '36 hours' WHERE id=$1",[before.id])
    await until(async()=>{const r=await current();return r.state==='stopped'&&!r.sleep_until},'Did not sleep before trigger',48000)
    console.log('Idle workspace stopped before the test occurrence')
    await until(async()=>{const r=await current();return r.state==='ready'&&r.generation>before.generation},'No background wake',140000)
    const after=await current()
    assert.equal(after.generation,before.generation+1)
    assert.equal(after.volume_id,before.volume_id)
    assert.equal(after.last_wake_key,before.automation_key)
    assert.equal(after.container_id,before.container_id)
    console.log('Scheduled wake reached ready, seconds before due',Math.round((before.automation_at-Date.now())/1000))
    const results=()=>pool.query("SELECT name,bytes,created_at FROM file_versions WHERE kind='result' AND owner_id=$1",[first.owner_id])
    await until(async()=>(await results()).rowCount,'No automatic delivery without an open browser',125000)
    const {rows:deliveries}=await results()
    assert.equal(deliveries.length,1)
    assert.equal(deliveries[0].name,'定时报表.xlsx')
    assert(deliveries[0].created_at>=before.automation_at)
    const archive=unzipSync(deliveries[0].bytes)
    assert(strFromU8(archive['xl/worksheets/sheet1.xml']).includes('<v>34.19</v>'))
    assert.equal((await pool.query("SELECT count(*)::int n FROM activity WHERE kind='scheduled_wake'")).rows[0].n,1)
    await until(async()=>!(await current()).automation_key,'Ended occurrence was not cleared')
    page=await user.open()
    await click('文件记录')
    await page.getByText('定时报表.xlsx',{exact:true}).first().waitFor()
    await page.screenshot({path:folder+'/result.png'})
    await page.close()
    await setEnabled(pool,user.name,false)
    await until(async()=>(await current()).state==='stopped','Disabled workspace did not stop')
    await pool.query('UPDATE workspaces SET automation_at=now(),automation_key=$2 WHERE id=$1',[first.id,'0'.repeat(64)])
    assert.equal(await wakeScheduled(pool),0)
    assert.equal((await current()).state,'stopped')
    assert.equal((await pool.query('SELECT count(*)::int n FROM model_usage')).rows[0].n,0)
    console.log('Native delivery verified once with net 34.19. Disabled account could not wake')
  } catch(error) {
    if (page && !page.isClosed()) {
      await page.screenshot({path:folder+'/failure.png'}).catch(()=>{})
      console.error((await page.locator('body').innerText()).slice(-500))
    }
    console.log((await pool.query('SELECT state,generation,runtime_busy,automation_at,pulse_at,failure FROM workspaces')).rows)
    throw error
  } finally {await browser.close()}
})
