// Project-specific app access over the real employee gateway and DSH UI.
// All workspaces, documents, MCP processes and identities are synthetic.
import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { unzipSync,strFromU8 } from 'fflate'
import { inspect,resources } from '../../apps/scheduler/src/docker.mjs'
import { onlyRuntime } from '../../apps/scheduler/src/idle.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { rpc } from './mcp-fixture.mjs'
import { installAdapter } from './offline-model.mjs'

const output='output/playwright/apps/'
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const click=(page,name)=>button(page,name).click()
const shot=(page,name)=>page.screenshot({path:output+name+'.png',animations:'disabled'})
const text=(page,value)=>page.getByText(value,{exact:true}).first()
const visible=(page,value)=>text(page,value).waitFor()
const back=page=>click(page,'返回 应用')
const toggle=(page,label)=>page.getByRole('switch',{name:label,exact:true})
const notion='@deepseek-ai/dsh-notion'

async function list(page) {
  await click(page,'应用')
  await visible(page,'官方应用')
  await visible(page,'自定义 MCP 服务器')
  assert.equal(await button(page,'插件').count(),0)
  assert.equal(await button(page,'导入 MCP 服务器').count(),0)
}

async function navigation(page) {
  const draft=page.locator('[data-composer-input]:visible')
  await draft.drop({files:{name:'sample.csv',mimeType:'text/csv',buffer:Buffer.from('net\n71')}})
  const file=page.locator('div[title="sample.csv"]').first()
  await file.waitFor()
  await draft.click()
  await page.keyboard.insertText('保留原始草稿')
  const names=await page.getByRole('button').evaluateAll(nodes=>nodes.map(b=>b.getAttribute('aria-label')||b.innerText))
  assert(names.indexOf('自动化任务')>=0)
  assert.equal(names[names.indexOf('自动化任务')+1],'应用')
  assert.equal(names.filter(n=>n==='应用').length,1)
  await click(page,'收起侧边栏')
  await button(page,'应用').hover()
  await list(page)
  await shot(page,'collapsed')
  await page.emulateMedia({colorScheme:'dark'})
  await page.setViewportSize({width:390,height:844})
  const open=page.locator('[data-sidebar-opener]:visible')
  await open.click()
  await shot(page,'mobile-navigation')
  await page.getByText('新会话',{exact:true}).last().click()
  await draft.waitFor()
  await open.click()
  await list(page)
  await open.waitFor()
  await shot(page,'mobile-apps')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await open.click()
  await page.getByText('新会话',{exact:true}).last().click()
  await draft.waitFor()
  assert((await draft.innerText()).includes('保留原始草稿'))
  assert(await file.isVisible())
  console.log('Collapsed and mobile navigation retained draft and attachment')
}

async function official(page) {
  for(const name of ['Notion','Linear','腾讯会议','飞书','企业微信','腾讯文档','钉钉']) {
    await button(page,'打开 '+name).waitFor()
  }
  // Never grant the full plugin manager or the ability to scan a home.
  await assert.rejects(rpc(page,'pluginManager/listBundles',{options:{}}))
  await assert.rejects(rpc(page,'pluginManager/listBundles',{options:{names:['@deepseek-ai/dsh-base']}}))
  await assert.rejects(rpc(page,'pluginManager/setBundleEnabled',{name:'@deepseek-ai/dsh-base',enabled:false}))
  await assert.rejects(rpc(page,'connectors/scanImports',{}))
  const model=async()=> (await rpc(page,'pluginManager/listBundles',{options:{names:[notion]}}))[0]
  assert.equal((await model()).enabled,false)
  await click(page,'安装 Notion')
  await toggle(page,'Notion').waitFor()
  await click(page,'打开 Notion')
  await button(page,'连接 Notion').waitFor()
  assert.equal((await model()).enabled,true)
  await shot(page,'official')
  await back(page)
  await toggle(page,'Notion').click()
  await button(page,'安装 Notion').waitFor()
  assert.equal((await model()).enabled,false)
  await click(page,'安装 Notion')
  await toggle(page,'Notion').waitFor()
  console.log('Official app on/off, account entry and denial of global operations passed')
}

async function remoteOnly(page) {
  await page.getByPlaceholder('https://').waitFor()
  for(const label of ['本地命令','启动命令','传输方式']) {
    assert.equal(await page.getByText(label,{exact:true}).count(),0)
    assert.equal(await page.getByLabel(label,{exact:true}).count(),0)
  }
}

const legacy='legacy-preview'

async function legacyProfile(container,seed) {
  const script=[
    "import assert from 'node:assert/strict'",
    "import { writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "import { stringify } from 'yaml'",
    "import { resolvedWebProfile,settings } from './dsh/scripts/runtime.mjs'",
    "const options={...settings(),personal:true,managedApps:true}",
    "const profile=await resolvedWebProfile(options)",
    "assert.equal(profile.patchPath,join(options.home,'profiles/web/cordis.patch.yml'))",
    "const id='mcp-server-legacy-preview'",
    "const insert=(profile.patches??[]).flatMap(patch=>patch.insert??[]).filter(row=>row.id===id)",
    "const switches=(profile.patches??[]).filter(row=>row.id===id)",
    seed ?
      "assert.deepEqual(profile.patches,[]); writeFileSync(profile.patchPath,stringify([{insert:[{id,name:'@deepseek-ai/dsh-mcp-manager/server',config:{serverName:'legacy-preview',transport:'stdio',command:'/nonexistent/workthink-qa-preview'}}]}]))" :
      "assert.equal(insert.length,1); assert.equal(insert[0].config.transport,'stdio'); assert.deepEqual(switches,[{id,disabled:true}])",
  ].join('\n')
  await docker(['exec','-i',container,'node','--input-type=module'],{input:script})
}

async function legacyMigration(page,origin) {
  const settings=legacy+' 的设置'
  const enabled=toggle(page,'启用 '+legacy)
  assert.equal(await enabled.getAttribute('aria-checked'),'false')
  await click(page,settings)
  await remoteOnly(page)
  await page.getByPlaceholder('https://').fill(origin+'/mcp')
  await text(page,'Bearer 令牌').click()
  await page.getByLabel('令牌',{exact:true}).fill('synthetic-test-token')
  await click(page,'保存')
  if(await enabled.getAttribute('aria-checked')==='false') await enabled.click()
  await until(async()=>await enabled.getAttribute('aria-checked')==='true','Converted legacy MCP did not enable')
  await click(page,settings)
  await click(page,'测试连接')
  await visible(page,'连接成功，共 1 个工具')
  await back(page)
  await remove(page,legacy)
  await server(page,legacy,origin)
  assert.equal(await enabled.getAttribute('aria-checked'),'true')
  await remove(page,legacy)
  console.log('Disabled preview command migrated to a URL and worked immediately after a same-name recreation')
}

async function dockerHostAddresses(container) {
  const script=[
    "import { lookup } from 'node:dns/promises'",
    "const names=['host.docker.internal','gateway.docker.internal']",
    "for(const name of names){",
    "  try { for(const {address} of await lookup(name,{all:true}))console.log(address) }",
    "  catch(error) { if(!['ENOTFOUND','EAI_NONAME'].includes(error.code))throw error }",
    "}",
  ].join('\n')
  return (await docker(['exec','-i',container,'node','--input-type=module'],{input:script}))
    .split(/\r?\n/).filter(Boolean)
}

async function refusedDrafts(page,origin,blockedAddresses,id) {
  const draft={name:'agenda',transport:'streamable-http',url:origin+'/mcp',
    command:'',args:[],cwd:'',env:[],headers:[],auth:'none',token:'',clientId:'',scope:''}
  for(const [fields,message] of [
    [{transport:'stdio',command:'synthetic-unavailable-command'},/远程/],
    [{url:origin+'/mcp?access_token=synthetic'},/地址/],
    [{headers:[{key:'Authorization',value:'synthetic',secret:false}]},/作为密钥/],
    [{name:'workthink-test'},/保留名称/],
    ...blockedAddresses.map(address=>[
      {url:'https://'+(address.includes(':')?'['+address+']':address)+':18494/mcp'},
      /平台或系统保留范围/,
    ]),
  ]) {
    const result=await page.evaluate(async args=>{
      const method='connectors/saveServer'
      const response=await fetch('/api/'+method,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({type:'client-request',rpcId:'refused-'+Date.now(),method,payload:{args}})})
      return (await response.json()).result
    },{id,draft:{...draft,...fields}})
    assert.equal(result.ok,false)
    assert.equal(result.error.code,'connectors/refused')
    assert.match(result.error.message,message)
  }
}

async function server(page,name,origin) {
  await click(page,'添加 MCP 服务器')
  await remoteOnly(page)
  await page.getByLabel('名称',{exact:true}).first().fill(name)
  const url=page.getByPlaceholder('https://')
  await url.fill(origin+'/mcp?access_token=synthetic')
  await click(page,'保存')
  await page.getByText(/请从地址中移除账号、密钥参数和 # 片段，令牌请填入认证栏。/).waitFor()
  await url.fill(origin+'/mcp')
  await text(page,'Bearer 令牌').click()
  await page.getByLabel('令牌',{exact:true}).fill('synthetic-test-token')
  await click(page,'保存')
  await click(page,name+' 的设置')
  await remoteOnly(page)
  await click(page,'测试连接')
  await visible(page,'连接成功，共 1 个工具')
  assert.equal(await page.locator('input[type=password]').inputValue(),'')
  await back(page)
}

async function repairHttp(page,origin) {
  const settings='lookup 的设置'
  const url=page.getByPlaceholder('https://')
  const password=page.locator('input[type=password]')
  await click(page,settings)
  await url.fill(origin+'/offline')
  await click(page,'保存')
  await click(page,settings)
  assert.equal(await url.inputValue(),origin+'/offline')
  assert.equal(await password.inputValue(),'')
  await click(page,'测试连接')
  await page.getByText(/^测试失败：/).first().waitFor()
  await url.fill(origin+'/repaired')
  await password.fill('synthetic-rotated-token')
  await click(page,'保存')
  await click(page,settings)
  assert.equal(await url.inputValue(),origin+'/repaired')
  assert.equal(await password.inputValue(),'')
  await click(page,'测试连接')
  await visible(page,'连接成功，共 1 个工具')
  await back(page)
}
async function remove(page,name) {
  await click(page,name+' 的设置')
  await click(page,'删除')
  await click(page.getByRole('dialog'),'删除')
  await visible(page,'官方应用')
  await button(page,name+' 的设置').waitFor({state:'detached'})
}

async function send(page,message) {
  await page.locator('[data-composer-input]:visible').click()
  await page.keyboard.insertText(message)
  await click(page,'发送消息')
}

async function deliver(page) {
  await send(page,'用个人纪要工具读取模拟会议的待办，交付 Excel。')
  await text(page,'已交付待办 TestA 2026-12-27').waitFor({timeout:35000})
  const link=page.getByRole('link',{name:'下载文件',exact:true}).first()
  const [download]=await Promise.all([page.waitForEvent('download'),link.click()])
  assert.equal(download.suggestedFilename(),'actions.xlsx')
  const workbook=output+'actions.xlsx'
  await download.saveAs(workbook)
  const bytes=await readFile(workbook)
  const sheet=strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
  assert.match(sheet,/r="A2"[^>]*><is><t>TestA<\/t>/)
  assert.match(sheet,/r="B2"[^>]*><is><t>2026-12-27<\/t>/)
  await shot(page,'delivered')
  console.log('Native personal MCP → shell → Excel delivered to employee and reopened')
}

async function checkRevoked(page,lab,user,sessionId,phase,change) {
  await rpc(page,'schedule/create',{request:{title:'合成纪要 · '+phase,
    prompt:'APP-ACCESS-SCHEDULE-'+phase,timing:{kind:'after',after_seconds:32},
    target:{kind:'session',sessionId}}})
  const pending=await until(async()=>{
    const row=await lab.row(user.name)
    return row.automation_key && !row.runtime_busy && row
  },'Native task was not queued',15000)
  await list(page)
  await change()
  assert(Date.now()<new Date(pending.automation_at).valueOf(),'Change did not precede the scheduled run')

  await page.getByText('合成纪要',{exact:true}).first().click()
  await send(page,'APP-ACCESS-CHAT-'+phase)
  for(const source of ['CHAT','SCHEDULE']) {
    const prefix='APP-RESULT-'+source+'-'+phase
    const report=page.getByText(new RegExp('^'+prefix+' (DENIED|FAILED)$')).first()
    await report.waitFor({timeout:60000})
    assert.equal(await report.innerText(),prefix+' DENIED')
  }
  await until(async()=>{
    const row=await lab.row(user.name)
    return !row.runtime_busy && !row.automation_key
  },'Native task did not settle')
  console.log('Existing session and previously queued native task could not use the '+phase.toLowerCase()+' tool')
}

async function mockOrigin(fixture,worker,network) {
  const address=worker.NetworkSettings.Networks[network].IPAddress
  assert.match(address,/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/)
  await until(async()=>await docker(['exec',fixture,'python','-c',
    "import socket; s=socket.socket(); print(s.connect_ex(('127.0.0.1',18494)))"])==='0',
    'Synthetic HTTP MCP did not become ready')
  return 'http://'+address+':18494'
}

async function calls(container) {
  return Number(await docker(['exec',container,'python','-c',
    "from pathlib import Path; p=Path('/tmp/meeting.calls'); print(len(p.read_text().splitlines()) if p.exists() else 0)"]))
}

await mkdir(output,{recursive:true})
await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  let page,fixture
  try{
    const user=await employee(browser,lab,'apps-a')
    const initial=await lab.row(user.name)
    await installAdapter(lab,initial,'apps')
    await legacyProfile(initial.container_id,true)
    await restartConfiguredWorkspace(lab.cfg,lab.pool,initial)
    const active=await lab.row(user.name)
    const cid=active.container_id
    await legacyProfile(cid,false)
    const code=await readFile(new URL('./apps-minutes.py',import.meta.url),'utf8')
    const network=resources(lab.cfg.project,active).network
    const worker=await inspect('container',cid)
    const gateway=await inspect('container',lab.cfg.project+'-gateway-1')
    const blockedAddresses=[worker.NetworkSettings.Networks[network].Gateway,
      gateway.NetworkSettings.Networks[network].IPAddress]
    assert(blockedAddresses.every(Boolean))
    blockedAddresses.push(...await dockerHostAddresses(cid))
    // Share only networking so the scheduler still sees just its own
    // endpoints. The fixture uses a separate filesystem and PID namespace.
    const startMock=async container=>{
      fixture=await docker(['create','--pull=never','--network','container:'+container.Id,
        '--user','workthink','--entrypoint','python',container.Image,'-u','-c',code])
      await docker(['start',fixture])
      return mockOrigin(fixture,container,network)
    }
    const origin=await startMock(worker)
    page=await user.open()
    await list(page)
    await shot(page,'apps')
    await refusedDrafts(page,origin,[...new Set(blockedAddresses)])
    await legacyMigration(page,origin)
    if(process.env.WORKTHINK_APPS_FOCUS==='legacy') return
    await official(page)
    await server(page,'agenda',origin)
    await refusedDrafts(page,origin,blockedAddresses,'mcp-server-agenda')
    await server(page,'lookup',origin)
    await repairHttp(page,origin)
    await remove(page,'lookup')
    await until(async()=>onlyRuntime(await docker(['top',cid,'-eo','pid,comm'])),
      'Enabled remote MCP left a background process in the employee workspace')
    console.log('Remote MCP created and edited; unsafe drafts refused; enabled workspace can become idle')

    const other=await employee(browser,lab,'apps-b')
    const second=await other.open()
    await list(second)
    await button(second,'安装 Notion').waitFor()
    await visible(second,'还没有自定义服务器。')
    await assert.rejects(rpc(second,'mcpManager/probe',{name:'agenda'}))
    await second.getByText('新会话',{exact:true}).last().click()
    await navigation(second)
    await second.close()
    await page.close()
    await docker(['rm','-f',fixture])
    fixture=undefined
    await docker(['stop','--time','10',cid])
    await until(async()=>(await lab.row(user.name)).state==='stopped','Old generation did not stop')
    await docker(['rm',cid])
    const rebuilt=await user.wake()
    assert.notEqual(rebuilt.container_id,cid)
    assert.equal(rebuilt.volume_id,initial.volume_id)
    const rebuiltOrigin=await startMock(await inspect('container',rebuilt.container_id))
    page=await user.open()
    await list(page)
    await toggle(page,'Notion').waitFor()
    await click(page,'agenda 的设置')
    const url=page.getByPlaceholder('https://')
    assert.equal(await url.inputValue(),origin+'/mcp')
    if(rebuiltOrigin!==origin) {
      await url.fill(rebuiltOrigin+'/mcp')
      await click(page,'保存')
    }else{
      await back(page)
    }
    console.log('Second employee isolated; official app and personal MCP survived container replacement')
    await button(page,'新建会话').last().click()
    await deliver(page)
    const sessionId=(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
    const before=await calls(fixture)
    assert.equal(before,1,'Excel delivery did not make exactly one real synthetic MCP call')
    await checkRevoked(page,lab,user,sessionId,'DISABLED',async()=>{
      await toggle(page,'启用 agenda').click()
      await until(async()=>await toggle(page,'启用 agenda').getAttribute('aria-checked')==='false','Disable not applied')
    })
    await list(page)
    await toggle(page,'启用 agenda').click()
    await until(async()=>await toggle(page,'启用 agenda').getAttribute('aria-checked')==='true','Enable not applied')
    await click(page,'agenda 的设置')
    await click(page,'测试连接')
    await visible(page,'连接成功，共 1 个工具')
    await back(page)
    await checkRevoked(page,lab,user,sessionId,'REMOVED',async()=>{
      await remove(page,'agenda')
      await visible(page,'还没有自定义服务器。')
    })
    assert.equal(await calls(fixture),before,'A revoked request reached the synthetic MCP server')
    console.log('Neither revoked session nor scheduled task reached the synthetic MCP server')
  }catch(error){
    if(page&&!page.isClosed())await shot(page,'failed').catch(()=>{})
    throw error
  }finally{
    try { if(fixture)await docker(['rm','-f',fixture]) }
    finally { await browser.close() }
  }
})
