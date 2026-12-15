import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowedPath } from '../../apps/platform/src/gateway.mjs'
import { drainSnapshots, nextSequence } from '../../plugins/office-ui/outbox.js'

test('a delivery can never be proxied to a mutable working file',()=>{
  for(const path of ['/workthink/delivery','/workthink/%64elivery','/workthink%2Fdelivery'])
    assert.equal(allowedPath(new URL(path+'?sessionId=test&seq=1&index=0','http://localhost')),false)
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
