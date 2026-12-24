import { unpack } from '../../../plugins/office-ui/packages.js'
import { manifest, snapshot } from '../../../skills/package.mjs'
import { InvalidSkill, field } from '../../../skills/definitions.mjs'
import { transaction } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'

function check(ok,message,status=400) {
  if(!ok)throw new HttpError(status,message)
}

function prepare(body) {
  if(!body.draft)return unpack(body)
  const {name,title,description,content}=body.draft
  check(typeof name==='string' && Array.isArray(body.files),'请填写命令名并检查附件。')
  const markdown=['---','name: '+JSON.stringify(name),'title: '+JSON.stringify(field(title,80,'名称')),
    'description: '+JSON.stringify(field(description,2048,'用途')),'---',field(content,64000,'操作说明',true)].join('\n')
  return snapshot([{path:'SKILL.md',data:Buffer.from(markdown).toString('base64')},...body.files])
}

export async function enterprise(pool,body) {
  const {action,name,revision=0}=body
  if(action==='list')return {items:(await pool.query(`SELECT name,title,revision,description,
    ARRAY(SELECT CASE WHEN scope_kind='person' THEN '个人 · '||scope_id ELSE source END
      FROM resource_scopes WHERE kind='skill' AND resource=p.name AND revision=p.revision
      ORDER BY source) AS scopes FROM enterprise_skills p ORDER BY name,revision DESC`)).rows}
  check(Number.isSafeInteger(revision)&&revision>=0&&revision<2147483647,'版本无效。')
  if(action==='detail'){
    check(typeof name==='string','请选择技能。')
    const {rows:[item]}=await pool.query('SELECT files FROM enterprise_skills WHERE name=$1 AND revision=$2',[name,revision])
    check(item,'找不到该版本。',404)
    return {...manifest(snapshot(item.files)),name,revision}
  }
  check(['preview','save'].includes(action),'未知技能操作。')
  let pack
  try {pack=prepare(body)} catch(error) {
    if(error instanceof InvalidSkill)throw new HttpError(400,error.message)
    throw error
  }
  const command=pack.name.startsWith('org-')?pack.name:'org-'+pack.name
  check(command.length<=64 && ![pack.title,pack.description].some(v=>/[\x00-\x1f\x7f]/.test(v)),
    '企业命令含 org- 前缀最多 64 位，名称和用途需为单行。')
  check(pack.invocation.userInvocable && pack.invocation.modelInvocable,'企业技能需允许员工与助手调用，请核对 SKILL.md 的调用选项。')
  check(revision===0?!name:name===command,'新版本需使用原技能的命令名。')
  const {rows:[last]}=await pool.query('SELECT revision,digest FROM enterprise_skills WHERE name=$1 ORDER BY revision DESC LIMIT 1',[command])
  check((last?.revision??0)===revision,'已有同名技能或版本已更新，请从最新版本添加新版本。',409)
  check(last?.digest!==pack.digest,'与当前版本相同。',409)
  const next=revision+1
  if(action==='preview')return {...manifest(pack),name:command,revision:next}
  check(body.digest===pack.digest,'内容已变化，请重新预览。',409)
  return transaction(pool,async db=>{
    const result=await db.query(`INSERT INTO enterprise_skills(name,revision,title,description,content,digest,files)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [command,next,pack.title,pack.description,pack.content,pack.digest,JSON.stringify(pack.files)])
    check(result.rowCount,'版本已更新，请重新预览。',409)
    await db.query(`INSERT INTO activity(kind,actor,resource,outcome) VALUES($1,'admin',$2,'success')`,
      [body.draft?'enterprise_created':'enterprise_imported',command+'@'+next])
    return {name:command,revision:next}
  })
}
