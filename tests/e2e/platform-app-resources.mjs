// Keep the old DSH provider registered while the real gateway sees a withdrawal.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { rpc } from './mcp-fixture.mjs'
import { installAdapter } from './offline-model.mjs'
import { sample,fixture,ask,lifecycle } from './distribution-fixture.mjs'

const file='/tmp/'+sample.id+'-'+new URL(sample.endpoint).port+'.py'
const observe=String.raw`
import {appendFileSync,existsSync,writeFileSync} from 'node:fs'
const forward=globalThis.fetch,file=${JSON.stringify(file)}
globalThis.fetch=async (url,options)=>{
  if(String(url).endsWith('/app-check')&&existsSync(file+'.observe')) {
    const response=existsSync(file+'.outage')?new Response(null,{status:503}):await forward(url,options)
    appendFileSync(file+'.checks',response.status+'\n')
    return response
  }
  const response=await forward(url,options)
  if(String(url).endsWith('/app-index')&&existsSync(file+'.pause-index')) {
    const index=await response.json()
    writeFileSync(file+'.paused','1')
    while(existsSync(file+'.pause-index'))await new Promise(resolve=>setTimeout(resolve,25))
    return Response.json(index)
  }
  return response
}
`
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
await withLab(async lab=>{
  assert.match(lab.cfg.project,/^wt-qa[a-f0-9]{18}$/)
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const user=await employee(browser,lab,'resources-32')
    const {publish,grant,synced}=lifecycle(lab)
    const row=await lab.row(user.name),cid=row.container_id
    const exec=(...args)=>docker(['exec',cid,...args])
    const mark=suffix=>exec('touch',file+suffix)
    const clear=suffix=>exec('unlink',file+suffix)
    await installAdapter(lab,row,'apps')
    await docker(['exec','-i',cid,'node','-e',
      "const fs=require('node:fs');fs.appendFileSync(process.env.WORKTHINK_HOME+'/profiles/web/node_modules/workthink-qa-model/index.js',fs.readFileSync(0))"],
      {input:observe})
    await restartConfiguredWorkspace(lab.cfg,lab.pool,row)
    const mock=await fixture(cid,sample,'TestA')
    const page=await user.open()
    await ask(page,'BLOCK','APP32-BLOCK DENIED')
    const sessionId=(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
    await click(page,'应用')
    await publish(sample)
    await grant(sample.id,{kind:'all'})
    await synced(user.name,sample.id,1)
    await click(page,'打开 项目纪要')
    await mock.connect(user,page)
    await until(async()=>await mock.count('lists')===1,'Missing initial tool discovery')
    await page.getByText('合成纪要',{exact:true}).first().click()
    await mark('.observe')
    await ask(page,'RES-OPEN','RES-OPEN TestA')
    assert.equal(await exec('cat',file+'.resources'),'resources/read\nresources/list\nresources/templates/list')
    const checks=await mock.count('checks')
    console.log('Authorized resource requests',await mock.count('resources'),'checks',checks)
    assert.equal(checks,6)

    const interrupt=async (phase,change)=>{
      const count=await mock.count('resources')
      await mark('.hold-read')
      const changeDuringRead=async()=>{
        try {
          await until(async()=>await mock.count('resources')===count+1,'Read did not reach the provider',15000)
          await change()
        } finally {await clear('.hold-read')}
      }
      await Promise.all([ask(page,'RES-'+phase,'RES-'+phase+' DENIED'),changeDuringRead()])
      assert.equal(await mock.count('resources'),count+1)
    }
    await interrupt('OUTAGE',()=>mark('.outage'))
    await clear('.outage')
    await ask(page,'RES-RECOVER','RES-RECOVER TestA')
    assert.equal(await mock.count('resources'),7)
    console.log('Post-read 503 withheld the content, both lists were blocked, manual retry succeeded once')

    await mark('.pause-index')
    try {
      await until(async()=>await mock.count('paused')===1,'Missing catalog barrier')
      await rpc(page,'schedule/create',{request:{title:'合成资源检查',prompt:'APP32-RES-SCHEDULE',
        timing:{kind:'after',after_seconds:25},target:{kind:'session',sessionId}}})
      await until(async()=>(await lab.row(user.name)).automation_key,'Task not persisted')
      await interrupt('WITHDRAW',()=>grant(sample.id,{kind:'all'},false))
      await ask(page,'RES-OLD','RES-OLD DENIED')
      await page.getByText('RES-SCHEDULE DENIED',{exact:true}).first().waitFor({timeout:60000})
      assert.equal(await mock.count('resources'),8)
      assert.equal(await mock.count('connections'),1)
      assert.equal(await mock.count('exchanges'),1)
      const statuses=(await exec('cat',file+'.checks')).split('\n').map(Number)
      const allowed=[200,200,200,200,200,200],blocked=[403,403,403]
      // The first read passes its pre-check before each interruption.
      assert.deepEqual(statuses,[...allowed,200,503,503,503,...allowed,200,...blocked,...blocked,...blocked])
      console.log('Withdrawal withheld the in-flight read. Old session and scheduled task made no further resource requests')
    } finally {await clear('.pause-index')}
  } finally {await browser.close()}
})
