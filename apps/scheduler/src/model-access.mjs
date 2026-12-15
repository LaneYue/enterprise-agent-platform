import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { digest, event, token, validLogin } from '../../platform/src/shared.mjs'
import { docker } from './deployment.mjs'
import { inspect, resources, verifyContainer } from './docker.mjs'
import { grantFile, readModelKey, reserveRelayPort } from './model-relay.mjs'
import { selectionFor } from './providers.mjs'

export async function configureModel(cfg,pool,login,source,selection) {
  if (!validLogin(login)) throw new Error('账号格式不正确。')
  const {rows:[row]} = await pool.query(`SELECT w.*, e.enabled FROM workspaces w
    JOIN employees e ON w.owner_id=e.id WHERE e.login=$1`,[login])
  if (!row) throw new Error('账号不存在。')
  const file=grantFile(cfg,row.id)
  let managed
  if (source === 'off') {
    await unlink(file).catch(error=>{if(error.code!=='ENOENT') throw error})
    await event(pool,row.owner_id,'model_revoked')
    if (row.state !== 'ready') return
  } else {
    if (!row.enabled || row.state!=='ready') throw new Error('请先进入已启用的个人工作区。')
    if(source==='managed') managed=await selectionFor(pool,selection)
    else await readModelKey(cfg,source)
  }
  const spec=resources(cfg.project,row)
  const container=await inspect('container',spec.name)
  if (!container?.State.Running || container.Id!==row.container_id) throw new Error('工作区状态已变化，请重试。')
  verifyContainer(container,spec)
  const script=await readFile(new URL('./model-profile.mjs',import.meta.url),'utf8')
  const port=source==='off' ? null : await reserveRelayPort(cfg)
  const access=source==='off' ? null : 'wt_'+row.id+'_'+token()
  const result=await docker(['exec','-i',container.Id,'/usr/local/bin/node','--input-type=module','-e',script],
    {input:JSON.stringify({port,access,managed})})
  if (result!=='configured') throw new Error('未能应用个人模型配置。')
  if (access) {
    const tmp=file+'.'+randomUUID()+'.tmp'
    await writeFile(tmp, JSON.stringify({hash:digest(access),owner:row.owner_id,volume:row.volume_id,source,
      generation:row.generation,...(managed&&{models:selection.models,preferred:managed.preferred})}),
      {flag:'wx',mode:0o600})
    await rename(tmp,file)
    await pool.query(`INSERT INTO activity(owner_id,kind,resource,actor,outcome)
      VALUES($1,'model_granted',$2,'admin','success')`,[row.owner_id,managed?.preferred??source])
  }
  return row
}

// An explicit operator action. Never stop another workspace for a profile update.
export async function restartConfiguredWorkspace(cfg,pool,row) {
  const spec=resources(cfg.project,row)
  const current=await inspect('container',spec.name)
  if (current?.Id!==row.container_id) throw new Error('工作区已经变化，请重新检查。')
  verifyContainer(current,spec)
  await docker(['stop','--time','15',current.Id])
  await pool.query(`UPDATE workspaces SET state='queued',address=NULL,generation=generation+1,
    operation_id=gen_random_uuid(),updated_at=now(),failure=NULL WHERE id=$1 AND generation=$2
    AND state IN ('ready','stopped') AND EXISTS (SELECT 1 FROM employees WHERE id=owner_id AND enabled)`,
  [row.id,row.generation])
  const limit=Date.now()+100000
  while (Date.now()<limit) {
    const {rows:[workspace]}=await pool.query('SELECT state,generation FROM workspaces WHERE id=$1',[row.id])
    if (workspace?.state==='ready' && workspace.generation>row.generation) return
    if (!workspace || workspace.state==='failed') throw new Error('个人工作区重启失败，请检查平台状态。')
    await delay(600)
  }
  throw new Error('个人工作区尚未恢复，请检查调度器状态。')
}
