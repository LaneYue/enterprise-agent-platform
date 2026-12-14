import { readFileSync } from 'node:fs'
import { parseDocument } from 'yaml'

export class InvalidSkill extends Error {}
const root=new URL('./',import.meta.url)
const check=(ok,message)=>{ if (!ok) throw new InvalidSkill(message) }
const candidate=/^my-[a-z0-9]+(?:-[a-z0-9]+)*$/
export const validateName=name=>check(typeof name==='string' && name.length<=58 && candidate.test(name),
  '个人技能名必须以 my- 开头，使用小写字母、数字与单个连字符，最长 58 位。')

export function field(value,limit,title,multi=false) {
  check(typeof value==='string',title+'不能为空。')
  const normalized=value.replaceAll('\r\n','\n').trim()
  check(normalized.length>0 && normalized.length<=limit &&
    !/[\0-\x08\x0b-\x1f\x7f]/.test(normalized) && (multi || !/[\n\t]/.test(normalized)),
  title+'需要 1 到 '+limit+' 个有效字符。')
  return normalized
}

export function parseSkill(input,company=false) {
  check(typeof input==='string' && Buffer.byteLength(input,'utf8')<=49152,'仅接受 48 KiB 以内的 UTF-8 SKILL.md。')
  const match=/^---\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/.exec(input.replace(/^\uFEFF/,'').replaceAll('\r\n','\n'))
  check(match && match[1].length<4096,'请提供包含 YAML 头、名称、说明和正文的 SKILL.md。')
  let meta
  try {
    const doc=parseDocument(match[1],{schema:'failsafe',uniqueKeys:true})
    if (doc.errors.length || doc.warnings.length) throw Error()
    meta=doc.toJS({maxAliasCount:0})
  } catch { throw new InvalidSkill('请检查技能文件头的 YAML 格式。') }
  check(meta && Object.keys(meta).every(k=>['name','title','description'].includes(k)),
    '只接受 name、title 和 description，工具权限需单独授权。')
  if (!company) validateName(meta.name)
  return {name:meta.name,title:field(meta.title??meta.name,50,'标题'),description:field(meta.description,300,'说明'),
    content:field(match[2],12000,'技能内容',true)}
}

export const builtins=JSON.parse(readFileSync(new URL('catalog.json',root),'utf8')).map(item=>{
  check(/^wt-[a-z0-9-]+$/.test(item.name) && /^[a-z0-9-]+(?:\/[a-z0-9-]+)+$/.test(item.path),'内置技能配置无效。')
  const markdown=readFileSync(new URL(item.path+'/SKILL.md',root),'utf8')
  const parsed=parseSkill(markdown,true)
  check(parsed.name===item.name && item.path.endsWith('/'+item.name),'技能名称与目录不一致。')
  return {...parsed,...item,source:'company',enabled:true,revision:1}
})
check(new Set(builtins.map(s=>s.name)).size===builtins.length,'内置技能重名。')
