import { constants } from 'node:fs'
import { open, readlink, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

// This handler is only registered in managed Linux containers. It streams
// an existing file from a recorded delivery, never a browser-supplied path.
function inside(dir, path) {
  const part = relative(dir,path)
  return part && !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

function requireValue(value) {
  if (!value) throw new Error('Unavailable delivery')
}

export function coordinates(raw) {
  const params = new URL(raw,'http://workthink').searchParams
  const sessionId = params.get('sessionId')
  const number = key => {
    const value = params.get(key)
    requireValue(/^(?:0|[1-9]\d{0,14})$/.test(value))
    return Number(value)
  }
  requireValue(params.size === 3 && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId ?? ''))
  return {sessionId,seq:number('seq'),index:number('index')}
}

export async function recordedFile(ctx, user, {sessionId,seq,index}, signal) {
  requireValue(user && !user.isAdmin && user.personalRoot &&
    ctx.dshLoginOwnership.lookup(sessionId) === user.username)
  const {target} = await ctx.sessionQuery.readEvent({sessionId,seq,before:0,after:0},signal)
  requireValue(target.type === 'deliverables/presented' && Array.isArray(target.data?.files))
  const path = target.data.files[index]?.path
  requireValue(typeof path === 'string' && path.length && path.length <= 4096 && !path.includes('\0'))
  const session = ctx.sessions.get(sessionId)
  const cwd = session?.header?.cwd
  const root = user.personalRoot
  requireValue(cwd && isAbsolute(cwd) && isAbsolute(root) && (cwd === root || inside(root,cwd)))
  const file = resolve(cwd,path)
  requireValue(inside(cwd,file) && (await realpath(file)) === file)
  return file
}

export async function download(ctx,req,res) {
  let handle
  const controller = new AbortController()
  res.once('close',()=>controller.abort())
  try {
    requireValue(req.method === 'GET' && req.headers['sec-fetch-site'] === 'same-origin')
    const current = () => ctx.workthinkOfficeLogin.current(req.headers)
    const user = current()
    const key = coordinates(req.url)
    const file = await recordedFile(ctx,user,key,controller.signal)
    handle = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    // Check the open descriptor too, in case the directory changed between
    // resolving the event and opening the file.
    requireValue(stat.isFile() && stat.nlink === 1 && (await readlink('/proc/self/fd/'+handle.fd)) === file)
    const live = current()
    requireValue(live && live.username === user.username && !live.isAdmin &&
      ctx.dshLoginOwnership.lookup(key.sessionId) === user.username)
    const name = encodeURIComponent(basename(file)).replaceAll("'",'%27')
    res.writeHead(200,{
      'content-type':'application/octet-stream','content-length':stat.size,
      'content-disposition':"attachment; filename=\"download\"; filename*=UTF-8''" + name,
      'cache-control':'private, no-store','x-content-type-options':'nosniff',
      'cross-origin-resource-policy':'same-origin',
    })
    if (!stat.size) return res.end()
    await pipeline(handle.createReadStream({end:stat.size-1}),res,{signal:controller.signal})
  } catch {
    if (res.headersSent || res.destroyed) return res.destroy()
    res.writeHead(404,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'})
    res.end('无法下载该文件，请确认它仍在当前会话的工作区内。')
  } finally { await handle?.close().catch(()=>{}) }
}

export function registerDownloads(ctx) {
  ctx.effect(()=>ctx.webServer.register({
    kind:'exact',path:'/workthink/delivery',handler:(req,res)=>download(ctx,req,res),
  }),'workthink: personal delivery download')
}
