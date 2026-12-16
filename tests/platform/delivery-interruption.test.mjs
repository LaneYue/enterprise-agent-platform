import assert from 'node:assert/strict'
import { UsageTap } from '../../apps/scheduler/src/usage.mjs'
import { test } from 'node:test'
import { checkedReply } from '../../apps/scheduler/src/model-response.mjs'
import { explainModelError } from '../../plugins/office-ui/index.js'

async function collect(text,streaming=true,protocol) {
  const bytes=Buffer.from(text)
  const stream=[bytes.subarray(0,7),bytes.subarray(7,20),bytes.subarray(20)]
  const frames=[]
  for await(const chunk of checkedReply(stream,streaming,'throwaway-key',protocol)) frames.push(chunk)
  return Buffer.concat(frames).toString()
}

test('a clean HTTP EOF without the model terminator is an interrupted stream',async()=>{
  for(const text of [
    'data: {"choices":[{"delta":{"content":"合计"}}]}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"partial_json":"{"}}\n\n',
    ': keepalive\n\n',
  ]) await assert.rejects(collect(text),/中途断开/)
  const raw='{"choices":[{"message":{"content":"正常"}}]}'
  assert.equal(await collect(raw,false),raw)
})

test('explicit output caps reach native DSH unchanged, including a final frame without a blank line',async()=>{
  const openai='data: {"choices":[{"finish_reason":"length"}]}\n\ndata: [DONE]'
  const messages='data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n'+
    'event: message_stop\ndata: {"type":"message_stop"}'
  assert.equal(await collect(openai,true,'openai-completions'),openai+'\n\n')
  assert.equal(await collect(messages,true,'anthropic-messages'),messages+'\n\n')
})

test('managed connection hints follow native recovery and never replay the request or override cancellation',async()=>{
  for(const code of ['TIMEOUT','STREAM_CLOSED','TRANSPORT']) {
    const failure={code,message:'diagnostic-hidden'}
    const payload={provider:'wt-00000000-0000-0000-0000-000000000000',failure}
    let native=0
    const retry={kind:'retry'}
    assert.equal(await explainModelError(payload,async()=>{native++;return retry}),retry)
    assert.equal(native,1)
    await assert.rejects(explainModelError(payload,async()=>{}),error=>
      error.message.includes('核对已有成果')&&!error.message.includes(failure.message))
    assert.equal(await explainModelError({...payload,signal:AbortSignal.abort()},async()=>{}),undefined)
    assert.equal(await explainModelError({...payload,provider:'other'},async()=>{}),undefined)
  }
})

test('model stream endings follow the selected protocol and cannot be followed by additional data',async()=>{
  const done='data: [DONE]\n\n',stop='data: {"type":"message_stop"}\n\n'
  const extra='data: {"choices":[]}\n\n'
  await assert.rejects(collect(done,true,'anthropic-messages'),/异常响应/)
  await assert.rejects(collect(stop,true,'openai-completions'),/异常响应/)
  await assert.rejects(collect(done+extra),/异常响应/)
  await assert.rejects(collect(stop+extra,true,'anthropic-messages'),/异常响应/)
  assert.equal(await collect(done+': keepalive\n\n'),done)
})

test('usage split across data lines is forwarded as a single validated JSON record',async()=>{
  const text='data: {"choices":[],\ndata: "usage":{"prompt_tokens":9,\ndata: "completion_tokens":3}}\n\ndata: [DONE]\n\n'
  const tap=new UsageTap(true,'openai-completions')
  tap.resume()
  tap.end(await collect(text))
  assert.deepEqual(tap.totals(),{input:9,output:3,cached:0})
})
