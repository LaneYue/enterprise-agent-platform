import { transaction, validAccount } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { groupOptions } from './groups.mjs'

function check(value,message,status=400) {
  if (!value) throw new HttpError(status,message)
}

function departmentName(value) {
  check(typeof value==='string' && value.length<=48 && !/[\0-\x1f\x7f]/.test(value),'请填写 48 字以内的部门名称。')
  const name=value.normalize('NFKC').trim().replace(/\s+/gu,' ')
  check(name.length<=48 && name.isWellFormed(),'请检查部门名称。')
  return name
}

export async function setDepartment(pool,{login,department,previous,previousIdentity=null,departmentIdentity=null}) {
  check(validAccount(login),'请选择员工账号。')
  const name=departmentName(department)
  const stale='所属部门或目标部门已变化，请刷新后重新核对。'
  return transaction(pool,async db=>{
    // Prevent a rename or deletion between the identity checks and
    // the write. Independent employee transfers can still run in parallel.
    await db.query('LOCK TABLE departments,employee_departments IN ROW EXCLUSIVE MODE')
    const {rows:[employee]}=await db.query('SELECT id FROM employees WHERE login=$1 FOR UPDATE',[login])
    check(employee,'员工账号不存在。',404)
    const {rows:[old]}=await db.query(`SELECT d.department,t.grant_identity FROM employee_departments d
      JOIN departments t ON t.name=d.department WHERE d.owner_id=$1`,[employee.id])
    check((old?.department??null)===previous && (old?.grant_identity??null)===previousIdentity,stale,409)
    if ((old?.department??'')===name) return {ok:true}
    if (name) {
      // A typed new name must still be unused. Never join another operator's
      // newly created department or recreate a renamed one from a stale form.
      if(departmentIdentity===null) {
        const created=await db.query('INSERT INTO departments(name) VALUES ($1) ON CONFLICT DO NOTHING',[name])
        check(created.rowCount,stale,409)
      } else {
        const {rows:[target]}=await db.query('SELECT grant_identity FROM departments WHERE name=$1 FOR SHARE',[name])
        check(target && target.grant_identity===departmentIdentity,stale,409)
      }
      await db.query(`INSERT INTO employee_departments(owner_id,department) VALUES ($1,$2)
        ON CONFLICT(owner_id) DO UPDATE SET department=EXCLUDED.department`,[employee.id,name])
    } else await db.query('DELETE FROM employee_departments WHERE owner_id=$1',[employee.id])
    await db.query(`INSERT INTO activity(owner_id,kind,resource,actor,outcome) VALUES($1,'department_changed',$2,'admin','success')`,
      [employee.id,(old?.department??'未设置')+' → '+(name||'未设置')])
    return {ok:true}
  })
}

// Return only submitted metadata in the dashboard. Fetch the immutable body
// separately for the selected submission, never the author's current draft.
export async function publications(pool) {
  const {rows}=await pool.query(`SELECT r.id,r.name,r.revision,r.state,r.created_at,e.login,v.title,
    COALESCE(r.shared_name,'team-'||substr(r.name,4)) AS command,
    sc.department,sc.audience,sc.labels,
    (SELECT count(DISTINCT g.owner_id)::int FROM effective_grants g
      WHERE g.kind='skill' AND g.resource=r.id::text AND g.revision=r.revision) AS "enabledCount"
    FROM skill_reviews r JOIN skill_versions v USING(owner_id,name,revision)
    JOIN employees e ON e.id=r.owner_id
    LEFT JOIN LATERAL (
      SELECT min(scope_id) FILTER(WHERE scope_kind='department') AS department,
        array_agg(scope_id ORDER BY scope_id) FILTER(WHERE scope_kind='person') AS audience,
        array_agg(source ORDER BY source) FILTER(WHERE scope_kind<>'person') AS labels
      FROM resource_scopes WHERE kind='skill' AND resource=r.id::text AND revision=r.revision
    ) sc ON true
    WHERE r.state IN ('pending','approved')
    ORDER BY (r.state='pending') DESC,r.created_at DESC`)
  return rows.map(({labels,...row})=>{
    const names=labels??[]
    if(row.audience) names.push('指定员工 '+row.audience.length+' 人')
    return {...row,scopeLabel:names.join('、')||'暂未分配'}
  })
}

export async function review(pool,{id,decision,audience}) {
  check(typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) &&
    ['preview','approve','reject','revoke'].includes(decision),'请选择有效的发布申请。')
  const stale='申请已处理或已撤回。请刷新后重试。'
  if (decision==='preview') {
    const {rows:[item]}=await pool.query(`SELECT v.title,v.description,v.content,v.revision FROM skill_reviews r
      JOIN skill_versions v USING(owner_id,name,revision) WHERE r.id=$1 AND r.state IN ('pending','approved')`,[id])
    check(item,stale,409)
    return item
  }
  return transaction(pool,async db=>{
    const {rows:[item]}=await db.query('SELECT * FROM skill_reviews WHERE id=$1 FOR UPDATE',[id])
    check(item && item.state===(decision==='revoke'?'approved':'pending'),stale,409)
    if(decision==='approve') {
      // The request lock can wait. Read the submitter in a new statement
      // and hold their activation state through this approval only.
      const owner=await db.query('SELECT 1 FROM employees WHERE id=$1 AND enabled FOR SHARE',[item.owner_id])
      check(owner.rowCount,'提交人已停用。',409)
    }
    if(decision!=='reject') {
      // Department maintenance locks grants before updating old approvals.
      // Never wait in the opposite order while holding the approval row.
      await db.query('LOCK TABLE resource_grants IN ROW EXCLUSIVE MODE NOWAIT')
    }
    const state={approve:'approved',reject:'rejected',revoke:'revoked'}[decision]
    let source=null
    if (decision==='approve') {
      let scope=null,department=null,group=null
      if (audience && typeof audience==='object' && Object.hasOwn(audience,'groupId')) {
        group=audience.groupId
        check(typeof group==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(group) &&
          !Object.hasOwn(audience,'department'),'请选择有效的用户组。')
        // Group membership and employee activation are independently editable.
        // Revalidate both under a short lock before recording the approval.
        await db.query('LOCK TABLE employees,user_groups,user_group_members IN SHARE MODE NOWAIT')
        const [record]=await groupOptions(db,group)
        check(record && audience.groupRevision===record.revision && audience.groupProof===record.proof,
          '用户组已变化，请刷新后重试。',409)
        scope=[]
        source='用户组 · '+record.name+' · '+group
      } else if (audience && typeof audience==='object' && !Array.isArray(audience)) {
        department=departmentName(audience.department)
        const {rows:[record]}=await db.query(`SELECT t.grant_identity FROM departments t
          JOIN employee_departments d ON d.department=t.name JOIN employees e ON e.id=d.owner_id
          WHERE t.name=$1 AND e.enabled LIMIT 1 FOR SHARE OF t,e,d NOWAIT`,[department])
        check(record && record.grant_identity===audience.departmentIdentity,
          '部门已变化或没有启用的账号，请刷新后重新确认。',409)
        // Empty explicit recipients also fail closed on an older gateway.
        scope=[]
        source='部门 · '+department
      } else if (audience!=='all') {
        check(Array.isArray(audience) && audience.length && audience.every(validAccount),'请选择可使用此版本的员工。')
        const {rows}=await db.query('SELECT id FROM employees WHERE login=ANY($1::text[]) AND enabled FOR SHARE',[audience])
        check(rows.length===audience.length,'可用账号已变化，请重新选择。',409)
        scope=rows.map(r=>r.id)
        source='指定员工 · '+audience.join('、')
      } else source='全体员工'
      const command='team-'+item.name.slice(3)
      // The state transition archives each previous source and retires its grants.
      await db.query(`UPDATE skill_reviews SET state='revoked',decided_at=now()
        WHERE owner_id=$1 AND name=$2 AND state='approved'`,
      [item.owner_id,item.name])
      try {
        await db.query(`UPDATE skill_reviews SET state='approved',shared_name=$2,audience=$3::uuid[],department=$4,
          scope_managed=true,decided_at=now() WHERE id=$1`,[id,command,scope,department])
      } catch (err) {
        if(err.code==='23505') throw new HttpError(409,'团队命令已被其他技能使用，请提交人换名后重新申请。')
        throw err
      }
      if(scope?.length) await db.query(`INSERT INTO resource_grants(kind,resource,revision,scope_kind,employee_id)
        SELECT 'skill',$1,$2,'person',unnest($3::uuid[])`,[id,item.revision,scope])
      else await db.query(`INSERT INTO resource_grants(kind,resource,revision,scope_kind,group_id,department)
        VALUES('skill',$1,$2,$3,$4,$5)`,[id,item.revision,group?'group':department?'department':'all',group,department])
      // Keep the initial audience searchable by recipient, just like later
      // assignments made in the group console.
      await db.query(`INSERT INTO activity(owner_id,actor,kind,resource,source,outcome)
        SELECT e.id,'admin','resource_granted','skill/'||s.resource||'@'||s.revision,
          s.source||CASE WHEN s.scope_kind='group' THEN ' · '||s.scope_id ELSE '' END,'success'
        FROM resource_scopes s LEFT JOIN employees e ON s.scope_kind='person' AND s.scope_id=e.login
        WHERE s.kind='skill' AND s.resource=$1 AND s.revision=$2`,[id,item.revision])
    } else {
      await db.query('UPDATE skill_reviews SET state=$2,decided_at=now() WHERE id=$1',[id,state])
    }
    await db.query(`INSERT INTO activity(owner_id,kind,resource,actor,source,outcome)
      VALUES($1,$2,$3,'admin',$4,'success')`,[item.owner_id,'skill_'+state,'skill/'+id+'@'+item.revision,source])
    return {ok:true}
  }).catch(error=>{
    if(['55P03','40P01','40001'].includes(error.code)) throw new HttpError(409,'员工或授权范围正在变更，请刷新后重试。')
    throw error
  })
}
