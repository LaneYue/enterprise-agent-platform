import { readFile,stat } from 'node:fs/promises'
import { digest,transaction,validAccount } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { docker,managedImage } from '../../scheduler/src/deployment.mjs'

const check=(ok,message,status=400)=>{if(!ok) throw new HttpError(status,message)}
const nameValid=name=>typeof name==='string'&&/^[a-z][a-z0-9_]{0,31}$/.test(name)
const validText=(item,max)=>typeof item==='string' && item.trim().length && item.length<=max &&
  !/[\u0000-\u001f\u007f\ufffe\uffff]/.test(item) && item.isWellFormed()
const validCell=v=>v===null || typeof v==='boolean' || (typeof v==='number' &&
  Number.isFinite(v) && Math.abs(v)<1e15 && Number(v.toPrecision(15))===v) ||
  (typeof v==='string' && v.length<=8192 && v.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(v))

export function validateTable(data) {
  const {name,title,description,fields,records}=data??{}
  check(nameValid(name) && validText(title,48) && validText(description,240) &&
    Object.keys(data).length===5,'需要 name、title、description、fields 和 records。')
  check(Array.isArray(fields) && fields.length>0 && fields.length<=100 && fields.every(f=>validText(f,80)) &&
    new Set(fields.map(f=>f.replace(/\s+/g,'').toLowerCase())).size===fields.length,'表头应为不重复的非空名称。')
  check(Array.isArray(records) && records.length>=1 && records.length<=20000 &&
    records.length*fields.length<=200000,'数据表需要 1 到 20,000 行，最多 20 万个单元格。')
  for(const [index,row] of records.entries()) check(Array.isArray(row) && row.length===fields.length &&
    row.every(validCell) && row.some(v=>v!==null && String(v).trim()),'第 '+(index+1)+' 行为空、列数不符或含不支持的单元格。')
  const body=JSON.stringify({fields,records})
  const fingerprint=digest(body)
  check(Buffer.byteLength(body)<=4194304,'表格内容超过 4 MiB。')
  return {name,title,description,fields,records,fingerprint}
}

// Local operator CLI only. A replacement is an explicit compare-and-swap
// and always resets grants, even if the new file has identical headings.
export async function publishTable(pool,file,previous) {
  const info=await stat(file)
  check(info.isFile() && info.size<=4*1024*1024,'请选择 4 MiB 以内的 JSON 文件。')
  let input
  try {input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readFile(file)))}
  catch {throw new HttpError(400,'请检查文件编码和 JSON 格式。')}
  return commitTable(pool,validateTable(input),previous)
}

export async function importData(pool,body) {
  const {format,sheet='',header=1,encoding='',bytes,title,name,description,previous}=body
  check(['xlsx','csv','tsv'].includes(format) && ['','gb18030','utf-8-sig','utf-16'].includes(encoding) &&
    typeof sheet==='string' && sheet.length<=64 && !/[\0-\x1f]/.test(sheet) &&
    Number.isInteger(header) && header>0 && header<=1000,'请核对文件格式、表头行和编码。')
  check(nameValid(name)&&validText(title,48)&&validText(description,240),'请填写名称、数据标识和适用场景。')
  check(typeof bytes==='string' && bytes.length>0 && bytes.length<=5592408,'请选择 4 MiB 以内的文件。')
  const input=Buffer.from(bytes,'base64')
  check(input.length<=4194304 && input.toString('base64')===bytes,'文件编码无效。')
  let parsed
  try {
    // No binding to a user home, employee network, database or host data.
    // Only the submitted bytes enter this short-lived offline reader.
    const raw=await docker(['run','--rm','--pull','never','-i','--network','none','--read-only',
      '--memory','512m','--cpus','1','--pids-limit','32','--cap-drop','ALL','--security-opt','no-new-privileges',
      '--tmpfs','/tmp:mode=1777,size=32m','--entrypoint','/opt/workthink/office-env/bin/python',managedImage,
      '-I','-B','-m','workthink_office.intake',format,sheet,String(header),encoding],{input,timeout:30000})
    parsed=JSON.parse(raw)
  } catch {throw new HttpError(422,'无法读取文件。请核对镜像、文件和数据量。')}
  if(parsed.code==='SHEET') return {sheets:parsed.sheets}
  check(parsed.ok,parsed.message??'表格格式有误。',422)
  const value=validateTable({name,title,description,fields:parsed.fields,records:parsed.records})
  const proof=digest(JSON.stringify([name,title,description,previous,header,parsed.sheet,value.fingerprint]))
  if(!body.proof) return {proof,fields:parsed.fields,count:parsed.records.length,sheet:parsed.sheet,blank:parsed.blank}
  check(body.proof===proof,'表格内容已变化，请重新核对。',409)
  return commitTable(pool,value,previous)
}

async function commitTable(pool,value,previous) {
  const {name,title,description,fields,records,fingerprint}=value
  const values=[name,title,description,fields,JSON.stringify(records),fingerprint]
  return transaction(pool,async db=>{
    let saved
    if(previous===undefined) {
      saved=await db.query(`INSERT INTO data_views(name,title,description,fields,records,digest)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING revision`,values)
    } else {
      check(/^[1-9]\d{0,8}$/.test(String(previous)),'替换时请指定当前版本号。')
      saved=await db.query(`UPDATE data_views SET title=$2,description=$3,fields=$4,records=$5,digest=$6,
        revision=revision+1,updated_at=now() WHERE name=$1 AND revision=$7 RETURNING revision`,[...values,previous])
    }
    check(saved.rowCount,'存在同名表或版本已变化。如需替换请核对当前版本号，替换后需重新授权。',409)
    await db.query('DELETE FROM data_grants WHERE name=$1',[name])
    const {revision}=saved.rows[0]
    await db.query(`INSERT INTO activity(kind,resource) VALUES ('data_published',$1)`,[name+'@'+revision])
    return {name,revision,count:records.length}
  })
}

export async function dataCatalog(pool) {
  const {rows}=await pool.query(`SELECT v.name,v.title,v.description,v.revision,v.fields,
    jsonb_array_length(v.records) AS count,
    ARRAY(SELECT e.login FROM data_grants g JOIN employees e ON e.id=g.owner_id
      WHERE g.name=v.name AND g.revision=v.revision ORDER BY e.login) AS readers,
    ARRAY(SELECT jsonb_build_object('login',e.login,'source',g.source)
      FROM effective_grants g JOIN employees e ON e.id=g.owner_id
      WHERE g.kind='data' AND g.resource=v.name AND g.revision=v.revision AND g.scope_kind<>'person'
      ORDER BY e.login,g.source) AS inherited
    FROM data_views v ORDER BY v.name`)
  return rows
}

export function setDataAccess(pool,{login,name,revision,enabled}) {
  check(validAccount(login)&&nameValid(name)&&Number.isSafeInteger(revision)&&revision>0&&
    revision<=2147483647&&typeof enabled==='boolean','请选择有效的员工、数据表和版本。')
  return transaction(pool,async db=>{
    const {rows:[person]}=await db.query('SELECT id,enabled FROM employees WHERE login=$1 FOR UPDATE',[login])
    check(person && (!enabled||person.enabled),'账号不可用。',409)
    const found=await db.query('SELECT 1 FROM data_views WHERE name=$1 AND revision=$2 FOR SHARE',[name,revision])
    check(found.rowCount,'数据版本已更新，请刷新后重试。',409)
    const result=enabled?
      await db.query('INSERT INTO data_grants(owner_id,name,revision) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[person.id,name,revision]):
      await db.query('DELETE FROM data_grants WHERE owner_id=$1 AND name=$2 AND revision=$3',[person.id,name,revision])
    if(result.rowCount) await db.query(`INSERT INTO activity(owner_id,kind,resource,actor,source,outcome)
      VALUES($1,$2,$3,'admin','个人直授','success')`,
      [person.id,enabled?'data_granted':'data_revoked',name+'@'+revision])
    return {ok:true}
  })
}
