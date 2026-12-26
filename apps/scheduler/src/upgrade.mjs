import { existsSync } from 'node:fs'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database,compose,docker,managedImage,gatewayImage } from './deployment.mjs'
import { inspect,resources,verifyContainer,RuntimeHost } from './docker.mjs'
import { activityFlags } from './maintenance.mjs'
import { onlyRuntime } from './idle.mjs'
import { keepImage,previousGateway } from './image-history.mjs'
import { reserveRelayPort } from './model-relay.mjs'
import { readWorkspaceProxy } from './workspace-proxy.mjs'
import { backup,verifyBackup } from './recovery.mjs'
import { stopStack,up } from './cli.mjs'
import { withDeploymentLock } from './deployment-lock.mjs'

function requireState(condition,message) {
  if (!condition) throw Error(message)
}

// The signed backup inventory is independent of the container list. Reject
// incomplete older plans too, before stopping any part of a live deployment.
export function checkCoverage(workspaces,parts) {
  const volumes=new Set(parts.slice(1).map(part=>part.name))
  requireState(Array.isArray(workspaces) && volumes.size===parts.length-1 &&
    workspaces.length===volumes.size && workspaces.every(row=>volumes.delete(row.volume_id+'.bin')),
    '升级回退清单与备份个人卷不一致，请保留原容器和备份并核对缺项。')
}

const workspacesSql=`SELECT w.*,${activityFlags} FROM workspaces w ORDER BY w.id`

function checkActivity(row) {
  requireState(!['starting','queued'].includes(row.state),'仍有工作区正在启动，请稍后重试。')
  requireState(!row.transferring && !row.model_busy,'文件传输或模型请求尚未结束，请稍后重试。')
  requireState(!row.archive_pending && !row.archive_error,'文件尚未归档完整，请检查工作区后重试。')
  if(row.state==='ready')requireState(row.fresh && !row.runtime_busy,'工作区忙碌或心跳已过期，请稍后重试。')
}

function snapshot(row) {
  return {id:row.id,owner_id:row.owner_id,volume_id:row.volume_id,previous:row.container_id,
    generation:row.generation,wasReady:row.state==='ready'}
}

async function checkRuntime(row,container) {
  requireState(row.state!=='ready'||container?.State.Running,'在线工作区的容器已停止，请先核对状态。')
  if(!container?.State.Running) return
  requireState(container.Id===row.container_id && row.state==='ready' &&
    container.State.StartedAt===row.started_at,'存在未就绪的个人容器。')
  requireState(onlyRuntime(await docker(['top',container.Id,'-eo','pid,comm'])),
    '检测到个人容器中有后台进程，请稍后重试。')
}

export async function preflightUpgrade(cfg,{personal=managedImage,gateway:control=gatewayImage}={}) {
  const target=await inspect('image',personal)
  const nextGateway=await inspect('image',control)
  requireState(target && nextGateway,'请先执行 platform build。')
  await readWorkspaceProxy(cfg.state)
  const gateway=await compose(cfg,['ps','-q','gateway'])
  const old=await inspect('container',gateway)
  requireState(old?.State.Running && old.Config.Labels?.['com.docker.compose.project']===cfg.project,'原网关未运行。')
  const previousImage=await previousGateway(old,nextGateway)
  const host=new RuntimeHost(cfg)
  const pool=await database(cfg)
  try {
    const {rows}=await pool.query(workspacesSql)
    const workspaces=[],missing=[]
    for (const row of rows) {
      checkActivity(row)
      if (!row.volume_registered) continue
      const spec=resources(cfg.project,row,cfg.relayBridge)
      await host.volume(row,spec)
      const previous=await inspect('container',spec.name)
      if (!previous || previous.Id!==row.container_id) {
        missing.push(row.id)
        continue
      }
      verifyContainer(previous,spec)
      await checkRuntime(row,previous)
      workspaces.push(snapshot(row))
    }
    const registered=rows.filter(row=>row.volume_registered).length
    requireState(!missing.length,`登记个人卷 ${registered}，可回退工作区 ${workspaces.length}。以下工作区缺少匹配的当前容器，已阻止升级，请核对旧版镜像和原卷。\n${missing.join('\n')}`)
    return {project:cfg.project,previousImage,workspaces,registered,personal:target.Id,gateway:nextGateway.Id}
  } finally {await pool.end()}
}

async function restart(cfg,plan) {
  await up(cfg,false)
  const pool=await database(cfg)
  try {
    for (const row of plan.workspaces) {
      const existing=(await pool.query('SELECT * FROM workspaces WHERE id=$1 AND owner_id=$2 AND volume_id=$3',
        [row.id,row.owner_id,row.volume_id])).rows[0]
      requireState(existing,'无法核对原工作区归属。')
      if (!row.wasReady) continue
      await pool.query(`UPDATE workspaces SET state='queued',operation_id=gen_random_uuid(),updated_at=now(),
        failure=NULL,generation=generation+1,sleep_until=NULL WHERE id=$1 AND state='stopped' AND
        EXISTS(SELECT 1 FROM employees WHERE id=owner_id AND enabled)`,[row.id])
    }
    const ids=plan.workspaces.filter(w=>w.wasReady).map(w=>w.id)
    const limit=Date.now()+150000
    do {
      const {rows}=await pool.query(`SELECT w.state,e.enabled FROM workspaces w JOIN employees e ON e.id=w.owner_id
        WHERE w.id=ANY($1::uuid[])`,[ids])
      if (rows.length===ids.length && rows.every(r=>!r.enabled || r.state==='ready')) return
      if (rows.some(r=>r.enabled && r.state==='failed')) break
      await delay(500)
    }while(Date.now()<limit)
    throw Error('未能恢复原在线工作区。')
  } finally {await pool.end()}
}

async function halt(cfg,checked) {
  const expected=new Map(checked.map(row=>[row.id,row]))
  const pool=await database(cfg)
  try {
    // stopStack parks every registered home. Recheck the entire live set in
    // the same transaction that stops admission, not just the backup's rows.
    await stopStack(cfg,pool,async db=>{
      await db.query("SET LOCAL lock_timeout='3s'")
      await db.query('LOCK TABLE workspaces IN SHARE ROW EXCLUSIVE MODE')
      const {rows}=await db.query(workspacesSql)
      for(const row of rows) {
        if(row.volume_registered) {
          const before=expected.get(row.id)
          requireState(before,'存在未纳入切换清单的工作区，已取消停机。工作区 '+row.id)
          requireState(before.owner_id===row.owner_id && before.volume_id===row.volume_id &&
            before.previous===row.container_id && before.generation===row.generation &&
            before.wasReady===(row.state==='ready'),'工作区在预检后发生变化，请重新核对。')
          expected.delete(row.id)
        }
        checkActivity(row)
      }
      requireState(!expected.size,'登记卷清单发生变化，请重新核对。')
    })
  } finally {await pool.end()}
  await compose(cfg,['stop'])
}

export function upgrade(cfg,images) {
  return withDeploymentLock(cfg,()=>upgradeLocked(cfg,images))
}

async function openMetadata(cfg) {
  await compose(cfg,['up','-d','--no-build','--wait','db'])
  return database(cfg)
}

async function upgradeLocked(cfg,images) {
  const plan=await preflightUpgrade(cfg,images)
  if(plan.workspaces.length) await reserveRelayPort(cfg)
  await keepImage(gatewayImage,plan.previousImage)
  await halt(cfg,plan.workspaces)
  const {id,homes}=await backup(cfg)
  checkCoverage(plan.workspaces,await verifyBackup(cfg,id))
  console.log('加密备份已验证',id,'个人卷数量',homes)
  await writeFile(join(cfg.state,'backups',id,'upgrade.json'),JSON.stringify(plan),{mode:0o600,flag:'wx',flush:true})
  // Create the replacement while the scheduler is down. Merely parking a
  // sleeping container leaves no current image to roll back to next time.
  const pool=await openMetadata(cfg)
  const host=new RuntimeHost(cfg,pool)
  try {
    for (const row of plan.workspaces) {
      const {rows:[owner]}=await pool.query(`SELECT e.login FROM workspaces w JOIN employees e ON w.owner_id=e.id
        WHERE w.id=$1 AND w.owner_id=$2 AND w.volume_id=$3 AND w.volume_registered AND w.container_id=$4`,
      [row.id,row.owner_id,row.volume_id,row.previous])
      requireState(owner,'无法核对原工作区归属。')
      const spec=resources(cfg.project,row,cfg.relayBridge)
      const old=await inspect('container',spec.name)
      requireState(old && !old.State.Running && old.Id===row.previous,'原容器发生变化。')
      verifyContainer(old,spec)
      const home={...row,login:owner.login,volume_registered:true}
      await host.volume(home,spec)
      const net=await host.network(spec,{attach:false})
      await docker(['rename',old.Id,spec.name+'-before-'+id])
      const next=await host.createStopped(home,spec,net,()=>plan.personal)
      const result=await pool.query(`UPDATE workspaces SET container_id=$1,started_at=NULL
        WHERE id=$2 AND owner_id=$3 AND volume_id=$4 AND container_id=$5 AND volume_registered`,
        [next.Id,row.id,row.owner_id,row.volume_id,row.previous])
      requireState(result.rowCount,'原工作区在切换期间发生变化。')
    }
  } finally {await pool.end()}
  await restart({...cfg,gatewayImage:plan.gateway},plan)
  console.log('原在线工作区已恢复，未移除旧容器。')
  return id
}

export function rollback(cfg,id) {
  return withDeploymentLock(cfg,()=>rollbackLocked(cfg,id))
}

async function rollbackLocked(cfg,id) {
  const parts=await verifyBackup(cfg,id)
  await readWorkspaceProxy(cfg.state)
  const path=join(cfg.state,'backups',id,'upgrade.json')
  requireState(existsSync(path),'缺少原版本记录。')
  const plan=JSON.parse(await readFile(path,'utf8'))
  checkCoverage(plan.workspaces,parts)
  requireState(plan.project===cfg.project && /^sha256:[0-9a-f]{64}$/.test(plan.previousImage) &&
    await inspect('image',plan.previousImage),'无法核对原网关镜像。')
  // The original Docker IDs are durable across rename. Each old instance
  // may still have its original name, be parked, or already be restored.
  const changes=[]
  const host=new RuntimeHost(cfg)
  for (const row of plan.workspaces) {
    const spec=resources(cfg.project,row,cfg.relayBridge)
    await host.volume({...row,volume_registered:true},spec)
    requireState(/^[a-f0-9]{64}$/.test(row.previous),'原容器标识无效。')
    const old=await inspect('container',row.previous)
    requireState(old && old.Id===row.previous && (old.Name==='/'+spec.name ||
      (old.Name==='/'+spec.name+'-before-'+id && !old.State.Running)),'无法核对原容器。')
    verifyContainer(old,spec)
    const current=await inspect('container',spec.name)
    if (current && current.Id!==old.Id) {
      verifyContainer(current,spec)
      requireState(!await inspect('container',spec.name+'-after-'+id),'回退时发现同名保留容器。')
    }
    changes.push({row,spec,old,current})
  }
  const metadata=await inspect('volume',cfg.project+'_metadata')
  requireState(metadata?.Labels?.['com.docker.compose.project']===cfg.project,'无法核对原数据库。')
  const checked=[]
  const check=await openMetadata(cfg)
  try {
    for(const {row,current} of changes) {
      const match=await check.query('SELECT * FROM workspaces WHERE id=$1 AND owner_id=$2 AND volume_id=$3 AND volume_registered',
        [row.id,row.owner_id,row.volume_id])
      requireState(match.rowCount,'无法核对原工作区归属。')
      await checkRuntime(match.rows[0],current)
      checked.push(snapshot(match.rows[0]))
    }
  } finally {await check.end()}
  await halt(cfg,checked)
  for (const {spec,old} of changes) {
    const current=await inspect('container',spec.name)
    if(current) {
      verifyContainer(current,spec)
      requireState(!current.State.Running,'新容器仍在运行。')
      if(current.Id===old.Id) continue
      await docker(['rename',current.Id,spec.name+'-after-'+id])
    }
    await docker(['rename',old.Id,spec.name])
  }
  const pool=await openMetadata(cfg)
  try {
    for(const {row,old} of changes) {
      // A replacement that failed to start must not leave the recovered
      // container stuck in 'failed'. restart() still respects disabled accounts.
      const result=await pool.query(`UPDATE workspaces SET container_id=$1,started_at=NULL,
        state='stopped',address=NULL,failure=NULL,lease_until=NULL
        WHERE id=$2 AND owner_id=$3 AND volume_id=$4 AND volume_registered`,
        [old.Id,row.id,row.owner_id,row.volume_id])
      requireState(result.rowCount,'回退时无法核对工作区归属。')
    }
  } finally {await pool.end()}
  await restart({...cfg,gatewayImage:plan.previousImage},plan)
}
