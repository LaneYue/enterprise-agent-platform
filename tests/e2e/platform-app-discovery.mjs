// Exercise the real DSH client. Only the disposable model fixture drops app-check
// responses, after the synthetic provider has accepted the employee's grant.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { onlyRuntime } from '../../apps/scheduler/src/idle.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { rpc } from './mcp-fixture.mjs'
import { installAdapter } from './offline-model.mjs'
import { wheel } from './fixtures.mjs'
import { sample,fixture,ask,lifecycle } from './distribution-fixture.mjs'

const file='/tmp/'+sample.id+'-'+new URL(sample.endpoint).port+'.py'
const fault='/home/workthink/.workthink/qa-discovery'
const simulate=String.raw`
import {appendFileSync,existsSync,readFileSync,unlinkSync} from 'node:fs'
const forward=globalThis.fetch
const file=${JSON.stringify(file)},fault=${JSON.stringify(fault)}
globalThis.fetch=async (url,options)=>{
  if(String(url).endsWith('/app-check')&&existsSync(fault)&&existsSync(file+'.connections')){
    const [mode,after]=readFileSync(fault,'utf8').split(':')
    if(readFileSync(file+'.connections','utf8').trim().split('\n').length>=Number(after)){
      if(mode==='outage'&&!existsSync(file+'.failures')){
        await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}))
        appendFileSync(file+'.failures',options.signal.reason.name+'\n')
        options.signal.throwIfAborted()
      }
      const status=mode==='deny'?403:503
      appendFileSync(file+'.failures',status+'\n')
      if(mode==='once')unlinkSync(fault)
      return new Response(null,{status})
    }
  }
  return forward(url,options)
}
`
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
await withLab(async lab=>{
  assert.match(lab.cfg.project,/^wt-qa[a-f0-9]{18}$/)
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const user=await employee(browser,lab,'discovery-32')
    const {publish,grant,synced}=lifecycle(lab)
    const row=()=>lab.row(user.name)
    const original=await row(),cid=original.container_id
    const exec=(...args)=>docker(['exec',cid,...args])
    const fail=mode=>exec('node','-e',"require('node:fs').writeFileSync(process.argv[1],process.argv[2])",fault,mode)
    await installAdapter(lab,original,'apps')
    await docker(['exec','-i',cid,'node','-e',
      "const fs=require('node:fs');fs.appendFileSync(process.env.WORKTHINK_HOME+'/profiles/web/node_modules/workthink-qa-model/index.js',fs.readFileSync(0))"],
      {input:simulate})
    await restartConfiguredWorkspace(lab.cfg,lab.pool,original)
    let mock=await fixture(cid,sample,'TestA')
    let page=await user.open()
    const stamp=await page.evaluate(()=>performance.timeOrigin)
    await ask(page,'BLOCK','APP32-BLOCK DENIED')
    const current=async()=>(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
    const sessionId=await current()
    const resume=()=>page.getByText('合成纪要',{exact:true}).first().click()
    await click(page,'应用')
    await publish(sample)
    await grant(sample.id,{kind:'all'})
    await synced(user.name,sample.id,1)
    await fail('once:1')
    await click(page,'打开 项目纪要')
    await mock.connect(user,page)
    await until(async()=>await mock.count('lists')===1,'Missing automatic discovery after 503',15000)
    assert.equal(await mock.count('failures'),1)
    assert.equal(await mock.count('connections'),1)
    assert.equal(await mock.count('calls'),0)
    await resume()
    await ask(page,'PRIOR','APP32-PRIOR TestA v1')
    assert.equal(await current(),sessionId)
    assert.equal(await mock.count('calls'),1)
    assert.equal(await mock.count('exchanges'),1)
    assert.equal(await page.evaluate(()=>performance.timeOrigin),stamp)
    console.log('Single 503 recovered in the original session with one OAuth exchange and one connection')

    // Let the real scheduler sleep the workspace. Its idle check requires
    // the synthetic Python server to exit too. /tmp counters start fresh on wake.
    await page.close()
    await fail('outage:1')
    await exec('touch',file+'.stop')
    // A live child or one last busy pulse would reset the simulated idle interval.
    await until(async()=>onlyRuntime(await docker(['top',cid,'-eo','pid,comm'])),'Provider did not exit')
    const last=(await row()).pulse_at
    await until(async()=>{
      const r=await row()
      return r.pulse_at>last&&!r.runtime_busy&&!r.archive_pending&&r.last_active_at<r.pulse_at
    },'No fresh idle heartbeat')
    await lab.pool.query("UPDATE workspaces SET last_active_at=now()-interval '36 hours' WHERE id=$1",[original.id])
    await until(async()=>{const r=await row();return r.state==='stopped'&&!r.sleep_until},'Workspace did not sleep',52000)
    const awake=await user.wake()
    assert.equal(awake.volume_id,original.volume_id)
    assert.equal(awake.container_id,cid)
    mock=await fixture(cid,sample,'TestA')
    await synced(user.name,sample.id,1)
    await until(async()=>await mock.count('failures')>=2,'Expected retry after wake',24000)
    assert.match(await exec('cat',file+'.failures'),/^TimeoutError\n503/)
    page=await user.open()
    await resume()
    await exec('node','-e',"require('node:fs').writeFileSync('/tmp/wt_probe-1.0-py3-none-any.whl',Buffer.from(process.argv[1],'base64'))",wheel('1.0'))
    await exec('touch','/tmp/qa32-next')
    await ask(page,'BUSY','项目合计 100')
    assert.equal(await mock.count('lists'),0)
    await exec('unlink',fault)
    await until(async()=>await mock.count('lists')===1,'Discovery did not resume after outage',42000)
    assert.equal(await mock.count('calls'),0)
    await ask(page,'WAKE','APP32-WAKE TestA v1')
    await ask(page,'WRITE','WRITE APPLIED')
    assert.equal(await current(),sessionId)
    assert.equal(await mock.count('calls'),4)
    assert.equal(await mock.count('exchanges'),0)
    assert.equal(await mock.count('connections'),1)
    console.log('Wake, timeout and 503, concurrent Shell/venv/npm, automatic recovery and single execution passed')

    // Simulate the gap between an explicit refusal and the next catalog change.
    // Even with an unchanged catalog the rejected connection must stop retrying.
    const prior=await mock.count('failures')
    await fail('deny:2')
    await publish({...sample,skill:'MINUTES-V2 更新说明。'})
    await synced(user.name,sample.id,2)
    await until(async()=>await mock.count('failures')>prior,'Missing explicit refusal')
    await delay(7000)
    assert.equal(await mock.count('failures'),prior+1)
    assert.equal(await mock.count('lists'),1)
    console.log('Explicit 403 stopped retries while the catalog remained unchanged')

    const failures=await mock.count('failures')
    await fail('hold:3')
    await publish({...sample,skill:'MINUTES-V3 更新说明。'})
    await synced(user.name,sample.id,3)
    await until(async()=>await mock.count('failures')>failures,'No pending discovery before withdrawal')
    await grant(sample.id,{kind:'all'},false)
    await exec('unlink',fault)
    await delay(7000)
    await ask(page,'REVOKED','REVOKED DENIED')
    assert.equal(await mock.count('lists'),1)
    assert.equal(await mock.count('calls'),4)
    console.log('Withdrawal during pending discovery did not reactivate the server or replay business calls')
  } finally {await browser.close()}
})
