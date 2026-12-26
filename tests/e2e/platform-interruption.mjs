import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { token } from '../../apps/platform/src/shared.mjs'
import { activate,ensure,session } from '../../apps/platform/src/store.mjs'
import { invite,setEnabled,stopStack } from '../../apps/scheduler/src/cli.mjs'
import { compose,database,docker } from '../../apps/scheduler/src/deployment.mjs'
import { RuntimeHost,inspect,resources,verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { backup,verifyBackup } from '../../apps/scheduler/src/recovery.mjs'
import { preflightUpgrade,rollback } from '../../apps/scheduler/src/upgrade.mjs'
import { claim,reconcile } from '../../apps/scheduler/src/worker.mjs'
import { until,withLab } from './platform-lab.mjs'

await withLab(async({cfg,pool,row})=>{
  const names=['first','second']
  const activateUser=async name=>session(pool,await activate(pool,await invite(pool,name),token()))
  const users=await Promise.all(names.map(activateUser))
  for (const user of users) await ensure(pool,user)
  for (const name of names) await until(async()=>{
    const state=await row(name)
    return state.state==='ready' && !state.runtime_busy && state.pulse_at
  },'No idle workspace',100000)
  await pool.query('UPDATE scheduler_state SET requested=false')
  await until(async()=>!(await pool.query('SELECT instance FROM scheduler_state')).rows[0].instance,'Worker still running')
  const plan=await preflightUpgrade(cfg)
  assert.equal(plan.workspaces.length,2)
  const host=new RuntimeHost(cfg)
  await host.initialize()
  const first=await row(names[0])
  const flaky=Object.create(host)
  flaky.network=async spec=>{
    if(spec.labels.workspace===first.id) throw Object.assign(Error('timeout'),{code:'docker_timeout'})
    await host.network(spec)
  }
  await reconcile(pool,flaky)
  const uncertain=await row(names[0])
  assert.equal(uncertain.failure,'runtime_check')
  assert.equal(uncertain.address,null)
  assert((await inspect('container',first.container_id)).State.Running)
  await pool.query('UPDATE scheduler_state SET requested=true,instance=gen_random_uuid(),heartbeat_at=now()')
  await assert.rejects(ensure(pool,users[0]),{status:409})
  await pool.query('UPDATE runtime_policy SET max_running=2,max_starting=1')
  await ensure(pool,await activateUser('waiting'))
  assert.equal(await claim(pool,true),undefined)
  await reconcile(pool,host)
  assert.equal((await row(names[0])).address,first.address)
  await reconcile(pool,flaky)
  for(const name of names) await setEnabled(pool,name,false)
  await setEnabled(pool,names[1],true)
  assert.equal(await claim(pool,true),undefined)
  await reconcile(pool,host)
  await reconcile(pool,host)
  for(const name of names) {
    const stopped=await row(name)
    assert.equal(stopped.state,'stopped')
    assert.equal((await inspect('container',stopped.container_id)).State.Running,false)
  }
  assert.equal((await claim(pool,true)).login,'waiting')
  await setEnabled(pool,names[0],true)
  await stopStack(cfg,pool)
  await pool.end()
  await compose(cfg,['stop'])
  console.log('Transient inspections retain slots. Both disable and rapid re-enable stop real processes.')

  const {id}=await backup(cfg)
  await verifyBackup(cfg,id)
  const record=join(cfg.state,'backups',id,'upgrade.json')
  // Legacy plans could silently omit a registered home. Do not even start
  // the database or touch container names for an incomplete rollback.
  await writeFile(record,JSON.stringify({...plan,workspaces:plan.workspaces.slice(0,1)}),{flag:'wx',mode:0o600})
  await assert.rejects(rollback(cfg,id),/清单与备份个人卷不一致/)
  assert.equal(await compose(cfg,['ps','-q','db']),'')
  await writeFile(record,JSON.stringify(plan))
  for(const count of [1,2]) {
    for(const entry of plan.workspaces.slice(0,count)) {
      const spec=resources(cfg.project,entry,cfg.relayBridge)
      const previous=await inspect('container',spec.name)
      verifyContainer(previous,spec)
      assert(!previous.State.Running && previous.Id===entry.previous)
      await docker(['rename',previous.Id,spec.name+'-before-'+id])
    }
    assert.equal(await compose(cfg,['ps','-q','db']),'')
    await rollback(cfg,id)
    const db=await database(cfg)
    try {
      for(const entry of plan.workspaces) {
        const {rows:[restored]}=await db.query('SELECT * FROM workspaces WHERE id=$1',[entry.id])
        assert.equal(restored.container_id,entry.previous)
        assert.equal(restored.owner_id,entry.owner_id)
        assert.equal(restored.volume_id,entry.volume_id)
        assert.equal(restored.state,'ready')
        assert((await inspect('container',entry.previous)).State.Running)
      }
      if(count===1) {
        await stopStack(cfg,db)
        // A replacement can fail its first start without ever publishing an address.
        await db.query("UPDATE workspaces SET state='failed',failure='start_failed' WHERE id=$1",[first.id])
      } else {
        const allReady=async()=>!(await db.query(`SELECT 1 FROM workspaces WHERE volume_registered AND
          (state<>'ready' OR runtime_busy OR pulse_at IS NULL OR pulse_at<now()-interval '8 seconds')`)).rowCount
        await until(allReady,'Original workspaces did not settle')
        const {rows:[transfer]}=await db.query(`INSERT INTO transfers(workspace_id,generation)
          SELECT id,generation FROM workspaces WHERE id=$1 RETURNING id`,[first.id])
        await assert.rejects(rollback(cfg,id),/文件传输/)
        await db.query('DELETE FROM transfers WHERE id=$1',[transfer.id])
        // A new employee is not in this backup. A rollback must not stop
        // their work or leave a newer personal container under the old gateway.
        await db.query('UPDATE runtime_policy SET max_running=3')
        const later=await session(db,await activate(db,await invite(db,'later'),token()))
        await ensure(db,later)
        const active=await until(async()=>{
          const {rows:[entry]}=await db.query("SELECT * FROM workspaces WHERE owner_id=(SELECT id FROM employees WHERE login='later')")
          return entry.state==='ready' && entry
        },'Later workspace did not start',100000)
        await assert.rejects(rollback(cfg,id),/未纳入切换清单/)
        assert((await inspect('container',active.container_id)).State.Running)
        assert((await db.query('SELECT requested FROM scheduler_state')).rows[0].requested)
        console.log('Failed launch recovered. File transfers and a later registration both vetoed rollback before shutdown.')
      }
    } finally {await db.end()}
    if(count===1) await compose(cfg,['stop'])
  }
  console.log('Rollback after either rename recovered both accounts, original containers and volumes with the database offline.')
})
