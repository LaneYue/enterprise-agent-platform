import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Duplex } from 'node:stream'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { mkdtemp,readFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { modelRelay } from '../../apps/scheduler/src/model-relay.mjs'
import { beginTrace,traceWriter } from '../../apps/scheduler/src/relay-diagnostics.mjs'

const key='provider-private-value',id=randomUUID(),binding=randomUUID()
const frame=data=>'data: '+JSON.stringify(data)+'\n\n'
const data=frame({choices:[{delta:{content:'stream-text'}}]})
const usage=frame({usage:{prompt_tokens:7,completion_tokens:15}})
const done='data: [DONE]\n\n'
const long=frame({choices:[{delta:{content:'synthetic'.repeat(512)}}]}).repeat(256)
const fakePool=()=>{
  const db={query:async sql=>{
    if(sql.includes('INSERT INTO model_usage'))return {rows:[{id}]}
    if(sql.includes('FROM model_policy'))return {rows:[]}
    return {rowCount:1,rows:[{}]}
  },release(){}}
  return {...db,connect:async()=>db}
}
async function listen(server) {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return 'http://127.0.0.1:'+server.address().port
}
async function exercise(t,produce,{protocol='openai-completions',disconnect=false,send=fetch}={}) {
  const upstream=createServer(async(req,res)=>{
    req.resume()
    res.setHeader('content-type','text/event-stream')
    await produce(res)
  })
  t.after(()=>{upstream.closeAllConnections();upstream.close()})
  const url=await listen(upstream)
  const auth=async()=>({key,url,provider:{id:binding,revision:1},profile:{id:'test',maxTokens:32768}})
  let finish
  const records=[],result=new Promise(resolve=>{finish=resolve})
  const relay=modelRelay(auth,send,fakePool(),null,entry=>{records.push(entry);finish(entry)})
  t.after(()=>{relay.closeAllConnections();relay.close()})
  const origin=await listen(relay)
  const bearer='wt_'+randomUUID()+'_'+'x'.repeat(43)
  const openai=protocol==='openai-completions'
  const response=await fetch(origin+'/provider/'+binding+'/v1/'+(openai?'chat/completions':'messages'),{
    method:'POST',headers:{'content-type':'application/json',...openai?{authorization:'Bearer '+bearer}:{'x-api-key':bearer}},
    body:JSON.stringify({model:'test',stream:true,messages:[{role:'user',content:'secret-prompt'}]})
  })
  let text
  if(disconnect){
    const reader=response.body.getReader()
    if(disconnect==='after_terminal'){
      let seen=''
      const end=openai?'[DONE]':'"message_stop"'
      while(!seen.includes(end)){
        const next=await reader.read()
        assert(!next.done)
        seen+=Buffer.from(next.value).toString()
      }
    }else await reader.read()
    await reader.cancel()
  }else text=await response.text().catch(()=>null)
  const diag=await result
  assert.equal(records.length,1)
  assert.equal(diag.requestId,id)
  assert.equal(diag.settled,true)
  for(const secret of [key,url,bearer,'secret-prompt','stream-text','secret-fragment','other-secret'])
    assert(!JSON.stringify(diag).includes(secret))
  return {diag,text,status:response.status}
}

test('normal close is not a client abort, and a legitimate length stop passes through',async t=>{
  const stream=': ping\n\n'+frame({choices:[{delta:{role:'assistant'}}]})+
    frame({choices:[{delta:{reasoning_content:'secret-fragment'}}]})+long+
    frame({choices:[{finish_reason:'length'}]})+usage+done
  const {diag,text}=await exercise(t,res=>res.end(stream))
  assert.equal(text,stream.slice(8))
  assert.equal(diag.result,'output_limit')
  assert.equal(diag.usage,'reported')
  assert.equal(diag.stop,'length')
  assert(diag.eof&&diag.terminal&&diag.firstPacketMs>=diag.headersMs)
  assert(diag.firstPacketMs<=diag.firstTokenMs&&diag.firstTokenMs<=diag.firstTextMs)
  assert(diag.firstTextMs<=diag.lastPacketMs&&diag.lastPacketMs<=diag.elapsedMs)
  assert.equal(diag.bytes,Buffer.byteLength(stream))
})

test('clean close missing the terminator fails before downstream cleanup',async t=>{
  const {diag,text}=await exercise(t,async res=>{
    res.write(data+long)
    await delay(30)
    res.end(usage)
  })
  assert.equal(text,null)
  assert.equal(diag.result,'eof_without_terminal')
  assert.equal(diag.status,200)
  assert(diag.eof&&!diag.terminal)
  assert.equal(diag.usage,'missing')
})

test('HTTP 200 followed by an upstream socket break is not a downstream abort',async t=>{
  const {diag,text}=await exercise(t,async res=>{
    res.write(data)
    if(process.env.WORKTHINK_SLOW_STREAM==='1'){
      for(let i=0;i<256;i++){
        res.write(long.slice(i*long.length/256,(i+1)*long.length/256))
        await delay(95)
      }
    }else res.write(long)
    await delay(70)
    res.destroy()
  })
  assert.equal(text,null)
  assert.equal(diag.status,200)
  assert.equal(diag.result,'upstream_transport')
  assert(!diag.terminal&&!diag.eof&&diag.bytes>1000000)
  assert(['UND_ERR_SOCKET','ECONNRESET'].includes(diag.code))
  assert.equal(Date.parse(diag.lastPacketAt)-Date.parse(diag.startedAt),diag.lastPacketMs)
  if(process.env.WORKTHINK_SLOW_STREAM==='1'){
    assert(diag.elapsedMs>=24000)
    console.log('Synthetic upstream disconnect',diag)
  }
})

test('a client cancelling an open response is attributed downstream',async t=>{
  const {diag}=await exercise(t,res=>res.write(data),{disconnect:true})
  assert.equal(diag.result,'downstream_closed')
  assert.equal(diag.clientClose,'before_terminal')
  assert.equal(diag.terminal,false)
})

test('DSH can stop reading after DONE without waiting for HTTP EOF',async t=>{
  const {diag}=await exercise(t,res=>res.write(data+usage+done),{disconnect:'after_terminal'})
  assert.equal(diag.clientClose,'after_terminal')
  assert.equal(diag.result,'complete')
  assert.equal(diag.usage,'reported')
  assert(diag.terminal&&!diag.eof)
})

test('a terminal queued behind a blocked response has not been forwarded', {timeout:5000},async t=>{
  let written='',finish
  const record=new Promise(resolve=>{finish=resolve})
  const send=async(url,{signal})=>new Response(new ReadableStream({
    start(controller){
      controller.enqueue(Buffer.from(data+usage+done))
      signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true})
    }
  }),{headers:{'content-type':'text/event-stream'}})
  const auth=async()=>({key,url:'http://localhost',provider:{id:binding,revision:1},profile:{id:'test',maxTokens:32768}})
  const relay=modelRelay(auth,send,fakePool(),null,finish)
  // Drive the HTTP parser without a network port. Block the first frame until
  // the remaining upstream frames have been read, then close without draining.
  const socket=new Duplex({
    writableHighWaterMark:1,
    read(){},
    write(chunk,encoding,callback){
      written+=chunk.toString()
      if(written.includes(data))setImmediate(()=>{this.destroy();callback()})
      else callback()
    }
  })
  socket.setTimeout=()=>socket
  t.after(()=>{socket.destroy();relay.close()})
  relay.emit('connection',socket)
  const body=JSON.stringify({model:'test',stream:true,messages:[]})
  const bearer='wt_'+randomUUID()+'_'+'x'.repeat(43)
  socket.push(Buffer.from(['POST /provider/'+binding+'/v1/chat/completions HTTP/1.1','Host: localhost',
    'Content-Type: application/json','Authorization: Bearer '+bearer,
    'Content-Length: '+Buffer.byteLength(body),'',body].join('\r\n')))
  const diag=await record
  assert(written.includes(data)&&!written.includes('[DONE]'))
  assert(diag.terminal&&!diag.eof)
  assert.equal(diag.clientClose,'before_terminal')
  assert.equal(diag.result,'downstream_closed')
})

test('invalid usage before a forwarded terminal cannot turn a normal close into cancellation',async t=>{
  for(const [protocol,stream] of [
    ['openai-completions',data+frame({usage:{prompt_tokens:7,completion_tokens:-1}})+done],
    ['anthropic-messages',frame({type:'message_delta',usage:{output_tokens:-1}})+frame({type:'message_stop'})]
  ]){
    const {diag}=await exercise(t,res=>res.write(stream),{protocol,disconnect:'after_terminal'})
    assert.equal(diag.clientClose,'after_terminal',protocol)
    assert.equal(diag.result,'usage_invalid',protocol)
    assert.equal(diag.usage,'invalid')
    assert(diag.terminal&&!diag.eof)
  }
})

test('the caller receives tool arguments while the upstream is still open',{timeout:5000},async t=>{
  const tool=fn=>frame({choices:[{delta:{tool_calls:[{index:0,function:fn}]}}]})
  // The last letter of lookup is also the first letter of the protected key.
  const {diag,status}=await exercise(t,res=>res.write(tool({name:'lookup'})+tool({arguments:'{'})),{disconnect:'before_terminal'})
  assert.equal(status,200)
  assert.equal(diag.clientClose,'before_terminal')
  assert(!diag.terminal)
})

test('long tool arguments keep the terminal and usage visible after forwarding',async t=>{
  const tool=fn=>frame({choices:[{delta:{tool_calls:[{index:0,function:fn}]}}]})
  const stream=tool({name:'lookup'})+tool({arguments:'abcdef'.repeat(50)}).repeat(6000)+usage+done
  const {diag,text}=await exercise(t,res=>res.end(stream))
  assert(text===stream)
  assert.equal(diag.result,'complete')
  assert.equal(diag.usage,'reported')
  assert(diag.terminal)
})

test('usage missing after a valid terminal is separate from transport failure',async t=>{
  const {diag,text}=await exercise(t,res=>res.end(data+done))
  assert.equal(text,data+done)
  assert.equal(diag.result,'usage_missing')
  assert(diag.eof&&diag.terminal)
})

test('Messages and tool arguments set timing without retaining fragments',async t=>{
  const stream=frame({type:'message_start',message:{usage:{input_tokens:5}}})+
    frame({type:'content_block_delta',index:0,delta:{partial_json:'secret-fragment'}})+
    frame({type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:11}})+frame({type:'message_stop'})
  const {diag,text}=await exercise(t,res=>res.end(stream),{protocol:'anthropic-messages'})
  assert.equal(text,stream)
  assert.equal(diag.result,'complete')
  assert.equal(diag.stop,'tool_use')
  assert(diag.firstTokenMs!==null&&diag.firstTextMs===null)
})

test('errors and malformed replies only produce safe codes',async t=>{
  for(const [chunk,reason] of [[frame({error:{message:'other-secret'}}),'provider_error'],
    [frame({choices:{some:1}}),'protocol_error'],['data: broken\n\n','invalid_json'],
    [frame({choices:[{delta:{content:key}}]}),'unsafe_response']]){
    const {diag,status}=await exercise(t,res=>res.end(chunk))
    assert.equal(status,502)
    assert.equal(diag.result,reason)
    assert.equal(diag.status,200)
  }
  const {diag}=await exercise(t,()=>{},{send:async()=>{throw Object.assign(Error(key),{code:'other-secret'})}})
  assert.equal(diag.result,'upstream_before_headers')
  assert.equal(diag.code,null)
  assert.equal(diag.headersMs,null)
})

test('timeouts and unrelated close signals retain the original failure',async()=>{
  let result
  const trace=beginTrace('openai-completions',entry=>{result=entry})
  trace.fail('relay_timeout')
  trace.fail('downstream_closed')
  await trace.end(id,200,null,true)
  assert.equal(result.result,'relay_timeout')
})

test('pre-header transport reset, timeout, invalid usage and unknown stop reason stay distinct',async t=>{
  for(const [code,reason] of [['ECONNRESET','upstream_before_headers'],['UND_ERR_HEADERS_TIMEOUT','upstream_timeout']]) {
    const send=async()=>{throw new TypeError('fetch failed',{cause:Object.assign(Error(key),{code})})}
    const {diag}=await exercise(t,()=>{},{send})
    assert.equal(diag.result,reason)
    assert.equal(diag.code,code)
    assert.equal(diag.status,null)
  }
  const stream=frame({choices:[{finish_reason:'other-secret'}],usage:{completion_tokens:-1}})+done
  const {diag}=await exercise(t,res=>res.end(stream))
  assert.equal(diag.stop,'other')
  assert.equal(diag.result,'usage_invalid')
  assert(diag.terminal)
  const capped=await exercise(t,res=>res.end(frame({choices:[{finish_reason:'length'}]})+done))
  assert.equal(capped.diag.result,'output_limit')
  assert.equal(capped.diag.usage,'missing')
})

test('diagnostic file writes serialize rotation in the host deployment',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workthink-diag-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const sink=traceWriter(dir,12)
  await Promise.all([sink({item:1}),sink({item:2}),sink({item:3})])
  const file=join(dir,'relay-diagnostics.ndjson')
  assert.equal(JSON.parse(await readFile(file,'utf8')).item,3)
  assert.equal(JSON.parse(await readFile(file+'.1','utf8')).item,2)
})
