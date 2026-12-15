import { Transform } from 'node:stream'
import { event, transaction } from '../../platform/src/shared.mjs'

// CNY per million tokens, expressed in fen. Source and effective date are
// documented in docs/development/platform.md. Rates are estimates, not bills.
const rates = { flash:[2,100,400], pro:[15,450,1350] }
export const unitsPerYuan = 100000000
export const monthStart = "date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'"

export function modelFamily(model) {
  if (model==='deepseek-v4-pro') return 'pro'
  if (['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp'].includes(model)) return 'flash'
}
export function isPeak(time) {
  const day=time.getUTCDay(), hour=time.getUTCHours()
  return day>=1 && day<=5 && ((hour>=1 && hour<4) || (hour>=6 && hour<10))
}

export function estimate(family,peak,{input,cached,output}) {
  const [hit,miss,out] = rates[family]
  return (cached*hit + input*miss + output*out)*(peak ? 2:1)
}

export class UsageTap extends Transform {
  constructor(streaming,protocol='anthropic-messages') {
    super()
    this.streaming = streaming
    this.openai = protocol==='openai-completions'
    this.decoder = new TextDecoder()
    this.pending = ''
    this.seen = {}
    this.complete = false
    this.invalid = false
    this.finalOutput = false
  }

  consume(raw) {
    if (!raw) return
    if (raw === '[DONE]') {
      if(this.openai) this.complete=true
      return
    }
    let data
    try { data=JSON.parse(raw) } catch { this.invalid=true; return }
    if(data?.error||!data||typeof data!=='object'){this.invalid=true;return}
    if(this.openai){
      const u=data.usage
      if(u){
        const cached=u.prompt_tokens_details?.cached_tokens??u.prompt_cache_hit_tokens??0
        if(![u.prompt_tokens,u.completion_tokens,cached].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2097152)
          || cached>u.prompt_tokens) {this.invalid=true;return}
        // Chat Completions includes cache hits in the prompt total.
        this.seen={input_tokens:u.prompt_tokens-cached,cache_read_input_tokens:cached,output_tokens:u.completion_tokens}
      }
      if(!this.streaming&&Array.isArray(data.choices)) this.complete=true
      return
    }
    const usage = data.message?.usage ?? data.usage
    if (usage) {
      for (const k of ['input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens']) {
        const n=usage[k]
        if (n===undefined) continue
        if (!Number.isSafeInteger(n) || n<0 || n>2097152) { this.invalid=true; return }
        // Delta frames report cumulative values, not an amount to add.
        this.seen[k]=Math.max(this.seen[k] ?? 0,n)
      }
    }
    if (data.type==='message_delta' && usage?.output_tokens!==undefined) this.finalOutput=true
    if (data.type==='message_stop' || (!this.streaming && data.type==='message')) this.complete=true
    if (data.type==='error') this.invalid=true
  }

  parse(text,final=false) {
    if (this.invalid) return
    this.pending+=text
    if (this.streaming) {
      const lines=this.pending.split('\n')
      this.pending=lines.pop()
      if (final) lines.push(this.pending)
      for (const line of lines) if (line.startsWith('data:')) this.consume(line.slice(5).trim())
    } else if (final) this.consume(this.pending)
    if (this.pending.length > (this.streaming ? 2097152:16777216)) this.invalid=true
  }
  _transform(chunk,encoding,done) {
    this.parse(this.decoder.decode(chunk,{stream:true}))
    done(null,chunk)
  }
  _flush(done) {
    this.parse(this.decoder.decode(),true)
    this.pending=''
    done()
  }
  totals() {
    const v=this.seen
    if (this.streaming && !this.openai && !this.finalOutput) return
    if (this.invalid || !this.complete || v.input_tokens===undefined || v.output_tokens===undefined) return
    return {input:v.input_tokens+(v.cache_creation_input_tokens ?? 0),cached:v.cache_read_input_tokens ?? 0,
      output:v.output_tokens}
  }
}

export async function setBudget(pool,login,monthlyFen,models) {
  if (!['all','flash','pro'].includes(models) || (monthlyFen!==null &&
    (!Number.isSafeInteger(monthlyFen) || monthlyFen<0 || monthlyFen>100000000))) throw new Error('模型或预算无效。')
  await transaction(pool,async db=>{
    const {rows:[user]}=await db.query('SELECT id FROM employees WHERE login=$1 FOR UPDATE',[login])
    if (!user) throw new Error('账号不存在。')
    await db.query(`INSERT INTO model_policy(owner_id,monthly_fen,models) VALUES ($1,$2,$3)
      ON CONFLICT(owner_id) DO UPDATE SET monthly_fen=$2,models=$3`,[user.id,monthlyFen,models])
    await event(db,user.id,'budget_changed')
  })
}

// Serialize budget reservations per employee. Reserve a worst-case context
// and maximum requested output at the peak price before using the provider.
// If the provider never reports complete usage, retain that hold this month.
export async function reserveUsage(pool,subject,body) {
  const model=body?.model
  const family=modelFamily(model)
  const profile=subject.profile
  const provider=subject.provider
  const limit=body?.max_tokens??body?.max_completion_tokens
  if (!(profile?profile.id===model&&provider:family) || !Number.isSafeInteger(limit) || limit<=0 ||
      limit>(profile?.maxTokens??393216) || body.n!==undefined&&body.n!==1 ||
      body.max_tokens!==undefined&&body.max_completion_tokens!==undefined)
    return {denied:400,message:'模型或输出上限不受支持。'}
  const peak=!profile&&isPeak(new Date())
  const prices=profile?.prices??rates[family].map(v=>peak?v*2:v)
  const hold=profile?Math.max(prices[0],prices[1])*profile.contextWindow+prices[2]*limit:
    estimate(family,true,{input:1048576,cached:0,output:limit})
  return transaction(pool,async db=>{
    const {rows:[user]}=await db.query(`SELECT id FROM employees WHERE id=$1 AND enabled FOR UPDATE`,[subject.owner])
    if (!user) return {denied:403,message:'员工已停用。'}
    const {rows:[space]}=await db.query(`UPDATE workspaces SET last_active_at=now(),pending_at=NULL
      WHERE id=$1 AND owner_id=$2 AND state='ready' AND generation=$3 RETURNING generation`,
    [subject.workspace,subject.owner,subject.generation])
    if (!space) return {denied:403,message:'工作区已停止。'}
    if(provider) {
      const current=await db.query(`SELECT 1 FROM model_providers WHERE id=$1 AND binding=$2
        AND revision=$3 AND enabled FOR SHARE`,[provider.id,provider.binding,provider.revision])
      if(!current.rowCount) return {denied:403,message:'供应商已停用或配置已更新。'}
    }
    const {rows:[policy]}=await db.query('SELECT * FROM model_policy WHERE owner_id=$1',[subject.owner])
    let denied=0
    if (!profile && policy && policy.models!=='all' && policy.models!==family) denied=403
    if (!denied && policy?.monthly_fen!=null) {
      const {rows:[row]}=await db.query(`SELECT COALESCE(sum(estimate+reserved),0) AS used
        FROM model_usage WHERE owner_id=$1 AND started_at>=`+monthStart,[subject.owner])
      if (policy.monthly_fen===0||Number(row.used)+hold>policy.monthly_fen*1000000) denied=402
    }
    const {rows:[usage]}=await db.query(`INSERT INTO model_usage
      (owner_id,workspace_id,generation,model,peak,reserved,outcome,http_status,completed_at,
        provider_id,provider_name,protocol,pricing)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $7='limited' THEN now() END,$9,$10,$11,$12) RETURNING id`,
    [subject.owner,subject.workspace,subject.generation,model,peak,denied?0:hold,denied?'limited':'pending',denied||null,
      provider?.id??null,provider?.label??'DeepSeek',provider?.protocol??'anthropic-messages',
      JSON.stringify({unit:'CNY/1M',cachedFen:prices[0],inputFen:prices[1],outputFen:prices[2]})])
    if (denied) return {denied,message:denied===402?'本月模型预算不足，请联系管理员。':'本账号未开放该模型。'}
    return {id:usage.id,peak,family,prices}
  })
}

export async function finishUsage(pool,usage,status,totals) {
  if (!usage?.id) return
  const outcome=totals ? 'success' : status>=400 && status<500 ? 'error':'incomplete'
  const amount=totals ? totals.cached*usage.prices[0]+totals.input*usage.prices[1]+totals.output*usage.prices[2] : 0
  await pool.query(`UPDATE model_usage SET outcome=$2,http_status=$3,completed_at=now(),
    input_tokens=$4,cached_tokens=$5,output_tokens=$6,estimate=$7,
    reserved=CASE WHEN $2='incomplete' THEN reserved ELSE 0 END
    WHERE id=$1 AND outcome='pending'`,[usage.id,outcome,status||null,totals?.input||0,totals?.cached||0,
    totals?.output||0,amount])
}
