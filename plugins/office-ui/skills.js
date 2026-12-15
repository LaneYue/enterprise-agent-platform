// DSH owns slash completion, context selection and invocation. Only the
// trusted, image-bundled skills have a directory for additional resources.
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
  let changed, pending, initialized=false
  async function discover() {
    let entries=[],complete=false
    try {
      const {skills,data=[]}=await request('catalog','',control.signal)
      entries=skills.map(candidate)
      complete=true
      initialized=true
      await syncData(data).catch(()=>{}) // A disconnected app must not block unrelated skills.
    } catch { /* Bootstrap and reconnect can precede the first valid generation. */ }
    const signature=JSON.stringify(entries)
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
  control.signal.addEventListener('abort',()=>clearInterval(timer),{once:true})
  return {
    name:'workthink',
    list,
    // A cold DSH can resume an overdue turn before bootstrap writes the
    // intake file. A successful catalog proves the gateway accepted this
    // home, address and generation in ready state. Never relax relay auth.
    async beforeStep(signal) {
      const stop=AbortSignal.any([control.signal,signal,AbortSignal.timeout(95000)])
      do {
        stop.throwIfAborted()
        await list()
        stop.throwIfAborted()
        if(initialized) return
        await delay(250,undefined,{signal:stop})
      } while(true)
    },
    async get({locator:version,rank,...summary},options={}) {
      const item=bundled.get(summary.name)
      if (item) return {...summary,content:item.content}
      try {
        const {skill}=await request('skill',summary.name,options.signal??control.signal)
        if (skill.name===summary.name && locator(skill)===version) return {...summary,content:skill.content}
      } catch (error) {
        if (options.signal?.aborted) throw error
      }
      control.invalidate()
      return undefined
    },
  }
}
