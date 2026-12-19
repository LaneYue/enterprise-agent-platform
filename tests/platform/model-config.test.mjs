import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import * as pi from '@deepseek-ai/dsh-llm-pi-ai'
import { validateProvider } from '../../apps/scheduler/src/providers.mjs'

const openai='openai-completions', messages='anthropic-messages'
const model={id:'example',name:'合成模型',contextWindow:65536,maxTokens:4096}
const validate=(protocol,config={},options={})=>validateProvider({
  label:'合成服务',endpoint:'https://example.invalid',protocol,defaultModel:model.id,config,models:[{...model,...options}]
})
const reject=(...args)=>assert.throws(()=>validate(...args),{status:400})

test('the host and the installed DSH compatibility gates agree for both protocols',async t=>{
  const source=readFileSync(new URL('../../node_modules/@deepseek-ai/dsh-llm-pi-ai/src/catalog.ts',import.meta.url),'utf8')
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  new LlmRuntime(ctx)
  pi.apply(ctx,pi.Config({}))
  const nonBoolean={maxTokensField:'max_completion_tokens',thinkingFormat:'chat-template',
    chatTemplateKwargs:{enabled:{$var:'thinking.enabled'},budget:{$var:'thinking.budget',omitWhenOff:false},none:null},
    chatTemplateArgs:{effort:{$var:'thinking.effort'}},thinkingTokenBudgetField:'thinking_budget_tokens',
    vllmPriority:0,cacheControlFormat:'anthropic',promptCacheKeyMode:'disabled'}
  for(const [protocol,gate] of [[openai,'COMPLETIONS'],[messages,'ANTHROPIC']]){
    const block=source.split('const '+gate+'_COMPAT_GATE = {')[1].split('} as const')[0]
    const compat={}
    for(const [,key,policy] of block.matchAll(/(\w+): '(offer|withhold)'/g)){
      if(policy==='offer')compat[key]=nonBoolean[key]??false
      else reject(protocol,{compat:{[key]:true}})
    }
    assert(Object.keys(compat).length>8)
    const {config,models}=validate(protocol,{
      defaultInput:['text','image'],compat,transport:'sse',cacheRetention:'none',timeoutMs:30000,
      streamIdleTimeoutMs:12000,reasoning:'low',thinkingBudgets:{low:0,high:8000},
      requestImageBudgetCount:12,maxRequestImageBytes:1024*1024,requestImageMaxBytes:65536,
      maxRequestImages:8,imageOffloadCountQuantum:3,requestImageMaxDimension:1024,requestImagePixelBudget:500000,
      retryPolicy:{maxRetries:0,backoff:{jitterRatio:0},retryableCodes:['TIMEOUT']},
    },{reasoningEfforts:{off:null,low:'low',high:'high'},compat})
    assert.deepEqual(config.compat,compat)
    assert.equal(config.retryPolicy.maxRetries,0)
    assert.equal(config.thinkingBudgets.low,0)
    const route='wt-'+crypto.randomUUID()
    const profile={...config,api:protocol,baseURL:'https://example.invalid',models,apiKeyEnv:'WORKTHINK_ROUTE_ACCESS'}
    const unregister=ctx.piAiProviders.register(route,profile)
    const info=await ctx.llm.resolveModelInfo(route,model.id)
    assert.deepEqual(info.inputModalities,['text','image'])
    assert.deepEqual(info.reasoning.efforts.map(level=>level.id),['off','low','high'])
    unregister()
  }
})

test('provider request and idle timeouts stay inside the idle guard',()=>{
  for(const field of ['timeoutMs','streamIdleTimeoutMs']){
    assert.equal(validate(openai,{[field]:600000}).config[field],600000)
    for(const n of [0,1.25,600001,2147483647])reject(openai,{[field]:n})
  }
})

test('route and model validation rejects malformed, unsupported and transport-owned fields',()=>{
  for(const config of [
    null,[],{transport:'websocket'},{transport:'auto'},{websocketConnectTimeoutMs:1000},{apiKeyEnv:'test'},
    {baseURL:'https://example.invalid'},{defaultInput:[]},{timeoutMs:0},{streamIdleTimeoutMs:2147483648},
    {maxRequestImageBytes:3,requestImageBudgetCount:1},{maxRequestImages:1,imageOffloadCountQuantum:2},
    {compat:{supportsTemperature:false}},{compat:{supportsStore:null}},{compat:{maxTokensField:'limit'}},
    {compat:{chatTemplateKwargs:{prompt:{$var:'wrong'}}}},{compat:{chatTemplateArgs:{x:[]}}},
    {retryPolicy:{maxRetries:-1}},{retryPolicy:{retryableCodes:['TIMEOUT','TIMEOUT']}},
    {retryPolicy:{backoff:{initialDelayMs:30,maxDelayMs:20}}},{thinkingBudgets:{medium:-2}},
    {modelPolicies:[]},{samplingParams:{model:'other'}},
  ]) reject(openai,config)
  for(const spec of [
    {input:['audio']},{input:['text','text']},{reasoningEfforts:{}},{reasoningEfforts:{off:null}},
    {reasoningEfforts:{low:null}},{reasoningEfforts:{high:'high'},reasoning:'medium'},
    {reasoning:'off'},{reasoningEfforts:{unknown:'high'}},{reasoningEfforts:null},
    {compat:{supportsTemperature:false}},{maxTokens:65536},{headers:{foo:'bar'}},
  ])reject(openai,{},spec)
  assert.equal(validate(messages,{retryPolicy:{mode:'always'}},{reasoningEfforts:false}).models[0].reasoningEfforts,false)
  reject(messages,{compat:{maxTokensField:'max_tokens'}})
})

test('empty and zero are distinct and per-model generation defaults have a closed, typed vocabulary',()=>{
  const valid={temperature:0,top_p:0,frequency_penalty:-2,presence_penalty:2,repetition_penalty:1.05}
  assert.deepEqual(validate(openai,{},{sampling:valid}).models[0].sampling,valid)
  assert.deepEqual(validate(openai,{},{sampling:{}}).models,[model])
  for(const sampling of [{temperature:2.1},{temperature:null},{temperature:'1'},{top_p:-1},
    {frequency_penalty:3},{presence_penalty:-2.1},{repetition_penalty:0},{max_tokens:42},
    {model:'other'},{messages:[]},{additional:{temperature:1}}])reject(openai,{},{sampling})
  for(const sampling of [{temperature:0,top_p:1},{temperature:1.1},{presence_penalty:0},
    {repetition_penalty:1},{frequency_penalty:0}]) reject(messages,{},{sampling})
  reject(messages,{compat:{supportsTemperature:false}},{sampling:{temperature:0}})
  const override=validate(messages,{compat:{supportsTemperature:false}},
    {compat:{supportsTemperature:true},sampling:{temperature:0}})
  assert.equal(override.models[0].sampling.temperature,0)
})
