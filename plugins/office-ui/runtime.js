// Managed Linux containers only. A successful delivery is copied at event
// time so later edits cannot silently change an older delivery card.
import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync,
  readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, readdir, unlink } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { activeWork, automationStatus } from './automation.js'

const home=process.env.WORKTHINK_HOME
const outbox=join(home,'archive-outbox')
const uploads=join(home,'attachments/v1/files')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const suffix='.queued'
const limit=64*1024*1024

function snapshot(path,meta,expected) {
  if (realpathSync(path)!==path) throw Error('noncanonical')
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat=fstatSync(fd)
    if (!stat.isFile() || stat.size>limit || (!expected && stat.nlink!==1) ||
        readlinkSync('/proc/self/fd/'+fd)!==path) throw Error('unsupported')
    const bytes=readFileSync(fd)
    const end=fstatSync(fd)
    const sha256=hash(bytes)
    if (end.mtimeMs!==stat.mtimeMs || bytes.length!==stat.size || (expected && sha256!==expected))
      throw Error('changed')
    const temp=join(outbox,randomUUID()+'.tmp')
    const header=Buffer.from(JSON.stringify({...meta,name:basename(path),sha256})+'\n')
    writeFileSync(temp,Buffer.concat([header,bytes]),{flag:'wx',mode:0o600,flush:true})
    renameSync(temp,join(outbox,hash(meta.source)+suffix))
  } finally {closeSync(fd)}
}

async function originals() {
  if (!existsSync(uploads)) return
  for (const name of await readdir(uploads,{recursive:true})) {
    const match=/^([a-f0-9]{2})\/([a-f0-9]{64})\/([^/]+)$/.exec(name)
    if (!match || !match[2].startsWith(match[1])) continue
    const source='upload:'+hash(name)
    if (existsSync(join(outbox,hash(source)+'.saved')) || existsSync(join(outbox,hash(source)+suffix))) continue
    snapshot(join(uploads,name),{kind:'original',source,size:1},match[2])
  }
}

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
  let lastScan=0
  const problem=join(outbox,'capture.error')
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
      const cwd=session.header.cwd
      const files=event.data.files
      const batch=session.id+':'+event.seq
      if (!cwd || !cwd.startsWith(home+'/workspaces/') || files.length>100) throw Error('outside workspace')
      for (const [index,file] of files.entries()) {
        const path=resolve(cwd,file.path)
        if (!path.startsWith(resolve(cwd)+sep)) throw Error('outside workspace')
        snapshot(path,{kind:'result',batch,source:batch+':'+index,size:files.length})
        pending++
      }
    } catch {
      // A failed copy must not disable DSH or be mistaken for a committed
      // version. Keep the fault visible across restarts until inspected.
      try {writeFileSync(problem,'snapshot failed\n',{mode:0o600})} catch { retry=true }
    }
    void tick()
  })

  async function flush(config,files) {
    sending=true
    let failed=false
    try {
      for (const file of files) {
        const path=join(outbox,file)
        try {
          const raw=await readFile(path)
          const newline=raw.indexOf(10)
          if (newline<0 || newline>4096) throw Error('invalid receipt')
          const header=raw.subarray(0,newline)
          const meta=JSON.parse(header)
          const bytes=raw.subarray(newline+1)
          await post(config,'snapshot',bytes,{'x-workthink-snapshot':header.toString('base64url')})
          if (meta.kind==='original') writeFileSync(path.slice(0,-suffix.length)+'.saved','',{mode:0o600})
          await unlink(path)
        } catch { failed=true }
      }
      retry=failed
    } finally {sending=false}
  }

  async function tick() {
    if (running) return
    running=true
    try {
      const config=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
      let scanFailed=false
      if (!sending && (changed || Date.now()-lastScan>10000)) {
        try {await originals();lastScan=Date.now()} catch {scanFailed=true}
      }
      const files=(await readdir(outbox)).filter(file=>/^[0-9a-f]{64}\.queued$/.test(file))
      pending=files.length
      if (!sending && pending) void flush(config,files)
      const {running:executing,occurrence}=schedule?await automationStatus(schedule):{running:false,occurrence:null}
      let busy=sending||executing
      for (const session of ctx.sessions.list()) {
        const activity=await ctx.waterfall('workspace/session-activity',{sessionId:session.id},()=>Promise.resolve([]))
        if (activeWork(activity,occurrence)) {busy=true;break}
      }
      const pulse={busy,pending,error:retry||scanFailed||existsSync(problem),changed,occurrence}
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
