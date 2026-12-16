// Exercise real process and database failures in a single disposable stack.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { manageMaintenance } from '../../apps/admin/src/maintenance.mjs'
import { token } from '../../apps/platform/src/shared.mjs'
import { activate,ensure,session } from '../../apps/platform/src/store.mjs'
import { invite,stopStack,up } from '../../apps/scheduler/src/cli.mjs'
import { compose } from '../../apps/scheduler/src/deployment.mjs'
import { backup,verifyBackup } from '../../apps/scheduler/src/recovery.mjs'
import { until,withLab } from './platform-lab.mjs'

await withLab(async ({cfg,pool,row})=>{
  assert.match(cfg.stack,/^qa[a-f0-9]{18}$/)
  const login='ops-recovery'
  const user=await activate(pool,await invite(pool,login),token())
  await ensure(pool,await session(pool,user))
  const ready=async()=>{
    const current=await row(login)
    return current.state==='ready'&&current.pulse_at&&!current.runtime_busy&&current
  }
  const first=await until(ready,'Employee unavailable',100000)
  const refused=()=>assert.rejects(promisify(execFile)(process.execPath,['apps/scheduler/src/cli.mjs','up','--no-build'],{
    env:{...process.env,WORKTHINK_STACK:cfg.stack,WORKTHINK_PLATFORM_PORT:String(cfg.port)},windowsHide:true
  }),error=>error.code===1&&error.stderr.includes('无法独占此部署'))
  const status=()=>manageMaintenance(cfg,pool,{action:'status'})
  const run=async()=>(await manageMaintenance(cfg,pool,{action:'backup',confirm:cfg.stack})).id
  const finished=async id=>until(async()=>{
    const current=(await status()).runs.find(item=>item.id===id)
    return current?.finished_at&&current
  },'Maintenance remained active',145000)
  const writing=()=>until(async()=>(await pool.query(`SELECT 1 FROM pg_stat_activity
    WHERE datname=current_database() AND application_name='pg_dump' AND wait_event_type='Lock'`)).rowCount,
    'No blocked pg_dump',50000)
  const block=async operation=>{
    const db=await pool.connect()
    try {
      await db.query('BEGIN')
      await db.query('LOCK TABLE qa_dump_pause IN ACCESS EXCLUSIVE MODE')
      return await operation()
    } finally {
      await db.query('ROLLBACK')
      db.release()
    }
  }
  await pool.query('CREATE TABLE qa_dump_pause (id integer)')
  try {
    const timeout=await block(async()=>{
      const id=await run()
      await writing()
      await refused()
      return finished(id)
    })
    assert.equal(timeout.phase,'failed')
    assert.equal(timeout.reason,'stream_timeout')
    assert.equal(timeout.service_check,'restored')
    assert.equal(timeout.verified_at,null)
    assert(!existsSync(join(cfg.state,'backups',timeout.id,'manifest.json')))
    const recovered=await row(login)
    assert(timeout.resumed_at&&recovered.pulse_at>timeout.resumed_at)
    assert.equal(recovered.state,'ready')
    assert(recovered.generation>first.generation)
    await until(ready,'Original employee did not become idle')
    assert.deepEqual(await (await fetch(cfg.origin+'/healthz')).json(),{ok:true})
    console.log('A stalled dump was aborted without a signed snapshot. The gateway and original employee returned')

    // Lose the scheduler after custody of the snapshot passed to the
    // detached host process. Validity and source availability must differ.
    const interrupted=await block(async()=>{
      const id=await run()
      await writing()
      await pool.query('UPDATE scheduler_state SET requested=false')
      await until(async()=>!(await pool.query('SELECT instance FROM scheduler_state')).rows[0].instance,
        'Scheduler did not stop')
      return id
    })
    const saved=await finished(interrupted)
    assert.equal(saved.phase,'failed')
    assert.equal(saved.service_check,'scheduler_lost')
    assert(saved.verified_at)
    assert.equal((await status()).archives.items.find(item=>item.id===saved.archive_id).status,'success')
    await verifyBackup(cfg,saved.archive_id)
    await up(cfg,false)
    await until(ready,'Original employee not awakened after operator recovery',100000)
    console.log('An interrupted scheduler produced a verified backup and a separate, actionable recovery warning')

    await stopStack(cfg,pool)
    await compose(cfg,['stop','gateway'])
    const database=await compose(cfg,['ps','-q','db'])
    let saving
    await block(async()=>{
      saving=backup(cfg)
      await writing()
      await refused()
      assert.equal(await compose(cfg,['ps','-q','gateway']),'')
    })
    const {id}=await saving
    await verifyBackup(cfg,id)
    assert.equal(await compose(cfg,['ps','-q','db']),database)
    await pool.end()
    await compose(cfg,['stop','db'])
    const cold=backup(cfg)
    await until(()=>compose(cfg,['ps','-q','db']),'No temporary database')
    await refused()
    await verifyBackup(cfg,(await cold).id)
    assert.equal(await compose(cfg,['ps','-q','db']),'')
    await up(cfg,false)
    assert.deepEqual(await (await fetch(cfg.origin+'/healthz')).json(),{ok:true})
    console.log('Concurrent CLI startup rejected across offline dumps and temporary DB lifecycle. Later startup passed')
  } finally {
    if(!pool.ended) await until(async()=>!(await pool.query('SELECT 1 FROM maintenance_runs WHERE finished_at IS NULL')).rowCount,
      'Maintenance still active',180000)
  }
})
