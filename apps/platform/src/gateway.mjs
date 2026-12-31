import { request } from 'node:http'
import { isIPv4 } from 'node:net'
import { pipeline } from 'node:stream'
import { internalPassword, internalUsername } from './internal-login.mjs'
import { digest } from './shared.mjs'
import { HttpError, activeSessions } from './store.mjs'

// Validate both sides independently. Never turn a browser Host, URL, cookie
// or workspace parameter into an upstream connection target.
export function target(address) {
  if (!isIPv4(address) || !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address)) {
    throw new HttpError(503, '个人工作区尚未就绪。')
  }
  return address + ':3080'
}

const oauthCallbackPattern = /^\/mcp\/oauth\/callback\/[a-f0-9]{64}$/
export const isOAuthCallback = path => oauthCallbackPattern.test(path)

export function oauthCallbackQuery(query) {
  if (typeof query !== 'string' || Buffer.byteLength(query) > 8192) {
    throw new HttpError(400,'应用授权返回参数无效。')
  }
  const received = new URLSearchParams(query)
  const callback = new URLSearchParams()
  for (const name of ['state','code','error','iss']) {
    const values = received.getAll(name)
    if (values.length > 1 || values[0] === '' || /[\x00-\x1f\x7f]/.test(values[0] ?? '')) {
      throw new HttpError(400,'应用授权返回参数无效。')
    }
    if (values.length) callback.set(name,values[0])
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(callback.get('state') ?? '') || callback.has('code') === callback.has('error')) {
    throw new HttpError(400,'应用授权返回参数无效。')
  }
  return callback
}

export function allowedPath(url, upgrade = false) {
  let path
  try { path = decodeURIComponent(url.pathname) } catch { return false }
  if (/[\\\0\r\n]/.test(path) || path.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return false
  if (upgrade) return path === '/api/remote.mux' || path.startsWith('/sidebar/ws/')
  if (/^\/api\/auth(?:\/|$)/i.test(path)) return ['/api/auth/me','/api/auth/capabilities'].includes(path)
  if (/^\/api\/(?:pair|connect|remote-ui|token)(\/|$)/i.test(path)) return false
  return path === '/' || path === '/open-in-app/apps' ||
    /^\/(?:api|sidebar|assets|plugins|client|office)\//.test(path) ||
    /^\/workthink\/office\/(?:edit|view\.js|surface\.js|office\.css)$/.test(url.pathname) ||
    /^\/workthink\/office\/better\/(?:index\.(?:js|css)|licenses\.txt|assets\/[\w-]{8}\.(?:js|json|wasm|zst))$/.test(url.pathname) ||
    /^\/(?:manifest\.webmanifest|favicon(?:-dark)?\.svg|favicon\.ico|apple-touch-icon\.png|icon-[\w-]+\.png)$/.test(path)
}

export function forwardedHeaders(headers, address, cookie, upgrade = false) {
  const host = target(address)
  const result = { host, cookie }
  if (headers.origin) result.origin = 'http://' + host
  for (const name of ['accept','accept-language','content-type','content-length','range','if-range',
    'if-match','if-none-match','if-modified-since','content-encoding','user-agent','sec-fetch-site',
    'sec-fetch-mode','sec-fetch-dest','x-workthink-office','x-workthink-package']) {
    if (headers[name] !== undefined) result[name] = headers[name]
  }
  if (upgrade) {
    result.connection = 'Upgrade'
    result.upgrade = 'websocket'
    for (const name of ['sec-websocket-key','sec-websocket-version','sec-websocket-protocol','sec-websocket-extensions']) {
      if (headers[name]) result[name] = headers[name]
    }
  }
  return result
}

export function responseHeaders(headers, path) {
  const result = { 'cache-control':'private, no-store', 'referrer-policy':'same-origin',
    'x-content-type-options':'nosniff', 'x-frame-options':'SAMEORIGIN' }
  for (const name of ['content-type','content-length','content-encoding','content-language',
    'content-disposition','accept-ranges','content-range','etag','last-modified','content-security-policy',
    'cross-origin-resource-policy','cross-origin-opener-policy','cross-origin-embedder-policy']) {
    if (headers[name] !== undefined) result[name] = headers[name]
  }
  if (path === '/workthink/office/edit' && headers['content-type'] === 'image/png') {
    for (const name of ['x-office-frame','x-office-top']) {
      if (/^\d+$/.test(headers[name])) result[name] = headers[name]
    }
    if (headers['x-office-grid']) {
      try {
        const {rows,columns,scale,cell} = JSON.parse(headers['x-office-grid'])
        if ([rows,columns].every(axis => Array.isArray(axis) && axis.length <= 256 &&
          axis.every(item => Array.isArray(item) && item.length === 2 && Number.isSafeInteger(item[0]) &&
            typeof item[1] === 'string' && /^[A-Z0-9]{0,8}$/.test(item[1])))) {
          const grid = {rows,columns}
          if (Number.isFinite(scale) && scale >= 1/160 && scale <= 1) grid.scale = scale
          if (Array.isArray(cell) && cell.length === 6 && cell.every(n => Number.isSafeInteger(n) && n >= 0)) {
            // Native twip coordinates are signed 32-bit. XLSX indices are zero-based.
            const [x,y,width,height,column,row] = cell
            if (width && height && x + width <= 0x7fffffff && y + height <= 0x7fffffff &&
              column < 16384 && row < 1048576) grid.cell = cell
          }
          result['x-office-grid'] = JSON.stringify(grid)
        }
      } catch { /* Discard invalid labels without dropping the rendered sheet. */ }
    }
  }
  return result
}

// Only a per-workspace password is sent to DSH. The platform login, employee
// password, admin credentials, and other origin's cookies stay outside.
async function signIn(row, key) {
  const origin = 'http://' + target(row.address)
  const call = async (path, options = {}) => fetch(origin + path, {
    ...options, redirect:'error', signal:AbortSignal.timeout(8000),
  })
  const login = await call('/api/auth/login', {
    method:'POST', headers:{origin, 'content-type':'application/json'},
    body:JSON.stringify({username:internalUsername(row),password:internalPassword(key,row)}),
  })
  const cookie = login.headers.getSetCookie().find(c => c.startsWith('dsh_session='))?.split(';')[0]
  await login.body?.cancel()
  if (!login.ok || !cookie) throw new Error('Internal session unavailable')
  const identity = await call('/api/auth/me', {headers:{cookie}})
  const user = await identity.json()
  if (!identity.ok || user.username !== internalUsername(row) || user.isAdmin !== false) throw new Error('Internal identity unavailable')
  const home = await call('/', {headers:{cookie}})
  await home.body?.cancel()
  if (!home.ok) throw new Error('Internal home unavailable')
  return cookie
}

function closeSession(entry) {
  entry.closed = true
  for (const channel of entry.channels) channel.destroy()
  entry.channels.clear()
  // On a routing change the IP might already have been reallocated. Only
  // log out against a still-current route on explicit logout.
}

export class Gateway {
  entries = new Map()
  constructor(pool, key) {
    this.pool = pool
    this.key = key
    this.timer = setInterval(() => this.sweep(), 1200)
    this.timer.unref()
  }

  async sweep() {
    if (this.sweeping || !this.entries.size) return
    this.sweeping = true
    const before = new Map(this.entries)
    try {
      const live = await activeSessions(this.pool, [...before.keys()])
      for (const row of live) {
        const entry = before.get(row.sid)
        if (entry?.address === row.address && entry.generation === row.generation && entry.id === row.id) before.delete(row.sid)
      }
    } catch { /* fail closed on loss of authorization state */ }
    finally {
      for (const [sid, entry] of before) if (this.entries.get(sid) === entry) this.disconnect(sid)
      this.sweeping = false
    }
  }

  async connectorSession(route, tokenHash) {
    if (!/^[a-f0-9]{64}$/.test(tokenHash)) return false
    const matches = entry => entry.id === route.id && entry.generation === route.generation &&
      entry.address === route.address && !entry.closed
    // Only DSH sessions created for a real platform login can authorize an
    // application call. The container sends a digest, never its login cookie.
    for (const [sid, entry] of this.entries) {
      if (!matches(entry)) continue
      const token = /^dsh_session=([a-f0-9]{64})$/.exec(entry.cookie ?? '')?.[1]
      if (!token || digest(token) !== tokenHash) continue
      const [current] = await activeSessions(this.pool, [sid])
      return this.entries.get(sid) === entry && !!current && current.sid === sid && matches(current)
    }
    return false
  }

  disconnect(sid, logout = false) {
    const entry = this.entries.get(sid)
    if (!entry) return
    this.entries.delete(sid)
    closeSession(entry)
    if (logout && entry.cookie) {
      const origin = 'http://' + target(entry.address)
      fetch(origin + '/api/auth/logout', {method:'POST', headers:{origin,cookie:entry.cookie},
        signal:AbortSignal.timeout(2000),redirect:'error'}).catch(() => {})
    }
  }

  close() {
    clearInterval(this.timer)
    for (const sid of this.entries.keys()) this.disconnect(sid)
  }

  async connect(row) {
    let entry = this.entries.get(row.sid)
    if (entry && (entry.id !== row.id || entry.generation !== row.generation || entry.address !== row.address)) {
      this.disconnect(row.sid)
      entry = null
    }
    if (!entry) {
      entry = { id:row.id, address:row.address, generation:row.generation, channels:new Set() }
      this.entries.set(row.sid, entry)
      entry.pending = signIn(row, this.key)
      entry.pending.catch(() => { if (this.entries.get(row.sid) === entry) this.disconnect(row.sid) })
    }
    try { entry.cookie = await entry.pending }
    catch { throw new HttpError(503, '个人工作区登录未就绪，请从平台重新进入。') }
    if (entry.closed) throw new HttpError(401,'请重新登录。')
    return entry
  }

  async forwardOAuthCallback(row, req, res, path, query) {
    if (!isOAuthCallback(path)) throw new HttpError(403,'应用授权返回地址无效。')
    await this.forward(row,req,res,undefined,{path:path+'?'+oauthCallbackQuery(query)})
  }

  async forward(row, req, res, head, callback) {
    const upgrade = head !== undefined
    const entry = await this.connect(row)
    if (res.destroyed) return
    const upstream = request({
      host:entry.address, port:3080, path:callback?.path ?? req.url, method:callback ? 'GET' : req.method,
      agent:false, headers:forwardedHeaders(callback ? {accept:'text/html'} : req.headers,entry.address,entry.cookie,upgrade),
    })
    const channels = entry.channels
    channels.add(upstream)
    const finish = () => {
      channels.delete(upstream)
      upstream.destroy()
    }
    res.once('close',finish)
    upstream.setTimeout(60000, () => upstream.destroy(new Error('Timeout')))
    upstream.on('error', () => {
      if (res.destroyed) return
      if (upgrade || res.headersSent) res.destroy()
      else {
        res.writeHead(503,{'content-type':'text/plain; charset=utf-8','retry-after':'5'})
        res.end('个人工作区连接中断。请稍后从侧栏重新进入。')
      }
    })
    upstream.on('response', incoming => {
      if (upgrade || entry.closed) { incoming.destroy(); res.destroy(); return }
      if (incoming.statusCode === 401 || incoming.headers.location) {
        channels.delete(upstream)
        if ((incoming.statusCode === 401 || incoming.headers.location === '/login') &&
            this.entries.get(row.sid) === entry) this.disconnect(row.sid)
        incoming.resume()
        res.writeHead(incoming.statusCode === 401 ? 401 : 502)
        res.end()
        return
      }
      res.writeHead(incoming.statusCode, responseHeaders(incoming.headers,req.url))
      pipeline(incoming,res,() => {})
    })
    if (upgrade) {
      upstream.on('upgrade', (incoming, socket, buffered) => {
        if (entry.closed || res.destroyed || incoming.statusCode !== 101 || !incoming.headers['sec-websocket-accept']) {
          socket.destroy()
          res.destroy()
          return
        }
        socket.setTimeout(0)
        channels.delete(upstream)
        channels.add(socket)
        const lines = ['HTTP/1.1 101 Switching Protocols','Connection: Upgrade','Upgrade: websocket']
        for (const name of ['sec-websocket-accept','sec-websocket-protocol','sec-websocket-extensions']) {
          if (incoming.headers[name]) lines.push(name + ': ' + incoming.headers[name])
        }
        res.write(lines.join('\r\n') + '\r\n\r\n')
        if (buffered.length) res.write(buffered)
        if (head.length) socket.write(head)
        const close = () => { channels.delete(socket); socket.destroy(); res.destroy() }
        socket.once('error',close)
        socket.once('close',close)
        res.once('error',close)
        res.once('close',close)
        socket.pipe(res).pipe(socket)
      })
      upstream.end()
    } else {
      req.once('aborted',finish)
      req.pipe(upstream)
    }
  }
}
