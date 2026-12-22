// The administrator controls upstream configuration. Workspaces only know
// their allowed model IDs, an opaque route binding and the local relay URL.
import { randomUUID } from 'node:crypto'
import { HttpError } from '../../platform/src/store.mjs'
import { transaction } from '../../platform/src/shared.mjs'
import { seal, openSecret } from '../../platform/src/vault.mjs'
import { validModelTarget,fetchModel } from '../../platform/src/service-network.mjs'
import { validateCapabilities } from './model-config.mjs'

const protocols=['anthropic-messages','openai-completions']
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const check=(ok,message='请检查供应商配置。',status=400)=>{if(!ok) throw new HttpError(status,message)}
const stale='供应商配置已变化，请刷新后重试。'
const validText=(s,n)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=n&&s.isWellFormed()&&!/[\0-\x1f\x7f]/.test(s)
const bounded=(n,max)=>Number.isSafeInteger(n)&&n>=1&&n<=max
const validModelId=id=>validText(id,128)&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/.test(id)

// Deployment headers belong to the upstream connection. The client may
// contribute only pi-ai's automatic Messages beta marker, and only when the
// administrator did not set one. Never allow the route to redefine transport.
const reserved=new Set([
  'authorization','x-api-key','api-key','x-goog-api-key','cf-aig-authorization','www-authenticate',
  'anthropic-version','host','accept','accept-encoding','connection','keep-alive','upgrade',
  'content-type','content-length','content-encoding','transfer-encoding','te','trailer','expect',
  'forwarded','via','origin','referer','cookie','set-cookie','user-agent','x-real-ip','x-http-method-override',
  'metadata','metadata-flavor','x-aws-ec2-metadata-token','x-aws-ec2-metadata-token-ttl-seconds',
  'constructor','__proto__','prototype',
])
function validateHeaders(headers,protocol) {
  if(headers===undefined)return
  check(headers && typeof headers==='object' && !Array.isArray(headers) && Object.keys(headers).length<=32,
    '请填写不超过 32 个自定义请求头。')
  const result={}
  for(const [field,value] of Object.entries(headers)) {
    const name=field.toLowerCase()
    check(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(field) && !Object.hasOwn(result,name),
      '自定义请求头名称无效或重复。')
    check(!reserved.has(name) && !/^(proxy|sec|x-forwarded|x-workthink|x-stainless)-/.test(name),
      '不能覆盖鉴权、传输或平台保留请求头。')
    check(name!=='anthropic-beta'||protocol==='anthropic-messages','只有 Messages 接口支持 anthropic-beta。')
    check(typeof value==='string' && value===value.trim() && /^[\x20-\x7e]{0,4096}$/.test(value),
      '请求头值只能使用可见 ASCII 字符，不能有首尾空格，最多 4096 个字符。')
    result[name]=value
  }
  return result
}

function validateEndpoint(endpoint,cfg,pool) {
  const hint='请输入 HTTP 或 HTTPS 接口根地址，不含密钥、参数或片段。'
  check(validText(endpoint,512)&&/^https?:\/\/[^/]/i.test(endpoint)&&!/[?#\\\s]/.test(endpoint),hint)
  let target
  try { target=new URL(endpoint) } catch { throw new HttpError(400,hint) }
  check(!target.username&&!target.password,hint)
  check(validModelTarget(target,cfg,pool),'不能使用特殊网络地址、平台服务端口或本机特权端口。')
  const base=target.href.replace(/\/+$/,'')
  check(!/\/(messages|chat\/completions|models)$/i.test(base),'请填接口根地址，去掉末尾的具体请求路径。')
  return base
}

function validateConnection({protocol,endpoint,headers,ordinaryHeaders=[]},cfg,pool) {
  check(protocols.includes(protocol),'请选择接口协议。')
  const base=validateEndpoint(endpoint,cfg,pool)
  const custom=validateHeaders(headers,protocol)
  check(Array.isArray(ordinaryHeaders)&&ordinaryHeaders.every(name=>typeof name==='string'&&
    Object.hasOwn(custom??{},name.toLowerCase())),'普通请求头必须是已填写的请求头。')
  const names=ordinaryHeaders.map(name=>name.toLowerCase())
  check(new Set(names).size===names.length,'普通请求头名称不能重复。')
  return {protocol,endpoint:base,headers:custom,ordinaryHeaders:names}
}

export function validateProvider(body,cfg,pool) {
  const {label,protocol,models,defaultModel,config}=body
  check(validText(label,48),'请填写供应商名称。')
  const target=validateConnection(body,cfg,pool)
  check(Array.isArray(models)&&models.length>=1&&models.length<=32,'请配置 1 至 32 个模型。')
  const ids=new Set()
  for(const model of models) {
    const {id,name,contextWindow,maxTokens}=model??{}
    check(validModelId(id)&&!ids.has(id)&&validText(name,64),
      '请核对模型标识和名称，同一家供应商不能有重复模型。')
    ids.add(id)
    check(bounded(contextWindow,2097152)&&bounded(maxTokens,393216)&&contextWindow>=maxTokens,
      '请检查上下文和最大输出，输出不能超过上下文。')
  }
  check(ids.has(defaultModel),'请从该供应商选择默认模型。')
  return {...target,label,defaultModel,...validateCapabilities(protocol,config,models)}
}

function upstreamBase({endpoint,protocol}) {
  return protocol==='anthropic-messages'&&!endpoint.endsWith('/v1')?endpoint+'/v1':endpoint
}

export function upstreamURL(item) {
  return upstreamBase(item)+(item.protocol==='openai-completions'?'/chat/completions':'/messages')
}

export function providerHeaders(protocol,key,stream=true,custom={},beta) {
  return {...custom,'content-type':'application/json',accept:stream?'text/event-stream':'application/json',
    ...(protocol==='anthropic-messages' && beta && !custom['anthropic-beta']?{'anthropic-beta':beta}:{}),
    ...(protocol==='openai-completions'?{authorization:'Bearer '+key}:
      {'anthropic-version':'2023-06-01','x-api-key':key})}
}

export function modelCompat(config,model) {
  return {...config?.compat,...model.compat}
}

// pi-ai sees the local relay URL, so its OpenAI dialect has the generic
// completion-token default. Test and dispatch the same field on this route.
export function outputField(openai,compat) {
  return openai ? compat.maxTokensField ?? 'max_completion_tokens' : 'max_tokens'
}

function checkProviderAbort(signal) {
  if(signal?.reason?.name==='TimeoutError')throw new HttpError(504,'供应商操作超时，原配置保持不变。')
  signal?.throwIfAborted()
}

async function providerJSON(body,budget={bytes:0}) {
  const chunks=[]
  for await(const chunk of body) {
    budget.bytes+=chunk.length
    if(budget.bytes>1024*1024)throw Error()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks))
}

async function listModels(item,key,send,signal) {
  const url=new URL(upstreamBase(item)+'/models')
  const after=item.protocol==='openai-completions'?'after':'after_id'
  const headers=providerHeaders(item.protocol,key,false,item.headers)
  delete headers['content-type']
  const secrets=[key]
  for(const [name,value] of Object.entries(item.headers)) {
    if(!item.ordinaryHeaders.includes(name))secrets.push(value)
  }
  // Local API placeholders and deployment flags often occur inside model names.
  const echoes=value=>secrets.some(secret=>secret.length<8?value===secret:value.includes(secret))
  const deadline=AbortSignal.timeout(12000)
  const cancel=signal?AbortSignal.any([signal,deadline]):deadline
  const budget={bytes:0},cursors=new Set(),models=new Map()
  let message='获取模型列表失败，请核对接口地址、协议和网络，或手动添加模型。'
  try {
    for(let n=1;n<=20;n++) {
      cancel.throwIfAborted()
      const response=await send(url.href,{method:'GET',headers,redirect:'error',signal:cancel})
      if(!response.ok) {
        await response.body?.cancel()
        if([401,403].includes(response.status))message='供应商拒绝访问模型列表，请核对密钥、请求头和权限。'
        if([404,405].includes(response.status))message='未找到模型列表接口，请核对接口根地址或手动添加模型。'
        throw Error()
      }
      const page=await providerJSON(response.body,budget)
      cancel.throwIfAborted()
      if(!Array.isArray(page?.data)||page.error||page.type==='error')throw Error()
      for(const row of page.data) {
        const id=row?.id
        if(!validModelId(id)||models.has(id))continue
        const model={id}
        const name=row.display_name??row.name
        const context=row.context_window??row.context_length??row.max_model_len
        const output=row.max_output_tokens??row.max_tokens
        if(validText(name,64))model.name=name
        if(bounded(context,2097152)&&context>1)model.contextWindow=context
        if(bounded(output,393216)&&(!model.contextWindow||output<model.contextWindow))model.maxTokens=output
        if(echoes(id)||(model.name&&echoes(model.name)))throw Error()
        models.set(id,model)
      }
      if(page.has_more===undefined||page.has_more===false)return {models:[...models.values()]}
      // Never follow an upstream-supplied URL or put echoed credentials in a query.
      const cursor=page.last_id??page.data.at(-1)?.id
      if(page.has_more!==true||!validText(cursor,512)||cursors.has(cursor)||echoes(cursor))throw Error()
      cursors.add(cursor)
      url.searchParams.set(after,cursor)
    }
  } catch {
    if(deadline.aborted)throw new HttpError(504,'获取模型列表超时，请重试或手动添加模型。')
    checkProviderAbort(signal)
    throw new HttpError(502,message)
  }
  throw new HttpError(502,'模型列表页数过多，请手动添加模型。')
}

export async function probeProvider(item,key,send=fetchModel,signal) {
  const {protocol,defaultModel}=item
  const openai=protocol==='openai-completions'
  const model=item.models.find(m=>m.id===defaultModel)
  const field=outputField(openai,modelCompat(item.config,model))
  const deadline=AbortSignal.timeout(Math.min(item.config?.timeoutMs ?? 12000,30000))
  try {
    const response=await send(upstreamURL(item),{method:'POST',headers:providerHeaders(protocol,key,false,item.headers),
      redirect:'error',signal:signal?AbortSignal.any([signal,deadline]):deadline,body:JSON.stringify({
        model:defaultModel,[field]:Math.min(model.maxTokens,32),stream:false,
        messages:[{role:'user',content:'Reply with OK.'}],
      })})
    if(!response.ok){await response.body?.cancel();throw Error()}
    const answer=await providerJSON(response.body)
    if(answer?.error || !(openai ? answer?.choices?.[0]?.message?.role==='assistant' :
      answer?.type==='message'&&Array.isArray(answer.content))) throw Error()
  } catch {
    if(deadline.aborted)throw new HttpError(504,'默认模型连接测试超时，原配置保持不变。')
    checkProviderAbort(signal)
    throw new HttpError(502,'默认模型测试失败，请核对接口地址、协议、网络和凭据。原配置保持不变。')
  }
}

export async function providerList(db) {
  return (await db.query(`SELECT p.id,p.binding,p.label,p.protocol,p.endpoint,p.models,p.config,p.header_names AS "headerNames",
    COALESCE(s.ordinary_headers,'{}') AS "ordinaryHeaders",
    p.default_model AS "defaultModel",p.enabled,p.revision,p.tested_at AS "testedAt",
    s.provider_id IS NOT NULL AS configured FROM model_providers p
    LEFT JOIN model_secrets s ON s.provider_id=p.id ORDER BY p.label`)).rows.map(p=>({...p,
      models:p.models.map(({prices,pricing,...spec})=>spec)}))
}

const keyFor=(cfg,id,sealed)=>openSecret(cfg.adminKey,'model:'+id,sealed)
const headersFor=(cfg,row)=>row?.sealed_headers?openSecret(cfg.adminKey,'model-headers:'+row.id,row.sealed_headers):{}
const connection=`SELECT p.*,s.sealed,s.sealed_headers,s.ordinary_headers FROM model_providers p LEFT JOIN model_secrets s ON s.provider_id=p.id`

// Omission keeps the old set. An explicit object replaces it; an empty
// value keeps just that saved field. Never replay a secret at a new target.
function resolveHeaders(cfg,old,item,newTarget) {
  const submitted=item.headers
  if(newTarget && old.sealed_headers)check(submitted!==undefined,'更换接口地址或协议时必须重新填写或移除请求头。')
  const prior=newTarget?{}:headersFor(cfg,old)
  if(submitted===undefined)return prior
  for(const name of Object.keys(submitted)) {
    if(submitted[name]!=='')continue
    check(Object.hasOwn(prior,name),'请填写新增请求头的值。更换接口地址或协议后，需重新填写或移除请求头。')
    check(!item.ordinaryHeaders.includes(name)||old.ordinary_headers?.includes(name),
      '改为普通头时，必须重新填写非敏感值。')
    submitted[name]=prior[name]
  }
  return submitted
}

export async function manageProvider(cfg,pool,body,send=fetchModel,signal) {
  checkProviderAbort(signal)
  const {id,action,revision}=body
  const draft=['save','test','listModels'].includes(action)
  check(draft||['enable','disable','delete'].includes(action))
  check(id==null?draft:typeof id==='string'&&uuid.test(id)&&bounded(revision,2147483647))
  const old=id?(await pool.query(connection+' WHERE p.id=$1 AND p.revision=$2',[id,revision])).rows[0]:null
  if(id) check(old,stale,409)
  const toggle=action==='enable'||action==='disable'
  if(toggle) check(body.key==null&&body.headers===undefined&&body.ordinaryHeaders===undefined,'启停操作只使用已保存的凭据，请在编辑供应商时更新密钥或请求头。')
  const current=id??randomUUID()
  let item, key, rotate=false
  if(!['disable','delete'].includes(action)) {
    if(action==='listModels')item=validateConnection(body,cfg,pool)
    else if(action==='enable'||(action==='test'&&old&&!body.models)){
      validateEndpoint(old.endpoint,cfg,pool)
      item={...old,defaultModel:old.default_model}
    }else item=validateProvider(body,cfg,pool)
    const newTarget=old&&(old.endpoint!==item.endpoint||old.protocol!==item.protocol)
    if(newTarget) check(!!body.key,'更换接口地址或协议时必须输入新凭据。')
    if(body.headers===undefined&&body.ordinaryHeaders===undefined)item.ordinaryHeaders=old?.ordinary_headers??[]
    item.headers=validateHeaders(resolveHeaders(cfg,old,item,newTarget),item.protocol)
    key=body.key||(old?.sealed?keyFor(cfg,id,old.sealed):null)
    check(validText(key,4096)&&/^[\x21-\x7e]+$/.test(key),'请填写有效的服务端密钥。')
    if(action==='listModels')return listModels(item,key,send,signal)
    await probeProvider(item,key,send,signal)
    checkProviderAbort(signal)
    if(action==='test') return {ok:true}
    // Retired routes must never redirect old conversations to a new host,
    // or regain access when an administratively removed model reappears.
    rotate=newTarget||!!old?.models.some(m=>!item.models.some(next=>
      next.id===m.id&&next.maxTokens===m.maxTokens&&next.contextWindow===m.contextWindow))
  }
  try {
    return await transaction(pool,async db=>{
      if(id) {
        const locked=await db.query('SELECT 1 FROM model_providers WHERE id=$1 AND revision=$2 FOR UPDATE',[id,revision])
        check(locked.rowCount,stale,409)
      }
      checkProviderAbort(signal)
      if(action==='delete') {
        check(!old.enabled,'请先停用供应商，再删除。',409)
        await db.query('DELETE FROM model_providers WHERE id=$1',[id])
      } else if(toggle) {
        await db.query(`UPDATE model_providers SET enabled=$2,revision=revision+1,updated_at=now(),
          tested_at=CASE WHEN $2 THEN now() ELSE tested_at END WHERE id=$1`,[id,action==='enable'])
      } else {
        const names=Object.keys(item.headers)
        const args=[current,item.label,item.protocol,item.endpoint,JSON.stringify(item.models),item.defaultModel,
          JSON.stringify(item.config),names]
        if(id) await db.query(`UPDATE model_providers SET label=$2,protocol=$3,endpoint=$4,models=$5,
          default_model=$6,config=$7,header_names=$8,
          binding=CASE WHEN $9 THEN gen_random_uuid() ELSE binding END,revision=revision+1,
          updated_at=now(),tested_at=now() WHERE id=$1`,[...args,rotate])
        else await db.query(`INSERT INTO model_providers(id,label,protocol,endpoint,models,default_model,config,header_names)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,args)
        await db.query(`INSERT INTO model_secrets(provider_id,sealed,sealed_headers,ordinary_headers) VALUES($1,$2,$3,$4)
          ON CONFLICT(provider_id) DO UPDATE SET sealed=excluded.sealed,sealed_headers=excluded.sealed_headers,
            ordinary_headers=excluded.ordinary_headers`,
        [current,seal(cfg.adminKey,'model:'+current,key),names.length?seal(cfg.adminKey,'model-headers:'+current,item.headers):null,
          item.ordinaryHeaders])
      }
      await db.query(`INSERT INTO activity(kind,resource,actor,outcome) VALUES ($1,$2,'admin','success')`,
        ['provider_'+action,current+' · '+(item?.label??old.label)])
      checkProviderAbort(signal)
      return {ok:true,id:current,renewGrants:rotate}
    })
  } catch(error) {
    if(error.code==='23505') throw new HttpError(409,'供应商名称已存在，请更换名称。')
    throw error
  }
}

// Only explicit model selections are copied into the grant. Adding a new
// upstream model later does not implicitly extend anyone's authority.
export async function selectionFor(pool,selection) {
  const {models,preferred}=selection??{}
  check(Array.isArray(models)&&models.length>=1&&models.length<=64&&models.includes(preferred),
    '请至少选择一个可用模型并指定已授权的默认模型。')
  const options=await providerList(pool)
  const routes=[]
  const valid=new Set()
  for(const p of options) {
    if(!p.enabled||!p.configured)continue
    const allowed=p.models.filter(m=>models.includes(p.binding+'/'+m.id))
    if(!allowed.length)continue
    for(const m of allowed) valid.add(p.binding+'/'+m.id)
    routes.push({binding:p.binding,protocol:p.protocol,label:p.label,config:p.config,models:allowed})
  }
  check(valid.size===models.length,'可用模型已变更，请刷新后重新选择。',409)
  return {routes,preferred}
}

export async function resolveManaged(cfg,pool,grant,{binding,model,protocol}) {
  if(!uuid.test(binding)||!grant.models?.includes(binding+'/'+model))return
  const {rows:[provider]}=await pool.query(connection+' WHERE p.binding=$1 AND p.enabled AND p.protocol=$2',[binding,protocol])
  const profile=provider?.models.find(m=>m.id===model)
  if(!profile||!provider.sealed)return
  validateEndpoint(provider.endpoint,cfg,pool)
  const headers=validateHeaders(headersFor(cfg,provider),protocol)
  return {key:keyFor(cfg,provider.id,provider.sealed),headers,ordinaryHeaders:provider.ordinary_headers,
    url:upstreamURL(provider),endpoint:provider.endpoint,profile,config:provider.config,
    provider:{id:provider.id,label:provider.label,protocol,binding,revision:provider.revision}}
}
