import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { invite } from '../../apps/scheduler/src/cli.mjs'
import { configureModel, restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { authorizeModel, modelRelay, relayLive, relayHost, reserveRelayPort, workspaceCatalog } from '../../apps/scheduler/src/model-relay.mjs'
import { until, withLab } from './platform-lab.mjs'
import { post } from './platform-access.mjs'
import { setModelScope } from '../../apps/scheduler/src/usage.mjs'
import { overdue } from './overdue.mjs'

function stream(model,late) {
  const events = [
    {type:'message_start',message:{id:'msg_local',type:'message',role:'assistant',model,
      content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:14,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:0,delta:{type:'text_delta',text:late?'逾期核对结果为 34.19 元。':'离线模型已连接。'}},
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:8}},
    {type:'message_stop'},
  ]
  return new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
    {headers:{'content-type':'text/event-stream'}})
}

// Reserve the QA port before the scheduler. Only this in-process fake can
// receive the synthetic official calls, including during the second boot.
let authorize,upstream,catalog
const relay=modelRelay(access=>authorize?.(access),(...args)=>upstream(...args),undefined,key=>catalog?.(key))
try {
await withLab(async ({cfg,pool,row})=>{
  const browser = await chromium.launch({channel:process.env.WORKTHINK_BROWSER || 'chrome',headless:true})
  const name='pilot-model'
  const key='test-'+randomBytes(25).toString('hex')
  let lastAccess, forwarded = 0, received = 0
  try {
    const user=await browser.newContext({locale:'zh-CN',baseURL:cfg.origin})
    const invitation=await invite(pool,name)
    const activation=await post(user,cfg.origin,'/platform/activate',{invitation,password:randomBytes(18).toString('hex')})
    assert.equal(activation.status(),200)
    assert.equal((await post(user,cfg.origin,'/platform/workspace/ensure')).status(),202)
    await until(async()=>(await row(name)).state==='ready','No personal container',90000)
    await writeFile(join(cfg.state,'.credentials.yaml'),'version: 1\nrefs:\n  DEEPSEEK_API_KEY: '+key+'\n',{flag:'wx',mode:0o600})
    const record=await configureModel(cfg,pool,name,'platform')
    await setModelScope(pool,name,'pro',false)
    console.log('Applied scoped model configuration')
    // Only a synthetic provider, bound to this lab. Never contact a cloud service.
    const observed=[]
    catalog=access=>workspaceCatalog(cfg,pool,access)
    authorize=async access=>{
      received++
      assert(access && access!==key)
      lastAccess=access
      const state=(await row(name)).state
      const authorized=await authorizeModel(cfg,pool,access)
      observed.push({state,allowed:!!authorized})
      return authorized
    }
    upstream=async (url,options)=>{
      assert.equal(url,'https://api.deepseek.com/anthropic/v1/messages')
      assert(options.headers['x-api-key']===key)
      const data=[]
      for await(const chunk of options.body) data.push(chunk)
      const payload=JSON.parse(Buffer.concat(data))
      assert(payload.messages.length>0)
      assert(!JSON.stringify(payload).includes(key))
      assert.equal(payload.model,'deepseek-v4-pro')
      forwarded++
      return stream(payload.model,JSON.stringify(payload.messages).includes('CHECK-LATE-WAKE'))
    }
    assert(await relayLive(cfg))
    // The official adapter is enabled in the current container without restarting.
    assert.equal((await row(name)).generation,record.generation)
    const page=await user.newPage()
    await page.goto('/')
    await page.locator('[data-workthink-name]').first().waitFor({timeout:45000})
    for (const title of ['预览版说明','开始使用']) {
      const button=page.getByRole('dialog',{name:title}).getByRole('button',{name:title==='开始使用'?'关闭':'继续',exact:true})
      if(await button.waitFor({timeout:1400}).then(()=>true,()=>false)) await button.click()
    }
    await page.getByText('DeepSeek-V4-Pro',{exact:true}).first().waitFor({timeout:15000})
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText('请回答模型是否已连接。')
    await page.getByRole('button',{name:'发送消息',exact:true}).click()
    await page.getByText('离线模型已连接。',{exact:true}).first().waitFor({timeout:20000}).catch(async error=>{
      const body=await page.locator('body').innerText()
      console.log('Diagnostic codes',body.match(/MISSING_CREDENTIAL|INVALID_CREDENTIAL|API_ERROR|ECONNREFUSED|ERR_[A-Z_]+|HTTP \d{3}|处理失败/g),{received,forwarded})
      throw error
    })
    assert(forwarded>0)
    assert(await authorizeModel(cfg,pool,lastAccess)===key)
    console.log('DSH native adapter, isolated container, relay and streamed answer passed')
    const late=await authorizeModel(cfg,pool,lastAccess,true,{model:'deepseek-v4-pro'})
    await setModelScope(pool,name,'flash',false)
    assert(!await late.current())
    await setModelScope(pool,name,'pro',true)
    assert(!await late.current())
    await setModelScope(pool,name,'pro',false)
    assert(await late.current())
    const initialAccess=lastAccess
    await overdue({cfg,pool,row,name,page,user,observed})
    assert.notEqual(initialAccess,lastAccess)
    assert.equal(await authorizeModel(cfg,pool,initialAccess),undefined)
    assert(await authorizeModel(cfg,pool,lastAccess)===key)
    console.log('Official adapter synchronized live and rejected the previous generation after a scheduled wake')
    const previous=await configureModel(cfg,pool,name,'off')
    assert.equal(await authorizeModel(cfg,pool,lastAccess),undefined)
    await restartConfiguredWorkspace(cfg,pool,previous)
    assert.equal((await row(name)).volume_id,record.volume_id)
    console.log('Revocation invalidated the workspace grant')
  } finally {
    await browser.close()
  }
},{beforeUp:async cfg=>{
  relay.listen(await reserveRelayPort(cfg),relayHost(cfg))
  await once(relay,'listening')
}})
}finally{
  relay.close()
  relay.closeAllConnections()
}
