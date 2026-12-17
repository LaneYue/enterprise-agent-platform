import { DatabaseSync } from 'node:sqlite'
import { createHash,randomUUID } from 'node:crypto'
import { lstatSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { derive,digest,hashPassword,isLegacyHash,loginKey,token,transaction,validAccount,validPassword,validToken } from '../../platform/src/shared.mjs'
import { withDeploymentLock } from './deployment-lock.mjs'
import { backup,dbOnly,verifyBackup } from './recovery.mjs'
import { legacyAssets } from './legacy-assets.mjs'

// Only use a trusted, offline copy. A source transaction pins the same
// account and ownership snapshot throughout validation and transfer.
export async function migrateLegacy(cfg,root,tenant,proof,{withArchives=false}={}) {
  if(!root || !/^[a-zA-Z0-9_-]{1,80}$/.test(tenant??'') || (proof!==undefined && !validToken(proof)))
    throw Error('请提供旧快照目录、租户和预览所得的确认码。')
  const path=join(root,'platform.db')
  if(!lstatSync(root).isDirectory() || !lstatSync(path).isFile()) throw Error('请使用旧平台的一致快照。')
  const source=new DatabaseSync(path,{readOnly:true})
  try {
    source.exec('PRAGMA trusted_schema=OFF; BEGIN')
    return await withDeploymentLock(cfg,()=>dbOnly(cfg,async pool=>{
      const plan=await preview(cfg,pool,source,root,tenant,withArchives)
      if(proof===undefined) return plan.summary
      if(!plan.summary.count || proof!==plan.summary.proof) throw Error('没有可导入账号或预览已变化，请重新预览。')
      const initial=plan.summary.initial ? initialPassword(cfg) : null
      const saved=await backup(cfg)
      await verifyBackup(cfg,saved.id)
      const codes=await transaction(pool,db=>apply(db,plan,tenant,source,root,initial,cfg,saved.id))
      return {count:plan.summary.count,backup:saved.id,codes}
    }))
  } finally {source.close()}
}

function initialPassword(cfg) {
  const path=join(cfg.state,'legacy-initial')
  const info=lstatSync(path,{throwIfNoEntry:false})
  if(!info?.isFile() || info.size>1026 || (info.mode&0o077)) throw Error('初始密码文件须仅对部署账号可读。')
  const value=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)).replace(/\r?\n$/,'')
  if(!validPassword(value) || /[\r\n]/.test(value)) throw Error('初始密码须为一行 8 到 256 个字符。')
  return value
}

const accounts=`SELECT u.id,u.name AS login,u.role,u.password,
  d.user_id IS NOT NULL AS deleted,f.user_id IS NOT NULL AS frozen,x.user_id IS NOT NULL AS external,
  CASE WHEN p.data_json IS NULL THEN NULL WHEN json_valid(p.data_json)
    THEN json_extract(p.data_json,'$.display_name') ELSE 0 END AS display,
  count(*) OVER (PARTITION BY u.name COLLATE NOCASE) AS copies
  FROM users u LEFT JOIN deleted_accounts d ON d.user_id=u.id
  LEFT JOIN frozen_accounts f ON f.user_id=u.id
  LEFT JOIN external_only_accounts x ON x.user_id=u.id
  LEFT JOIN account_profiles p ON p.user_id=u.id
  WHERE u.tenant_id=? ORDER BY u.id`

function blocked(row,logins,ids) {
  if(row.deleted) return '已删除'
  if(row.frozen) return '已冻结'
  if(row.external) return '仅限外部登录'
  if(row.role==='admin') return '管理员需单独确认'
  if(row.role==='pending') return '待审批'
  if(row.role!=='user') return '未知角色'
  if(!validAccount(row.login) || typeof row.id!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id)) return '账号格式无效'
  if(row.display!==null && (typeof row.display!=='string' || [...row.display].length>120 ||
    /[\x00-\x1f]/.test(row.display))) return '姓名无效'
  if(row.copies!==1) return '旧账号重复'
  if(ids.has(row.id)) return '此身份已迁移'
  if(logins.has(loginKey(row.login))) return '账号或有效邀请已存在'
}

async function preview(cfg,pool,source,root,tenant,withArchives) {
  const {rows:[policy]}=await pool.query(`SELECT archive_mib,requested,instance,maintenance_id
    FROM runtime_policy CROSS JOIN scheduler_state`)
  if(policy.requested || policy.instance || policy.maintenance_id) throw Error('请先停止新平台并结束维护操作。')
  const rows=source.prepare(accounts).all(tenant)
  if(!rows.length) throw Error('旧快照中未找到该租户的账号。')
  const {rows:existing}=await pool.query(`SELECT public.login_key(login) AS key,legacy_id,legacy_tenant
    FROM employees WHERE public.login_key(login)=ANY($1) OR legacy_tenant=$2
    UNION ALL SELECT public.login_key(login),NULL,NULL FROM invitations
    WHERE public.login_key(login)=ANY($1) AND expires_at>clock_timestamp()`,
  [rows.filter(r=>validAccount(r.login)).map(r=>loginKey(r.login)),tenant])
  const logins=new Set(existing.map(r=>r.key))
  const ids=new Set(existing.filter(r=>r.legacy_tenant===tenant).map(r=>r.legacy_id))
  const {rows:grants}=await pool.query(`SELECT kind,resource,revision,title,enabled FROM resource_scopes
    WHERE scope_kind='all' ORDER BY kind,resource,revision`)
  const eligible=new Map()
  for(const row of rows) {
    row.error=blocked(row,logins,ids)
    if(row.error) continue
    row.initial=!isLegacyHash(row.password)
    eligible.set(row.id,row)
  }
  // Account migration must work without archive tables or home directories.
  // Bind the scope to the confirmation even if the entire archive is empty.
  const assets=withArchives?inspectAssets(source,root,tenant,eligible,policy.archive_mib):null
  const ready=rows.filter(r=>!r.error)
  const proof=derive(cfg.adminKey,'legacy',JSON.stringify([cfg.stack,tenant,withArchives,rows,assets && [...assets],grants]))
  // CLI output never contains credentials, document names or display names.
  const summary={proof,grants,withArchives,count:ready.length,initial:ready.filter(r=>r.initial).length,
    rows:rows.map(r=>({旧编号:r.id,状态:r.error??(r.initial?'首次改密':'保留原密码'),...(withArchives?{文件数:r.files,字节:r.size}:{})}))}
  return {ready,summary,assets}
}

function inspectAssets(source,root,tenant,eligible,quotaMiB) {
  for(const row of eligible.values()) {row.files=0;row.size=0}
  const hashes=new Map([...eligible.keys()].map(id=>[id,createHash('sha256')]))
  for(const item of legacyAssets(source,root,tenant,[...eligible.keys()])) {
    const row=eligible.get(item.owner)
    if(item.error) {row.error=item.error;continue}
    row.files++
    row.size+=item.bytes.length
    if(row.size>quotaMiB*1048576) row.error='个人归档超过配额'
    fingerprint(hashes.get(row.id),item)
  }
  return new Map([...eligible.values()].filter(r=>!r.error).map(row=>[row.id,hashes.get(row.id).digest('hex')]))
}

function fingerprint(hash,item) {
  const sha=digest(item.bytes)
  hash.update(JSON.stringify([item.owner,item.kind,item.source,item.name,sha]))
  return sha
}

async function apply(db,plan,tenant,source,root,initial,cfg,backupId) {
  const people=[],codes=[],owners=new Map()
  for(const row of plan.ready) {
    const code=row.initial?token():null
    if(code) codes.push({login:row.login,code})
    const id=randomUUID()
    owners.set(row.id,id)
    people.push({id,login:row.login,display:row.display===''?null:row.display,legacy_id:row.id,
      hash:row.initial?await hashPassword(initial):row.password,activation:code?digest(code):null})
  }
  await db.query(`WITH imported AS (
    INSERT INTO employees(id,login,display_name,legacy_tenant,legacy_id,password_hash,must_change_password,activation_hash)
    SELECT id,login,display,$1,legacy_id,hash,activation IS NOT NULL,activation
    FROM jsonb_to_recordset($2) AS person(id uuid,login text,display text,legacy_id text,hash text,activation text)
    RETURNING id
  ), homes AS (
    INSERT INTO workspaces(owner_id) SELECT id FROM imported RETURNING owner_id
  ) INSERT INTO activity(owner_id,kind,actor,outcome) SELECT owner_id,'legacy_imported','admin','success' FROM homes`,
  [tenant,JSON.stringify(people)])
  if(plan.assets) await transfer(db,source,root,tenant,owners,plan)
  if(!codes.length) return
  const path=join(cfg.state,'legacy-codes-'+backupId+'.json')
  writeFileSync(path,JSON.stringify(codes),{mode:0o600,flag:'wx',flush:true})
  return path
}

// Bound each PostgreSQL insert by payload size, without encoding file bytes
// in JSON. The whole batch commits only if the second read matches the preview.
async function transfer(db,source,root,tenant,owners,plan) {
  const revisions=new Map(),values=[],params=[]
  let size=0
  async function flush() {
    await db.query('INSERT INTO file_versions(owner_id,kind,name,source,revision,sha256,size_bytes,bytes) VALUES '+values.join(','),params)
    values.length=params.length=size=0
  }
  const hashes=new Map([...owners.keys()].map(id=>[id,createHash('sha256')]))
  for(const item of legacyAssets(source,root,tenant,[...owners.keys()])) {
    if(item.error) throw Error(item.error)
    const {owner,kind,name,bytes}=item
    if(values.length && (size+bytes.length>8*1024*1024 || values.length>=256)) await flush()
    const key=JSON.stringify([owner,kind,name])
    const revision=(revisions.get(key)??0)+1
    revisions.set(key,revision)
    const fields=[owners.get(owner),kind,name,item.source,revision,fingerprint(hashes.get(owner),item),bytes.length,bytes]
    values.push('('+fields.map(value=>'$'+params.push(value)).join(',')+')')
    size+=bytes.length
  }
  if(values.length) await flush()
  for(const [owner,hash] of hashes) {
    if(hash.digest('hex')!==plan.assets.get(owner)) throw Error('旧资料已变化，本次导入已回滚。')
  }
}
