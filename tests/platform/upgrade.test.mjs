import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkCoverage } from '../../apps/scheduler/src/upgrade.mjs'
import { buildPluginRollback } from '../../apps/scheduler/src/plugin-rollback.mjs'

test('rollback requires a one-to-one match with the verified home inventory, including older plans',()=>{
  const parts=['metadata.bin','a.bin','b.bin'].map(name=>({name}))
  const rows=(...ids)=>ids.map(volume_id=>({volume_id}))
  checkCoverage(rows('b','a'),parts)
  checkCoverage([],parts.slice(0,1))
  for (const list of [undefined,[],rows('a'),rows('b','a','c'),rows('a','a'),rows('a','c')])
    assert.throws(()=>checkCoverage(list,parts),/备份个人卷不一致/)
  assert.throws(()=>checkCoverage(rows('a','b'),[parts[0],parts[1],parts[1]]),/备份个人卷不一致/)
})

test('plugin rollback rejects bundle and shared paths, mutable donor tags and non-personal images',async()=>{
  const prior='sha256:'+'a'.repeat(64)
  for(const name of ['office-ui','shared','../delivery','skills/discovery','unknown'])
    await assert.rejects(buildPluginRollback(name,prior),/请指定功能插件/)
  await assert.rejects(buildPluginRollback('delivery','workthink-managed:latest'),/完整摘要/)
  await assert.rejects(buildPluginRollback('office-editor',prior,'remote/image:tag'),/完整摘要/)
})
