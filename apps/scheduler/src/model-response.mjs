// Keep complete JSON or SSE frames until they have passed validation.
// Some compatible services send error details in an HTTP 200 response.
// Never forward those details or let a split credential escape in chunks.
const invalid=()=>{throw new Error('模型服务返回了异常响应。')}

function checkedJSON(text,key) {
  let result
  try {result=JSON.parse(text)} catch {invalid()}
  if(!result || typeof result!=='object' || Array.isArray(result) || result.error ||
      result.type==='error' || result.choices?.some?.(c=>c?.error)) invalid()
  // JSON.stringify canonicalizes escaped provider text (including \u escapes).
  if(text.includes(key)||JSON.stringify(result).includes(JSON.stringify(key).slice(1,-1)))invalid()
  return result
}

function frame(raw,key,state) {
  const data=[]
  let event=''
  for(const line of raw.split(/\r\n?|\n/)){
    if(line.startsWith('event:'))event=line.slice(6).trim()
    if(line.startsWith('data:'))data.push(line.slice(5).trimStart())
  }
  if(event==='error'||event.includes(key)||!/^[\w.-]{0,80}$/.test(event))invalid()
  if(!data.length)return
  const payload=data.join('\n').trim()
  if(state.complete)invalid()
  const message=payload==='[DONE]'?null:checkedJSON(payload,key)
  if(!message || message.type==='message_stop') {
    if((!message)!==(state.protocol==='openai-completions'))invalid()
    state.complete=true
  }
  // Comments, IDs, retry directives and unrecognized metadata are not needed
  // by either model protocol. Forward only the validated application frame.
  return Buffer.from((event?'event: '+event+'\n':'')+'data: '+(message?JSON.stringify(message):payload)+'\n\n')
}

export async function* checkedReply(body,streaming,key,protocol='openai-completions') {
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let pending=''
  const state={complete:false,protocol}
  for await(const part of body) {
    pending+=decoder.decode(part,{stream:true})
    if(streaming) {
      const frames=pending.split(/\r?\n\r?\n/)
      pending=frames.pop()
      for(const raw of frames){
        if(raw.length>2097152)invalid()
        const safe=frame(raw,key,state)
        if(safe)yield safe
      }
    }
    if(pending.length>(streaming?2097152:16777216))invalid()
  }
  pending+=decoder.decode()
  if(!streaming) {
    checkedJSON(pending,key)
    yield Buffer.from(pending)
    return
  }
  if(pending.trim()){
    const safe=frame(pending,key,state)
    if(safe)yield safe
  }
  // A clean HTTP EOF can still be a truncated model turn. Do not close the
  // downstream response successfully on incomplete tool arguments or text.
  // A real length/max_tokens stop with a terminator is left to native DSH.
  if(!state.complete) throw Error('模型回复中途断开。')
}
