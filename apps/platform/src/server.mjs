import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { activate, login, revoke, session, status, ensure, issueTicket, redeem, HttpError } from './store.mjs'
import { Gateway, allowedPath, isOAuthCallback, oauthCallbackQuery } from './gateway.mjs'
import { internalServer, listFiles, serveFile, touch, transfer } from './files.mjs'
import { library, modifySkill, personalNameTaken } from './skills.mjs'
import { InvalidSkill } from '../../../skills/definitions.mjs'

const asset = (file, encoding = 'utf8') => readFileSync(new URL(file, import.meta.url), encoding)
const html = asset('../web/login.html')
const assets = new Map([
  ['/platform/ui.css', ['text/css',asset('../web/ui.css')]],
  ['/platform/glass.js', ['text/javascript',asset('../web/glass.js')]],
  ['/platform/ui.js', ['text/javascript',asset('../web/ui.js')]],
  ['/platform/logo.png', ['image/png',asset('../web/logo.png', null)]],
  ['/favicon.svg', ['image/svg+xml',asset('../../../dsh/branding/mark.svg')]],
])
const workspaceAssets = new Map([
  ['/platform/skills.js', ['text/javascript',asset('../web/skills.js')]],
  ['/platform/skills.css', ['text/css',asset('../web/skills.css')]],
])

export function hostname(id, port) {
  return 'w-' + id + '.localhost:' + port
}

export function destination(host, port) {
  if (host === '127.0.0.1:' + port) return {portal:true}
  const match = /^w-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.localhost:(\d+)$/.exec(host)
  if (match && match[2] === String(port)) return {workspace:match[1]}
  throw new HttpError(421,'请从 WorkThink 入口访问。')
}

export function parseURL(raw) {
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || raw.includes('#')) {
    throw new HttpError(400,'无效的请求地址。')
  }
  const url = new URL(raw, 'http://gateway')
  if (url.pathname !== raw.split('?')[0] || url.searchParams.has('token')) throw new HttpError(400,'无效的请求地址。')
  return url
}

// Commit a same-origin document before using the Strict workspace cookie.
// The landing page is static and drops the query before making a request.
const oauthLandingScript = `
const path = location.pathname
const query = location.search.slice(1)
const denied = new URLSearchParams(query).has('error')
history.replaceState(null,'',path)
const status = document.querySelector('p')
fetch(path,{method:'POST',mode:'same-origin',credentials:'same-origin',
  headers:{'content-type':'application/json'},body:JSON.stringify({query})})
  .then(response => {
    status.textContent = response.ok && !denied
      ? '已返回 WorkThink。请回到应用页面查看连接状态。'
      : '授权未完成。请回到本人工作区的应用页面重试。'
  })
  .catch(() => { status.textContent = '授权未完成。请回到本人工作区的应用页面重试。' })
`
const oauthLandingHash = createHash('sha256').update(oauthLandingScript).digest('base64')
const oauthLanding = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>WorkThink 应用授权</title>' +
  '<main><p role="status">正在完成应用授权…</p></main><script>' + oauthLandingScript + '</script></html>'
const oauthReturn = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>WorkThink 应用授权</title>' +
  '<main><p>请回到本人工作区的应用页面查看连接状态。</p></main></html>'

function sameOrigin(req, origin) {
  if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site') {
    throw new HttpError(403,'请从当前工作台发起操作。')
  }
}

export function cookie(headers, key) {
  const items = (headers.cookie ?? '').split(';').map(s=>s.trim()).filter(s=>s.startsWith(key + '='))
  return items.length === 1 ? items[0].slice(key.length+1) : undefined
}

function setCookie(res, name, value) {
  res.setHeader('Set-Cookie', name + '=' + (value ?? '') + (res.socket.encrypted ? '; Secure' : '') + '; HttpOnly; Path=/; SameSite=Strict; Max-Age=' + (value ? 43200 : 0))
}

async function read(req, type = 'application/json', limit = 8192) {
  if (req.headers['content-type']?.split(';')[0] !== type) throw new HttpError(415,'请求格式错误。')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new HttpError(413,'请求内容过长。')
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks).toString('utf8')
  if (type !== 'application/json') return new URLSearchParams(data)
  try {
    const parsed = JSON.parse(data)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* return a generic request error, never log the body */ }
  throw new HttpError(400,'请求格式错误。')
}

function send(res, code, data, type = 'application/json') {
  res.writeHead(code, {'content-type':Buffer.isBuffer(data) ? type : type + '; charset=utf-8'})
  res.end(type === 'application/json' ? JSON.stringify(data) : data)
}

function redirect(res, location) {
  res.writeHead(303, {location})
  res.end()
}

function jsonError(res,error) {
  if (res.destroyed) return
  if (res.headersSent) { res.destroy(); return }
  if (error instanceof InvalidSkill) send(res,400,{error:error.message})
  else if (error instanceof HttpError) send(res,error.status,{error:error.message})
  else {
    console.error('Platform request failed',error.code ?? error.name)
    send(res,503,{error:'服务暂时不可用，请稍后重试。'})
  }
}

function throttle() {
  const buckets = new Map()
  let active = 0
  return async (name, fn) => {
    const now=Date.now()
    for (const [key,entry] of buckets) if (entry.reset < now) buckets.delete(key)
    const entry = buckets.get(name) ?? {attempts:0,reset:now+60000}
    // Keep the per-account retry cap. Node's bounded crypto thread pool
    // performs the expensive work while a 20-person login burst waits.
    if (active >= 32 || entry.attempts >= 10 || buckets.size >= 1000) {
      throw new HttpError(429,'尝试次数过多，请稍后再试。')
    }
    entry.attempts++
    buckets.set(name,entry)
    active++
    try {
      const result = await fn()
      if (result !== null) buckets.delete(name)
      return result
    } finally { active-- }
  }
}

// Only the dedicated TLS listener accepts the configured LAN authority.
// Keep the workspace ID in the URL so a stale tab can never address a new login.
export function lanRoute(req, authority) {
  if (req.headers.host !== authority) throw new HttpError(421,'请从 WorkThink 入口访问。')
  const prefix = /^\/w-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\//
  // dsh-login 0.3.26 addresses auth endpoints at the origin root. Its referring
  // document supplies the path only. The workspace cookie still has to match.
  const rootAuth = (req.method === 'GET' && ['/api/auth/me','/api/auth/capabilities','/logout'].includes(req.url)) ||
    (req.method === 'POST' && req.url === '/api/auth/logout')
  if (rootAuth) {
    const source=req.headers.referer
    if (URL.canParse(source)) {
      const page=new URL(source)
      const id=prefix.exec(page.pathname)?.[1]
      if (id && page.origin==='https://'+authority) return {workspace:id}
    }
    throw new HttpError(403,'请从本人工作区访问。')
  }
  const match = prefix.exec(req.url)
  if (!match) return {portal:true}
  req.url = req.url.slice(match[0].length-1)
  return {workspace:match[1]}
}

export function platform(pool, {port,key,gateway = new Gateway(pool,key),lan}) {
  const loopback = 'http://127.0.0.1:' + port
  const route = req => req.socket.encrypted ? lanRoute(req,lan.host) : destination(req.headers.host,port)
  const portalName = 'wt_portal_' + port
  const workspaceName = 'wt_space_' + port
  const authenticate = throttle()
  // The two catalogs use separate stores. A package installation and a
  // single-file save for one workspace cannot both pass a stale check.
  const changingSkills=new Set()
  async function changeSkills(row,operation) {
    if(changingSkills.has(row.id)) throw new HttpError(409,'技能库正在更新，请稍后重试。')
    changingSkills.add(row.id)
    try {return await operation()} finally {changingSkills.delete(row.id)}
  }

  async function handle(req,res) {
    res.setHeader('cache-control','no-store')
    res.setHeader('x-content-type-options','nosniff')
    res.setHeader('referrer-policy','strict-origin-when-cross-origin')
    res.setHeader('x-frame-options','DENY')
    const secure = req.socket.encrypted
    const origin = secure ? 'https://'+lan.host : loopback
    if (!secure && req.headers.host === 'localhost:' + port && req.method === 'GET') return redirect(res,origin + '/')
    const target = secure ? route(req) : undefined
    const url = parseURL(req.url)
    const path = url.pathname
    const method = req.method
    if (!target?.workspace && path === '/healthz' && method === 'GET') {
      const {rows:[state]}=await pool.query('SELECT maintenance_id IS NOT NULL AS paused FROM scheduler_state')
      // A healthy gateway can still have live proxied sessions. Confirm
      // their drain only while the employee ingress gate is closed.
      return send(res,200,state?.paused?{ok:true,paused:gateway.entries.size===0}:{ok:true})
    }
    const {portal,workspace} = target ?? route(req)
    const name = (secure?'__Host-':'')+(portal ? portalName : workspaceName)
    const value = cookie(req.headers,name)
    const local = secure ? origin : 'http://' + req.headers.host

    // Cross-origin entry is limited to a single-use form sent by the portal.
    // A script navigation after setting the cookie starts a same-site request.
    if (workspace && method === 'POST' && path === '/platform/enter') {
      if (req.headers.origin !== origin) throw new HttpError(403,'请从平台进入工作区。')
      if (secure) {
        const owner=await session(pool,cookie(req.headers,'__Host-'+portalName))
        if (owner?.id!==workspace) throw new HttpError(401,'请重新进入工作区。')
      }
      const form = await read(req,'application/x-www-form-urlencoded')
      const token = await redeem(pool,form.get('ticket'),workspace,key)
      setCookie(res,name,token)
      res.setHeader('content-security-policy',"default-src 'none'; script-src 'self'; frame-ancestors 'none'")
      return send(res,200,'<!doctype html><meta charset="utf-8"><title>WorkThink</title>' +
        '<script src="./entered.js"></script>', 'text/html')
    }
    if (workspace && method === 'GET' && path === '/platform/entered.js') {
      return send(res,200,secure?'location.replace("../")':'location.replace("/")','text/javascript')
    }
    const oauthCallback = workspace && isOAuthCallback(path)
    if (oauthCallback && method === 'GET') {
      if (url.search) oauthCallbackQuery(url.search.slice(1))
      res.setHeader('referrer-policy','same-origin')
      res.setHeader('content-security-policy',"default-src 'none'; script-src 'sha256-" + oauthLandingHash +
        "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
      return send(res,200,url.search ? oauthLanding : oauthReturn,'text/html')
    }
    if (method !== 'GET' && method !== 'HEAD') sameOrigin(req,local)
    if (portal) {
      if (method === 'GET' && assets.has(path)) {
        const [type,data] = assets.get(path)
        return send(res,200,data,type)
      }
      if (method === 'GET' && (path === '/' || path === '/login')) {
        res.setHeader('content-security-policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action " + (secure?"'self'":'http://*.localhost:'+port))
        return send(res,200,html,'text/html')
      }
      if (method === 'POST' && ['/platform/login','/platform/activate'].includes(path)) {
        const body = await read(req)
        const activation = path === '/platform/activate'
        const attempt = activation ? 'activation' : 'login:' + (typeof body.username === 'string' ? body.username : '')
        const token = await authenticate(attempt, () => activation
          ? activate(pool,body.invitation,body.password,value)
          : login(pool,body.username,body.password,value,body))
        if (token === null) return send(res,200,{mustChangePassword:true})
        if (secure) res.setHeader('clear-site-data','"cache", "storage"')
        setCookie(res,name,token)
        return send(res,200,{ok:true})
      }
    }

    const sessionInfo = method === 'GET' && path === '/platform/session'
    const signingOut = (method === 'POST' && (path === '/platform/logout' || (workspace && path === '/api/auth/logout'))) ||
      (method === 'GET' && workspace && path === '/logout')
    // A stopped runtime must still allow the employee to sign out. Never
    // accept an older generation for a proxied request or a socket upgrade.
    const current = await session(pool,value,workspace,sessionInfo || signingOut)
    if (method === 'POST' && (path === '/platform/logout' || (workspace && path === '/api/auth/logout'))) {
      await revoke(pool,current)
      if (current) gateway.disconnect(current.sid,true)
      setCookie(res,name)
      if (workspace) res.setHeader('clear-site-data','"cache", "storage"')
      return send(res,200,{ok:true})
    }
    if (workspace && method === 'GET' && (path === '/login' || path === '/logout')) {
      if (path === '/logout' && current && req.headers['sec-fetch-site'] === 'same-origin') {
        await revoke(pool,current)
        gateway.disconnect(current.sid,true)
        setCookie(res,name)
        res.setHeader('clear-site-data','"cache", "storage"')
      }
      return redirect(res,origin + '/login')
    }
    if (sessionInfo) {
      if (workspace && !current) {
        if (!secure) res.setHeader('clear-site-data','"cache", "storage"')
        return send(res,401,{login:null})
      }
      if (workspace && (current.state !== 'ready' || current.login_generation !== current.generation)) {
        return send(res,409,{state:'reconnect'})
      }
      if (workspace) return send(res,200,{login:current.login,displayName:current.display_name ?? undefined,
        pending:current.archive_pending,
        archiveError:current.archive_error,pausing:!!current.pending_at})
      return send(res,200,current ? {login:current.login} : {login:null})
    }
    if (!current) {
      if (workspace && path === '/' && method === 'GET') return redirect(res,origin + '/')
      throw new HttpError(401,'请先登录。')
    }
    if (portal) {
      if (method === 'GET' && path === '/platform/workspace') {
        const result=status(current)
        if (result.state==='queued') {
          const {rows:[info]}=await pool.query(`SELECT (SELECT count(*)::int FROM workspaces
            WHERE state='queued' AND updated_at<(SELECT updated_at FROM workspaces WHERE id=$1)) AS ahead,
            requested AND heartbeat_at>now()-interval '20 seconds' AS online FROM scheduler_state`,[current.id])
          if(!info?.online) throw new HttpError(503,'启动服务已离线，请联系管理员。')
          result.ahead=info.ahead
        }
        return send(res,200,result)
      }
      if (method === 'POST' && ['/platform/workspace/ensure','/platform/workspace/open'].includes(path)) {
        if (Object.keys(await read(req)).length || url.search) throw new HttpError(400,'工作区由登录身份确定。')
        if (path.endsWith('/ensure')) {
          const result = await ensure(pool,current)
          return send(res,result.state === 'ready' ? 200 : 202,result)
        }
        const address = secure ? origin+'/w-'+current.id : 'http://'+hostname(current.id,port)
        return send(res,200,{ticket:await issueTicket(pool,current),destination:address+'/platform/enter'})
      }
      throw new HttpError(404,'没有这个入口。')
    }
    if (req.headers['service-worker'] || (req.headers.origin && req.headers.origin !== local)) {
      throw new HttpError(403,'请从本人工作区访问。')
    }
    if (oauthCallback && method === 'POST') {
      if (url.search) throw new HttpError(400,'应用授权返回地址无效。')
      const {query} = await read(req,'application/json',16384)
      return gateway.forwardOAuthCallback(current,req,res,path,query)
    }
    if (method==='GET' && workspaceAssets.has(path)) {
      const [type,data]=workspaceAssets.get(path)
      return send(res,200,data,type)
    }
    if (method==='POST' && path==='/platform/activity') {
      await touch(pool,current)
      res.writeHead(204).end()
      return
    }
    if (method==='GET' && path==='/platform/files') {
      await touch(pool,current)
      return send(res,200,{...await listFiles(pool,current.owner_id,Number(url.searchParams.get('offset')||0)),
        pending:current.archive_pending,error:current.archive_error})
    }
    if(path==='/workthink/skill-packages') {
      if(method!=='POST'||req.headers['x-workthink-package']!=='1') throw new HttpError(403,'请从技能库操作。')
      return changeSkills(current,async()=>{
        await transfer(pool,current,res)
        await gateway.forward(current,req,res)
        // forward() starts the proxy. The install ends at the reply.
        if(!res.destroyed&&!res.writableEnded) await new Promise(resolve=>res.once('close',resolve))
      })
    }
    if (path==='/platform/skills' && (method==='GET' || method==='POST')) {
      await touch(pool,current)
      if (method==='GET') return send(res,200,await library(pool,current,url.searchParams.get('history')))
      const body=await read(req,'application/json',65536)
      const saved=await changeSkills(current,()=>modifySkill(pool,current,body,
        (name,sessionId)=>personalNameTaken(gateway,current,name,sessionId)))
      return send(res,200,saved)
    }
    if (method==='GET' || method==='HEAD') {
      const download=/^\/platform\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(path)
      if(download) {
        if (await serveFile(pool,current,req,res,download[1])) return
        throw new HttpError(404,'找不到这份文件。')
      }
      if(path==='/workthink/delivery') {
        const source=['sessionId','seq','index'].map(k=>url.searchParams.get(k)).join(':')
        if (url.searchParams.size!==3 || !/^[\w-]{1,128}:\d+:\d+$/.test(source)) throw new HttpError(400,'交付记录无效。')
        if (await serveFile(pool,current,req,res,null,source)) return
        // The first heartbeat and the first part of a batch can both lag
        // behind a visible card. Never substitute mutable workspace bytes.
        throw new HttpError(409,'暂无完整的交付快照，请稍后从文件记录下载。旧交付请从工作区核对并重新发布。')
      }
    }
    if (!allowedPath(url) || !['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(method)) {
      throw new HttpError(403,'当前工作区不提供该操作。')
    }
    if (path.startsWith('/workthink/office/')) {
      const edit = path === '/workthink/office/edit'
      if (edit ? method !== 'POST' || req.headers['x-workthink-office'] !== '1' || req.url !== path
        : method !== 'GET' && method !== 'HEAD') throw new HttpError(403,'请从当前工作区打开文档。')
    }
    if (/^\/(?:sidebar\/(?:file|superdoc\/save|archive)|api\/(?:attachment|session\/(?:send|submit|prompt)))/.test(path)
        || Number(req.headers['content-length'])>65536) await transfer(pool,current,res)
    await gateway.forward(current,req,res)
  }

  const listener=(req,res) => handle(req,res).catch(e => jsonError(res,e))
  const server = createServer({maxHeaderSize:32768},listener)
  const upgradeRequest = (req,socket,head) => {
    socket.once('error', () => socket.destroy())
    async function upgrade() {
      const {workspace} = route(req)
      sameOrigin(req,(req.socket.encrypted?'https://':'http://') + req.headers.host)
      if (!workspace || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
          !allowedPath(parseURL(req.url),true)) throw new HttpError(403,'不允许的连接。')
      const current = await session(pool,cookie(req.headers,(req.socket.encrypted?'__Host-':'')+workspaceName),workspace)
      if (!current) throw new HttpError(401,'请重新登录。')
      await gateway.forward(current,req,socket,head)
    }
    upgrade().catch(error => {
      const code = error instanceof HttpError ? error.status : 503
      socket.end('HTTP/1.1 ' + code + ' Connection refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    })
  }
  server.on('upgrade',upgradeRequest)
  if (lan) {
    server.secure = createSecureServer({key:lan.key,cert:lan.cert,maxHeaderSize:32768},listener)
    server.secure.on('upgrade',upgradeRequest)
  }
  server.on('close',()=>gateway.close())
  return server
}

if (import.meta.main) {
  const port = Number(process.env.WT_PORT)
  const key = process.env.WT_USER_KEY
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('平台启动参数不完整。')
  }
  const pool = new pg.Pool({max:16, connectionTimeoutMillis:3500, statement_timeout:7000})
  pool.on('error',()=>console.error('Metadata connection closed'))
  const gateway = new Gateway(pool,key)
  const lan = process.env.WT_LAN_IP && {
    host:process.env.WT_LAN_IP+':'+port,
    cert:readFileSync('/run/workthink/lan.crt'),
    key:readFileSync('/run/workthink/lan.key'),
  }
  const server = platform(pool,{port,key,gateway,lan})
  // Only listen on the control bridge, never any employee-facing interface.
  const {address} = await lookup('workthink-control-entry',{family:4})
  server.listen(3090,address,()=>console.log('workthink gateway ready'))
  server.secure?.listen(3092,address)
  const internal=internalServer(pool,key,gateway)
  internal.listen(3091,'0.0.0.0')
  process.once('SIGTERM',()=>{
    server.secure?.close()
    server.secure?.closeAllConnections()
    internal.close();internal.closeAllConnections()
    server.close();server.closeAllConnections();void pool.end()
  })
}
