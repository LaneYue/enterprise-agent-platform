import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { transaction, event } from '../../platform/src/shared.mjs'
import { database, deployment } from './deployment.mjs'
import { RuntimeHost, resources, inspect, verifyContainer } from './docker.mjs'
import { readWorkspaceProxy } from './workspace-proxy.mjs'
import { startRelay, reserveRelayPort } from './model-relay.mjs'
import { startMaintenance,pauseForMaintenance } from '../../admin/src/maintenance.mjs'
import { startAdmin } from '../../admin/src/server.mjs'
import { memoryAvailable, reclaim } from './idle.mjs'
import { wakeScheduled } from './automation.mjs'

const failures = new Set(['volume_missing','identity_mismatch','volume_mismatch','image_changed','container_mismatch',
  'network_mismatch','network_capacity','network_config','account_check','start_failed','startup_timeout','docker_timeout','docker_failed',
  'image_missing','invalid_image','not_found','gateway_missing'])

export async function claim(pool,capacity) {
  return transaction(pool, async db => {
    const {rows:[row]} = await db.query(`SELECT w.*, e.login FROM workspaces w
      JOIN employees e ON e.id=w.owner_id WHERE e.enabled AND (SELECT requested FROM scheduler_state) AND
      ((w.state='starting' AND w.lease_until<now()) OR (w.state='queued'
        AND (w.sleep_until IS NULL OR w.sleep_until<now()) AND $1::boolean AND
        (SELECT count(*) FROM workspaces WHERE state IN ('ready','starting') OR sleep_until>now()
          OR (state='failed' AND failure IN ('runtime_check','disabled')))
          <(SELECT max_running FROM runtime_policy)))
      ORDER BY w.updated_at LIMIT 1 FOR UPDATE OF w SKIP LOCKED`,[capacity])
    if (!row) return
    await db.query(`UPDATE workspaces SET state='starting', lease_until=now()+interval '45 seconds',
      updated_at=now() WHERE id=$1`, [row.id])
    await event(db, row.owner_id, 'starting', row.generation)
    return row
  })
}

async function startOne(pool, host, row) {
  const identity = [row.id, row.generation]
  const owned = "id=$1 AND generation=$2 AND state='starting'"
  const extend = setInterval(() => {
    pool.query(`UPDATE workspaces SET lease_until=now()+interval '45 seconds' WHERE ` + owned, identity)
      .catch(() => {})
  }, 12000)
  try {
    const ready = await host.wake(row, async () => {
      const saved = await pool.query(`UPDATE workspaces SET volume_registered=true WHERE ` + owned, identity)
      if (!saved.rowCount) throw new Error('cancelled')
    })
    const published = await transaction(pool, async db => {
      const result = await db.query(`UPDATE workspaces SET state='ready', address=$3, container_id=$4, started_at=$5,
        provisioned=true, dsh_setup=NULL, lease_until=NULL, updated_at=now(),last_active_at=now(),pulse_at=NULL,
        runtime_busy=true,pending_at=NULL,sleep_until=NULL WHERE ` + owned +
        ' AND EXISTS (SELECT 1 FROM employees e WHERE e.id=owner_id AND e.enabled)',
      [...identity, ready.address, ready.container, ready.started])
      if (result.rowCount) await event(db,row.owner_id,'ready',row.generation)
      return result.rowCount
    })
    if (!published) {
      // Never stop a newer generation that already took over after a retry.
      const current = await pool.query('SELECT generation FROM workspaces WHERE id=$1', [row.id])
      if (current.rows[0]?.generation === row.generation) await host.stop(row)
    }
  } catch (error) {
    const code = failures.has(error.code) ? error.code : 'start_failed'
    await transaction(pool, async db => {
      const result = await db.query(`UPDATE workspaces SET state='failed', address=NULL, lease_until=NULL,
        failure=$3,updated_at=now() WHERE ` + owned, [...identity, code])
      if (result.rowCount) await event(db, row.owner_id, code, row.generation)
    })
    console.error('Workspace start failed', row.id, error.publicMessage || code)
  } finally {
    clearInterval(extend)
  }
}

export async function reconcile(pool, host) {
  const {rows} = await pool.query(`SELECT w.*,e.enabled FROM workspaces w JOIN employees e ON e.id=w.owner_id
    WHERE w.state='ready' OR (w.state='failed' AND w.failure IN ('runtime_check','disabled'))`)
  for (const row of rows) {
    const spec = resources(host.cfg.project, row, host.cfg.relayBridge)
    const disabling=!row.enabled || row.failure==='disabled'
    let state='stopped', address=null, failure=null
    try {
      const container = await inspect('container', spec.name)
      if (container) verifyContainer(container, spec)
      // A missing name alone does not prove that the recorded process exited.
      if(row.container_id && container?.Id!==row.container_id &&
        (await inspect('container',row.container_id))?.State.Running) throw Error('identity_mismatch')
      if (disabling) {
        await host.stop(row)
        if(container && (await inspect('container',container.Id))?.State.Running) continue
      } else if (container?.State.Running) {
        const ip=container.NetworkSettings.Networks[spec.network]?.IPAddress
        if (!ip || container.Id!==row.container_id || container.State.StartedAt!==row.started_at ||
          (row.address && row.address!==ip)) throw Error('identity_mismatch')
        await host.volume(row,spec)
        await host.network(spec)
        if(row.state==='ready') continue
        state='ready'
        address=ip
      } else await host.detachIdle(spec)
    } catch (error) {
      console.error('Workspace check failed', row.id, error.code)
      if(row.state==='failed') continue
      state='failed'
      failure=disabling?'disabled':'runtime_check'
    }
    // Keep the slot reserved until Docker confirms a stop. A disable even
    // followed by an immediate enable must supersede an in-flight probe.
    await transaction(pool, async db => {
      const updated = await db.query(`UPDATE workspaces SET state=$5,address=$6,lease_until=NULL,
        failure=$7,updated_at=now() WHERE id=$1 AND generation=$2 AND state=$3
        AND failure IS NOT DISTINCT FROM $4 AND ($5<>'ready' OR
          EXISTS (SELECT 1 FROM employees WHERE id=owner_id AND enabled))`,
      [row.id,row.generation,row.state,row.failure,state,address,failure])
      if (updated.rowCount) await event(db,row.owner_id,failure??state,row.generation)
    })
  }
}

// A dedicated connection holds the deployment's singleton lock. Work claims
// are short database transactions; Docker never runs under a row lock.
async function serve() {
  const cfg = deployment()
  const pool = await database(cfg)
  const lock = await pool.connect()
  const host = new RuntimeHost(cfg,pool)
  const jobs = new Set()
  const instance = randomUUID()
  let relay
  let admin
  let stopMaintenance
  let startingRelay
  const ensureRelay=async()=>{
    if(relay?.listening) return
    startingRelay??=(async()=>{
      await reserveRelayPort(cfg)
      relay=await startRelay(cfg,pool)
    })().finally(()=>{startingRelay=null})
    await startingRelay
  }
  let stopping = false
  const stop = () => { stopping = true }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  lock.once('error', stop)
  try {
    if (!(await lock.query('SELECT pg_try_advisory_lock(803105) AS ok')).rows[0].ok) return
    await host.initialize()
    await readWorkspaceProxy(cfg.state)
    await reserveRelayPort(cfg)
    relay = await startRelay(cfg,pool).catch(error=>{
      console.error('Model relay unavailable:',error.code ?? 'configuration_error')
    })
    admin=await startAdmin(cfg,pool,host,ensureRelay)
    stopMaintenance=startMaintenance(cfg,pool)
    let lastCheck = 0
    let lastCleanup = 0
    let lastPolicy = 0
    let policy
    let free
    let checking
    let lastMemory=0
    await pool.query(`UPDATE model_usage SET outcome='incomplete',completed_at=now() WHERE outcome='pending'`)
    while (!stopping) {
      const tick = await lock.query(`UPDATE scheduler_state SET instance=$1,heartbeat_at=now()
        WHERE singleton AND requested RETURNING requested`, [instance])
      if (!tick.rowCount) break
      if(await pauseForMaintenance(pool,!checking&&!jobs.size)){await delay(500);continue}
      if (Date.now()-lastPolicy>=3000) {
        policy=(await pool.query('SELECT * FROM runtime_policy')).rows[0]
        lastPolicy=Date.now()
      }
      if (!checking && Date.now() - lastCheck >= 4500) {
        lastCheck = Date.now()
        checking=(async()=>{
          await reconcile(pool,host)
          await wakeScheduled(pool)
          const waiting=(await pool.query("SELECT 1 FROM workspaces WHERE state='queued' LIMIT 1")).rowCount
          await reclaim(pool,host,policy,!!waiting)
        })().catch(error=>console.error('Runtime check failed',error.code??'unavailable')).finally(()=>{checking=null})
      }
      if (Date.now() - lastCleanup >= 60000) {
        await pool.query("DELETE FROM handoffs WHERE expires_at<=now()")
        await pool.query("DELETE FROM invitations WHERE expires_at<=now()")
        await pool.query("DELETE FROM transfers WHERE expires_at<=now()")
        await pool.query("DELETE FROM admin_tickets WHERE expires_at<=now()")
        await pool.query("DELETE FROM login_sessions WHERE expires_at<=now() OR revoked_at IS NOT NULL")
        lastCleanup = Date.now()
      }
      while (!stopping && jobs.size < policy.max_starting) {
        if(Date.now()-lastMemory>4000 && (await pool.query("SELECT 1 FROM workspaces WHERE state='queued' LIMIT 1")).rowCount) {
          free=await memoryAvailable(host.gateway)
          lastMemory=Date.now()
        }
        const row = await claim(pool,free==null || free>1536+jobs.size*512)
        if (!row) break
        const job = startOne(pool,host,row).catch(() => { stopping = true }).finally(() => jobs.delete(job))
        jobs.add(job)
      }
      await delay(500)
    }
    await checking
  } finally {
    stopMaintenance?.()
    admin?.close()
    admin?.closeAllConnections()
    admin?.secure?.close()
    admin?.secure?.closeAllConnections()
    relay?.close()
    relay?.closeAllConnections()
    await Promise.allSettled(jobs)
    await lock.query('UPDATE scheduler_state SET instance=NULL, heartbeat_at=NULL WHERE instance=$1', [instance]).catch(() => {})
    lock.release(true)
    await pool.end()
  }
}

if (import.meta.main) {
  serve().catch(error => {
    console.error('Scheduler stopped:', error.publicMessage || error.code || 'startup_failure')
    process.exitCode = 1
  })
}
