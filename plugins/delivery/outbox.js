import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, fsyncSync, mkdtempSync, openSync, readdirSync, readlinkSync,
  readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { open, readdir, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export const maxFileBytes=64*1024*1024
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const key=meta=>hash(meta.kind+'\0'+meta.name)
const batchName=/^([\w-]{1,128})\.(\d{1,15})\.batch$/
const entryName=/^(0|[1-9]\d?)\.([a-f0-9]{64})\.queued$/
const originalName=/^([a-f0-9]{64})\.([a-f0-9]{64})\.queued$/
const originalReceipt=(source,name)=>hash(source)+'.'+key({kind:'original',name})+'.queued'
const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK

function checkOutbox(directory) {
  if(realpathSync(directory)!==directory) throw Error('unexpected outbox')
}

export function interruptedBatch(directory) {
  checkOutbox(directory)
  for(const item of readdirSync(directory,{withFileTypes:true})) {
    if(!/^\.present-[a-zA-Z0-9]{6}$/.test(item.name)) continue
    if(!item.isDirectory()) return true
    // A crash before the first byte or after cancellation can leave an
    // empty staging directory. Never recursively remove staged content.
    try {rmdirSync(join(directory,item.name))}
    catch {return true}
  }
  return false
}

// One DSH process per home. Reserve the position durably before exposing
// the receipt. Crashes can leave gaps, but never reorder two captures.
export function nextSequence(directory) {
  const path=join(directory,'sequence')
  let current=0
  try {
    const fd=openSync(path,flags)
    try {
      const stat=fstatSync(fd)
      if(!stat.isFile()||stat.size<1||stat.size>16) throw Error('Invalid snapshot sequence')
      const digits=Buffer.alloc(stat.size)
      if(readSync(fd,digits)!==stat.size||!/^\d+$/.test(digits.toString())) throw Error('Invalid snapshot sequence')
      current=Number(digits.toString())
    } finally {closeSync(fd)}
  }
  catch(error) {if(error.code!=='ENOENT') throw error}
  if(!Number.isSafeInteger(current+1)||current<0) throw Error('Invalid snapshot sequence')
  const temp=path+'.'+randomUUID()+'.tmp'
  try {
    writeFileSync(temp,String(current+1),{flag:'wx',mode:0o600,flush:true})
    renameSync(temp,path)
  } catch(error) {
    try {unlinkSync(temp)} catch {}
    throw error
  }
  return current+1
}

// Copy from a pinned descriptor. A mutable working file is never consulted
// again when publication or a later upload has to be retried.
function capture(directory,path,meta,target,expected) {
  if (realpathSync(path)!==path) throw Error('noncanonical')
  const fd=openSync(path,flags)
  try {
    const stat=fstatSync(fd)
    if (!stat.isFile() || stat.size>maxFileBytes || (!expected && stat.nlink!==1) ||
        (process.platform==='linux' && readlinkSync('/proc/self/fd/'+fd)!==path)) throw Error('unsupported')
    // Reserve the fixed-width SHA field. Stream at most the original size,
    // with one bounded buffer, even if a writer keeps appending to the file.
    const sequence=nextSequence(directory)
    const header=sha256=>Buffer.from(JSON.stringify({...meta,name:basename(path),sha256,sequence})+'\n')
    const sink=openSync(target,'wx',0o600)
    try {
      writeFileSync(sink,header('0'.repeat(64)))
      const checksum=createHash('sha256')
      const chunk=Buffer.allocUnsafe(Math.min(stat.size,1024*1024))
      let left=stat.size
      while(left) {
        const n=readSync(fd,chunk,0,Math.min(chunk.length,left))
        if(!n) throw Error('short snapshot')
        const part=chunk.subarray(0,n)
        checksum.update(part)
        writeFileSync(sink,part)
        left-=n
      }
      const end=fstatSync(fd)
      const sha256=checksum.digest('hex')
      if (stat.ctimeMs!==end.ctimeMs || end.mtimeMs!==stat.mtimeMs ||
          end.size!==stat.size || (expected && sha256!==expected)) throw Error('changed')
      const final=header(sha256)
      if(writeSync(sink,final,0,final.length,0)!==final.length) throw Error('short header')
      fsyncSync(sink)
    } finally {closeSync(sink)}
  } finally {closeSync(fd)}
}

function savedMarker(path) {
  const stat=lstatSync(path,{throwIfNoEntry:false})
  if(!stat)return false
  if(!stat.isFile()||stat.nlink!==1||stat.size)throw Error('invalid saved marker')
  return true
}

export function captureOriginal(directory,path,source,expected) {
  checkOutbox(directory)
  const temp=join(directory,randomUUID()+'.tmp')
  try {
    capture(directory,path,{kind:'original',source,size:1},temp,expected)
    renameSync(temp,join(directory,originalReceipt(source,basename(path))))
  } catch(error) {
    try {unlinkSync(temp)} catch {}
    throw error
  }
}

// Visit only the expected shard / content hash / filename layout. A missing
// or unreadable subtree must not hide healthy uploads on a different branch.
export async function scanOriginals(directory,uploads,legacyHints=new Map()) {
  checkOutbox(directory)
  let ok=true
  const children=async path=>{
    try {return await readdir(path,{withFileTypes:true})}
    catch(error) {
      if(path!==uploads||error.code!=='ENOENT')ok=false
      return []
    }
  }
  for(const shard of await children(uploads)){
    if(!/^[a-f0-9]{2}$/.test(shard.name))continue
    if(!shard.isDirectory()){ok=false;continue}
    const base=join(uploads,shard.name)
    for(const item of await children(base)){
      if(!/^[a-f0-9]{64}$/.test(item.name)||!item.name.startsWith(shard.name))continue
      if(!item.isDirectory()){ok=false;continue}
      const folder=join(base,item.name)
      for(const file of await children(folder)){
        const source='upload:'+hash([shard.name,item.name,file.name].join('/'))
        const prefix=join(directory,hash(source))
        try {
          // Pre-upgrade receipt names contained only the source hash. Recover
          // a name hint if the corresponding attachment is still present.
          if(existsSync(prefix+'.queued')) {
            legacyHints.set(hash(source)+'.queued',key({kind:'original',name:file.name}))
            continue
          }
          if(savedMarker(prefix+'.saved')||existsSync(join(directory,originalReceipt(source,file.name))))continue
          if(!file.isFile())throw Error('invalid upload')
          captureOriginal(directory,join(folder,file.name),source,item.name)
        } catch {ok=false}
      }
    }
  }
  return ok
}

// The native event sequence is only known after present is accepted. Keep
// all bytes private until then. One rename makes the whole batch drainable.
export function prepareBatch(directory,paths) {
  checkOutbox(directory)
  const stage=mkdtempSync(join(directory,'.present-'))
  const targets=[]
  const discard=()=>{
    for (const target of targets) try {unlinkSync(target)} catch {}
    try {rmdirSync(stage)} catch {}
  }
  try {
    const meta={kind:'result',size:paths.length}
    for (const [index,path] of paths.entries()) {
      const digest=key({...meta,name:basename(path)})
      const target=join(stage,index+'.'+digest+'.queued')
      targets.push(target)
      capture(directory,path,meta,target)
    }
    return {discard,publish(session,seq) {
      const name=session+'.'+seq+'.batch'
      if (!batchName.test(name) || realpathSync(stage)!==stage) throw Error('invalid batch')
      renameSync(stage,join(directory,name))
    }}
  } catch(error) {
    discard()
    throw error
  }
}

// Return paths only for regular receipts. A damaged item carries name hashes
// instead of a path so it can hold back collisions without being opened.
export async function queuedSnapshots(directory) {
  checkOutbox(directory)
  const files=[]
  for(const item of await readdir(directory,{withFileTypes:true})) {
    const original=originalName.exec(item.name)
    if(original||/^[a-f0-9]{64}\.queued$/.test(item.name)) {
      files.push(item.isFile()?item.name:{blocked:original?[original[2]]:[]})
      continue
    }
    if(!batchName.test(item.name)||!item.isDirectory()) {
      if(/\.(batch|queued)$/.test(item.name))files.push({blocked:[]})
      continue
    }
    const folder=join(directory,item.name)
    try {
      const names=await readdir(folder,{withFileTypes:true})
      if(!names.length){await rmdir(folder);continue}
      const entries=names.map(file=>entryName.exec(file.name))
      if(names.some((file,i)=>!file.isFile()||!entries[i])||
          new Set(entries.map(entry=>entry[1])).size!==names.length) {
        files.push({blocked:entries.filter(Boolean).map(entry=>entry[2])})
        continue
      }
      for(const file of names)files.push(join(item.name,file.name))
    } catch(error) {if(error.code!=='ENOENT')files.push({blocked:[]})}
  }
  return files
}

async function receipt(directory,file) {
  const path=join(directory,file)
  const handle=await open(path,flags)
  try {
    // Avoid keeping a whole batch of large files in memory just to sort it.
    const buffer=Buffer.alloc(4097)
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0)
    const end=buffer.subarray(0,bytesRead).indexOf(10)
    if (end<1) throw Error('Invalid snapshot header')
    const header=buffer.subarray(0,end)
    const meta=JSON.parse(header.toString())
    if(!['original','result'].includes(meta.kind)||typeof meta.name!=='string') throw Error('invalid receipt')
    const original=originalName.exec(file)
    if(original&&(meta.kind!=='original'||key(meta)!==original[2]||hash(meta.source)!==original[1]))
      throw Error('invalid original receipt')
    const legacy=meta.sequence===undefined
    if(!legacy&&(!Number.isSafeInteger(meta.sequence)||meta.sequence<=0)) throw Error('invalid order')
    const order=legacy?(await handle.stat()).mtimeMs:meta.sequence
    const batch=batchName.exec(dirname(file))
    if(batch) {
      const entry=entryName.exec(basename(file))
      if(!entry || key(meta)!==entry[2] || meta.kind!=='result') throw Error('invalid batch receipt')
      meta.batch=batch[1]+':'+batch[2]
      meta.source=meta.batch+':'+entry[1]
    }
    return {file,path,meta,header,legacy,order,batch}
  } finally {await handle.close()}
}

export async function drainSnapshots(directory,files,send,legacyHints=new Map()) {
  const records=[]
  const blocked=new Set(),held=new Set()
  let ok=true
  for(const file of files) {
    if(typeof file!=='string'){
      ok=false
      for(const digest of file.blocked)blocked.add(digest)
      continue
    }
    try {records.push(await receipt(directory,file))}
    catch {
      // Legacy flat receipts lack a separate name hint. Keep the bad bytes
      // and report the fault even when their identity cannot be recovered.
      const digest=(entryName.exec(basename(file))??originalName.exec(file))?.[2]??legacyHints.get(file)
      if(digest)blocked.add(digest)
      if(batchName.test(dirname(file)))held.add(dirname(file))
      ok=false
    }
  }
  records.sort((a,b)=>Number(b.legacy)-Number(a.legacy)||a.order-b.order||a.file.localeCompare(b.file))
  for (const {path,meta,header,batch} of records) {
    const digest=key(meta)
    if(blocked.has(digest)||(batch&&held.has(batch[0]))) {
      blocked.add(digest)
      if(batch)held.add(batch[0])
      continue
    }
    try {
      const handle=await open(path,flags)
      let raw
      try {
        const stat=await handle.stat()
        if(!stat.isFile()||stat.size>maxFileBytes+4097) throw Error('invalid receipt')
        raw=await handle.readFile()
      } finally {await handle.close()}
      if(!raw.subarray(0,header.length).equals(header)||raw[header.length]!==10) throw Error('Changed receipt')
      await send(batch?Buffer.from(JSON.stringify(meta)):header,raw.subarray(header.length+1))
      if(meta.kind==='original') {
        const marker=join(directory,hash(meta.source)+'.saved')
        if(!savedMarker(marker))writeFileSync(marker,'',{flag:'wx',mode:0o600})
      }
      await unlink(path)
      if(batch) await rmdir(dirname(path)).catch(error=>{if(error.code!=='ENOTEMPTY')throw error})
    } catch {
      ok=false
      blocked.add(digest)
      if(batch)held.add(batch[0])
    }
  }
  return ok
}
