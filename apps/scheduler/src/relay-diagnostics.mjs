import { appendFile,rename,stat } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

// Strict allowlist. In particular, never serialize an Error, its message,
// cause, URL, headers, SSE payload, credentials or any employee attributes.
const transportCodes=new Set(['ECONNRESET','ECONNREFUSED','EPIPE','ENOTFOUND','EAI_AGAIN','ETIMEDOUT',
  'UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT',
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH','ERR_STREAM_PREMATURE_CLOSE','ABORT_ERR',
  'ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','Z_DATA_ERROR','Z_BUF_ERROR'])
const stops=new Set(['stop','end_turn','tool_calls','tool_use','length','max_tokens','stop_sequence',
  'content_filter','refusal','pause_turn','function_call','model_context_window_exceeded'])
const hasText=s=>typeof s==='string'&&s.length>0

export function beginTrace(protocol,sink,requestedStream) {
  const start=performance.now()
  const now=()=>Math.round(performance.now()-start)
  const d={startedAt:new Date().toISOString(),protocol,requestedStream,stream:null,
    sentMs:null,headersMs:null,firstPacketMs:null,firstTokenMs:null,firstTextMs:null,
    lastPacketMs:null,maxGapMs:0,bytes:0,packets:0,frames:0,stop:null,terminal:false,eof:false,clientClose:null}
  const terminals=new WeakSet()
  let fault,code,forwarded=false
  function fail(kind,error) {
    // pipeline() destroys the downstream socket when the reader fails.
    // Preserve the initial cause, never recategorize cleanup as a client abort.
    if(fault||d.clientClose==='after_terminal')return
    fault=kind
    const raw=error?.cause?.code??error?.code
    code=transportCodes.has(raw)?raw:null
    if(kind.startsWith('upstream_')&&(code==='ETIMEDOUT'||code?.endsWith('TIMEOUT')))
      fault='upstream_timeout'
  }
  function output(value) {
    const block=value.delta??value.content_block
    const part=value.choices?.[0]
    const delta=part?.delta??part?.message
    const text=block?.text??delta?.content??part?.text
    const reason=part?.finish_reason??block?.stop_reason??value.stop_reason
    if(hasText(reason))d.stop=stops.has(reason)?reason:'other'
    const content=hasText(text)||Array.isArray(value.content)&&value.content.some(c=>hasText(c?.text))
    if(content)d.firstTextMs??=now()
    if(content||hasText(block?.thinking)||hasText(block?.partial_json)||
       hasText(delta?.reasoning_content)||hasText(delta?.reasoning)||
       hasText(delta?.function_call?.arguments)||Array.isArray(delta?.tool_calls)&&
       delta.tool_calls.some(t=>hasText(t?.function?.arguments)))d.firstTokenMs??=now()
  }
  return {
    fail,
    // UsageTap passes buffers through unchanged. Track identity without
    // retaining response bytes or relying on token accounting.
    markTerminal(chunk){terminals.add(chunk)},
    forwarded(chunk){if(terminals.has(chunk))forwarded=true},
    clientClosed(){
      if(fault)return
      // DSH can stop consuming immediately after [DONE] / message_stop.
      // Aborting the still-open HTTP body then is local cleanup, not a lost turn.
      if(d.terminal&&forwarded)d.clientClose='after_terminal'
      else {
        d.clientClose='before_terminal'
        fail('downstream_closed')
      }
    },
    sent(){d.sentMs=now()},
    headers(stream){d.headersMs=now();d.stream=stream},
    packet(size){
      const t=now()
      d.firstPacketMs??=t
      d.maxGapMs=Math.max(d.maxGapMs,t-(d.lastPacketMs??d.headersMs??t))
      d.lastPacketMs=t
      d.packets++
      d.bytes+=size
    },
    eof(){d.eof=true},
    frame(value,terminal){
      d.frames++
      if(terminal)d.terminal=true
      if(value)output(value)
    },
    finished(){d.elapsedMs=now()},
    async end(id,status,tap,settled) {
      const usage=tap?.totals()?'reported':tap?.invalid?'invalid':'missing'
      const result=fault??(['length','max_tokens'].includes(d.stop)?'output_limit':
        usage!=='reported'?'usage_'+usage:'complete')
      const elapsedMs=d.elapsedMs??now()
      const summary={requestId:id,...d,elapsedMs,status:status||null,result,code:code??null,usage,settled,
        lastPacketAt:d.lastPacketMs===null?null:new Date(Date.parse(d.startedAt)+d.lastPacketMs).toISOString(),
        tailMs:d.lastPacketMs===null?null:elapsedMs-d.lastPacketMs}
      try {await sink(summary)}catch {console.error('Model diagnostics unavailable')}
    }
  }
}

// Host only. Serialize rotation with append. The directory is already private
// to the deployment and outside the backup and employee volumes.
export function traceWriter(state,limit=4*1024*1024) {
  const file=join(state,'relay-diagnostics.ndjson')
  let tail=Promise.resolve()
  return entry=>{
    const line=JSON.stringify(entry)+'\n'
    const write=tail.then(async()=>{
      const size=await stat(file).then(s=>s.size,error=>{
        if(error.code!=='ENOENT')throw error
        return 0
      })
      if(size+Buffer.byteLength(line)>limit)await rename(file,file+'.1')
      await appendFile(file,line,{mode:0o600})
    })
    tail=write.catch(()=>{})
    return write
  }
}
