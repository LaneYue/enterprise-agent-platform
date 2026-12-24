import { once } from 'node:events'
import { validAccount,validLogin } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'

const pageSize=25
const invalid=()=>{throw new HttpError(400,'请核对查询条件或日期范围。')}
const instant=value=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||
    new Date(value).toISOString().slice(0,10)!==value||value<'1900-01-01'||value>'9999-12-30') invalid()
  return value
}
function filters(input) {
  const {type,from='',to='',login='',provider='',model='',kind='',page=1}=input
  const usage=type==='usage'
  if(!['usage','audit'].includes(type)||!Number.isSafeInteger(page)||page<1||page>1000000||
     (login!==''&&!validAccount(login))||
     ![from,to,provider,model,kind].every(s=>typeof s==='string'&&s.length<=128&&!/[\x00-\x1f]/.test(s)))invalid()
  const values=[],clauses=[]
  const time=usage?'u.started_at':'a.occurred_at'
  function bind(value) {values.push(value);return '$'+values.length}
  if(from)clauses.push(time+'>=('+bind(instant(from))+"::date::timestamp AT TIME ZONE 'Asia/Shanghai')")
  if(to)clauses.push(time+'<(('+bind(instant(to))+"::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')")
  if(from&&to&&from>to)invalid()
  const account=usage?'e.login':"coalesce(e.login,CASE WHEN a.kind='invitation_issued' THEN a.resource END)"
  if(login)clauses.push(account+'='+bind(login))
  if(usage) {
    if(provider)clauses.push("coalesce(u.provider_id::text,'builtin')="+bind(provider))
    if(model)clauses.push('u.model='+bind(model))
  } else if(kind)clauses.push('a.kind='+bind(kind))
  const source=usage?'model_usage u JOIN employees e ON e.id=u.owner_id':
    'activity a LEFT JOIN employees e ON e.id=a.owner_id'
  const where=clauses.length?' WHERE '+clauses.join(' AND '):''
  const cols=usage?`u.id,u.started_at AS time,e.login,u.provider_name AS provider,
    coalesce(u.provider_id::text,'builtin') AS "providerId",u.model,u.protocol,
    u.outcome,u.http_status AS status,u.input_tokens AS input,u.cached_tokens AS cached,u.output_tokens AS output,
    u.input_tokens+u.cached_tokens+u.output_tokens AS tokens`:`a.seq AS id,a.occurred_at AS time,${account} AS login,a.kind,a.resource,a.source,a.generation,
    a.kind IN ('login','logout','activated','password_changed','password_upgraded','wake_requested','skill_save','skill_share','skill_cancel','skill_delete',
      'skill_toggle','skill_restore','data_read','data_denied','mcp_call','mcp_denied') AS "employeeAction",
    coalesce(a.actor,CASE WHEN a.kind IN ('admin_login','admin_logout','admin_account_set','legacy_imported','invitation_issued','disabled','enabled','model_granted',
      'model_revoked','policy_changed','budget_changed','skill_approved','skill_rejected','skill_revoked','department_changed',
      'data_published','data_granted','data_revoked','restored') THEN 'admin'
      WHEN a.kind IN ('login','logout','activated','password_changed','password_upgraded','wake_requested','skill_save','skill_share','skill_cancel','skill_delete',
      'skill_toggle','skill_restore','data_read','data_denied') THEN e.login ELSE 'system' END) AS actor,
    a.outcome`
  const order=' ORDER BY '+time+' DESC,'+(usage?'u.id':'a.seq')+' DESC'
  return {usage,values,where,source,cols,order,page}
}

// Avoid spreadsheet formulas and accidental credential strings in both the
// browser and CSV. Only explicitly selected metadata columns leave the server.
export function publicText(text) {
  if(typeof text!=='string')return text
  return text.replace(/(?<![a-zA-Z0-9_])(?:wt_[0-9a-f-]{36}_[\w-]{43}|(?:sk-|ghp_|github_pat_)[\w-]{12,}|(?:bearer|api[_-]?key|password|token|secret|#activate|#ticket)\s*[:= ]\s*\S+)/gi,'[已隐藏]')
}
const sanitize=row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,publicText(v)]))
export function csvRow(values) {
  return values.map(v=>{
    let s=String(v??'')
    if(/^[\s\uFEFF]*[=+\-@]/.test(s))s="'"+s
    return '"'+s.replaceAll('"','""')+'"'
  }).join(',')+'\r\n'
}

const usageHeaders=['时间（北京时间）','员工','供应商','供应商编号','模型','协议','未命中缓存的输入 Token','缓存命中 Token','输出 Token','合计 Token','结果','HTTP 状态','请求编号']
const events=['时间（北京时间）','员工','操作者类型','操作者','操作类型','对象及版本','授权来源','结果','工作区代次','记录编号']
function csvRecord(item,usage) {
  const r=sanitize(item)
  const time=new Date(r.time.getTime()+8*3600000).toISOString().replace('T',' ').slice(0,19)
  const measured=r.outcome==='success'
  return csvRow(usage?[time,r.login,r.provider,r.providerId,r.model,r.protocol,
    ...(measured?[r.input,r.cached,r.output,r.tokens]:[null,null,null,null]),r.outcome,r.status,r.id]:
    [time,r.login,r.employeeAction?'employee':r.actor,r.actor,r.kind,r.resource,r.source,r.outcome,r.generation,r.id])
}

export async function report(pool,input,res) {
  const {usage,values,where,source,cols,order,page}=filters(input)
  const db=await pool.connect()
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const select='SELECT '+cols+' FROM '+source+where+order
    if(input.export===true) {
      // A single snapshot and bounded batches prevent gaps and duplicate rows.
      await db.query('DECLARE report_cursor NO SCROLL CURSOR FOR '+select,values)
      res.writeHead(200,{'content-type':'text/csv; charset=utf-8',
        'content-disposition':'attachment; filename="workthink-'+input.type+'.csv"'})
      res.write('\uFEFF'+csvRow(usage?usageHeaders:events))
      const stopped=new AbortController()
      res.once('close',()=>stopped.abort())
      while(!res.destroyed) {
        const {rows}=await db.query('FETCH FORWARD 500 FROM report_cursor')
        if(!rows.length)break
        if(!res.write(rows.map(r=>csvRecord(r,usage)).join('')))await once(res,'drain',{signal:stopped.signal})
      }
      await db.query('COMMIT')
      res.end()
      return
    }
    const extra=usage?`,COALESCE(sum(u.input_tokens),0) AS input,
      COALESCE(sum(u.cached_tokens),0) AS cached,COALESCE(sum(u.output_tokens),0) AS output,
      count(*) FILTER(WHERE u.outcome='pending')::int AS pending,
      count(*) FILTER(WHERE u.outcome='incomplete')::int AS incomplete,
      COALESCE(sum(u.input_tokens+u.cached_tokens+u.output_tokens),0) AS tokens,
      count(*) FILTER(WHERE u.outcome='limited')::int AS limited`:''
    const {rows:[summary]}=await db.query('SELECT count(*)::int AS count'+extra+' FROM '+source+where,values)
    const {rows}=await db.query(select+' LIMIT '+pageSize+' OFFSET '+(page-1)*pageSize,values)
    const {rows:options}=await db.query(usage?`SELECT DISTINCT ON (provider_id) coalesce(provider_id::text,'builtin') AS id,
      provider_name AS name FROM model_usage ORDER BY provider_id,started_at DESC`:
      'SELECT DISTINCT kind FROM activity ORDER BY kind')
    const accounts=usage?[]:(await db.query(`SELECT DISTINCT resource AS login FROM activity
      WHERE kind='invitation_issued' AND resource IS NOT NULL ORDER BY resource`)).rows
      .filter(r=>validLogin(r.login)).map(r=>publicText(r.login))
    await db.query('COMMIT')
    return {page,pageSize,summary,rows:rows.map(sanitize),options:options.map(sanitize),accounts}
  } catch(error) {
    await db.query('ROLLBACK').catch(()=>{})
    if(res?.headersSent) {res.destroy();return}
    throw error
  } finally {db.release()}
}
