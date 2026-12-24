import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { builtins, InvalidSkill, parseSkill } from '../../skills/definitions.mjs'
import { provider } from '../../plugins/office-ui/skills.js'
import { snapshot } from '../../skills/package.mjs'
import { modifySkill } from '../../apps/platform/src/skills.mjs'
import { review } from '../../apps/admin/src/publications.mjs'

test('skill files contain instructions only and cannot take a reserved name',()=>{
  const text='\uFEFF---\r\nname: my-weekly\r\ntitle: 每周报告\r\ndescription: 每周例会\r\n---\r\n保留数据来源。'
  assert.deepEqual(parseSkill(text),{name:'my-weekly',title:'每周报告',description:'每周例会',content:'保留数据来源。'})
  for(const name of ['wt-monthly','team-monthly','my-','my-a--b','my-x/../y','my-x_1','my-'+ 'x'.repeat(57)])
    assert.throws(()=>parseSkill(text.replace('my-weekly',name)),InvalidSkill)
  for(const declaration of ['name: my-duplicate','description: duplicate','allowed-tools: Read',
    'authorization: admin','metadata: { role: owner }','title: !local x','<<: *base','title: [abc]'])
    assert.throws(()=>parseSkill(text.replace('title: 每周报告',declaration+'\ntitle: 每周报告')),InvalidSkill)
  for(const value of ['',null,{},'no header',text+'\0',text+'字'.repeat(12000),text+'字'.repeat(17000)])
    assert.throws(()=>parseSkill(value),InvalidSkill)
})

test('all bundled definitions are available offline with a local resource base',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const skills=provider({signal:abort.signal,invalidate(){}},async()=>{throw Error('offline')})
  const {candidates,complete}=await skills.list()
  assert.equal(complete,false)
  assert.deepEqual(candidates.map(s=>s.name),['wt-analysis','wt-clean','wt-writing','wt-slides','wt-monthly'])
  for(const entry of candidates) {
    const full=await skills.get(entry)
    assert.equal(full.content,builtins.find(s=>s.name===entry.name).content)
    assert(full.invocation.modelInvocable && full.invocation.userInvocable)
    assert(existsSync(join(full.resourceBase.path,'SKILL.md')))
    assert(!('rank' in full || 'locator' in full))
  }
})

test('cold steps wait for the authenticated catalog and honor employee cancellation',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  let attempts=0
  const skills=provider({signal:abort.signal,invalidate(){}},async()=>{
    if(++attempts===1) throw Error('starting')
    return {skills:[]}
  })
  await skills.beforeStep(abort.signal)
  assert.equal(attempts,2)
  await assert.rejects(skills.beforeStep(AbortSignal.abort()),{name:'AbortError'})
})

function enterpriseSkill(){
  const file=(path,text)=>({path,data:Buffer.from(text).toString('base64')})
  const pack=snapshot([file('SKILL.md','---\nname: sales\ndescription: sales\n---\nrun'),
    file('scripts/__pycache__/helper.cpython-312.pyc','fixture'),file('assets/template','sample')])
  return {...pack,name:'org-sales',publication:'org-sales',revision:1,source:'team'}
}

test('same-version calls preserve bundled Python caches and ignore newly generated caches',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const skill=enterpriseSkill()
  const registry=provider({signal:abort.signal,invalidate(){}},async()=>({skill,skills:[skill]}))
  const candidate=(await registry.list()).candidates.find(c=>c.name===skill.name)
  const path=(await registry.get(candidate)).resourceBase.path
  writeFileSync(join(path,'scripts/__pycache__/generated.pyc'),'generated')
  assert.equal((await registry.get(candidate)).resourceBase.path,path)
  assert.equal(readFileSync(join(path,'assets/template'),'utf8'),'sample')
  writeFileSync(join(path,'scripts/__pycache__/helper.cpython-312.pyc'),'changed')
  const next=(await registry.get(candidate)).resourceBase.path
  assert.notEqual(next,path)
  assert.equal(readFileSync(join(next,'scripts/__pycache__/helper.cpython-312.pyc'),'utf8'),'fixture')
})

test('a delayed skill response cannot outlive withdrawal, regrant or replacement',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const skill=enterpriseSkill()
  let skills=[skill],pending
  const registry=provider({signal:abort.signal,invalidate(){}},async action=>
    action==='catalog'?{skills}:pending.promise)
  const candidate=(await registry.list()).candidates.find(c=>c.name===skill.name)
  for(const next of [[],[{...skill,revision:2}]]) {
    pending=Promise.withResolvers()
    const old=registry.get(candidate)
    skills=next
    await registry.refresh()
    if(!next.length) {
      skills=[skill]
      await registry.refresh()
    }
    pending.resolve({skill})
    assert.equal(await old,undefined)
  }
})

test('a failed catalog poll preserves active files without authorizing a new invocation',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  const pack=snapshot([{path:'SKILL.md',data:Buffer.from('---\nname: sales\ndescription: sales\n---\nrun').toString('base64')}])
  const skill={...pack,name:'org-sales',publication:'org-sales',revision:1,source:'team'}
  let state='active'
  const registry=provider({signal:abort.signal,invalidate(){}},async action=>{
    if(state==='timeout')throw Error('timeout')
    if(action==='catalog')return {skills:state==='active'?[skill]:[]}
    if(state!=='active')throw Error('revoked')
    return {skill}
  })
  const candidate=(await registry.list()).candidates.find(c=>c.name===skill.name)
  const path=(await registry.get(candidate)).resourceBase.path
  state='timeout'
  assert.equal((await registry.refresh()).complete,false)
  assert.equal(await registry.get(candidate),undefined)
  state='active'
  await registry.refresh()
  assert.equal((await registry.get(candidate)).resourceBase.path,path)
  assert(existsSync(join(path,'SKILL.md')))
  state='revoked'
  await registry.refresh()
  assert.equal(await registry.get(candidate),undefined)
  for(let i=0;i<150&&existsSync(path);i++)await delay(20)
  assert(!existsSync(path),'Revoked package still present')
})

test('a cached candidate cannot load a disabled, newer or reassigned team definition',async t=>{
  const abort=new AbortController()
  t.after(()=>abort.abort())
  let invalidated=0,notice=0
  let item={name:'team-weekly',description:'周报',source:'team',publication:'first',revision:1,content:'初版'}
  const skills=provider({signal:abort.signal,invalidate:()=>invalidated++},async(action,name)=>{
    if(action==='catalog') return {skills:item?[item]:[]}
    if(name!==item?.name) throw Error('unknown')
    return {skill:item}
  },()=>notice++)
  const candidate=async()=>(await skills.list()).candidates.find(s=>s.name==='team-weekly')
  const first=await candidate()
  assert(!('content' in first || 'resourceBase' in first))
  assert.equal((await skills.get(first)).content,'初版')
  item={...item,revision:2,content:'次版'}
  assert.equal(await skills.get(first),undefined)
  const second=await candidate()
  assert.equal((await skills.get(second)).content,'次版')
  item={...item,publication:'different-origin'}
  assert.equal(await skills.get(second),undefined)
  const third=await candidate()
  item=null
  assert.equal(await skills.get(third),undefined)
  assert.equal(await candidate(),undefined)
  assert(invalidated>=3)
  assert.equal(notice,3)
})

test('identity and publication scopes are refused before any database action',async()=>{
  for(const input of [{action:'save',name:'my-x',owner_id:'other'},{action:'approve',name:'my-x'},
    {action:'share',name:'my-x',audience:'all'},{action:'toggle',name:'my-x',revision:'1'}])
    await assert.rejects(modifySkill(null,{},input),{status:400})
  await assert.rejects(review(null,{decision:'approve',id:'invalid'}),{status:400})
})

test('creating or enabling a command checks local packages, while editing a disabled skill stays possible',async()=>{
  const probe=async(name,sessionId)=>{
    assert.equal(name,'my-unit')
    assert.equal(sessionId,'session-one')
    return true
  }
  const item={name:'my-unit',sessionId:'session-one'}
  const markdown='---\nname: my-unit\ndescription: 测试\n---\n核对。'
  for(const input of [{action:'save',...item},{action:'save',markdown,sessionId:item.sessionId},
    {action:'toggle',enabled:true,revision:1,...item}])
    await assert.rejects(modifySkill(null,{},input,probe),{status:409})
  const pool={connect:async()=>{throw Error('reached current revision check')}}
  for(const action of ['save','restore','toggle','delete'])
    await assert.rejects(modifySkill(pool,{},{action,...item,revision:1,enabled:false},probe),/current revision/)
})
