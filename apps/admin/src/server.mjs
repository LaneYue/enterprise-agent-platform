import { createServer } from 'node:http'
import { once } from 'node:events'
import { renameSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { activationURL, digest, token, validToken, validAccount, validLogin, event,
  hashPassword, verifyPassword, validPassword } from '../../platform/src/shared.mjs'
import { invite, setEnabled } from '../../scheduler/src/cli.mjs'
import { setModelScope } from '../../scheduler/src/usage.mjs'
import { configureModel, restartConfiguredWorkspace } from '../../scheduler/src/model-access.mjs'
import { adminOrigin, dashboard, changePolicy, metrics } from './operations.mjs'
import { startAdminLan } from './lan.mjs'
import { root } from '../../scheduler/src/deployment.mjs'
import { HttpError as PublicError } from '../../platform/src/store.mjs'
import { review,setDepartment } from './publications.mjs'
import { importData,setDataAccess } from './data.mjs'

import { manageGroups } from './groups.mjs'
import { enterprise } from './enterprise.mjs'
import { maxRequest } from '../../../skills/package.mjs'
import { manageMcp } from './mcp.mjs'
import { manageApps } from './apps.mjs'
import { manageMaintenance,checkMaintenance } from './maintenance.mjs'
import { manageProvider } from '../../scheduler/src/providers.mjs'
import { invitedLogin, managePeople } from './accounts.mjs'
import { report } from './reports.mjs'

function check(ok,status=400,message='请检查提交的内容。') {
  if (!ok) throw new PublicError(status,message)
}
async function input(req,origin,limit=8192) {
  check(req.headers.origin===origin && req.headers['sec-fetch-site']!=='cross-site',403,'请从管理后台操作。')
  check(req.headers['content-type']?.split(';')[0]==='application/json',415)
  let n=0
  const chunks=[]
  for await (const part of req) {
    n+=part.length
    check(n<limit,413)
    chunks.push(part)
  }
  let result
  try { result=JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new PublicError(400,'格式错误。') }
  check(result && typeof result==='object' && !Array.isArray(result))
  return result
}
function send(res,status,data,type='application/json') {
  const header=type.startsWith('image/')&&!type.includes('svg')?type:type+'; charset=utf-8'
  res.writeHead(status,{'content-type':header})
  res.end(type==='application/json'?JSON.stringify(data):data)
}
const cookieName=socket=>socket.encrypted?'__Host-wt_operator_'+socket.localPort+'=':'wt_operator='
function cookie(req) {
  const name=cookieName(req.socket)
  const items=(req.headers.cookie??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name))
  return items.length===1?items[0].slice(name.length):null
}
function setCookie(res,value) {
  res.setHeader('set-cookie',cookieName(res.socket)+(value||'')+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+
    (value?3600:0)+(res.socket.encrypted?'; Secure':''))
}

export function closeAdmin(server) {
  for(const listener of [server,server?.secure]) {
    listener?.close()
    listener?.closeAllConnections()
  }
}

export async function startAdmin(cfg,pool,host,ensureRelay) {
  const sessions=new Map()
  const accountFile=join(cfg.state,'admin-account.json')
  let account=await readFile(accountFile,'utf8').then(JSON.parse).catch(error=>{
    if(error.code!=='ENOENT')throw error
    return null
  })
  const attempts=new Map()
  const reading=metrics(host,{pool})
  const actions=new Set()
  const assets=new Map()
  // Read the installed, version-locked DSH tokens instead of maintaining a
  // second palette. An absent optional stylesheet must not stop scheduling.
  const theme=join(root,'node_modules','@deepseek-ai','dsh-client-ui-theme','src','styles')
  const tokens=await Promise.all(['base.css','design-platform.css'].map(file=>
    readFile(join(theme,file),'utf8').catch(()=>'')))
  assets.set('/theme.css',[tokens.join('\n'),'text/css'])
  assets.set('/favicon.svg',[await readFile(join(root,'dsh','branding','mark.svg')),'image/svg+xml'])
  assets.set('/logo.png',[await readFile(join(root,'apps','platform','web','logo.png')),'image/png'])
  assets.set('/chevron.svg',[await readFile(new URL('../web/chevron.svg',import.meta.url)),'image/svg+xml'])
  assets.set('/check.svg',[await readFile(new URL('../web/check.svg',import.meta.url)),'image/svg+xml'])
  assets.set('/',[await readFile(new URL('../web/index.html',import.meta.url)),'text/html'])
  for(const module of ['admin','groups','mcp','apps','maintenance','accounts','providers','reports']) {
    for(const [ext,type] of [['css','text/css'],['js','text/javascript']]) {
      if(ext==='css'&&['accounts','apps','providers','reports'].includes(module))continue
      const file=module+'.'+ext
      assets.set('/'+file,[await readFile(new URL('../web/'+file,import.meta.url)),type])
    }
  }
  async function handle(req,res,origin) {
    const secure=req.socket.encrypted
    res.setHeader('cache-control','no-store')
    res.setHeader('content-security-policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    res.setHeader('x-content-type-options','nosniff')
    res.setHeader('referrer-policy','no-referrer')
    res.setHeader('x-frame-options','DENY')
    if(!secure && req.method==='GET' && req.url==='/' && ['localhost:3080','127.0.0.1:3080'].includes(req.headers.host) && cfg.adminPort===3080) {
      res.writeHead(302,{location:origin+'/'})
      return res.end()
    }
    check((secure?'https://':'http://')+req.headers.host===origin,421,'请从管理入口访问。')
    const path=req.url
    if (req.method==='GET' && assets.has(path)) return send(res,200,...assets.get(path))
    const method=req.method
    check(method==='POST' || method==='GET',405)
    const now=Date.now()
    for (const [key,entry] of sessions) if (entry.deadline<=now) sessions.delete(key)
    if (method==='POST' && path==='/api/session') {
      const {ticket,login,password}=await input(req,origin)
      const current=account
      if(ticket!==undefined) {
        check(!secure,403,'一次性入口仅限宿主机使用。')
        check(validToken(ticket))
        const claim=await pool.query('DELETE FROM admin_tickets WHERE hash=$1 AND expires_at>now()',[digest(ticket)])
        check(claim.rowCount,401,'启用链接已被使用或已过期。')
      } else {
        const recent=(attempts.get(origin)??[]).filter(time=>time>Date.now()-60000)
        check(recent.length<5,429,'尝试次数过多，请稍后再试。')
        recent.push(Date.now())
        attempts.set(origin,recent)
        check(validLogin(login)&&validPassword(password)&&await verifyPassword(password,current?.hash)&&
          login===current?.login,401,'管理员账号或密码错误。')
        attempts.delete(origin)
      }
      await event(pool,null,'admin_login')
      check(current===account,401,'管理员账号已更新，请重新登录。')
      const raw=token()
      sessions.set(digest(raw),{origin,deadline:now+3600000,setup:ticket!==undefined})
      setCookie(res,raw)
      return send(res,200,{ok:true})
    }
    const session=cookie(req)
    const entry=validToken(session)&&sessions.get(digest(session))
    check(entry?.origin===origin,401,'请使用独立的管理员账号登录。')
    check(!secure||path!=='/api/admin-account',403,'管理员账号仅可在宿主机设置。')
    if (method==='GET' && path==='/api/overview') return send(res,200,{...await dashboard(cfg,pool,reading),setup:entry.setup})
    check(method==='POST',404)
    if(path==='/api/report') {
      const result=await report(pool,await input(req,origin),res)
      if(result)send(res,200,result)
      return
    }
    if(path==='/api/maintenance') return send(res,200,await manageMaintenance(cfg,pool,await input(req,origin)))
    const release=path==='/api/logout'?null:await checkMaintenance(pool)
    try {return await write(req,res,path,session,origin)}
    finally {release?.()}
  }
  const write=async(req,res,path,session,origin)=>{
    if(path==='/api/enterprise')return send(res,200,await enterprise(pool,await input(req,origin,maxRequest)))
    if(path==='/api/import') {
      check(!actions.has(':import'),409,'正在读取另一份表格，请稍后重试。')
      actions.add(':import')
      try {return send(res,200,await importData(pool,await input(req,origin,6*1024*1024)))}
      finally {actions.delete(':import')}
    }
    const body=await input(req,origin,path==='/api/apps'?2*1024*1024:256*1024)
    if(path==='/api/admin-account') {
      const key=digest(session)
      check(sessions.get(key)?.setup,403,'请通过本机一次性入口设置管理员账号。')
      const {login,password}=body
      check(validLogin(login)&&validPassword(password),400,'请填写有效账号和 8 至 256 个字符的密码。')
      const next={login,hash:await hashPassword(password)}
      await pool.query('DELETE FROM admin_tickets')
      check(sessions.get(key)?.deadline>Date.now(),401,'请重新登录。')
      // Keep the file replacement and session revocation in the same event-loop turn.
      const tmp=accountFile+'.'+token()
      writeFileSync(tmp,JSON.stringify(next),{flag:'wx',mode:0o600})
      renameSync(tmp,accountFile)
      account=next
      attempts.clear()
      sessions.clear()
      setCookie(res,null)
      await event(pool,null,'admin_account_set')
      return send(res,200,{ok:true})
    }
    if(path==='/api/people') return send(res,200,await managePeople(cfg,pool,body))
    if(path==='/api/groups') {
      if(body.action==='assign'&&body.enabled&&body.proof&&Array.isArray(body.resources)&&
        body.resources.some(item=>item?.kind==='model')) await ensureRelay()
      return send(res,200,await manageGroups(cfg,pool,body))
    }
    if(path==='/api/mcp') return send(res,200,await manageMcp(cfg,pool,body))
    if(path==='/api/apps') return send(res,200,await manageApps(cfg,pool,body))
    if(path==='/api/provider') {
      const cancel=new AbortController()
      res.once('close',()=>{if(!res.writableFinished)cancel.abort()})
      // The browser gives up at 45s. Cancel the probe and any uncommitted save together.
      const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(40000)])
      if(['save','enable'].includes(body.action))await ensureRelay()
      if(res.destroyed)return
      return send(res,200,await manageProvider(cfg,pool,body,undefined,signal))
    }
    if(path==='/api/review') return send(res,200,await review(pool,body))
    if(path==='/api/department') return send(res,200,await setDepartment(pool,body))
    if(path==='/api/data') return send(res,200,await setDataAccess(pool,body))
    if(path==='/api/logout') {
      sessions.delete(digest(session))
      setCookie(res)
      await event(pool,null,'admin_logout')
      return send(res,200,{ok:true})
    }
    if(path==='/api/policy') {
      try {await changePolicy(pool,body)} catch {throw new PublicError(400,'请核对资源上限和空闲时间，并行启动数不能大于运行上限。')}
      return send(res,200,{ok:true})
    }
    const inviting=path==='/api/invite'
    const login=inviting?invitedLogin(body.login):body.login
    if(inviting)check(validLogin(login),400,'请输入 80 个字符以内的邮箱，或以小写字母或数字开头的短账号（最多 32 位，可含下划线和连字符）。')
    else check(validAccount(login),400,'请选择员工账号。')
    check(!actions.has(login),409,'该账号的变更尚未完成。')
    actions.add(login)
    try {
      if(inviting) {
        let value
        try {value=await invite(pool,login,body.previous)}
        catch {throw new PublicError(409,'该账号已启用或邀请已变化，请在员工列表核对后重新邀请。')}
        return send(res,200,{url:activationURL(cfg.origin,value,login)})
      }
      if(path==='/api/enabled') {
        check(typeof body.enabled==='boolean')
        await setEnabled(pool,login,body.enabled)
      } else if(path==='/api/model-scope') {
        try {await setModelScope(pool,login,body.models,body.paused,body.previous??null)}
        catch(error) {
          if(error.status===409)throw new PublicError(409,error.message)
          throw new PublicError(400,'账号或模型范围无效。')
        }
      } else if(path==='/api/model') {
        check(['platform','local-dsh','off','managed'].includes(body.source) && typeof body.restart==='boolean')
        check(validToken(body.previous),409,'请刷新后重新核对员工当前的授权。')
        const {rows:[workspace]}=await pool.query(`SELECT w.*,EXISTS (SELECT 1 FROM transfers WHERE workspace_id=w.id
          AND expires_at>now()) AS transferring FROM workspaces w JOIN employees e ON e.id=w.owner_id WHERE e.login=$1`,[login])
        check(workspace,404,'账号不存在。')
        if (body.restart) check(body.generation===workspace.generation,409,'个人工作区已重新启动。请刷新并核对后再操作。')
        if (body.restart) check(workspace.state==='ready' && !workspace.runtime_busy && !workspace.transferring &&
          workspace.archive_pending===0 && !workspace.archive_error && workspace.pulse_at && Date.now()-workspace.pulse_at<8000,
          409,'当前工作区正在运行任务、存档或状态不明。请稍后重试，或取消立即重启。')
        let record
        try {
          if (body.source!=='off') await ensureRelay()
          record=await configureModel(cfg,pool,login,body.source,body.selection,body.previous,body.restart?workspace.generation:undefined)
        } catch(error) {
          if(error instanceof PublicError) throw error
          throw new PublicError(409,'请确认员工工作区已启动、所选宿主凭据存在且可用。')}
        if (body.restart && record) {
          try {await restartConfiguredWorkspace(cfg,pool,record)}
          catch {throw new PublicError(409,'授权已变更，工作区尚未重新就绪。请检查运行状态。')}
        }
      } else throw new PublicError(404,'没有这个操作。')
      return send(res,200,{ok:true})
    } finally {actions.delete(login)}
  }
  const listener=(req,res,origin)=>handle(req,res,origin).catch(error=>{
    if (res.destroyed || res.headersSent) return res.destroy()
    if (error instanceof PublicError) return send(res,error.status,{error:error.message})
    send(res,503,{error:'服务暂时不可用，请稍后重试。'})
  })
  const server=createServer((req,res)=>listener(req,res,adminOrigin(cfg,cfg.adminPort)))
  // Isolated recovery and test deployments run alongside the main platform.
  server.listen(cfg.port===3090?3080:0,'127.0.0.1')
  await once(server,'listening')
  try {
    cfg.adminPort=server.address().port
    await writeFile(join(cfg.state,'admin-port'),String(cfg.adminPort),{mode:0o600})
    let status='未启用'
    try {
      server.secure=await startAdminLan(cfg,listener)
      if(server.secure)status=server.secure.origin
    } catch(error) {
      status='未启动，请检查 admin-lan.json、证书、私钥和端口'
      console.error('WorkThink 管理端 HTTPS',status,error.code??'configuration_error')
    }
    await writeFile(join(cfg.state,'admin-lan-status'),status,{mode:0o600})
    return server
  } catch(error) {
    closeAdmin(server)
    throw error
  }
}
