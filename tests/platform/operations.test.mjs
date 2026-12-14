import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { byteRange, validMeta } from '../../apps/platform/src/files.mjs'
import { UsageTap,isPeak,estimate,modelFamily } from '../../apps/scheduler/src/usage.mjs'
import { idleMinutes,onlyRuntime } from '../../apps/scheduler/src/idle.mjs'
import { modelRelay } from '../../apps/scheduler/src/model-relay.mjs'
import { changePolicy } from '../../apps/admin/src/operations.mjs'

async function streamed(chunks,stream=true) {
  const parser=new UsageTap(stream)
  const received=[]
  for await (const part of Readable.from(chunks).pipe(parser)) received.push(part)
  assert.deepEqual(Buffer.concat(received),Buffer.concat(chunks))
  return parser.totals()
}

test('fragmented multilingual SSE stays byte-identical and cumulative usage is counted only once',async()=>{
  const raw=Buffer.from([
    'event: message_start',
    'data: {"type":"message_start","message":{"usage":{"input_tokens":14,"cache_read_input_tokens":4,"output_tokens":0}}}',
    '',': keepalive','data: {"type":"content_block_delta","delta":{"text":"月度合计"}}',
    'data: {"type":"message_delta","usage":{"output_tokens":15}}',
    'data: {"type":"message_delta","usage":{"output_tokens":21}}',
    'data: {"type":"message_stop"}',
  ].join('\r\n'))
  assert.deepEqual(await streamed(Array.from(raw,b=>Buffer.from([b]))),{input:14,cached:4,output:21})
  assert.equal(await streamed([raw.subarray(0,-7)]),undefined)
  assert.equal(await streamed([Buffer.from('data: {"type":"error"}\n')]),undefined)
})
test('a nonstreaming response accounts for cached and ordinary input separately',async()=>{
  const data={type:'message',usage:{input_tokens:92,cache_creation_input_tokens:8,cache_read_input_tokens:300,output_tokens:70}}
  const result=await streamed([Buffer.from(JSON.stringify(data))],false)
  assert.deepEqual(result,{input:100,cached:300,output:70})
  assert.equal(estimate('flash',false,result),38600)
  assert.equal(estimate('flash',true,result),77200)
  assert.equal(estimate('pro',false,result),144000)
  assert.equal(modelFamily('deepseek-flash'),'flash')
  assert.equal(modelFamily('deepseek-v4-pro'),'pro')
  assert.equal(modelFamily('unknown'),undefined)
})
test('peak rate windows and office idle schedule use the deployment time zone',()=>{
  const p={idle_minutes:120,after_hours_minutes:30,zone:'Asia/Shanghai'}
  const at=utc=>new Date('2026-12-14T'+utc+':00Z')
  assert.equal(isPeak(at('01:00')),true)
  assert.equal(isPeak(at('04:00')),false)
  assert.equal(isPeak(at('06:00')),true)
  assert.equal(isPeak(at('10:00')),false)
  assert.equal(isPeak(new Date('2026-12-13T02:00:00Z')),false)
  assert.equal(idleMinutes(p,at('01:00')),120)
  assert.equal(idleMinutes(p,at('10:00')),30)
  assert.equal(idleMinutes(p,at('06:00'),true),5)
  assert.equal(idleMinutes(p,new Date('2026-12-13T02:00:00Z')),30)
})
test('a shell, detached Python process or missing process inventory vetoes idle shutdown',()=>{
  const processes='PID COMMAND\n13 docker-init\n14 MainThread'
  assert(onlyRuntime(processes))
  assert(onlyRuntime('PID COMMAND\n1 tini\n2 node'))
  for (const more of ['python','bash','sh','node','pip','soffice.bin']) assert(!onlyRuntime(processes+'\n20 '+more))
  assert(!onlyRuntime(''))
  assert(!onlyRuntime('PID COMMAND\n1 docker-init'))
})
test('resource policies reject impossible limits before touching the database',async()=>{
  const p={auto_sleep:true,max_starting:1,max_running:4,archive_mib:20,idle_minutes:60,after_hours_minutes:10}
  for (const change of [{max_running:0},{idle_minutes:0},{max_starting:5},{archive_mib:1.1},{auto_sleep:'false'}]) {
    await assert.rejects(changePolicy(null,{...p,...change}),/检查/)
  }
})
test('archive coordinates bind results to a single group and cannot name a path',()=>{
  const valid={name:'月报.xlsx',kind:'result',batch:'test-1:14',source:'test-1:14:1',size:2}
  assert(validMeta(valid))
  for(const change of [{kind:'test'},{name:'a/b'},{name:'..'},{source:'test-2:14:1'},
    {size:1},{batch:''},{name:'\n'},{source:'test-1:14:01'}])assert(!validMeta({...valid,...change}))
  assert(validMeta({kind:'original',name:'A.csv',source:'upload:abc',size:1}))
})
test('range requests use exclusive ends and reject unsatisfiable or multiple ranges',()=>{
  assert.deepEqual(byteRange(undefined,0),[0,0])
  assert.deepEqual(byteRange('bytes=0-1',12),[0,2])
  assert.deepEqual(byteRange('bytes=0-22',12),[0,12])
  assert.deepEqual(byteRange('bytes=4-',12),[4,12])
  assert.deepEqual(byteRange('bytes=-3',12),[9,12])
  for(const value of ['bytes=','bytes=12-13','bytes=-0','bytes=0-2,5-6','bytes=8-7','bytes=-']) assert.equal(byteRange(value,12),null)
})
test('provider throttling and network failures are reported without echoing upstream details',async t=>{
  let total=0
  const relay=modelRelay(async()=> 'synthetic',async()=>{
    total++
    if(total===1) return new Response('upstream-details',{status:429})
    const timeout=new Error('upstream-details')
    timeout.name='TimeoutError'
    throw timeout
  })
  relay.listen(0,'127.0.0.1')
  await once(relay,'listening')
  t.after(()=>{relay.close();relay.closeAllConnections()})
  for(const expected of [429,502]) {
    const response=await fetch('http://127.0.0.1:'+relay.address().port+'/anthropic/v1/messages',{
      method:'POST',headers:{'content-type':'application/json'},body:'{}'})
    assert.equal(response.status,expected)
    assert(!(await response.text()).includes('upstream-details'))
  }
})
