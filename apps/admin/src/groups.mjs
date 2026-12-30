import { derive,digest,transaction,validAccount,validToken } from '../../platform/src/shared.mjs'
import { monthStart } from '../../scheduler/src/usage.mjs'
import { personalState } from '../../scheduler/src/personal-models.mjs'
import { availableModels } from '../../platform/src/model-grants.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { official } from '../../../plugins/apps/release.js'

const stale='成员、授权或资源版本已变化。请刷新后重新核对。'
function check(value,message=stale,status=409) {
  if(!value) throw new HttpError(status,message)
}
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
const key=item=>JSON.stringify([item.kind,item.resource,item.revision])
const enterprise=item=>item.kind==='skill' && item.resource.startsWith('org-')
const groupName=value=>{
  check(typeof value==='string' && value.length<=48 && value.isWellFormed() &&
    !/[\u0000-\u001f\u007f]/.test(value),'请填写 48 字以内的用户组名称。',400)
  const name=value.normalize('NFKC').trim().replace(/\s+/gu,' ')
  check(name && name.length<=48,'请填写 48 字以内的用户组名称。',400)
  return name
}

export async function groupOptions(pool,id=null) {
  const {rows}=await pool.query(`SELECT g.id,g.name,g.revision,
    COALESCE(array_agg(e.login ORDER BY e.login) FILTER(WHERE e.id IS NOT NULL),'{}') AS members
    FROM user_groups g
    LEFT JOIN user_group_members m ON m.group_id=g.id LEFT JOIN employees e ON e.id=m.owner_id AND e.enabled
    WHERE $1::uuid IS NULL OR g.id=$1 GROUP BY g.id ORDER BY g.name`,[id])
  return rows.map(g=>({...g,count:g.members.length,proof:digest(JSON.stringify([g.id,g.revision,g.members]))}))
}

// Called in the same transaction as department maintenance. Old gateways
// still read the original approval, so never turn a department into "all".
export async function renameGrantDepartment(db,oldName,newName) {
  if(newName===null) {
    const {rows}=await db.query('DELETE FROM resource_grants WHERE department=$1 RETURNING kind,resource,revision',[oldName])
    if(rows.length) await auditResources(db,rows,false,'部门 · '+oldName,null)
  } else {
    await db.query('UPDATE resource_grants SET department=$2 WHERE department=$1',[oldName,newName])
  }
  await db.query(`UPDATE skill_reviews SET department=$2,audience=ARRAY[]::uuid[]
    WHERE state='approved' AND department=$1`,[oldName,newName])
}

// Only metadata is returned here. Admin snapshots never fetch private skill
// bodies, table rows, tool request parameters or service credentials.
async function inventory(db) {
  const {rows:groups}=await db.query(`SELECT g.id,g.name,g.revision,
    COALESCE(array_agg(e.login ORDER BY e.login) FILTER(WHERE e.id IS NOT NULL),'{}') AS members
    FROM user_groups g LEFT JOIN user_group_members m ON m.group_id=g.id
    LEFT JOIN employees e ON e.id=m.owner_id GROUP BY g.id ORDER BY g.name`)
  const {rows:people}=await db.query(`SELECT e.login,e.enabled,d.department FROM employees e
    LEFT JOIN employee_departments d ON d.owner_id=e.id ORDER BY e.login`)
  const {rows:departments}=await db.query('SELECT name,grant_identity FROM departments ORDER BY name')
  const {rows:catalog}=await db.query('SELECT * FROM resource_catalog ORDER BY kind,title,resource,revision DESC')
  const {rows:grants}=await db.query(`SELECT kind,resource,revision,scope_kind,scope_id,source
    FROM resource_scopes ORDER BY kind,resource,scope_kind,scope_id`)
  const {rows:defaults}=await db.query('SELECT * FROM model_scope_defaults ORDER BY scope_kind,scope_id')
  return {groups,people,departments,catalog,grants,defaults}
}

async function actual(db,logins) {
  return (await db.query(`SELECT e.login,g.kind,g.resource,g.revision,g.scope_kind,g.scope_id,g.source,g.title
    FROM effective_grants g JOIN employees e ON e.id=g.owner_id
    WHERE e.login=ANY($1::text[]) ORDER BY e.login,g.kind,g.resource,g.scope_kind,g.scope_id`,[logins])).rows
}

function subject(snapshot,scope,enabled) {
  const {kind,id=''}=scope??{}
  check(typeof id==='string','请选择授权对象。',400)
  if(kind==='person') {
    const person=snapshot.people.find(e=>e.login===id)
    check(person && (!enabled||person.enabled))
    return {kind,id,label:'员工 · '+id,members:[id]}
  }
  if(kind==='department') {
    const department=snapshot.departments.find(d=>d.name===id)
    check(department)
    return {kind,id,identity:department.grant_identity,label:'部门 · '+id,
      members:snapshot.people.filter(p=>p.department===id).map(p=>p.login)}
  }
  if(kind==='group') {
    const group=snapshot.groups.find(g=>g.id===id)
    check(group)
    return {kind,id,label:'用户组 · '+group.name,members:group.members,revision:group.revision}
  }
  check(kind==='all' && id==='','请选择授权对象。',400)
  return {kind,id,label:'全体员工',members:snapshot.people.map(p=>p.login)}
}

// A preference can point only at a model directly assigned to this
// particular scope. Removing the last grant clears the choice. A default
// change on its own is allowed and never creates a grant.
function preference(snapshot,scope,enabled,selected,input) {
  const scoped=g=>g.scope_kind===scope.kind&&g.scope_id===scope.id
  const before=snapshot.defaults.find(scoped)
  const models=selected.filter(r=>r.kind==='model')
  if(!models.length&&input.preferred===undefined)return null
  const owned=new Set(snapshot.grants.filter(g=>g.kind==='model'&&scoped(g)).map(g=>g.resource))
  for(const item of models) if(enabled)owned.add(item.resource);else owned.delete(item.resource)
  const available=snapshot.catalog.filter(r=>r.kind==='model'&&owned.has(r.resource)&&r.enabled)
  let preferred=input.preferred
  if(preferred===undefined) {
    if(before&&owned.has(before.resource))preferred=before.resource
    else if(available.length===1)preferred=available[0].resource
    else if(!available.length)preferred=null
  }
  const unchanged=before&&before.resource===preferred&&owned.has(preferred)
  check(unchanged || (preferred===null&&!available.length) || available.some(m=>m.resource===preferred),
    '请从该范围已授权或本次新增的可用模型中选择默认模型。',400)
  check(selected.length>0 || (!unchanged && preferred),'请选择资源或更改默认模型。',400)
  const label=snapshot.catalog.find(r=>r.kind==='model'&&r.resource===preferred)?.title
  return {before,preferred,label,changed:!unchanged,options:available.map(m=>[m.resource,m.title])}
}

async function savePreference(db,scope,choice,employeeId,groupId,department) {
  if(!choice?.changed)return
  const clause=`kind='model' AND scope_kind=$1 AND employee_id IS NOT DISTINCT FROM $2
    AND group_id IS NOT DISTINCT FROM $3 AND department IS NOT DISTINCT FROM $4`
  const args=[scope.kind,employeeId,groupId,department]
  await db.query('UPDATE resource_grants SET preferred_order=NULL WHERE '+clause+' AND preferred_order IS NOT NULL',args)
  if(choice.preferred) {
    const result=await db.query("UPDATE resource_grants SET preferred_order=nextval('model_choice_order') WHERE "+clause+
      ' AND resource=$5',[...args,choice.preferred])
    check(result.rowCount===1)
  }
  await log(db,'model_default',choice.preferred??'未指定',scope.label+(groupId?' · '+groupId:''),
    employeeId?scope.id:null)
}

function assignment(snapshot,input) {
  const {enabled,resources}=input
  check(typeof enabled==='boolean' && Array.isArray(resources) && resources.length<=256 &&
    (resources.length>0 || (enabled&&typeof input.preferred==='string')),
    '请选择 1 至 256 项资源。',400)
  const scope=subject(snapshot,input.scope,enabled)
  const catalog=new Map(snapshot.catalog.map(item=>[key(item),item]))
  const assigned=new Set(snapshot.grants.filter(g=>g.scope_kind===scope.kind && g.scope_id===scope.id).map(key))
  const selected=resources.map(value=>{
    check(value && typeof value.resource==='string' && Number.isInteger(value.revision),'请选择资源及版本。',400)
    const item=catalog.get(key(value))
    check(item && (!enabled||item.enabled) && (assigned.has(key(item))!==enabled ||
      (enabled && input.additionalGroups!==undefined && enterprise(item))))
    return item
  })
  check(new Set(selected.map(key)).size===selected.length,'不能重复选择同一资源。',400)
  const packages=selected.filter(enterprise)
  check(new Set(packages.map(p=>p.resource)).size===packages.length,'同一企业技能每次只能选择一个版本。',400)
  const unchanged=enabled?packages.filter(p=>assigned.has(key(p))):[]
  const changes=selected.filter(item=>!unchanged.includes(item))
  const replacements=enabled?snapshot.grants.filter(g=>g.scope_kind===scope.kind&&g.scope_id===scope.id&&
    enterprise(g)&&changes.some(p=>enterprise(p)&&p.resource===g.resource)):[]
  const choice=preference(snapshot,scope,enabled,selected,input)
  return {action:'assign',scope,enabled,resources:changes,unchanged,affected:scope.members,choice,replacements}
}

function membership(snapshot,input) {
  const {action,id,revision}=input
  const existing=action==='dissolve'||id!==undefined
  const current=existing?snapshot.groups.find(g=>g.id===id):null
  if(existing) check(uuid(id) && current && current.revision===revision)
  const removing=action==='dissolve'
  const name=removing?current.name:groupName(input.name)
  check(!snapshot.groups.some(g=>g.name===name && g.id!==id),'已有同名用户组，请换一个名称。')
  const requested=removing?[]:input.members
  check(Array.isArray(requested) && requested.every(validAccount) && requested.length===new Set(requested).size,
    '请选择不同的员工账号。',400)
  const before=new Set(current?.members),after=new Set(requested)
  const members=snapshot.people.filter(p=>after.has(p.login) && (p.enabled||before.has(p.login))).map(p=>p.login)
  check(after.size===members.length)
  const added=members.filter(login=>!before.has(login))
  const removed=[...before].filter(login=>!after.has(login))
  const renamed=current && current.name!==name
  check(!existing || removing || renamed || added.length || removed.length,'用户组未发生变化。',400)
  const assigned=new Set(snapshot.grants.filter(g=>g.scope_kind==='group' && g.scope_id===id).map(key))
  const resources=snapshot.catalog.filter(r=>assigned.has(key(r)))
  const scope={kind:'group',id,revision,label:'用户组 · '+(current?.name??name),members}
  const affected=renamed || removing?[...new Set([...before,...members])]:[...added,...removed]
  return {action,scope,name,added,removed,renamed,resources,affected}
}

// Re-evaluate the exact same impact at commit. Changes to a selected table,
// membership or another entitlement retaining access invalidate the preview.
async function preview(cfg,db,snapshot,plan,batch) {
  const {scope,resources,affected}=plan
  const people=new Map(snapshot.people.map(e=>[e.login,e]))
  const retained=new Map(),before=new Map()
  const identity=(item,login)=>(enterprise(item)?item.resource:key(item))+'/'+login
  if(resources.length && affected.length) {
    for(const row of await actual(db,affected)) {
      const id=identity(row,row.login)
      if(enterprise(row))before.set(id,Math.max(before.get(id)??0,row.revision))
      if(row.scope_kind===scope.kind && row.scope_id===scope.id) continue
      if(batch && row.scope_kind==='group' && batch.has(row.scope_id))continue
      if(!retained.has(id)) retained.set(id,[])
      retained.get(id).push(row)
    }
  }
  const removed=new Set(plan.removed),added=new Set(plan.added)
  const impacts=resources.map(item=>{
    const gain=[],lose=[],keep=[],inactive=[],versions=[]
    for(const login of affected) {
      const id=identity(item,login),others=retained.get(id)??[]
      const removing=plan.enabled===false || removed.has(login)
      if(!item.enabled || !people.get(login).enabled) inactive.push(login)
      else if(enterprise(item)) {
        const after=others.reduce((max,g)=>Math.max(max,g.revision),removing?0:item.revision)
        versions.push({login,before:before.get(id)??0,after,
          sources:others.map(g=>g.source+' 第 '+g.revision+' 版')})
      }
      else if(others.length) keep.push({login,sources:others.map(g=>g.source)})
      else if(removing) lose.push(login)
      else if(plan.enabled || added.has(login)) gain.push(login)
      else keep.push({login,sources:['用户组改名']})
    }
    if(item.kind==='app'&&official.get(item.resource)?.program)item={...item,cli:true}
    return {item,gain,lose,keep,inactive,versions}
  })
  const relevant=plan.choice||resources.some(r=>r.kind==='model')
  const modelSources=relevant?(await actual(db,affected)).filter(r=>r.kind==='model'):null
  const proof=derive(cfg.adminKey,'authorization-preview',JSON.stringify([
    plan,impacts,affected.map(login=>people.get(login)),modelSources,relevant?snapshot.defaults:null]))
  return {label:scope.label,affected,added:plan.added,removed:plan.removed,name:plan.name,renamed:!!plan.renamed,
    impacts,proof,choice:plan.choice,replacements:plan.replacements,unchanged:plan.unchanged}
}

function log(db,kind,resource,source,login=null) {
  return db.query(`INSERT INTO activity(owner_id,kind,resource,source,actor,outcome)
    VALUES((SELECT id FROM employees WHERE login=$1),$2,$3,$4,'admin','success')`,[login,kind,resource,source])
}

async function changeGroup(db,plan) {
  const {scope,action,name,added,removed,renamed}=plan
  let id=scope.id
  if(!id) {
    id=(await db.query('INSERT INTO user_groups(name) VALUES($1) RETURNING id',[name])).rows[0].id
    await log(db,'group_created',name,id)
  } else if(action==='dissolve') {
    check((await db.query('DELETE FROM user_groups WHERE id=$1 AND revision=$2',[id,scope.revision])).rowCount)
    await log(db,'group_dissolved',name,id)
    await auditResources(db,plan.resources,false,scope.label+' · '+id,null)
  } else {
    check((await db.query('UPDATE user_groups SET name=$3,revision=revision+1 WHERE id=$1 AND revision=$2',
      [id,scope.revision,name])).rowCount)
    if(renamed) await log(db,'group_renamed',scope.label+' → '+name,id)
  }
  if(added.length) await db.query(`INSERT INTO user_group_members(group_id,owner_id)
    SELECT $1,id FROM employees WHERE login=ANY($2::text[]) AND enabled`,[id,added])
  if(removed.length && action!=='dissolve') await db.query(`DELETE FROM user_group_members
    WHERE group_id=$1 AND owner_id IN (SELECT id FROM employees WHERE login=ANY($2::text[]))`,[id,removed])
  for(const [names,kind] of [[added,'group_joined'],[removed,'group_left']]) {
    if(names.length) await db.query(`INSERT INTO activity(owner_id,kind,resource,source,actor,outcome)
      SELECT id,$2,$3,$4,'admin','success' FROM employees WHERE login=ANY($1::text[])`,[names,kind,name,id])
  }
  return {ok:true,id}
}

const selected=`SELECT * FROM jsonb_to_recordset($1::jsonb) AS input(kind text,resource text,revision int)`
async function auditResources(db,resources,enabled,source,person) {
  await db.query(`WITH selected AS (`+selected+`)
    INSERT INTO activity(owner_id,kind,resource,source,actor,outcome)
    SELECT (SELECT id FROM employees WHERE login=$2),$3,kind||'/'||resource||'@'||revision,
      $4,'admin','success' FROM selected`,
  [JSON.stringify(resources),person,enabled?'resource_granted':'resource_revoked',source])
}

// Withdrawing a migrated source must also close that older path if the
// installation is ever rolled back. No group is flattened into direct grants.
async function narrowLegacyAudience(db,ids,scope,employeeId) {
  if(!ids.length) return
  if(scope.kind==='person') {
    await db.query(`UPDATE skill_reviews SET audience=array_remove(audience,$2::uuid)
      WHERE id=ANY($1::uuid[]) AND $2=ANY(audience)`,[ids,employeeId])
  } else if(scope.kind==='department') {
    await db.query(`UPDATE skill_reviews SET department=NULL,audience=ARRAY[]::uuid[]
      WHERE id=ANY($1::uuid[]) AND department=$2`,[ids,scope.id])
  } else if(scope.kind==='all') {
    await db.query(`UPDATE skill_reviews SET audience=ARRAY[]::uuid[]
      WHERE id=ANY($1::uuid[]) AND audience IS NULL`,[ids])
  }
}

async function changeGrants(db,{scope,enabled,resources,choice,replacements}) {
  const person=scope.kind==='person'?scope.id:null
  const employeeId=person?(await db.query('SELECT id FROM employees WHERE login=$1',[person])).rows[0].id:null
  const groupId=scope.kind==='group'?scope.id:null
  const department=scope.kind==='department'?scope.id:null
  const direct=resources.filter(item=>employeeId && item.kind==='data')
  const rest=resources.filter(item=>!employeeId || item.kind!=='data')
  for(const old of replacements) {
    const next=resources.find(r=>enterprise(r)&&r.resource===old.resource)
    const removed=await db.query(`DELETE FROM resource_grants WHERE kind='skill' AND resource=$1 AND revision=$2
      AND scope_kind=$3 AND employee_id IS NOT DISTINCT FROM $4 AND group_id IS NOT DISTINCT FROM $5
      AND department IS NOT DISTINCT FROM $6`,[old.resource,old.revision,scope.kind,employeeId,groupId,department])
    check(removed.rowCount===1)
    await log(db,next.revision<old.revision?'enterprise_rollback':'enterprise_update',
      old.resource+'@'+old.revision+' → '+next.revision,scope.label+(groupId?' · '+groupId:''),person)
  }
  if(direct.length) {
    const result=await db.query(`WITH selected AS (`+selected+`) `+(enabled?
      `INSERT INTO data_grants(owner_id,name,revision) SELECT $2,resource,revision FROM selected ON CONFLICT DO NOTHING`:
      `DELETE FROM data_grants g USING selected s WHERE g.owner_id=$2 AND g.name=s.resource AND g.revision=s.revision`),
    [JSON.stringify(direct),employeeId])
    check(result.rowCount===direct.length)
  }
  if(rest.length) {
    const result=await db.query(`WITH selected AS (`+selected+`) `+(enabled?
      `INSERT INTO resource_grants(kind,resource,revision,scope_kind,employee_id,group_id,department)
        SELECT kind,resource,revision,$2,$3,$4,$5 FROM selected ON CONFLICT DO NOTHING`:
      `DELETE FROM resource_grants g USING selected s WHERE g.kind=s.kind AND g.resource=s.resource
        AND g.revision=s.revision AND g.scope_kind=$2 AND g.employee_id IS NOT DISTINCT FROM $3
        AND g.group_id IS NOT DISTINCT FROM $4 AND g.department IS NOT DISTINCT FROM $5`),
    [JSON.stringify(rest),scope.kind,employeeId,groupId,department])
    check(result.rowCount===rest.length)
    if(!enabled) await narrowLegacyAudience(db,rest.filter(r=>r.kind==='skill'&&!enterprise(r)).map(r=>r.resource),scope,employeeId)
  }
  await savePreference(db,scope,choice,employeeId,groupId,department)
  await auditResources(db,resources,enabled,scope.label+(groupId?' · '+groupId:''),person)
  return {ok:true}
}

export async function manageGroups(cfg,pool,input) {
  check(input && ['list','person','save','dissolve','assign'].includes(input.action),'无效的授权操作。',400)
  const {action,proof}=input
  try {
    return await transaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      if(action==='person') {
        check(validAccount(input.login),'请选择员工。',400)
        const {rows:[person]}=await db.query(`SELECT e.id,e.enabled,w.id AS workspace,w.volume_id,w.state,w.pending_at IS NOT NULL AS draining,
          d.department,coalesce(policy.paused,false) AS paused,coalesce(policy.models,'all') AS models,
          coalesce((SELECT sum(input_tokens+cached_tokens+output_tokens)::text FROM model_usage u
            WHERE u.owner_id=e.id AND u.started_at>=`+monthStart+`),'0') AS tokens,ARRAY(
          SELECT g.name FROM user_group_members m JOIN user_groups g ON g.id=m.group_id
          WHERE m.owner_id=e.id ORDER BY g.name) AS groups
          FROM employees e LEFT JOIN employee_departments d ON e.id=d.owner_id
          LEFT JOIN workspaces w ON e.id=w.owner_id LEFT JOIN model_policy policy ON e.id=policy.owner_id
          WHERE e.login=$1`,[input.login])
        check(person)
        const {preferred,source}=await availableModels(db,person.id)
        const {id,workspace,volume_id,tokens,...employee}=person
        const hostSource=person.enabled&&cfg.state&&workspace?
          (await personalState(cfg,{id:workspace,owner_id:id,volume_id})).hostSource:null
        return {...employee,hostSource,tokens:Number(tokens),preferred,defaultSource:source,grants:await actual(db,[input.login])}
      }
      // A confirmed preview spans multiple independently editable catalogs.
      // Serialize the brief, batched metadata change only. Do not wait for a
      // writer, hold locks during user input, or block discovery and reads.
      if(proof!=null && action!=='list') {
        check(validToken(proof))
        await db.query(`LOCK TABLE employees,employee_departments,departments,user_groups,user_group_members,
          skill_reviews,enterprise_skills,data_views,data_grants,mcp_services,mcp_tools,mcp_connections,model_providers,model_secrets,managed_apps,resource_grants
          IN SHARE ROW EXCLUSIVE MODE NOWAIT`)
      }
      const snapshot=await inventory(db)
      if(action==='list') return {...snapshot,departments:snapshot.departments.map(d=>d.name)}
      const plan=action==='assign'?assignment(snapshot,input):membership(snapshot,input)
      if(input.additionalGroups!==undefined) {
        const ids=input.additionalGroups
        check(action==='assign'&&plan.scope.kind==='group'&&plan.enabled&&input.resources.length&&
          plan.resources.every(enterprise)&&input.preferred===undefined&&Array.isArray(ids)&&ids.length>0&&
          ids.length<=snapshot.groups.length&&new Set([plan.scope.id,...ids]).size===ids.length+1,
          '批量下发请选择不同的用户组和企业技能。',400)
        const plans=[plan,...ids.map(id=>assignment(snapshot,{...input,scope:{kind:'group',id}}))]
        const batch=new Set(plans.map(part=>part.scope.id))
        const previews=[]
        for(const part of plans)previews.push(await preview(cfg,db,snapshot,part,batch))
        const signature=derive(cfg.adminKey,'group-package-grants',JSON.stringify(previews.map(p=>p.proof)))
        if(proof==null)return {previews,proof:signature}
        check(proof===signature)
        for(const part of plans)if(part.resources.length)await changeGrants(db,part)
        return {ok:true}
      }
      const result=await preview(cfg,db,snapshot,plan)
      if(proof==null) return result
      check(typeof proof==='string' && proof===result.proof)
      return action==='assign'?changeGrants(db,plan):changeGroup(db,plan)
    })
  } catch(error) {
    if(['23503','23505','40001','40P01','55P03'].includes(error.code)) throw new HttpError(409,stale)
    throw error
  }
}
