import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import dns from 'node:dns'
import { promisify } from 'node:util'
import { explainModelError } from '../../plugins/office-ui/index.js'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { token } from '../../apps/platform/src/shared.mjs'
import { openSecret,seal } from '../../apps/platform/src/vault.mjs'
import { resolveServer } from '../../apps/platform/src/service-network.mjs'
import { UsageTap,beginUsage } from '../../apps/scheduler/src/usage.mjs'
import { checkedReply } from '../../apps/scheduler/src/model-response.mjs'
import { managedProfile,verifyIntake } from '../../apps/scheduler/src/model-profile.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { manageProvider,validateProvider,probeProvider,upstreamURL,selectionFor } from '../../apps/scheduler/src/providers.mjs'

const profile={label:'模拟模型',protocol:'openai-completions',endpoint:'https://example.invalid/v1/',
  defaultModel:'report/v2',models:[{id:'report/v2',name:'报表',contextWindow:65536,maxTokens:4096}]}
const validate=overrides=>validateProvider({...profile,...overrides})
const model=overrides=>({models:[{...profile.models[0],...overrides}]})

test('managed model configuration separates identifiers, destination and protocol without requiring prices',async()=>{
  assert.deepEqual(validate(model({prices:[1,2,3]})).models,profile.models)
  const url=upstreamURL(validate())
  assert.equal(url,'https://example.invalid/v1/chat/completions')
  assert.equal(upstreamURL(validate({protocol:'anthropic-messages'})),'https://example.invalid/v1/messages')
  assert.equal(upstreamURL(validate({endpoint:'http://127.0.0.1:8082',protocol:'anthropic-messages'})),'http://127.0.0.1:8082/v1/messages')
  for(const endpoint of ['http://example.invalid/v1','http://localhost:11434','http://[::1]:8080/v1',
    'http://192.168.1.100:8000/v1','http://10.0.0.1/v1','http://172.16.0.1:8000/v1'])
    assert.equal(upstreamURL(validate({endpoint})),endpoint+'/chat/completions')
  for(const endpoint of ['https://user@example.invalid','https://example.invalid?token=x','https://example.invalid/#x',
    'http://user:pass@example.invalid','http:example.invalid','file:///etc','https://example.invalid/v1/messages',
    'http://example.invalid/v1/models','https://example.invalid/models/',
    'https://example.invalid/chat/completions','https://example.invalid/\\evil','https://example.invalid/other target'])
    assert.throws(()=>validate({endpoint}),{status:400},endpoint)
  for(const item of [{defaultModel:'missing'},{models:[...profile.models,...profile.models]},model({contextWindow:512}),
    model({id:'unexpected\n'}),{protocol:'other'},model({maxTokens:0})])
    assert.throws(()=>validate(item),{status:400})
  const key=token()
  const fail=async()=>new Response(JSON.stringify({error:{message:key}}),{status:200})
  await assert.rejects(probeProvider(validate(),key,fail),err=>err.status===502&&!err.message.includes(key))
  const post=async(target,options)=>{
    assert.equal(target,url)
    assert.equal(options.redirect,'error')
    assert.equal(options.method,'POST')
    assert.equal(options.headers['content-type'],'application/json')
    assert.equal(options.headers.authorization,'Bearer '+key)
    const input=JSON.parse(options.body)
    assert.equal(input.model,profile.defaultModel)
    assert.equal(input.stream,false)
    assert(!options.body.includes(key))
    return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:'OK'}}]}))
  }
  await probeProvider(validate(),key,post)
})

test('model services reject special addresses, privileged loopback ports and platform ports',()=>{
  for(const host of ['0.0.0.0','0.1.2.3','169.254.169.254','224.0.0.1','[::]','[fe80::1]','[ff02::1]',
    '[::ffff:169.254.169.254]','[::ffff:224.0.0.1]'])
    assert.throws(()=>validate({endpoint:'http://'+host+':8080/v1'}),{status:400},host)
  for(const endpoint of ['http://127.0.0.1:81','http://localhost','https://[::1]','http://[::ffff:127.0.0.1]:81'])
    assert.throws(()=>validate({endpoint}),{status:400},endpoint)
  for(const port of [2375,2376,3080,3090,3091,5432])
    assert.throws(()=>validate({endpoint:'https://example.invalid:'+port}),{status:400},String(port))
})

test('model sockets reject mixed DNS answers and implicit loopback before sending a request',async t=>{
  const local={address:'127.0.0.1',family:4},privateIp={address:'10.1.1.2',family:4}
  let answers=[privateIp]
  const lookup=t.mock.method(dns,'lookup',(_host,options,done)=>{
    assert.equal(options.all,true)
    queueMicrotask(()=>done(null,answers))
  })
  const resolve=promisify(resolveServer)
  assert.deepEqual(await resolve('models.invalid',{all:true}),[privateIp])
  answers=[local]
  await assert.rejects(resolve('models.invalid',{}),/unavailable/)
  answers=[privateIp,{address:'fe80::1',family:6}]
  for(const action of ['listModels','test']){
    const body={...profile,action,key:token(),endpoint:'http://models.invalid:8000/v1'}
    const before=lookup.mock.callCount()
    await assert.rejects(manageProvider({},null,body),{status:502})
    assert(lookup.mock.callCount()>before)
  }
})

test('model discovery allows short credential substrings in identifiers, names and pagination',async()=>{
  const key='1',root='http://example.invalid/gateway'
  const local={id:'deepseek-r1/v2',name:'内网 1 v2',contextWindow:4096}
  for(const [protocol,endpoint,cursor] of [
    ['openai-completions',root+'/v1/','after'],['anthropic-messages',root,'after_id']
  ]){
    const calls=[]
    const send=async(url,options)=>{
      calls.push({url:new URL(url),...options})
      return calls.length===1?Response.json({has_more:true,last_id:local.id,data:[
        {id:'report/v2',display_name:'报表',context_window:65536,max_output_tokens:4096,owned_by:'internal'},
        {id:local.id,name:local.name,max_model_len:local.contextWindow},
      ]}):Response.json({data:[{id:'report/v2'},{id:'bad id'},{id:'m2',context_window:-1}]})
    }
    const body={action:'listModels',protocol,endpoint,key,headers:{'X-Version':'v2'}}
    const result=await manageProvider({},null,body,send)
    assert.deepEqual(result,{models:[profile.models[0],local,{id:'m2'}]})
    assert.equal(calls.length,2)
    assert.equal(calls[0].url.href,root+'/v1/models')
    assert.equal(calls[1].url.searchParams.get(cursor),local.id)
    for(const {url,method,headers,redirect,body} of calls){
      assert.equal(url.origin+url.pathname,root+'/v1/models')
      assert.equal(method??'GET','GET')
      assert.equal(body,undefined)
      assert.equal(redirect,'error')
      assert.equal(headers['x-version'],'v2')
      assert.equal(headers.accept,'application/json')
      assert(!new Headers(headers).has('content-type'))
      if(protocol==='openai-completions')assert.equal(headers.authorization,'Bearer '+key)
      else {
        assert.equal(headers['x-api-key'],key)
        assert.equal(headers['anthropic-version'],'2023-06-01')
      }
    }
  }
})

test('model listing distinguishes empty catalogs from upstream errors and bounds pagination and size',async()=>{
  const key=token(),body={action:'listModels',protocol:profile.protocol,endpoint:profile.endpoint,key}
  const list=send=>manageProvider({},null,body,send)
  assert.deepEqual((await list(()=>Response.json({data:[]}))).models,[])
  for(const [status,hint] of [[403,/权限/],[404,/模型列表接口/]])
    await assert.rejects(list(()=>new Response(key,{status})),
      err=>err.status===502&&hint.test(err.message)&&!err.message.includes(key))
  let pages=0
  for(const send of [
    ()=>new Response(key),()=>Response.json({error:key,data:[]}),()=>Response.json({data:[{id:'sk-'+key}]}),
    ()=>Response.json({data:[{id:'m'}],has_more:++pages<=2,last_id:'m'}),
    url=>Response.json({data:[{id:'m'}],has_more:!new URL(url).search,last_id:'m',extra:'x'.repeat(512*1024)})
  ])await assert.rejects(list(send),err=>err.status===502&&!err.message.includes(key))
})

test('an employee default must be explicitly granted, available and unique',async()=>{
  const options=['a','b'].map(binding=>({...profile,binding,enabled:true,configured:true}))
  const catalog={query:async()=>({rows:options})}
  const a='a/report/v2',b='b/report/v2'
  const receive=(models,preferred)=>selectionFor(catalog,{models,preferred})
  await assert.rejects(receive([a],b),{status:400})
  await assert.rejects(receive([a,a],a),{status:409})
  const result=await receive([b,a],b)
  assert.equal(result.preferred,b)
  assert.equal(result.routes.length,2)
  assert(!JSON.stringify(result).includes('example.invalid'))
  options[1].enabled=false
  await assert.rejects(receive([b,a],b),{status:409})
  options[0].configured=false
  await assert.rejects(receive([a],a),{status:409})
})

test('a legacy catalog still lists granted alternatives without inventing a default',()=>{
  const routes=[{...profile,binding:'sample'}]
  const unselected=managedProfile({routes,preferred:null},4321)
  assert.match(unselected,/wt-sample/)
  assert.match(unselected,/report\/v2/)
  assert(!unselected.includes('agent-default-model'))
  assert(!unselected.includes('example.invalid'))
  const explicit=managedProfile({routes,preferred:'sample/report/v2'},4321)
  assert.match(explicit,/agent-default-model/)
  assert.match(explicit,/"provider":"wt-sample","model":"report\/v2"/)
})

test('a stale publication or interrupted archive refuses synchronization and restart before Docker',async()=>{
  const expected={id:'workspace',generation:4}
  verifyIntake(expected,{...expected})
  for(const intake of [null,{...expected,id:'different'},{...expected,generation:5}])
    assert.throws(()=>verifyIntake(expected,intake),/workspace changed/)
  const row={...expected,owner_id:'user',volume_id:'home',container_id:'same',started_at:'before'}
  for(const rows of [[],[{archive_error:true}]]) {
    const pool={query:async(sql,args)=>{
      assert.match(sql,/w\.generation=\$4/)
      assert.deepEqual(args,['workspace','user','home',4,'same','before'])
      return {rows}
    }}
    await assert.rejects(restartConfiguredWorkspace({},pool,row),{status:409})
  }
})

test('sealed secrets are bound to deployment, integration type and identity',()=>{
  const key=token(),secret=token()
  const encrypted=seal(key,'model:a',secret)
  assert(!encrypted.includes(secret))
  assert.notEqual(seal(key,'model:a',secret),encrypted)
  assert.equal(openSecret(key,'model:a',encrypted),secret)
  assert.throws(()=>openSecret(key,'model:b',encrypted))
  assert.throws(()=>openSecret(key,'mcp:a',encrypted))
  assert.throws(()=>openSecret(token(),'model:a',encrypted))
  assert.throws(()=>openSecret(key,'model:a',encrypted.slice(2)))
})

async function measure(body,protocol='openai-completions',streaming=true) {
  const tap=new UsageTap(streaming,protocol)
  for await(const part of Readable.from(body).pipe(tap))assert(part)
  return tap.totals()
}
const split=raw=>Array.from(Buffer.from(raw),n=>Buffer.from([n]))
const frames=items=>split(items.map(item=>'data: '+(typeof item==='string'?item:JSON.stringify(item))+'\r\n\r\n').join(''))
test('Chat Completions streaming measures only final totals and leaves missing or partial usage unresolved',async()=>{
  const usage={prompt_tokens:42,completion_tokens:7,prompt_tokens_details:{cached_tokens:11}}
  const data={choices:[],usage}
  const answer={input:31,cached:11,output:7}
  assert.deepEqual(await measure(frames([data,data,'[DONE]'])),answer)
  assert.deepEqual(await measure(split(JSON.stringify(data)),'openai-completions',false),answer)
  for(const list of [[data],[{choices:[]},'[DONE]'],[{usage:{...usage,prompt_tokens:10}},'[DONE]'],
    [{usage:{prompt_tokens:77}},'[DONE]'],[data,{error:{message:'on hold'}},'[DONE]']])
    assert.equal(await measure(frames(list)),undefined)
  const args={model:'deepseek-flash',max_tokens:4}
  for(const values of [{max_tokens:null},{max_tokens:-1},{max_tokens:1.5},{max_tokens:99999999},{n:2},{max_completion_tokens:4}])
    assert.equal((await beginUsage(null,{}, {...args,...values})).denied,400)
})
test('Messages initial output zero cannot settle a response missing final output usage',async()=>{
  const start={type:'message_start',message:{usage:{input_tokens:13,output_tokens:0}}}
  const delta={type:'content_block_delta',delta:{text:'已计算'}}
  const stop={type:'message_stop'}
  const usage={type:'message_delta',usage:{output_tokens:4}}
  const totals=items=>measure(frames(items),'anthropic-messages')
  assert.equal(await totals([start,delta,stop]),undefined)
  assert.equal(await totals([start,delta,usage]),undefined)
  assert.deepEqual(await totals([start,delta,usage,stop]),{input:13,output:4,cached:0})
})

test('provider JSON and SSE errors, split secrets and auxiliary headers stay outside employee responses',async()=>{
  const key='sk-'+token()
  const collect=async(text,streaming=true)=>{
    const chunks=[]
    try {
      for await(const b of checkedReply(split(text),streaming,key))chunks.push(b)
      return Buffer.concat(chunks).toString()
    } finally {assert(!Buffer.concat(chunks).toString().includes(key))}
  }
  const raw=JSON.stringify({error:{message:'failed: '+key}})
  await assert.rejects(collect(raw,false),/异常响应/)
  await assert.rejects(collect('data: '+raw+'\n\n'),/异常响应/)
  await assert.rejects(collect('event: error\ndata: {"message":"private"}\r\n\r\n'),/异常响应/)
  await assert.rejects(collect(JSON.stringify({choices:[{text:key}]}).replace('sk-','\\u0073k-'),false),/异常响应/)
  await assert.rejects(collect('data: {"choices":[]}\n\ndata: {"error":"oops"}\n\n'),/异常响应/)
  assert.equal(await collect('id: '+key+'\n: auxiliary '+key+'\n\ndata: {"text":"市区合计"}\n\ndata: [DONE]\n\n'),
    'data: {"text":"市区合计"}\n\ndata: [DONE]\n\n')
})

const tool=(fn,index=0)=>Buffer.from('data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index,function:fn}]}}]})+'\n\n')

test('tool arguments stream before DONE and a closed name cannot receive later fragments',async()=>{
  const first=tool({name:'bash',arguments:''})
  const args=tool({arguments:'{"command":'})
  const late=tool({name:profile.endpoint.slice(1)})
  let sent=0
  function* stream(){
    for(const part of [first,args,late]){sent++;yield part}
  }
  const reply=checkedReply(stream(),true,['test-key',profile.endpoint])
  assert.deepEqual((await reply.next()).value,first)
  assert.equal(sent,2)
  assert.deepEqual((await reply.next()).value,args)
  await assert.rejects(reply.next(),{kind:'unsafe_response'})
})

test('long arguments on a different tool cannot release a pending credential prefix',async()=>{
  const first=tool({name:'bash'}) // trailing h starts the protected endpoint
  const args=Array.from({length:6000},(_,i)=>tool({arguments:i+'文'.repeat(100)},1))
  const end=Buffer.from('data: [DONE]\n\n')
  const read=async(parts,received)=>{
    for await(const chunk of checkedReply(parts,true,['test-key',profile.endpoint]))received.push(chunk)
  }
  const output=[]
  await read([first,...args,end],output)
  assert(Buffer.concat(output).equals(Buffer.concat([first,...args,end])))
  const blocked=[]
  await assert.rejects(read([first,...args,tool({name:profile.endpoint.slice(1)}),end],blocked),{kind:'unsafe_response'})
  assert.equal(blocked.length,0)
  const large=tool({arguments:'x'.repeat(65536)},1)
  await assert.rejects(read([first,...Array(256).fill(large),end],blocked),{kind:'held_limit'})
  const dense=tool({arguments:randomBytes(630000).toString('base64')},1)
  const smallTail=tool({arguments:'x'.repeat(230*1024)},1)
  const parts=[first,dense,dense,dense,smallTail,end]
  const packed=[]
  await read(parts,packed)
  assert(Buffer.concat(packed).equals(Buffer.concat(parts)))
  await assert.rejects(read([first,dense,dense,dense,dense,end],blocked),{kind:'held_limit'})
  assert.equal(blocked.length,0)
})

test('semantic SSE deltas cannot reconstruct a credential across text, thinking or tool frames',async()=>{
  const key='sk-sk-'+token()
  const open=delta=>({choices:[{index:0,delta}]})
  const messages=delta=>({type:'content_block_delta',index:0,delta})
  for(const part of [
    text=>open({content:text}),text=>open({reasoning_content:text}),
    text=>open({tool_calls:[{index:1,function:{arguments:text}}]}),
    text=>messages({text}),text=>messages({thinking:text}),text=>messages({partial_json:text}),
  ]) {
    const protocol=part('').choices?'openai-completions':'anthropic-messages'
    const end=protocol==='openai-completions'?'[DONE]':{type:'message_stop'}
    const received=[]
    const collect=async list=>{
      for await(const chunk of checkedReply(frames(list),true,key,protocol))received.push(chunk)
    }
    await assert.rejects(collect([part('合成内容'),part('sk-'+key.slice(0,12)),part(key.slice(12,-1)),
      part(key.at(-1)),end]),/异常响应/)
    const output=Buffer.concat(received).toString()
    assert(output.includes('合成内容'))
    assert(!output.includes(key.slice(0,12)))
    received.length=0
    const harmless=[part('sk-sk-'),part('正常内容'),part('完整输出'),end]
    await collect(harmless)
    assert.equal(Buffer.concat(received).toString(),Buffer.concat(frames(harmless)).toString().replaceAll('\r\n','\n'))
  }
})

test('managed model hints respect native retries, classification, cancellation and non-managed providers',async()=>{
  const managed='wt-00000000-0000-0000-0000-000000000000'
  const failure=Object.freeze({code:'AUTH',status:403,message:'opaque'})
  const retry={kind:'retry'}
  const send=(overrides={},action)=>explainModelError({provider:managed,failure,...overrides},async()=>action)
  await assert.rejects(send(),/当前模型不可用/)
  await assert.rejects(send({failure:{status:402}}),/余额不足/)
  assert.equal(await send({},retry),retry)
  assert.equal(await send({provider:'deepseek'}),undefined)
  assert.equal(await send({signal:AbortSignal.abort()}),undefined)
  assert.equal(await send({failure:{code:'RATE_LIMIT',status:429}}),undefined)
  assert.equal(failure.code,'AUTH')
  assert.equal(failure.message,'opaque')
})
