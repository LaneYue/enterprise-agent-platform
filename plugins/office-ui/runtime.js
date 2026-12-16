// Managed Linux containers only. A committed event publishes the staged
// snapshot so later edits cannot silently change an older delivery card.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { drainSnapshots, interruptedBatch, queuedSnapshots, scanOriginals } from './outbox.js'
import { join } from 'node:path'
import { publishDelivery } from './delivery.js'
import { activeWork, automationStatus } from './automation.js'

const home=process.env.WORKTHINK_HOME
const outbox=join(home,'archive-outbox')
const uploads=join(home,'attachments/v1/files')

async function post(config,action,body,extra={},signal) {
  const url='http://'+config.host+':3091/internal/'+config.id+'/'+config.generation+'/'+action
  const timeout=AbortSignal.timeout(action==='snapshot'?45000:3500)
  const result=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+config.key,...extra},body,
    redirect:'error',signal:signal?AbortSignal.any([timeout,signal]):timeout})
  if (!result.ok) throw Error('platform unavailable')
  return result
}

export async function requestSkills(action,name,signal) {
  const config=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
  return (await post(config,action,name,{},signal)).json()
}

export function monitor(ctx) {
  mkdirSync(outbox,{mode:0o700,recursive:true})
  let running=false, sending=false, pending=0, retry=false, changed=true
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

  async function flush(config,files) {
    sending=true
    try {
      retry=!await drainSnapshots(outbox,files,(header,bytes)=>
        post(config,'snapshot',bytes,{'x-workthink-snapshot':header.toString('base64url')}),legacyHints)
    } catch {
      retry=true
    } finally {sending=false}
  }

  async function tick() {
    if (running) return
    running=true
    try {
      const config=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
      let scanFailed=false
      if (!sending && (changed || Date.now()-lastScan>10000)) {
        legacyHints=new Map()
        try {originalError=!await scanOriginals(outbox,uploads,legacyHints)} catch {originalError=true}
        lastScan=Date.now()
      }
      if(!sending) {
        try {
          const files=await queuedSnapshots(outbox)
          pending=files.length
          if(pending) void flush(config,files)
          else retry=false
        } catch {scanFailed=true}
      }
      const {running:executing,occurrence}=schedule?await automationStatus(schedule):{running:false,occurrence:null}
      let busy=sending||executing
      for (const session of ctx.sessions.list()) {
        const activity=await ctx.waterfall('workspace/session-activity',{sessionId:session.id},()=>Promise.resolve([]))
        if (activeWork(activity,occurrence)) {busy=true;break}
      }
      const pulse={busy,pending,error:retry||originalError||scanFailed||interrupted||existsSync(problem),changed,occurrence}
      changed=false
      await post(config,'pulse',JSON.stringify(pulse))
    } catch {
      // No heartbeat is safer than asserting idle on an incomplete check.
      changed=true
    } finally {running=false}
  }
  ctx.effect(()=>{
    const timer=setInterval(tick,2000)
    timer.unref()
    return ()=>clearInterval(timer)
  },'workthink: report active sessions and commit pending snapshots')
}
