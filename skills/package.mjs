// A portable snapshot is a sorted set of literal files. The personal DSH
// reads and writes it locally. No script runs during inspection.
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { parseDocument } from 'yaml'
import { InvalidSkill } from './definitions.mjs'

export const maxFiles=256
const maxDepth=16
export const maxEntries=maxFiles*maxDepth
export const maxBytes=8*1024*1024
export const maxRequest=12*1024*1024
export function requirePackage(ok,message='技能包格式无效。') {
  if(!ok) throw new InvalidSkill(message)
}

export function checkPath(path) {
  requirePackage(typeof path==='string' && path.isWellFormed() && path.length>0 && path.length<=512 &&
    !/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(path),'技能包文件名无效。')
  const parts=path.split('/')
  requirePackage(parts.length<=maxDepth && parts.every(part=>part && part!=='.' && part!=='..' &&
    Buffer.byteLength(part)<=255 && !/^(?:\.git|\.env(?:\..*)?|\.credentials(?:\..*)?)$/i.test(part)),
  '请移除不安全的路径、版本库或本地凭据文件。')
}

function policy(meta,key,fallback) {
  if(!Object.hasOwn(meta,key)) return fallback
  const value=String(meta[key]).toLowerCase()
  requirePackage(['boolean','string','number'].includes(typeof meta[key]) &&
    ['true','1','yes','on','false','0','no','off'].includes(value),'请检查技能包的调用选项。')
  return ['true','1','yes','on'].includes(value)
}

function parseEntry(bytes) {
  requirePackage(bytes.length<=128*1024,'SKILL.md 不得超过 128 KiB。')
  let meta,content
  try {
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n')
    const match=/^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(raw)
    const doc=parseDocument(match[1],{uniqueKeys:true})
    if(doc.errors.length || doc.warnings.length) throw Error()
    meta=doc.toJS({maxAliasCount:0})
    content=match[2].trim()
  } catch {throw new InvalidSkill('请检查 SKILL.md 的 UTF-8 编码和 YAML 文件头。')}
  requirePackage(typeof meta?.name==='string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(meta.name) &&
    meta.name.length<=128 && typeof meta.description==='string' && meta.description.trim() &&
    meta.description.length<=2048 && content && !content.includes('\0'),
  'SKILL.md 需要小写命令名 name、用途 description 和正文。')
  requirePackage(!['disableModelInvocation','modelInvocable','userInvocable'].some(key=>Object.hasOwn(meta,key)),
    '请使用 DSH 的 user-invocable 和 disable-model-invocation 选项。')
  const title=typeof meta.title==='string' && meta.title.trim() ? meta.title.trim().slice(0,80):meta.name
  return {name:meta.name,title,description:meta.description.trim(),content,
    invocation:{userInvocable:policy(meta,'user-invocable',true),modelInvocable:!policy(meta,'disable-model-invocation',false)}}
}

export function snapshot(entries) {
  requirePackage(Array.isArray(entries) && entries.length && entries.length<=maxFiles,'每个技能包需含 1 至 256 个文件。')
  let size=0, entry
  const dirs=new Set(),names=new Set()
  const files=entries.map(file=>{
    const {path,data,executable=false}=file??{}
    checkPath(path)
    const key=path.normalize('NFC').toLowerCase()
    requirePackage(!names.has(key) && !dirs.has(key),'技能包中有重名文件或文件夹。')
    names.add(key)
    for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1)) {
      requirePackage(!names.has(key.slice(0,i)),'技能包的文件和目录同名。')
      dirs.add(key.slice(0,i))
    }
    requirePackage(!key.endsWith('/skill.md'),'一次只能导入一个技能包。')
    requirePackage(typeof data==='string' && data.length<=maxRequest && typeof executable==='boolean')
    const bytes=Buffer.from(data,'base64')
    size+=bytes.length
    requirePackage(size<=maxBytes,'技能包展开后不得超过 8 MiB。')
    requirePackage(bytes.toString('base64')===data,'技能包文件内容不完整。')
    if(path==='SKILL.md') entry=parseEntry(bytes)
    return {path,executable,data}
  }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
  requirePackage(entry,'请在技能包根目录提供 SKILL.md。')
  const digest=createHash('sha256').update(JSON.stringify(files)).digest('hex')
  return {...entry,digest,size,files}
}

// Accept a single enclosing folder (usual downloaded archives) or a flat
// archive. Inspect entries before inflation, including Unix type and size.
export function unpack(input) {
  if(Array.isArray(input.files)) return snapshot(input.files)
  requirePackage(typeof input.zip==='string' && input.zip.length<=maxRequest,'请选择 ZIP、.skill 文件或技能包文件夹。')
  const bytes=Buffer.from(input.zip,'base64')
  const info=new Map()
  let total=0,count=0
  let archive
  try {
    archive=unzipSync(bytes,{filter:file=>{
      const dir=file.name.endsWith('/')
      // Validate the possible ZIP wrapper independently. snapshot() applies
      // the exact length and depth limits to the final relative paths.
      const path=dir?file.name.slice(0,-1):file.name
      const first=path.indexOf('/')
      if(first>=0) checkPath(path.slice(0,first))
      checkPath(path.slice(first+1))
      const kind=(file.attrs>>>16)&0o170000
      requirePackage(!kind || kind===(dir?0o040000:0o100000),'不支持链接或特殊文件。')
      requirePackage(++count<=maxEntries+1 && !info.has(file.name),'压缩包条目过多或文件重名。')
      if(dir) return false
      requirePackage(Number.isSafeInteger(file.originalSize) && file.originalSize>=0 &&
        (file.compression!==0 || file.size===file.originalSize))
      total+=file.originalSize
      requirePackage(total<=maxBytes && info.size<maxFiles,'技能包展开后最多 8 MiB、256 个文件。')
      info.set(file.name,file)
      return true
    }})
  } catch(error) {
    if(error instanceof InvalidSkill) throw error
    throw new InvalidSkill('请使用可读取的 ZIP 或 .skill 压缩包。')
  }
  const first=info.keys().next().value??''
  const prefix=info.has('SKILL.md')?'':first.slice(0,first.indexOf('/')+1)
  return snapshot([...info].map(([name,file])=>{
    const bytes=archive[name]
    requirePackage(name.startsWith(prefix) && bytes?.length===file.originalSize,'请检查压缩包内容和根目录。')
    return {path:name.slice(prefix.length),data:Buffer.from(bytes).toString('base64'),executable:!!((file.attrs>>>16)&0o111)}
  }))
}

export function manifest(pack) {
  const {files,...meta}=pack
  return {...meta,files:files.map(({path,data,executable})=>({path,size:Buffer.byteLength(data,'base64'),executable}))}
}
