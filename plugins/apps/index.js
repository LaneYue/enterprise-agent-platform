import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { intake, post } from '../shared/intake.js'
import { accountKey, artwork, isCli, manifest, packageName, serverName, validId } from './release.js'
import { attachCli } from './cli.js'
import { localStore, prepare, verifyRelease } from './install.js'
import { apply as connect, registerSkill } from './connector.js'

export function apply(ctx) {
  if(process.platform!=='linux'||process.env.WORKTHINK_MANAGED!=='1'||!process.env.WORKTHINK_CONNECTOR_OWNER)return
  ctx.inject(['mcpManager','mcpAccounts','systemPrompt','skills','workthinkDiscovery'],scope=>{
    const {refresh}=distribute(scope,process.env.DSH_HOME)
    // Discovery is awaited by DSH before creating a tool step. Never put
    // package installation, network retries or OAuth in that critical path.
    scope.on('workthink/catalog',()=>{void refresh()})
    void refresh()
  })
}

async function request(action,input,signal) {
  try {
    return await (await post(await intake(),action,JSON.stringify(input),{},signal)).json()
  } catch(error) {
    const status=error.httpStatus
    if(action==='app-check'&&status>=400&&status<500&&status!==408&&status!==429)throw Error('denied')
    throw Error('network')
  }
}

// The existing catalog poll drives retries. DSH serializes refreshTools with
// native list changes and aborts this signal on logout or connection replacement.
async function retryDiscovery(entry,target) {
  let pending=entry.pendingTools
  if(pending.signal.aborted) {
    entry.pendingTools=undefined
    return
  }
  // A disable/enable pair may fall entirely between polls. A new target
  // permits one fresh check even if the previous target was denied.
  if(pending.target!==target) {
    pending=entry.pendingTools={...pending,target,after:0,delay:0}
  }
  if(pending.after>Date.now())return
  pending.after=Infinity
  try {await pending.refresh(()=>entry.pendingTools===pending)}
  finally {
    pending.delay=Math.min(60000,pending.delay*2||3000)
    pending.after=Date.now()+pending.delay
  }
}

async function personallyInstalled(home,app) {
  if(app.kind!=='official')return false
  const file=join(home,'profiles','web','workthink-apps','package.json')
  const profile=JSON.parse(await readFile(file,'utf8'))
  return profile.dsh.profile.bundles.includes(packageName(app))
}

async function attach(ctx,release,allowed,personal) {
  const {app}=release
  if(isCli(app))return attachCli(ctx,app,personal)
  const server=serverName(app)
  const exists=()=>ctx.mcpManager.list().some(row=>row.name===server&&row.configured)
  if(exists()!==personal)throw Error('conflict')
  // Never import from home. Only the pinned official plugin or the verified
  // app template can register a connector with the native account service.
  const builtin=!personal&&app.kind==='official'?await import(packageName(app)):null
  const fiber=ctx.plugin({name:'workthink-app-'+app.id,apply:async scope=>{
    if(builtin)await builtin.apply(scope,{url:app.endpoint,toolLoading:'eager'})
    else if(!personal)connect(scope,app)
    registerSkill(scope,release,allowed)
  }})
  try {
    await fiber
    if(!exists())throw Error('missing registration')
    return ()=>fiber.dispose()
  } catch {
    await fiber.dispose()
    throw Error('activation')
  }
}

const accepted=(target,version)=>target && Number.isSafeInteger(version) &&
  (target.revision===version || target.previous===version)
const safeError=error=>['integrity','unsupported','activation','network','conflict'].includes(error.message)?error.message:'install'

export function distribute(ctx,home,call=request,mount=attach) {
  const live=new Map(),bindings=new Map(),jobs=new Map(),reported=new Map(),retry=new Map()
  const stop=new AbortController()
  const {signal}=stop
  let desired=new Map(),storage,pending,busy=false,installing=false
  const notify=()=>ctx.emit('plugin-manager/changed',{reason:'plugin'})
  ctx.provide('workthinkApps',{
    binding:server=>bindings.get('mcp:'+server),
    account:key=>bindings.get(key),
    owns:name=>[...bindings.values()].some(({app})=>app.kind==='official'&&packageName(app)===name),
    custom:()=>[...live.values()].filter(({app,retiring})=>!retiring&&app.kind==='custom').map(({app,revision})=>({
      id:app.id,key:accountKey(app),title:app.title,revision,ui:app.ui,
    })),
    async picture(id,revision,role) {
      const entry=live.get(id)
      if(!entry||entry.revision!==revision||!Object.hasOwn(artwork,role))return
      const bytes=entry.assets?.[artwork[role]]
      if(bytes&&await entry.allowed())return bytes
    },
  })

  async function unload(id) {
    const entry=live.get(id)
    if(!entry)return
    live.delete(id)
    entry.pendingTools=undefined
    try {await entry.dispose()} finally {
      bindings.delete(accountKey(entry.app))
      reported.delete(id)
      notify()
    }
  }

  async function activate(release,record) {
    const {app,revision,digest}=release
    const id=app.id,key=accountKey(app)
    const personal=await personallyInstalled(home,app)
    const entry={app,revision,digest,record,personal,assets:release.assets,calls:0}
    const active=()=>!signal.aborted&&!entry.retiring&&live.get(id)===entry&&accepted(desired.get(id),revision)
    const check=async abort=>{
      if(signal.aborted||abort?.aborted||entry.retiring||!accepted(desired.get(id),revision))return 'denied'
      // An already authorized server can begin discovery before mount settles.
      if(live.get(id)!==entry)return 'unavailable'
      try {
        const proof=await call('app-check',{id,revision},abort?AbortSignal.any([abort,signal]):signal)
        return proof.digest===digest&&active()&&!abort?.aborted?'allowed':'denied'
      } catch(error) {
        return active()&&!abort?.aborted&&error.message==='network'?'unavailable':'denied'
      }
    }
    entry.allowed=async (abort,refresh,eligible)=>{
      const target=desired.get(id)?.target
      const access=await check(abort)
      // Only DSH tool discovery supplies a refresh callback. Never queue a
      // business operation, a skill read or an account action for replay.
      if(refresh) {
        if(abort.aborted||signal.aborted||eligible&&!eligible())return false
        if(entry.pendingTools?.signal!==abort)entry.pendingTools=undefined
        if(access==='denied') {
          // Invalidate already queued work. No timer can retry this target.
          entry.pendingTools={signal:abort,refresh,target,after:Infinity}
        } else if(access==='unavailable') {
          entry.pendingTools??={signal:abort,refresh,target,delay:3000,after:Date.now()+3000}
        }
      }
      return access==='allowed'
    }
    entry.toolsReady=abort=>{
      if(entry.pendingTools?.signal===abort)entry.pendingTools=undefined
    }
    entry.run=async (abort,invoke,denied)=>{
      // Admit one DSH call, including its native pagination and OAuth refresh.
      const allowed=await entry.allowed(abort)
      abort?.throwIfAborted()
      if(!allowed||!active())throw denied()
      entry.calls++
      try {
        const result=await invoke()
        abort?.throwIfAborted()
        signal.throwIfAborted()
        return result
      } finally {
        entry.calls--
        if(!entry.calls&&entry.retiring&&!signal.aborted)void refresh()
      }
    }
    // Keep ownership until disposal finishes. A native CLI account uses its package
    // name and must never capture a personal MCP server with the same short name.
    if(!personal)bindings.set(key,entry)
    try {
      entry.dispose=await mount(ctx,release,entry.allowed,personal)
      if(signal.aborted||!accepted(desired.get(id),revision)){
        await entry.dispose()
        throw Error('network')
      }
      live.set(id,entry)
      notify()
    } catch(error) {
      bindings.delete(key)
      throw error
    }
  }

  async function receipt(target,failure=null) {
    const {id,revision}=target
    if(signal.aborted||desired.get(id)?.target!==target.target)return
    const applied=live.get(id)?.revision??null
    const report={id,revision,target:target.target,applied,failure}
    const key=JSON.stringify(report)
    if(reported.get(id)===key)return
    await call('app-report',report,signal)
    reported.set(id,key)
  }

  async function reconcile(target,store,jobSignal) {
    const {id,revision,digest}=target
    const valid=()=>!jobSignal.aborted&&desired.get(id)?.target===target.target
    let current=live.get(id)
    if(current) {
      try {
        await store.verify(current.record,current.app,current.assets)
        if(!accepted(target,current.revision)||current.personal!==await personallyInstalled(home,current.app))throw Error()
      } catch {
        if(!valid())return
        await unload(id)
        current=null
      }
    }
    if(!valid())return
    if(current?.revision===revision&&current.digest===digest) {
      await receipt(target)
      retry.delete(id)
      return
    }
    const disk=await store.load(id)
    const fetchRelease=async version=>{
      const data=await call('app-package',{id,revision:version},jobSignal)
      const app=manifest(data.app,process.env.WORKTHINK_OFFLINE_LAB==='1')
      if(app.id!==id||version===revision&&data.digest!==digest)throw Error('integrity')
      return {...data,app,revision:version}
    }
    // Reuse only a release still explicitly authorized by this generation.
    if(!current&&accepted(target,disk.revision)) {
      const saved=await verifyRelease(await fetchRelease(disk.revision))
      const intact=disk.digest===saved.digest&&await store.verify(disk,saved.app,saved.assets).then(()=>true,()=>false)
      if(intact&&valid()) {
        await activate(saved,disk)
        if(disk.revision===revision)return receipt(target)
        current=live.get(id)
      }
    }
    if(disk.rejected===digest)throw Error('activation')
    if(current&&(busy||current.calls))return
    const candidate=await fetchRelease(revision)
    if(!valid())return
    const custom=candidate.app.kind==='custom'
    // At most one pnpm process per home. Catalog checks and withdrawals
    // keep running while it works, including for the app being prepared.
    if(custom&&installing)return
    if(custom)installing=true
    let next
    try { next=await prepare(candidate,jobSignal) }
    finally { if(custom)installing=false }
    if(!valid())return
    const record=await store.stage(next)
    try {
      const proof=await call('app-check',{id,revision},jobSignal)
      if(!valid()||proof.digest!==digest||current&&(busy||current.calls))return
      await unload(id)
      try {
        if(!valid())return
        await activate(next,record)
        await store.save(id,record)
      } catch(error) {
        await unload(id)
          // A CLI release has no replaceable package. Retry after a transient plugin conflict.
          if(error.message==='activation'&&!isCli(next.app))await store.save(id,{...disk,rejected:digest})
        if(current&&valid()&&target.previous===current.revision)await activate(current,current.record)
        throw error
      }
    } finally {
      await store.discard(live.get(id)?.record===record?disk:record).catch(()=>{})
    }
    retry.delete(id)
    await receipt(target)
  }

  async function poll() {
    let targets
    try {
      const index=await call('app-index',{},signal)
      busy=index.busy
      const {items}=index
      if(!Array.isArray(items)||items.some(x=>!validId(x.id)||!Number.isSafeInteger(x.revision)||
        !/^[a-f0-9]{64}$/.test(x.digest)||!/^[a-f0-9]{64}$/.test(x.target)))throw Error('catalog')
      targets=new Map(items.map(t=>[t.id,t]))
    } catch {
      // An unreachable catalog is not a withdrawal. Suspend only our own
      // registrations and retain the last verified objects for the next poll.
    }
    if(signal.aborted)return
    desired=targets??new Map()
    for(const [id,job] of jobs)if(desired.get(id)?.target!==job.target)job.stop.abort()
    for(const [id,entry] of live) {
      const target=desired.get(id)
      if(entry.retiring||!accepted(target,entry.revision)) {
        // Disposing the DSH provider cancels its connection. Keep the binding
        // closed to new calls until the last admitted invocation settles.
        if(!entry.calls)await unload(id)
        else if(!entry.retiring) {
          entry.retiring=true
          entry.pendingTools=undefined
          notify()
        }
      } else if(entry.pendingTools)void retryDiscovery(entry,target.target).catch(()=>ctx.logger.warn('应用工具发现暂不可用，将自动重试。'))
    }
    if(!targets)return
    storage??=await localStore(home)
    for(const id of await storage.saved())if(!targets.has(id)&&!jobs.has(id)&&!live.has(id)) {
      await storage.forget(id)
    }
    for(const map of [retry,reported])for(const id of map.keys())if(!targets.has(id))map.delete(id)
    for(const target of targets.values()) {
      const {id}=target
      const last=retry.get(id)
      if(live.get(id)?.retiring||jobs.has(id)||last?.target===target.target&&last.after>Date.now())continue
      const job={target:target.target,stop:new AbortController()}
      jobs.set(id,job)
      job.done=reconcile(target,storage,AbortSignal.any([signal,job.stop.signal])).catch(async error=>{
        if(job.stop.signal.aborted||signal.aborted)return
        const failure=safeError(error)
        const delay=Math.min(60000,last?.target===target.target?last.delay*2:3000)
        retry.set(id,{target:target.target,after:Date.now()+delay,delay})
        await receipt(target,failure).catch(()=>{})
      }).finally(()=>jobs.delete(id))
    }
  }
  function refresh() {
    pending??=poll().catch(()=>ctx.logger.warn('应用同步暂不可用，将自动重试。')).finally(()=>{pending=undefined})
    return pending
  }
  ctx.effect(()=>async()=>{
    stop.abort()
    await pending
    await Promise.allSettled([...jobs.values()].map(item=>item.done))
    for(const id of live.keys())await unload(id)
  })
  return {refresh}
}
