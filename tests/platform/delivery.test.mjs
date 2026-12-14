import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coordinates, recordedFile } from '../../plugins/office-ui/delivery.js'

test('a delivery is addressed only by session, event and file index',()=>{
  const path = '/workthink/delivery?sessionId=case-1&seq=16&index=0'
  assert.deepEqual(coordinates(path), {sessionId:'case-1',seq:16,index:0})
  for (const invalid of [path + '&path=other',path + '&index=2',path.replace('16','-1'),
    path.replace('case-1',''),path.replace('case-1','../user'),path.replace('0','1.5')]) {
    assert.throws(()=>coordinates(invalid))
  }
})

test('only a recorded file belonging to the active employee and session can be downloaded',async t=>{
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp,'workthink-receipt-'))
  t.after(async ()=>{
    assert.equal(await realpath(root),root)
    await rm(root,{recursive:true})
  })
  const cwd = join(root,'report')
  await mkdir(cwd)
  await writeFile(join(cwd,'sales.csv'),'a,b')
  await writeFile(join(root,'other.csv'),'c,d')
  const key = {sessionId:'test-1',seq:4,index:0}
  const user = {username:'pilot',isAdmin:false,personalRoot:root}
  const target = {type:'deliverables/presented',data:{files:[{path:'sales.csv'},{path:'../other.csv'}]}}
  const ctx = {
    dshLoginOwnership:{lookup:id=>id==='test-1'?'pilot':undefined},
    sessionQuery:{readEvent:async event=>({target:event.seq===4?target:{type:'other'}})},
    sessions:{get:()=>({header:{cwd}})},
  }
  assert.equal(await recordedFile(ctx,user,key),join(cwd,'sales.csv'))
  for (const invalid of [null,{...user,username:'other'},{...user,isAdmin:true},{...user,personalRoot:join(root,'other')}]) {
    await assert.rejects(recordedFile(ctx,invalid,key))
  }
  for (const change of [{seq:5},{sessionId:'other'},{index:1},{index:2}]) {
    await assert.rejects(recordedFile(ctx,user,{...key,...change}))
  }
})
