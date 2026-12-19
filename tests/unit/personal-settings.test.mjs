import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPersonalSettings } from '../../dsh/patches/personal-settings.mjs'
import { createPersonalConnectors } from '../../dsh/patches/personal-connectors.mjs'

const employee={username:'employee-a',isAdmin:false}
const settings=createPersonalSettings(id=>id==='mine',()=>[
  {name:'@deepseek-ai/dsh-agent-preset',config:{id:'standard'}},
  {name:'@deepseek-ai/dsh-agent-preset',config:{id:'chat'}},
  {name:'@deepseek-ai/dsh-agent-preset',config:{id:'disabled'},disabled:true},
])
const policy=managed=>createPersonalConnectors(managed,employee.username,()=>[],null,null,settings)

test('preset writes use the live Cordis disabled state including conditions and parent groups',()=>{
  const entry={options:{name:'@deepseek-ai/dsh-agent-preset',config:{id:'chat'},disabled:{__jsExpr:'false'}},disabled:false}
  const settings=createPersonalSettings(()=>true,()=>[entry])
  const ns='agent-preset-registry'
  for(const disabled of [false,true]){
    entry.disabled=disabled
    assert.equal(settings.rpc('settings/update',{ns,patch:{selectedDefault:'chat'}}),!disabled)
    assert.equal(settings.rpc('settings/mutate',{ns,ops:[{op:'set',path:['selectedDefault'],value:'chat'}]}),!disabled)
  }
})

test('the runtime settings boundary is restricted to the signed-in owner and their own sessions',async()=>{
  const access=policy('1')
  for(const endpoint of ['settings/describe','settings/mutate','agentPresets/list','agentPresets/select']){
    assert(!policy('0').handles(endpoint))
    assert(access.accepts(endpoint,employee))
    assert(!access.accepts(endpoint,{...employee,username:'other'}))
    assert(!access.accepts(endpoint,undefined))
  }
  for(const action of ['composed','select']){
    assert(access.rpc('agentPresets/'+action,{agentId:'mine'}))
    assert(!access.rpc('agentPresets/'+action,{agentId:'other'}))
  }
  const describe=async()=>({ok:true,value:{writable:true,hasDocument:true,
    namespaces:['permission','agent-loop','llm-pi-ai','llm-deepseek','bash-sandbox','subagent','credentials']
      .map(ns=>({ns}))}})
  const answer=await access.authorizeRpc('settings/describe',describe,()=>true,assert.fail)
  assert.deepEqual(answer.value,{writable:true,hasDocument:false,namespaces:[
    {ns:'permission'},{ns:'agent-loop'},{ns:'bash-sandbox'},{ns:'subagent'}]})
  let active=true
  assert.equal(await access.authorizeRpc('settings/describe',()=>{
    active=false
    return describe()
  },()=>active,()=>false),false)
  assert.equal(await access.authorizeRpc('settings/mutate',assert.fail,()=>false,()=>false,
    {ns:'bash-sandbox',ops:[{op:'set',path:['timeoutMs'],value:5000}]}),false)
})

test('personal runtime settings cannot overwrite other fields or inspect model providers',()=>{
  const access=policy('1')
  for(const endpoint of ['llm/discoverModels','llm/listConfigurableProviders']){
    assert(access.handles(endpoint))
    assert(!access.rpc(endpoint,{}))
  }
  for(const endpoint of ['settings/openSettingsDocument','settings/replace','credentials/set','models/initializeDefaultModel'])
    assert(!access.handles(endpoint))
  const write=(ns,...paths)=>access.rpc('settings/mutate',{ns,ops:paths.map(path=>({op:'unset',path}))})
  assert(write('permission',['defaultPreset']))
  assert(!write('permission',['presets','personal']))
  assert(!write('permission',['defaultPreset'],['presets']))
  assert(!write('bash-sandbox',['command']))
  assert(!write('agent-loop',['maxParallelToolCalls','other']))
  assert(!write('subagent-model-selection-settings',['providers']))
  assert(!write('llm-pi-ai',['providers']))
  assert(!write('compaction-basic',['maxTokens']))
  const patch={selectedDefault:'standard'}
  assert(access.rpc('settings/update',{ns:'agent-preset-registry',patch}))
  assert(!access.rpc('settings/update',{ns:'agent-preset-registry',patch:{...patch,other:1}}))
  assert(!access.rpc('settings/update',{ns:'permission',patch}))
})

test('managed settings validate values before writing the whole batch and still allow reset',()=>{
  const access=policy('1')
  const set=(field,value)=>({op:'set',path:[field],value})
  const write=(ns,...ops)=>access.rpc('settings/mutate',{ns,ops})
  for(const value of ['personal','read-only','workspace-write','danger-full-access'])
    assert(write('permission',set('defaultPreset',value)))
  for(const value of ['unknown','',null,false,{},'disabled']){
    assert(!write('permission',set('defaultPreset',value)))
    assert(!write('agent-preset-registry',set('selectedDefault',value)))
    assert(!access.rpc('settings/update',{ns:'agent-preset-registry',patch:{selectedDefault:value}}))
  }
  assert(write('agent-preset-registry',set('selectedDefault','chat')))
  for(const [field,limit] of [['timeoutMs',600000],['maxOutputBytes',64*1024*1024]]){
    for(const bad of [0,-1,1.5,'1000',null,undefined,limit+1,Infinity])
      assert(!write('bash-sandbox',set('timeoutMs',45000),set(field,bad)))
    assert(write('bash-sandbox',set(field,1)))
    assert(write('bash-sandbox',set(field,limit)))
    assert(write('bash-sandbox',{op:'unset',path:[field]}))
  }
})
