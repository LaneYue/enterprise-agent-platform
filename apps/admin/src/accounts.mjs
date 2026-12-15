import { derive,digest,hashPassword,lockLogin,token,transaction,validLogin,validPassword } from '../../platform/src/shared.mjs'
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

// Two columns copied from a spreadsheet, or a UTF-8 CSV/TSV. No password
// column: each employee sets their own password via their one-use invitation.
export function parsePeople(text) {
  check(typeof text==='string'&&text.length<=64000,'请使用不超过 500 行的 UTF-8 文本。')
  const rows=[],seen=new Set()
  for(const {line,cells} of importRecords(text)) {
    const login=cells[0].toLowerCase()
    if(!rows.length&&['员工账号','账号','login'].includes(login)&&
       ['部门','所属部门','department'].includes(cells[1])&&cells.length===2)continue
    let error='',name=''
    try {name=department(cells[1]??'')} catch(e){error=e.message}
    if(cells.length>2)error='只接受账号和部门两列'
    else if(!validLogin(login))error='账号格式无效'
    else if(seen.has(login))error='文件内账号重复'
    if(!error)seen.add(login)
    rows.push({line,login:login.slice(0,64),department:name,error})
  }
  check(rows.length>0&&rows.length<=500,'请提供 1 至 500 行员工信息。')
  return rows
}

async function batch(cfg,db,{text,proof}) {
  const rows=parsePeople(text)
  const names=rows.filter(r=>!r.error).map(r=>r.login).sort()
  if(proof)for(const name of names)await lockLogin(db,name)
  const existing=await db.query(`SELECT login,'账号已存在' AS reason FROM employees WHERE login=ANY($1::text[])
    UNION ALL SELECT login,'已有有效邀请' FROM invitations WHERE login=ANY($1::text[]) AND expires_at>now()`,[names])
  const reasons=new Map(existing.rows.map(item=>[item.login,item.reason]))
  for(const row of rows)if(!row.error&&reasons.has(row.login))row.error=reasons.get(row.login)
  const ready=rows.filter(r=>!r.error)
  const signature=derive(cfg.adminKey,'employee-preview',JSON.stringify(rows))
  if(proof==null)return {rows,proof:signature,count:ready.length}
  check(proof===signature,outdated,409)
  check(ready.length,'没有可导入的员工。')
  const links=[]
  for(const {login,department:name} of ready) {
    if(name)await db.query('INSERT INTO departments(name) VALUES($1) ON CONFLICT DO NOTHING',[name])
    const code=token()
    const result=await db.query(`INSERT INTO invitations(login,token_hash,expires_at,department)
      VALUES($1,$2,now()+interval '24 hours',$3) ON CONFLICT(login) DO UPDATE
      SET token_hash=EXCLUDED.token_hash,department=EXCLUDED.department,expires_at=EXCLUDED.expires_at
      WHERE invitations.expires_at<=now()`,[login,digest(code),name||null])
    check(result.rowCount,outdated,409)
    await audit(db,'invitation_issued',login,null,name||null)
    links.push({login,department:name,url:cfg.origin+'/#activate='+code+'&user='+login})
  }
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
    WHERE d.department=$1 UNION SELECT login FROM invitations WHERE department=$1 AND expires_at>now() ORDER BY login`,[old])
  const {rows:grants}=await db.query(`SELECT kind,resource,revision FROM resource_grants WHERE department=$1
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
    check(validLogin(login)&&validPassword(body.password),'请核对账号，密码需为 12 至 256 个字符。')
    const hash=await hashPassword(body.password)
    return transaction(pool,async db=>{
      await lockLogin(db,login)
      const {rows:[who]}=await db.query('UPDATE employees SET password_hash=$2 WHERE login=$1 RETURNING id',[login,hash])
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
    if(['23505','23503','40P01','40001'].includes(e.code))throw new HttpError(409,outdated)
    throw e
  }
}
