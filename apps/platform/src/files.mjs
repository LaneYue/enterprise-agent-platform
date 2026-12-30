import { createServer } from 'node:http'
import { derive, digest, event, transaction } from './shared.mjs'
import { HttpError } from './store.mjs'
import { agentSkills } from './skills.mjs'
import { appRequest } from './apps.mjs'
import { serveMcp } from '../../../mcp/gateway/service.mjs'

const maxBytes=64*1024*1024
const expired=()=>new HttpError(409,'工作区已变更，请重新进入。')
const check=(condition,status=400)=>{ if(!condition) throw new HttpError(status,'文件请求无效。') }

// Keep running transfers out of idle reclamation. Expiring leases are safe
// after a gateway crash, and a stopped generation cannot open a new one.
export async function touch(db,row) {
  const active=await db.query(`UPDATE workspaces SET last_active_at=now(),pending_at=NULL
    WHERE id=$1 AND generation=$2 AND state='ready'`,[row.id,row.generation])
  if (!active.rowCount) throw expired()
}

export async function transfer(pool,row,res) {
  const id=await transaction(pool,async db=>{
    await touch(db,row)
    const {rows:[entry]}=await db.query('INSERT INTO transfers(workspace_id,generation) VALUES($1,$2) RETURNING id',
      [row.id,row.generation])
    return entry.id
  })
  const timer=setInterval(()=>pool.query("UPDATE transfers SET expires_at=now()+interval '2 minutes' WHERE id=$1",[id])
    .catch(()=>res.destroy()),30000)
  timer.unref()
  const release=()=>{
    clearInterval(timer)
    pool.query('DELETE FROM transfers WHERE id=$1',[id]).catch(()=>{})
  }
  if(res.destroyed) release()
  else res.once('close',release)
}

export function validMeta(meta) {
  if (!meta || typeof meta.name!=='string' || !meta.name.length || meta.name.length>255 ||
      /[\\/\0-\x1f\x7f]/.test(meta.name) || ['.','..'].includes(meta.name) ||
      typeof meta.source!=='string' || !/^[\w:.-]{1,220}$/.test(meta.source)) return false
  if (meta.kind==='original') return !meta.batch && meta.size===1
  return meta.kind==='result' && typeof meta.batch==='string' && /^[\w-]{1,128}:\d{1,15}$/.test(meta.batch) &&
    Number.isInteger(meta.size) && meta.size>=1 && meta.size<=100 && meta.source.startsWith(meta.batch+':') &&
    /^(0|[1-9]\d?)$/.test(meta.source.slice(meta.batch.length+1)) &&
    Number(meta.source.slice(meta.batch.length+1))<meta.size
}

export async function archive(pool,row,meta,bytes) {
  check(validMeta(meta) && Buffer.isBuffer(bytes))
  check(bytes.length<=maxBytes,413)
  const sha=digest(bytes)
  check(meta.sha256===sha,422)
  return transaction(pool,async db=>{
    // The row lock serializes both the quota and revision number for one
    // owner. Retries of the same event must have exactly the same content.
    await touch(db,row)
    const {rows:[prior]}=await db.query(`SELECT id,sha256,name,batch_size FROM file_versions
      WHERE owner_id=$1 AND kind=$2 AND source=$3`,[row.owner_id,meta.kind,meta.source])
    if (prior) {
      check(prior.sha256===sha && prior.name===meta.name && prior.batch_size===meta.size,409)
      return prior.id
    }
    if (meta.batch) {
      const batch=await db.query('SELECT batch_size FROM file_versions WHERE owner_id=$1 AND batch=$2 LIMIT 1',
        [row.owner_id,meta.batch])
      check(!batch.rowCount || batch.rows[0].batch_size===meta.size,409)
    }
    const {rows:[space]}=await db.query(`SELECT archive_mib*1048576::bigint AS capacity,
      (SELECT COALESCE(sum(size_bytes),0) FROM file_versions WHERE owner_id=$1) AS used FROM runtime_policy`,[row.owner_id])
    check(Number(space.used)+bytes.length<=Number(space.capacity),507)
    const {rows:[saved]}=await db.query(`INSERT INTO file_versions
      (owner_id,kind,name,source,revision,sha256,size_bytes,bytes,batch,batch_size)
      SELECT $1,$2,$3,$4,1+COALESCE(max(revision),0),$5,$6,$7,$8,$9 FROM file_versions
        WHERE owner_id=$1 AND kind=$2 AND name=$3 RETURNING id`,
    [row.owner_id,meta.kind,meta.name,meta.source,sha,bytes.length,bytes,meta.batch??null,meta.size])
    await event(db,row.owner_id,'archived_'+meta.kind,row.generation)
    return saved.id
  })
}

async function read(req,limit) {
  const parts=[]
  let total=0
  for await (const part of req) {
    total+=part.length
    check(total<=limit,413)
    parts.push(part)
  }
  return Buffer.concat(parts)
}

// This listener has no published host port. Each managed instance knows
// only its own short-lived upload capability, rotated at every wake.
export function internalServer(pool,key,gateway) {
  let writes=0
  return createServer(async (req,res)=>{
    try {
      check(req.method==='POST' && !req.headers.origin,403)
      const path=/^\/internal\/([0-9a-f-]{36})\/([0-9]{1,9})\/(pulse|snapshot|catalog|skill|mcp|connector-session|app-index|app-package|app-check|app-report)$/.exec(req.url)
      check(path && req.headers.authorization==='Bearer '+derive(key,'ingest',path[1]+':'+path[2]),403)
      if (path[3]==='connector-session') {
        const tokenHash=(await read(req,64)).toString('utf8')
        const route={id:path[1],generation:Number(path[2]),address:req.socket.remoteAddress}
        check(await gateway?.connectorSession(route,tokenHash),403)
        res.writeHead(204,{'cache-control':'no-store'}).end()
        return
      }
      const {rows:[row]}=await pool.query(`SELECT w.id,w.owner_id,w.generation,w.runtime_busy FROM workspaces w
        JOIN employees e ON e.id=w.owner_id WHERE w.id=$1 AND w.generation=$2 AND e.enabled
        AND w.state='ready' AND w.address=$3::inet`,[path[1],path[2],req.socket.remoteAddress])
      check(row,403)
      if(path[3].startsWith('app-')) {
        const result=await appRequest(pool,row,path[3],JSON.parse((await read(req,512)).toString()))
        res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
        res.end(JSON.stringify(result))
        return
      }
      if (path[3]==='mcp') {
        await serveMcp(pool,row,req,res,await read(req,32768))
        return
      }
      if (path[3]==='catalog' || path[3]==='skill') {
        // Polling the skill index is not employee activity. Do not extend
        // the session or keep an idle personal container running.
        const name=(await read(req,128)).toString()
        const body=await agentSkills(pool,row,path[3]==='skill'?name:undefined)
        res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
        res.end(JSON.stringify(body))
        return
      }
      if(path[3]==='pulse') {
        const {busy,pending,error,changed,occurrence=null}=JSON.parse((await read(req,1024)).toString())
        check(typeof busy==='boolean' && typeof error==='boolean' && typeof changed==='boolean' &&
          Number.isInteger(pending) && pending>=0 && pending<=100000)
        check(occurrence===null || (typeof occurrence.key==='string' && /^[a-f0-9]{64}$/.test(occurrence.key) &&
          typeof occurrence.at==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(occurrence.at) &&
          Number.isFinite(Date.parse(occurrence.at)) && new Date(occurrence.at).toISOString()===occurrence.at))
        await pool.query(`UPDATE workspaces SET pulse_at=now(),runtime_busy=$3,archive_pending=$4,archive_error=$5,
          automation_at=$7,automation_key=$8,
          last_active_at=CASE WHEN $6 THEN now() ELSE last_active_at END,
          pending_at=CASE WHEN $6 THEN NULL ELSE pending_at END
          WHERE id=$1 AND generation=$2 AND state='ready'`,
        [row.id,row.generation,busy,pending,error,changed||busy||pending>0,occurrence?.at,occurrence?.key])
      } else {
        check(writes<4,429)
        writes++
        try {
          const meta=JSON.parse(Buffer.from(req.headers['x-workthink-snapshot'],'base64url').toString())
          check(validMeta(meta) && Number(req.headers['content-length'])<=maxBytes)
          await transfer(pool,row,res)
          await archive(pool,row,meta,await read(req,maxBytes))
        } finally { writes-- }
      }
      res.writeHead(204).end()
    } catch(err) {
      if (!res.destroyed) res.writeHead(err instanceof HttpError ? err.status : 503).end()
    }
  })
}

// Never show a partial batch, even after a crash or out-of-space failure.
const complete = `(f.batch IS NULL OR f.batch_size=(SELECT count(*) FROM file_versions all_files
  WHERE all_files.owner_id=f.owner_id AND all_files.batch=f.batch))`
const fields='f.id,f.kind,f.name,f.revision,f.sha256,f.size_bytes,f.created_at'
export async function listFiles(db,owner,offset=0) {
  check(Number.isSafeInteger(offset) && offset>=0 && offset<=10000000)
  const {rows}=await db.query(`SELECT `+fields+` FROM file_versions f WHERE f.owner_id=$1 AND `+complete+
    ' ORDER BY f.created_at DESC,f.id DESC LIMIT 51 OFFSET $2',[owner,offset])
  return {files:rows.slice(0,50),more:rows.length>50}
}

export function byteRange(range,size) {
  if (range===undefined) return [0,size]
  const m=/^bytes=(\d*)-(\d*)$/.exec(range)
  if (!m || !size || (!m[1] && !m[2])) return null
  const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
  const end=m[1] && m[2]?Math.min(size,Number(m[2])+1):size
  return start<end && Number.isSafeInteger(start) && Number.isSafeInteger(end) ? [start,end]:null
}

export async function serveFile(pool,row,req,res,id,source) {
  const condition=id?'f.id=$2':'f.source=$2 AND f.kind=\'result\''
  const {rows:[record]}=await pool.query('SELECT '+fields+' FROM file_versions f WHERE f.owner_id=$1 AND '+
    condition+' AND '+complete,[row.owner_id,id||source])
  if (!record) return false
  const etag='"'+record.sha256+'"'
  const range=req.headers['if-range'] && req.headers['if-range']!==etag ? undefined:req.headers.range
  const size=record.size_bytes
  const part=byteRange(range,size)
  if(!part) {res.writeHead(416,{'content-range':'bytes */'+size}).end();return true}
  const [start,end]=part
  const name=encodeURIComponent(record.name).replaceAll("'",'%27')
  await transfer(pool,row,res)
  const headers={'content-type':'application/octet-stream','content-length':end-start,'accept-ranges':'bytes',etag,
    'cross-origin-resource-policy':'same-origin','cache-control':'private, no-store',
    'content-disposition':"attachment; filename=\"download\"; filename*=UTF-8''"+name}
  if(range) headers['content-range']='bytes '+start+'-'+(end-1)+'/'+size
  res.writeHead(range?206:200,headers)
  if(req.method==='HEAD') { res.end();return true }
  for(let at=start;at<end && !res.destroyed;at+=1024*1024) {
    const {rows:[piece]}=await pool.query(`SELECT substring(f.bytes FROM $3::int FOR $4::int) AS data
      FROM file_versions f JOIN login_sessions s ON f.owner_id=s.owner_id JOIN employees e ON e.id=s.owner_id
      JOIN workspaces w ON w.owner_id=e.id WHERE f.id=$1 AND s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
      AND e.enabled AND w.generation=s.generation AND w.state='ready'`,
    [record.id,row.sid,at+1,Math.min(1024*1024,end-at)])
    if(!piece) { res.destroy();return true }
    if (!res.write(piece.data) && !res.destroyed) await new Promise(resolve=>{
      const complete=()=>{res.off('drain',complete);res.off('close',complete);resolve()}
      res.once('drain',complete);res.once('close',complete)
    })
  }
  res.end()
  return true
}
