// Exercise the native settings forms in a disposable single-owner workspace.
// Only the synthetic provider's non-streaming connection check is expected.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { manageProvider,providerList } from '../../apps/scheduler/src/providers.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { employee } from './employee.mjs'
import { mock } from './model-service.mjs'
import { withLab,until } from './platform-lab.mjs'

const output='output/playwright/runtime-settings'
await mkdir(output,{recursive:true})
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const runtime=[
  {card:'agent-loop',ns:'agent-loop',fields:[['agent-loop-parallel','maxParallelToolCalls',6]]},
  {card:'shell',ns:'bash-sandbox',fields:[['shell-timeout','timeoutMs',45000],['shell-output','maxOutputBytes',56000]]},
  {card:'subagent',ns:'subagent',fields:[['subagent-depth','maxDepth',2],['subagent-capacity','maxActiveSubagents',4]]}
]
const display=[
  ['工作步骤展示','transcriptView','简洁','compact','标准','standard'],
  ['工作步骤收起时机','collapseTiming','回答结束后','completion','下次有新消息时','next-input'],
  ['收起后显示的回复','foldedReplies','仅最终回答','final','全部回复','all'],
  ['性能与用量','performanceUsage','简洁','compact','详细','detailed']
]

function settingsRpc(page,method,args={}) {
  return page.evaluate(async({method,args})=>{
    const response=await fetch('/api/'+method,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId:'settings-'+crypto.randomUUID(),method,payload:{args}})})
    if(response.status===403)return {ok:false,error:{code:'forbidden'}}
    return (await response.json()).result
  },{method,args})
}

async function readSettings(page) {
  const result=await settingsRpc(page,'settings/describe')
  assert.equal(result.ok,true,'Employee settings should load')
  const {writable,hasDocument,namespaces}=result.value
  assert(writable && !hasDocument)
  const allowed=['permission','agent-preset-registry','agent-loop','bash-sandbox',
    'subagent','subagent-model-selection-settings','ui-settings','ui-chat']
  assert(namespaces.every(row=>allowed.includes(row.ns)),'Employee settings exposed a private namespace')
  return Object.fromEntries(namespaces.map(row=>[row.ns,row.value]))
}

async function verifyBoundary(page) {
  for(const [method,args] of [
    ['llm/listConfigurableProviders',{}],
    ['llm/discoverModels',{settingsNs:'llm-pi-ai',request:{provider:'qa-unconfigured'}}],
    ['settings/update',{ns:'llm-pi-ai',patch:{}}],
    ['settings/mutate',{ns:'llm-pi-ai',ops:[{op:'unset',path:['providers']}]}],
    ['settings/mutate',{ns:'permission',ops:[{op:'unset',path:['presets']}]}],
    ['settings/mutate',{ns:'permission',ops:[{op:'set',path:['defaultPreset'],value:'missing'}]}],
    ['settings/update',{ns:'ui-chat',patch:{linkOpening:'new-tab'}}],
    ['settings/mutate',{ns:'ui-chat',ops:[{op:'set',path:['linkOpening'],value:'new-tab'}]}],
    ['settings/mutate',{ns:'ui-chat',ops:[{op:'unset',path:['linkOpening']}]}],
    ['settings/update',{ns:'agent-preset-registry',patch:{selectedDefault:'missing'}}],
    ['settings/mutate',{ns:'agent-preset-registry',ops:[{op:'set',path:['selectedDefault'],value:'missing'}]}],
    ['settings/mutate',{ns:'bash-sandbox',ops:[{op:'set',path:['timeoutMs'],value:5000},
      {op:'set',path:['maxOutputBytes'],value:-1}]}],
    ['settings/mutate',{ns:'bash-sandbox',ops:[{op:'set',path:['timeoutMs'],value:0}]}],
    ['settings/mutate',{ns:'agent-loop',ops:[{op:'set',path:['maxParallelToolCalls'],value:9},
      {op:'unset',path:['unrelated']}]}]
  ]){
    const result=await settingsRpc(page,method,args)
    assert.equal(result?.error?.code,'forbidden',method+' '+(args.ns??'')+' must be denied')
  }
}

await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const service=await mock('本地合成服务',true)
  const errors=[]
  let page
  try {
    const {cfg,pool}=lab
    const user=await employee(browser,lab,'runtime-settings')
    await manageProvider(cfg,pool,{...service.profile,action:'save'})
    const model=(await providerList(pool))[0].binding+'/'+service.profile.defaultModel
    await configureModel(cfg,pool,user.name,'managed',{models:[model],preferred:model})
    page=await user.open()
    page.setDefaultTimeout(12000)
    page.on('pageerror',error=>errors.push(error.name))
    const modal=page.getByRole('dialog',{name:'设置',exact:true})
    const card=id=>modal.locator('[data-plugin-item-detail="'+id+'"]')
    const input=id=>modal.locator('#plugin-config-'+id)
    const preset=id=>modal.locator('[data-agent-preset-id="'+id+'"] button[aria-pressed="true"]')
    const screenshot=name=>page.screenshot({path:output+'/'+name+'.png',animations:'disabled'})
    const checkErrors=async()=>assert(!/not permitted for this user|overridden by|保存失败/.test(await modal.innerText()),
      'A native setting failed to load or save')
    const openSettings=async()=>{
      await button(page,'设置').click()
      await button(modal,'通用设置').click()
      await modal.getByText('会话默认权限',{exact:true}).waitFor()
      assert.equal(await button(modal,'模型').count(),0)
    }
    // Two native preference rows use the same “简洁” button label.
    const preference=(title,label)=>button(modal.getByText(title,{exact:true}).locator('xpath=../..'),label)
    const codeView=checked=>modal.getByRole('switch',{name:'显示代码工作视图',checked})
    const verifyDisplay=async(settings,changed)=>{
      for(const [title,key,from,before,to,after] of display){
        await preference(title,changed?to:from).waitFor()
        assert.equal(settings['ui-chat'][key],changed?after:before,title)
      }
      await codeView(changed).waitFor()
      assert.equal(settings['ui-settings'].enabled,changed)
      await checkErrors()
    }
    const toggleCodeView=async expected=>{
      await codeView(!expected).click()
      await until(async()=>(await readSettings(page))['ui-settings'].enabled===expected,
        'Code view setting did not persist',8000)
    }
    await openSettings()
    const initial=await readSettings(page)
    await button(modal,'工作区内修改').waitFor()
    assert.equal(initial.permission.defaultPreset,'workspace-write')
    await verifyDisplay(initial,false)
    const preferences=modal.getByRole('region',{name:'会话偏好'})
    await preferences.screenshot({path:output+'/general-defaults.png',animations:'disabled'})
    await page.setViewportSize({width:390,height:844})
    await page.emulateMedia({colorScheme:'dark'})
    await page.locator('body[data-ds-dark-theme]').waitFor()
    await verifyDisplay(initial,false)
    await preferences.screenshot({path:output+'/general-defaults-390-dark.png',animations:'disabled'})
    await page.setViewportSize({width:1440,height:900})
    await page.emulateMedia({colorScheme:'light'})
    assert(!JSON.stringify(initial).includes(service.profile.endpoint))
    assert(!JSON.stringify(initial).includes(service.state.key))
    await verifyBoundary(page)
    assert.deepEqual(await readSettings(page),initial)
    console.log('Managed settings excluded provider namespaces and denied unrelated writes.')

    for(const [title,key,from,,to,after] of display){
      await preference(title,from).click()
      await page.getByRole('menuitem',{name:to,exact:true}).click()
      await until(async()=>(await readSettings(page))['ui-chat'][key]===after,
        'Display setting did not persist: '+key,8000)
    }
    await toggleCodeView(true)
    await button(modal,'运行设置').click()
    for(const {card:id,fields,ns} of runtime){
      const save=button(card(id),'保存')
      for(const [key,,value] of fields)await input(key).fill(String(value))
      await save.click()
      await until(async()=>{
        const current=await readSettings(page)
        return fields.every(([,key,value])=>current[ns]?.[key]===value)
      },'Unpersisted namespace '+ns,10000)
      await checkErrors()
      console.log('Saved',ns)
    }
    await screenshot('runtime')
    await button(modal,'Agent 预设').click()
    await preset('standard').waitFor()
    await modal.locator('[data-agent-preset-id="chat"] button[aria-pressed]').click()
    await preset('chat').waitFor()
    await checkErrors()
    await screenshot('preset')
    console.log('Changed default Agent preset.')
    const verifyRuntime=async()=>{
      const current=await readSettings(page)
      await verifyDisplay(current,true)
      await button(modal,'Agent 预设').click()
      await preset('chat').waitFor()
      await button(modal,'运行设置').click()
      assert.equal(current['agent-preset-registry'].selectedDefault,'chat')
      for(const {ns,fields} of runtime)for(const [key,field,value] of fields) {
        assert.equal(await input(key).inputValue(),String(value))
        assert.equal(current[ns][field],value)
      }
      await checkErrors()
      return current
    }
    await button(modal,'关闭').click()
    await page.reload()
    await page.locator('[data-workthink-name]').first().waitFor({timeout:30000})
    await openSettings()
    await verifyRuntime()
    console.log('Display preferences, Agent preset and runtime settings survived a reload.')
    for(const width of [1440,390])for(const colorScheme of ['light','dark']){
      await page.setViewportSize({width,height:width>500?900:844})
      await page.emulateMedia({colorScheme})
      await page.locator(colorScheme==='dark'?'body[data-ds-dark-theme]':'body:not([data-ds-dark-theme])').waitFor()
      await input('agent-loop-parallel').waitFor()
      await screenshot('runtime-'+width+'-'+colorScheme)
      const area=modal.locator('[data-workthink-runtime]')
      assert(await area.evaluate(x=>x.scrollWidth<=x.clientWidth+1),'The runtime panel overflows at '+width)
      for(const {fields} of runtime)for(const [key,,value] of fields){
        assert.equal(await input(key).inputValue(),String(value))
      }
    }
    await page.setViewportSize({width:1440,height:900})
    await button(modal,'通用设置').click()
    await button(modal,'工作区内修改').click()
    await page.getByText('仅可查看',{exact:true}).last().click()
    await button(modal,'仅可查看').or(modal.getByRole('alert')).first().waitFor()
    await checkErrors()
    await button(modal,'仅可查看').waitFor()
    await screenshot('permission')
    console.log('Changed new-session permission.')

    await button(modal,'账户').click()
    await button(modal,'退出登录').click()
    await page.waitForURL(cfg.origin+'/login')
    await restartConfiguredWorkspace(cfg,pool,await lab.row(user.name))
    await page.fill('#username',user.name)
    await page.fill('#password',user.password)
    await page.click('#submit')
    await page.locator('[data-workthink-name]').first().waitFor({timeout:30000})
    await openSettings()
    await button(modal,'仅可查看').waitFor()
    const current=await verifyRuntime()
    assert.equal(current.permission.defaultPreset,'read-only')
    await verifyBoundary(page)
    assert.deepEqual(await readSettings(page),current)
    await button(modal,'通用设置').click()
    await toggleCodeView(false)
    assert.deepEqual(errors,[])
    assert.equal(service.state.requests,0)
    console.log('Permission, display preferences, preset and runtime settings survived workspace restart and sign-in.')

    // Simulate an old image that persisted bad values in this disposable home.
    await page.close()
    const row=await lab.row(user.name)
    await docker(['exec','-i',row.container_id,'node','--input-type=module'],{input:`
      import {readFileSync,writeFileSync} from 'node:fs'
      import {parseDocument} from 'yaml'
      const file=process.env.WORKTHINK_HOME+'/profiles/web/cordis.patch.yml'
      const doc=parseDocument(readFileSync(file,'utf8'))
      for (const [id,key,value] of [['permission','defaultPreset','missing'],
        ['ui-chat','transcriptView',null],['ui-chat','linkOpening','new-tab'],
        ['agent-preset-registry','selectedDefault','missing'],['bash-sandbox','timeoutMs',0]]) {
        const i=doc.contents.items.findLastIndex(item=>item.get('id')===id)
        doc.setIn([i,'config',key],value)
      }
      writeFileSync(file,String(doc)+"\\n- id: preset-minimal\\n  disabled: !!js process.platform === 'linux'\\n")`})
    await restartConfiguredWorkspace(cfg,pool,row)
    page=await user.open()
    const repaired=await readSettings(page)
    assert.equal(repaired.permission.defaultPreset,'read-only')
    assert.deepEqual(repaired['ui-chat'],{...current['ui-chat'],transcriptView:'compact',linkOpening:'sidebar'})
    assert.equal(repaired['agent-preset-registry'].selectedDefault,'standard')
    assert.equal(repaired['bash-sandbox'].timeoutMs,60000)
    assert.equal(repaired['bash-sandbox'].maxOutputBytes,56000)
    const disabled=await settingsRpc(page,'settings/update',{ns:'agent-preset-registry',patch:{selectedDefault:'minimal'}})
    assert.equal(disabled.error?.code,'forbidden')
    assert.equal((await readSettings(page))['agent-preset-registry'].selectedDefault,'standard')
    assert((await settingsRpc(page,'settings/update',{ns:'agent-preset-registry',patch:{selectedDefault:'chat'}})).ok)
    console.log('Legacy invalid settings recovered without escalating permissions or locking future edits.')
  } catch(error) {
    if(page&&!page.isClosed()) {
      await page.screenshot({path:output+'/failure.png'}).catch(()=>{})
      const modal=page.getByRole('dialog',{name:'设置',exact:true})
      if(await modal.isVisible())console.log('Settings diagnostic', (await modal.ariaSnapshot()).slice(-1100))
    }
    throw error
  } finally {
    await browser.close()
    service.server.closeAllConnections()
    service.server.close()
  }
})
