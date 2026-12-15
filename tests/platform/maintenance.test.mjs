import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpuUsage,containerStats,metrics,machineStats } from '../../apps/admin/src/metrics.mjs'
import { checkMaintenance,manageMaintenance,pauseForMaintenance } from '../../apps/admin/src/maintenance.mjs'
import { confirmDrain,quietReason } from '../../apps/scheduler/src/maintenance.mjs'
import { checkRestoreTarget } from '../../apps/scheduler/src/recovery.mjs'

test('CPU and disk sampling differentiates a failed sample from actual idle',async()=>{
  const cpu=(idle,user)=>[{times:{idle,user,sys:0,nice:0,irq:0}}]
  assert.equal(cpuUsage(cpu(100,50),cpu(175,75)),25)
  assert.equal(cpuUsage(cpu(100,50),cpu(175,50)),0)
  assert.equal(cpuUsage(cpu(100,50),cpu(100,50)),null)
  assert.equal(cpuUsage(cpu(100,50),cpu(90,80)),null)
  assert.equal(cpuUsage([],[]),null)
  const stats=await machineStats(new URL('./nonexistent-volume-metrics',import.meta.url))
  assert.equal(stats.diskUsedBytes,null)
  assert.equal(stats.diskTotalBytes,null)
})

test('resource reader uses immutable running IDs and rejects incomplete container samples',async()=>{
  const id='e'.repeat(64),other='d'.repeat(64)
  const text=[id+'|0.00%|14.7MiB / 2GiB|3',other+'|5.01%|24MiB / 2GiB|4'].join('\n')
  const sample=containerStats(text,[id])
  assert.deepEqual(Object.keys(sample),[id])
  assert.equal(sample[id].cpu,'0.00%')
  assert.equal(sample[id].pids,'3')
  assert.equal(sample[id].mem,'14.7MiB')
  assert.deepEqual(containerStats(id+'|0.00%|0B / 0B|0',[id]),{})
  assert.deepEqual(containerStats(null,[id]),{})
  const history=[]
  const fetch=metrics({cfg:{state:process.cwd()}},{available:async()=>3200,measure:async(_,row,run)=>Number.parseInt(await run(['read',row.container_id])),
    run:async args=>{
    history.push(args)
    return args[0]==='stats'?text:'01234\t/home/workthink'
  }})
  const rows=[{state:'ready',container_id:id},{state:'ready',container_id:'invalid'},
    {state:'stopped',container_id:other}]
  const [first,second]=await Promise.all([fetch(rows),fetch(rows)])
  assert.equal(history.length,2)
  assert(history.every(args=>args.includes(id)&&!args.includes(other)&&!args.includes('invalid')))
  assert.equal(first.items[id].diskBytes,1234)
  assert.equal(second.availableMiB,3200)
  assert.equal((await fetch(rows)).machine.collecting,false)
  assert.equal(history.length,2)
  assert.deepEqual((await fetch([])).items,{})
  const unavailable=metrics({cfg:{state:process.cwd()}},{available:async()=>null,run:async()=>{throw Error('offline')}})
  const failed=await unavailable(rows)
  assert.equal(failed.availableMiB,null)
  assert.equal(failed.items[id].diskBytes,null)
  assert.equal(failed.items[id].cpu,undefined)
})

test('slow workspace disk scans cannot delay the dashboard or launch duplicate scans',async()=>{
  let complete,started=0
  const gate=new Promise(resolve=>{complete=resolve})
  const fetch=metrics({cfg:{state:process.cwd()}},{available:async()=>3200,run:async()=>'',measure:async()=>{
    started++
    await gate
    return 1234
  }})
  try {
    const rows=['a','b','c','d'].map(c=>({state:'ready',container_id:c.repeat(64)}))
    const pending=await fetch(rows)
    assert.equal(pending.machine.collecting,true)
    await fetch(rows)
    assert.equal(started,2)
    assert.equal(pending.items[rows[0].container_id].diskBytes,null)
  } finally {complete()}
})

test('backups wait on active, unknown, changing, transferring and imminent scheduled work',()=>{
  const ready={enabled:true,state:'ready',fresh:true}
  const asleep={state:'stopped'}
  assert.equal(quietReason([asleep,{state:'new'}],true),null)
  assert.equal(quietReason([ready],false),null)
  assert.equal(quietReason([ready],true),'awake')
  for(const [change,reason] of [
    [{archive_error:true},'archive'],[{archive_pending:1},'archive'],[{model_busy:true},'transfer'],
    [{transferring:true},'transfer'],[{due:true},'due'],[{state:'failed'},'unknown'],
    [{state:'starting'},'changing'],[{state:'queued'},'changing'],[{sleeping:true},'changing'],
    [{enabled:false},'unknown'],[{fresh:false},'unknown'],[{runtime_busy:true},'busy'],[{pending_at:new Date()},'busy']
  ]) {
    assert.equal(quietReason([asleep,{...ready,...change}],true),reason)
    assert.equal(quietReason([asleep,{...ready,...change}],false),reason)
  }
})

test('invalid maintenance input is rejected before starting a backup, touching a target or accepting credentials',async()=>{
  const cfg={stack:'qa-example',port:41563}
  for (const body of [null,{action:'start'},{action:'backup',confirm:'other'},
    {action:'verify',id:'../other'},{action:'restore',id:['a'.repeat(36)]},
    {action:'schedule',time:'24:00',enabled:true,revision:0},{action:'schedule',time:'12:35',enabled:'true',revision:0},
    {action:'schedule',time:'12:35',enabled:true,revision:-1},{action:'status',page:-1}])
    await assert.rejects(manageMaintenance(cfg,null,body),{status:400})
  for(const [name,port] of [[cfg.stack,41564],['..',41564],['NUL',41564],['con',41564],
    ['valid',cfg.port],['valid',3080],['valid',1023],['valid',65536],['valid',3.14]])
    await assert.rejects(checkRestoreTarget(cfg,name,port),/新部署名/)
})

test('pause drains previously admitted admin writes and blocks new changes',async()=>{
  let pending=false,paused=0
  const pool={query:async sql=>{
    if(sql.startsWith('SELECT id,phase')) return {rows:[{id:'one',phase:'pausing'}]}
    if(sql.startsWith('UPDATE')) paused++
    return {rowCount:pending?1:0}
  }}
  const release=await checkMaintenance(pool)
  pending=true
  await assert.rejects(checkMaintenance(pool),{status:409})
  assert.equal(await pauseForMaintenance(pool,true),false)
  release()
  assert.equal(await pauseForMaintenance(pool,false),true)
  assert.equal(paused,0)
  assert.equal(await pauseForMaintenance(pool,true),true)
  assert.equal(paused,1)
})

test('the gateway must actually close all employee channels before backup',async()=>{
  await assert.rejects(confirmDrain(null,async()=>null),/gateway/)
  await assert.rejects(confirmDrain(null,async()=>({ok:true})),/incompatible/)
  await assert.rejects(confirmDrain(null,async()=>({ok:true,paused:'yes'})),/incompatible/)
  let calls=0
  await confirmDrain(null,async()=>({ok:true,paused:++calls===2}))
  assert.equal(calls,2)
})
