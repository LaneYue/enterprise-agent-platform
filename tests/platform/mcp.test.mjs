import assert from 'node:assert/strict'
import { test } from 'node:test'
import { token } from '../../apps/platform/src/shared.mjs'
import { manageMcp } from '../../apps/admin/src/mcp.mjs'
import { validateEndpoint,probeRemote,remoteName,signature,invokeRemote } from '../../mcp/gateway/remote.mjs'
import { loopbackMcp } from '../e2e/mcp-fixture.mjs'
import { Context } from '@deepseek-ai/cordis'
import { provider } from '../../plugins/skills/skills.js'
import { registerDiscovery } from '../../plugins/skills/discovery.js'
import { registerDataBridge } from '../../plugins/enterprise-tools/data.js'

const cfg={stack:'qa'+'0'.repeat(18),adminKey:token(),userKey:token()}

test('one personal tool collision leaves the remaining tools live and retries on the next poll',async t=>{
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  const active=new Set()
  let conflict=true
  const tools=['x-east','x-west'].map(name=>({name,description:'',inputSchema:{type:'object'}}))
  const keys=tools.map(t=>t.name+'@1')
  ctx.provide('tools',{register({name}) {
    if(conflict && name.endsWith('x-east')) throw Error('already taken')
    active.add(name)
    return ()=>active.delete(name)
  }})
  registerDataBridge(ctx,async()=>({tools}))
  const sync=data=>ctx.parallel('workthink/catalog',{data})
  await sync(keys)
  assert.deepEqual([...active],['mcp__workthink__x-west'])
  conflict=false
  await sync(keys)
  assert.deepEqual([...active].sort(),['mcp__workthink__x-east','mcp__workthink__x-west'])
  await sync([keys[0]])
  assert.deepEqual([...active],['mcp__workthink__x-east'])
  await ctx.fiber.dispose()
  assert.equal(active.size,0)
})

test('a managed prompt and wake both capture fresh tools even when an earlier poll is in flight',async t=>{
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  const pending=Promise.withResolvers()
  let registered=[],current=[],first=true
  const catalog=registerDiscovery(ctx,async()=>{
    const data=current
    if(first) {first=false;await pending.promise}
    return {skills:[],data}
  })
  ctx.on('workthink/catalog',({data})=>{registered=data})
  const poll=catalog.list()
  current=['regional@1','x-east@1']
  const capture=async()=>[...registered]
  const send=url=>ctx.waterfall('webserver/request',{url,method:'POST'},null,capture)
  const prompt=send('/api/session/prompt')
  pending.resolve()
  await poll
  assert.deepEqual(await prompt,current)
  current=['x-west@1']
  assert.deepEqual(await ctx.waterfall('schedule/resolve-agent','session',capture),current)
  current=[]
  assert.deepEqual(await send('/api/session/cancel'),['x-west@1'])
  assert.deepEqual(await send('/api/session/prompt?x'),[])
})

test('a failed refresh removes managed tools without blocking a warm conversation and restores them on recovery',async t=>{
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const active=new Set()
  let offline=false,unlisted=false
  ctx.provide('tools',{register({name}) {
    active.add(name)
    return ()=>active.delete(name)
  }})
  registerDataBridge(ctx,async()=>{
    if(unlisted) throw Error('MCP listing unavailable')
    return {tools:[{name:'x-east',description:'',inputSchema:{type:'object'}}]}
  })
  const catalog=registerDiscovery(ctx,async()=>{
    if(offline) throw Error('catalog unavailable')
    return {skills:[],data:unlisted?['x-east@1','x-west@1']:['x-east@1']}
  })
  const skills=provider(ctx,{signal:abort.signal,invalidate(){}})
  await catalog.beforeStep(abort.signal)
  assert.deepEqual([...active],['mcp__workthink__x-east'])
  offline=true
  const result=await skills.list()
  assert(!result.complete && result.candidates.some(entry=>entry.name==='wt-analysis'))
  assert.equal(active.size,0)
  const step=await ctx.waterfall('agent/pre-step',{signal:AbortSignal.timeout(1500)},async()=>'continues')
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

test('skills and enterprise tools share one poll but revoke and unload independently',async t=>{
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  const active=new Set()
  let polls=0,registrations=0,data=['x-east@1'],skills
  const catalog=registerDiscovery(ctx,async()=>{
    polls++
    return {skills:[{name:'org-sales',source:'team',revision:1}],data}
  })
  ctx.provide('tools',{register({name}) {
    registrations++
    active.add(name)
    return ()=>active.delete(name)
  }})
  const tools=await ctx.inject(['workthinkDiscovery','tools'],fork=>{
    registerDataBridge(fork,async()=>({tools:[{name:'x-east',description:'',inputSchema:{type:'object'}}]}))
  })
  const library=await ctx.inject(['workthinkDiscovery'],fork=>{
    const abort=new AbortController()
    fork.effect(()=>()=>abort.abort())
    skills=provider(fork,{signal:abort.signal,invalidate(){}})
  })
  const [first]=await Promise.all([skills.list(),catalog.list()])
  assert.equal(polls,1)
  assert.deepEqual([...active],['mcp__workthink__x-east'])
  await catalog.refresh()
  assert.equal(registrations,1)
  data=[]
  const second=await skills.list()
  assert.deepEqual(second,first)
  assert(second.candidates.some(item=>item.name==='org-sales'))
  assert.equal(active.size,0)
  await library.dispose()
  data=['x-east@1']
  await catalog.refresh()
  assert.equal(active.size,1)
  await tools.dispose()
  assert.equal(active.size,0)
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
