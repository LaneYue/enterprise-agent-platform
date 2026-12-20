import { deflateRawSync, inflateRawSync } from 'node:zlib'

// Keep complete JSON or SSE frames until they have passed validation.
// Some compatible services send error details in an HTTP 200 response.
// Never forward those details or let a split credential escape in chunks.
class ResponseError extends Error {}
function invalid(kind='protocol_error',message='模型服务返回了异常响应。') {
  throw Object.assign(new ResponseError(message),{kind})
}

// Short deployment flags like "1" or "prod" commonly occur in counters
// and protocol identifiers. Check decoded string values, not JSON syntax.
// Still match them anywhere in content and across streaming deltas.
const identifiers=new Set(['id','model','object','role','type','finish_reason','stop_reason','system_fingerprint'])
function responseChecks(credentials) {
  const secrets=[...new Set([].concat(credentials).filter(Boolean))]
  // Always scan the API key in full, even if the operator chose a short one.
  const short=secrets.filter((key,i)=>i>0&&key.length<8)
  const full=secrets.filter(key=>!short.includes(key))
  const inspect=short.length ? (name,value)=>{
    if(typeof value==='string' && (identifiers.has(name)
      ?short.includes(value):short.some(key=>value.includes(key))))invalid('unsafe_response')
    return value
  } : undefined
  return {
    inspect,
    encoded:full.map(key=>JSON.stringify(key).slice(1,-1)),
    eventUnsafe:event=>short.includes(event)||full.some(key=>event.includes(key)),
    checks:secrets.map(deltaGuard),
  }
}

function checkedJSON(text,state) {
  let result
  try {result=JSON.parse(text)} catch {invalid('invalid_json')}
  if(!result || typeof result!=='object' || Array.isArray(result)) invalid()
  if(result.error || result.type==='error')invalid('provider_error')
  if(result.choices!=null&&!Array.isArray(result.choices))invalid()
  if(result.choices?.some(c=>c?.error))invalid('provider_error')
  // JSON.stringify canonicalizes escaped provider text (including \u escapes).
  const canonical=JSON.stringify(result,state.inspect)
  if(state.encoded.some(key=>canonical.includes(key)))invalid('unsafe_response')
  return {message:result,canonical}
}

// SDKs join semantic deltas after they have parsed SSE. A credential can
// straddle several individually valid JSON frames. Keep a rolling prefix
// match for each independently assembled text or tool argument stream.
function deltaGuard(key) {
  const prefixes=new Uint32Array(key.length)
  const advance=(matched,char)=>{
    while(matched && key[matched]!==char)matched=prefixes[matched-1]
    return matched+Number(key[matched]===char)
  }
  for(let i=1;i<key.length;i++)prefixes[i]=advance(prefixes[i-1],key[i])
  const active=new Map()
  const closedNames=new Set()
  function append(channel,value) {
    if(typeof value!=='string')return
    let matched=active.get(channel)??0
    for(const char of value) {
      matched=advance(matched,char)
      if(matched===key.length)invalid('unsafe_response')
    }
    if(matched)active.set(channel,matched)
    else active.delete(channel)
  }
  return message=>{
    const block=message.delta??message.content_block
    if(block) {
      append('text',block.text)
      append('thinking',block.thinking)
      append('signature',block.signature)
      append('input:'+message.index,block.partial_json)
    }
    if(Array.isArray(message.choices))for(const choice of message.choices) {
      const id=(choice?.index??0)+'/'
      const delta=choice?.delta??choice?.message
      append(id+'text',delta?.content??choice?.text)
      append(id+'reasoning',delta?.reasoning_content||delta?.reasoning||delta?.reasoning_text)
      if(Array.isArray(delta?.reasoning_details))for(const detail of delta.reasoning_details) {
        append(id+'reasoning.text',detail?.text)
        append(id+'reasoning.summary',detail?.summary)
      }
      append(id+'refusal',delta?.refusal)
      append(id+'args',delta?.function_call?.arguments)
      if(Array.isArray(delta?.tool_calls))for(const tool of delta.tool_calls) {
        const channel=id+'tool/'+(tool?.index??0)
        const args=tool?.function?.arguments??tool?.custom?.input
        const name=tool?.function?.name??tool?.custom?.name
        append(channel+'/args',args)
        // An argument-only delta seals a pending name (e.g. the h in bash).
        // Never accept a name continuation after releasing its prefix.
        if(name) {
          if(closedNames.has(channel))invalid('unsafe_response')
          append(channel+'/name',name)
        } else if(typeof args==='string'&&args&&active.delete(channel+'/name')) {
          closedNames.add(channel)
        }
      }
    }
    return active.size>0
  }
}

function* frame(raw,state) {
  const data=[]
  let event=''
  for(const line of raw.split(/\r\n?|\n/)){
    if(line.startsWith('event:'))event=line.slice(6).trim()
    if(line.startsWith('data:'))data.push(line.slice(5).trimStart())
  }
  if(event==='error')invalid('provider_error')
  if(state.eventUnsafe(event))invalid('unsafe_response')
  if(!/^[\w.-]{0,80}$/.test(event))invalid()
  if(!data.length)return
  const payload=data.join('\n').trim()
  if(state.complete)invalid()
  const {message,canonical}=payload==='[DONE]'?{message:null,canonical:payload}:checkedJSON(payload,state)
  if(!message || message.type==='message_stop') {
    if((!message)!==(state.protocol==='openai-completions'))invalid()
    state.complete=true
  }
  state.trace?.frame(message,state.complete)
  // Comments, IDs, retry directives and unrecognized metadata are not needed
  // by either model protocol. Forward only the validated application frame.
  const result=Buffer.from((event?'event: '+event+'\n':'')+'data: '+canonical+'\n\n')
  // Withhold the candidate prefix too. Preserve ordering and bound memory
  // if an upstream leaves one channel suspended while streaming another.
  // Even if the API key already has a prefix match, update every header
  // guard so overlapping partial matches on other channels are not lost.
  let hold=false
  if(message)for(const check of state.checks)if(check(message))hold=true
  if(hold&&!state.complete) {
    // A suspended channel can hold thousands of repetitive frames.
    state.expanded+=result.length
    if(state.expanded>16777216)invalid('held_limit')
    state.heldBytes+=result.length
    state.held.push(result)
    if(state.heldBytes>=256*1024||state.packed+state.heldBytes>2097152) {
      const block=deflateRawSync(Buffer.concat(state.held),{level:1})
      state.blocks.push(block)
      state.packed+=block.length
      state.held=[]
      state.heldBytes=0
    }
    if(state.packed+state.heldBytes>2097152)invalid('held_limit')
    return
  }
  if(state.expanded){
    for(const block of state.blocks)yield inflateRawSync(block)
    if(state.held.length)yield Buffer.concat(state.held)
    state.blocks=[]
    state.packed=state.expanded=0
    state.held=[]
    state.heldBytes=0
  }
  if(state.complete)state.trace?.markTerminal(result)
  yield result
}

export async function* checkedReply(body,streaming,credentials,protocol='openai-completions',trace) {
  try {
    yield* decodeReply(body,streaming,credentials,protocol,trace)
  } catch(error) {
    const kind=error instanceof ResponseError?error.kind:
      error?.code==='ERR_ENCODING_INVALID_ENCODED_DATA'?'invalid_utf8':'upstream_transport'
    trace?.fail(kind,error)
    throw error
  }
}

async function* decodeReply(body,streaming,credentials,protocol,trace) {
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let pending=''
  const state={trace,complete:false,protocol,...responseChecks(credentials),held:[],heldBytes:0,blocks:[],packed:0,expanded:0}
  for await(const part of body) {
    trace?.packet(part.byteLength)
    pending+=decoder.decode(part,{stream:true})
    if(streaming) {
      const frames=pending.split(/\r?\n\r?\n/)
      pending=frames.pop()
      for(const raw of frames){
        if(raw.length>2097152)invalid('frame_limit')
        yield* frame(raw,state)
      }
    }
    if(pending.length>(streaming?2097152:16777216))invalid('frame_limit')
  }
  trace?.eof()
  pending+=decoder.decode()
  if(!streaming) {
    const {message,canonical}=checkedJSON(pending,state)
    trace?.frame(message,true)
    const safe=Buffer.from(canonical)
    trace?.markTerminal(safe)
    yield safe
    return
  }
  if(pending.trim())yield* frame(pending,state)
  // A clean HTTP EOF can still be a truncated model turn. Do not close the
  // downstream response successfully on incomplete tool arguments or text.
  // A real length/max_tokens stop with a terminator is left to native DSH.
  if(!state.complete) invalid('eof_without_terminal','模型回复中途断开。')
}
