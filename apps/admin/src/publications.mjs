import { event, transaction, validLogin } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'

function check(value,message,status=400) {
  if (!value) throw new HttpError(status,message)
}

// Return only submitted metadata in the dashboard. Fetch the immutable body
// separately for the selected submission, never the author's current draft.
export async function publications(pool) {
  const {rows}=await pool.query(`SELECT r.id,r.name,r.revision,r.state,r.created_at,e.login,v.title,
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
      let scope=null
      if (audience!=='all') {
        check(Array.isArray(audience) && audience.length && audience.every(validLogin),'请选择可使用此版本的员工。')
        const {rows}=await db.query('SELECT id FROM employees WHERE login=ANY($1::text[]) AND enabled FOR SHARE',[audience])
        check(rows.length===audience.length,'可用账号已变化，请重新选择。',409)
        scope=rows.map(r=>r.id)
      }
      const command='team-'+item.name.slice(3)
      await db.query(`UPDATE skill_reviews SET state='revoked',decided_at=now()
        WHERE owner_id=$1 AND name=$2 AND state='approved'`,[item.owner_id,item.name])
      try {
        await db.query(`UPDATE skill_reviews SET state='approved',shared_name=$2,audience=$3::uuid[],
          decided_at=now() WHERE id=$1`,[id,command,scope])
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
