import { activationURL,derive,digest,hashPassword,lockLogin,lockLogins,loginKey,token,transaction,
  validAccount,validLogin,validPassword } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { renameGrantDepartment } from './groups.mjs'

const check=(condition,message='请检查员工或部门信息。',status=400)=>{
  if(!condition)throw new HttpError(status,message)
}
const outdated='人员或授权已变化，请重新预览。'
function department(value) {
  check(typeof value==='string'&&value.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(value),'部门名称含无效字符。')
  const name=value.normalize('NFKC').trim().replace(/\s+/g,' ')
  check(name.length<=48,'部门名称不能超过 48 字。')
  return name
}

const audit=(db,kind,resource,owner=null,source=null)=>db.query(`INSERT INTO activity(kind,resource,owner_id,source,actor,outcome)
  VALUES($1,$2,$3,$4,'admin','success')`,[kind,resource,owner,source])

// Quoted fields can span lines and contain separators or escaped quotes.
// Validate the entire record before considering any account inside it.
function* importRecords(text) {
  const value=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  const first=value.split('\n').find(line=>line.trim())??''
  const separator=first.includes('\t')?'\t':','
  let start=1,line=1,record=[],field='',quoted=false,closed=false
  const invalid=()=>check(false,'第 '+start+' 行的引号格式不正确，请检查 CSV / TSV。')
  for(let i=0;i<=value.length;i++){
    const c=value[i]??'\n'
    if(quoted){
      if(c==='"'){
        if(value[i+1]==='"'){field+='"';i++}
        else{quoted=false;closed=true}
      }else{
        field+=c
        if(c==='\n')line++
      }
    }else if(c===separator||c==='\n'){
      record.push(field.trim())
      field=''
      closed=false
      if(c==='\n'){
        if(record.length!==1||record[0])yield {line:start,cells:record}
        record=[]
        start=++line
      }
    }else if(c==='"'){
      if(field.trim()||closed)invalid()
      quoted=true
      field=''
    }else if(closed){
      if(c!==' ')invalid()
    }else field+=c
  }
  if(quoted)invalid()
}

// Short account codes have historically been imported in lowercase. Keep the
// stored spelling of an email separate from its case-insensitive conflict key.
export const invitedLogin=value=>typeof value==='string'&&!value.includes('@')?value.toLowerCase():value

// Existing one/two-column imports are unchanged. An explicit third header
// prevents a forgotten password, e-mail or notes column from granting access.
export function parsePeople(text) {
  check(typeof text==='string'&&text.length<=64000,'请使用不超过 500 行的 UTF-8 文本。')
  const rows=[],seen=new Set()
  let first=true,withGroups=false
  for(const {line,cells} of importRecords(text)) {
    const login=invitedLogin(cells[0])
    const key=loginKey(login)
    const header=first&&['员工账号','账号','login'].includes(login)&&
      ['部门','所属部门','department'].includes(cells[1]?.toLowerCase())
    first=false
    if(header) {
      withGroups=cells.length===3&&['用户组','groups'].includes(cells[2].toLowerCase())
      check(cells.length===2||withGroups,'请使用「账号,部门」或「账号,部门,用户组」表头。')
      continue
    }
    let error='',name='',groups=[]
    try {
      name=department(cells[1]??'')
      if(withGroups&&cells[2]){
        check(!/[\x00-\x1f\x7f]/.test(cells[2])&&cells[2].isWellFormed(),'用户组名称含无效字符。')
        groups=cells[2].normalize('NFKC').split(';').map(value=>value.trim().replace(/\s+/g,' '))
        check(groups.every(n=>n&&n.length<=48),'请检查用户组名称及分隔符。')
        check(new Set(groups).size===groups.length,'同一行内用户组重复。')
      }
    }catch(e){error=e.message}
    if(cells.length>(withGroups?3:2))error=withGroups?'只接受账号、部门和用户组三列':'只接受账号和部门两列'
    else if(!validLogin(login))error='账号格式无效'
    else if(seen.has(key))error='文件内账号重复'
    if(!error)seen.add(key)
    rows.push({line,login,department:name,groups,error})
  }
  check(rows.length>0&&rows.length<=500,'请提供 1 至 500 行员工信息。')
  return rows
}

async function batch(cfg,db,{text,groupIds=[],proof}) {
  const rows=parsePeople(text)
  check(Array.isArray(groupIds)&&groupIds.length===new Set(groupIds).size&&
    groupIds.every(id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)),
    '请从已有用户组中选择本批次的预设。')
  const names=rows.filter(r=>!r.error).map(r=>loginKey(r.login))
  if(proof==null)await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
  else {
    await lockLogins(db,names)
    // Serialize only the confirmation, never the operator's review time.
    // A concurrent catalog update invalidates this preview instead of waiting.
    await db.query(`LOCK TABLE departments,user_groups,user_group_members,resource_grants,skill_reviews,
      data_views,mcp_services,mcp_tools,mcp_connections,model_providers,model_secrets
      IN SHARE ROW EXCLUSIVE MODE NOWAIT`)
  }
  const existing=await db.query(`SELECT public.login_key(login) AS key,'账号已存在' AS reason
      FROM employees WHERE public.login_key(login)=ANY($1::text[])
    UNION ALL SELECT public.login_key(login),'已有有效邀请' FROM invitations
      WHERE public.login_key(login)=ANY($1::text[]) AND expires_at>clock_timestamp()`,[names])
  const reasons=new Map(existing.rows.map(item=>[item.key,item.reason]))
  const labels=rows.filter(r=>!r.error).flatMap(r=>r.groups)
  const {rows:groups}=await db.query(`SELECT id,name,revision FROM user_groups
    WHERE id=ANY($1::uuid[]) OR name=ANY($2::text[]) ORDER BY id`,[groupIds,labels])
  const byId=new Map(groups.map(g=>[g.id,g])),byName=new Map(groups.map(g=>[g.name,g.id]))
  check(groupIds.every(id=>byId.has(id)),'预设用户组已失效，请关闭窗口并刷新后重新选择。',409)
  const common=groupIds.map(id=>byId.get(id).name)
  for(const r of rows) {
    if(r.error)continue
    const reason=reasons.get(loginKey(r.login))
    if(reason)r.error=reason
    else if(r.groups.some(name=>!byName.has(name)))r.error='用户组不存在，请先创建或核对名称。'
    else r.groups=[...new Set([...common,...r.groups])]
  }
  const ready=rows.filter(r=>!r.error)
  const usedIds=[...new Set(ready.flatMap(r=>r.groups.map(name=>byName.get(name))))]
  const depts=[...new Set(ready.map(r=>r.department).filter(Boolean))]
  const {rows:departments}=await db.query('SELECT name,grant_identity FROM departments WHERE name=ANY($1::text[]) ORDER BY name',[depts])
  const {rows:grants}=await db.query(`SELECT s.kind,s.resource,s.revision,s.title,s.source,s.scope_kind,s.scope_id,
      s.enabled,d.preferred_order FROM resource_scopes s
    LEFT JOIN model_scope_defaults d ON s.kind='model' AND s.scope_kind=d.scope_kind
      AND s.scope_id=d.scope_id AND s.resource=d.resource
    WHERE s.scope_kind='all' OR (s.scope_kind='department' AND s.scope_id=ANY($1::text[]))
      OR (s.scope_kind='group' AND s.scope_id=ANY($2::text[]))
    ORDER BY s.scope_kind,s.scope_id,s.kind,s.resource,s.revision`,[depts,usedIds])
  const signature=derive(cfg.adminKey,'employee-preview',JSON.stringify([rows,groupIds,groups,departments,grants]))
  if(proof==null)return {rows,proof:signature,count:ready.length,presets:common,grants:ready.length?grants:[]}
  check(proof===signature,outdated,409)
  check(ready.length,'没有可导入的员工。')
  const links=[],tickets=[]
  for(const {login,department:name,groups:presets} of ready) {
    const code=token()
    tickets.push({login,hash:digest(code),dept:name||null,presets:presets.map(label=>byName.get(label))})
    links.push({login,department:name,groups:presets,url:activationURL(cfg.origin,code,login)})
  }
  if(depts.length)await db.query('INSERT INTO departments(name) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING',[depts])
  // Only expired invitations may be replaced, including a previous spelling of the same email.
  const issued=await db.query(`WITH saved AS (
      INSERT INTO invitations(login,token_hash,expires_at,department,preset_groups)
      SELECT login,hash,clock_timestamp()+interval '24 hours',dept,presets
      FROM jsonb_to_recordset($1) AS batch(login text,hash text,dept text,presets uuid[])
      ON CONFLICT(public.login_key(login)) DO UPDATE SET login=EXCLUDED.login,token_hash=EXCLUDED.token_hash,
        department=EXCLUDED.department,expires_at=EXCLUDED.expires_at,preset_groups=EXCLUDED.preset_groups
      WHERE invitations.expires_at<=clock_timestamp() RETURNING login,department
    ) INSERT INTO activity(kind,resource,source,actor,outcome)
      SELECT 'invitation_issued',login,department,'admin','success' FROM saved`,[JSON.stringify(tickets)])
  check(issued.rowCount===ready.length,outdated,409)
  return {links}
}

async function changeDepartment(cfg,db,{name,previous,proof}) {
  const old=previous==null?'':department(previous)
  const next=department(name)
  check((!previous||old)&&old!==next,'请填写新的部门名称。')
  if(proof)await db.query('LOCK TABLE departments,employee_departments,invitations,resource_grants IN SHARE ROW EXCLUSIVE MODE')
  if(next)check(!(await db.query('SELECT 1 FROM departments WHERE name=$1',[next])).rowCount,'已有同名部门。',409)
  const identity=old?(await db.query('SELECT grant_identity FROM departments WHERE name=$1',[old])).rows[0]?.grant_identity:null
  check(!old||identity,outdated,409)
  const {rows:members}=await db.query(`SELECT login FROM employees e JOIN employee_departments d ON d.owner_id=e.id
    WHERE d.department=$1 UNION SELECT login FROM invitations WHERE department=$1 AND expires_at>clock_timestamp() ORDER BY login`,[old])
  const {rows:grants}=await db.query(`SELECT kind,resource,revision,preferred_order FROM resource_grants WHERE department=$1
    ORDER BY kind,resource,revision`,[old])
  const signature=derive(cfg.adminKey,'department-change',JSON.stringify([old,identity,next,members,grants]))
  if(proof==null)return {proof:signature,members:members.map(r=>r.login),permissions:grants.length}
  check(signature===proof,outdated,409)
  if(!old)await db.query('INSERT INTO departments(name) VALUES($1)',[next])
  else {
    await renameGrantDepartment(db,old,next||null)
    if(next){
      await db.query('UPDATE departments SET name=$2 WHERE name=$1',[old,next])
      await db.query('UPDATE employee_departments SET department=$2 WHERE department=$1',[old,next])
    } else {
      await db.query('DELETE FROM employee_departments WHERE department=$1',[old])
      await db.query('DELETE FROM departments WHERE name=$1',[old])
    }
  }
  await audit(db,'department_maintained',(old||'新增')+' → '+(next||'移除'))
  return {ok:true}
}

export async function managePeople(cfg,pool,body) {
  const {login,action}=body
  if(action==='password') {
    check(validAccount(login)&&validPassword(body.password),'请核对账号，密码需为 8 至 256 个字符。')
    const hash=await hashPassword(body.password)
    return transaction(pool,async db=>{
      await lockLogin(db,login)
      const {rows:[who]}=await db.query('UPDATE employees SET password_hash=$2,must_change_password=false,activation_hash=NULL WHERE login=$1 RETURNING id',[login,hash])
      check(who,'员工不存在。',404)
      await db.query('UPDATE login_sessions SET revoked_at=now() WHERE owner_id=$1 AND revoked_at IS NULL',[who.id])
      await db.query('DELETE FROM handoffs WHERE session_id IN (SELECT id FROM login_sessions WHERE owner_id=$1)',[who.id])
      await audit(db,'password_reset',null,who.id)
      return {ok:true}
    })
  }
  check(action==='import'||action==='department')
  try {
    return await transaction(pool,db=>action==='import'?batch(cfg,db,body):changeDepartment(cfg,db,body))
  } catch(e) {
    if(['23505','23503','40P01','40001','55P03'].includes(e.code))throw new HttpError(409,outdated)
    throw e
  }
}
