import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { allowedPath } from '../../apps/platform/src/gateway.mjs'
import { drainSnapshots, nextSequence } from '../../plugins/delivery/outbox.js'
import { monitor } from '../../plugins/delivery/runtime.js'

test('a delivery can never be proxied to a mutable working file',()=>{
  for(const path of ['/workthink/delivery','/workthink/%64elivery','/workthink%2Fdelivery'])
    assert.equal(allowedPath(new URL(path+'?sessionId=test&seq=1&index=0','http://localhost')),false)
})

test('unloading the delivery plugin drains the busy heartbeat and leaves an interrupted upload queued', {timeout:5000},async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'workthink-monitor-'))
  const ctx=new Context()
  t.after(async()=>{
    await ctx.fiber.dispose()
    assert.equal(await realpath(home),home)
    await rm(home,{recursive:true})
  })
  t.mock.property(process,'env',{...process.env,WORKTHINK_HOME:home})
  t.mock.timers.enable({apis:['setInterval']})
  const snapshot=Promise.withResolvers(),heartbeat=Promise.withResolvers()
  let pulses=0,finished=0
  t.mock.method(globalThis,'fetch',async(url,{signal,body})=>{
    if(url.endsWith('/pulse')) {
      if(++pulses===1) return {ok:true}
      heartbeat.resolve(JSON.parse(body))
    } else snapshot.resolve()
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    await setImmediate()
    finished++
    signal.throwIfAborted()
  })
  ctx.provide('sessions',{list:()=>[]})
  monitor(ctx,async()=>({host:'fixture',id:'test',generation:1,key:'synthetic'}))
  const box=join(home,'archive-outbox'),file='a'.repeat(64)+'.queued'
  await writeFile(join(box,file),'{"kind":"result","name":"report.txt","sequence":1}\nreport')
  t.mock.timers.tick(2000)
  await snapshot.promise
  t.mock.timers.tick(2000)
  const status=await heartbeat.promise
  assert(status.busy && status.pending===1)
  await ctx.fiber.dispose()
  assert.equal(finished,2)
  assert.deepEqual(await readdir(box),[file])
})

test('failed writes hold back later versions of the same name across restarts',async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),'workthink-receipt-'))
  t.after(async()=>{
    assert.equal(await realpath(root),root)
    await rm(root,{recursive:true})
  })
  const capture=async(file,name,content)=>{
    const meta={kind:'result',name,sequence:nextSequence(root)}
    await writeFile(join(root,file+'.queued'),JSON.stringify(meta)+'\n'+content)
  }
  await capture('z','summary.csv','A')
  await capture('a','summary.csv','B')
  await capture('b','notes.txt','independent')
  const files=async()=>(await readdir(root)).filter(file=>file.endsWith('.queued')).sort()
  const saved=[]
  const send=async(header,bytes)=>saved.push([JSON.parse(header).sequence,bytes.toString()])
  assert.equal(await drainSnapshots(root,await files(),async(header,bytes)=>{
    if(bytes.toString()==='A') throw Error('429')
    await send(header,bytes)
  }),false)
  assert.deepEqual(saved,[[3,'independent']])
  await capture('c','summary.csv','C')
  assert.equal(await drainSnapshots(root,await files(),send),true)
  assert.deepEqual(saved.slice(1),[[1,'A'],[2,'B'],[4,'C']])
  assert.deepEqual(await files(),[])
})
