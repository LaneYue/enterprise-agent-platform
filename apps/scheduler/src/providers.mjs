// The administrator controls upstream configuration. Workspaces only know
// their allowed model IDs, an opaque route binding and the local relay URL.
import { randomUUID } from 'node:crypto'
import { HttpError } from '../../platform/src/store.mjs'
import { transaction } from '../../platform/src/shared.mjs'
import { seal, openSecret } from '../../platform/src/vault.mjs'

const protocols=['anthropic-messages','openai-completions']
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const check=(ok,message='请检查供应商配置。',status=400)=>{if(!ok) throw new HttpError(status,message)}
const stale='供应商配置已变化，请刷新后重试。'
const validText=(s,n)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=n&&s.isWellFormed()&&!/[\0-\x1f\x7f]/.test(s)
const bounded=(n,max)=>Number.isSafeInteger(n)&&n>=1&&n<=max

export function validateProvider({label,protocol,endpoint,models,defaultModel}) {
  check(validText(label,48)&&protocols.includes(protocol),'请填写名称并选择接口协议。')
  const hint='请输入 HTTPS 接口根地址，不含密钥、参数或片段。本机测试可使用 127.0.0.1 的非特权端口。'
  check(validText(endpoint,512)&&!/[?#\\\s]/.test(endpoint),hint)
  let target
  try { target=new URL(endpoint) } catch { throw new HttpError(400,hint) }
  check(!target.username&&!target.password&&(target.protocol==='https:'||
    (target.protocol==='http:'&&target.hostname==='127.0.0.1'&&Number(target.port)>=1024)),hint)
  const base=target.href.replace(/\/+$/,'')
  check(!/\/(messages|chat\/completions)$/i.test(base),'请填接口根地址，去掉末尾的具体请求路径。')
  check(Array.isArray(models)&&models.length>=1&&models.length<=32,'请配置 1 至 32 个模型。')
  const ids=new Set()
  const rows=models.map(model=>{
    const {id,name,contextWindow,maxTokens,prices}=model??{}
    check(validText(id,128)&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/.test(id)&&!ids.has(id)&&validText(name,64),
      '请核对模型标识和名称，同一家供应商不能有重复模型。')
    ids.add(id)
    check(bounded(contextWindow,2097152)&&bounded(maxTokens,393216)&&contextWindow>=maxTokens,
      '请检查上下文和最大输出，输出不能超过上下文。')
    // Integer fen per million tokens, in cache-read, input and output order.
    check(Array.isArray(prices)&&prices.length===3&&prices.every(n=>Number.isInteger(n)&&n>=0&&n<=10000000),
      '请填写每百万 Token 的三个单价，精确到分。')
    return {id,name,contextWindow,maxTokens,prices}
  })
  check(ids.has(defaultModel),'请从该供应商选择默认模型。')
  return {label,protocol,endpoint:base,models:rows,defaultModel}
}

export function upstreamURL({endpoint,protocol}) {
  if(protocol==='openai-completions') return endpoint+'/chat/completions'
  return endpoint+(endpoint.endsWith('/v1')?'':'/v1')+'/messages'
}

export function providerHeaders(protocol,key,stream=true) {
  return {'content-type':'application/json',accept:stream?'text/event-stream':'application/json',
    ...(protocol==='openai-completions'?{authorization:'Bearer '+key}:
      {'anthropic-version':'2023-06-01','x-api-key':key})}
}

export async function probeProvider(item,key,send=fetch) {
  const {protocol,defaultModel}=item
  const openai=protocol==='openai-completions'
  const limit=item.models.find(m=>m.id===defaultModel).maxTokens
  try {
    const response=await send(upstreamURL(item),{method:'POST',headers:providerHeaders(protocol,key,false),
      redirect:'error',signal:AbortSignal.timeout(12000),body:JSON.stringify({
        model:defaultModel,max_tokens:Math.min(limit,32),stream:false,
        messages:[{role:'user',content:'Reply with OK.'}],
      })})
    if(!response.ok){await response.body?.cancel();throw Error()}
    const chunks=[]
    let size=0
    for await(const chunk of response.body) {
      size+=chunk.length
      if(size>1024*1024) throw Error()
      chunks.push(chunk)
    }
    const answer=JSON.parse(Buffer.concat(chunks))
    if(answer?.error || !(openai ? answer?.choices?.[0]?.message?.role==='assistant' :
      answer?.type==='message'&&Array.isArray(answer.content))) throw Error()
  } catch {
    throw new HttpError(502,'默认模型测试失败，请核对接口地址、协议、网络和凭据。原配置保持不变。')
  }
}

export async function providerList(db) {
  return (await db.query(`SELECT p.id,p.binding,p.label,p.protocol,p.endpoint,p.models,
    p.default_model AS "defaultModel",p.enabled,p.revision,p.tested_at AS "testedAt",
    s.provider_id IS NOT NULL AS configured FROM model_providers p
    LEFT JOIN model_secrets s ON s.provider_id=p.id ORDER BY p.label`)).rows
}

const keyFor=(cfg,id,sealed)=>openSecret(cfg.adminKey,'model:'+id,sealed)
const connection=`SELECT p.*,s.sealed FROM model_providers p LEFT JOIN model_secrets s ON s.provider_id=p.id`

export async function manageProvider(cfg,pool,body,send=fetch) {
  const {id,action,revision}=body
  check(['save','test','enable','disable','delete'].includes(action))
  check(id==null?(action==='save'||action==='test'):typeof id==='string'&&uuid.test(id)&&bounded(revision,2147483647))
  const old=id?(await pool.query(connection+' WHERE p.id=$1 AND p.revision=$2',[id,revision])).rows[0]:null
  if(id) check(old,stale,409)
  const toggle=action==='enable'||action==='disable'
  if(toggle) check(body.key==null,'启停操作只使用已保存的凭据，请在编辑供应商时更新密钥。')
  const current=id??randomUUID()
  let item, key, rotate=false
  if(!['disable','delete'].includes(action)) {
    item=action==='enable'||(action==='test'&&old&&!body.models)
      ? {...old,defaultModel:old.default_model}:validateProvider(body)
    const newTarget=old&&(old.endpoint!==item.endpoint||old.protocol!==item.protocol)
    if(newTarget) check(!!body.key,'更换接口地址或协议时必须输入新凭据。')
    key=body.key||(old?.sealed?keyFor(cfg,id,old.sealed):null)
    check(validText(key,4096)&&/^[\x21-\x7e]+$/.test(key),'请填写有效的服务端密钥。')
    await probeProvider(item,key,send)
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
      if(action==='delete') {
        check(!old.enabled,'请先停用供应商，再删除。',409)
        await db.query('DELETE FROM model_providers WHERE id=$1',[id])
      } else if(toggle) {
        await db.query(`UPDATE model_providers SET enabled=$2,revision=revision+1,updated_at=now(),
          tested_at=CASE WHEN $2 THEN now() ELSE tested_at END WHERE id=$1`,[id,action==='enable'])
      } else {
        const args=[current,item.label,item.protocol,item.endpoint,JSON.stringify(item.models),item.defaultModel]
        if(id) await db.query(`UPDATE model_providers SET label=$2,protocol=$3,endpoint=$4,models=$5,
          default_model=$6,binding=CASE WHEN $7 THEN gen_random_uuid() ELSE binding END,revision=revision+1,
          updated_at=now(),tested_at=now() WHERE id=$1`,[...args,rotate])
        else await db.query(`INSERT INTO model_providers(id,label,protocol,endpoint,models,default_model)
          VALUES($1,$2,$3,$4,$5,$6)`,args)
        await db.query(`INSERT INTO model_secrets(provider_id,sealed) VALUES($1,$2)
          ON CONFLICT(provider_id) DO UPDATE SET sealed=excluded.sealed`,[current,seal(cfg.adminKey,'model:'+current,key)])
      }
      await db.query(`INSERT INTO activity(kind,resource,actor,outcome) VALUES ($1,$2,'admin','success')`,
        ['provider_'+action,current+' · '+(item?.label??old.label)])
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
    routes.push({binding:p.binding,protocol:p.protocol,label:p.label,
      models:allowed.map(({id,name,contextWindow,maxTokens})=>({id,name,contextWindow,maxTokens}))})
  }
  check(valid.size===models.length,'可用模型已变更，请刷新后重新选择。',409)
  return {routes,preferred}
}

export async function resolveManaged(cfg,pool,grant,{binding,model,protocol}) {
  if(!uuid.test(binding)||!grant.models?.includes(binding+'/'+model))return
  const {rows:[provider]}=await pool.query(connection+' WHERE p.binding=$1 AND p.enabled AND p.protocol=$2',[binding,protocol])
  const profile=provider?.models.find(m=>m.id===model)
  if(!profile||!provider.sealed)return
  return {key:keyFor(cfg,provider.id,provider.sealed),url:upstreamURL(provider),profile,
    provider:{id:provider.id,label:provider.label,protocol,binding,revision:provider.revision}}
}
