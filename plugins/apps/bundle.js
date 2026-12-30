import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { create, list } from 'tar'
import { gunzipSync } from 'node:zlib'
import { once } from 'node:events'
import { artwork, bundleFiles, manifest, maxArchive, sha } from './release.js'

const limits={ [artwork.icon]:64*1024, [artwork.preview]:768*1024 }
const png=Buffer.from('89504e470d0a1a0a','hex')

// Accept static, fully decodable PNGs only. Never pass a URL or uploaded
// filename to the decoder. Bound bytes and pixels before decoding.
async function checkPicture(name,data) {
  const icon=name===artwork.icon, width=icon?256:1920, height=icon?256:1080
  const bad=()=>{throw Error('请检查 '+name+' 的 PNG 格式、像素尺寸和文件大小。')}
  if(!Buffer.isBuffer(data)||!Object.hasOwn(limits,name)||data.length>limits[name]||
    !data.subarray(0,8).equals(png))bad()
  let end=false
  for(let p=8;p<data.length;) {
    if(p+12>data.length)bad()
    const kind=data.toString('latin1',p+4,p+8)
    p+=12+data.readUInt32BE(p)
    if(p>data.length||kind==='acTL'||kind==='IEND'&&p!==data.length)bad()
    end=kind==='IEND'
  }
  if(!end)bad()
  const {default:sharp}=await import('sharp')
  const image=sharp(data,{limitInputPixels:width*height,failOn:'warning'})
  const info=await image.metadata().catch(bad)
  if(info.format!=='png'||info.width>width||info.height>height||icon&&info.width!==info.height)bad()
  await image.raw().toBuffer().catch(bad)
}

export async function sourceAssets(app,dir) {
  const assets={}
  for(const [role,name] of Object.entries(artwork)) {
    if(!app.ui?.[role])continue
    const file=join(dir,name)
    const stat=await lstat(file)
    if(!(await lstat(dirname(file))).isDirectory()||!stat.isFile()||stat.size>limits[name])
      throw Error('请检查包内图片 '+name+' 的大小和路径。')
    assets[name]=await readFile(file)
  }
  return assets
}

export async function writeBundleFiles(dir,files) {
  if(Object.keys(files).some(name=>name.startsWith('assets/')))await mkdir(join(dir,'assets'),{mode:0o700})
  for(const [name,data] of Object.entries(files))
    await writeFile(join(dir,name),data,{flag:'wx',mode:0o600,flush:true})
}

// Pack only the known entry and checked public files. Neither the admin host
// nor the DSH host imports a script supplied by a browser.
export async function pack(app,revision,assets={}) {
  if (app.kind==='official') return {digest:sha(JSON.stringify(app)),archive:null}
  const files=bundleFiles(app,revision,assets)
  for(const [name,data] of Object.entries(assets))await checkPicture(name,data)
  const dir=await mkdtemp(join(tmpdir(),'workthink-app-'))
  try {
    await writeBundleFiles(dir,files)
    await create({cwd:dir,prefix:'package',file:join(dir,'app.tgz'),gzip:true,
      portable:true,noMtime:true},Object.keys(files))
    const archive=await readFile(join(dir,'app.tgz'))
    if(archive.length>maxArchive)throw Error('应用包不能超过 1 MiB。')
    return {archive,digest:sha(archive)}
  } finally { await rm(dir,{recursive:true,force:true}) }
}

// Inspect in memory. No extraction to user-controlled paths or execution of
// imported code. The server repacks a canonical release after the preview.
export async function inspectBundle(base64,lab=false) {
  const invalid=()=>{throw Error('Invalid application bundle')}
  if(typeof base64!=='string'||base64.length>4*Math.ceil(maxArchive/3)||!base64.length)invalid()
  const input=Buffer.from(base64,'base64')
  if(input.length>maxArchive||input.toString('base64')!==base64)invalid()
  const raw=gunzipSync(input,{maxOutputLength:1536*1024})
  if(raw.toString('ascii',257,262)!=='ustar'||raw.toString('ascii',0,8)!=='package/')invalid()
  const entries=new Map()
  let refused=false
  const parser=list({strict:true,onReadEntry:entry=>{
    const name=entry.path.slice('package/'.length)
    if(!entry.path.startsWith('package/')||entry.type!=='File'||entry.linkpath||
      !['package.json','index.js','cordis.patch.yml','SKILL.md',...Object.values(artwork)].includes(name)||
      entry.size>(limits[name]??256*1024)||entries.has(name)) {
      refused=true
      return
    }
    const parts=[]
    entries.set(name,parts)
    entry.on('data',part=>parts.push(part))
  }})
  const finished=once(parser,'end')
  parser.end(raw)
  await finished
  if(refused||!entries.has('package.json'))invalid()
  const pkg=JSON.parse(Buffer.concat(entries.get('package.json')))
  if(pkg?.workthinkFormat!==2)throw Error('请使用新版工具重新打包自定义应用。')
  const app=manifest(pkg.workthink,lab)
  if(app.kind!=='custom'||!/^[1-9]\d{0,8}\.0\.0$/.test(pkg.version))invalid()
  const revision=parseInt(pkg.version,10),assets={}
  for(const name of Object.values(artwork))if(entries.has(name)) {
    assets[name]=Buffer.concat(entries.get(name))
    await checkPicture(name,assets[name])
  }
  const expected=bundleFiles(app,revision,assets)
  if(entries.size!==Object.keys(expected).length)invalid()
  for(const [name,value] of Object.entries(expected)) {
    if(!entries.has(name)||!Buffer.concat(entries.get(name)).equals(Buffer.from(value)))invalid()
  }
  return {app,revision,assets}
}

if(import.meta.main) {
  const [, ,source,destination]=process.argv
  if(!source||!destination)throw Error('用法 npm run app:pack -- app.json app.tgz')
  const app=manifest(JSON.parse(await readFile(source,'utf8')))
  if(app.kind!=='custom')throw Error('官方应用无需打包。')
  const {archive,digest}=await pack(app,1,await sourceAssets(app,dirname(source)))
  await inspectBundle(archive.toString('base64'))
  await writeFile(destination,archive,{flag:'wx'})
  console.log(app.title,digest)
}
