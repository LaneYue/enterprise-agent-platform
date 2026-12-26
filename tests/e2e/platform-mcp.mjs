// A disposable lab, two loopback MCP endpoints and an offline DSH adapter.
// No live credentials, external service, production account or workspace.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { token } from '../../apps/platform/src/shared.mjs'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { manageMcp } from '../../apps/admin/src/mcp.mjs'
import { publications,review } from '../../apps/admin/src/publications.mjs'
import { agentSkills,modifySkill } from '../../apps/platform/src/skills.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { stopStack,up } from '../../apps/scheduler/src/cli.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { remoteName } from '../../mcp/gateway/remote.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { loopbackMcp,rpc } from './mcp-fixture.mjs'

const folder='output/playwright/mcp'
await mkdir(folder,{recursive:true})
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const click=(page,name)=>button(page,name).click()
const alias=(service,revision=1)=>remoteName(service,'sales',revision)
async function probe(row,service,revision=1) {
  const target=service?alias(service,revision):null
  const input=`import {readFile} from 'node:fs/promises'
    import {withDataClient} from '/opt/workthink/plugins/enterprise-tools/data.js'
    const config=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
    const name=`+JSON.stringify(target)+`
    await withDataClient(config,undefined,async client=>{
      if(!name) return console.log(JSON.stringify((await client.listTools()).tools.map(t=>t.name)))
      const result=await client.callTool({name,arguments:{period:'2026-12'}})
      console.log(JSON.stringify(result.isError?'denied':result.structuredContent?.net??'invalid'))
    })`
  return JSON.parse(await docker(['exec','-i',row.container_id,'node','--input-type=module'],{input}))
}

// Resolve the remote call, then deliberately hold the service health write
// or the final audit insert until a concurrent withdrawal has committed.
async function revokeWhileBlocked(pool,actor,mock,phase) {
  const db=await pool.connect()
  let pending
  try {
    await db.query('BEGIN')
    if(phase==='audit') await db.query('LOCK TABLE activity IN SHARE MODE')
    else await db.query("SELECT id FROM mcp_services WHERE id='east' FOR UPDATE")
    const calls=mock.east.calls
    pending=probe(actor,'east')
    await until(async()=>mock.east.calls===calls+1 && (await pool.query(`SELECT 1 FROM pg_stat_activity
      WHERE usename='wt_web' AND $1=ANY(pg_blocking_pids(pid))`,[db.processID])).rowCount,
      'No gateway lock wait at '+phase,7000)
    const updated=await db.query(phase==='disable'?
      "UPDATE mcp_services SET enabled=false,version=version+1 WHERE id='east'":
      "DELETE FROM resource_grants WHERE kind='mcp' AND resource='east/sales' AND scope_kind='group'")
    assert.equal(updated.rowCount,1)
    await db.query('COMMIT')
  } catch(error) {
    await db.query('ROLLBACK')
    await pending?.catch(()=>{})
    throw error
  } finally {db.release()}
  assert.equal(await pending,'denied','result leaked at '+phase)
  const {rows:[event]}=await pool.query(`SELECT kind,outcome FROM activity
    WHERE owner_id=$1 AND resource='east/sales@1' ORDER BY seq DESC LIMIT 1`,[actor.owner_id])
  assert.deepEqual(event,{kind:'mcp_denied',outcome:'denied'})
}

async function main(lab,mock,browser) {
  const {cfg,pool,row}=lab
  const manage=body=>manageMcp(cfg,pool,body)
  const inventory=async()=> (await manage({action:'list'})).services
  const east=async()=> (await inventory()).find(entry=>entry.id==='east')
  const save=async item=>{
    const result=await manage({...item,action:'test'})
    return manage({...item,action:'save',proof:result.proof})
  }
  const change=async body=>{
    const {proof}=await manageGroups(cfg,pool,body)
    return manageGroups(cfg,pool,{...body,proof})
  }
  const [user,outsider]=await Promise.all([employee(browser,lab,'mcp-alice'),employee(browser,lab,'mcp-bob')])
  const first=await row(user.name)
  await installAdapter(lab,first,'mcp')
  await restartConfiguredWorkspace(cfg,pool,first)
  const actor=await row(user.name),other=await row(outsider.name)
  let page=await user.open()
  const ask=async(prompt,answer)=>{
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText(prompt)
    await click(page,'发送消息')
    await page.getByText(answer,{exact:true}).first().waitFor({timeout:26000})
  }
  await ask('MCP-OPEN','测试会话已打开。')
  const admin=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  admin.setDefaultTimeout(15000)
  await admin.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
  await admin.getByRole('link',{name:'进入管理后台'}).click()
  const origin=new URL(admin.url()).origin
  const denied=await user.context.newPage()
  await denied.goto(origin)
  assert.equal(await denied.evaluate(async()=>(await fetch('/api/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'{"action":"list"}'})).status),401)
  await denied.close()
  await click(admin,'MCP 服务')
  const dialog=admin.getByRole('dialog')
  await click(admin,'登记服务')
  await dialog.getByLabel('服务名称').fill('东区销售')
  await dialog.getByLabel('服务标识').fill('east')
  await dialog.getByLabel('服务地址').fill(mock.endpoint('east'))
  await dialog.getByLabel('访问令牌').fill(mock.east.key)
  await click(dialog,'测试连接')
  await dialog.getByText('连接成功 · 1 个只读工具').waitFor()
  await dialog.getByRole('checkbox').check()
  await click(dialog,'确认登记')
  await dialog.waitFor({state:'hidden'})
  const line=admin.getByRole('row').filter({hasText:'东区销售'})
  await line.getByText('已连接').waitFor()
  await line.getByText('1 个工具').click()
  await admin.screenshot({path:folder+'/services.png'})
  await admin.emulateMedia({colorScheme:'dark'})
  await admin.setViewportSize({width:375,height:812})
  await delay(180) // Allow the native shell's theme transition to settle.
  await admin.screenshot({path:folder+'/narrow.png',fullPage:true})
  assert(await admin.evaluate(()=>document.body.scrollWidth<=innerWidth))
  await admin.setViewportSize({width:1440,height:900})
  await save({version:0,id:'west',title:'西区销售',endpoint:mock.endpoint('west'),auth:'bearer',token:mock.west.key})
  const exposed=JSON.stringify(await inventory())
  assert(!exposed.includes(mock.east.key)&&!exposed.includes(mock.west.key)&&!exposed.includes(mock.endpoint('east')))
  assert.deepEqual(await probe(actor),[])
  const group=await change({action:'save',name:'联合核对组',members:[user.name]})
  const assign=(ids,enabled)=>change({action:'assign',scope:{kind:'group',id:group.id},enabled,
    resources:ids.map(id=>({kind:'mcp',resource:id+'/sales',revision:1}))})
  const direct=(login,id,revision,enabled=true)=>change({action:'assign',scope:{kind:'person',id:login},enabled,
    resources:[{kind:'mcp',resource:id+'/sales',revision}]})
  // Grant after typing but before sending. DSH must see both tools on its
  // very first step, without waiting for the periodic catalog refresh.
  await page.locator('[data-composer-input]:visible').click()
  await page.keyboard.insertText('MCP-CHECK')
  await assign(['east','west'],true)
  await click(page,'发送消息')
  await page.getByText('东区 120 元，西区 230 元。',{exact:true}).first().waitFor({timeout:26000})
  assert.deepEqual((await probe(actor)).sort(),[alias('east'),alias('west')].sort())
  assert.deepEqual(await probe(other),[])
  assert.equal(await probe(other,'east'),'denied')
  assert.equal(mock.east.calls,1)
  assert.equal(mock.west.calls,1)
  assert.equal((await row(user.name)).generation,actor.generation)
  console.log('Dynamic discovery, admin separation, identical names and native DSH results verified.')

  const original=await east()
  mock.east.mode='offline'
  assert.equal(await probe(actor,'east'),'denied')
  assert.equal((await east()).status,'failed')
  assert.equal(await probe(actor,'west'),230)
  await ask('MCP-OFFLINE','其他会话功能正常。')
  mock.east.mode='ready'
  assert.equal(await probe(actor,'east'),120)
  await click(line,'停用')
  await click(dialog,'停用服务')
  await button(line,'启用').waitFor()
  assert.equal(await probe(actor,'east'),'denied')
  await assert.rejects(manage({action:'enable',id:'east',version:original.version}),{status:409})
  await click(line,'启用')
  await click(dialog,'启用服务')
  await button(line,'停用').waitFor()
  const rotate={id:'east',title:'东区销售',version:(await east()).version,auth:'bearer'}
  await assert.rejects(save({...rotate,token:'invalid-credential'}),{status:502})
  assert.equal(await probe(actor,'east'),120)
  mock.east.key=token()
  assert.equal((await save({...rotate,token:mock.east.key})).revision,1)
  assert.equal(await probe(actor,'east'),120)
  const previous=mock.east.calls
  mock.east.beforeList=()=>assign(['east'],false)
  assert.equal(await probe(actor,'east'),'denied')
  assert.equal(mock.east.calls,previous)
  mock.east.beforeList=null
  await assign(['east'],true)
  mock.east.beforeReply=()=>assign(['east'],false)
  assert.equal(await probe(actor,'east'),'denied')
  assert.equal(mock.east.calls,previous+1)
  mock.east.beforeReply=null
  await assign(['east'],true)
  for(const phase of ['health','audit','disable']) {
    await revokeWhileBlocked(pool,actor,mock,phase)
    if(phase==='disable') await manage({action:'enable',id:'east',version:(await east()).version})
    else await assign(['east'],true)
  }
  console.log('A concurrent withdrawal or disable while health and audit writes wait cannot release the result.')
  for(const who of [user,outsider]) await direct(who.name,'east',1)
  mock.east.mode='changed'
  assert.equal(await probe(actor,'east'),'denied')
  assert.equal((await east()).status,'changed')
  mock.east.mode='offline'
  assert.equal((await manage({action:'check',id:'east',version:(await east()).version})).status,'changed')
  assert.deepEqual(await probe(actor),[alias('west')])
  mock.east.mode='changed'
  const {rows:[mark]}=await pool.query('SELECT max(seq) AS seq FROM activity')
  assert.equal((await save({id:'east',title:'东区销售',version:(await east()).version,auth:'keep'})).revision,2)
  const {rows:revoked}=await pool.query(`SELECT e.login,a.source FROM activity a LEFT JOIN employees e ON a.owner_id=e.id
    WHERE a.kind='resource_revoked' AND a.actor='admin' AND a.resource='mcp/east/sales@1' AND a.seq>$1`,[mark.seq])
  assert.deepEqual(revoked.filter(r=>r.source==='个人直授').map(r=>r.login).sort(),[user.name,outsider.name].sort())
  assert.deepEqual(revoked.filter(r=>!r.login).map(r=>r.source),['用户组 · 联合核对组 · '+group.id])
  assert.equal(await probe(actor,'east',2),'denied')
  assert.equal(await probe(actor,'east',1),'denied')
  assert.deepEqual(await probe(actor),[alias('west')])
  const logs=(await pool.query("SELECT * FROM activity WHERE kind LIKE 'mcp_%'")).rows
  assert(logs.some(e=>e.kind==='mcp_call' && e.source?.includes('联合核对组') && e.outcome==='success'))
  assert(logs.some(e=>e.kind==='mcp_denied'&&e.actor===outsider.name))
  assert(!JSON.stringify(logs).includes('2026-12"')&&!JSON.stringify(logs).includes(mock.east.key))
  console.log('Offline isolation, disable and enable, rotation, concurrent withdrawal and version change verified.')

  const repair={id:'repair',version:0,title:'修复验收',endpoint:mock.endpoint('east'),auth:'bearer',token:mock.east.key}
  await save(repair)
  await direct(user.name,'repair',1)
  repair.version=1
  const earlier=await manage({...repair,action:'test'})
  assert.equal(earlier.replace,false)
  await pool.query("UPDATE mcp_connections SET config='corrupt' WHERE id='repair'")
  await assert.rejects(manage({action:'check',id:'repair',version:1}),{status:409})
  await assert.rejects(manage({...repair,action:'test',auth:'keep'}),{status:409})
  await assert.rejects(manage({...repair,action:'test',endpoint:''}),{status:409})
  await assert.rejects(manage({...repair,action:'save',proof:earlier.proof}),{status:409})
  assert.equal((await manage({...repair,action:'test'})).replace,true)
  assert.equal((await save(repair)).revision,2)
  assert.equal(await probe(actor,'repair',1),'denied')
  assert.equal(await probe(actor,'repair',2),'denied')
  await direct(user.name,'repair',2)
  assert.equal(await probe(actor,'repair',2),120)
  await direct(user.name,'repair',2,false)
  console.log('A damaged credential requires a new preview, full reconfiguration and explicit regrant.')

  const sessionId=(await rpc(page,'session/list',{_request:{}})).items.find(s=>!s.blank).sessionId
  const title='原始净额核对会话'
  await rpc(page,'session/rename',{request:{sessionId,title}})
  // Keep a team skill while changing only tool access for this same session.
  const skill={name:'my-reconcile',title:'核对净额',description:'合成核对方法',content:'复核退款后再计算净额。'}
  await modifySkill(pool,other,{...skill,action:'save'})
  await modifySkill(pool,other,{name:skill.name,action:'share',revision:1})
  const [submission]=await publications(pool)
  await review(pool,{id:submission.id,decision:'approve',audience:[user.name]})
  const checkSkill=async page=>{
    await until(async()=>(await rpc(page,'skills/list',{request:{sessionId}})).skills
      .filter(item=>item.name==='team-reconcile').length===1,'Missing or duplicated team skill',15000)
    assert.equal((await agentSkills(pool,await row(user.name),'team-reconcile')).skill.content,skill.content)
  }
  await checkSkill(page)
  await rpc(page,'schedule/create',{request:{title:'合成定时核对',prompt:'MCP-WAKE',
    timing:{kind:'after',after_seconds:22},target:{kind:'session',sessionId}}})
  await until(async()=>{const state=await row(user.name); return state.automation_key&&!state.runtime_busy},
    'No pending native task',15000)
  await page.close()
  await admin.close()
  await stopStack(cfg,pool)
  await assign(['west'],false)
  await change({action:'assign',scope:{kind:'group',id:group.id},enabled:true,
    resources:[{kind:'mcp',resource:'east/sales',revision:2}]})
  const calls=mock.west.calls
  const fresh=mock.east.calls
  await pool.query("UPDATE workspaces SET sleep_until=automation_at+interval '2 seconds' WHERE id=$1",[actor.id])
  await up(cfg,false)
  await until(async()=>{
    const state=await row(user.name)
    return state.state==='ready' && state.pulse_at && !state.runtime_busy && !state.automation_key
  },'Deferred schedule did not finish',100000)
  page=await user.open()
  await page.getByText(title,{exact:true}).first().click()
  await page.getByText('本次定时核对仅可读取东区，净额 120 元。',{exact:true}).first().waitFor()
  await checkSkill(page)
  assert.equal(mock.east.calls,fresh+1)
  await ask('MCP-RESUME','原会话重连后仅可读取东区，净额 120 元。')
  const {records}=await rpc(page,'session/events',{request:{address:{kind:'session',sessionId}}})
  const resumed=records.filter(({event})=>event.type==='tool/call' && event.data.callId==='resume-method')
  assert.equal(resumed.length,1)
  assert.equal(resumed[0].event.data.name,'skill')
  assert.equal(JSON.parse(resumed[0].event.data.arguments).name,'team-reconcile')
  const awake=await row(user.name)
  assert.deepEqual(await probe(awake),[alias('east',2)])
  assert.equal(await probe(awake,'west'),'denied')
  assert.equal(await probe(awake,'east',1),'denied')
  assert.equal(mock.west.calls,calls)
  assert.equal(mock.east.calls,fresh+2)
  console.log('Scheduled wake and the reconnected original session each loaded the skill and used only the current tool once.')
}

const mock=await loopbackMcp()
try {
  await withLab(async lab=>{
    const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
    try {await main(lab,mock,browser)} finally {await browser.close()}
  })
} finally {await mock.close()}
