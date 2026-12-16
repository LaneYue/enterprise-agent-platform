// Keep complete JSON or SSE frames until they have passed validation.
// Some compatible services send error details in an HTTP 200 response.
// Never forward those details or let a split credential escape in chunks.
class ResponseError extends Error {}
function invalid(kind='protocol_error',message='模型服务返回了异常响应。') {
  throw Object.assign(new ResponseError(message),{kind})
}

function checkedJSON(text,key) {
  let result
  try {result=JSON.parse(text)} catch {invalid('invalid_json')}
  if(!result || typeof result!=='object' || Array.isArray(result)) invalid()
  if(result.error || result.type==='error')invalid('provider_error')
  if(result.choices!=null&&!Array.isArray(result.choices))invalid()
  if(result.choices?.some(c=>c?.error))invalid('provider_error')
  // JSON.stringify canonicalizes escaped provider text (including \u escapes).
  if(text.includes(key)||JSON.stringify(result).includes(JSON.stringify(key).slice(1,-1)))invalid('unsafe_response')
  return result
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
      append(id+'reasoning',delta?.reasoning_content??delta?.reasoning)
      append(id+'refusal',delta?.refusal)
      append(id+'args',delta?.function_call?.arguments)
      if(Array.isArray(delta?.tool_calls))for(const tool of delta.tool_calls) {
        const channel=id+'tool/'+(tool?.index??0)
        append(channel+'/args',tool?.function?.arguments)
        append(channel+'/name',tool?.function?.name)
      }
    }
    return active.size>0
  }
}

function frame(raw,key,state) {
  const data=[]
  let event=''
  for(const line of raw.split(/\r\n?|\n/)){
    if(line.startsWith('event:'))event=line.slice(6).trim()
    if(line.startsWith('data:'))data.push(line.slice(5).trimStart())
  }
  if(event==='error')invalid('provider_error')
  if(event.includes(key)||!/^[\w.-]{0,80}$/.test(event))invalid()
  if(!data.length)return
  const payload=data.join('\n').trim()
  if(state.complete)invalid()
  const message=payload==='[DONE]'?null:checkedJSON(payload,key)
  if(!message || message.type==='message_stop') {
    if((!message)!==(state.protocol==='openai-completions'))invalid()
    state.complete=true
  }
  state.trace?.frame(message,state.complete)
  // Comments, IDs, retry directives and unrecognized metadata are not needed
  // by either model protocol. Forward only the validated application frame.
  const result=Buffer.from((event?'event: '+event+'\n':'')+'data: '+(message?JSON.stringify(message):payload)+'\n\n')
  // Withhold the candidate prefix too. Preserve ordering and bound memory
  // if an upstream leaves one channel suspended while streaming another.
  if(message&&state.check(message)&&!state.complete) {
    state.heldBytes+=result.length
    if(state.heldBytes>2097152)invalid('held_limit')
    state.held.push(result)
    return
  }
  if(!state.held.length)return result
  const safe=Buffer.concat([...state.held,result])
  state.held=[]
  state.heldBytes=0
  return safe
}

export async function* checkedReply(body,streaming,key,protocol='openai-completions',trace) {
  try {
    yield* decodeReply(body,streaming,key,protocol,trace)
  } catch(error) {
    const kind=error instanceof ResponseError?error.kind:
      error?.code==='ERR_ENCODING_INVALID_ENCODED_DATA'?'invalid_utf8':'upstream_transport'
    trace?.fail(kind,error)
    throw error
  }
}

async function* decodeReply(body,streaming,key,protocol,trace) {
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let pending=''
  const state={trace,complete:false,protocol,check:deltaGuard(key),held:[],heldBytes:0}
  for await(const part of body) {
    trace?.packet(part.byteLength)
    pending+=decoder.decode(part,{stream:true})
    if(streaming) {
      const frames=pending.split(/\r?\n\r?\n/)
      pending=frames.pop()
      for(const raw of frames){
        if(raw.length>2097152)invalid('frame_limit')
        const safe=frame(raw,key,state)
        if(safe){
          yield safe
          if(state.complete)trace?.terminalForwarded()
        }
      }
    }
    if(pending.length>(streaming?2097152:16777216))invalid('frame_limit')
  }
  trace?.eof()
  pending+=decoder.decode()
  if(!streaming) {
    const result=checkedJSON(pending,key)
    trace?.frame(result,true)
    yield Buffer.from(pending)
    trace?.terminalForwarded()
    return
  }
  if(pending.trim()){
    const safe=frame(pending,key,state)
    if(safe){
      yield safe
      if(state.complete)trace?.terminalForwarded()
    }
  }
  // A clean HTTP EOF can still be a truncated model turn. Do not close the
  // downstream response successfully on incomplete tool arguments or text.
  // A real length/max_tokens stop with a terminator is left to native DSH.
  if(!state.complete) invalid('eof_without_terminal','模型回复中途断开。')
}
