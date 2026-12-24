// Enterprise resources stay outside both personal discovery roots.
import { mkdtemp,realpath,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshot } from '../../skills/package.mjs'
import { installPackage,readPackage } from './packages.js'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { builtins } from '../../skills/definitions.mjs'

const bundled=new Map(builtins.map(item=>[item.name,item]))
const locator=item=>[item.publication??item.source,item.revision].join(':')
function candidate(item) {
  const company=item.source==='company'
  const info={name:item.name,description:item.description,provider:'workthink',
    source:company?'bundled':'custom',rank:10,locator:locator(item),
    invocation:{userInvocable:true,modelInvocable:true}}
  if(company) info.resourceBase={kind:'directory',path:fileURLToPath(new URL('../../skills/'+item.path,import.meta.url)).replaceAll('\\','/')}
  return info
}

export function provider(control,request,notify=()=>{},syncData=async()=>{}) {
  const stable=builtins.map(candidate)
  // Keep the same grant object only while its version remains continuously visible.
  const grants=new Map()
  function discard(grant) {
    const pending=grant.directory
    delete grant.directory
    pending?.then(({root})=>rm(root,{recursive:true,force:true})).catch(()=>{})
  }
  async function resources(grant,skill) {
    const pack=snapshot(skill.files)
    if(pack.digest!==skill.digest)throw Error('Invalid skill package')
    const prior=grant.directory
    if(prior) {
      const {path}=await prior
      if(await readPackage(path,pack.files).then(item=>item.digest===pack.digest,()=>false))return path
      if(grant.directory===prior)discard(grant)
    }
    if(grants.get(locator(skill))!==grant)return
    if(!grant.directory) {
      const pending=realpath(tmpdir()).then(dir=>mkdtemp(join(dir,'wt-enterprise-'))).then(async root=>{
        try {return {root,path:await installPackage(root,pack)}}
        catch(error){await rm(root,{recursive:true,force:true});throw error}
      })
      grant.directory=pending
      pending.catch(()=>{if(grant.directory===pending)delete grant.directory})
    }
    return (await grant.directory).path
  }
  let changed, pending, initialized=false
  async function discover() {
    let entries=[],complete=false,tools=[]
    try {
      const {skills,data=[]}=await request('catalog','',control.signal)
      control.signal.throwIfAborted()
      entries=skills.map(candidate)
      const visible=new Set(entries.filter(item=>item.name.startsWith('org-')).map(item=>item.locator))
      for(const [version,grant] of grants)if(!visible.has(version)){
        grants.delete(version)
        discard(grant)
      }
      for(const version of visible)if(!grants.has(version))grants.set(version,{})
      complete=true
      initialized=true
      await syncData(data)
      tools=data
    } catch {
      // Drop managed tools on a failed catalog or MCP listing, including
      // after bootstrap. Built-ins and ordinary conversation remain usable.
      await syncData([]).catch(()=>{})
    }
    const signature=JSON.stringify([entries,tools])
    if (changed!==undefined && changed!==signature) {
      control.invalidate()
      notify()
    }
    changed=signature
    return {candidates:[...stable,...entries],complete}
  }
  function list() {
    pending??=discover().finally(()=>{pending=undefined})
    return pending
  }
  // Invalidate DSH's per-directory catalog after edits or withdrawals. This
  // metadata check never touches the activity lease or caches skill bodies.
  const timer=setInterval(list,3000)
  timer.unref()
  control.signal.addEventListener('abort',()=>{
    clearInterval(timer)
    for(const grant of grants.values())discard(grant)
    grants.clear()
  },{once:true})
  return {
    name:'workthink',
    list,
    // A cold DSH can resume an overdue turn before bootstrap writes the
    // intake file. A successful catalog proves the gateway accepted this
    // home, address and generation in ready state. Never relax relay auth.
    async beforeStep(signal=control.signal) {
      const stop=AbortSignal.any([control.signal,signal,AbortSignal.timeout(95000)])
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
      return list()
    },
    async get({locator:version,rank,...summary},options={}) {
      const item=bundled.get(summary.name)
      if (item) return {...summary,content:item.content}
      try {
        const enterprise=summary.name.startsWith('org-')
        const grant=grants.get(version)
        if(enterprise&&!grant)return undefined
        const command=enterprise?version.replace(':','@'):summary.name
        const {skill}=await request('skill',command,options.signal??control.signal)
        if (skill.name===summary.name && locator(skill)===version) {
          if(!enterprise)return {...summary,content:skill.content}
          if(grants.get(version)!==grant)return undefined
          const path=await resources(grant,skill)
          if(!path||grants.get(version)!==grant)return undefined
          return {...summary,content:skill.content,resourceBase:{kind:'directory',path}}
        }
      } catch (error) {
        if (options.signal?.aborted) throw error
      }
      control.invalidate()
      return undefined
    },
  }
}

// DSH 0.3 takes its immutable ToolStep snapshot *before* agent/pre-step.
// Refresh at the two native entry points that can start a managed turn.
// Leave the request body, its authentication and the chosen Agent to DSH.
export function bindDiscovery(ctx,registry) {
  ctx.on('webserver/request',async(req,_res,next)=>{
    if(req.method==='POST' && /^\/api\/session\/(?:prompt|updateQueue)(?:\?|$)/.test(req.url))
      await registry.refresh()
    return next()
  })
  ctx.on('schedule/resolve-agent',async(_sessionId,next)=>{
    await registry.refresh()
    await registry.beforeStep()
    return next()
  },{prepend:true})
  ctx.on('agent/pre-step',async({signal},next)=>{
    await registry.beforeStep(signal)
    return next()
  })
}
