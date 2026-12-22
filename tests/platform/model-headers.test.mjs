import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Readable,Writable } from 'node:stream'
import { test } from 'node:test'
import { modelSelection } from '../../apps/platform/src/model-grants.mjs'
import { token } from '../../apps/platform/src/shared.mjs'
import { seal } from '../../apps/platform/src/vault.mjs'
import { modelRelay } from '../../apps/scheduler/src/model-relay.mjs'
import { checkedReply } from '../../apps/scheduler/src/model-response.mjs'
import { manageProvider,probeProvider,resolveManaged,selectionFor,validateProvider } from '../../apps/scheduler/src/providers.mjs'

const key=token(),secret=token(),binding=randomUUID()
const model={id:'m',name:'合成',contextWindow:65536,maxTokens:4096,
  input:['text','image'],reasoningEfforts:{off:null,high:'high'},sampling:{temperature:0}}
const provider={label:'报表',protocol:'openai-completions',defaultModel:'m',endpoint:'https://example.invalid',
  models:[model],config:{retryPolicy:{maxRetries:0},compat:{maxTokensField:'max_completion_tokens'}}}
const validate=headers=>validateProvider({...provider,headers})

test('custom headers reject reserved names, collisions and invalid values without echoing input',()=>{
  for(const name of ['Authorization','X-API-Key','X-Goog-API-Key','Cookie','hOsT','Proxy-Authorization',
    'Metadata-Flavor','X-Aws-Ec2-Metadata-Token',
    'Transfer-Encoding','Connection','Content-Length','Content-Type','TE','Expect','x-forwarded-for',
    'anthropic-version','anthropic-beta','Accept','Sec-test','x-workthink-route','__proto__','bad name','x\r\ny'])
    assert.throws(()=>validate({[name]:secret}),err=>err.status===400&&!err.message.includes(secret))
  for(const value of [null,[],false,{'X-App':secret,'x-app':'collision'},{'X-App':secret+'\nsecond'},
    {'X-App':123},{'X-App':' '.repeat(8)},{'X-App':'a'.repeat(4097)}])
    assert.throws(()=>validate(value),{status:400})
  assert.throws(()=>validateProvider({...provider,config:{headers:{'X-App':secret}}}),{status:400})
  const marked=ordinaryHeaders=>validateProvider({...provider,headers:{'X-App':'prod'},ordinaryHeaders})
  assert.deepEqual(marked(['X-APP']).ordinaryHeaders,['x-app'])
  for(const names of ['x-app',null,['other'],['x-app','X-App'],[1]])
    assert.throws(()=>marked(names),{status:400})
})

test('probe honors model then route compatibility, retains sealed values only on the same target',async()=>{
  const cfg={adminKey:token()},id=randomUUID()
  const old={...provider,id,default_model:model.id,sealed:seal(cfg.adminKey,'model:'+id,key),
    sealed_headers:seal(cfg.adminKey,'model-headers:'+id,{'x-app':secret})}
  const pool={query:async()=>({rows:[old]})}
  const received=[]
  const send=async(url,{headers,body})=>{
    received.push({url,headers,body:JSON.parse(body)})
    return new Response(JSON.stringify({choices:[{message:{role:'assistant'}}]}))
  }
  const run=body=>manageProvider(cfg,pool,{...provider,id,revision:1,action:'test',...body},send)
  await run({})
  await run({headers:{'X-App':''},models:[{...model,compat:{maxTokensField:'max_tokens'}}]})
  await run({headers:{}})
  await run({endpoint:'https://new.invalid',key:token(),headers:{'x-app':token()}})
  await assert.rejects(run({headers:{'X-New':''}}),{status:400})
  await assert.rejects(run({headers:{'X-App':''},ordinaryHeaders:['x-app']}),{status:400})
  for(const headers of [undefined,{'X-App':''}])
    await assert.rejects(run({endpoint:'https://new.invalid',key:token(),headers}),{status:400})
  assert.equal(received.length,4)
  assert.equal(received[0].body.max_completion_tokens,32)
  assert.equal(received[1].body.max_tokens,32)
  assert.equal(received[1].body.max_completion_tokens,undefined)
  assert(received.slice(0,2).every(item=>item.headers['x-app']===secret))
  assert.equal(received[2].headers['x-app'],undefined)
  assert(!JSON.stringify(received[3]).includes(secret))
  await assert.rejects(probeProvider(validate({'X-App':secret}),key,
    async()=>new Response(secret,{status:400})),err=>err.status===502&&!err.message.includes(secret))
})

test('listing models only reuses saved credentials at the same target and revision',async()=>{
  const cfg={adminKey:token()},id=randomUUID(),{protocol,endpoint}=provider
  const old={id,protocol,endpoint,sealed:seal(cfg.adminKey,'model:'+id,key),
    sealed_headers:seal(cfg.adminKey,'model-headers:'+id,{'x-app':secret})}
  const pool={query:async(sql,[target,revision])=>{
    assert.match(sql,/^SELECT .*p\.revision=\$2/)
    return {rows:target===id&&revision===1?[old]:[]}
  }}
  const sent=[]
  const list=(fields={},name='合成')=>manageProvider(cfg,pool,
    {action:'listModels',id,revision:1,protocol,endpoint,headers:{'X-App':''},...fields},(url,{headers})=>{
      assert.equal(url,endpoint+'/models')
      sent.push(headers)
      return Response.json({data:[{id:'m',name}]})
    })
  assert.deepEqual((await list()).models,[{id:'m',name:'合成'}])
  assert.equal(sent[0].authorization,'Bearer '+key)
  assert.equal(sent[0]['x-app'],secret)
  await assert.rejects(list({revision:2}),{status:409})
  await assert.rejects(list({ordinaryHeaders:['x-app']}),{status:400})
  for(const change of [{endpoint:'http://example.invalid'},{protocol:'anthropic-messages'}]){
    await assert.rejects(list({...change,headers:{}}),{status:400})
    await assert.rejects(list({...change,key:token()}),{status:400})
  }
  assert.equal(sent.length,1)
  await assert.rejects(list({},'name-'+secret),err=>err.status===502&&!err.message.includes(secret))
})

test('model discovery rejects exact short secrets and embedded long secrets before following a cursor',async()=>{
  for(const [credential,header,echo] of [['1','v2','1'],['1','v2','v2'],[key,secret,'m-'+key],[key,secret,'m-'+secret]]){
    const body={...provider,action:'listModels',key:credential,headers:{'X-Version':header}}
    for(const page of [{data:[{id:echo}]},{data:[{id:'m',name:echo}]},{data:[{id:'m'}],has_more:true,last_id:echo}]){
      let calls=0
      await assert.rejects(manageProvider({},null,body,()=>{calls++;return Response.json(page)}),{status:502})
      assert.equal(calls,1)
    }
  }
})

test('drafts, saved probes and employee routes all reject protected ports and legacy metadata headers',async t=>{
  const cfg={adminKey:token(),port:43110,adminPort:43111,relayPort:43112},id=randomUUID()
  const old={...provider,id,binding,default_model:model.id,sealed:seal(cfg.adminKey,'model:'+id,key)}
  const pool={options:{port:43113},query:async()=>({rows:[old]})}
  const route=()=>resolveManaged(cfg,pool,{models:[binding+'/m']},{binding,model:'m',protocol:provider.protocol})
  assert.equal((await route()).url,provider.endpoint+'/chat/completions')
  const send=t.mock.fn(()=>Response.error())
  const reject=body=>assert.rejects(manageProvider(cfg,pool,body,send),{status:400})
  for(const port of [cfg.port,cfg.adminPort,cfg.relayPort,pool.options.port]){
    const endpoint='http://127.0.0.1:'+port+'/v1'
    for(const action of ['listModels','save'])await reject({...provider,action,endpoint,key})
  }
  for(const target of [{endpoint:'http://127.0.0.1:'+cfg.relayPort},{endpoint:'http://169.254.169.254'},
    {endpoint:provider.endpoint,sealed_headers:seal(cfg.adminKey,'model-headers:'+id,{'metadata-flavor':secret})}]){
    Object.assign(old,target)
    for(const action of ['test','enable'])await reject({id,revision:1,action})
    await reject({id,revision:1,action:'listModels',endpoint:old.endpoint,protocol:old.protocol})
    await route().then(result=>assert.equal(result,undefined),err=>assert.equal(err.status,400))
  }
  assert.equal(send.mock.callCount(),0)
})

test('omitting headers retains saved classifications unless an explicit empty list protects them all',async()=>{
  const cfg={adminKey:token()},id=randomUUID()
  const old={...provider,id,ordinary_headers:['x-app'],sealed_headers:seal(cfg.adminKey,'model-headers:'+id,{'x-app':'prod'})}
  const saved=[]
  const db={release(){},async query(sql,args){
    if(sql.startsWith('INSERT INTO model_secrets'))saved.push(args[3])
    return {rowCount:1,rows:[old]}
  }}
  const send=async(_url,{headers})=>{
    assert.equal(headers['x-app'],'prod')
    return Response.json({choices:[{message:{role:'assistant'}}]})
  }
  const save=fields=>manageProvider(cfg,{...db,connect:async()=>db},{...provider,action:'save',id,key,revision:1,...fields},send)
  await save({})
  await save({ordinaryHeaders:[]})
  await assert.rejects(save({ordinaryHeaders:['x-app']}),{status:400})
  assert.deepEqual(saved,[['x-app'],[]])
})

test('both discovery paths retain null, false and zero while excluding provider-only connection data',async()=>{
  const {config,models}=validate({'X-App':secret})
  config.compat.supportsUsageInStreaming=false
  const {label,protocol}=provider
  const resource=binding+'/m'
  const extra={endpoint:provider.endpoint,headerNames:['x-app'],sealed_headers:secret}
  const row={binding,label,protocol,...extra,resource,route_config:config,model_spec:models[0]}
  const profile={...row,models,config,enabled:true,configured:true}
  const expected=[{binding,label,protocol,models,config}]
  assert.deepEqual(modelSelection([row,row]).routes,expected)
  const result=await selectionFor({query:async()=>({rows:[profile]})},{models:[resource],preferred:resource})
  assert.deepEqual(result.routes,expected)
})

test('a header echo stays blocked even across overlapping streamed prefixes or JSON escapes',async()=>{
  const secrets=['token-one', 'token-two', 'additional-secret']
  const collect=async(body,streaming=true)=>{
    const received=[]
    try {
      for await(const b of checkedReply([Buffer.from(body)],streaming,secrets))received.push(b)
    } finally {assert.equal(received.length,0)}
  }
  await assert.rejects(collect('{"output":"additional-\\u0073ecret"}',false),/异常响应/)
  for(const field of [
    text=>({reasoning_text:text}),text=>({content:text}),
    text=>({reasoning_details:[{text}]}),text=>({tool_calls:[{index:0,custom:{input:text}}]}),
  ]) {
    const data=['token-','two'].map(text=>'data: '+JSON.stringify({choices:[{delta:field(text)}]})+'\n\n')
    await assert.rejects(collect(data.join('')+'data: [DONE]\n\n'),/异常响应/)
  }
})

test('short header flags allow numeric usage and protocol identifiers but cannot be echoed as text',async()=>{
  const flags=[key,'1','prod','true']
  const collect=async(body,streaming=false)=>{
    const chunks=[]
    for await(const chunk of checkedReply([Buffer.from(body)],streaming,flags))chunks.push(chunk)
    return Buffer.concat(chunks).toString()
  }
  const raw=JSON.stringify({id:'chat-prod-1',model:'report/v1',enabled:true,
    choices:[{index:0,delta:{content:'OK'}}],usage:{prompt_tokens:11,completion_tokens:1}})
  const stream='data: '+raw+'\n\ndata: [DONE]\n\n'
  assert.equal(await collect(raw),raw)
  assert.equal(await collect(stream,true),stream)
  await assert.rejects(collect(raw.replace('OK','\\u0031')),/异常响应/)
  await assert.rejects(collect(raw.replace('OK','echo: prod')),/异常响应/)
  await assert.rejects(collect('data: '+raw.replace('OK','pr')+'\n\n'+stream.replace('OK','od'),true),/异常响应/)
})

// Exercise the actual HTTP handler and usage tap without opening a socket.
async function dispatch({openai=false,headers={},ordinaryHeaders,config={},payload={},reply}) {
  const protocol=openai?'openai-completions':'anthropic-messages'
  const bearer='wt_'+randomUUID()+'_'+token()
  let sent,ledger
  const db={release(){},async query(sql,values){
    if(sql.startsWith('UPDATE model_usage'))ledger=values
    return {rows:[{id:randomUUID()}],rowCount:1}
  }}
  const auth=async()=>({key,headers,ordinaryHeaders,config,provider:{id:binding,protocol},profile:model})
  const send=async(_url,request)=>{
    sent={headers:request.headers,body:JSON.parse(request.body)}
    return new Response(reply,{headers:{'content-type':payload.stream===false?'application/json':'text/event-stream'}})
  }
  const server=modelRelay(auth,send,{...db,connect:async()=>db})
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({model:model.id,stream:true,messages:[],...payload}))]),{
    method:'POST',url:'/provider/'+binding+'/v1/'+(openai?'chat/completions':'messages'),
    headers:{'content-type':'application/json','x-api-key':bearer,authorization:'Bearer '+bearer,
      'anthropic-beta':'automatic','x-app':'untrusted'},
  })
  const chunks=[]
  const res=Object.assign(new Writable({write(chunk,_encoding,done){chunks.push(chunk);done()}}),{
    setHeader(){},writeHead(code){this.statusCode=code},statusCode:200,
  })
  await server.listeners('request')[0](req,res)
  return {sent,ledger,status:res.statusCode,body:Buffer.concat(chunks).toString()}
}

test('only explicitly ordinary header values pass through text and SSE, even across deltas',async()=>{
  const headers={'x-version':'1','x-env':'prod','x-app':'workthink','x-secret':secret}
  const ordinaryHeaders=['x-version','x-env','x-app']
  for(const openai of [true,false])for(const stream of [true,false]){
    const call=(parts,ordinary=ordinaryHeaders)=>{
      const frame=text=>openai?{choices:[{delta:{content:text}}]}:{type:'content_block_delta',delta:{text}}
      const end=openai?'[DONE]':'{"type":"message_stop"}'
      const reply=stream?parts.map(s=>'data: '+JSON.stringify(frame(s))+'\n\n').join('')+'data: '+end+'\n\n':
        JSON.stringify(frame(parts.join('')))
      return dispatch({openai,headers,ordinaryHeaders:ordinary,payload:{stream},reply})
    }
    const response=await call(['2026年表 1 · pr','od · workthink'])
    assert.equal(response.status,200)
    assert.match(response.body,/workthink/)
    assert.equal(response.sent.headers['x-env'],'prod')
    assert.equal((await call(['1'],[])).status,502)
    for(const value of [key,secret]){
      const blocked=await call([value.slice(0,10),value.slice(10)])
      assert.equal(blocked.status,502)
      assert(!blocked.body.includes(value.slice(0,10)))
    }
  }
})

test('probes cap long timeouts, keep shorter limits and cancel before writing',async t=>{
  const timers=[]
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal,'timeout',ms=>{timers.push(ms);return timeout(ms)})
  const ok=()=>new Response(JSON.stringify({choices:[{message:{role:'assistant'}}]}))
  for(const timeoutMs of [undefined,9000,600000,2147483647])
    await probeProvider({...provider,config:{timeoutMs}},key,ok)
  assert.deepEqual(timers,[12000,9000,30000,30000])
  await dispatch({openai:true,config:{timeoutMs:2147483647},reply:'data: [DONE]\n\n'})
  assert.equal(timers.at(-1),600000)
  const controller=new AbortController()
  const send=async(_url,init)=>{
    controller.abort()
    assert(init.signal.aborted)
    return ok()
  }
  const pool={connect:()=>assert.fail('cancelled save must not start a transaction')}
  await assert.rejects(manageProvider({},pool,{...provider,action:'save',key},send,controller.signal),{name:'AbortError'})
  assert(controller.signal.aborted)
})

test('a cancelled fetch or body read preserves the caller abort and reports deadlines as 504',async()=>{
  const pool={connect:()=>assert.fail('aborted probe must not write')}
  for(const action of ['save','listModels'])for(const stage of ['fetch','body'])for(const timedOut of [false,true]){
    const controller=new AbortController()
    const abort=signal=>{
      controller.abort(timedOut?new DOMException('deadline','TimeoutError'):undefined)
      signal.throwIfAborted()
    }
    const send=async(_url,{signal})=>{
      if(stage==='fetch')abort(signal)
      return new Response(new ReadableStream({pull(){abort(signal)}}))
    }
    await assert.rejects(manageProvider({},pool,{...provider,action,key},send,controller.signal),
      error=>timedOut?error.status===504&&error.message.includes('超时'):error===controller.signal.reason)
  }
})

test('a cancelled save rolls back even if the browser closes while waiting for a row lock',async()=>{
  const cfg={adminKey:token()},id=randomUUID(),controller=new AbortController()
  const sql=[]
  const db={release(){},async query(query){
    if(query.includes('FOR UPDATE'))controller.abort()
    sql.push(query.split(' ')[0])
    return {rowCount:1,rows:[{...provider,id}]}
  }}
  const send=async()=>new Response(JSON.stringify({choices:[{message:{role:'assistant'}}]}))
  const body={...provider,id,revision:1,action:'save',key}
  await assert.rejects(manageProvider(cfg,{...db,connect:async()=>db},body,send,controller.signal),{name:'AbortError'})
  assert.deepEqual(sql,['SELECT','BEGIN','SELECT','ROLLBACK'])
})

test('the overall deadline returns 504 before probing and rolls back a pending commit',async()=>{
  const reason=new DOMException('deadline','TimeoutError'),controller=new AbortController()
  const body={...provider,action:'save',key}
  const sql=[]
  const db={release(){},async query(query){
    sql.push(query.split(' ')[0])
    if(query.startsWith('INSERT INTO activity'))controller.abort(reason)
  }}
  const send=()=>Response.json({choices:[{message:{role:'assistant'}}]})
  const save=signal=>manageProvider({adminKey:token()},{connect:async()=>db},body,send,signal)
  await assert.rejects(save(AbortSignal.abort(reason)),{status:504})
  assert.deepEqual(sql,[])
  await assert.rejects(save(controller.signal),{status:504})
  assert.deepEqual(sql,['BEGIN','INSERT','INSERT','INSERT','ROLLBACK'])
})

test('Messages uses admin beta features ahead of the native fallback and never forwards caller secrets',async()=>{
  const reply='data: {"type":"message_stop"}\n\n'
  const automatic=await dispatch({reply})
  assert.equal(automatic.sent.headers['anthropic-beta'],'automatic')
  assert.equal(automatic.sent.headers['x-app'],undefined)
  const headers={'anthropic-beta':'declared','x-app':secret}
  const result=await dispatch({reply,headers})
  assert.equal(result.status,200)
  assert.equal(result.sent.headers['anthropic-beta'],'declared')
  assert(result.sent.headers['x-app']===secret&&result.sent.headers['x-api-key']===key)
  assert.equal(result.sent.headers.authorization,undefined)
})

test('OpenAI respects opt-out from stream usage options and retains hard limits and once-only counts',async()=>{
  const config={compat:{maxTokensField:'max_completion_tokens',supportsUsageInStreaming:false}}
  const call=payload=>dispatch({openai:true,config,payload,reply:'data: [DONE]\n\n'})
  const result=await call({max_tokens:300,stream_options:{include_usage:true}})
  assert.equal(result.status,200)
  assert.equal(result.sent.body.max_completion_tokens,300)
  assert.equal(result.sent.body.max_tokens,undefined)
  assert.equal(result.sent.body.stream_options,undefined)
  assert.equal(result.ledger[1],'incomplete')
  for(const body of [{max_tokens:4097},{max_completion_tokens:4097},{max_completion_tokens:1,max_tokens:1}]) {
    const denied=await call(body)
    assert.equal(denied.status,400)
    assert.equal(denied.sent,undefined)
  }
  const frame='data: {"choices":[{"usage":{"prompt_tokens":6,"cached_tokens":2,"completion_tokens":3}}]}\n\n'
  const counted=await dispatch({openai:true,reply:frame+frame+'data: [DONE]\n\n'})
  assert.deepEqual(counted.ledger.slice(1),['success',200,4,2,3])
})
