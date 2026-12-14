import { event, transaction, validLogin } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'

function check(value,message,status=400) {
  if (!value) throw new HttpError(status,message)
}

function departmentName(value) {
  check(typeof value==='string' && value.length<=48 && !/[\0-\x1f\x7f]/.test(value),'请填写 48 字以内的部门名称。')
  const name=value.normalize('NFKC').trim().replace(/\s+/gu,' ')
  check(name.length<=48 && name.isWellFormed(),'请检查部门名称。')
  return name
}

export async function setDepartment(pool,{login,department,previous}) {
  check(validLogin(login),'请选择员工账号。')
  const name=departmentName(department)
  return transaction(pool,async db=>{
    const {rows:[employee]}=await db.query('SELECT id FROM employees WHERE login=$1 FOR UPDATE',[login])
    check(employee,'员工账号不存在。',404)
    const {rows:[old]}=await db.query('SELECT department FROM employee_departments WHERE owner_id=$1',[employee.id])
    check((old?.department??null)===previous,'所属部门已更新，请刷新后再调整。',409)
    if ((old?.department??'')===name) return {ok:true}
    if (name) await db.query(`INSERT INTO employee_departments(owner_id,department) VALUES ($1,$2)
      ON CONFLICT(owner_id) DO UPDATE SET department=EXCLUDED.department`,[employee.id,name])
    else await db.query('DELETE FROM employee_departments WHERE owner_id=$1',[employee.id])
    await db.query(`INSERT INTO activity(owner_id,kind,resource) VALUES($1,'department_changed',$2)`,
      [employee.id,(old?.department??'未设置')+' → '+(name||'未设置')])
    return {ok:true}
  })
}

// Return only submitted metadata in the dashboard. Fetch the immutable body
// separately for the selected submission, never the author's current draft.
export async function publications(pool) {
  const {rows}=await pool.query(`SELECT r.id,r.name,r.revision,r.state,r.created_at,e.login,v.title,r.department,
    COALESCE(r.shared_name,'team-'||substr(r.name,4)) AS command,
    CASE WHEN r.audience IS NOT NULL THEN ARRAY(SELECT u.login FROM employees u
      WHERE u.id=ANY(r.audience) ORDER BY u.login) END AS audience
    FROM skill_reviews r JOIN skill_versions v USING(owner_id,name,revision)
    JOIN employees e ON e.id=r.owner_id WHERE r.state IN ('pending','approved')
    ORDER BY (r.state='pending') DESC,r.created_at DESC`)
  return rows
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
    const {rows:[item]}=await db.query(`SELECT r.*,e.enabled FROM skill_reviews r JOIN employees e ON e.id=r.owner_id
      WHERE r.id=$1 FOR UPDATE OF r`,[id])
    check(item && item.state===(decision==='revoke'?'approved':'pending'),stale,409)
    const state={approve:'approved',reject:'rejected',revoke:'revoked'}[decision]
    if (decision==='approve') {
      check(item.enabled,'提交人已停用。',409)
      let scope=null,department=null
      if (audience && typeof audience==='object' && !Array.isArray(audience)) {
        department=departmentName(audience.department)
        const found=await db.query(`SELECT 1 FROM employee_departments d JOIN employees e ON e.id=d.owner_id
          WHERE d.department=$1 AND e.enabled LIMIT 1 FOR SHARE OF d`,[department])
        check(found.rowCount,'该部门没有启用的账号，请刷新后重试。',409)
        // Empty explicit recipients also fail closed on an older gateway.
        scope=[]
      } else if (audience!=='all') {
        check(Array.isArray(audience) && audience.length && audience.every(validLogin),'请选择可使用此版本的员工。')
        const {rows}=await db.query('SELECT id FROM employees WHERE login=ANY($1::text[]) AND enabled FOR SHARE',[audience])
        check(rows.length===audience.length,'可用账号已变化，请重新选择。',409)
        scope=rows.map(r=>r.id)
      }
      const command='team-'+item.name.slice(3)
      await db.query(`UPDATE skill_reviews SET state='revoked',decided_at=now()
        WHERE owner_id=$1 AND name=$2 AND state='approved'`,[item.owner_id,item.name])
      try {
        await db.query(`UPDATE skill_reviews SET state='approved',shared_name=$2,audience=$3::uuid[],department=$4,
          decided_at=now() WHERE id=$1`,[id,command,scope,department])
      } catch (err) {
        if(err.code==='23505') throw new HttpError(409,'团队命令已被其他技能使用，请提交人换名后重新申请。')
        throw err
      }
    } else {
      await db.query('UPDATE skill_reviews SET state=$2,decided_at=now() WHERE id=$1',[id,state])
    }
    await event(db,item.owner_id,'skill_'+state)
    return {ok:true}
  })
}
