import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { create, list } from 'tar'
import { gunzipSync } from 'node:zlib'
import { once } from 'node:events'
import { bundleFiles, manifest, sha } from './release.js'

// Pack only the known entry and checked public files. Neither the admin host
// nor the DSH host imports a script supplied by a browser.
export async function pack(app,revision) {
  if (app.kind==='official') return {digest:sha(JSON.stringify(app)),archive:null}
  const dir=await mkdtemp(join(tmpdir(),'workthink-app-'))
  try {
    const files=bundleFiles(app,revision)
    for(const [name,data] of Object.entries(files)) await writeFile(join(dir,name),data,{flag:'wx',mode:0o644})
    await create({cwd:dir,prefix:'package',file:join(dir,'app.tgz'),gzip:true,
      portable:true,noMtime:true},Object.keys(files))
    const archive=await readFile(join(dir,'app.tgz'))
    return {archive,digest:sha(archive)}
  } finally { await rm(dir,{recursive:true,force:true}) }
}

// Inspect in memory. No extraction to user-controlled paths or execution of
// imported code. The server repacks a canonical release after the preview.
export async function inspectBundle(base64) {
  const invalid=()=>{throw Error('Invalid application bundle')}
  if(typeof base64!=='string'||base64.length>196608||!base64.length)invalid()
  const input=Buffer.from(base64,'base64')
  if(input.toString('base64')!==base64)invalid()
  const raw=gunzipSync(input,{maxOutputLength:768*1024})
  if(raw.toString('ascii',257,262)!=='ustar'||raw.toString('ascii',0,8)!=='package/')invalid()
  const entries=new Map()
  let refused=false
  const parser=list({strict:true,onReadEntry:entry=>{
    const name=entry.path.slice('package/'.length)
    if(!entry.path.startsWith('package/')||entry.type!=='File'||entry.linkpath||entry.size>256*1024||
      !['package.json','index.js','cordis.patch.yml','SKILL.md'].includes(name)||entries.has(name)) {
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
  const app=manifest(pkg.workthink)
  if(app.kind!=='custom'||!/^[1-9]\d{0,8}\.0\.0$/.test(pkg.version))invalid()
  const expected=bundleFiles(app,parseInt(pkg.version,10))
  if(entries.size!==Object.keys(expected).length)invalid()
  for(const [name,value] of Object.entries(expected)) {
    if(!entries.has(name)||!Buffer.concat(entries.get(name)).equals(Buffer.from(value)))invalid()
  }
  return app
}

if(import.meta.main) {
  const [, ,source,destination]=process.argv
  if(!source||!destination)throw Error('用法 npm run app:pack -- app.json app.tgz')
  const app=manifest(JSON.parse(await readFile(source,'utf8')))
  if(app.kind!=='custom')throw Error('官方应用无需打包。')
  const {archive,digest}=await pack(app,1)
  await inspectBundle(archive.toString('base64'))
  await writeFile(destination,archive,{flag:'wx'})
  console.log(app.title,digest)
}
