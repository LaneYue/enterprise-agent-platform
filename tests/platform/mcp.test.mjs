import assert from 'node:assert/strict'
import { test } from 'node:test'
import { token } from '../../apps/platform/src/shared.mjs'
import { manageMcp } from '../../apps/admin/src/mcp.mjs'
import { validateEndpoint,probeRemote,remoteName,signature,invokeRemote } from '../../mcp/gateway/remote.mjs'
import { loopbackMcp } from '../e2e/mcp-fixture.mjs'
import { provider,bindDiscovery } from '../../plugins/office-ui/skills.js'
import { registerDataBridge } from '../../plugins/office-ui/data.js'

const cfg={stack:'qa'+'0'.repeat(18),adminKey:token(),userKey:token()}

test('one personal tool collision leaves the remaining tools live and retries on the next poll',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const active=new Set()
  let conflict=true
  const tools=['x-east','x-west'].map(name=>({name,description:'',inputSchema:{type:'object'}}))
  const keys=tools.map(t=>t.name+'@1')
  const sync=registerDataBridge({tools:{register({name}) {
    if(conflict && name.endsWith('x-east')) throw Error('already taken')
    active.add(name)
    return ()=>active.delete(name)
  }}},abort.signal,async()=>({tools}))
  await sync(keys)
  assert.deepEqual([...active],['mcp__workthink__x-west'])
  conflict=false
  await sync(keys)
  assert.deepEqual([...active].sort(),['mcp__workthink__x-east','mcp__workthink__x-west'])
  await sync([keys[0]])
  assert.deepEqual([...active],['mcp__workthink__x-east'])
  abort.abort()
  assert.equal(active.size,0)
})

test('a managed prompt and wake both capture fresh tools even when an earlier poll is in flight',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const pending=Promise.withResolvers()
  let registered=[],current=[],first=true
  const catalog=provider({signal:abort.signal,invalidate(){}},async()=>{
    const data=current
    if(first) {first=false;await pending.promise}
    return {skills:[],data}
  },undefined,async entries=>{registered=entries})
  const hooks={}
  bindDiscovery({on:(event,listener)=>{hooks[event]=listener}},catalog)
  const poll=catalog.list()
  current=['regional@1','x-east@1']
  const capture=async()=>[...registered]
  const prompt=hooks['webserver/request']({url:'/api/session/prompt',method:'POST'},null,capture)
  pending.resolve()
  await poll
  assert.deepEqual(await prompt,current)
  current=['x-west@1']
  assert.deepEqual(await hooks['schedule/resolve-agent']('session',capture),current)
  current=[]
  assert.deepEqual(await hooks['webserver/request']({url:'/api/session/cancel',method:'POST'},null,capture),['x-west@1'])
  assert.deepEqual(await hooks['webserver/request']({url:'/api/session/prompt?x',method:'POST'},null,capture),[])
})

test('a failed refresh removes managed tools without blocking a warm conversation and restores them on recovery',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const active=new Set(),hooks={}
  let offline=false,unlisted=false
  const sync=registerDataBridge({tools:{register({name}) {
    active.add(name)
    return ()=>active.delete(name)
  }}},abort.signal,async()=>{
    if(unlisted) throw Error('MCP listing unavailable')
    return {tools:[{name:'x-east',description:'',inputSchema:{type:'object'}}]}
  })
  const catalog=provider({signal:abort.signal,invalidate(){}},async()=>{
    if(offline) throw Error('catalog unavailable')
    return {skills:[],data:unlisted?['x-east@1','x-west@1']:['x-east@1']}
  },undefined,sync)
  bindDiscovery({on:(event,listener)=>{hooks[event]=listener}},catalog)
  await catalog.beforeStep(abort.signal)
  assert.deepEqual([...active],['mcp__workthink__x-east'])
  offline=true
  const result=await catalog.refresh()
  assert(!result.complete && result.candidates.some(entry=>entry.name==='wt-analysis'))
  assert.equal(active.size,0)
  const step=await hooks['agent/pre-step']({signal:AbortSignal.timeout(1500)},async()=>'continues')
  assert.equal(step,'continues')
  offline=false
  await catalog.refresh()
  assert.equal(active.size,1)
  unlisted=true
  await catalog.refresh()
  assert.equal(active.size,0)
  unlisted=false
  await catalog.refresh()
  assert.deepEqual([...active],['mcp__workthink__x-east'])
})

test('only explicit server destinations and the disposable lab fixture are accepted',()=>{
  for(const url of ['http://example.org/mcp','http://127.0.0.1:49900/mcp','https://localhost/mcp',
    'https://other:secret@example.org/mcp','https://example.org/mcp?secret=1','https://example.org/mcp#token',
    'https://127.0.0.1/mcp','https://example.org:3091/mcp','https://host.docker.internal/mcp'])
    assert.throws(()=>validateEndpoint({stack:'dev'},url),{status:400})
  assert.deepEqual(validateEndpoint(cfg,'https://service.example.org/mcp'),{endpoint:'https://service.example.org/mcp',local:false})
})

test('tool identities distinguish services and versions and never collide with data tables',()=>{
  const first=remoteName('regional_data','lookup.sales',1)
  assert.match(first,/^x-[a-zA-Z0-9_-]+$/)
  assert.notEqual(first,remoteName('regional_data','lookup.sales',2))
  assert.notEqual(first,remoteName('regional_data','lookup_sales',1))
  assert.notEqual(first,remoteName('regional_data2','lookup.sales',1))
  assert(('mcp__workthink__'+remoteName('v'.repeat(24),'x'.repeat(128),1)).length<=64)
  assert.equal(signature({x:1,b:{z:1,y:'abc'}}),signature({b:{y:'abc',z:1},x:1}))
})

test('the gateway uses the real Streamable HTTP handshake, filters writes and rejects stale definitions',async t=>{
  const mock=await loopbackMcp()
  t.after(()=>mock.close())
  const url=mock.endpoint('east')
  assert.throws(()=>validateEndpoint({stack:'dev'},url),{status:400})
  const config={...validateEndpoint(cfg,url),token:mock.east.key}
  const catalog=await probeRemote(config)
  assert.deepEqual(catalog.map(tool=>tool.name),['sales'])
  const invoke=(allowed=true,period='2026-12')=>invokeRemote(config,catalog[0],{period},async()=>allowed)
  assert.deepEqual((await invoke()).structuredContent,{net:120})
  await assert.rejects(invoke(false),{code:'revoked'})
  mock.east.mode='changed'
  await assert.rejects(invoke(),{code:'changed'})
  assert.equal(mock.east.calls,1)
  mock.east.mode='echo'
  await assert.rejects(invoke())
  mock.east.mode='host'
  await assert.rejects(invoke())
  mock.east.mode='duplicate'
  await assert.rejects(probeRemote(config))
  mock.east.mode='paged'
  assert.deepEqual(await probeRemote(config),catalog)
  mock.east.mode='headers'
  const warn=t.mock.method(console,'warn',()=>{})
  await assert.rejects(probeRemote(config),{status:422})
  assert(!warn.mock.calls.some(call=>JSON.stringify(call.arguments).includes(mock.east.key)))
  mock.east.mode='write'
  await assert.rejects(probeRemote(config),{status:422})
  mock.east.mode='ready'
  const error=await invoke(true,'unknown')
  assert(error.isError && !JSON.stringify(error).includes(mock.east.key))
  mock.east.mode='redirect'
  await assert.rejects(probeRemote(config))
  assert.equal(mock.west.reads,0)
})

test('registration preview never exposes a service credential, endpoint or raw connection error',async t=>{
  const mock=await loopbackMcp()
  t.after(()=>mock.close())
  const db={query:async()=>({rows:[]})}
  const params={id:'east',version:0,title:'东区',auth:'bearer',endpoint:mock.endpoint('east'),token:mock.east.key}
  const preview=()=>manageMcp(cfg,db,{...params,action:'test'})
  const result=await preview()
  assert.equal(result.tools.length,1)
  assert(result.proof&&!JSON.stringify(result).includes(params.token)&&!JSON.stringify(result).includes(params.endpoint))
  await assert.rejects(manageMcp(cfg,db,{...params,action:'save',proof:'wrong'}),{status:409})
  for(const mode of ['offline','expose']) {
    mock.east.mode=mode
    await assert.rejects(preview(),err=>err.status===502&&!String(err).includes(params.token))
  }
})
