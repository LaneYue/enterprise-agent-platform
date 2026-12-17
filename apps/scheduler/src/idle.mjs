import { docker } from './deployment.mjs'
import { inspect, resources, verifyContainer } from './docker.mjs'
import { transaction, event } from '../../platform/src/shared.mjs'

export function idleMinutes(policy,at=new Date(),pressure=false) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{weekday:'short',hour:'numeric',hourCycle:'h23',
    timeZone:policy.zone}).formatToParts(at).map(p=>[p.type,p.value]))
  const work=!['Sat','Sun'].includes(parts.weekday) && Number(parts.hour)>=9 && Number(parts.hour)<18
  const idle=work?policy.idle_minutes:policy.after_hours_minutes
  // Waiting employees can use a long-idle slot, never interrupt a busy one.
  return pressure ? Math.min(5,idle):idle
}

export async function memoryAvailable(gateway) {
  try {
    const info=await docker(['exec',gateway,'cat','/proc/meminfo'],{timeout:4500})
    const n=Number(/^MemAvailable:\s+(\d+) kB/m.exec(info)?.[1])
    if (n>0) return Math.floor(n/1024)
  } catch {}
  return null
}

export function onlyRuntime(list) {
  const names=list.split(/\r?\n/).slice(1).map(v=>v.trim().replace(/^\d+\s+/, '')).filter(Boolean)
  // A single Node process and Docker's init are the entire idle image.
  // Even a background shell with no visible UI activity protects the home.
  return names.length===2 && /^(docker-init|tini)$/.test(names[0]) && /^(node|MainThread)$/.test(names[1])
}

async function noChildren(host,row) {
  const spec=resources(host.cfg.project,row,host.cfg.relayBridge)
  const container=await inspect('container',spec.name)
  if (!container?.State.Running || container.Id!==row.container_id || container.State.StartedAt!==row.started_at) return false
  verifyContainer(container,spec)
  return onlyRuntime(await docker(['top',container.Id,'-eo','pid,comm'],{timeout:5000}))
}

// Require a fresh DSH heartbeat, a quiet interval, no active model request,
// no upload/download, and a successful archive. Missing data vetoes sleep.
const eligible=`w.state='ready' AND NOT w.runtime_busy AND w.archive_pending=0 AND NOT w.archive_error
  AND (w.automation_at IS NULL OR w.automation_at>now()+interval '90 seconds'
    OR w.automation_at<now()-interval '10 minutes')
  AND w.pulse_at>now()-interval '8 seconds'
  AND w.last_active_at<now()-($1::integer*interval '1 minute')
  AND NOT EXISTS(SELECT 1 FROM transfers t WHERE t.workspace_id=w.id AND t.generation=w.generation AND t.expires_at>now())
  AND NOT EXISTS(SELECT 1 FROM model_usage u WHERE u.workspace_id=w.id AND u.generation=w.generation
    AND u.outcome='pending' AND u.started_at>now()-interval '11 minutes')`

export async function reclaim(pool,host,policy,pressure=false) {
  if (!policy.auto_sleep) return
  const minutes=idleMinutes(policy,new Date(),pressure)
  const {rows}=await pool.query(`SELECT w.*,w.pending_at<now()-interval '8 seconds' AS due
    FROM workspaces w WHERE `+eligible+` ORDER BY last_active_at LIMIT 4`,[minutes])
  for (const row of rows) {
    try {
      const idle=await noChildren(host,row)
      if (!idle) {
        await pool.query(`UPDATE workspaces SET pending_at=NULL,last_active_at=now()
          WHERE id=$1 AND generation=$2 AND state='ready'`,[row.id,row.generation])
        continue
      }
      if (!row.pending_at) {
        await pool.query('UPDATE workspaces w SET pending_at=now() WHERE '+eligible+' AND id=$2 AND generation=$3',
          [minutes,row.id,row.generation])
        continue
      }
      if (!row.due) continue
      const claimed=await transaction(pool,async db=>{
        // Serialize with any last-second touch, transfer or new wake. A new
        // wake after this point waits for Docker stop, then starts once.
        const claim=await db.query(`UPDATE workspaces w SET state='stopped',address=NULL,pending_at=NULL,
          sleep_until=now()+interval '2 minutes',updated_at=now() WHERE `+eligible+`
          AND w.id=$2 AND w.generation=$3 AND w.pending_at<now()-interval '8 seconds'
          AND w.pulse_at>w.pending_at AND (SELECT auto_sleep FROM runtime_policy)`,[minutes,row.id,row.generation])
        if (claim.rowCount) await event(db,row.owner_id,'sleeping',row.generation)
        return claim.rowCount
      })
      if (!claimed) continue
      try {
        await host.stop(row)
        await event(pool,row.owner_id,'idle_stopped',row.generation)
      } catch {
        await pool.query(`UPDATE workspaces SET state='queued',generation=generation+1,operation_id=gen_random_uuid()
          WHERE id=$1 AND state='stopped' AND generation=$2`,[row.id,row.generation])
        await event(pool,row.owner_id,'sleep_failed',row.generation)
      } finally {
        await pool.query('UPDATE workspaces SET sleep_until=NULL WHERE id=$1',[row.id])
      }
    } catch {
      await pool.query('UPDATE workspaces SET pending_at=NULL WHERE id=$1 AND generation=$2',[row.id,row.generation])
    }
  }
}
