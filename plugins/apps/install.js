import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { bundleFiles, manifest, maxArchive, packageName, sha, validId } from './release.js'
import { inspectBundle,writeBundleFiles } from './bundle.js'

const pnpm=fileURLToPath(new URL('bin/pnpm.mjs',import.meta.resolve('pnpm')))
const install=promisify(execFile)
const fail=()=>{throw Error('integrity')}
const read=async(file,limit)=>{
  const stat=await lstat(file)
  if(!stat.isFile()||stat.size>limit) fail()
  return readFile(file,'utf8')
}

async function folder(dir) {
  if(!await lstat(dir).then(s=>s.isDirectory(),()=>false)) fail()
  return dir
}

async function checkFiles(dir,files) {
  await folder(dir)
  const names=Object.keys(files),images=names.filter(name=>name.startsWith('assets/'))
  if((await readdir(dir)).length!==names.length-images.length+(images.length?1:0))fail()
  if(images.length&&(await readdir(await folder(join(dir,'assets')))).length!==images.length)fail()
  for(const [name,content] of Object.entries(files)) {
    const path=join(dir,name)
    if(Buffer.isBuffer(content)) {
      const stat=await lstat(path)
      if(!stat.isFile()||stat.size!==content.length||!(await readFile(path)).equals(content))fail()
    } else if(await read(path,256*1024)!==content)fail()
  }
}

// Installation uses only a verified, server-generated local tarball. An
// employee's npm settings, project, package cache and PATH are never inherited.
async function unpack(archive,files,app,signal) {
  const cwd=await mkdtemp(join(tmpdir(),'workthink-install-'))
  try {
    await writeFile(join(cwd,'app.tgz'),archive)
    await writeFile(join(cwd,'pnpm-workspace.yaml'),
      'nodeLinker: hoisted\nignoreScripts: true\nignorePnpmfile: true\nstoreDir: ./store\n')
    await writeFile(join(cwd,'package.json'),JSON.stringify({private:true,dependencies:{[packageName(app)]:'file:app.tgz'}}))
    await install(process.execPath,[pnpm,'install','--offline','--ignore-scripts'],{
      cwd,timeout:18000,signal,env:{HOME:cwd,PATH:'/usr/local/bin:/usr/bin:/bin',CI:'true',TMPDIR:cwd},
    })
    const modules=await folder(join(cwd,'node_modules'))
    await folder(join(modules,'@workthink-app'))
    await checkFiles(join(modules,packageName(app)),files)
  } finally { await rm(cwd,{recursive:true,force:true}) }
}

export async function verifyRelease(input) {
  const lab=process.env.WORKTHINK_OFFLINE_LAB==='1'
  const app=manifest(input.app,lab)
  const {revision,digest}=input
  if(!Number.isSafeInteger(revision)||revision<1) fail()
  if(app.kind==='official') {
    if(sha(JSON.stringify(app))!==digest) fail()
    const module=await import(packageName(app))
    if(typeof module.apply!=='function'||typeof module.Config!=='function')throw Error('unsupported')
    return {app,revision,digest}
  }
  const archive=Buffer.from(input.archive??'','base64')
  if(!archive.length||archive.length>maxArchive||sha(archive)!==digest)fail()
  const decoded=await inspectBundle(input.archive,lab).catch(fail)
  if(decoded.revision!==revision||JSON.stringify(decoded.app)!==JSON.stringify(app))fail()
  return {app,revision,digest,assets:decoded.assets}
}

export async function prepare(input,signal) {
  const release=await verifyRelease(input)
  const {app,revision,assets}=release
  if(app.kind==='custom')await unpack(Buffer.from(input.archive,'base64'),bundleFiles(app,revision,assets),app,signal)
  return release
}

// The active pointer identifies a verified snapshot, never an import path.
// Confirm against the authenticated catalog before every use after a restart.
export async function localStore(home) {
  const base=join(home,'managed-apps')
  await mkdir(base,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error})
  await folder(base)
  const pointer=id=>join(base,id+'.json')
  const validRef=ref=>typeof ref==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ref)
  async function save(id,record) {
    await folder(base)
    const next=join(base,randomUUID()+'.tmp')
    await writeFile(next,JSON.stringify(record),{mode:0o600,flag:'wx',flush:true})
    await rename(next,pointer(id))
    // Only Linux hosts employee volumes. Windows cannot fsync a directory.
    if(process.platform==='linux') {
      const dir=await open(base,'r')
      try {await dir.sync()} finally {await dir.close()}
    }
  }
  async function load(id) {
    try {
      const record=JSON.parse(await read(pointer(id),256*1024))
      if(record&&typeof record==='object'&&!Array.isArray(record))return record
    } catch { /* Missing or incomplete snapshots are rebuilt from the platform. */ }
    return {}
  }
  async function verify(record,app,assets) {
    if(!validRef(record?.ref))fail()
    await folder(base)
    const files=app.kind==='custom'?bundleFiles(app,record.revision,assets):{'app.json':JSON.stringify(app)}
    await checkFiles(join(base,record.ref),files)
  }
  async function stage(release) {
    const {app,revision,digest}=release
    const ref=randomUUID(),dir=join(base,ref)
    const files=app.kind==='custom'?bundleFiles(app,revision,release.assets):{'app.json':JSON.stringify(app)}
    await folder(base)
    await mkdir(dir,{mode:0o700})
    try {
      await writeBundleFiles(dir,files)
      await checkFiles(dir,files)
    } catch(error) {
      await discard({ref})
      throw error
    }
    return {ref,revision,digest}
  }
  async function discard(record) {
    if(!validRef(record?.ref))return
    await folder(base)
    await rm(join(base,record.ref),{recursive:true,force:true})
  }
  async function saved() {
    await folder(base)
    return (await readdir(base)).filter(f=>f.endsWith('.json')&&validId(f.slice(0,-5))).map(f=>f.slice(0,-5))
  }
  async function forget(id) {
    await folder(base)
    const record=await load(id)
    await rm(pointer(id),{force:true})
    await discard(record)
  }
  return {save,load,stage,verify,discard,saved,forget}
}
