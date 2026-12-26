import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir,mkdtemp,realpath,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateTable,setDataAccess } from '../../apps/admin/src/data.mjs'
import { dataService } from '../../mcp/gateway/service.mjs'
import { dataDirectory,withDataClient } from '../../plugins/enterprise-tools/data.js'

const sample={name:'region_sales',title:'分区销售',description:'用于合成验证',fields:['地区','金额'],records:[['东',19.23],['南',-5.23]]}

test('data exports follow the active workspace and never fall back to the initial directory',async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),'wt-data-'))
  t.after(()=>rm(root,{recursive:true}))
  const home=join(root,'.workthink')
  const initial=join(home,'workspaces','employee')
  const custom=join(root,'newyork')
  await mkdir(initial,{recursive:true})
  await mkdir(custom)
  const session={header:{cwd:initial},current:initial}
  const ctx={workingDirectory:{get:s=>s.current}}
  const env={HOME:root,WORKTHINK_HOME:home}
  const nested=join(custom,'.cache')
  await mkdir(nested)
  for(const dir of [initial,custom,nested,root]){
    session.current=dir
    assert.equal(dataDirectory(ctx,session,env),dir)
  }
  for(const name of ['.workthink','.venv','.local','.agents','.config','.ssh','.hidden/nested']){
    session.current=join(root,name)
    await mkdir(session.current,{recursive:true})
    assert.throws(()=>dataDirectory(ctx,session,env),/Workspace unavailable/,name)
  }
  session.current=custom
  for(const bad of [{WORKTHINK_HOME:home},{HOME:root},{...env,HOME:custom},{...env,WORKTHINK_HOME:initial}])
    assert.throws(()=>dataDirectory(ctx,session,bad),/Workspace unavailable/)
  assert.equal(dataDirectory(ctx,session,env),custom)
})

test('only a bounded table with unique headers and literal data can be published',async()=>{
  const parsed=validateTable(sample)
  assert.match(parsed.fingerprint,/^[0-9a-f]{64}$/)
  for(const patch of [{name:'../bad'},{name:'special/app'},{name:'名称'},{fields:['地区',' 地 区 ']},
    {records:[]},{records:[[]]},{records:[[null,null]]},{records:[['x',{}]]},{records:[['a','x\0']]},
    {records:[['y',Infinity]]},{records:[['z',1e21]]},{sql:'not a table'},{grant:'everyone'}])
    assert.throws(()=>validateTable({...sample,...patch}),{status:400})
  await assert.rejects(async()=>setDataAccess(null,{login:'staff',name:'region_sales',revision:0,enabled:true}),{status:400})
})

test('MCP performs fresh discovery and fetch checks, including an already listed tool after revocation',async t=>{
  const row={id:'workspace',owner_id:'person',generation:9}
  const key='synthetic'
  let active=true
  const pool={query:async(sql,params)=>{
    assert.deepEqual(params.slice(0,3),[row.id,row.owner_id,row.generation])
    if(params.length===3) return {rows:active?[{...sample,count:2,revision:1}]:[]}
    const ok=active&&params[3]===sample.name&&params[4]===1
    return {rows:ok?[{name:sample.name,fields:sample.fields,records:sample.records,revision:1}]:[]}
  }}
  const server=dataService(pool,row)
  t.mock.method(globalThis,'fetch',(url,init)=>{
    assert.equal(url.host,'synthetic.test:3091')
    const request=new Request(url,init)
    assert.equal(request.headers.get('authorization'),'Bearer '+key)
    return server.fetch(request)
  })
  const config={...row,host:'synthetic.test',key}
  await withDataClient(config,undefined,async client=>{
    const {tools}=await client.listTools()
    assert.equal(tools.length,1)
    assert.equal(tools[0].name,sample.name)
    assert(!JSON.stringify(tools).includes('19.23'))
    const call=parameters=>client.callTool({name:sample.name,arguments:parameters})
    assert.deepEqual((await call({revision:1})).structuredContent.records,sample.records)
    assert((await call({revision:1,owner:'other'})).isError)
    assert((await call({revision:2})).isError)
    active=false
    const denied=await call({revision:1})
    assert(denied.isError && !denied.structuredContent)
  })
  assert.deepEqual((await withDataClient(config,undefined,client=>client.listTools())).tools,[])
})
