import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'

// One DSH process per home. Reserve the position durably before exposing
// the receipt. Crashes can leave gaps, but never reorder two captures.
export function nextSequence(directory) {
  const path=join(directory,'sequence')
  let current=0
  try {current=Number(readFileSync(path,'utf8'))}
  catch(error) {if(error.code!=='ENOENT') throw error}
  if(!Number.isSafeInteger(current+1)||current<0) throw Error('Invalid snapshot sequence')
  const temp=path+'.'+randomUUID()+'.tmp'
  writeFileSync(temp,String(current+1),{flag:'wx',mode:0o600,flush:true})
  renameSync(temp,path)
  return current+1
}

async function receipt(directory,file) {
  const path=join(directory,file)
  const handle=await open(path,'r')
  try {
    // Avoid keeping a whole batch of large files in memory just to sort it.
    const buffer=Buffer.alloc(4097)
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0)
    const end=buffer.subarray(0,bytesRead).indexOf(10)
    if (end<1) throw Error('Invalid snapshot header')
    const header=buffer.subarray(0,end)
    const meta=JSON.parse(header.toString())
    const legacy=meta.sequence===undefined
    const order=legacy?(await handle.stat()).mtimeMs:meta.sequence
    return {file,path,meta,header,legacy,order}
  } finally {await handle.close()}
}

export async function drainSnapshots(directory,files,send) {
  const records=[]
  for(const file of files) records.push(await receipt(directory,file))
  records.sort((a,b)=>Number(b.legacy)-Number(a.legacy)||a.order-b.order||a.file.localeCompare(b.file))
  const blocked=new Set()
  for (const {path,meta,header} of records) {
    const key=meta.kind+'\0'+meta.name
    if(blocked.has(key)) continue
    try {
      const raw=await readFile(path)
      if(!raw.subarray(0,header.length).equals(header)||raw[header.length]!==10) throw Error('Changed receipt')
      await send(header,raw.subarray(header.length+1))
      if(meta.kind==='original') writeFileSync(path.slice(0,-'.queued'.length)+'.saved','',{mode:0o600})
      await unlink(path)
    } catch {blocked.add(key)}
  }
  return blocked.size===0
}
