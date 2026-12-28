import { derive, transaction } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { docker, managedImage } from '../../scheduler/src/deployment.mjs'
import { compatible, identity, manifest, official, validId } from '../../../plugins/apps/release.js'
import { pack, inspectBundle } from '../../../plugins/apps/bundle.js'

const stale = '应用或分发范围已变更，请刷新并重新测试。'
const check = (ok, message = stale, status = 409) => { if (!ok) throw new HttpError(status, message) }

async function audience(db,app) {
  const conflict=await db.query(`SELECT 1 FROM managed_apps JOIN app_releases USING(app_id,revision)
    WHERE app_id<>$1 AND (lower(manifest->>'title')=lower($2) OR
      (manifest->>'endpoint'=$3 AND COALESCE(manifest->>'clientId','')=$4)) LIMIT 1`,
    [app.id,app.title,app.endpoint,app.clientId??''])
  check(!conflict.rowCount,'应用名称或服务与现有应用重复，请更新原应用。')
  const {rows}=await db.query('SELECT owner_id,target FROM app_targets WHERE app_id=$1 ORDER BY owner_id',[app.id])
  return rows
}

async function inventory(pool) {
  const {rows:apps} = await pool.query(`SELECT app_id AS id,revision,enabled,publication,manifest,
    digest,published_at AS "publishedAt" FROM managed_apps JOIN app_releases USING(app_id,revision)
    ORDER BY manifest->>'title',app_id`)
  const {rows:deliveries} = await pool.query(`SELECT t.app_id AS id,e.login,t.revision,
    CASE WHEN s.target=t.target AND s.generation=w.generation THEN
      CASE WHEN s.failure IS NOT NULL THEN 'failed' WHEN s.applied=t.revision THEN 'synced' ELSE 'pending' END
      ELSE 'pending' END AS status,s.applied,
    CASE WHEN s.target=t.target AND s.generation=w.generation THEN s.failure END AS failure,
    s.synced_at AS "syncedAt" FROM app_targets t JOIN employees e ON t.owner_id=e.id
    LEFT JOIN workspaces w ON w.owner_id=e.id
    LEFT JOIN app_receipts s ON w.id=s.workspace_id AND t.app_id=s.app_id ORDER BY t.app_id,e.login`)
  return {apps,deliveries,official:[...official].map(([id,[title]])=>({id,title}))}
}

const testing=new Set()
async function preflight(image,release,lab) {
  check(testing.size<2,'正在测试其他应用，请稍后重试。',429)
  const task=Symbol()
  testing.add(task)
  try {
    const input=JSON.stringify({...release,archive:release.archive?.toString('base64')})
    const answer=await docker(['run','--rm','--pull=never','--network=none','--read-only','--user','workthink',
      '--cap-drop','ALL','--security-opt','no-new-privileges:true','--memory','512m','--cpus','1','--pids-limit','80',
      '--tmpfs','/tmp:mode=1777,size=128m',...(lab?['-e','WORKTHINK_OFFLINE_LAB=1']:[]),
      '--entrypoint','/usr/local/bin/node','-i',image,'plugins/apps/probe.js'],{input,timeout:30000})
    check(answer===release.digest,'试装结果与待发布的版本不一致。',422)
  } catch {
    throw new HttpError(422,'员工镜像离线试装失败，请检查镜像版本、应用包和依赖。原版本未改变。')
  } finally { testing.delete(task) }
}

async function record(db,action,id,revision) {
  await db.query(`INSERT INTO activity(kind,resource,actor,outcome) VALUES($1,$2,'admin','success')`,
    ['app_'+action,id+'@'+revision])
}

export async function manageApps(cfg,pool,body) {
  const {action,id}=body??{}
  if(action==='list') return inventory(pool)
  if(action==='inspect') {
    try { return {app:await inspectBundle(body.archive)} }
    catch {throw new HttpError(400,'应用包校验失败。请使用 WorkThink 打包命令生成的自定义应用包。')}
  }
  check(validId(id),'请选择有效的应用。',400)
  if(action==='history') {
    const {rows}=await pool.query(`SELECT revision,manifest,digest,published_at AS "publishedAt"
      FROM app_releases WHERE app_id=$1 ORDER BY revision DESC`,[id])
    return {versions:rows}
  }
  if(action==='disable'||action==='enable') return transaction(pool,async db=>{
    const {rows:[saved]}=await db.query(`UPDATE managed_apps SET enabled=$3,publication=gen_random_uuid(),previous=NULL
      WHERE app_id=$1 AND publication::text=$2 AND enabled<>$3 RETURNING revision`,[id,body.publication,action==='enable'])
    check(saved)
    await record(db,action,id,saved.revision)
    return {ok:true}
  })
  check(action==='test'||action==='publish','无效的应用操作。',400)
  const lab=/^qa[a-f0-9]{18}$/.test(cfg.stack) && cfg.project===process.env.WORKTHINK_OFFLINE_LAB
  let app
  try { app=manifest(body.app,lab) } catch(error) { throw new HttpError(400,error.message) }
  check(id===app.id,'更新时不可更换应用标识。',400)
  const {rows:[prior]}=await pool.query(`SELECT revision,publication,manifest,enabled FROM managed_apps
    JOIN app_releases USING(app_id,revision) WHERE app_id=$1`,[id])
  check((prior?.publication??null)===(body.publication??null))
  const revision=(prior?.revision??0)+1
  const {archive,digest}=await pack(app,revision)
  const keep=prior?.enabled && compatible(prior.manifest,app)
  const image=await docker(['image','inspect',managedImage,'--format','{{.Id}}']).catch(()=>'')
  check(/^sha256:[a-f0-9]{64}$/.test(image),'找不到员工镜像，请先完成镜像构建。',422)
  const proof=targets=>derive(cfg.adminKey,'app-publication',
    JSON.stringify([app,revision,digest,prior?.publication,image,targets]))
  if(action==='test') {
    const targets=await audience(pool,app)
    await preflight(image,{app,revision,archive,digest},lab)
    return {proof:proof(targets),revision,digest,count:targets.length,identityChanged:!!prior && identity(prior.manifest)!==identity(app)}
  }
  try {
    return await transaction(pool,async db=>{
      // Bind the preview to the actual recipients and sources, not just the
      // number of people. Never hold these locks while running the installer.
      await db.query(`LOCK TABLE employees,employee_departments,departments,user_groups,user_group_members,
        managed_apps,resource_grants IN SHARE ROW EXCLUSIVE MODE NOWAIT`)
      const {rows:[old]}=await db.query('SELECT publication FROM managed_apps WHERE app_id=$1',[id])
      check(old?.publication===prior?.publication && body.proof===proof(await audience(db,app)))
      await db.query(`INSERT INTO app_releases(app_id,revision,manifest,digest,archive) VALUES($1,$2,$3,$4,$5)`,
        [id,revision,app,digest,archive])
      await db.query(`INSERT INTO managed_apps(app_id,revision,previous,enabled) VALUES($1,$2,$3,true)
        ON CONFLICT(app_id) DO UPDATE SET revision=$2,previous=$3,publication=gen_random_uuid()`,
        [id,revision,keep?prior.revision:null])
      // Keep every scope, including scopes on a temporarily disabled application.
      await db.query("UPDATE resource_grants SET revision=$2 WHERE kind='app' AND resource=$1",[id,revision])
      await record(db,'published',id,revision)
      return {revision}
    })
  } catch(error) {
    if(['23505','40001','40P01','55P03'].includes(error.code)) throw new HttpError(409,stale)
    throw error
  }
}
