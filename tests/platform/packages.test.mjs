import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,readFile,realpath,rm,writeFile,link } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { zipSync } from 'fflate'
import { enterprise } from '../../apps/admin/src/enterprise.mjs'
import { InvalidSkill } from '../../skills/definitions.mjs'
import { unpack,snapshot,manifest } from '../../skills/package.mjs'
import { packZip,readPackage,installPackage,personalPacks,hasLocalCommand } from '../../plugins/skills/packages.js'

const file=(path,bytes)=>({path,data:Buffer.from(bytes).toString('base64')})
const skill=file('SKILL.md','---\nname: my-a\ndescription: 示例\ndisable-model-invocation: true\n---\n核对附件。')
const assets=[skill,file('assets/模板.xlsx',[0,1,2,254,255]),file('scripts/a.py','print(34)')]
const zip=input=>({zip:Buffer.from(zipSync(input)).toString('base64')})

test('a UTF-8 BOM is ignored only for parsing, not for package bytes or digest',()=>{
  const entry='---\r\nname: report\r\ndescription: 月报\r\n---\r\n核对合计'
  const original=file('SKILL.md','\uFEFF'+entry)
  const pack=snapshot([original])
  assert.equal(pack.content,'核对合计')
  assert.equal(pack.files[0].data,original.data)
  assert.notEqual(pack.digest,snapshot([file('SKILL.md',entry)]).digest)
})

test('portable archives retain binary assets, paths and DSH invocation policy',()=>{
  const a=snapshot([...assets,{...file('scripts/run','echo demo'),executable:true}])
  const b=unpack({zip:Buffer.from(packZip(a)).toString('base64')})
  assert.deepEqual(a,b)
  assert.equal(a.digest,snapshot(a.files.toReversed()).digest)
  assert.equal(a.invocation.modelInvocable,false)
  assert.equal(a.invocation.userInvocable,true)
  assert(!JSON.stringify(manifest(a)).includes(assets[1].data))
  assert.equal(unpack(zip({'SKILL.md':Buffer.from(skill.data,'base64')})).name,'my-a')
})

test('enterprise preview preserves the imported digest and applies its own command rules',async()=>{
  const entry=file('SKILL.md','---\nname: my-a\ndescription: 示例\n---\n核对附件。')
  const pack=snapshot([entry,...assets.slice(1)])
  const pool={query:async()=>({rows:[]})}
  for(const input of [{files:pack.files},{zip:Buffer.from(packZip(pack)).toString('base64')}]) {
    assert.deepEqual(await enterprise(pool,{action:'preview',...input}),
      {...manifest(pack),name:'org-my-a',revision:1})
  }
  await assert.rejects(enterprise(pool,{action:'preview',files:assets}),{status:400,message:/企业技能需允许/})
  await assert.rejects(enterprise(pool,{action:'preview',zip:'broken'}),{status:400,message:/ZIP/})
})

test('the exported wrapper does not consume the package-relative path or depth allowance',()=>{
  const deep=[...Array(15).fill('folder'),'file.txt'].join('/')
  const long=['a'.repeat(254),'b'.repeat(254),'xy'].join('/')
  assert.equal(long.length,512)
  const pack=snapshot([skill,file(deep,'deep'),file(long,'long')])
  assert.deepEqual(unpack({zip:Buffer.from(packZip(pack)).toString('base64')}),pack)
  const md=Buffer.from(skill.data,'base64')
  for(const path of ['extra/'+deep,long+'z']) {
    assert.throws(()=>unpack(zip({'SKILL.md':md,[path]:Buffer.from('x')})),InvalidSkill)
    assert.throws(()=>unpack(zip({'my-a/SKILL.md':md,['my-a/'+path]:Buffer.from('x')})),InvalidSkill)
  }
  for(const path of ['../SKILL.md','/SKILL.md','.env/SKILL.md','my-a//SKILL.md'])
    assert.throws(()=>unpack(zip({[path]:md})),InvalidSkill)
})

test('invalid archives cannot supply absolute paths, links, ambiguous files, or a second skill',()=>{
  for(const path of ['../out','./file','/tmp/file','D:/out','a\\b','a//b','a/../b','.env','.git/config',
    'assets/skill.md','ASSETS/模板.xlsx','scripts','scripts/a.py/a','SKILL.md'])
    assert.throws(()=>snapshot([...assets,file(path,'x')]),InvalidSkill)
  const md=Buffer.from(skill.data,'base64')
  assert.throws(()=>unpack(zip({'SKILL.md':md,'link':[Buffer.from('abc'),{attrs:0o120777<<16,os:3}]})),InvalidSkill)
  assert.throws(()=>unpack(zip({'a/SKILL.md':md,'b/SKILL.md':md})),InvalidSkill)
  assert.throws(()=>unpack(zip({'SKILL.md':md,'big':Buffer.alloc(8*1024*1024)})),InvalidSkill)
  assert.throws(()=>snapshot([file('SKILL.md','---\nname: ../a\ndescription: test\n---\nbody')]),InvalidSkill)
  assert.throws(()=>snapshot([skill,{path:'a',data:'@@'}]),InvalidSkill)
  assert.throws(()=>unpack({zip:'broken'}),InvalidSkill)
})

test('a package is installed only as a complete directory, never over an existing one',async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),'workthink-package-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const a=snapshot(assets)
  const path=await installPackage(root,a)
  assert(await hasLocalCommand([],a.name,root,root),'An installation is visible before the next native poll')
  assert(await hasLocalCommand([{name:'my-other',path:'project/SKILL.md'}],'my-other',root,root))
  assert(!await hasLocalCommand([{name:'my-other'}],'my-other',root,root),'A virtual command is not a local package')
  await assert.rejects(hasLocalCommand([],'../outside',root,root),InvalidSkill)
  assert.equal((await readPackage(path)).digest,a.digest)
  const changed=snapshot([...assets,file('resources/other','abc')])
  await assert.rejects(installPackage(root,changed),{status:409})
  assert.equal((await readPackage(path)).digest,a.digest)
  await link(join(path,'SKILL.md'),join(path,'linked.md'))
  await assert.rejects(readPackage(path),InvalidSkill)
})

test('only current personal and project directories are eligible for the native library',()=>{
  const home=join(tmpdir(),'dsh'),agents=join(tmpdir(),'.agents'),personalRoot=join(home,'workspaces','person')
  const entries=[join(home,'skills'),join(agents,'skills'),join(personalRoot,'.dsh','skills'),
    join(personalRoot,'case','.agents','skills'),join(home,'workspaces','other','.dsh','skills'),
    join(home,'system','skills')].map((root,i)=>({name:'unit-'+i,path:join(root,'unit-'+i,'SKILL.md')}))
  entries.push({name:'flat',path:join(home,'skills','flat.md')},{name:'internal'})
  assert.deepEqual(personalPacks(entries,{personalRoot},home,agents).map(item=>item.name),
    ['unit-0','unit-1','unit-2','unit-3'])
})
