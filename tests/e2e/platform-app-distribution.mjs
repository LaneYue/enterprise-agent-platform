import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { unzipSync,strFromU8 } from 'fflate'
import { appRequest } from '../../apps/platform/src/apps.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { setEnabled } from '../../apps/scheduler/src/cli.mjs'
import { wheel } from './fixtures.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { rpc } from './mcp-fixture.mjs'
import { sample,notion,fixture,ask,lifecycle } from './distribution-fixture.mjs'

const output='output/playwright/app-distribution/'
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const click=(page,name)=>button(page,name).click()
const shot=(page,name)=>page.screenshot({path:output+name+'.png',animations:'disabled'})

async function sheet(page,owner,due) {
  await ask(page,'MINUTES','已交付 '+owner+' '+due)
  const link=page.getByRole('link',{name:'下载文件',exact:true}).first()
  const [file]=await Promise.all([page.waitForEvent('download'),link.click()])
  const path=output+owner+'.xlsx'
  await file.saveAs(path)
  const xml=strFromU8(unzipSync(await readFile(path))['xl/worksheets/sheet1.xml'])
  const rows=await page.evaluate(source=>{
    const doc=new DOMParser().parseFromString(source,'application/xml')
    return [...doc.querySelectorAll('row')].map(r=>[...r.querySelectorAll('c')].map(c=>c.textContent))
  },xml)
  assert.deepEqual(rows,[['事项','负责人','截止日期'],['核对项目纪要',owner,due]])
  await shot(page,owner)
}

async function scenario(lab,browser) {
  const {cfg,pool,row}=lab
  const {grant,groups,publish,synced,list}=lifecycle(lab)
  const a=await employee(browser,lab,'app-a')
  const one={kind:'person',id:a.name}
  const all={kind:'all',id:''}
  const entry=await row(a.name)
  await installAdapter(lab,entry,'apps')
  await restartConfiguredWorkspace(cfg,pool,entry)
  const personal=await fixture(entry.container_id,sample,'TestA')
  const native=await fixture(entry.container_id,notion,'TestA')
  const page=await a.open()
  page.on('pageerror',e=>console.log('Employee page',e.message.slice(0,140)))
  const stamp=await page.evaluate(()=>performance.timeOrigin)
  await click(page,'应用')
  await page.getByText('自定义 MCP 服务器',{exact:true}).waitFor()
  assert.equal(await page.locator('[data-connector]').count(),0)
  assert.equal(await publish(sample),1)
  await grant('minutes',one)
  await grant('minutes',all)
  const b=await employee(browser,lab,'app-b',{start:false})
  assert.equal((await list()).deliveries.find(t=>t.login===b.name).status,'pending')
  console.log('New employee inherited the existing all-staff distribution before first wake')
  await synced(a.name,'minutes',1)
  await page.getByText('项目纪要',{exact:true}).waitFor()
  await click(page,'打开 项目纪要')
  const account=page.locator('[data-connector-account-key="mcp:workthink-minutes"]')
  await button(account,'连接').waitFor()
  assert.equal(await account.count(),1)
  await click(page,'返回 应用')
  assert.equal((await groups({action:'person',login:a.name})).grants.filter(r=>r.kind==='app').length,2)
  await grant('minutes',one,false)
  await synced(a.name,'minutes',1)
  assert.equal(await publish(notion),1)
  await grant('notion',one)
  await synced(a.name,'notion',1)
  await shot(page,'01-ready')
  await click(page,'打开 Notion')
  const official=page.locator('[data-connector-account-key="mcp:notion"]')
  await official.waitFor()
  assert.equal(await page.evaluate(()=>performance.timeOrigin),stamp)
  await shot(page,'02-notion')
  await native.connect(a,page)
  await click(page,'返回 应用')
  await click(page,'打开 项目纪要')
  await personal.connect(a,page)
  await page.getByText('新会话',{exact:true}).last().click()
  await sheet(page,'TestA','2026-12-27')
  await ask(page,'WRITE','WRITE APPLIED')
  await ask(page,'NOTION','APP32-NOTION TestA v0')
  await ask(page,'RES-OFFICIAL','RES-OFFICIAL TestA')
  assert.equal(await native.count('resources'),3)
  assert.equal(await personal.count('calls'),4)
  assert.equal(await native.count('calls'),1)
  const second=await b.wake()
  // The scheduler deliberately refuses restarts while pnpm is still alive.
  await synced(b.name,'minutes',1)
  await installAdapter(lab,second,'apps')
  await restartConfiguredWorkspace(cfg,pool,second)
  const separate=await fixture(second.container_id,sample,'TestB')
  const other=await b.open()
  await synced(b.name,'minutes',1)
  await click(other,'应用')
  await button(other,'打开 项目纪要').waitFor()
  assert.equal(await other.locator('[data-connector="notion"]').count(),0)
  await click(other,'打开 项目纪要')
  await separate.connect(b,other)
  await other.getByText('新会话',{exact:true}).last().click()
  await sheet(other,'TestB','2026-12-28')
  await ask(other,'WRITE','PROVIDER DENIED')
  assert.equal(await separate.count('calls'),4)
  // Keep a real Shell task active while the other employee upgrades.
  const run=(...args)=>docker(['exec',entry.container_id,...args])
  await run('node','-e',"require('node:fs').writeFileSync('/tmp/wt_probe-1.0-py3-none-any.whl',Buffer.from(process.argv[1],'base64'))",wheel('1.0'))
  await page.locator('[data-composer-input]:visible').first().click()
  await page.keyboard.insertText('APP32-BUSY 核对合成数据')
  await click(page,'发送消息')
  await until(async()=> (await row(a.name)).runtime_busy &&
    await run('test','-f','/tmp/qa32-busy').then(()=>true,()=>false),'Native Office task not running',22000)
  try {
    assert.equal(await publish({...sample,skill:'MINUTES-V2 请核对最新纪要。'}),2)
    await synced(b.name,'minutes',2)
    const held=(await list()).deliveries.find(t=>t.login===a.name&&t.id==='minutes')
    assert.equal(held.status,'pending')
    assert.equal(held.applied,1)
  } finally {await run('touch','/tmp/qa32-next')}
  await page.getByText('项目合计 100',{exact:true}).first().waitFor()
  await synced(a.name,'minutes',2)
  console.log('DSH Shell, private venv, offline pip and npm lifecycle finished before compatible upgrade')
  await ask(page,'CHANGED','APP32-CHANGED TestA v2')
  assert.equal(await personal.count('exchanges'),1)
  assert.equal(await separate.count('exchanges'),1)
  assert.equal(await publish({...notion,skill:'使用本人 Notion 账号。'}),2)
  await synced(a.name,'notion',2)
  await ask(page,'NATIVEWRITE','NATIVEWRITE APPLIED')
  assert.equal(await native.count('calls'),4)
  assert.equal(await native.count('exchanges'),1)
  const sessionId=(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
  await rpc(page,'schedule/create',{request:{title:'撤回前设置的纪要查询',prompt:'APP32-SCHEDULE',
    timing:{kind:'after',after_seconds:25},target:{kind:'session',sessionId}}})
  await until(async()=>(await row(a.name)).automation_key,'Schedule not persisted')
  await grant('minutes',all,false)
  await assert.rejects(appRequest(pool,await row(a.name),'app-check',{id:'minutes',revision:2}),{status:403})
  await click(page,'应用')
  await page.getByText('官方应用',{exact:true}).waitFor()
  await button(page,'打开 项目纪要').waitFor({state:'detached'})
  await account.waitFor({state:'detached'})
  await page.getByText('合成纪要',{exact:true}).first().click()
  await ask(page,'BLOCK','APP32-BLOCK DENIED')
  await ask(page,'REVOKED','REVOKED DENIED')
  await page.getByText('APP32-SCHEDULE DENIED',{exact:true}).first().waitFor({timeout:65000})
  console.log('Scheduled query denied after withdrawal')
  await page.reload()
  await page.getByText('合成纪要',{exact:true}).first().click()
  await ask(page,'RECONNECTED','APP32-RECONNECTED DENIED')
  assert.equal(await personal.count('calls'),5)
  console.log('Custom and official distribution, personal grants, update and withdrawal passed')
  const scope={kind:'person',id:b.name}
  for(const [id,title,port,phase] of [['linear','Linear',18498,'LINEAR'],['tencent-docs','腾讯文档',18499,'DOCS']]) {
    const app={kind:'official',id,endpoint:'http://127.0.0.1:'+port+'/mcp'}
    const service=await fixture(second.container_id,app,'TestB')
    await click(other,'应用')
    await publish(app)
    await grant(id,scope)
    await synced(b.name,id,1)
    await click(other,'打开 '+title)
    await service.connect(b,other)
    await other.getByText('合成纪要',{exact:true}).first().click()
    await ask(other,phase,'APP32-'+phase+' TestB v0')
    assert.equal(await service.count('calls'),1)
  }
  const current=await row(b.name)
  const query={id:'linear',revision:1}
  assert.ok((await appRequest(pool,current,'app-check',query)).digest)
  await assert.rejects(appRequest(pool,{...current,owner_id:entry.owner_id},'app-check',query),{status:403})
  await setEnabled(pool,b.name,false)
  for(const action of ['app-check','app-package'])await assert.rejects(appRequest(pool,current,action,query),{status:403})
  assert(!(await list()).deliveries.some(d=>d.login===b.name))
  console.log('Disabled employee and mismatched workspace owner cannot use or fetch the application')
}

await mkdir(output,{recursive:true})
await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {await scenario(lab,browser)}
  catch(error) {
    for(const [i,context] of browser.contexts().entries()) {
      const page=context.pages().at(-1)
      if(page)await shot(page,'error-'+i).catch(()=>{})
    }
    throw error
  } finally {await browser.close()}
})
