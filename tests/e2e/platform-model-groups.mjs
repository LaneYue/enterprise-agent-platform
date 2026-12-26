// Two employees, two loopback providers sharing the same upstream model ID.
// No provider credential, real organization or live deployment is used.
import assert from 'node:assert/strict'
import { mkdir,writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { enterprise } from '../../apps/admin/src/enterprise.mjs'
import { setDepartment } from '../../apps/admin/src/publications.mjs'
import { availableModels } from '../../apps/platform/src/model-grants.mjs'
import { migrate } from '../../apps/scheduler/src/deployment.mjs'
import { configureModel } from '../../apps/scheduler/src/model-access.mjs'
import { manageProvider,providerList } from '../../apps/scheduler/src/providers.mjs'
import { authorizeModel,grantFile,relayPort,relayHost,reserveRelayPort,workspaceCatalog,workspaceModelAccess } from '../../apps/scheduler/src/model-relay.mjs'
import { stopStack,up } from '../../apps/scheduler/src/cli.mjs'
import { setModelScope } from '../../apps/scheduler/src/usage.mjs'
import { rpc } from './mcp-fixture.mjs'
import { employee } from './employee.mjs'
import { mock } from './model-service.mjs'
import { until,withLab } from './platform-lab.mjs'

const out='output/playwright/model-groups'
await mkdir(out,{recursive:true})
const btn=(page,name)=>page.getByRole('button',{name,exact:true}).first()
const click=(page,name)=>btn(page,name).click()
const input=page=>page.locator('[data-composer-input]:visible')
const insert=async(page,text)=>{
  await input(page).click()
  await page.keyboard.insertText(text)
}
const snapshot=async(page,name)=>{
  await page.screenshot({path:out+'/'+name+'.png',fullPage:true,animations:'disabled'})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
}
const scope=(kind,id='')=>({kind,id})
const item=resource=>({kind:'model',resource,revision:1})
const assignment=(scope,models,enabled=true,preferred)=>({action:'assign',scope,resources:models.map(item),enabled,preferred})

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const group=payload=>manageGroups(cfg,pool,payload)
  const commit=async payload=>group({...payload,proof:(await group(payload)).proof})
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const admin=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  const services=[await mock('默认服务',true),await mock('分析服务',false)]
  const requests=()=>services.map(s=>s.state.posts)
  const errors=[]
  let chat
  try {
    admin.on('pageerror',e=>errors.push(e.message))
    const [a,b]=await Promise.all(['analyst','guest'].map(name=>employee(browser,lab,name)))
    const before=await row(a.name),outsider=await row(b.name)
    const describe=()=>group({action:'person',login:a.name})
    const current=()=>availableModels(pool,before.owner_id)
    await setDepartment(pool,{login:a.name,department:'运营',previous:null})
    const previousIdentity=(await pool.query("SELECT grant_identity FROM departments WHERE name='运营'")).rows[0].grant_identity
    const team=await commit({action:'save',name:'项目组',members:[a.name]})
    const other=await commit({action:'save',name:'复核组',members:[a.name]})
    const sample={files:[],draft:{name:'weekly',title:'周报',description:'合成验收',content:'核对合计'}}
    const {digest}=await enterprise(pool,{...sample,action:'preview'})
    await enterprise(pool,{...sample,action:'save',digest})
    const target=scope('group',team.id),second=scope('group',other.id),personal=scope('person',a.name)
    const department=scope('department','运营'),all=scope('all')
    for(const service of services){
      service.profile.models[0].name=service.profile.label+'模型'
      await manageProvider(cfg,pool,{action:'save',...service.profile})
    }
    const providers=await providerList(pool)
    const [first,alternate]=services.map(m=>providers.find(p=>p.label===m.profile.label).binding+'/same-id')
    const direct=async (who,route)=>{
      const port=await relayPort(cfg)
      const open=route===first
      const agent=workspaceModelAccess(cfg,who)
      const headers=open?{authorization:'Bearer '+agent}:{'x-api-key':agent}
      const url='http://'+relayHost(cfg)+':'+port+'/provider/'+route.split('/')[0]+'/v1/'+(open?'chat/completions':'messages')
      const result=await fetch(url,{method:'POST',headers:{...headers,'content-type':'application/json'},
        body:JSON.stringify({model:'same-id',max_tokens:64,stream:true,messages:[{role:'user',content:'QA-direct'}]})})
      await result.text()
      return result.status
    }
    // Bring up a real, initially unconfigured DSH before granting anything.
    chat=await a.open()
    chat.on('pageerror',e=>errors.push(e.message))
    await insert(chat,'按组授权后保留本草稿')
    await admin.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
    await admin.getByRole('link',{name:'进入管理后台'}).click()
    await click(admin,'用户组与授权')
    const org=admin.locator('.org'),dialog=admin.getByRole('dialog')
    const assignPage=async()=>{
      await click(org.locator('.org-tabs'),'下发资源')
      await org.getByLabel('授权对象').selectOption({label:'用户组 · 项目组'})
    }
    const save=async()=>{
      await click(org,'预览影响')
      await dialog.locator('.org-preview').waitFor()
      const done=admin.waitForResponse(r=>r.url().endsWith('/api/overview'))
      await click(dialog,'确认下发')
      await done
      await org.getByText('项目组',{exact:true}).first().waitFor()
    }
    await assignPage()
    for(const label of ['默认服务','分析服务'])await org.getByRole('row').filter({hasText:label}).getByRole('checkbox').check()
    await org.getByLabel('本范围新会话默认模型').selectOption(alternate)
    await snapshot(admin,'assign')
    await save()
    assert.equal((await current()).preferred,alternate)
    assert.equal(await direct(outsider,alternate),403)
    assert.equal(services[1].state.requests,0)
    await chat.getByText('分析服务模型',{exact:true}).first().waitFor({timeout:18000})
    assert.match(await input(chat).innerText(),/保留本草稿/)
    assert.equal((await row(a.name)).generation,before.generation)
    await click(chat,'发送消息')
    await chat.getByText('分析服务 已核实 34。',{exact:true}).first().waitFor()
    assert(services[1].state.completed>0)
    const analysisSession=(await rpc(chat,'session/list',{_request:{}})).items.find(s=>!s.blank).sessionId
    console.log('Existing DSH, same generation, intact draft and newly granted native Bash turn passed.')
    // Change the preference without granting any additional model.
    await assignPage()
    const preferred=org.getByLabel('本范围新会话默认模型')
    const extra=org.getByLabel('复核组',{exact:true})
    const weekly=org.getByRole('row').filter({hasText:'/org-weekly'}).getByRole('checkbox')
    await weekly.check()
    await extra.check()
    assert(await preferred.isDisabled())
    await extra.uncheck()
    assert(await weekly.isChecked())
    await preferred.selectOption(first)
    assert(await extra.isDisabled())
    await org.getByText(/批量下发仅支持企业技能/).waitFor()
    await weekly.uncheck()
    await save()
    assert.equal((await current()).preferred,first)
    await click(admin,'员工')
    await click(admin,'查看资源 '+a.name)
    await org.getByText('新会话默认 · 用户组 · 项目组',{exact:true}).waitFor()
    await snapshot(admin,'person')
    await admin.emulateMedia({colorScheme:'dark'})
    await admin.setViewportSize({width:390,height:844})
    await snapshot(admin,'person-mobile')
    await admin.setViewportSize({width:1440,height:900})
    const prior=services[1].state.turns
    await insert(chat,'新默认值不改变已打开的会话')
    await click(chat,'发送消息')
    await until(()=>services[1].state.turns>prior,'Old conversation did not keep the selected model')
    assert.equal(services[0].state.turns,0)
    await chat.getByText('分析服务 已核实 34。',{exact:true}).nth(1).waitFor()
    await click(chat,'新建会话')
    await chat.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
    await chat.getByText('默认服务模型',{exact:true}).first().waitFor()
    await insert(chat,'新会话使用管理员指定的模型')
    await click(chat,'发送消息')
    await chat.getByText('默认服务 已核实 34。',{exact:true}).first().waitFor()
    console.log('Changed default, resource sources, both screen sizes, old and new conversations passed.')

    const peek=assignment(target,[first],false)
    const stale=await group(peek)
    assert.deepEqual(stale.impacts[0].lose,[a.name])
    await commit(assignment(all,[alternate]))
    await commit(assignment(department,[first]))
    await assert.rejects(group({...peek,proof:stale.proof}),{status:409})
    assert.equal(await direct(outsider,alternate),200)
    assert.equal(await direct(outsider,first),403)
    await assert.rejects(group(assignment(all,[],true,first)),{status:400})
    await commit(assignment(second,[alternate]))
    assert.equal((await current()).source,'用户组 · 复核组')
    await commit(assignment(personal,[first]))
    assert.equal((await current()).source,'个人直授')
    assert.equal((await describe()).grants.length,6)
    await commit(assignment(personal,[first],false))
    assert.equal((await current()).preferred,alternate)
    await commit({action:'save',id:other.id,revision:1,name:'复核组',members:[]})
    assert.equal((await current()).source,'用户组 · 项目组')
    const kept=await group(peek)
    assert.equal(kept.impacts[0].keep[0].sources[0],'部门 · 运营')
    await group({...peek,proof:kept.proof})
    assert.equal((await current()).preferred,alternate)
    assert.equal(await direct(before,first),200)
    await setDepartment(pool,{login:a.name,department:'采购',previous:'运营',previousIdentity})
    assert.equal(await direct(before,first),403)
    const cold=requests()
    await insert(chat,'失效会话不能自动把历史发往其他模型')
    await click(chat,'发送消息')
    await chat.getByText(/原模型已不可用|当前模型不可用或授权已变化/).first().waitFor()
    assert.deepEqual(requests(),cold)
    await chat.close()
    chat=await a.open()
    await insert(chat,'重新连接后依然拒绝')
    await click(chat,'发送消息')
    await chat.getByText(/原模型已不可用|当前模型不可用或授权已变化/).first().waitFor()
    assert.deepEqual(requests(),cold)
    await commit(assignment(target,[alternate],false))
    assert.equal((await current()).source,'全体员工')
    await commit(assignment(all,[alternate],false))
    assert.equal(await direct(before,alternate),403)
    assert.equal((await row(a.name)).generation,before.generation)
    console.log('Membership, priority, conflicts, retained and final revocation, old sessions and reconnect passed.')

    // Import the prior release's managed selection exactly once. Migration
    // must never resurrect the imported file after a direct withdrawal.
    await writeFile(grantFile(cfg,outsider.id),JSON.stringify({owner:outsider.owner_id,volume:outsider.volume_id,
      source:'managed',models:[first],preferred:first}))
    await migrate(pool,cfg)
    assert.equal((await availableModels(pool,outsider.owner_id)).preferred,first)
    await configureModel(cfg,pool,b.name,'off')
    assert.equal(await direct(outsider,first),403)
    await migrate(pool,cfg)
    assert.equal(await direct(outsider,first),403)
    await commit(assignment(personal,[first]))
    const revision=()=>admin.evaluate(async login=>(await (await fetch('/api/overview')).json())
      .employees.find(e=>e.login===login).grantRevision,a.name)
    const original=await revision()
    await commit(assignment(personal,[first],false))
    await assert.rejects(configureModel(cfg,pool,a.name,'managed',
      {models:[first,alternate],preferred:first},original),{status:409})
    assert.equal(await direct(before,first),403)
    // Temporarily disabled suppliers must not disappear when editing other
    // direct grants. Removing a scope later does not restore deleted grants.
    await configureModel(cfg,pool,a.name,'managed',{models:[first,alternate],preferred:first})
    const provider=providers.find(p=>alternate.startsWith(p.binding+'/'))
    const editable=await revision()
    // Keep both grants. Disabling the supplier alone must block the conversation
    // that used it, even when a different supplier offers the same model ID.
    const blocked=await rpc(chat,'schedule/create',{request:{title:'供应商停用验证',prompt:'定时核对原分析服务的样本',
      timing:{kind:'after',after_seconds:15},target:{kind:'session',sessionId:analysisSession}}})
    await manageProvider(cfg,pool,{action:'disable',id:provider.id,revision:provider.revision})
    assert.equal(await direct(before,alternate),403)
    assert.equal(await direct(before,first),200)
    const stopped=requests()
    const request={sessionId:analysisSession,requestId:crypto.randomUUID(),mode:'queue',
      content:[{type:'text',text:'请继续核对分析服务的样本'}]}
    assert((await rpc(chat,'session/prompt',{request})).accepted)
    await until(async()=>{
      const task=(await rpc(chat,'schedule/catalog',{})).find(item=>item.id===blocked.id)
      return task.status==='ended' && !task.executionActive && task.lastDelivery?.targetSessionId===analysisSession
    },'Stopped supplier check was not delivered to the original session')
    const {records}=await rpc(chat,'session/events',{request:{address:{kind:'session',sessionId:analysisSession}}})
    const failures=records.filter(({event})=>event.type==='turn/end' && event.data.reason?.kind==='error')
    assert.equal(failures.length,2)
    assert.deepEqual(requests(),stopped)
    console.log('Supplier disabled with both grants retained. Neither the old chat nor its scheduled turn reached either supplier.')
    const retainPrimary={models:[first],preferred:first}
    await assert.rejects(configureModel(cfg,pool,a.name,'managed',retainPrimary,editable),{status:409})
    const disabled=await revision()
    await configureModel(cfg,pool,a.name,'managed',retainPrimary,disabled)
    assert.equal(await direct(before,alternate),403)
    await manageProvider(cfg,pool,{action:'enable',id:provider.id,revision:provider.revision+1})
    await assert.rejects(configureModel(cfg,pool,a.name,'managed',retainPrimary,disabled),{status:409})
    assert.equal(await direct(before,alternate),200)
    await configureModel(cfg,pool,a.name,'off')
    await commit(assignment(target,[first]))
    console.log('Stale personal form refused and temporarily disabled assignments survived unrelated changes.')

    // The existing conversation used first. While asleep, revoke that route
    // but allow an alternative. Its history must not reach either provider.
    await until(async()=>(await current()).preferred===first,'Original source not restored')
    await click(chat,'新建会话')
    await chat.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
    await chat.getByText('默认服务模型',{exact:true}).first().waitFor()
    await insert(chat,'记录当前会话的模拟模型')
    await click(chat,'发送消息')
    await chat.getByText('默认服务 已核实 34。',{exact:true}).first().waitFor()
    const sessionId=(await rpc(chat,'session/list',{_request:{}})).items[0].sessionId
    const job=await rpc(chat,'schedule/create',{request:{title:'会话模型撤权验证',prompt:'重新核对本次样本',
      timing:{kind:'after',after_seconds:35},target:{kind:'session',sessionId}}})
    await until(async()=>{const w=await row(a.name);return w.automation_key&&!w.runtime_busy},'Schedule not registered')
    await chat.close()
    await stopStack(cfg,pool)
    await commit(assignment(target,[first],false))
    await commit(assignment(target,[alternate]))
    await pool.query("UPDATE workspaces SET sleep_until=automation_at+interval '2 seconds' WHERE id=$1",[before.id])
    const attempts=requests()
    await up(cfg,false)
    const awake=await until(async()=>{
      const w=await row(a.name)
      return w.state==='ready' && w.generation>before.generation && w.pulse_at && !w.runtime_busy && !w.automation_key && w
    },'Scheduled model check did not finish',145000)
    chat=await a.open()
    const ended=(await rpc(chat,'schedule/catalog',{})).find(item=>item.id===job.id)
    assert.equal(ended.status,'ended')
    assert.deepEqual(requests(),attempts)
    assert.equal(await direct(awake,first),403)
    assert.equal(await direct(before,alternate),403)
    assert.equal(await direct(awake,alternate),200)
    assert.equal(await workspaceCatalog(cfg,pool,workspaceModelAccess(cfg,before)),undefined)
    const pending=await authorizeModel(cfg,pool,workspaceModelAccess(cfg,awake),true,
      {binding:alternate.split('/')[0],model:'same-id',protocol:'anthropic-messages'})
    assert(await pending.current())
    await setModelScope(pool,a.name,'all',true)
    assert(!await pending.current())
    const paused=await workspaceCatalog(cfg,pool,workspaceModelAccess(cfg,awake))
    assert(paused.paused&&!paused.routes.length)
    assert.equal(await direct(awake,alternate),403)
    console.log('Scheduled wake rejected the retired model and previous generation. No history was forwarded.')

    assert.deepEqual(errors,[])
    console.log('Legacy selection imported once and did not reappear after revocation.')
  } catch(error) {
    for(const [page,key]of [[admin,'admin'],[chat,'employee']])if(page&&!page.isClosed()){
      console.log(key,(await page.locator('body').innerText()).slice(-360))
      await page.screenshot({path:out+'/'+key+'-error.png'})
    }
    throw error
  } finally {
    for(const {server} of services){server.close();server.closeAllConnections()}
    await browser.close()
  }
},{beforeUp:reserveRelayPort})
