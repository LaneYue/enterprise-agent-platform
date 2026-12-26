// One detached host process per maintenance operation. The administrator
// and the model relay stay reachable while the scheduler parks. The
// PostgreSQL advisory lock follows this process, not the browser tab.
import { setTimeout as delay } from 'node:timers/promises'
import { compose,database,deployment,docker } from './deployment.mjs'
import { inspect,requireLabels,resources,RuntimeHost,verifyContainer } from './docker.mjs'
import { onlyRuntime } from './idle.mjs'
import { withDeploymentLock } from './deployment-lock.mjs'
import { ArchiveTimeout } from './archive-stream.mjs'
import { backup,InvalidBackup,restore,verifyBackup } from './recovery.mjs'

const lock=803411
export const locked=`EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND granted AND classid=0
  AND objid=`+lock+` AND objsubid=1 AND database=(SELECT oid FROM pg_database WHERE datname=current_database()))`
export const paused=`action='backup' AND phase IN ('pausing','paused','stopping','copying','repair')`
export const nextDay=`(((now() AT TIME ZONE 'Asia/Shanghai')::date+$1::text::time+
  CASE WHEN $1::text::time>(now() AT TIME ZONE 'Asia/Shanghai')::time THEN interval '0' ELSE interval '1 day' END)
  AT TIME ZONE 'Asia/Shanghai')`

async function atomic(db,fn) {
  await db.query('BEGIN')
  try {
    await db.query("SET LOCAL lock_timeout='3s'")
    const result=await fn()
    await db.query('COMMIT')
    return result
  } catch(error) {
    await db.query('ROLLBACK').catch(()=>{})
    throw error
  }
}

export function auditRun(db,run,kind,outcome,reason) {
  return db.query(`INSERT INTO activity(kind,actor,source,resource,outcome)
    VALUES ($1,$2,$3,$4,$5)`,['maintenance_'+kind,run.actor,reason||run.action,
    [run.archive_id||run.id,run.target].filter(Boolean).join(' → '),outcome])
}

async function finish(db,run,outcome,reason) {
  await atomic(db,async()=>{
    const done=await db.query(`UPDATE maintenance_runs SET phase=$2,reason=$3,finished_at=now(),
      service_check=$4 WHERE id=$1 AND finished_at IS NULL RETURNING id,verified_at`,
      [run.id,outcome,reason,run.service_check??null])
    if(!done.rowCount) return
    if(run.actor==='system') {
      if(outcome==='deferred') {
        await db.query("UPDATE backup_schedule SET next_at=now()+interval '5 minutes' WHERE enabled")
      } else {
        const {rows:[plan]}=await db.query('SELECT * FROM backup_schedule WHERE enabled FOR UPDATE')
        if(plan) await db.query('UPDATE backup_schedule SET next_at='+nextDay,[plan.daily_time])
      }
    }
    if(done.rows[0].verified_at) await auditRun(db,run,'verify','success')
    if(run.service_check) await auditRun(db,run,'resume',run.service_check==='restored'?'success':'failed',run.service_check)
    await auditRun(db,run,run.action,outcome,reason)
  })
}

class Postpone extends Error {}
function requireQuiet(ok,reason='unknown') {
  if(!ok) throw new Postpone(reason)
}

// Scheduled jobs wait for normal sleep, including the scheduler's grace
// period. A manual, explicitly confirmed backup may park idle instances.
export function quietReason(rows,scheduled) {
  for(const row of rows) {
    if(row.archive_error||row.archive_pending) return 'archive'
    if(row.transferring||row.model_busy) return 'transfer'
    if(row.due) return 'due'
    if(row.state==='failed') return 'unknown'
    if(!['ready','stopped','new'].includes(row.state)||row.sleeping) return 'changing'
    if(row.state!=='ready') continue
    if(!row.fresh||!row.enabled) return 'unknown'
    if(row.runtime_busy||row.pending_at) return 'busy'
    if(scheduled) return 'awake'
  }
  return null
}

// Upgrade preflight also runs against releases predating automation_at.
export const activityFlags=`w.pulse_at>clock_timestamp()-interval '8 seconds' AS fresh,
    EXISTS(SELECT 1 FROM transfers t WHERE workspace_id=w.id AND expires_at>now()) AS transferring,
    EXISTS(SELECT 1 FROM model_usage u WHERE workspace_id=w.id AND outcome='pending') AS model_busy`

async function inventory(db,run,id=null) {
  const {rows}=await db.query(`SELECT w.*,e.enabled,${activityFlags},
    w.automation_at<=now()+interval '2 minutes' AS due,w.sleep_until>now() AS sleeping
    FROM workspaces w JOIN employees e ON e.id=w.owner_id
    WHERE $1::uuid IS NULL OR w.id=$1 ORDER BY w.id`,[id])
  const reason=quietReason(rows,run.actor==='system')
  if(reason) throw new Postpone(reason)
  return rows
}

async function inspectLive(cfg,row) {
  const current=await inspect('container',row.container_id)
  const spec=resources(cfg.project,row,cfg.relayBridge)
  requireQuiet(current?.State.Running&&current.Id===row.container_id&&current.Name==='/'+spec.name&&
    current.State.StartedAt===row.started_at)
  verifyContainer(current,spec)
  requireQuiet(onlyRuntime(await docker(['top',current.Id,'-eo','pid,comm'],{timeout:5000})),'background')
}

async function checkDocker(cfg,rows) {
  const active=rows.filter(r=>r.state==='ready')
  const ids=await docker(['ps','-q','--no-trunc','--filter','label=io.workthink.project='+cfg.project])
  requireQuiet(ids.split('\n').filter(Boolean).sort().join()===active.map(r=>r.container_id).sort().join())
  for(const row of active) await inspectLive(cfg,row)
}

async function checkGateway(cfg,id,lookup=inspect) {
  requireQuiet(/^[a-f0-9]{64}$/.test(id),'gateway')
  const gateway=await lookup('container',id)
  const labels=gateway?.Config.Labels
  requireQuiet(labels?.['com.docker.compose.project']===cfg.project&&labels['com.docker.compose.service']==='gateway'&&
    gateway.Id===id,'gateway')
  return gateway
}

// With idle personal interfaces attached, a Docker Desktop restart can
// leave the gateway healthy inside Docker but unreachable on loopback.
// A normal workspace wake reconnects exactly its own private network.
async function disconnectIdle(cfg,gateway,rows,lookup=inspect,run=docker) {
  const networks=gateway.NetworkSettings.Networks
  const idle=[]
  for(const row of rows) {
    const spec=resources(cfg.project,row,cfg.relayBridge)
    if(!networks[spec.network]) continue
    const net=await lookup('network',spec.network)
    requireLabels(net?.Labels,spec)
    requireQuiet(net.Id===networks[spec.network].NetworkID&&net.Containers?.[gateway.Id]&&
      Object.keys(net.Containers).length===1,'gateway')
    idle.push(net.Id)
  }
  for(const id of idle) await run(['network','disconnect',id,gateway.Id])
  return idle.length
}

// The startup transaction must hold the scheduler lock until the restart
// finishes. A stale 'ready' row alone cannot tell us a container is alive.
export async function repairColdGateway(cfg,db,id,lookup=inspect,run=docker) {
  const {rows:[guard]}=await db.query(`SELECT pg_try_advisory_xact_lock(803105) AS owned,
    EXISTS(SELECT 1 FROM maintenance_runs WHERE finished_at IS NULL) OR
    EXISTS(SELECT 1 FROM transfers WHERE expires_at>now()) OR
    EXISTS(SELECT 1 FROM model_usage WHERE outcome='pending') AS busy`)
  if(!guard.owned||guard.busy) return false
  const {rows}=await db.query('SELECT id,owner_id,volume_id,archive_pending,archive_error FROM workspaces')
  if(rows.some(row=>row.archive_pending||row.archive_error)) return false
  if(await run(['ps','-q','--filter','label=io.workthink.project='+cfg.project])) return false
  try {
    const gateway=await checkGateway(cfg,id,lookup)
    if(!gateway.State.Running||gateway.State.Health?.Status!=='healthy') return false
    if(!await disconnectIdle(cfg,gateway,rows,lookup,run)) return false
  } catch(error) {
    if((error instanceof Postpone&&error.message==='gateway')||error?.code==='identity_mismatch') return false
    throw error
  }
  await run(['restart','--time','10',id])
  return true
}

const readHealth=cfg=>fetch((cfg.localOrigin ?? cfg.origin)+'/healthz',{redirect:'error',signal:AbortSignal.timeout(2000)})
  .then(async reply=>reply.ok?await reply.json():null).catch(()=>null)
export const reachable=async cfg=>(await readHealth(cfg))?.ok===true

export async function confirmDrain(cfg,read=readHealth) {
  const until=Date.now()+8000
  for(;;) {
    const health=await read(cfg)
    requireQuiet(health?.ok===true,'gateway')
    // A rolled-back gateway may ignore the gate altogether.
    requireQuiet(typeof health.paused==='boolean','incompatible')
    if(health.paused) return
    requireQuiet(Date.now()<until,'connections')
    await delay(300)
  }
}

async function park(cfg,db,run) {
  // Never interrupt an employee just to discover that the stack is busy.
  await checkDocker(cfg,await inventory(db,run))
  const host=new RuntimeHost(cfg)
  await host.initialize()
  requireQuiet((await checkGateway(cfg,host.gateway)).State.Running,'gateway')
  await db.query("UPDATE maintenance_runs SET phase='pausing' WHERE id=$1",[run.id])
  const until=Date.now()+30000
  for(;;) {
    const {rows:[job]}=await db.query('SELECT phase FROM maintenance_runs WHERE id=$1',[run.id])
    if(job.phase==='paused') break
    requireQuiet(Date.now()<until,'scheduler')
    await delay(300)
  }
  const previous=await inventory(db,run)
  const before=previous.filter(r=>r.state==='ready')
  await checkDocker(cfg,previous)
  // The gate closes existing WebSockets during the next sweep. Heartbeats
  // and archive uploads continue, so a last-second task still vetoes stop.
  await atomic(db,async()=>{
    const {rows:[guard]}=await db.query('SELECT pg_try_advisory_xact_lock(803412) AS ok')
    requireQuiet(guard.ok,'changing')
    const entry=await db.query(`UPDATE scheduler_state SET maintenance_id=$1
      WHERE instance IS NOT NULL AND requested AND heartbeat_at>now()-interval '10 seconds'
      AND maintenance_id IS NULL`,[run.id])
    requireQuiet(entry.rowCount,'scheduler')
  })
  await confirmDrain(cfg)
  const {rows:[{fence}]}=await db.query('SELECT clock_timestamp() AS fence')
  if(before.length) await delay(5000)
  await checkDocker(cfg,previous)
  await confirmDrain(cfg)
  await atomic(db,async()=>{
    // Drain already-started writes before the final activity check.
    await db.query('LOCK TABLE workspaces IN SHARE ROW EXCLUSIVE MODE')
    const current=await inventory(db,run)
    requireQuiet(current.length===previous.length&&current.every((r,i)=>
      r.id===previous[i].id&&r.generation===previous[i].generation&&r.state===previous[i].state&&
      r.container_id===previous[i].container_id&&r.volume_id===previous[i].volume_id&&
      (r.state!=='ready'||(r.pulse_at.getTime()>fence.getTime()+2000&&
        r.last_active_at.getTime()===previous[i].last_active_at.getTime()))),'changed')
    await db.query(`UPDATE maintenance_runs SET phase='stopping',prior_ready=$2,gateway_id=$3
      WHERE id=$1`,[run.id,before.map(r=>r.id),host.gateway])
  })
  // Earlier Docker stops can be slow. Keep accepting heartbeats from each
  // remaining workspace and claim it only after its own final idle check.
  for(const row of before) {
    await inspectLive(cfg,row)
    await atomic(db,async()=>{
      await db.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[row.id])
      const [now]=await inventory(db,run,row.id)
      requireQuiet(now?.state==='ready'&&now.generation===row.generation&&now.container_id===row.container_id&&
        now.volume_id===row.volume_id&&now.last_active_at.getTime()===row.last_active_at.getTime(),'changed')
      await db.query("UPDATE workspaces SET state='stopped',address=NULL,updated_at=now() WHERE id=$1",[row.id])
    })
    await docker(['stop','--time','15',row.container_id])
  }
  requireQuiet((await inventory(db,run)).every(r=>r.state!=='ready'),'changed')
  const gateway=await checkGateway(cfg,host.gateway)
  requireQuiet(gateway.State.Running,'gateway')
  await disconnectIdle(cfg,gateway,previous)
  await docker(['stop','--time','10',host.gateway])
}

async function resume(cfg,db,run) {
  const {rows:[plan]}=await db.query('SELECT prior_ready,gateway_id,resumed_at FROM maintenance_runs WHERE id=$1',[run.id])
  // A previous child already reopened ingress and requested these wakes.
  if(plan.resumed_at) return plan
  if(plan.gateway_id) {
    // Start the exact gateway we stopped. A concurrent image build must
    // not turn a backup into an unrequested platform upgrade.
    const id=await compose(cfg,['ps','-q','gateway'])||plan.gateway_id
    const gateway=await checkGateway(cfg,id)
    // An explicit operator restart may have replaced a missing gateway.
    // Never start a second gateway or stop that replacement.
    if(id!==plan.gateway_id) requireQuiet(gateway.State.Running,'gateway')
    else if(!gateway.State.Running) await docker(['start',id])
    else if(run.phase==='repair'&&!await reachable(cfg)) {
      const {rows}=await db.query("SELECT * FROM workspaces WHERE state='stopped'")
      await disconnectIdle(cfg,gateway,rows)
      await docker(['restart','--time','10',id])
    }
    const until=Date.now()+22000
    for(;;) {
      if(await reachable(cfg)) break
      if(Date.now()>=until) throw Error('gateway')
      await delay(500)
    }
  }
  await atomic(db,async()=>{
    if(plan.prior_ready.length) {
      await db.query(`UPDATE workspaces SET state='queued',operation_id=gen_random_uuid(),generation=generation+1,
          failure=NULL,updated_at=now(),sleep_until=NULL WHERE state='stopped' AND id=ANY($1::uuid[])
          AND EXISTS(SELECT 1 FROM employees WHERE id=owner_id AND enabled)`,[plan.prior_ready])
    }
    await db.query('UPDATE scheduler_state SET maintenance_id=NULL WHERE maintenance_id=$1',[run.id])
    const {rows:[result]}=await db.query(`UPDATE maintenance_runs SET phase='verifying',
      resumed_at=CASE WHEN gateway_id IS NOT NULL THEN now() END,
      service_check=CASE WHEN gateway_id IS NOT NULL THEN 'pending' END,gateway_id=NULL
      WHERE id=$1 RETURNING resumed_at`,[run.id])
    plan.resumed_at=result.resumed_at
  })
  return plan
}

// An authenticated archive and a working source are independent results.
// Keep the original IDs until a new scheduler heartbeat and all enabled
// personal workspaces have actually recovered.
async function confirmServices(db,plan) {
  if(!plan.resumed_at) return null
  const limit=Date.now()+150000
  for(;;) {
    const {rows:[status]}=await db.query(`SELECT requested AND instance IS NOT NULL AND
        heartbeat_at>clock_timestamp()-interval '15 seconds' AS online,heartbeat_at>$1 AS fresh,
      EXISTS(SELECT 1 FROM workspaces w JOIN employees e ON e.id=w.owner_id
        WHERE w.id=ANY($2::uuid[]) AND e.enabled AND w.state='failed') AS failed,
      EXISTS(SELECT 1 FROM workspaces w JOIN employees e ON e.id=w.owner_id
        WHERE w.id=ANY($2::uuid[]) AND e.enabled AND
          (w.state<>'ready' OR w.pulse_at IS NULL OR w.pulse_at<=$1)) AS waiting
      FROM scheduler_state`,[plan.resumed_at,plan.prior_ready])
    if(!status?.online) return 'scheduler_lost'
    if(status.failed) return 'workspace_failed'
    if(status.fresh&&!status.waiting) return 'restored'
    if(Date.now()>=limit) return 'workspace_timeout'
    await delay(500)
  }
}

// On process loss, the advisory lock is released automatically. The next
// sweep recovers ingress and the recorded homes without replaying a restore.
async function executeRun(cfg,db,run) {
  let error,reason='interrupted'
  const fresh=run.phase==='queued'
  if(fresh) {
    try {
      if(run.action==='backup') {
        reason='unknown'
        await db.query("UPDATE maintenance_runs SET phase='checking' WHERE id=$1",[run.id])
        await park(cfg,db,run)
        reason='copy_failed'
        await db.query("UPDATE maintenance_runs SET phase='copying',archive_id=id WHERE id=$1",[run.id])
        run.archive_id=run.id
        await backup(cfg,run.id)
      } else if(run.action==='restore') {
        reason='restore_failed'
        await db.query("UPDATE maintenance_runs SET phase='restoring' WHERE id=$1",[run.id])
        await restore(cfg,run.archive_id,run.target,run.port)
      } else {
        reason='verify_failed'
        await db.query("UPDATE maintenance_runs SET phase='verifying' WHERE id=$1",[run.id])
        await verifyBackup(cfg,run.archive_id)
      }
    } catch(cause) {
      error=cause
      if(cause instanceof InvalidBackup) reason='verify_failed'
      if(cause instanceof ArchiveTimeout) reason='stream_timeout'
    }
  }
  if(run.action==='backup') {
    let plan
    try {
      plan=await resume(cfg,db,run)
    } catch {
      if(run.phase!=='repair') {
        await db.query("UPDATE maintenance_runs SET phase='repair',reason='gateway' WHERE id=$1",[run.id])
        await auditRun(db,run,'backup','failed','gateway')
      }
      return
    }
    // A large archive may take longer to verify than the usual idle
    // timeout. Observe the actual wake now, independently of verification.
    const checking=!error&&run.archive_id
    const [services,archive]=await Promise.allSettled([
      confirmServices(db,plan),checking?verifyBackup(cfg,run.archive_id):null
    ])
    if(services.status==='rejected') throw services.reason
    run.service_check=services.value
    if(archive.status==='rejected') {
      error=archive.reason
      reason=error instanceof ArchiveTimeout?'stream_timeout':'verify_failed'
    } else if(checking) {
      await db.query('UPDATE maintenance_runs SET verified_at=now() WHERE id=$1',[run.id])
    }
    if(run.service_check&&run.service_check!=='restored') return finish(db,run,'failed',run.service_check)
    if(!error&&run.archive_id) return finish(db,run,'success',null)
  }
  if(!fresh||error) {
    const wait=error instanceof Postpone||reason==='unknown'
    await finish(db,run,wait?'deferred':'failed',error instanceof Postpone?error.message:reason)
  } else {
    await finish(db,run,'success',null)
  }
}

// A queued request must not unexpectedly interrupt work hours after the
// operator confirmed an outage. The worker can expire it even if process
// creation itself is unavailable.
export const expired="phase='queued' AND created_at<now()-interval '2 minutes'"
export async function processMaintenance(cfg,pool,id,expireOnly=false) {
  const db=await pool.connect()
  // The detached child may be streaming an archive without a live SQL
  // query. It must never publish the manifest after losing its lease.
  db.on('error',()=>{if(import.meta.main) process.exit(1)})
  try {
    const {rows:[guard]}=await db.query('SELECT pg_try_advisory_lock($1) AS owned',[lock])
    if(!guard.owned) return
    const {rows:[run]}=await db.query('SELECT *,'+expired+' AS expired FROM maintenance_runs WHERE id=$1 AND finished_at IS NULL',[id])
    if(run?.expired) await finish(db,run,'deferred','scheduler')
    else if(run&&!expireOnly) {
      if(run.action==='backup') await withDeploymentLock(cfg,()=>executeRun(cfg,db,run))
      else await executeRun(cfg,db,run)
    }
  } finally {
    db.release(true)
  }
}

if(import.meta.main) {
  const cfg=deployment()
  const pool=await database(cfg)
  try {await processMaintenance(cfg,pool,process.argv[2])}
  catch {process.exitCode=1}
  finally {await pool.end()}
}
