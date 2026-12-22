import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { derive } from '../../platform/src/shared.mjs'
import { fetchModel } from '../../platform/src/service-network.mjs'
import { modelSelection,modelOrder } from '../../platform/src/model-grants.mjs'
import { UsageTap, beginUsage, finishUsage, modelFamily } from './usage.mjs'
import { beginTrace,traceWriter } from './relay-diagnostics.mjs'
import { checkedReply } from './model-response.mjs'
import { resolveManaged, providerHeaders, modelCompat, outputField } from './providers.mjs'
import { maxRequestMs } from './model-config.mjs'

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

// The relay bearer names one owner, volume and running generation. It can
// discover no other account and is not itself a grant to any provider.
export function workspaceModelAccess(cfg,row,officialHash) {
  return 'wt_'+row.id+'_'+derive(cfg.adminKey,officialHash?'official-model:'+officialHash:'workspace-model',
    [row.id,row.owner_id,row.volume_id,row.generation].join(':'))
}

export async function officialAccess(cfg,row) {
  let grant
  try {grant=JSON.parse(await readFile(grantFile(cfg,row.id),'utf8'))}
  catch(e){if(e.code==='ENOENT')return null;throw e}
  if(grant.owner!==row.owner_id||grant.volume!==row.volume_id||
    !['local-dsh','platform'].includes(grant.source))return null
  return workspaceModelAccess(cfg,row,grant.hash)
}

// Catalog and inference share the same host relay. This also serves newer
// workspaces after rollback to a gateway that predates the model catalog.
// The single query binds the catalog to the current generation and owner.
export async function workspaceCatalog(cfg,pool,access) {
  const match=/^wt_([a-f0-9-]{36})_[a-zA-Z0-9_-]{43}$/.exec(access??'')
  if(!match)return
  const {rows:[row]}=await pool.query(`SELECT w.id,w.owner_id,w.volume_id,w.generation,
    coalesce(p.models,'all') AS family,coalesce(p.paused,false) AS paused,
    (SELECT jsonb_agg(m ORDER BY `+modelOrder+`) FROM effective_models m WHERE m.owner_id=w.owner_id) AS routes
    FROM workspaces w JOIN employees e ON e.id=w.owner_id
    LEFT JOIN model_policy p ON p.owner_id=w.owner_id
    WHERE w.id=$1 AND e.enabled AND w.state='ready' AND w.provisioned`,[match[1]])
  if(!row || workspaceModelAccess(cfg,row)!==access)return
  const {routes,preferred}=modelSelection(row.paused?[]:row.routes??[])
  return {routes,preferred,family:row.family,paused:row.paused}
}

async function liveModel(pool,cfg,access,id,resource,revision) {
  const {rows:[row]}=await pool.query(`SELECT w.id,w.owner_id,w.volume_id,w.generation
    FROM workspaces w JOIN effective_models m ON m.owner_id=w.owner_id
    JOIN model_providers p ON p.binding=m.binding
    WHERE w.id=$1 AND w.state='ready' AND w.provisioned AND m.resource=$2
      AND ($3::int IS NULL OR (p.revision=$3 AND NOT EXISTS (
        SELECT 1 FROM model_policy policy WHERE policy.owner_id=w.owner_id AND policy.paused))) LIMIT 1`,[id,resource,revision??null])
  if(row && workspaceModelAccess(cfg,row)===access)return row
}

export async function authorizeModel(cfg,pool,access,withIdentity=false,request) {
  const match = /^wt_([a-f0-9-]{36})_([a-zA-Z0-9_-]{43})$/.exec(access ?? '')
  if (!match) return
  if(request?.binding) {
    if(!withIdentity || typeof request.model!=='string')return
    const resource=request.binding+'/'+request.model
    const row=await liveModel(pool,cfg,access,match[1],resource)
    if(!row)return
    const route=await resolveManaged(cfg,pool,{models:[resource]},request)
    if(!route)return
    const current=async()=>!!await liveModel(pool,cfg,access,match[1],resource,route.provider.revision)
    return {...route,current,owner:row.owner_id,workspace:row.id,generation:row.generation}
  }
  // Only the legacy official adapter still uses a file grant. Old managed
  // files are migration inputs, never a second authorization path.
  let grant
  try { grant = JSON.parse(await readFile(grantFile(cfg,match[1]),'utf8')) }
  catch { return }
  if (!['platform','local-dsh'].includes(grant.source) || !grant.hash) return
  const current=async()=>{
    try {
      const latest=JSON.parse(await readFile(grantFile(cfg,match[1]),'utf8'))
      if(latest.hash!==grant.hash||latest.source!==grant.source||latest.owner!==grant.owner||latest.volume!==grant.volume)return false
      return !!(await pool.query(`SELECT 1 FROM workspaces w JOIN employees e ON e.id=w.owner_id
        LEFT JOIN model_policy p ON p.owner_id=w.owner_id
        WHERE w.id=$1 AND w.generation=$2 AND w.state='ready' AND e.enabled AND w.provisioned AND
          w.owner_id=$3 AND w.volume_id=$4 AND NOT coalesce(p.paused,false)
          AND (coalesce(p.models,'all')='all' OR p.models=$5)`,
      [match[1],rows[0].generation,grant.owner,grant.volume,modelFamily(request?.model)])).rowCount
    } catch {return false}
  }
  const {rowCount,rows} = await pool.query(`SELECT w.id,w.owner_id,w.volume_id,w.generation FROM workspaces w JOIN employees e ON e.id=w.owner_id
    WHERE w.id=$1 AND w.owner_id=$2 AND w.volume_id=$3 AND e.enabled AND w.state='ready'
    AND w.provisioned`,[match[1],grant.owner,grant.volume])
  if (!rowCount || workspaceModelAccess(cfg,rows[0],grant.hash)!==access) return
  const key=await readModelKey(cfg,grant.source)
  return withIdentity ? {key,current,owner:grant.owner,workspace:match[1],generation:rows[0].generation} : key
}

function reject(res,status,message) {
  if (res.destroyed || res.headersSent) return res.destroy()
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
  res.end(JSON.stringify({type:'error',error:{type:'api_error',message}}))
}

// Keep DSH's requested limit unchanged, including for summaries. The
// selected compatibility policy only controls the spelling of that limit.
function configureUpstream(payload,openai,{config,profile}) {
  const compat=modelCompat(config,profile)
  const field=outputField(openai,compat)
  if(payload.max_tokens===undefined && payload.max_completion_tokens===undefined) {
    payload[field]=profile.maxTokens
  } else if(openai && compat.maxTokensField && payload[field]===undefined) {
    const other=field==='max_tokens'?'max_completion_tokens':'max_tokens'
    payload[field]=payload[other]
    delete payload[other]
  }
  if(openai && payload.stream===true) {
    if(compat.supportsUsageInStreaming===false)delete payload.stream_options
    else payload.stream_options={include_usage:true}
  }
}

export function modelRelay(authorize,send,pool,catalog,diagnostics) {
  return createServer(async (req,res)=>{
    const controller = new AbortController()
    let usage, status=0, tap, trace, deadline, stage='relay_error'
    const timedOut=()=>trace?.fail('relay_timeout')
    res.once('close',()=>{
      if(res.writableFinished)return
      trace?.clientClosed()
      controller.abort()
    })
    try {
      if (req.method==='GET' && req.url==='/healthz') {
        res.writeHead(200,{'content-type':'text/plain','cache-control':'no-store'})
        return res.end('workthink-model-relay')
      }
      // The native pi-ai Messages transport appends its beta marker. Only
      // accept that fixed suffix; never proxy arbitrary request parameters.
      if(catalog && req.method==='POST' && req.url==='/workspace/catalog' && !req.headers.origin) {
        const bearer=req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]
        const result=await catalog(bearer)
        if(!result)return reject(res,403,'工作区尚未就绪。')
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'})
        return res.end(JSON.stringify(result))
      }
      const custom=/^\/provider\/([a-f0-9-]{36})\/v1\/(messages(?:\?beta=true)?|chat\/completions)$/.exec(req.url)
      const openai=custom?.[2]==='chat/completions'
      const protocol=openai?'openai-completions':'anthropic-messages'
      if (req.method!=='POST' || (req.url!=='/anthropic/v1/messages'&&!(pool&&custom)) || req.headers.origin ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return reject(res,404,'此入口只接受工作区的模型对话请求。')
      }
      let body=req
      let payload
      const access=openai?req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]:req.headers['x-api-key']
      if (pool) {
        if (!/^wt_[a-f0-9-]{36}_[a-zA-Z0-9_-]{43}$/.test(access??'')) {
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
        if(typeof payload?.model!=='string'||!Array.isArray(payload.messages))
          return reject(res,400,'请提供模型和对话内容。')
      }
      const identity = await authorize(access,{binding:custom?.[1],model:payload?.model,protocol})
      if (!identity || (custom&&!identity.provider)) return reject(res,403,'当前模型不可用或授权已变化，请联系管理员。')
      const key=pool ? identity.key : identity
      if (pool) {
        if(!openai&&payload.max_completion_tokens!==undefined) return reject(res,400,'输出上限字段无效。')
        if(custom)configureUpstream(payload,openai,identity)
        // Validate and forward the same parsed object, including its model ID.
        body=Buffer.from(JSON.stringify(payload))
        if(diagnostics)trace=beginTrace(protocol,diagnostics,payload.stream===true)
        usage=await beginUsage(pool,identity,payload)
        if (usage.denied) return reject(res,usage.denied,usage.message)
        // The employee row lock can queue us behind another request.
        // A revoked or replaced grant must not survive that wait.
        if (identity.current&&!await identity.current()){
          trace?.fail('authorization_changed')
          status=403
          return reject(res,status,'模型授权已撤销或更换，请重新选择模型。')
        }
        if(controller.signal.aborted){trace?.fail('downstream_closed');status=499;return}
      }
      const headers=providerHeaders(protocol,key,payload?.stream!==false,identity.headers,req.headers['anthropic-beta'])
      // Also bound values saved before timeout validation was introduced.
      deadline=AbortSignal.timeout(Math.min(identity.config?.timeoutMs ?? maxRequestMs,maxRequestMs))
      if(trace)deadline.addEventListener('abort',timedOut,{once:true})
      stage='upstream_before_headers'
      trace?.sent()
      const dispatch=send??(identity.url?fetchModel:fetch)
      const upstream = await dispatch(identity.url??destination,{
        method:'POST',headers,body,duplex:'half',redirect:'error',
        signal:AbortSignal.any([controller.signal,deadline]),
      })
      status=upstream.status
      stage='relay_error'
      const streaming=upstream.headers?.get('content-type')?.toLowerCase().includes('text/event-stream')??payload?.stream!==false
      trace?.headers(streaming)
      // Provider errors may reflect credentials. Report the status without
      // relaying error bodies, redirects, upstream cookies or request logs.
      if (!upstream.ok || !upstream.body) {
        trace?.fail(upstream.ok?'empty_response':'upstream_http')
        await upstream.body?.cancel()
        const messages = {400:'请求参数有误',401:'密钥未通过验证',402:'账户余额不足',
          403:'模型访问被拒绝',429:'请求频率超限'}
        return reject(res,upstream.ok ? 502 : upstream.status,
          '模型服务' + (messages[upstream.status] ?? '请求失败') + ' (HTTP ' + upstream.status + ')')
      }
      const sensitive=[key,identity.endpoint]
      for(const [name,value] of Object.entries(identity.headers??{})){
        if(!identity.ordinaryHeaders?.includes(name))sensitive.push(value)
      }
      const source=pool?checkedReply(upstream.body,streaming,sensitive,protocol,trace):upstream.body
      tap=new UsageTap(streaming,protocol)
      // Write headers lazily, so even a provider error wrapped in HTTP 200
      // can be reported without forwarding an untrusted body.
      res.setHeader('content-type',streaming?'text/event-stream':'application/json')
      res.setHeader('cache-control','no-store')
      if(pool) {
        const first=await source.next()
        if(first.done){
          trace?.fail('empty_response')
          return reject(res,502,'模型服务未返回有效内容。')
        }
        tap.write(first.value)
      }
      // Wait until pipe has installed the response writer. Observing data
      // earlier could start the stream before res is attached, and upstream
      // chunks can still be queued in UsageTap while the client is slow.
      if(trace)res.once('pipe',output=>output.on('data',chunk=>trace.forwarded(chunk)))
      await pipeline(source,tap,res,{signal:controller.signal})
    } catch(error) {
      trace?.fail(stage,error)
      reject(res,502,'模型服务连接失败，请检查本机代理与宿主凭据。')
    } finally {
      deadline?.removeEventListener('abort',timedOut)
      if (usage?.id) {
        trace?.finished()
        let settled=true
        try {await finishUsage(pool,usage,status,tap?.totals())}
        catch {settled=false;console.error('Usage settlement failed',usage.id)}
        await trace?.end(usage.id,status,tap,settled)
      }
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

// Native Linux containers use the verified Docker bridge, Desktop keeps loopback.
export const relayHost=cfg=>cfg.relayBridge ?? '127.0.0.1'

export async function reserveRelayPort(cfg) {
  const existing=await relayPort(cfg)
  if (existing) return existing
  const probe = createServer()
  probe.listen(0,relayHost(cfg))
  await once(probe,'listening')
  const port = probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  await writeFile(portFile(cfg),String(port),{flag:'wx',mode:0o600})
  return port
}

export async function startRelay(cfg,pool) {
  const port=await relayPort(cfg)
  if (!port) return
  cfg.relayPort=port
  const server = modelRelay((access,request)=>authorizeModel(cfg,pool,access,true,request),undefined,pool,
    access=>workspaceCatalog(cfg,pool,access),traceWriter(cfg.state))
  server.listen(port,relayHost(cfg))
  await once(server,'listening')
  return server
}

export async function relayLive(cfg) {
  const port=await relayPort(cfg)
  if (!port) return false
  try {
    const result=await fetch('http://'+relayHost(cfg)+':'+port+'/healthz',{redirect:'error',signal:AbortSignal.timeout(1800)})
    return result.ok && await result.text()==='workthink-model-relay'
  } catch { return false }
}
