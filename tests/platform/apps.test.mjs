import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { test } from 'node:test'
import { gzipSync,gunzipSync } from 'node:zlib'
import { existsSync,readFileSync } from 'node:fs'
import { mkdtemp,rm,readFile,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { McpToolError } from '@deepseek-ai/dsh-mcp-client'
import { pack,inspectBundle } from '../../plugins/apps/bundle.js'
import { accountKey,artwork,manifest,identity,sha,credentialKey } from '../../plugins/apps/release.js'
import { localStore,prepare,verifyRelease } from '../../plugins/apps/install.js'
import { distribute } from '../../plugins/apps/index.js'
import { appRequest } from '../../apps/platform/src/apps.mjs'
import { createPersonalConnectors } from '../../dsh/patches/personal-connectors.mjs'
import { oauthCallback } from '../../dsh/patches/oauth-callback.mjs'
import { replaceOnce } from '../../dsh/scripts/branding.mjs'
import hashes from '../../dsh/patches/upstream.json' with {type:'json'}

const custom=manifest({id:'meetings',kind:'custom',title:'项目会议',endpoint:'https://office.example.org/mcp',
  ui:{description:'核对会议待办。'},skill:'读取纪要。'})

const cliApps={feishu:'飞书',wecom:'企业微信',dingtalk:'钉钉','tencent-meeting':'腾讯会议'}

test('official CLI releases carry only their fixed identity, with no executable, settings or archive',async()=>{
  for(const [id,title] of Object.entries(cliApps)) {
    const app=manifest({kind:'official',id})
    assert.deepEqual(app,{kind:'official',id,title})
    assert.equal(accountKey(app),'@deepseek-ai/dsh-'+id)
    assert.deepEqual(manifest(app),app)
    const release=await pack(app,1)
    assert.equal(release.archive,null)
    assert.deepEqual((await verifyRelease({app,revision:1,...release})).app,app)
    await assert.rejects(verifyRelease({app,revision:1,digest:sha('changed')}),/integrity/)
    for(const override of [{title:'其他应用'},{endpoint:'https://example.org/mcp'},{skill:'override'},
      {binDir:'/tmp'},{skillsDir:'/tmp'},{program:'other'},{clientId:'other'},{scope:'write'},{ui:custom.ui}])
      assert.throws(()=>manifest({...app,...override},true))
    assert.throws(()=>manifest({...custom,title}))
    assert.throws(()=>manifest({...custom,id}))
  }
  assert.equal(accountKey(manifest({kind:'official',id:'notion'})),'mcp:notion')
})

test('personal-only app releases cannot shadow core or official identities or carry credentials',()=>{
  for(const values of [{id:'feishu'},{id:'notion'},{id:'workthink-data'},{id:'../file'},{id:'a--b'},
    {headers:{authorization:'private'}},{clientSecret:'secret'},{skill:'client_secret=secret'},{kind:'company'},
    {endpoint:'https://docs.qq.com/openapi/mcp'},{endpoint:'https://example.org/mcp?api_key=secret'},
    {endpoint:'http://127.0.0.1:18495/mcp'},{endpoint:'https://host.docker.internal:3091/'},
    {endpoint:'https://127.0.0.1/mcp'},{endpoint:'https://host.example:3080/mcp'},
    {tools:['read','read']},{tools:['*']},{scope:'bad\nscope'}])assert.throws(()=>manifest({...custom,...values}))
  assert.throws(()=>manifest({kind:'official',id:'notion',endpoint:custom.endpoint}))
  assert.equal(credentialKey(manifest({kind:'official',id:'notion'})),'mcp-client/notion')
  for(const values of [{scope:'new.read'},{clientId:'other'},{endpoint:'https://space.example.org/mcp'}]) {
    const other=manifest({...custom,...values})
    assert.notEqual(credentialKey(other),credentialKey(custom))
    assert.notEqual(identity(custom),identity(other))
  }
  const updated=manifest({...custom,title:'新名称',skill:'更新的使用方法'})
  assert.equal(identity(custom),identity(updated))
  assert.equal(credentialKey(updated),credentialKey(custom))
})

test('only v2 declarative UI can change artwork and copy without rotating OAuth identity',async()=>{
  const ui={...artwork,description:'第二版',connectLabel:'连接纪要',accountTitle:'纪要账号',connectHint:'查看待办。'}
  const changed=manifest({...custom,ui})
  assert.equal(credentialKey(changed),credentialKey(custom))
  assert.equal(identity(changed),identity(custom))
  assert.throws(()=>manifest({...custom,tools:['notes']}))
  assert.throws(()=>manifest({kind:'official',id:'linear',ui}))
  for(const config of [undefined,null,{}, {...ui,description:''},{...ui,script:'run()'},
    {...ui,connectLabel:'a'.repeat(25)},{...ui,icon:'assets/../foo.png'},{...ui,preview:'https://example.org/image.png'},
    {...ui,description:'<img>'},{...ui,connectHint:'access_token=private'}])
    assert.throws(()=>manifest({...custom,ui:config}))
  const {archive}=await pack(custom,1)
  const raw=gunzipSync(archive)
  const start=raw.indexOf('"workthinkFormat":2')
  assert(start>0)
  raw.write('"workthinkFormat":1',start)
  await assert.rejects(inspectBundle(gzipSync(raw).toString('base64')),/重新打包/)
})

test('PNG files survive import and cold verification, arbitrary inputs or a compromised snapshot fail',async t=>{
  const app=manifest({...custom,ui:{...custom.ui,...artwork}})
  const image=(width,height)=>sharp(randomBytes(width*height*3),{raw:{width,height,channels:3}}).png().toBuffer()
  const assets={[artwork.icon]:await image(32,32),[artwork.preview]:await image(400,190)}
  const {archive,digest}=await pack(app,2,assets)
  assert(archive.length>144*1024)
  const input={app,archive:archive.toString('base64'),revision:2,digest}
  const verified=await verifyRelease(input)
  assert.deepEqual(verified.assets,assets)
  await assert.rejects(verifyRelease({...input,revision:1}),/integrity/)
  await assert.rejects(verifyRelease({...input,app:custom}),/integrity/)
  for(const invalid of [Buffer.from('<svg/>'),Buffer.alloc(65*1024),await image(42,32),
    await image(257,257),assets[artwork.icon].subarray(0,50),Buffer.concat([assets[artwork.icon],Buffer.from('js')])])
    await assert.rejects(pack(app,2,{...assets,[artwork.icon]:invalid}))
  await assert.rejects(pack(app,1))
  await assert.rejects(pack(app,1,{...assets,'assets/extra.js':Buffer.alloc(2)}))
  const home=await mkdtemp(join(tmpdir(),'wt-png-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const store=await localStore(home),record=await store.stage(verified)
  await store.verify(record,app,assets)
  await writeFile(join(home,'managed-apps',record.ref,artwork.icon),Buffer.alloc(assets[artwork.icon].length))
  await assert.rejects(store.verify(record,app,assets),/integrity/)
})

test('image handler requires the owning live workspace and exact role and version URL',async()=>{
  const lookups=[]
  const policy=createPersonalConnectors('1','owner',()=>[],0,null,null,()=>({picture:(...args)=>lookups.push(args)}))
  const owner={username:'owner',isAdmin:false}
  const path='/api/workthink-apps/meetings/2/icon.png'
  for(const url of [path+'/extra',path+'?url=elsewhere',path.replace('icon','../preview'),path.replace('/2/','/0/')])
    assert.equal(await policy.picture(url,owner,()=>true),undefined)
  assert.equal(await policy.picture(path,{...owner,username:'other'},()=>true),undefined)
  assert.equal(await policy.picture(path,owner,()=>false),undefined)
  await policy.picture(path,owner,()=>true)
  assert.deepEqual(lookups,[['meetings',2,'icon']])
})

test('custom archive is reproducible, inspected without execution and cannot replace its entry',async()=>{
  const {archive,digest}=await pack(custom,2)
  assert.equal((await pack(custom,2)).digest,digest)
  assert.notEqual((await pack(custom,3)).digest,digest)
  assert.deepEqual((await inspectBundle(archive.toString('base64'))).app,custom)
  const raw=gunzipSync(archive)
  const marker=raw.indexOf('export const apply')
  assert(marker>0)
  raw[marker]=0x78
  await assert.rejects(inspectBundle(gzipSync(raw).toString('base64')))
  await assert.rejects(inspectBundle(archive.subarray(0,64).toString('base64')))
  await assert.rejects(inspectBundle(gzipSync(Buffer.alloc(1024*1024)).toString('base64')))
  await assert.rejects(prepare({app:custom,revision:2,digest,archive:archive.subarray(0,64).toString('base64')}),/integrity/)
})

test('app reports reject personal status and stale targets, and are bound to one owner and generation',async()=>{
  const row={id:'workspace',generation:4,owner_id:'employee'}
  const target=sha('scope')
  const report={target,id:custom.id,revision:3,applied:3,failure:null}
  const db={async query(sql,args) {
    assert.match(sql,/w\.generation=\$2 AND w\.owner_id=\$3/)
    assert.deepEqual(args.slice(0,3),['workspace',4,'employee'])
    return {rowCount:0,rows:[]}
  }}
  await assert.rejects(appRequest({},row,'app-report',{...report,failure:'connected'}),{status:403})
  await assert.rejects(appRequest({},row,'app-report',{...report,loggedIn:true}),{status:403})
  await assert.rejects(appRequest({},row,'app-report',{...report,applied:5}),{status:403})
  await assert.rejects(appRequest(db,row,'app-report',report),{status:403})
  await assert.rejects(appRequest(db,row,'app-check',report),{status:403})
})

test('managed account controls check the current release while personal RPCs retain their boundaries',async()=>{
  const key='mcp:workthink-meetings'
  const entry={allowed:async()=>false}
  const apps={account:name=>name===key?entry:null,owns:name=>name==='@deepseek-ai/dsh-notion'}
  const policy=createPersonalConnectors('1','owner',()=>[],0,()=>{},null,()=>apps)
  assert(!policy.rpc('pluginManager/setBundleEnabled',{name:'@deepseek-ai/dsh-notion'}))
  assert(!policy.rpc('pluginManager/setBundleEnabled',{name:'@deepseek-ai/dsh-linear'}))
  const start=operation=>policy.authorizeRpc('connectorAccounts/start',async()=>({ok:true}),async()=>true,()=>false,{key,operation})
  assert.equal(await start('connect'),false)
  assert.equal((await start('sign-out')).ok,true)
  assert(!policy.rpc('connectorAccounts/start',{key:'mcp:workthink-other',operation:'connect'}))
})

async function waitFor(check) {
  const deadline=Date.now()+6000
  while(!await check()) {
    assert(Date.now()<deadline,'application did not settle')
    await delay(10)
  }
}

async function setup(t,id='notion') {
  const home=await mkdtemp(join(tmpdir(),'wt-apps-'))
  const releases=new Map(),reports=[],mounts=[],disposed=[]
  for(let revision=1;revision<=3;revision++) {
    const app=manifest({id,kind:'official',skill:id==='notion'?'version '+revision:''})
    releases.set(revision,{app,...await pack(app,revision)})
  }
  const state={busy:false,denied:false,offline:false,reject:0}
  const publish=(revision,previous=null)=>{
    state.items=revision?[{id,target:sha('target'+revision),revision,previous,digest:releases.get(revision).digest}]:[]
  }
  publish(1)
  const call=async (action,body)=>{
    if(state.offline)throw Error('network')
    if(action==='app-index')return {items:state.items,busy:state.busy}
    if(action==='app-package') {
      if(state.hold)await state.hold.promise
      return releases.get(body.revision)
    }
    if(action==='app-report') {reports.push(body);return}
    if(state.checking)await state.checking.promise
    if(state.checkOffline)throw Error('network')
    if(state.denied)throw Error('withdrawn')
    return {digest:releases.get(body.revision).digest}
  }
  async function mount(_ctx,{revision}) {
    mounts.push(revision)
    if(state.reject===revision)throw Error('activation')
    return {dispose:()=>{disposed.push(revision)},ready:()=>!state.lost}
  }
  let service,dispose
  const ctx={provide:(_name,value)=>{service=value},effect:fn=>{dispose=fn()},emit:()=>{},logger:{warn:assert.fail}}
  let worker
  const restart=async()=>{
    if(dispose)await dispose()
    worker=distribute(ctx,home,call,mount)
  }
  await restart()
  t.after(async()=>{await dispose();await rm(home,{recursive:true,force:true})})
  const refresh=()=>worker.refresh()
  const binding=()=>service.binding(id)
  const disk=async()=>JSON.parse(await readFile(join(home,'managed-apps',id+'.json')))
  await refresh()
  await waitFor(()=>reports.length)
  return {state,binding,publish,refresh,restart,reports,mounts,disposed,disk,get service(){return service}}
}

test('managed CLI actions recheck grants before polling without claiming a same-named personal MCP',async t=>{
  for(const id of Object.keys(cliApps)) {
    const {state,binding,service,publish,refresh,disposed}=await setup(t,id)
    const key='@deepseek-ai/dsh-'+id
    assert.equal(binding(),undefined)
    assert.equal(service.account('mcp:'+id),undefined)
    assert(service.owns(key))
    const policy=createPersonalConnectors('1','owner',()=>[],0,assert.fail,null,()=>service)
    const start=operation=>policy.authorizeRpc('connectorAccounts/start',async()=>({ok:true}),
      async()=>true,()=>false,{key,operation})
    assert(!policy.rpc('pluginManager/setBundleEnabled',{name:key}))
    assert.equal(await start('retry'),false)
    assert((await start('check')).ok)
    const login=id==='wecom'?'connect':'sign-in'
    assert((await start(login)).ok)
    state.denied=true
    assert.equal(await start('check'),false)
    assert.equal(await start(login),false)
    if(id==='feishu')assert.equal(await start('link-app'),false)
    publish(null)
    await refresh()
    assert.deepEqual(disposed,[1])
    assert.equal(service.account(key),undefined)
    assert(!service.owns(key))
    assert(!policy.rpc('pluginManager/setBundleEnabled',{name:key}))
    assert.equal(await start(login),false)
  }
})

test('CLI registration loss clears the card and retries the same immutable version',async t=>{
  const {state,service,refresh,reports,mounts,disposed}=await setup(t,'dingtalk')
  const key='@deepseek-ai/dsh-dingtalk'
  state.lost=true
  state.reject=1
  await refresh()
  await waitFor(()=>reports.at(-1).failure==='activation')
  assert.equal(reports.at(-1).applied,null)
  assert(!service.owns(key))
  assert.deepEqual(disposed,[1])
  state.lost=false
  state.reject=0
  await delay(3100)
  await refresh()
  await waitFor(()=>reports.at(-1).applied===1)
  assert.deepEqual(mounts,[1,1,1])
  assert(service.owns(key))
})

test('the gateway blocks new calls before the catalog poll without invalidating an admitted result',async t=>{
  const {state,binding}=await setup(t)
  const app=binding(),response=Promise.withResolvers()
  const denied=()=>Error('not dispatched')
  const result=app.run(undefined,()=>response.promise,denied)
  await waitFor(()=>app.calls===1)
  state.denied=true
  await assert.rejects(app.run(undefined,assert.fail,denied),/not dispatched/)
  response.resolve('completed')
  assert.equal(await result,'completed')
  assert.equal(app.calls,0)
})

test('withdrawal drains parallel calls without blocking the catalog and cleans up after the last one',async t=>{
  const {binding,publish,refresh,disposed,disk}=await setup(t)
  const app=binding(),saved=await disk()
  const first=Promise.withResolvers(),last=Promise.withResolvers()
  const result=app.run(undefined,()=>first.promise,assert.fail)
  const failure=app.run(undefined,()=>last.promise,assert.fail)
  await waitFor(()=>app.calls===2)
  publish(null)
  await refresh()
  assert.equal(binding(),app)
  assert(!await app.allowed())
  await assert.rejects(app.run(undefined,assert.fail,()=>Error('blocked')),/blocked/)
  first.resolve('first')
  assert.equal(await result,'first')
  await refresh()
  assert.deepEqual(disposed,[])
  assert.deepEqual(await disk(),saved)
  const error=Error('provider refused')
  last.reject(error)
  await assert.rejects(failure,e=>e===error)
  await refresh()
  assert.equal(binding(),undefined)
  assert.deepEqual(disposed,[1])
  await assert.rejects(disk(),{code:'ENOENT'})
})

test('a pending permission check cannot keep an application alive or start after withdrawal',async t=>{
  const {state,binding,publish,refresh,disposed}=await setup(t)
  const app=binding()
  state.checking=Promise.withResolvers()
  const pending=app.run(undefined,assert.fail,()=>Error('blocked'))
  assert.equal(app.calls,0)
  publish(null)
  await refresh()
  assert.deepEqual(disposed,[1])
  state.checking.resolve()
  await assert.rejects(pending,/blocked/)
})

test('employee cancellation and workspace shutdown still take priority over an admitted call',async t=>{
  for(const shutdown of [false,true]) {
    const {binding,publish,refresh,restart,disposed}=await setup(t)
    const app=binding(),controller=new AbortController(),response=Promise.withResolvers()
    const result=app.run(controller.signal,()=>response.promise,assert.fail)
    await waitFor(()=>app.calls===1)
    publish(null)
    await refresh()
    if(shutdown)await restart()
    else controller.abort()
    response.resolve('late result')
    await assert.rejects(result,{name:'AbortError'})
    await refresh()
    assert.equal(app.calls,0)
    assert.deepEqual(disposed,[1])
  }
})

test('regranting the same revision during a call never reactivates its old binding',async t=>{
  const {binding,publish,refresh,disposed,mounts}=await setup(t)
  const old=binding(),response=Promise.withResolvers()
  const result=old.run(undefined,()=>response.promise,assert.fail)
  await waitFor(()=>old.calls===1)
  publish(null)
  await refresh()
  publish(1)
  await refresh()
  assert(!await old.allowed())
  assert.deepEqual(mounts,[1])
  response.resolve('original result')
  assert.equal(await result,'original result')
  await waitFor(async()=>{await refresh();return binding()&&binding()!==old})
  assert.deepEqual(disposed,[1])
  assert.deepEqual(mounts,[1,1])
  assert(!await old.allowed())
  assert(await binding().allowed())
})

test('a queued package cannot resurrect a withdrawal',async t=>{
  const {state,binding,publish,refresh,mounts}=await setup(t)
  const original=binding()
  state.hold=Promise.withResolvers()
  publish(2,1)
  await refresh()
  await delay(40)
  publish(null)
  await refresh()
  assert(!binding())
  state.hold.resolve()
  await delay(50)
  assert.deepEqual(mounts,[1])
  assert.equal(await original.allowed(),false)
})

test('busy release waits, failed activation rolls back once, quarantine survives restart and clears for a fix',async t=>{
  const {state,publish,binding,refresh,restart,reports,mounts,disk}=await setup(t)
  state.busy=true
  publish(2,1)
  await refresh()
  await delay(60)
  assert.deepEqual(mounts,[1])
  state.busy=false
  state.reject=2
  await refresh()
  await waitFor(()=>reports.at(-1)?.failure==='activation')
  assert.deepEqual(mounts,[1,2,1])
  assert.equal(binding().revision,1)
  assert((await disk()).rejected)
  await restart()
  await refresh()
  await waitFor(()=>reports.length===3)
  assert.deepEqual(mounts,[1,2,1,1])
  publish(3,1)
  await refresh()
  await waitFor(()=>reports.at(-1)?.applied===3)
  assert.equal(binding().revision,3)
  assert(!(await disk()).rejected)
})

test('unavailable catalog suspends the managed app and restores the verified disk copy when reachable',async t=>{
  const {state,binding,refresh,reports,disk}=await setup(t)
  const snapshot=await disk()
  state.offline=true
  await refresh()
  assert(!binding())
  state.offline=false
  await refresh()
  await waitFor(()=>reports.length===2)
  assert.deepEqual(await disk(),snapshot)
  assert(await binding().allowed())
})

test('only failed discovery retries, with bounded backoff until DSH publishes the tools',async t=>{
  const {state,binding,refresh,reports,mounts}=await setup(t)
  const app=binding(),{signal}=new AbortController()
  let now=Date.now(),attempts=0,listed=0
  t.mock.method(Date,'now',()=>now)
  const tick=async ms=>{now+=ms;await refresh();await delay(0)}
  const discover=async()=>{
    attempts++
    if(!await app.allowed(signal,discover))return
    // Passing the gate alone is not a successful tools/list.
    if(++listed===2)app.toolsReady(signal)
  }
  state.checkOffline=true
  await assert.rejects(app.run(signal,assert.fail,()=>Error('blocked')),/blocked/)
  await tick(9000)
  assert.equal(attempts,0)
  await discover()
  for(const ms of [3000,6000,12000,24000,48000,60000,60000]){
    const before=attempts
    await tick(ms-1)
    assert.equal(attempts,before)
    await tick(1)
    assert.equal(attempts,before+1)
  }
  state.checkOffline=false
  await tick(60000)
  await tick(60000)
  await tick(60000)
  assert.equal(listed,2)
  assert.deepEqual(mounts,[1])
  assert.equal(reports.length,1)
})

test('a pending discovery cannot outlive its connection or withdrawal, or overlap another attempt',async t=>{
  const {state,binding,refresh,publish}=await setup(t)
  const app=binding(),first=new AbortController(),second=new AbortController()
  let now=Date.now(),attempts=0
  t.mock.method(Date,'now',()=>now)
  const tick=async()=>{now+=60000;await refresh();await delay(0)}
  const hold=Promise.withResolvers()
  const retry=async()=>{attempts++;await hold.promise}
  state.checkOffline=true
  assert(!await app.allowed(first.signal,retry))
  first.abort()
  await tick()
  assert.equal(attempts,0)
  assert(!await app.allowed(second.signal,retry))
  app.toolsReady(first.signal)
  await tick()
  await tick()
  assert.equal(attempts,1)
  hold.resolve()
  await delay(0)
  state.checkOffline=false
  state.denied=true
  assert(!await app.allowed(second.signal,retry))
  await tick()
  assert.equal(attempts,1)
  state.checkOffline=true
  assert(!await app.allowed(second.signal,retry))
  publish(null)
  await tick()
  assert(!binding())
  assert.equal(attempts,1)
})

test('a native refresh invalidates the queued retry on success or refusal',async t=>{
  const {state,binding,refresh}=await setup(t)
  const app=binding(),{signal}=new AbortController()
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(const denied of [false,true]) {
    const queued=Promise.withResolvers(),finish=Promise.withResolvers()
    const retry=active=>{queued.resolve(active);return finish.promise}
    state.checkOffline=true
    assert(!await app.allowed(signal,retry))
    now+=3000
    await refresh()
    const active=await queued.promise
    assert(active())
    state.checkOffline=false
    state.denied=denied
    if(await app.allowed(signal,retry))app.toolsReady(signal)
    assert(!active())
    finish.resolve()
    await delay(0)
  }
})

test('a new target can recover a denied discovery once without remounting the same release',async t=>{
  const {state,binding,refresh,reports,mounts}=await setup(t)
  const app=binding(),{signal}=new AbortController()
  let attempts=0
  const discover=async active=>{
    if(!active())return
    attempts++
    if(await app.allowed(signal,discover,active))app.toolsReady(signal)
  }
  state.denied=true
  assert(!await app.allowed(signal,discover))
  state.denied=false
  await refresh()
  assert.equal(attempts,0)
  const target=sha('same version re-enabled between polls')
  state.items=[{...state.items[0],target}]
  await waitFor(async()=>{await refresh();return reports.at(-1)?.target===target})
  assert.equal(attempts,1)
  state.items=[{...state.items[0],target:sha('another source added')}]
  await refresh()
  assert.equal(attempts,1)
  assert.deepEqual(mounts,[1])
  assert.equal(binding(),app)
})

test('a generation expiring during app-check cannot publish tools or arm a retry',async t=>{
  const {state,binding}=await setup(t)
  const app=binding(),{signal}=new AbortController()
  for(const offline of [false,true]) {
    state.checkOffline=offline
    let current=true
    const checking=app.allowed(signal,assert.fail,()=>current)
    current=false
    assert.equal(await checking,false)
    assert.equal(app.pendingTools,undefined)
  }
})

test('an unavailable gateway blocks the next call but does not discard or replay a completed write',async t=>{
  const {state,binding,refresh}=await setup(t)
  const app=binding()
  let writes=0
  const write=async()=>{writes++;state.checkOffline=true;return 'written'}
  assert.equal(await app.run(undefined,write,assert.fail),'written')
  await assert.rejects(app.run(undefined,write,()=>Error('blocked')),/blocked/)
  state.checkOffline=false
  await refresh()
  assert.equal(app.pendingTools,undefined)
  assert.equal(writes,1)
})

// Exercise the patched DSH provider with the actual distribution entry, even
// when setup has already rewritten the installed client.
function resourceProvider() {
  const path='@deepseek-ai/dsh-mcp-client/lib/index.js'
  const modules=new URL('../../node_modules/',import.meta.url)
  const backup=new URL('.workthink-upstream/'+hashes[path],modules)
  const source=oauthCallback(readFileSync(existsSync(backup)?backup:new URL(path,modules),'utf8'),replaceOnce)
  const start=source.indexOf('resources: { async request(request, exec)')
  return '({'+source.slice(start,source.indexOf('async dispose()',start))+'}).resources'
}
const providerSource=resourceProvider()
function resources(distributed,invoke) {
  const client={getServerCapabilities:()=>({resources:{}}),listResources:invoke,listResourceTemplates:invoke,readResource:invoke}
  const lifetime=new AbortController()
  const record={distributed,connectedAt:1,wire:{client,lifetime,run:fn=>fn(lifetime.signal)}}
  const scope={current:record,AbortSignal,McpToolError,config:{toolCallTimeoutMs:5000},
    binding:{redacting:false},refusal:()=>undefined,mcpRequestError:error=>error}
  scope.isCurrent=r=>r===scope.current&&!lifetime.signal.aborted
  const provider=runInNewContext(providerSource,scope)
  const caller=new AbortController()
  return {request:input=>provider.request(input,caller),record,scope,caller,lifetime}
}

const unavailable={code:'MCP_SERVER_UNAVAILABLE',message:'应用不可用或已撤回。'}
const read={method:'resources/read',uri:'test://minutes/one'}
const requests=[{method:'resources/list',cursor:'page2'},{method:'resources/templates/list',cursor:'page3'},read]

test('managed resources check each explicit cursor or read once, while personal MCP stays independent',async t=>{
  const {binding,state}=await setup(t)
  const app=binding(),proof=t.mock.method(app,'allowed')
  const calls=[]
  const invoke=(args,options)=>{
    assert.equal(options.timeout,5000)
    calls.push({...args})
    return 'synthetic'
  }
  const managed=resources(app,invoke),personal=resources(undefined,invoke)
  for(const request of requests)assert.equal(await managed.request(request),'synthetic')
  assert.deepEqual(calls,[{cursor:'page2'},{cursor:'page3'},{uri:read.uri}])
  assert.equal(proof.mock.callCount(),3)
  state.denied=true
  for(const request of requests)await assert.rejects(managed.request(request),unavailable)
  assert.equal(calls.length,3)
  state.checkOffline=true
  for(const request of requests)assert.equal(await personal.request(request),'synthetic')
  assert.equal(proof.mock.callCount(),6)
  assert.equal(app.pendingTools,undefined)
  assert.equal(app.calls,0)
})

test('admitted resource operations preserve native results and failures after withdrawal',async t=>{
  const {binding,state}=await setup(t)
  const app=binding()
  const error=Error('private detail')
  for(const fail of [false,true]) {
    for(const fault of ['denied','checkOffline']) {
      const {request}=resources(app,()=>{
        assert.equal(app.calls,1)
        state[fault]=true
        if(fail)throw error
        return 'admitted result'
      })
      for(const input of requests) {
        if(fail)await assert.rejects(request(input),e=>e===error)
        else assert.equal(await request(input),'admitted result')
        assert.equal(state[fault],true)
        await assert.rejects(request(input),unavailable)
        state[fault]=false
      }
      assert.equal(app.calls,0)
      assert.equal(app.pendingTools,undefined)
    }
  }
})

test('a resource request pins its release and cannot reuse a replacement with the same name',async t=>{
  const {binding,publish,refresh,reports}=await setup(t)
  const started=Promise.withResolvers(),result=Promise.withResolvers()
  const original=binding()
  const old=resources(original,()=>{started.resolve();return result.promise})
  const pending=old.request(read)
  await started.promise
  publish(2,1)
  await refresh()
  assert.equal(original.calls,1)
  result.resolve('version 1')
  assert.equal(await pending,'version 1')
  await waitFor(async()=>{await refresh();return reports.at(-1).applied===2})
  assert.notEqual(binding(),original)
  await assert.rejects(old.request(read),unavailable)
  assert.equal(await resources(binding(),()=> 'version 2').request(read),'version 2')
})

test('expiry, replacement and cancellation still stop a resource during admission or execution',async t=>{
  const {binding}=await setup(t)
  const app=binding()
  for(const phase of ['check','execute'])for(const reason of ['expired','replaced','caller','lifetime']) {
    const send=t.mock.fn(()=>{if(phase==='execute')stop();return 42})
    const {request,record,scope,caller,lifetime}=resources(app,send)
    const cancelled=Error('cancelled')
    function stop(){
      if(reason==='expired')record.expired=Promise.resolve()
      else if(reason==='replaced')scope.current={...record}
      else (reason==='caller'?caller:lifetime).abort(cancelled)
    }
    const proof=t.mock.method(app,'allowed',async signal=>{
      if(phase==='check')stop()
      return !signal.aborted
    })
    await assert.rejects(request(read),['caller','lifetime'].includes(reason)?e=>e===cancelled:unavailable)
    assert.equal(send.mock.callCount(),phase==='check'?0:1)
    assert.equal(app.calls,0)
    proof.mock.restore()
  }
})
