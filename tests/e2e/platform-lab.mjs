import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { compose, database, deployment, docker, root } from '../../apps/scheduler/src/deployment.mjs'
import { inspect, resources, requireLabels, verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { up, stopStack } from '../../apps/scheduler/src/cli.mjs'
import { restore } from '../../apps/scheduler/src/recovery.mjs'

export async function until(check, message, timeout = 45000) {
  const end = Date.now()+timeout
  do {
    const value = await check()
    if (value) return value
    await delay(350)
  } while (Date.now() < end)
  throw new Error(message)
}

async function unusedPort() {
  const server = createServer()
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const {port} = server.address()
  await new Promise(resolve => server.close(resolve))
  assert(port > 3090)
  return port
}

// Deliberately never accept a project name, a port or an existing deployment.
// Only tear down resources with this run's random project AND matching labels.
export async function withLab(scenario,{beforeUp,recoverFrom}={}) {
  const stack = 'qa' + randomBytes(9).toString('hex')
  const project = 'wt-' + stack
  const state = join(root,'.local','platform',stack)
  assert(!existsSync(state))
  assert.equal(await docker(['ps','-aq','--filter','label=com.docker.compose.project=' + project]),'')
  assert.equal(await inspect('volume', project + '_metadata'),null)
  assert.equal(await inspect('network', project + '_default'),null)
  const port=await unusedPort()
  const cfg = recoverFrom ? await (recoverFrom.restore??restore)(recoverFrom.cfg,recoverFrom.id,stack,port)
    : deployment({WORKTHINK_STACK:stack,WORKTHINK_PLATFORM_PORT:port,WORKTHINK_RELAY_BRIDGE:process.env.WORKTHINK_RELAY_BRIDGE},true)
  assert.equal(cfg.state,state)
  assert.equal(cfg.project,project)
  assert.equal(cfg.port,port)
  // Only this randomly allocated lab may use the synthetic in-process adapters.
  const previousLab=process.env.WORKTHINK_OFFLINE_LAB
  process.env.WORKTHINK_OFFLINE_LAB=project
  let pool
  try {
    await beforeUp?.(cfg)
    await up(cfg,false)
    pool = await database(cfg)
    const row = async name => (await pool.query('SELECT w.* FROM workspaces w JOIN employees e ON e.id=w.owner_id WHERE e.login=$1',[name])).rows[0]
    await scenario({cfg,pool,row})
  } finally {
    if(previousLab===undefined)delete process.env.WORKTHINK_OFFLINE_LAB
    else process.env.WORKTHINK_OFFLINE_LAB=previousLab
    if (pool) {
      try {
        if (!pool.ended) await pool.end()
        // Preserve a handle on the current loopback binding after a DB restart.
        try { pool = await database(cfg) } catch {
          await compose(cfg,['up','--no-build','-d','--wait','db'])
          pool = await database(cfg)
        }
        await stopStack(cfg,pool)
        const {rows} = await pool.query('SELECT * FROM workspaces')
        for (const row of rows) {
          const spec = resources(project,row,cfg.relayBridge)
          const previous=await docker(['ps','-aq','--no-trunc','--filter','label=io.workthink.project='+project,
            '--filter','label=io.workthink.workspace='+row.id])
          for (const id of previous.split('\n').filter(Boolean)) {
            const side=await inspect('container',id)
            if (side.Name==='/'+spec.name) continue
            verifyContainer(side,spec)
            assert(side.Name.startsWith('/'+spec.name+'-') && !side.State.Running)
            await docker(['rm',id])
          }
          const container = await inspect('container',spec.name)
          if (container) {
            verifyContainer(container,spec)
            assert(!container.State.Running)
            await docker(['rm',container.Id])
          }
          const network = await inspect('network',spec.network)
          if (network) {
            requireLabels(network.Labels,spec)
            const gateway = await compose(cfg,['ps','-q','gateway'])
            if (network.Containers?.[gateway]) await docker(['network','disconnect',network.Id,gateway])
            await docker(['network','rm',network.Id])
          }
          const volume = await inspect('volume',spec.volume)
          if (volume) {
            requireLabels(volume.Labels,spec)
            await docker(['volume','rm',spec.volume])
          }
        }
      } finally { await pool.end() }
    }
    await compose(cfg,['down','--volumes','--timeout','10'])
    assert.equal(realpathSync(state),join(realpathSync(root),'.local','platform',stack))
    rmSync(state,{recursive:true})
    console.log('Disposed temporary platform, accounts, networks and volumes')
  }
}
