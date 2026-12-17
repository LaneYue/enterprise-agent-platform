import { cpus,freemem,totalmem } from 'node:os'
import { statfs } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { docker } from '../../scheduler/src/deployment.mjs'
import { inspect,requireLabels,resources,verifyContainer } from '../../scheduler/src/docker.mjs'
import { memoryAvailable } from '../../scheduler/src/idle.mjs'

const sampleTime=()=>new Date().toISOString()
const attempt=async fn=>{try{return await fn()}catch{return null}}

export function cpuUsage(start,end) {
  if(!start?.length || start.length!==end?.length) return null
  let total=0,idle=0
  for(const [i,cpu] of end.entries()) {
    for(const key of ['user','nice','sys','idle','irq']) {
      const diff=cpu.times[key]-start[i].times[key]
      if(!Number.isFinite(diff)||diff<0) return null
      total+=diff
      if(key==='idle') idle+=diff
    }
  }
  return total?Math.round((total-idle)*1000/total)/10:null
}

// On Docker Desktop the OS running the scheduler and Docker's Linux VM
// report different capacities. Keep the VM's availableMiB separately.
export async function machineStats(path) {
  const before=await attempt(cpus)
  const [disk,after]=await Promise.all([attempt(()=>statfs(path)),delay(160).then(()=>attempt(cpus))])
  const ram=await attempt(totalmem),free=await attempt(freemem)
  const storage=disk?.blocks>0 && disk.bsize>0 && disk.bfree>=0 && disk.blocks>=disk.bfree
  return {
    cpuPercent:cpuUsage(before,after),logicalCores:after?.length || null,
    memoryTotalBytes:ram>0?ram:null,memoryUsedBytes:ram>0&&free!=null&&free>=0&&ram>=free?ram-free:null,
    diskTotalBytes:storage?disk.blocks*disk.bsize:null,
    diskUsedBytes:storage?(disk.blocks-disk.bfree)*disk.bsize:null,sampledAt:sampleTime()
  }
}

export function containerStats(text,ids) {
  const items={}
  for(const line of (text??'').split('\n')) {
    const [id,cpu,used,pids]=line.split('|')
    if(!ids.includes(id)) continue
    // An exited container may race a reading and report 0B / 0B.
    const [mem,limit]=(used??'').split('/').map(s=>s.trim())
    if(!/^\d+(?:\.\d+)?\s*[KMGTPE]?i?B$/i.test(limit)||!(parseFloat(limit)>0)) continue
    items[id]={
      cpu:/^\d+(?:\.\d+)?%$/.test(cpu)?cpu:null,
      mem:/^\d+(?:\.\d+)?\s*[KMGTPE]?i?B$/i.test(mem)?mem:null,
      pids:/^[1-9]\d*$/.test(pids)?pids:null,sampledAt:sampleTime()
    }
  }
  return items
}

const readers=new WeakMap()
export const measuring=pool=>!!readers.get(pool)

export async function volumeBytes(host,row,run=docker,lookup=inspect) {
  const spec=resources(host.cfg.project,row.workspace?{id:row.workspace,owner_id:row.id,volume_id:row.volume_id}:row,host.cfg.relayBridge)
  const worker=await lookup('container',row.container_id)
  if(!worker?.State.Running||worker.Id!==row.container_id||worker.Name!=='/'+spec.name||
    !/^sha256:[a-f0-9]{64}$/.test(worker.Image)) return null
  verifyContainer(worker,spec)
  requireLabels((await lookup('volume',spec.volume))?.Labels,spec)
  // Running du inside DSH would look like an employee background job. Use
  // the verified instance's immutable image and sole data volume, read-only.
  // --volumes-from cannot recreate a missing named volume.
  const output=await run(['run','--rm','--pull=never','--network','none','--user','workthink','--read-only',
    '--cap-drop','ALL','--security-opt','no-new-privileges:true','--memory','96m','--cpus','0.25',
    '--pids-limit','16','--volumes-from',worker.Id+':ro','--entrypoint','/usr/bin/timeout',
    worker.Image,'-k','1','4','/usr/bin/du','-sx','-B1','/home/workthink'],{timeout:12000})
  const value=Number(/^(\d+)\s+\/home\/workthink$/.exec(output)?.[1])
  return Number.isSafeInteger(value)&&value>=0?value:null
}

// Poll on demand. A single slow Docker API or a large home cannot hold
// open the overview request. Bound disk scans to two concurrent readers.
export function metrics(host,{run=docker,available=memoryAvailable,measure=volumeBytes,pool}={}) {
  const snapshot={},volumes=new Map()
  let last=0,reading,scans,current=new Set(),sampled=new Set()
  const due=id=>!volumes.has(id)||Date.now()-volumes.get(id).time>=90000
  const scan=async queue=>{
    while(queue.length) {
      const row=queue.shift(),id=row.container_id
      if(!current.has(id)||!due(id)) continue
      if(pool) readers.set(pool,(readers.get(pool)??0)+1)
      try {
        if(pool&&(await pool.query("SELECT 1 FROM maintenance_runs WHERE action='backup' AND finished_at IS NULL")).rowCount) return
        volumes.set(id,{time:Date.now(),pending:true})
        const bytes=await attempt(()=>measure(host,row,run))
        if(current.has(id)) volumes.set(id,{time:Date.now(),bytes})
      } catch {return}
      finally {if(pool) readers.set(pool,readers.get(pool)-1)}
    }
  }
  return async rows=>{
    const ids=rows.filter(r=>r.state==='ready'&&/^[0-9a-f]{64}$/.test(r.container_id)).map(r=>r.container_id)
    const changed=ids.some(id=>!sampled.has(id))
    current=new Set(ids)
    for(const id of volumes.keys()) if(!current.has(id)) volumes.delete(id)
    if(!reading&&(changed||Date.now()-last>12000)) {
      last=Date.now()
      sampled=new Set(ids)
      reading=Promise.all([
        machineStats(host.cfg.state).then(machine=>{snapshot.machine=machine}),
        attempt(()=>available(host.gateway)).then(value=>{snapshot.availableMiB=value}),
        attempt(()=>ids.length?run(['stats','--no-stream','--no-trunc','--format',
          '{{.ID}}|{{.CPUPerc}}|{{.MemUsage}}|{{.PIDs}}',...ids],{timeout:8000}):'')
          .then(info=>{snapshot.items=containerStats(info,ids)})
      ]).finally(()=>{reading=null})
    }
    if(!scans&&ids.some(due)) {
      // A very large collection must still finish one pass. Do not
      // repeatedly rescan the first homes while others are waiting.
      const queue=rows.filter(r=>current.has(r.container_id)&&r.state==='ready'&&due(r.container_id))
      scans=Promise.all([scan(queue),scan(queue)]).finally(()=>{scans=null})
    }
    if(reading) await Promise.race([reading,delay(280)])
    const items={}
    for(const id of ids) {
      const volume=volumes.get(id)
      items[id]={...snapshot.items?.[id],diskBytes:volume?.bytes??null,
        diskSampledAt:volume&&!volume.pending?new Date(volume.time).toISOString():null}
    }
    return {availableMiB:snapshot.availableMiB??null,items,
      machine:{...snapshot.machine,collecting:!!reading||!!scans||ids.some(id=>!sampled.has(id))}}
  }
}
