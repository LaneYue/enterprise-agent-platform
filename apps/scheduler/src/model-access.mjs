import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { HttpError } from '../../platform/src/store.mjs'
import { digest, token, transaction, validAccount } from '../../platform/src/shared.mjs'
import { docker } from './deployment.mjs'
import { inspect, resources, verifyContainer } from './docker.mjs'
import { onlyRuntime } from './idle.mjs'
import { grantFile, readModelKey, reserveRelayPort, officialAccess, workspaceModelAccess } from './model-relay.mjs'
import { liveModelWorkspace, replacePersonalModels } from './personal-models.mjs'

async function runningContainer(cfg,row) {
  const spec=resources(cfg.project,row,cfg.relayBridge)
  const container=await inspect('container',spec.name)
  if(!container?.State.Running||container.Id!==row.container_id||container.State.StartedAt!==row.started_at)
    throw new HttpError(409,'工作区状态已变化，请刷新后重试。')
  verifyContainer(container,spec)
  return container
}

// Group membership and personal assignment are different sources. Only
// the explicit "model" operation replaces an employee's personal choices.
export async function configureModel(cfg,pool,login,source,selection,previous,expectedGeneration) {
  if (!validAccount(login)) throw new Error('账号格式不正确。')
  const {rows:[row]} = await pool.query(`SELECT w.*, e.enabled FROM workspaces w
    JOIN employees e ON w.owner_id=e.id WHERE e.login=$1`,[login])
  if (!row) throw new Error('账号不存在。')
  if(expectedGeneration!==undefined&&row.generation!==expectedGeneration)
    throw new HttpError(409,'工作区已换代，请刷新后重新操作。')
  const file=grantFile(cfg,row.id)
  const host=['platform','local-dsh'].includes(source)
  if(host) {
    if(!row.enabled||row.state!=='ready')throw new Error('请先进入已启用的个人工作区。')
    await readModelKey(cfg,source)
  } else if(source!=='off'&&(source!=='managed'||!selection)) throw new Error('请选择模型。')
  let container
  if(row.state==='ready'&&(host||await officialAccess(cfg,row))) {
    container=await runningContainer(cfg,row)
  }
  const hash=digest(token())
  const access=host?workspaceModelAccess(cfg,row,hash):null
  const port=host?await reserveRelayPort(cfg):null
  const script=container?await readFile(new URL('./model-profile.mjs',import.meta.url),'utf8'):null
  const publish=async()=>{
    if(host){
      const tmp=file+'.'+randomUUID()+'.tmp'
      await writeFile(tmp,JSON.stringify({hash,owner:row.owner_id,volume:row.volume_id,source,generation:row.generation}),
        {flag:'wx',mode:0o600})
      await rename(tmp,file)
    } else await unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error})
  }
  await replacePersonalModels(cfg,pool,row,source==='managed'?selection:null,{previous,publish,source})
  if(container) {
    // A container cannot reach the newly granted route before commit. No
    // Docker call is performed while the authorization table is locked.
    try {
      await liveModelWorkspace(pool,row)
      const expected={id:row.id,generation:row.generation}
      const live=container.Config.Labels?.['io.workthink.live-models']==='1'
      const result=await docker(['exec','-i',container.Id,'/usr/local/bin/node','--input-type=module','-e',script],
        {input:JSON.stringify({port,access,live,expected})})
      if(result!=='configured')throw Error()
    } catch {
      throw new HttpError(409,'授权已保存，工作区同步失败。请刷新并在保存工作后重新启动该工作区。')
    }
  }
  return row
}

const busy=()=>new HttpError(409,'工作区正在使用、等待存档或状态不明，请稍后重试。')

// Just-created workspaces do not have a pulse yet. Wait for an observation
// after this request rather than trusting a cached idle flag.
async function idleObservation(pool,row) {
  const first=await liveModelWorkspace(pool,row)
  const deadline=Date.now()+10000
  let current=first
  while(Date.now()<deadline) {
    if(current.archive_error)throw busy()
    if(current.pulse_at>first.observed_at && !current.runtime_busy&&!current.archive_pending)return current
    await delay(300)
    current=await liveModelWorkspace(pool,row)
  }
  throw busy()
}

// Serialize with transfers, model streams, sleep and competing wake requests.
// A queued generation with a bounded hold cannot be started by the worker
// until Docker stop finishes. A host crash cannot leave it parked forever.
async function claimRestart(pool,row,observed) {
  return transaction(pool,async db=>{
    const state=await liveModelWorkspace(db,row,true)
    if(state.activity!==observed.activity)throw busy()
    const {rows:[claim]}=await db.query(`UPDATE workspaces w SET state='queued',address=NULL,
      generation=generation+1,operation_id=gen_random_uuid(),updated_at=now(),failure=NULL,
      sleep_until=now()+interval '2 minutes',pending_at=NULL
      WHERE id=$1 AND generation=$2 AND state='ready' AND NOT runtime_busy
        AND pulse_at>clock_timestamp()-interval '8 seconds' AND archive_pending=0 AND NOT archive_error
        AND (automation_at IS NULL OR automation_at>clock_timestamp()+interval '90 seconds')
        AND NOT EXISTS(SELECT 1 FROM transfers WHERE workspace_id=w.id AND generation=w.generation AND expires_at>now())
        AND NOT EXISTS(SELECT 1 FROM model_usage WHERE workspace_id=w.id AND generation=w.generation AND outcome='pending')
        AND (SELECT requested FROM scheduler_state)
      RETURNING generation,operation_id`,[row.id,row.generation])
    if(!claim)throw busy()
    return claim
  })
}

export async function restartConfiguredWorkspace(cfg,pool,row) {
  const observed=await idleObservation(pool,row)
  const current=await runningContainer(cfg,row)
  if(!onlyRuntime(await docker(['top',current.Id,'-eo','pid,comm'],{timeout:5000})))throw busy()
  const claim=await claimRestart(pool,row,observed)
  try {
    await docker(['stop','--time','15',current.Id])
  } finally {
    await pool.query(`UPDATE workspaces SET sleep_until=NULL
      WHERE id=$1 AND generation=$2 AND operation_id=$3 AND state='queued'`,
    [row.id,claim.generation,claim.operation_id])
  }
  const limit=Date.now()+100000
  while (Date.now()<limit) {
    const {rows:[workspace]}=await pool.query(`SELECT state FROM workspaces
      WHERE id=$1 AND generation=$2 AND operation_id=$3`,[row.id,claim.generation,claim.operation_id])
    if (workspace?.state==='ready') return
    if (!workspace || workspace.state==='failed') throw new Error('个人工作区重启失败，请检查平台状态。')
    await delay(600)
  }
  throw new Error('个人工作区尚未恢复，请检查调度器状态。')
}
