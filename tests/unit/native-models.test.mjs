// npm run setup prepares the two hash-checked, managed-only DSH extensions.
// All provider I/O ends in a synthetic SSE response inside this test process.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import { LlmRuntime, createUserMessage, createAssistantMessage } from '@deepseek-ai/dsh-llm'
import * as pi from '@deepseek-ai/dsh-llm-pi-ai'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { SessionDataService, ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import * as compact from '@deepseek-ai/dsh-command-compact'
import { beginUsage } from '../../apps/scheduler/src/usage.mjs'
import { bindModelCatalog, compactPolicies } from '../../plugins/models/models.js'
import { protectManagedModels } from '../../plugins/models/index.js'
import * as official from '../../plugins/models/official.js'

const summary='Invoice 27 total 34'
const protocols=['openai-completions','anthropic-messages']
const penalties={frequency_penalty:0,presence_penalty:-0.5,repetition_penalty:1.1,top_p:0.8}
const routeFor=binding=>({provider:'wt-'+binding,model:'sample'})
const question={role:'user',content:[{type:'text',text:'hello'}]}
function service(protocol) {
  const openai=protocol===protocols[0]
  return {protocol,label:'Synthetic',binding:crypto.randomUUID(),
    config:{retryPolicy:{mode:'normal',maxRetries:0},reasoning:'medium'},
    models:[
      {id:'sample',name:'Sample',contextWindow:65536,maxTokens:4096,input:['text','image'],
        reasoningEfforts:{off:null,medium:'medium',high:'high'},sampling:{temperature:0,...openai?penalties:{}}},
      {id:'plain',name:'Plain',contextWindow:400000,maxTokens:32015,reasoningEfforts:false,sampling:{top_p:0.45}},
    ]}
}

function response(openai) {
  const base={id:'chatcmpl-pilot',object:'chat.completion.chunk',created:1,model:'sample'}
  const msgs=openai?[
    {...base,choices:[{index:0,delta:{role:'assistant',content:summary},finish_reason:null}]},
    {...base,choices:[{index:0,delta:{},finish_reason:'stop'}]},
    {...base,choices:[],usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30}},'[DONE]'
  ]:[
    {type:'message_start',message:{id:'msg_pilot',type:'message',role:'assistant',model:'sample',
      content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:20,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:0,delta:{type:'text_delta',text:summary}},
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:10}},
    {type:'message_stop'},
  ]
  const sse=msgs.map(m=>(m.type?'event: '+m.type+'\n':'')+'data: '+(typeof m==='string'?m:JSON.stringify(m))+'\n\n').join('')
  return new Response(sse,{headers:{'Content-Type':'text/event-stream'}})
}

async function fixture(t) {
  const ctx=new Context()
  const llm=new LlmRuntime(ctx)
  const env=process.env.WORKTHINK_MANAGED
  process.env.WORKTHINK_MANAGED='1'
  t.after(async()=>{
    if(env===undefined)delete process.env.WORKTHINK_MANAGED
    else process.env.WORKTHINK_MANAGED=env
    await ctx.fiber.dispose()
  })
  const state={routes:protocols.map(service),access:'synthetic',port:4012}
  ctx.provide('credentials',{resolve:async()=>({value:state.access}),set:async()=>{},unset:async()=>{}})
  let selection={provider:'deepseek-official',model:'deepseek-flash'}
  ctx.provide('agentDefaultModel',{currentSelection:()=>selection,saveSelection:async next=>{selection=next}})
  pi.apply(ctx,pi.Config({providers:{personal:{api:'openai-completions',baseURL:'https://mock.invalid',models:[{id:'other'}]}}}))
  const sync=bindModelCatalog(ctx,async()=>structuredClone(state))
  const refresh=async()=>assert(await sync())
  await refresh()
  protectManagedModels(ctx)
  const sent=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const req=new Request(url,init)
    assert.equal(new URL(req.url).host,'host.docker.internal:4012')
    sent.push(await req.json())
    return response(req.url.includes('chat/completions'))
  })
  const send=async(route,extra={})=>{
    const before=sent.length
    for await(const c of llm.stream({...route,messages:[question],...extra}))
      if(c.type==='finish')assert.equal(c.reason.kind,'stop',c.reason.failure?.message)
    assert.equal(sent.length,before+1)
    return sent.at(-1)
  }
  return {ctx,llm,state,refresh,sent,send}
}

test('a newly mounted official picker sees the current family without waiting for another change',async t=>{
  const {ctx,llm,state,refresh}=await fixture(t)
  ctx.provide('deepseekAuth',{connect:()=>()=>{},authorize:async()=>({headers:{}})})
  state.official='synthetic'
  state.family='pro'
  await refresh()
  const mount=()=>ctx.inject(['llm','deepseekAuth'],fork=>official.apply(fork,official.Config({
    baseURL:'http://host.docker.internal:4012/anthropic',
  })))
  const ids=async()=>(await llm.listModels('deepseek-official')).map(model=>model.id)
  const first=await mount()
  assert.deepEqual(await ids(),['deepseek-v4-pro'])
  state.family='flash'
  await refresh()
  assert.deepEqual(await ids(),['deepseek-flash'])
  await first.dispose()
  await mount()
  assert.deepEqual(await ids(),['deepseek-flash'])
})

test('managed picker, native effort defaults and per-model sampling survive live replacement',async t=>{
  const {ctx,llm,state,refresh,send}=await fixture(t)
  assert(!llm.listProviders().some(p=>p.id==='personal'))
  for(const route of state.routes) {
    const selected=routeFor(route.binding), {provider,model}=selected
    const spec=route.models[0], openai=route.protocol===protocols[0]
    const info=await llm.resolveModelInfo(provider,model)
    assert.deepEqual(info.inputModalities,['text','image'])
    assert.deepEqual(info.reasoning.efforts.map(e=>e.id),['off','medium','high'])
    assert.equal(info.reasoning.defaultEffort,'medium')
    assert.equal((await llm.resolveModelInfo(provider,'plain')).reasoning,undefined)
    assert.equal(llm.providerRetryPolicy(provider).maxRetries,0)
    const unselected=await send(selected)
    if(openai)assert.equal(unselected.reasoning_effort,'medium')
    else {
      assert.equal(unselected.thinking.type,'enabled')
      assert.equal(unselected.temperature,undefined)
    }
    const off={reasoningEffort:'off'}
    const ordinary=await send(selected,off)
    assert.equal(ordinary.temperature,0)
    if(openai)for(const [name,value] of Object.entries(penalties))assert.equal(ordinary[name],value)
    assert.equal((await send(selected,{...off,temperature:0.7})).temperature,0.7)
    const plain=await send({...selected,model:'plain'})
    assert.equal(plain.top_p,0.45)
    assert.equal(plain.temperature,undefined)
    assert.equal(plain.frequency_penalty,undefined)
    assert.equal((await send({...selected,model:'plain'},{purpose:'session-title'})).top_p,undefined)
    spec.sampling={top_p:0.55}
    spec.reasoning='high'
    await refresh()
    assert.equal((await llm.resolveCallConfig(selected)).reasoningEffort,'high')
    assert.equal((await llm.resolveCallConfig({...selected,...off})).reasoningEffort,'off')
    if(!openai) {
      assert.equal((await send(selected)).top_p,undefined)
      assert.equal((await send(selected,{...off,temperature:0.7})).top_p,undefined)
    }
    assert.equal((await send(selected,off)).top_p,0.55)
    delete spec.sampling
    delete spec.reasoning
    spec.reasoningEfforts={off:null,low:'low'}
    await refresh()
    const old={...selected,reasoningEffort:'high'}
    await assert.rejects(ctx.waterfall('agent/pre-step',{modelSelection:old,agent:{model:{current:()=>old}}},async()=>{}),/重新选择/)
    assert.equal((await llm.resolveCallConfig(selected)).reasoningEffort,'low')
    assert.equal((await send(selected,off)).top_p,undefined)
    spec.reasoningEfforts=false
    await refresh()
    let current=old
    const agent={model:{current:()=>current,select:next=>{current=next}}}
    await assert.rejects(ctx.waterfall('agent/pre-step',{modelSelection:old,agent},async()=>{}),/清除原思考档位/)
    assert.deepEqual(current,selected)
    assert.equal(await ctx.waterfall('agent/pre-step',{modelSelection:current,agent},async()=>true),true)
  }
})

test('without a preferred grant a retained model starts new sessions with its current default effort',async t=>{
  const {ctx,llm,state,refresh}=await fixture(t)
  const retained=state.routes[1]
  const route=routeFor(retained.binding)
  const previous={...route,reasoningEffort:'high'}
  await ctx.agentDefaultModel.saveSelection(previous)
  state.routes=[retained]
  retained.models[0].reasoningEfforts={off:null,low:'low'}
  await refresh()
  const current=ctx.agentDefaultModel.currentSelection()
  assert.deepEqual(current,route)
  assert.equal((await llm.resolveCallConfig(current)).reasoningEffort,'low')
  assert.equal(previous.reasoningEffort,'high')
  await refresh()
  assert.deepEqual(ctx.agentDefaultModel.currentSelection(),route)
})

test('unmanaged profile declarations and native compaction defaults stay available outside managed workspaces',async t=>{
  const {ctx}=await fixture(t)
  delete process.env.WORKTHINK_MANAGED
  const shared=new Context()
  t.after(()=>shared.fiber.dispose())
  const llm=new LlmRuntime(shared)
  pi.apply(shared,pi.Config({providers:{personal:{api:'openai-completions',baseURL:'https://mock.invalid',models:[{id:'other'}]}}}))
  assert(llm.listProviders().some(p=>p.id==='personal'))
  const {engine}=await compactor(ctx)
  assert.deepEqual(engine.config.modelPolicies,[])
  assert.equal(engine.config.headroomTokens,65536)
})

test('revoked grants and foreign providers cannot stream even for auxiliary purposes',async t=>{
  const {ctx,llm,state,refresh,sent}=await fixture(t)
  const selected=routeFor(state.routes[0].binding)
  assert.throws(()=>ctx.waterfall('llm-pi-ai/request-headers',{...selected,baseURL:'https://mock.invalid'},new Headers(),()=>{}),/原模型/)
  const prepared=await llm.prepareCall(selected)
  state.routes=[]
  await refresh()
  assert(!await llm.isModelInCatalog(selected.provider,selected.model))
  for(const options of [selected,{provider:'third-party',model:'sample'}]){
    await assert.rejects(ctx.waterfall('agent/pre-step',{modelSelection:options},async()=>{}),/原模型/)
    for(const purpose of [undefined,'session-title','compaction']){
      const chunks=await Array.fromAsync(llm.stream({...options,messages:[question],purpose}))
      assert.equal(chunks[0].reason.failure.status,403)
    }
  }
  const stale=await Array.fromAsync(prepared.stream({...prepared.config,messages:[question]}))
  assert.equal(stale[0].reason.failure.status,403)
  assert.equal(sent.length,0)
})

async function compactor(ctx) {
  const data=new SessionDataService(ctx)
  const store=new SessionStore(ctx)
  new SessionProjectionRegistry(ctx)
  const meter=new TokenMeter(ctx)
  await meter[Service.init]()
  // Match the Web preset's separate compaction service and host token meter.
  const child=ctx.isolate('compaction')
  const engine=new BasicCompactionEngine(child)
  await engine[Service.init]()
  let manual
  child.provide('commands',{register(spec){manual=spec.handler;return ()=>{}}})
  compact.apply(child)
  function makeAgent(route,repeat) {
    const id='test-'+crypto.randomUUID()
    const log=checkSessionLog(id,buildSessionHeader(id),[],0,'create')
    const session=store.prepare(new ArraySessionData(log,data),{mode:'create'})
    store.enter(session)
    store.announce(session)
    session.append('turn/start',{turn:1})
    session.append('request/header',{header:{config:route},reason:'initial'})
    for(let step=1;step<=16;step++){
      const source={turn:1,step}
      session.append('step/start',source)
      const content=[{type:'text',text:(step===1?'Invoice 27 total 34 ':'')+'item '.repeat(repeat)}]
      session.append('user/message',createUserMessage({source:{kind:'user'},content}),{surfaceOp:'append'})
      const message=createAssistantMessage({source:route,content:[{type:'text',text:'seen'}]})
      session.append('assistant/message',{...source,message,stream:[]},{surfaceOp:'append'})
      session.append('step/end',source)
    }
    return {session,options:route,runMaintenance:op=>op(new AbortController().signal)}
  }
  return {meter,engine,manual,makeAgent}
}

test('managed headroom caps are monotone across 128K output limits and retain large-window defaults',async t=>{
  const {ctx,state,refresh,sent}=await fixture(t)
  const {engine,makeAgent,meter}=await compactor(ctx)
  const {headroomTokens,maxTokens,thresholdRatio,retainRatio}=engine.config
  const defaults={headroomTokens,maxTokens,retainRatio,modelPolicies:[]}
  const threshold=(contextWindow,limit)=>{
    const model={id:'m',contextWindow,maxTokens:limit}
    const [policy=defaults]=compactPolicies(defaults,[['provider',{profile:{models:[model]}}]])
    assert(policy.maxTokens>0 && policy.maxTokens<=limit)
    return Math.floor(Math.min(contextWindow*thresholdRatio,contextWindow-limit-policy.headroomTokens))
  }
  assert.equal(threshold(65536,4096),45056)
  assert.equal(threshold(128000,32000),64000)
  assert.equal(threshold(131072,32015),66289)
  assert.equal(threshold(128000,48000),48000)
  assert.equal(threshold(128000,49980),46020)
  assert.equal(threshold(128000,49981),46019)
  assert.equal(threshold(128000,50000),46000)
  assert.equal(threshold(262144,65536),131072)
  assert.equal(threshold(262144,196608),32768)
  // The old 49,980 branch asked for a second summary of the first summary.
  for(const service of state.routes)for(const limit of [49980,49981]){
    Object.assign(service.models[0],{contextWindow:128000,maxTokens:limit})
    await refresh()
    const agent=makeAgent(routeFor(service.binding),1800)
    const tokens=meter.measure(agent.session).totalTokens
    assert(tokens>12484 && tokens<46019)
    assert.equal(await engine.compactIfNeeded(agent,'pressure',new AbortController().signal),null)
  }
  assert.equal(sent.length,0)
})

test('native pressure and /compact with live policies respect the actual summary model across 16 combinations',async t=>{
  const {ctx,state,refresh,sent}=await fixture(t)
  const {meter,engine,manual,makeAgent}=await compactor(ctx)
  const pool={connect:async()=>({query:async()=>({rows:[{id:1}],rowCount:1}),release(){}})}
  for(const service of state.routes)for(const contextWindow of [65536,400000])for(const maxTokens of [4096,32015]){
    const route=routeFor(service.binding)
    const profile=Object.assign(service.models[0],{contextWindow,maxTokens})
    await refresh()
    for(const force of [false,true]) {
      const agent=makeAgent(route,force?100:contextWindow===400000?16600:maxTokens===4096?2300:1240)
      const before=meter.measure(agent.session).totalTokens
      const signal=new AbortController().signal
      if(force) {
        agent.session.append('turn/end',{turn:1})
        const result=await manual({rawInput:'',agent,signal})
        assert.equal(result.kind,'success',result.text)
      } else assert(await engine.compactIfNeeded(agent,'pressure',signal))
      const body=sent.at(-1)
      assert.equal(body.model,profile.id)
      assert.equal(body.temperature,undefined)
      assert.equal(body.top_p,undefined)
      assert.equal(body.frequency_penalty,undefined)
      assert.equal((await beginUsage(pool,{profile,provider:service},body)).id,1)
      assert(meter.measure(agent.session).totalTokens<before)
      assert(JSON.stringify(agent.session.deriveMessages()).includes(summary))
    }
  }
  assert.equal(sent.length,16)
})

test('switch pressure uses the new window but summarizes only with the previous authorized model',async t=>{
  const {ctx,state,refresh,sent}=await fixture(t)
  const [first,next]=state.routes
  first.models[0].contextWindow=400000
  next.models[0].maxTokens=32015
  await refresh()
  const {engine,makeAgent}=await compactor(ctx)
  const prior=routeFor(first.binding)
  const agent=makeAgent(prior,1240)
  const signal=new AbortController().signal
  assert.equal(await engine.compactIfNeeded(agent,'pressure',signal),null)
  const modelSelection=routeFor(next.binding)
  const switchToNext=agent=>ctx.waterfall('agent/pre-step',{agent,signal,modelSelection},async()=>true)
  assert.equal(await switchToNext(agent),true)
  assert.equal(sent.length,1)
  assert.equal(sent[0].max_completion_tokens,4096)
  assert.equal(sent[0].temperature,undefined)
  const another=makeAgent(prior,1240)
  state.routes=[next]
  await refresh()
  await assert.rejects(switchToNext(another),/context compaction failed/)
  assert.equal(sent.length,1)
})
