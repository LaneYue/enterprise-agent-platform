import { existsSync } from 'node:fs'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database,compose,docker,managedImage,gatewayImage } from './deployment.mjs'
import { inspect,resources,verifyContainer,RuntimeHost } from './docker.mjs'
import { onlyRuntime } from './idle.mjs'
import { keepImage,previousGateway } from './image-history.mjs'
import { readWorkspaceProxy } from './workspace-proxy.mjs'
import { backup,verifyBackup } from './recovery.mjs'
import { stopStack,up } from './cli.mjs'
import { withDeploymentLock } from './deployment-lock.mjs'

function requireState(condition,message) {
  if (!condition) throw Error(message)
}

export async function preflightUpgrade(cfg) {
  const target=await inspect('image',managedImage)
  const nextGateway=await inspect('image',gatewayImage)
  requireState(target && nextGateway,'请先执行 platform build。')
  await readWorkspaceProxy(cfg.state)
  const gateway=await compose(cfg,['ps','-q','gateway'])
  const old=await inspect('container',gateway)
  requireState(old?.State.Running && old.Config.Labels?.['com.docker.compose.project']===cfg.project,'原网关未运行。')
  const previousImage=await previousGateway(old,nextGateway)
  const host=new RuntimeHost(cfg)
  const pool=await database(cfg)
  try {
    const {rows}=await pool.query('SELECT * FROM workspaces')
    const workspaces=[]
    for (const row of rows) {
      requireState(!['starting','queued'].includes(row.state),'仍有工作区正在启动，请稍后重试。')
      if (!row.volume_registered) continue
      const spec=resources(cfg.project,row,cfg.relayBridge)
      await host.volume(row,spec)
      const previous=await inspect('container',spec.name)
      if (!previous) continue
      verifyContainer(previous,spec)
      if (previous.State.Running) {
        requireState(previous.Id===row.container_id && row.state==='ready','存在未就绪的个人容器。')
        requireState(!row.archive_pending && !row.archive_error && !row.runtime_busy,
          '任务或存档尚未结束，请检查工作区后重试。')
        requireState(onlyRuntime(await docker(['top',previous.Id,'-eo','pid,comm'])),
          '检测到个人容器中有后台进程，请稍后重试。')
      }
      workspaces.push({id:row.id,owner_id:row.owner_id,volume_id:row.volume_id,previous:previous.Id,
        wasReady:row.state==='ready'})
    }
    return {project:cfg.project,previousImage,workspaces}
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

async function halt(cfg) {
  const pool=await database(cfg)
  try {await stopStack(cfg,pool)} finally {await pool.end()}
  await compose(cfg,['stop'])
}

export function upgrade(cfg) {
  return withDeploymentLock(cfg,()=>upgradeLocked(cfg))
}

async function upgradeLocked(cfg) {
  const plan=await preflightUpgrade(cfg)
  await keepImage(gatewayImage,plan.previousImage)
  await halt(cfg)
  const {id,homes}=await backup(cfg)
  await verifyBackup(cfg,id)
  console.log('加密备份已验证',id,'个人卷数量',homes)
  await writeFile(join(cfg.state,'backups',id,'upgrade.json'),JSON.stringify(plan),{mode:0o600,flag:'wx',flush:true})
  for (const row of plan.workspaces) {
    const spec=resources(cfg.project,row,cfg.relayBridge)
    const old=await inspect('container',spec.name)
    verifyContainer(old,spec)
    requireState(!old.State.Running && old.Id===row.previous,'原容器发生变化。')
    await docker(['rename',old.Id,spec.name+'-before-'+id])
  }
  await restart(cfg,plan)
  console.log('原在线工作区已恢复，未移除旧容器。')
  return id
}

export function rollback(cfg,id) {
  return withDeploymentLock(cfg,()=>rollbackLocked(cfg,id))
}

async function rollbackLocked(cfg,id) {
  await verifyBackup(cfg,id)
  await readWorkspaceProxy(cfg.state)
  const path=join(cfg.state,'backups',id,'upgrade.json')
  requireState(existsSync(path),'缺少原版本记录。')
  const plan=JSON.parse(await readFile(path,'utf8'))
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
    changes.push({row,spec,old})
  }
  const metadata=await inspect('volume',cfg.project+'_metadata')
  requireState(metadata?.Labels?.['com.docker.compose.project']===cfg.project,'无法核对原数据库。')
  await compose(cfg,['up','-d','--no-build','--wait','db'])
  const check=await database(cfg)
  try {
    for(const {row} of changes) {
      const match=await check.query('SELECT 1 FROM workspaces WHERE id=$1 AND owner_id=$2 AND volume_id=$3',
        [row.id,row.owner_id,row.volume_id])
      requireState(match.rowCount,'无法核对原工作区归属。')
    }
  } finally {await check.end()}
  await halt(cfg)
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
  await compose(cfg,['up','-d','--no-build','--wait','db'])
  const pool=await database(cfg)
  try {
    for(const {row,old} of changes) {
      await pool.query('UPDATE workspaces SET container_id=$1 WHERE id=$2 AND owner_id=$3 AND volume_id=$4',
        [old.Id,row.id,row.owner_id,row.volume_id])
    }
  } finally {await pool.end()}
  await restart({...cfg,gatewayImage:plan.previousImage},plan)
}
