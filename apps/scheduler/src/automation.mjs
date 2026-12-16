// Wake only the existing home. DSH alone owns task execution, retries and
// delivery history. A manual login and a scheduled wake share the same row
// lock, generation, startup concurrency, memory and capacity limits.
export async function wakeScheduled(pool) {
  // last_wake_key records a request, never an acknowledgement. The native
  // scheduler advances automation_key via the next authenticated heartbeat.
  const result=await pool.query(`WITH due AS (
      SELECT w.id FROM workspaces w JOIN employees e ON e.id=w.owner_id
      WHERE e.enabled AND w.volume_registered AND w.provisioned
        AND (w.state='stopped' OR (w.state='failed' AND w.automation_key=w.last_wake_key
          AND w.failure IN ('docker_timeout','docker_failed','network_capacity','network_config','start_failed','startup_timeout','gateway_missing')
          AND w.updated_at<=now()-interval '30 seconds'))
        AND w.automation_at<=now()+interval '60 seconds' AND w.automation_key IS NOT NULL
        AND (w.sleep_until IS NULL OR w.sleep_until<=now()) AND (SELECT requested FROM scheduler_state)
      ORDER BY w.automation_at LIMIT 32 FOR UPDATE OF w SKIP LOCKED
    ), requests AS (
      UPDATE workspaces AS w SET state='queued',generation=generation+1,
        operation_id=gen_random_uuid(),updated_at=now(),failure=NULL,last_wake_key=automation_key
      FROM due WHERE w.id=due.id RETURNING w.owner_id,w.generation
    )
    INSERT INTO activity(owner_id,kind,generation) SELECT owner_id,'scheduled_wake',generation FROM requests`)
  return result.rowCount
}
