// Exercise the real DSH client. Only the disposable model fixture drops app-check
// responses, after the synthetic provider has accepted the employee's grant.
import assert from 'node:assert/strict'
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
import {appendFileSync,existsSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
const forward=globalThis.fetch
const file=${JSON.stringify(file)},fault=${JSON.stringify(fault)}
globalThis.fetch=async (url,options)=>{
  if(String(url).endsWith('/app-index')){
    while(existsSync(file+'.pause-index')&&!options.signal.aborted)
      await new Promise(resolve=>setTimeout(resolve,25))
    const result=await forward(url,options)
    if(result.ok)appendFileSync(file+'.polls',Date.now()+'\n')
    return result
  }
  if(String(url).endsWith('/app-check')&&existsSync(fault)&&existsSync(file+'.connections')){
    const [mode,after]=readFileSync(fault,'utf8').split(':')
    if(readFileSync(file+'.connections','utf8').trim().split('\n').length>=Number(after)){
      if(mode==='written'&&!readFileSync(file+'.calls','utf8').endsWith('update\n'))return forward(url,options)
      if(mode==='outage'&&!existsSync(file+'.failures')){
        await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}))
        appendFileSync(file+'.failures',options.signal.reason.name+'\n')
        options.signal.throwIfAborted()
      }
      const status=mode==='deny'?403:503
      appendFileSync(file+'.failures',status+'\n')
      if(mode==='once'||mode==='written'||mode==='race')unlinkSync(fault)
      if(mode==='race')writeFileSync(file+'.missed',String(Date.now()))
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
    const {publish,grant,synced,list,admin}=lifecycle(lab)
    const row=()=>lab.row(user.name)
    const original=await row(),cid=original.container_id
    const exec=(...args)=>docker(['exec',cid,...args])
    const fail=mode=>exec('node','-e',"require('node:fs').writeFileSync(process.argv[1],process.argv[2])",fault,mode)
    const observedPoll=async ms=>{
      const due=Number(await exec('node','-p','Date.now()'))+ms
      await until(async()=>Number(await exec('tail','-1',file+'.polls'))>=due,'Missing successful catalog poll',15000)
    }
    const version=async revision=>{
      await publish({...sample,skill:'MINUTES-V'+revision+' 更新说明。'})
      await synced(user.name,sample.id,revision)
    }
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
    await ask(page,'FIRST','APP32-FIRST TestA v1')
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
    await ask(page,'RESTORED','APP32-RESTORED TestA v1')
    await ask(page,'WRITE','WRITE APPLIED')
    assert.equal(await current(),sessionId)
    assert.equal(await mock.count('calls'),4)
    assert.equal(await mock.count('exchanges'),0)
    assert.equal(await mock.count('connections'),1)
    console.log('Wake, timeout and 503, concurrent Shell/venv/npm, automatic recovery and single execution passed')

    await fail('written:1')
    await ask(page,'ONCE','WRITE CONFIRMED SEND BLOCKED')
    await observedPoll(3500)
    assert.equal(await exec('cat',file+'.calls'),'notes\nupdate\nsend\ndelete\nupdate')
    assert.equal(await mock.count('lists'),1)
    console.log('A 503 on the next call blocked the send and preserved the original write result without replay')

    // Let a genuine list_changed notification get ahead of the 3 s retry,
    // then keep its response pending until the retry is in DSH's syncChain.
    await exec('touch',file+'.notify',file+'.pause')
    await fail('race:2')
    await version(2)
    await until(()=>exec('test','-f',file+'.listing').then(()=>true,()=>false),'Missing native list change')
    const elapsed=Number(await exec('cat',file+'.listing'))-Number(await exec('cat',file+'.missed'))
    assert(elapsed>=0&&elapsed<3000,'Native change must precede the retry')
    await observedPoll(3500)
    await exec('unlink',file+'.pause')
    await observedPoll(500)
    assert.equal(await mock.count('lists'),2,'Automatic retry repeated native discovery')
    console.log('Native notification won the race and cancelled the queued automatic refresh')

    const prior=await mock.count('failures')
    await fail('deny:3')
    await version(3)
    await until(async()=>await mock.count('failures')>prior,'Missing explicit refusal')
    await observedPoll(3500)
    assert.equal(await mock.count('failures'),prior+1)
    assert.equal(await mock.count('lists'),2)
    console.log('Explicit 403 stopped retries while the catalog remained unchanged')

    // Exercise real admin actions between two polls, without a new package.
    const toggle=async action=>{
      const app=(await list()).apps.find(a=>a.id===sample.id)
      await admin({action,id:app.id,publication:app.publication})
    }
    await exec('touch',file+'.pause-index')
    try {
      await toggle('disable')
      await exec('unlink',fault)
      await toggle('enable')
    } finally {await exec('unlink',file+'.pause-index')}
    await synced(user.name,sample.id,3)
    await until(async()=>await mock.count('lists')===3,'Missing same-version rediscovery',14000)
    await ask(page,'REGRANT','APP32-REGRANT TestA v3')
    assert.equal(await mock.count('connections'),3)
    assert.equal(await mock.count('exchanges'),0)
    console.log('Re-enabled the same revision between polls without reconnecting or authorizing again')

    const beforeLogout=await mock.count('failures')
    await fail('hold:4')
    await version(4)
    await until(async()=>await mock.count('failures')>beforeLogout,'Missing pending discovery before logout')
    await click(page,'应用')
    await click(page,'打开 项目纪要')
    const account=page.locator('[data-connector-account-key="mcp:workthink-minutes"]')
    await click(account,'退出登录')
    await click(page.getByRole('dialog'),'退出登录')
    await account.getByRole('button',{name:'连接',exact:true}).waitFor()
    await exec('unlink',fault)
    await observedPoll(3500)
    assert.equal(await mock.count('lists'),3)
    assert.equal(await mock.count('exchanges'),0)
    await mock.connect(user,page)
    await until(async()=>await mock.count('lists')===4,'No tools on new connection')
    await resume()
    await ask(page,'RELOGIN','APP32-RELOGIN TestA v4')
    assert.equal(await current(),sessionId)
    assert.equal(await mock.count('connections'),5)
    console.log('Sign-out discarded pending work and the employee reconnected once in the original session')

    const failures=await mock.count('failures')
    await fail('hold:6')
    await version(5)
    await until(async()=>await mock.count('failures')>failures,'No pending discovery before withdrawal')
    await grant(sample.id,{kind:'all'},false)
    await exec('unlink',fault)
    await observedPoll(3500)
    await ask(page,'REVOKED','REVOKED DENIED')
    assert.equal(await mock.count('lists'),4)
    assert.equal(await mock.count('calls'),7)
    console.log('Withdrawal during pending discovery did not reactivate the server or replay business calls')
  } finally {await browser.close()}
})
