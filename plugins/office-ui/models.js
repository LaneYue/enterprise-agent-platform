// Loaded only in a managed DSH. Use the stock pi-ai registry and model
// selector. The host relay remains authoritative even between refreshes.
import {setTimeout as delay} from 'node:timers/promises'
import { readFile } from 'node:fs/promises'

const reference='WORKTHINK_ROUTE_ACCESS'
const owned=provider=>/^wt-[a-f0-9-]{36}$/.test(provider)
const blank={provider:'deepseek-official',model:'deepseek-flash'}

// DSH subtracts the routed completion budget before headroom. Preserve a
// working native budget. For tight windows reserve at most one quarter
// of the window and leave at least half the remaining space for messages.
export function compactPolicies(defaults,active) {
  const policies=[]
  for(const [provider,{profile}] of active)for(const {id,contextWindow,maxTokens} of profile.models) {
    const remaining=contextWindow-maxTokens
    const retained=defaults.retainTokens??Math.floor(remaining*defaults.retainRatio)
    const headroomTokens=remaining-defaults.headroomTokens>retained
      ? defaults.headroomTokens : Math.floor(Math.min(remaining/2,contextWindow/4))
    const output=Math.min(maxTokens,defaults.maxTokens,Math.max(1,headroomTokens))
    if(headroomTokens!==defaults.headroomTokens||output!==defaults.maxTokens)
      policies.push(Object.freeze({provider,model:id,headroomTokens,maxTokens:output}))
  }
  return policies.length?Object.freeze([...policies,...defaults.modelPolicies]):defaults.modelPolicies
}

async function discover(signal) {
  const {models}=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
  if(!models || !Number.isInteger(models.port)||models.port<1024||models.port>65535||
    !/^wt_[a-f0-9-]{36}_[a-zA-Z0-9_-]{43}$/.test(models.access))throw Error('not ready')
  const response=await fetch('http://host.docker.internal:'+models.port+'/workspace/catalog',{
    method:'POST',headers:{authorization:'Bearer '+models.access},redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(3500)])})
  if(!response.ok){await response.body?.cancel();throw Error('not ready')}
  const {routes,preferred,family,paused}=await response.json()
  const {access:official}=JSON.parse(await readFile('/tmp/workthink-official.json','utf8'))
  return {...models,routes,preferred,family,official:paused?null:official}
}

export function bindModelCatalog(ctx,load=discover) {
  const active=new Map()
  const abort=new AbortController()
  let inflight,credential,officialCredential,lastFamily,missed=false
  let policies=new WeakMap()
  ctx.provide('workthinkCatalog',{
    policies(defaults){
      if(!policies.has(defaults))policies.set(defaults,compactPolicies(defaults,active))
      return policies.get(defaults)
    },
    allows(provider,model){
      if(provider===blank.provider)return !!officialCredential && (
        model===blank.model&&lastFamily!=='pro'||model==='deepseek-v4-pro'&&lastFamily!=='flash')
      return !!active.get(provider)?.profile.models.some(m=>m.id===model)
    },
    endpoint(provider){return active.get(provider)?.profile.baseURL},
  })
  const apply=async({routes,preferred,access,port,official=null,family='all'})=>{
    if(abort.signal.aborted)return
    const desired=new Map()
    for(const {binding,label,protocol,config,models} of routes) {
      const url='http://host.docker.internal:'+port+'/provider/'+binding
      const profile={...config,displayName:label,apiKeyEnv:reference,api:protocol,
        baseURL:protocol==='openai-completions'?url+'/v1':url,models}
      desired.set('wt-'+binding,profile)
    }
    // Forget withdrawn entries first. The old in-flight model stream may
    // finish, but the relay rechecks a subsequent call before forwarding.
    let changed=false
    for(const [id,route] of active)if(!desired.has(id)) {
      route.handle()
      active.delete(id)
      policies=new WeakMap()
      changed=true
    }
    if(family!==lastFamily){
      ctx.emit('workthink/official-family',family)
      lastFamily=family
      changed=true
    }
    if(official!==officialCredential) {
      if(official)await ctx.credentials.set('WORKTHINK_OFFICIAL_ACCESS',official)
      else await ctx.credentials.unset('WORKTHINK_OFFICIAL_ACCESS')
      officialCredential=official
      changed=true
    }
    if(desired.size && access!==credential) {
      await ctx.credentials.set(reference,access)
      credential=access
    }
    if(abort.signal.aborted)return
    for(const [id,profile] of desired) {
      const hash=JSON.stringify(profile)
      const previous=active.get(id)
      if(previous?.hash===hash)continue
      if(previous)previous.handle.replace(profile)
      const handle=previous?.handle??ctx.piAiProviders.register(id,profile)
      active.set(id,{handle,hash,profile})
      policies=new WeakMap()
      changed=true
    }
    const prior=ctx.agentDefaultModel.currentSelection()
    // Writes use DSH's default service, never an existing conversation.
    // Restore policy if a manual session selection also updated the global
    // default. The session itself retains its explicit model projection.
    // A disabled scope default can leave other grants available. Keep the
    // employee's last authorized route, but don't let its saved session
    // effort (possibly withdrawn since then) become a new-session override.
    const retained=desired.get(prior.provider)?.models.some(m=>m.id===prior.model)
      ? {provider:prior.provider,model:prior.model} : owned(prior.provider)?blank:null
    const [binding,...parts]=preferred?.split('/')??[]
    const builtin=family==='pro'?{provider:'deepseek-official',model:'deepseek-v4-pro'}:blank
    const next=preferred?{provider:'wt-'+binding,model:parts.join('/')}:
      official?builtin:retained
    if(next && (next.provider!==prior.provider||next.model!==prior.model||
        owned(next.provider)&&prior.reasoningEffort!==undefined)) {
      await ctx.agentDefaultModel.saveSelection(next)
      changed=true
    }
    if(changed)ctx.emit('llm/models-updated',ctx.agentDefaultModel.currentSelection().provider)
  }
  const refresh=()=>{
    if(abort.signal.aborted)return
    inflight??=load(abort.signal).then(apply).then(()=>{missed=false;return true}).catch(()=>{
      // Never downgrade an existing conversation to a different provider
      // during a control-plane outage. Drop stale discovery on repeated
      // failure. A temporary fetch error must not overwrite saved settings.
      if(missed&&!abort.signal.aborted) {
        for(const item of active.values())item.handle()
        active.clear()
        policies=new WeakMap()
      }
      missed=true
      return false
    }).finally(()=>{inflight=undefined})
    return inflight
  }
  const fresh=async()=>{
    if(inflight)await inflight
    return refresh()
  }
  ctx.on('webserver/request',async(req,_res,next)=>{
    if(req.method==='POST' && /^\/api\/(?:models\/catalog|session\/(?:prompt|create|updateQueue))(?:\?|$)/.test(req.url))
      await fresh()
    return next()
  })
  ctx.on('schedule/resolve-agent',async(_id,next)=>{
    // DSH can wake a schedule before the host has published this generation.
    // A successful empty catalog is valid. An unavailable one is not.
    const stop=AbortSignal.any([abort.signal,AbortSignal.timeout(95000)])
    while(!await fresh())await delay(300,undefined,{signal:stop})
    return next()
  },{prepend:true})
  ctx.effect(()=>{
    const timer=setInterval(refresh,2500)
    timer.unref()
    return ()=>{abort.abort();clearInterval(timer)}
  })
  void refresh()
  return refresh
}
