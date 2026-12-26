import { setTimeout as delay } from 'node:timers/promises'
import { requestSkills } from '../shared/intake.js'

export function apply(ctx) {
  if (process.platform !== 'linux' || process.env.WORKTHINK_MANAGED !== '1') return
  registerDiscovery(ctx)
}

// One authenticated poll per workspace. Both plugins must finish applying
// their own grants before DSH captures a tool step.
export function registerDiscovery(ctx,request=requestSkills) {
  const lifetime=new AbortController()
  let pending,initialized=false
  async function discover() {
    let catalog={}
    try {
      const result=await request('catalog','',lifetime.signal)
      if(Array.isArray(result.skills) && result.skills.every(item=>typeof item?.name==='string')) {
        catalog=result
        initialized=true
      }
    } catch {
      // An empty update drops managed tools. Existing skill files can still
      // be in use, and every new invocation checks authorization again.
    }
    if(!lifetime.signal.aborted) await ctx.parallel('workthink/catalog',catalog)
  }
  function list() {
    pending??=discover().finally(()=>{pending=undefined})
    return pending
  }
  const registry={
    list,
    // A cold DSH can resume an overdue turn before bootstrap writes the
    // intake file. A successful catalog proves the gateway accepted this
    // home, address and generation in ready state. Never relax relay auth.
    async beforeStep(signal=lifetime.signal) {
      const stop=AbortSignal.any([lifetime.signal,signal,AbortSignal.timeout(95000)])
      do {
        stop.throwIfAborted()
        await list()
        stop.throwIfAborted()
        if(initialized) return
        await delay(250,undefined,{signal:stop})
      } while(true)
    },
    // Do not reuse a poll that started before a new grant or withdrawal.
    // The next request is metadata-only and cannot contact a remote service.
    async refresh() {
      if(pending) await pending
      await list()
      return initialized
    },
  }
  ctx.provide('workthinkDiscovery',registry)
  bindDiscovery(ctx,registry)
  const timer=setInterval(()=>list().catch(()=>ctx.logger.warn('工作区目录同步失败，将重试。')),3000)
  timer.unref()
  ctx.effect(()=>()=>{
    clearInterval(timer)
    lifetime.abort()
  })
  return registry
}

// DSH 0.3 takes its immutable ToolStep snapshot *before* agent/pre-step.
// Refresh at the two native entry points that can start a managed turn.
// Leave the request body, its authentication and the chosen Agent to DSH.
function bindDiscovery(ctx,registry) {
  ctx.on('webserver/request',async(req,_res,next)=>{
    if(req.method==='POST' && /^\/api\/session\/(?:prompt|updateQueue)(?:\?|$)/.test(req.url))
      await registry.refresh()
    return next()
  })
  ctx.on('schedule/resolve-agent',async(_sessionId,next)=>{
    if(!await registry.refresh()) await registry.beforeStep()
    return next()
  },{prepend:true})
  ctx.on('agent/pre-step',async({signal},next)=>{
    await registry.beforeStep(signal)
    return next()
  })
}
