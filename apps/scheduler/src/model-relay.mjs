import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { digest } from '../../platform/src/shared.mjs'
import { UsageTap, reserveUsage, finishUsage } from './usage.mjs'

const destination = 'https://api.deepseek.com/anthropic/v1/messages'
const portFile = cfg => join(cfg.state,'model-port')
export const grantFile = (cfg,id) => {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new Error('工作区标识错误。')
  return join(cfg.state,'model-' + id + '.json')
}

export async function readModelKey(cfg,source) {
  if (!['local-dsh','platform'].includes(source)) throw new Error('请选择 local-dsh 或 platform 凭据源。')
  const {CREDENTIALS_FILENAME,parseCredentialsDocument} = await import('@deepseek-ai/dsh-credentials-local')
  const file = join(source==='local-dsh' ? join(homedir(),'.dsh') : cfg.state,CREDENTIALS_FILENAME)
  try {
    const {refs} = parseCredentialsDocument(await readFile(file,'utf8'),file)
    const key = refs.get('DEEPSEEK_API_KEY')?.trim()
    if (key && /^[\x21-\x7e]+$/.test(key)) return key
  } catch { /* Never surface the credential document or parser diagnostics. */ }
  throw new Error('所选宿主凭据源没有可用的 DEEPSEEK_API_KEY。')
}

// The host holds the provider key. A personal container only receives a
// revocable grant for its workspace, with no access to provider management.
export async function authorizeModel(cfg,pool,access,withIdentity=false) {
  const match = /^wt_([a-f0-9-]{36})_([a-zA-Z0-9_-]{43})$/.exec(access ?? '')
  if (!match) return
  let grant
  try { grant = JSON.parse(await readFile(grantFile(cfg,match[1]),'utf8')) }
  catch { return }
  if (grant.hash !== digest(access)) return
  const {rowCount,rows} = await pool.query(`SELECT w.generation FROM workspaces w JOIN employees e ON e.id=w.owner_id
    WHERE w.id=$1 AND w.owner_id=$2 AND w.volume_id=$3 AND e.enabled AND w.state='ready'
    AND w.provisioned`,[match[1],grant.owner,grant.volume])
  if (!rowCount) return
  const key=await readModelKey(cfg,grant.source)
  return withIdentity ? {key,owner:grant.owner,workspace:match[1],generation:rows[0].generation} : key
}

function reject(res,status,message) {
  if (res.destroyed || res.headersSent) return res.destroy()
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
  res.end(JSON.stringify({type:'error',error:{type:'api_error',message}}))
}

export function modelRelay(authorize,send=fetch,pool) {
  return createServer(async (req,res)=>{
    const controller = new AbortController()
    let usage, status=0, tap
    res.once('close',()=>controller.abort())
    try {
      if (req.method==='GET' && req.url==='/healthz') {
        res.writeHead(200,{'content-type':'text/plain','cache-control':'no-store'})
        return res.end('workthink-model-relay')
      }
      if (req.method!=='POST' || req.url!=='/anthropic/v1/messages' || req.headers.origin ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return reject(res,404,'此入口只接受工作区的模型对话请求。')
      }
      let body=req
      let payload
      if (pool) {
        if (!/^wt_[a-f0-9-]{36}_[a-zA-Z0-9_-]{43}$/.test(req.headers['x-api-key']??'')) {
          return reject(res,403,'当前工作区未获模型访问授权。')
        }
        const chunks=[]
        let size=0
        for await(const chunk of req) {
          size+=chunk.length
          if (size>32*1024*1024) return reject(res,413,'模型请求过大。')
          chunks.push(chunk)
        }
        body=Buffer.concat(chunks)
        try { payload=JSON.parse(body.toString('utf8')) }
        catch { return reject(res,400,'模型请求格式错误。') }
      }
      const identity = await authorize(req.headers['x-api-key'])
      if (!identity) return reject(res,403,'当前工作区未获模型访问授权。')
      const key=pool ? identity.key : identity
      if (pool) {
        usage=await reserveUsage(pool,identity,payload)
        if (usage.denied) return reject(res,usage.denied,usage.message)
      }
      const headers = {
        'content-type':'application/json',accept:'text/event-stream',
        'anthropic-version':'2023-06-01','x-api-key':key,
      }
      if (req.headers['anthropic-beta']) headers['anthropic-beta']=req.headers['anthropic-beta']
      const upstream = await send(destination,{
        method:'POST',headers,body,duplex:'half',redirect:'error',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(600000)]),
      })
      status=upstream.status
      // Provider errors may reflect credentials. Report the status without
      // relaying error bodies, redirects, upstream cookies or request logs.
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel()
        const messages = {400:'请求参数有误',401:'密钥未通过验证',402:'账户余额不足',
          403:'模型访问被拒绝',429:'请求频率超限'}
        return reject(res,upstream.ok ? 502 : upstream.status,
          'DeepSeek ' + (messages[upstream.status] ?? '请求失败') + ' (HTTP ' + upstream.status + ')')
      }
      res.writeHead(200,{'content-type':upstream.headers.get('content-type') ?? 'text/event-stream',
        'cache-control':'no-store'})
      tap=new UsageTap(upstream.headers.get('content-type')?.includes('text/event-stream') ?? true)
      await pipeline(upstream.body,tap,res,{signal:controller.signal})
    } catch { reject(res,502,'模型服务连接失败，请检查本机代理与宿主凭据。') }
    finally {
      if (usage?.id) await finishUsage(pool,usage,status,tap?.totals()).catch(()=>console.error('Usage settlement failed',usage.id))
    }
  })
}

export async function relayPort(cfg) {
  try {
    const port=Number(await readFile(portFile(cfg),'utf8'))
    if (!Number.isInteger(port) || port<1024 || port>65535 || port===3080 || port===cfg.port) {
      throw new Error('模型代理端口配置错误。')
    }
    return port
  } catch(error) {
    if (error.code==='ENOENT') return
    throw error
  }
}

export async function reserveRelayPort(cfg) {
  const existing=await relayPort(cfg)
  if (existing) return existing
  const probe = createServer()
  probe.listen(0,'127.0.0.1')
  await once(probe,'listening')
  const port = probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  await writeFile(portFile(cfg),String(port),{flag:'wx',mode:0o600})
  return port
}

export async function startRelay(cfg,pool) {
  const port=await relayPort(cfg)
  if (!port) return
  const server = modelRelay(access=>authorizeModel(cfg,pool,access,true),fetch,pool)
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  return server
}

export async function relayLive(cfg) {
  const port=await relayPort(cfg)
  if (!port) return false
  try {
    const result=await fetch('http://127.0.0.1:'+port+'/healthz',{redirect:'error',signal:AbortSignal.timeout(1800)})
    return result.ok && await result.text()==='workthink-model-relay'
  } catch { return false }
}
