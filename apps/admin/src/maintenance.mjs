import { spawn } from 'node:child_process'
import { readdir,stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { managedImage,gatewayImage,root } from '../../scheduler/src/deployment.mjs'
import { backupManifest,checkRestoreTarget } from '../../scheduler/src/recovery.mjs'
import { auditRun,expired,locked,nextDay,paused,processMaintenance } from '../../scheduler/src/maintenance.mjs'
import { transaction } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { measuring } from './metrics.mjs'

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const running='已有维护操作正在进行，请稍后重试。'
const check=(condition,message,status=400)=>{if(!condition) throw new HttpError(status,message)}
const active='SELECT id FROM maintenance_runs WHERE finished_at IS NULL'
// Admin and scheduler share one worker and pool. Count operations admitted
// before the journal entry too, including model changes awaiting a restart.
const writes=new WeakMap()

// Both the API and the periodic sweep can dispatch. The child must still
// take the deployment lock before doing any work. No user-provided command,
// file path, secret or target is passed on the command line.
async function launch(cfg,id) {
  const script=fileURLToPath(new URL('../../scheduler/src/maintenance.mjs',import.meta.url))
  const child=spawn(process.execPath,[script,id],{windowsHide:true,cwd:root,detached:true,stdio:'ignore',
    env:{...process.env,WORKTHINK_STACK:cfg.stack,WORKTHINK_PLATFORM_PORT:String(cfg.port)}})
  await new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('spawn',resolve)
  })
  child.unref()
}

async function enqueue(db,action,actor,{id=null,target=null,port=null}={}) {
  // Serialize acceptance with an explicit platform stop and plan edits.
  await db.query('SELECT 1 FROM backup_schedule FOR UPDATE')
  const online=await db.query(`SELECT 1 FROM scheduler_state WHERE requested AND instance IS NOT NULL
    AND heartbeat_at>now()-interval '15 seconds' FOR UPDATE`)
  check(online.rowCount,'调度器暂不可用，请稍后重试。',409)
  const {rows:[run]}=await db.query(`INSERT INTO maintenance_runs(action,actor,archive_id,target,port)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING *`,[action,actor,id,target,port])
  check(run,running,409)
  await auditRun(db,run,'queued','queued')
  return run.id
}

export function startMaintenance(cfg,pool) {
  let checking=false,stopped=false
  const tick=async()=>{
    if(checking||stopped) return
    checking=true
    try {
      const {rows:[pending]}=await pool.query('SELECT id,'+expired+' AS expired FROM maintenance_runs WHERE finished_at IS NULL AND NOT '+locked)
      if(pending?.expired) {
        await processMaintenance(cfg,pool,pending.id,true)
        return
      }
      let id=pending?.id
      if(!id) {
        id=await transaction(pool,async db=>{
          const {rowCount}=await db.query(`SELECT 1 FROM backup_schedule WHERE enabled AND next_at<=now()
            AND NOT EXISTS (`+active+`) FOR UPDATE SKIP LOCKED`)
          if(rowCount) return enqueue(db,'backup','system')
        })
      }
      if(id&&!stopped) await launch(cfg,id)
    } catch {
      // The journal remains pending. A later pass can recover orphaned
      // operations when the deployment database becomes reachable again.
      if(!stopped) console.error('Maintenance check unavailable')
    } finally {checking=false}
  }
  const timer=setInterval(tick,10000)
  timer.unref()
  void tick()
  return ()=>{stopped=true;clearInterval(timer)}
}

export async function pauseForMaintenance(pool,idle) {
  const {rows:[run]}=await pool.query('SELECT id,phase FROM maintenance_runs WHERE finished_at IS NULL AND '+paused)
  if(!run||(run.phase==='pausing'&&writes.get(pool)?.size)) return false
  if(idle&&!measuring(pool)&&run.phase==='pausing') {
    await pool.query("UPDATE maintenance_runs SET phase='paused' WHERE id=$1 AND phase='pausing'",[run.id])
  }
  return true
}

export async function checkMaintenance(pool) {
  if(!writes.has(pool)) writes.set(pool,new Set())
  const pending=writes.get(pool)
  const release=()=>pending.delete(release)
  pending.add(release)
  try {
    const result=await pool.query(active+" AND action='backup'")
    check(!result.rowCount,'备份维护期间暂不能更改配置，请稍后重试。',409)
    return release
  } catch(error) {release();throw error}
}

async function summaries(cfg,pool,page) {
  const parent=join(cfg.state,'backups')
  const entries=await readdir(parent,{withFileTypes:true}).catch(error=>{
    if(error.code==='ENOENT') return []
    throw error
  })
  const archives=await Promise.all(entries.filter(entry=>entry.isDirectory()&&uuid.test(entry.name))
    .map(async entry=>({id:entry.name,created:(await stat(join(parent,entry.name))).birthtime})))
  const current=archives.sort((a,b)=>b.created-a.created).slice(page*10,page*10+10)
  const checks=await pool.query(`SELECT DISTINCT ON(archive_id) archive_id,
      CASE WHEN verified_at IS NOT NULL THEN 'success' ELSE phase END AS phase,coalesce(verified_at,finished_at) AS checked
    FROM maintenance_runs WHERE archive_id=ANY($1::uuid[]) AND (action IN ('backup','verify')
      OR (action='restore' AND (phase='success' OR reason='verify_failed')))
    AND finished_at IS NOT NULL ORDER BY archive_id,finished_at DESC`,[current.map(item=>item.id)])
  const items=await Promise.all(current.map(async item=>{
    const saved=checks.rows.find(row=>row.archive_id===item.id)
    try {
      const manifest=await backupManifest(cfg,item.id)
      return {id:item.id,created:manifest.created,homes:manifest.parts.length-1,
        status:saved?.phase??'unchecked',checked:saved?.checked}
    } catch {return {...item,status:'invalid'}}
  }))
  return {items,total:archives.length}
}

async function status(cfg,pool,page) {
  const [{rows:[schedule]},{rows:runs},archives]=await Promise.all([
    pool.query('SELECT * FROM backup_schedule'),
    pool.query(`SELECT id,action,actor,phase,reason,target,port,archive_id,created_at,finished_at,verified_at,resumed_at,service_check
      FROM maintenance_runs ORDER BY created_at DESC LIMIT 12`),
    summaries(cfg,pool,page)
  ])
  return {schedule,runs,archives,managedImage,gatewayImage}
}

export async function manageMaintenance(cfg,pool,body) {
  check(body&&typeof body==='object'&&!Array.isArray(body),'维护请求无效。')
  const {action}=body
  if(action==='status') {
    const page=body.page??0
    check(Number.isInteger(page)&&page>=0&&page<1000000,'页码无效。')
    return status(cfg,pool,page)
  }
  if(action==='schedule') {
    const {enabled,time,revision}=body
    check(typeof enabled==='boolean'&&typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time)&&
      Number.isSafeInteger(revision)&&revision>=0&&revision<2147483647,'请核对计划时间和版本。')
    return transaction(pool,async db=>{
      await db.query('SELECT 1 FROM backup_schedule FOR UPDATE')
      const {rowCount}=await db.query(`UPDATE backup_schedule SET enabled=$2,daily_time=$1::text,
        next_at=CASE WHEN $2 THEN `+nextDay+` END,revision=revision+1 WHERE revision=$3
        AND NOT EXISTS (`+active+`) RETURNING revision`,[time,enabled,revision])
      check(rowCount,'计划已更新或维护尚未完成，请刷新后再试。',409)
      await db.query(`INSERT INTO activity(kind,actor,source,resource,outcome)
        VALUES ('maintenance_schedule','admin','backup',$1,'success')`,[enabled?time:'off'])
      return {ok:true}
    })
  }
  check(['backup','verify','restore'].includes(action),'不支持的维护操作。')
  if(action==='backup') {
    check(body.confirm===cfg.stack,'请确认本部署的编辑和任务已保存。')
  } else {
    check(typeof body.id==='string'&&uuid.test(body.id),'请选择本部署内有效的备份。')
    try {await backupManifest(cfg,body.id)} catch {throw new HttpError(400,'备份清单无效或签名不匹配。')}
    if(action==='restore') {
      check(typeof body.target==='string'&&Number.isInteger(body.port),'请填写新部署名和空闲端口。')
      try {await checkRestoreTarget(cfg,body.target,body.port)}
      catch {throw new HttpError(409,'请使用尚不存在的部署名和其他空闲端口。')}
    }
  }
  const id=await transaction(pool,db=>enqueue(db,action,'admin',{
    id:action==='backup'?null:body.id,target:action==='restore'?body.target:null,port:action==='restore'?body.port:null,
  }))
  // If the immediate spawn fails, the scheduler will retry this exact id.
  await launch(cfg,id).catch(()=>{})
  return {accepted:true,id}
}
