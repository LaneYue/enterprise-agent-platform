// Personal ownership and failure recovery. All workspaces and upstreams are synthetic.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { appRequest } from '../../apps/platform/src/apps.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { sample,notion,fixture,ask,lifecycle } from './distribution-fixture.mjs'

const output='output/playwright/app-recovery/'
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
const home='/home/workthink/.workthink'
await mkdir(output,{recursive:true})
await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const {cfg,pool}=lab
  assert.match(cfg.project,/^wt-qa[a-f0-9]{18}$/)
  const {publish,grant,synced,list,admin}=lifecycle(lab)
  let page
  try {
    const user=await employee(browser,lab,'recover-32')
    const row=()=>lab.row(user.name)
    const original=await row()
    let cid=original.container_id
    const exec=(...args)=>docker(['exec',cid,...args])
    const file=name=>exec('cat',home+'/'+name)
    const snapshot=async id=>JSON.parse(await file('managed-apps/'+id+'.json'))
    const all={kind:'all'}
    page=await user.open()
    await click(page,'应用')
    await click(page,'安装 Notion')
    const toggle=()=>page.getByRole('switch',{name:'Notion',exact:true})
    await toggle().waitFor()
    const before=await file('profiles/web/workthink-apps/package.json')
    await page.close()
    await installAdapter(lab,original,'apps')
    // The selected official package and personal OAuth remain owned by DSH.
    await exec('node','-e',"require('node:fs').appendFileSync(process.env.WORKTHINK_HOME+'/profiles/web/workthink-local.yml',process.argv[1])",
      '\n- id: notion\n  config:\n    toolLoading: eager\n    url: '+notion.endpoint+'\n')
    await restartConfiguredWorkspace(cfg,pool,original)
    const personal=await fixture(cid,notion,'TestA')
    page=await user.open()
    await click(page,'应用')
    await click(page,'打开 Notion')
    await personal.connect(user,page)
    await click(page,'返回 应用')
    await publish(notion)
    await grant('notion',all)
    await synced(user.name,'notion',1)
    assert.equal(await toggle().count(),1)
    await grant('notion',all,false)
    await until(async()=>!(await snapshot('notion').catch(()=>null)),'Managed selection not removed')
    assert.equal(before,await file('profiles/web/workthink-apps/package.json'))
    assert.equal(await toggle().getAttribute('aria-checked'),'true')
    const mock=await fixture(cid,sample,'TestA')
    await publish(sample)
    await grant('minutes',all)
    await synced(user.name,'minutes',1)
    await click(page,'打开 项目纪要')
    await mock.connect(user,page)
    const v1=await snapshot('minutes')
    // Fail just the application index in this throwaway database. The native
    // connection must still work, without an install or fresh login.
    const managed=page.locator('[data-connector-account-key="mcp:workthink-minutes"]')
    await pool.query('REVOKE SELECT ON app_targets FROM wt_web')
    try {
      await managed.waitFor({state:'detached'})
      assert.deepEqual(await snapshot('minutes'),v1)
      await page.getByText('新会话',{exact:true}).last().click()
      await ask(page,'OWN','APP32-OWN TestA v0')
      await ask(page,'BLOCK','APP32-BLOCK DENIED')
      assert.equal(await personal.count('exchanges'),1)
      assert.equal(await mock.count('calls'),0)
      console.log('Original personal app still works after withdrawal and during a managed catalog outage')
    } finally {await pool.query('GRANT SELECT ON app_targets TO wt_web')}
    await click(page,'应用')
    await click(page,'打开 项目纪要')
    await page.locator('[data-connector-account-key="mcp:workthink-minutes"][data-connector-account="connected"]').waitFor()
    assert.deepEqual(await snapshot('minutes'),v1)
    assert.equal(await mock.count('exchanges'),1)
    console.log('Managed app recovered automatically from the same snapshot without a new exchange')
    await exec('node','-e',"require('node:fs').writeFileSync(process.argv[1],'// damaged synthetic copy')",home+'/managed-apps/'+v1.ref+'/index.js')
    await until(async()=>(await snapshot('minutes')).ref!==v1.ref,'Corrupt installed app not repaired')
    await page.getByText('合成纪要',{exact:true}).first().click()
    await ask(page,'HEALED','APP32-HEALED TestA v1')
    assert.equal(await mock.count('exchanges'),1)
    await page.close()
    const old=await row()
    await docker(['stop','--time','10',cid])
    await until(async()=>(await row()).state==='stopped','Container did not stop')
    await docker(['rm',cid])
    await publish({...sample,skill:'MINUTES-V2 新版纪要。'})
    const {rows:[saved]}=await pool.query("SELECT archive FROM app_releases WHERE app_id='minutes' AND revision=2")
    await pool.query("UPDATE app_releases SET archive=substring(archive FOR 20) WHERE app_id='minutes' AND revision=2")
    const rebuilt=await user.wake()
    cid=rebuilt.container_id
    assert.notEqual(cid,old.container_id)
    assert.equal(rebuilt.volume_id,old.volume_id)
    await assert.rejects(appRequest(pool,old,'app-check',{id:'minutes',revision:1}),{status:403})
    const restored=await fixture(cid,sample,'TestA')
    await fixture(cid,notion,'TestA')
    const status=async()=>(await list()).deliveries.find(d=>d.id==='minutes')
    await until(async()=>(await status())?.failure==='integrity','Damaged download was not refused')
    assert.equal((await status()).applied,1)
    page=await user.open()
    await page.getByText('合成纪要',{exact:true}).first().click()
    await ask(page,'PRIOR','APP32-PRIOR TestA v1')
    await pool.query("UPDATE app_releases SET archive=$1 WHERE app_id='minutes' AND revision=2",[saved.archive])
    await synced(user.name,'minutes',2)
    await ask(page,'WAKE','APP32-WAKE TestA v2')
    assert.equal(await restored.count('exchanges'),0)
    await page.screenshot({path:output+'restored.png'})
    const changed={...sample,endpoint:'http://127.0.0.1:18497/mcp',skill:'MINUTES-V3 更新授权服务。'}
    const replacement=await fixture(cid,changed,'TestB')
    await publish(changed)
    await assert.rejects(appRequest(pool,rebuilt,'app-check',{id:'minutes',revision:2}),{status:403})
    await synced(user.name,'minutes',3)
    await click(page,'应用')
    await click(page,'打开 项目纪要')
    const account=page.locator('[data-connector-account-key="mcp:workthink-minutes"]')
    await account.getByRole('button',{name:'连接',exact:true}).waitFor()
    assert.equal(await replacement.count('exchanges'),0)
    assert.equal(await replacement.count('calls'),0)
    await replacement.connect(user,page)
    await page.getByText('合成纪要',{exact:true}).first().click()
    await ask(page,'CHANGED','APP32-CHANGED TestB v3')
    assert.equal(await replacement.count('calls'),1)
    console.log('Changed endpoint required a new grant and refused old configuration')
    await click(page,'应用')
    await click(page,'打开 项目纪要')
    await click(account,'退出登录')
    await click(page.getByRole('dialog'),'退出登录')
    await account.getByRole('button',{name:'连接',exact:true}).waitFor()
    assert.equal((await status()).status,'synced')
    await publish({...changed,skill:'MINUTES-V4 更新说明。'})
    await synced(user.name,'minutes',4)
    await account.getByRole('button',{name:'连接',exact:true}).waitFor()
    assert.equal(await replacement.count('exchanges'),1)
    assert.equal(await replacement.count('calls'),1)
    console.log('Employee sign-out survived a compatible release without a new exchange or business request')
    const app=(await list()).apps.find(a=>a.id==='minutes')
    await admin({action:'disable',id:app.id,publication:app.publication})
    await assert.rejects(appRequest(pool,rebuilt,'app-check',{id:'minutes',revision:4}),{status:403})
    await until(async()=>!(await snapshot('minutes').catch(()=>null)),'Managed package not removed')
    assert.equal(before,await file('profiles/web/workthink-apps/package.json'))
    console.log('Damaged local object, cold rebuild with truncated update, prior release, repair and withdrawal passed')
  } catch(error) {
    if(page&&!page.isClosed())await page.screenshot({path:output+'error.png'}).catch(()=>{})
    throw error
  } finally {await browser.close()}
})
