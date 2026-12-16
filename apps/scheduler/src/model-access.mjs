import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { HttpError } from '../../platform/src/store.mjs'
import { digest, token, validLogin } from '../../platform/src/shared.mjs'
import { docker } from './deployment.mjs'
import { inspect, resources, verifyContainer } from './docker.mjs'
import { grantFile, readModelKey, reserveRelayPort, officialAccess, workspaceModelAccess } from './model-relay.mjs'
import { replacePersonalModels } from './personal-models.mjs'

// Group membership and personal assignment are different sources. Only
// the explicit "model" operation replaces an employee's personal choices.
export async function configureModel(cfg,pool,login,source,selection,previous) {
  if (!validLogin(login)) throw new Error('账号格式不正确。')
  const {rows:[row]} = await pool.query(`SELECT w.*, e.enabled FROM workspaces w
    JOIN employees e ON w.owner_id=e.id WHERE e.login=$1`,[login])
  if (!row) throw new Error('账号不存在。')
  const file=grantFile(cfg,row.id)
  const host=['platform','local-dsh'].includes(source)
  if(host) {
    if(!row.enabled||row.state!=='ready')throw new Error('请先进入已启用的个人工作区。')
    await readModelKey(cfg,source)
  } else if(source!=='off'&&(source!=='managed'||!selection)) throw new Error('请选择模型。')
  let container
  if(row.state==='ready'&&(host||await officialAccess(cfg,row))) {
    const spec=resources(cfg.project,row)
    container=await inspect('container',spec.name)
    if(!container?.State.Running||container.Id!==row.container_id)throw new Error('工作区状态已变化，请重试。')
    verifyContainer(container,spec)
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
      const live=container.Config.Labels?.['io.workthink.live-models']==='1'
      const result=await docker(['exec','-i',container.Id,'/usr/local/bin/node','--input-type=module','-e',script],
        {input:JSON.stringify({port,access,live})})
      if(result!=='configured')throw Error()
    } catch {
      throw new HttpError(409,'授权已保存，工作区同步失败。请刷新并在保存工作后重新启动该工作区。')
    }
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
