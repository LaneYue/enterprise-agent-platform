// Runs inside one employee's managed DSH only. DSH owns discovery, name
// precedence, active session scope and invocation. Never scan the host.
import { constants } from 'node:fs'
import { lstat,mkdir,mkdtemp,open,readdir,readlink,realpath,rename,rm,writeFile } from 'node:fs/promises'
import { basename,dirname,join,relative,sep } from 'node:path'
import { zipSync,unzipSync } from 'fflate'
import { InvalidSkill,validateName } from '../../skills/definitions.mjs'
import { snapshot,checkPath,requirePackage as check,manifest,maxBytes,maxRequest,maxFiles,maxEntries } from '../../skills/package.mjs'

const fail=(status,message)=>{throw Object.assign(Error(message),{status})}
const stale=()=>fail(409,'技能包已变更，请重新打开技能库核对。')
const restricted=()=>fail(403,'请在本人的工作区中操作技能包。')

// Accept a single enclosing folder (usual downloaded archives) or a flat
// archive. Inspect entries before inflation, including Unix type and size.
export function unpack(input) {
  if(Array.isArray(input.files)) return snapshot(input.files)
  check(typeof input.zip==='string' && input.zip.length<=maxRequest,'请选择 ZIP、.skill 文件或技能包文件夹。')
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
      check(!kind || kind===(dir?0o040000:0o100000),'不支持链接或特殊文件。')
      check(++count<=maxEntries+1 && !info.has(file.name),'压缩包条目过多或文件重名。')
      if(dir) return false
      check(Number.isSafeInteger(file.originalSize) && file.originalSize>=0 &&
        (file.compression!==0 || file.size===file.originalSize))
      total+=file.originalSize
      check(total<=maxBytes && info.size<maxFiles,'技能包展开后最多 8 MiB、256 个文件。')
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
    check(name.startsWith(prefix) && bytes?.length===file.originalSize,'请检查压缩包内容和根目录。')
    return {path:name.slice(prefix.length),data:Buffer.from(bytes).toString('base64'),executable:!!((file.attrs>>>16)&0o111)}
  }))
}

export function packZip(pack) {
  const entries=Object.create(null)
  for(const {path,data,executable} of pack.files)
    entries[pack.name+'/'+path]=[Buffer.from(data,'base64'),{os:3,attrs:(executable?0o100700:0o100600)<<16}]
  return zipSync(entries,{level:1})
}

async function regular(path,remaining) {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat=await handle.stat()
    check(stat.isFile() && stat.nlink===1 && stat.size<=remaining,'文件过大或包含链接，请核对后重试。')
    if(process.platform==='linux' && await readlink('/proc/self/fd/'+handle.fd)!==path) restricted()
    const bytes=Buffer.alloc(stat.size)
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0)
    const end=await handle.stat()
    if(bytesRead!==stat.size || end.size!==stat.size || end.mtimeMs!==stat.mtimeMs) stale()
    return {data:bytes.toString('base64'),executable:!!(stat.mode&0o111),size:bytes.length}
  } finally {await handle.close()}
}

export async function readPackage(root) {
  const files=[]
  let remaining=maxBytes,entries=0
  async function visit(dir) {
    if(await realpath(dir)!==dir) restricted()
    for(const item of await readdir(dir,{withFileTypes:true})) {
      if(item.isDirectory() && item.name==='__pycache__') continue
      const file=join(dir,item.name)
      const path=relative(root,file).split(sep).join('/')
      checkPath(path)
      check(++entries<=maxEntries,'技能包条目过多。')
      if(item.isDirectory()) {await visit(file);continue}
      check(item.isFile() && files.length<maxFiles,'每包最多 256 个普通文件，请移除链接。')
      const {size,...record}=await regular(file,remaining)
      remaining-=size
      files.push({path,...record})
    }
  }
  await visit(root)
  return snapshot(files)
}

// Build outside the discovery roots and atomically publish a complete tree.
// The caller chooses a trusted parent. File entries cannot choose a target.
export async function installPackage(parent,pack) {
  if(await realpath(parent)!==parent) restricted()
  const root=join(parent,'skills')
  await mkdir(root,{recursive:true,mode:0o700})
  if(await realpath(root)!==root) restricted()
  const dest=join(root,pack.name)
  const staging=await mkdtemp(join(parent,'.wt-pack-'))
  try {
    for(const {path,data,executable} of pack.files) {
      const target=join(staging,path)
      await mkdir(dirname(target),{recursive:true,mode:0o700})
      await writeFile(target,Buffer.from(data,'base64'),{flag:'wx',mode:executable?0o700:0o600})
    }
    const exists=await lstat(dest).catch(error=>{if(error.code!=='ENOENT') throw error})
    if(exists) fail(409,'个人目录中已有同名技能包，请更换命令名。')
    await rename(staging,dest)
    return dest
  } catch(error) {
    await rm(staging,{recursive:true,force:true})
    throw error
  }
}

// Only a path returned by DSH for this authenticated session can be used.
// Exclude plugin resources, bundled Office tools and unrelated directories.
export function personalPacks(skills,user,home,agentsHome) {
  return skills.flatMap(({name,description,path,modelInvocable})=>{
    if(!path || basename(path)!=='SKILL.md') return []
    const dir=dirname(path),root=dirname(dir)
    const global=root===join(home,'skills') || root===join(agentsHome,'skills')
    const project=root.startsWith(user.personalRoot+sep) && basename(root)==='skills' &&
      ['.agents','.dsh'].includes(basename(dirname(root)))
    if(!global && !project) return []
    return [{name,description,dir,modelInvocable,scope:global?'个人':'当前工作区'}]
  })
}

export async function hasLocalCommand(skills,name,home,agents) {
  validateName(name)
  if(skills.some(skill=>skill.name===name&&skill.path)) return true
  // A just-installed directory can precede filesystem discovery. Check
  // the two literal names without following a user-supplied path.
  for(const root of [home,agents]) {
    const path=join(root,'skills',name)
    const found=await lstat(path).catch(error=>{if(error.code!=='ENOENT') throw error})
    if(found) return true
  }
  return false
}

async function readInput(req) {
  const {headers}=req
  if(req.method!=='POST' || !headers.host || headers.origin!=='http://'+headers.host ||
    headers['x-workthink-package']!=='1' || headers['content-type']!=='application/json' ||
    (headers['sec-fetch-site'] && headers['sec-fetch-site']!=='same-origin')) restricted()
  const chunks=[]
  let size=0
  for await(const chunk of req) {
    size+=chunk.length
    if(size>maxRequest) fail(413,'技能包请求过大。')
    chunks.push(chunk)
  }
  try {return JSON.parse(Buffer.concat(chunks).toString('utf8'))} catch {fail(400,'技能包请求格式错误。')}
}

export function registerPackages(ctx) {
  const home=process.env.DSH_HOME
  const agents=process.env.DSH_AGENTS_HOME||join(process.env.HOME,'.agents')
  async function handle(req,res) {
    const send=(status,data)=>{
      res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'})
      res.end(JSON.stringify(data))
    }
    try {
      const user=ctx.workthinkOfficeLogin.current(req.headers)
      if(!user || user.isAdmin) restricted()
      const input=await readInput(req)
      const {action,sessionId,name,digest}=input??{}
      // The gateway strips this private header on proxied browser calls.
      const probe=action==='list'&&req.headers['x-workthink-name-check']==='1'
      if(!probe||sessionId!==undefined) {
        if(typeof sessionId!=='string'||!sessionId||sessionId.length>256||
          ctx.dshLoginOwnership.lookup(sessionId)!==user.username) restricted()
      }
      const signal=AbortSignal.timeout(8000)
      const skills=sessionId===undefined?await ctx.get('skills').list({cwd:user.personalRoot,signal}):
        (await ctx.sessionSkillCatalog.list({sessionId},signal)).skills
      if(probe) return send(200,{occupied:await hasLocalCommand(skills,name,home,agents)})
      if(action==='preview'||action==='install') {
        const pack=unpack(input)
        const {requestSkills}=await import('./runtime.js')
        // A single-file save may have just committed between native polls.
        if(skills.some(item=>item.name===pack.name)||
          (await requestSkills('catalog','',signal)).skills.some(item=>item.name===pack.name))
          fail(409,'当前会话已有同名技能，请更换命令名。')
        if(action==='install') {
          if(pack.digest!==digest) stale()
          await installPackage(home,pack)
        }
        return send(200,manifest(pack))
      }
      const packs=personalPacks(skills,user,home,agents)
      if(action==='list') return send(200,{packages:packs.map(({dir,...item})=>item)})
      const item=packs.find(p=>p.name===name)
      if(!item) stale()
      const pack=await readPackage(item.dir)
      if(pack.name!==name || (digest!==undefined && digest!==pack.digest)) stale()
      if(action==='detail') return send(200,manifest(pack))
      if(!digest) stale()
      if(action==='export') {
        res.writeHead(200,{'content-type':'application/zip','cache-control':'private, no-store',
          'content-disposition':'attachment; filename="'+name+'.zip"'})
        return res.end(packZip(pack))
      }
      fail(400,'不支持该技能包操作。')
    } catch(error) {
      if(res.destroyed || res.headersSent) return
      if(error instanceof InvalidSkill) return send(400,{error:error.message})
      if([400,403,409,413].includes(error.status)) return send(error.status,{error:error.message})
      send(503,{error:'暂时无法读取个人技能包，请检查当前会话并重试。'})
    }
  }
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/workthink/skill-packages',handler:handle}),
    'workthink: personal skill packages')
}
