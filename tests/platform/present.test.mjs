import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, realpath, rm, link, symlink, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deliveryPaths, maxFileBytes, registerDelivery } from '../../plugins/office-ui/delivery.js'

async function fixture(t) {
  const home=await mkdtemp(join(await realpath(tmpdir()),'wt-present-'))
  t.after(async()=>{
    assert.equal(await realpath(home),home)
    await rm(home,{recursive:true})
  })
  const cwd=join(home,'workspaces','test')
  await mkdir(join(cwd,'成果'),{recursive:true})
  await writeFile(join(cwd,'成果','报告.txt'),'sample')
  await writeFile(join(home,'outside.txt'),'sample')
  return {home,cwd}
}

test('only ordinary final files in the exact session directory can form a batch',async t=>{
  const {home,cwd}=await fixture(t)
  const valid=join(cwd,'成果','报告.txt')
  assert.deepEqual(deliveryPaths(home,cwd,[{path:valid},{path:'成果/报告.txt'}]),[valid,valid])
  await mkdir(cwd+'-other')
  await writeFile(cwd+'-other/file','test')
  const big=join(cwd,'large')
  await writeFile(big,'')
  await truncate(big,maxFileBytes+1)
  await link(join(home,'outside.txt'),join(cwd,'linked'))
  await mkdir(join(home,'other'))
  await writeFile(join(home,'other','outside.txt'),'sample')
  await symlink(join(home,'other'),join(cwd,'alias'),'junction')
  for(const path of [join(home,'outside.txt'),'../../outside.txt','../test-other/file',
    'alias/outside.txt','linked','large','missing','成果']){
    assert.throws(()=>deliveryPaths(home,cwd,[{path:valid},{path}]))
  }
  assert.throws(()=>deliveryPaths(home,join(home,'workspaces','..'),[{path:'outside.txt'}]))
})

test('model gets session-specific instructions and can retry without changing native failures',async t=>{
  const {home,cwd}=await fixture(t)
  let guide,after
  registerDelivery({
    workingDirectory:{get:s=>s.header.cwd},
    systemPrompt:{context:c=>{guide=c},getContextOrder:()=>100},
    on:(key,fn)=>{assert.equal(key,'tools/post-execute');after=fn}
  },home)
  const agent={session:{header:{cwd}}}
  assert.equal(guide.text({}),'')
  assert(guide.required&&guide.text({agent}).includes(JSON.stringify(cwd)))
  const accept=async()=>({kind:'accept'})
  const files=[{path:'成果/报告.txt'}]
  const exec={agent,name:'present',arguments:{files}}
  const ok={value:{files}}
  const outside={value:{files:[{path:join(home,'outside.txt')}]}}
  const block=await after(exec,outside,accept)
  assert.equal(block.kind,'block')
  assert.match(block.feedback[0].text,/重新调用 present/)
  assert(!block.feedback[0].text.includes('outside.txt'))
  assert.equal((await after(exec,ok,accept)).kind,'accept')
  assert.equal((await after({...exec,name:'bash'},outside,accept)).kind,'accept')
  assert.equal((await after(exec,{isError:true},accept)).kind,'accept')
  const earlier={kind:'block',feedback:[{type:'text',text:'earlier'}]}
  assert.equal(await after(exec,ok,async()=>earlier),earlier)
})
