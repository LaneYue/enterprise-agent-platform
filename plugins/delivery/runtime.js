// Managed Linux containers only. A committed event publishes the staged
// snapshot so later edits cannot silently change an older delivery card.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { intake, post } from '../shared/intake.js'
import { drainSnapshots, interruptedBatch, queuedSnapshots, scanOriginals } from './outbox.js'
import { join } from 'node:path'
import { publishDelivery } from './delivery.js'
import { activeWork, automationStatus } from './automation.js'

export function monitor(ctx,load=intake) {
  const home=process.env.WORKTHINK_HOME
  const outbox=join(home,'archive-outbox')
  const uploads=join(home,'attachments/v1/files')
  mkdirSync(outbox,{mode:0o700,recursive:true})
  const lifetime=new AbortController()
  const {signal}=lifetime
  let archiving,reporting,pending=0,retry=false,changed=true
  let lastScan=0, originalError=false, legacyHints=new Map()
  const problem=join(outbox,'capture.error')
  // An interrupted native commit is ambiguous. Preserve staged bytes for
  // inspection and never rebuild an old delivery from a later working copy.
  let interrupted=false
  const markProblem=()=>{
    try {
      if(realpathSync(outbox)!==outbox) throw Error('unexpected outbox')
      if(!existsSync(problem)) writeFileSync(problem,'snapshot failed\n',{flag:'wx',mode:0o600})
      interrupted=false
    }
    catch {interrupted=true}
  }
  try {if(interruptedBatch(outbox)) markProblem()} catch {interrupted=true}
  let schedule
  ctx.inject(['schedule'],fork=>{
    schedule=fork.schedule
    fork.on('schedule/changed',()=>{changed=true;void tick()})
    fork.effect(()=>()=>{schedule=undefined})
  })
  ctx.on('session/event',(session,event)=>{
    changed=true
    if (event.type!=='deliverables/presented') return
    try {
      pending+=publishDelivery(session,event)
    } catch {
      // A failed copy must not disable DSH or be mistaken for a committed
      // version. Keep the fault visible across restarts until inspected.
      markProblem()
    }
    void tick()
  })

  // Slow scans and uploads still need a busy heartbeat.
  function tick() {
    if(signal.aborted||reporting) return
    if(archiving) return report()
    archiving=scan().finally(()=>{archiving=undefined})
  }

  async function scan() {
    let config
    try {config=await load()} catch {changed=true;return}
    if(signal.aborted) return
    if(changed || Date.now()-lastScan>10000) {
      legacyHints=new Map()
      try {originalError=!await scanOriginals(outbox,uploads,legacyHints)} catch {originalError=true}
      lastScan=Date.now()
    }
    let files
    try {files=await queuedSnapshots(outbox)} catch {retry=true;return report(config,false)}
    if(signal.aborted) return
    pending=files.length
    if(!pending) retry=false
    report(config,pending>0)
    if(!pending) return
    try {
      retry=!await drainSnapshots(outbox,files,(header,bytes)=>
        post(config,'snapshot',bytes,{'x-workthink-snapshot':header.toString('base64url')},signal),legacyHints)
    } catch {retry=true}
  }

  function report(config,busy=true) {
    if(signal.aborted||reporting) return
    reporting=pulse(config,busy).finally(()=>{reporting=undefined})
  }

  async function pulse(config,busy) {
    try {
      config??=await load()
      const {running:executing,occurrence}=schedule?await automationStatus(schedule):{running:false,occurrence:null}
      busy||=executing
      for (const session of ctx.sessions.list()) {
        const activity=await ctx.waterfall('workspace/session-activity',{sessionId:session.id},()=>Promise.resolve([]))
        if (activeWork(activity,occurrence)) {busy=true;break}
      }
      const status={busy,pending,error:retry||originalError||interrupted||existsSync(problem),changed,occurrence}
      changed=false
      await post(config,'pulse',JSON.stringify(status),{},signal)
    } catch {
      // No heartbeat is safer than asserting idle on an incomplete check.
      changed=true
    }
  }
  ctx.effect(()=>{
    const timer=setInterval(tick,2000)
    timer.unref()
    return async()=>{
      clearInterval(timer)
      lifetime.abort()
      await Promise.all([archiving,reporting])
    }
  },'workthink: report active sessions and commit pending snapshots')
}
