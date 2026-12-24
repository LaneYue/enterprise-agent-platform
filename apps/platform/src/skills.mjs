import { builtins, parseSkill, validateName, field } from '../../../skills/definitions.mjs'
import { availableData } from '../../../mcp/database/views.mjs'
import { availableMcp } from '../../../mcp/gateway/catalog.mjs'
import { event, transaction } from './shared.mjs'
import { HttpError } from './store.mjs'
import { target } from './gateway.mjs'

const check=(value,message,status=400)=>{ if (!value) throw new HttpError(status,message) }

// The gateway authenticates the request before dispatch. Recheck workspace
// identity in the same query that discloses the current revision or body.
const actor=row=>[row.owner_id,row.id,row.generation]
const active=`EXISTS(SELECT 1 FROM workspaces w JOIN employees e ON e.id=w.owner_id
  WHERE w.owner_id=$1 AND w.id=$2 AND w.generation=$3 AND e.enabled AND w.state='ready')`
const ownSQL=`SELECT v.name,v.revision,v.title,v.description,v.content,p.enabled,p.updated_at,'personal' AS source,
  pending.revision AS pending,pending.id AS "requestId",
  (SELECT revision FROM skill_reviews sr WHERE sr.owner_id=p.owner_id AND sr.name=p.name AND sr.state='approved') AS published,
  (SELECT state FROM skill_reviews sr WHERE sr.owner_id=p.owner_id AND sr.name=p.name AND sr.revision=p.revision
   ORDER BY sr.created_at DESC LIMIT 1) AS review
  FROM personal_skills p JOIN skill_versions v USING(owner_id,name,revision)
  LEFT JOIN skill_reviews pending ON pending.owner_id=p.owner_id AND pending.name=p.name AND pending.state='pending'
  WHERE p.owner_id=$1 AND NOT p.deleted AND `+active
const visiblePublication=`r.state='approved' AND EXISTS(
  SELECT 1 FROM effective_grants g WHERE g.owner_id=$1 AND g.kind='skill'
  AND g.resource=r.id::text AND g.revision=r.revision) AND `+active
const sharedSQL=`SELECT r.shared_name AS name,r.revision,v.title,v.description,v.content,true AS enabled,
  (SELECT min(g.scope_id) FROM effective_grants g WHERE g.owner_id=$1 AND g.kind='skill'
    AND g.resource=r.id::text AND g.scope_kind='department') AS category,
  'team' AS source,r.id AS publication FROM skill_reviews r JOIN skill_versions v USING(owner_id,name,revision)
  WHERE `+visiblePublication

// A command has one effective version even when several groups grant it.
const enterpriseSQL=` FROM enterprise_skills p WHERE p.revision=(
  SELECT max(g.revision) FROM effective_grants g WHERE g.owner_id=$1 AND g.kind='skill' AND g.resource=p.name)
  AND `+active
const enterpriseFields=`p.name,p.revision,p.title,p.description,p.content,true AS enabled,
  '企业技能库' AS category,'team' AS source,p.name AS publication`

export async function library(pool,row,history) {
  if(history!==null && history!==undefined) {
    validateName(history)
    const {rows}=await pool.query(`SELECT revision,title,description,content,created_at FROM skill_versions
      WHERE owner_id=$1 AND name=$4 AND `+active+' ORDER BY revision DESC LIMIT 50',[...actor(row),history])
    check(rows.length,'找不到这项技能。',404)
    return {history:rows}
  }
  const [own,team,packages,sources]=await Promise.all([pool.query(ownSQL+' ORDER BY p.updated_at DESC',actor(row)),
    pool.query(sharedSQL+' ORDER BY r.shared_name',actor(row)),
    pool.query('SELECT '+enterpriseFields+enterpriseSQL+' ORDER BY p.name',actor(row)),availableData(pool,row)])
  return {skills:[...builtins,...team.rows,...packages.rows,...own.rows],sources}
}

// The personal volume is visible only to this employee's DSH. Check the
// command there before creating/re-enabling a database-backed definition.
// This is a catalog lookup and must not open a new conversation.
export async function personalNameTaken(gateway,row,name,sessionId) {
  const connection=await gateway.connect(row)
  const origin='http://'+target(connection.address)
  const reply=await fetch(origin+'/workthink/skill-packages',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{origin,cookie:connection.cookie,'content-type':'application/json',
      'x-workthink-package':'1','x-workthink-name-check':'1'},
    body:JSON.stringify({action:'list',name,sessionId}),
  })
  if(!reply.ok) {
    await reply.body?.cancel()
    // Before package support there was no such endpoint.
    if(reply.status===404) return false
    throw new HttpError(reply.status===403?403:503,'无法核对个人技能包，请刷新工作区后重试。')
  }
  const result=await reply.json()
  if(typeof result.occupied==='boolean') return result.occupied
  // An earlier packages image can still return its authenticated list.
  check(Array.isArray(result.packages),'暂时无法核对个人技能包。',503)
  return result.packages.some(item=>item.name===name)
}

export async function modifySkill(pool,row,input,occupied) {
  const {action}=input
  check(!['owner','owner_id','workspace','audience','department','state','source','shared_name','publication'].some(k=>Object.hasOwn(input,k)),
    '技能归属由登录身份确定。')
  check(['save','toggle','delete','restore','share','cancel'].includes(action),'不支持的技能操作。')
  const data=action==='save' && input.markdown!==undefined ? parseSkill(input.markdown):input
  const name=data.name
  validateName(name)
  const revision=input.revision??0
  check(Number.isSafeInteger(revision) && revision>=0,'版本号无效。')
  if(occupied&&((action==='save'&&revision===0)||(action==='toggle'&&input.enabled===true))) {
    check(!await occupied(name,input.sessionId),'已有同名个人技能包。请更换命令名，或先在对话中重命名该包。',409)
  }
  await transaction(pool,async db=>{
    const owner=row.owner_id
    const live=await db.query(`SELECT w.id FROM workspaces w JOIN employees e ON e.id=w.owner_id WHERE w.id=$1
      AND w.owner_id=$2 AND w.generation=$3 AND e.enabled AND w.state='ready' FOR UPDATE OF w`,[row.id,owner,row.generation])
    check(live.rowCount,'工作区已变更，请重新进入。',409)
    const {rows:[prior]}=await db.query('SELECT * FROM personal_skills WHERE owner_id=$1 AND name=$2 FOR UPDATE',[owner,name])
    const exists=prior && !prior.deleted
    check((exists?prior.revision:0)===revision,'已有同名技能或版本已更新。请刷新后重试。',409)
    if(action!=='save') check(exists,'找不到这项技能。',404)
    if(action==='save'||action==='restore') {
      let value=data
      if(action==='restore') {
        check(Number.isInteger(input.version) && input.version>0,'请选择历史版本。')
        value=(await db.query('SELECT * FROM skill_versions WHERE owner_id=$1 AND name=$2 AND revision=$3',
          [owner,name,input.version])).rows[0]
        check(value,'历史版本不存在。',404)
      }
      const title=field(value.title??name,50,'标题')
      const description=field(value.description,300,'说明')
      const content=field(value.content,12000,'技能内容',true)
      if(!exists){
        const {rows:[counts]}=await db.query('SELECT count(*)::int AS n FROM personal_skills WHERE owner_id=$1 AND NOT deleted',[owner])
        check(counts.n<100,'个人技能数量已达 100 项，请先整理。')
      }
      const next=(prior?.revision??0)+1
      await db.query(`INSERT INTO personal_skills(owner_id,name,revision) VALUES ($1,$2,$3)
        ON CONFLICT(owner_id,name) DO UPDATE SET revision=$3,enabled=personal_skills.deleted OR personal_skills.enabled,
        deleted=false,updated_at=now()`,[owner,name,next])
      await db.query('INSERT INTO skill_versions(owner_id,name,revision,title,description,content) VALUES($1,$2,$3,$4,$5,$6)',
        [owner,name,next,title,description,content])
    } else if (action==='share') {
      check(prior.enabled,'请先启用技能。')
      const added=await db.query(`INSERT INTO skill_reviews(owner_id,name,revision)
        SELECT $1::uuid,$2::text,$3::integer WHERE NOT EXISTS(SELECT 1 FROM skill_reviews WHERE owner_id=$1 AND name=$2
          AND revision=$3 AND state='approved') ON CONFLICT DO NOTHING`,[owner,name,revision])
      check(added.rowCount,'已有待审核申请或当前版本已发布。',409)
    } else {
      const stale='审核申请已变化，请刷新后重试。'
      if(action==='cancel'||(action==='delete' && input.requestId!=null)) {
        const id=input.requestId
        check(typeof id==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),stale,409)
        const result=await db.query('SELECT withdraw_skill_request($1,$2,$3) AS changed',[owner,name,id])
        check(result.rows[0].changed,stale,409)
      } else if(action==='delete') {
        const pending=await db.query("SELECT 1 FROM skill_reviews WHERE owner_id=$1 AND name=$2 AND state='pending'",[owner,name])
        check(!pending.rowCount,stale,409)
      }
      if(action!=='cancel') {
        check(action==='delete'||typeof input.enabled==='boolean','请选择启用状态。')
        await db.query(`UPDATE personal_skills SET deleted=$3,enabled=$4,updated_at=now()
          WHERE owner_id=$1 AND name=$2`,[owner,name,action==='delete',action==='toggle' && input.enabled])
      }
    }
    await event(db,owner,'skill_'+action,row.generation)
  })
  return {ok:true,name}
}

// The private listener authenticates the container independently. A skill is
// a set of instructions, never an authority to access a tool or employee.
export async function agentSkills(pool,row,name) {
  if (name!==undefined) {
    if(typeof name==='string' && name.startsWith('org-')) {
      const [command,version,...rest]=name.split('@')
      check(!rest.length && /^[1-9]\d{0,9}$/.test(version) && Number(version)<=2147483647,'技能版本不可用。',404)
      const {rows:[skill]}=await pool.query('SELECT '+enterpriseFields+',p.files,p.digest'+enterpriseSQL+
        ' AND p.name=$4 AND p.revision=$5',[...actor(row),command,Number(version)])
      check(skill,'技能已撤销或版本已变更。',404)
      return {skill}
    }
    check(typeof name==='string' && /^(?:team|my)-[a-z0-9-]{1,60}$/.test(name),'技能不可用。',404)
    const sql=name.startsWith('my-')?ownSQL+' AND p.enabled AND p.name=$4':sharedSQL+' AND r.shared_name=$4'
    const {rows:[skill]}=await pool.query(sql,[...actor(row),name])
    check(skill,'技能已停用。',404)
    return {skill}
  }
  const {rows}=await pool.query(`SELECT name,description,revision,source,publication FROM (
    SELECT v.name,v.description,p.revision,'personal' AS source,NULL::text AS publication
    FROM personal_skills p JOIN skill_versions v USING(owner_id,name,revision)
    WHERE p.owner_id=$1 AND p.enabled AND NOT p.deleted AND `+active+`
    UNION ALL
    SELECT r.shared_name,v.description,r.revision,'team',r.id::text FROM skill_reviews r
      JOIN skill_versions v USING(owner_id,name,revision)
      WHERE `+visiblePublication+`
    UNION ALL
    SELECT p.name,p.description,p.revision,'team',p.name`+enterpriseSQL+`
  ) AS catalog ORDER BY name`,actor(row))
  const [data,tools]=await Promise.all([availableData(pool,row),availableMcp(pool,row)])
  return {skills:rows,data:[...data,...tools].map(view=>view.name+'@'+view.revision)}
}
