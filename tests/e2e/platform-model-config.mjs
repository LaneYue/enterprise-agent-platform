// Isolated pre-capability schema, synthetic credentials and loopback provider.
// No access to an existing stack, user account or external model is needed.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { token } from '../../apps/platform/src/shared.mjs'
import { openSecret } from '../../apps/platform/src/vault.mjs'
import { stopStack } from '../../apps/scheduler/src/cli.mjs'
import { compose,database,migrate } from '../../apps/scheduler/src/deployment.mjs'
import { configureModel } from '../../apps/scheduler/src/model-access.mjs'
import { authorizeModel,relayHost,relayPort,reserveRelayPort,workspaceCatalog,workspaceModelAccess } from '../../apps/scheduler/src/model-relay.mjs'
import { manageProvider,providerList } from '../../apps/scheduler/src/providers.mjs'
import { backup,verifyBackup } from '../../apps/scheduler/src/recovery.mjs'
import { employee } from './employee.mjs'
import { until,withLab } from './platform-lab.mjs'

const model={id:'report/v1',name:'报表',contextWindow:65536,maxTokens:4096}
const protocol='openai-completions'
async function beforeUp(cfg) {
  await reserveRelayPort(cfg)
  await compose(cfg,['up','-d','--no-build','--wait','db'])
  const pool=await database(cfg)
  try {
    // Match the old view column names, types and order. PostgreSQL refuses
    // incompatible CREATE OR REPLACE VIEW changes on a populated deployment.
    await pool.query(`
      CREATE TABLE model_providers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),binding uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
        label text UNIQUE NOT NULL,protocol text NOT NULL,endpoint text NOT NULL,models jsonb NOT NULL,
        default_model text NOT NULL,enabled boolean NOT NULL DEFAULT true,revision integer NOT NULL DEFAULT 1,
        tested_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE model_secrets (
        provider_id uuid PRIMARY KEY REFERENCES model_providers(id) ON DELETE CASCADE,sealed text NOT NULL);
      CREATE VIEW managed_models AS SELECT p.binding,p.label,p.protocol,m.id,m.name,m."contextWindow",m."maxTokens",
        p.binding::text||'/'||m.id AS resource,p.enabled AND s.provider_id IS NOT NULL AS enabled
        FROM model_providers p LEFT JOIN model_secrets s ON s.provider_id=p.id
        CROSS JOIN LATERAL jsonb_to_recordset(p.models) AS m(id text,name text,"contextWindow" integer,"maxTokens" integer);
      CREATE VIEW effective_models AS SELECT NULL::uuid AS owner_id,NULL::text AS source,NULL::text AS scope_kind,
        NULL::text AS scope_id,m.*,NULL::bigint AS preferred_order,1 AS priority FROM managed_models m WHERE false;`)
    await pool.query(`INSERT INTO model_providers(label,protocol,endpoint,models,default_model,enabled)
      VALUES ('存量模型',$1,'https://legacy.invalid',$2,$3,false)`,[protocol,JSON.stringify([model]),model.id])
  } finally {await pool.end()}
}

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const [old]=await providerList(pool)
  assert.deepEqual([old.config,old.headerNames,old.ordinaryHeaders,old.models],[{},[],[],[model]])
  const apiKey=token(),secret=token(),nextSecret=token()
  const requests=[]
  let echo=false
  const server=createServer(async(req,res)=>{
    const chunks=[]
    for await(const part of req)chunks.push(part)
    const body=JSON.parse(Buffer.concat(chunks))
    const tenant=req.headers['x-test-tenant']
    const good=req.url==='/v1/chat/completions'&&req.headers.authorization==='Bearer '+apiKey&&
      [secret,nextSecret].includes(tenant)&&body.max_tokens===undefined&&body.max_completion_tokens>0&&
      req.headers['x-version']==='1'&&body.stream_options===undefined
    requests.push({good,rotated:tenant===nextSecret})
    if(!good)return res.writeHead(400).end('do not leak '+secret)
    if(!body.stream)return res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'OK'}}]}))
    res.writeHead(200,{'content-type':'text/event-stream','x-test-tenant':tenant})
    const write=msg=>res.write('data: '+JSON.stringify(msg)+'\n\n')
    for(const content of echo?[tenant.slice(0,12),tenant.slice(12)]:['表 1',' 2026-12-01 OK'])write({model:model.id,choices:[{delta:{content}}]})
    res.end('data: [DONE]\n\n')
  })
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const endpoint='http://127.0.0.1:'+server.address().port+'/v1'
    const user=await employee(browser,lab,'model-config')
    const original=await row(user.name)
    const access=workspaceModelAccess(cfg,original)
    const spec={...model,input:['text','image'],reasoningEfforts:{off:null,low:'low',high:'high'},
      sampling:{temperature:0,frequency_penalty:0},compat:{maxTokensField:'max_completion_tokens'}}
    const config={compat:{maxTokensField:'max_tokens',supportsUsageInStreaming:false},retryPolicy:{mode:'normal',maxRetries:0}}
    const item={label:'合成服务',protocol,endpoint,config,defaultModel:model.id,models:[spec,{...model,id:'other'}]}
    const send=body=>manageProvider(cfg,pool,body)
    const {id}=await send({...item,action:'save',key:apiKey,headers:{'X-Test-Tenant':secret,'X-Version':'1'}})
    const get=async()=> (await providerList(pool)).find(p=>p.id===id)
    const initial=await get()
    const {binding}=initial
    assert.deepEqual(initial.headerNames,['x-test-tenant','x-version'])
    assert.deepEqual(initial.ordinaryHeaders,[])
    const resource=binding+'/'+model.id
    await configureModel(cfg,pool,user.name,'managed',{models:[resource],preferred:resource})
    const catalog=async()=>workspaceCatalog(cfg,pool,access)
    const first=await catalog()
    assert.equal(first.preferred,resource)
    assert.deepEqual(first.routes,[{label:item.label,protocol,binding,config,models:[spec]}])
    for(const privateValue of [endpoint,apiKey,secret,'x-test-tenant'])assert(!JSON.stringify(first).includes(privateValue))
    for(const privateValue of [apiKey,secret])assert(!JSON.stringify(initial).includes(privateValue))
    const secrets=async()=>(await pool.query('SELECT * FROM model_secrets WHERE provider_id=$1',[id])).rows[0]
    const stored=await secrets()
    assert(!JSON.stringify(stored).includes(secret))
    assert.equal(openSecret(cfg.adminKey,'model-headers:'+id,stored.sealed_headers)['x-test-tenant'],secret)
    assert.throws(()=>openSecret(cfg.adminKey,'model:'+id,stored.sealed_headers))
    await send({action:'test',id,revision:1})
    const identity=await authorizeModel(cfg,pool,access,true,{binding,protocol,model:model.id})
    assert(await identity.current())
    const changed={...item,action:'save',id,revision:1,headers:{'x-test-tenant':'','x-version':''},
      config:{...config,cacheRetention:'none'},models:[{...spec,sampling:{top_p:0.5}},item.models[1]]}
    await assert.rejects(send({...changed,ordinaryHeaders:['x-version']}),{status:400})
    changed.ordinaryHeaders=['X-Version']
    const result=await send({...changed,headers:{...changed.headers,'x-version':'1'}})
    assert.deepEqual((await get()).ordinaryHeaders,['x-version'])
    assert.equal(result.renewGrants,false)
    assert(!await identity.current())
    assert.equal((await get()).binding,binding)
    const current=await catalog()
    assert.equal(current.routes[0].config.cacheRetention,'none')
    assert.deepEqual(current.routes[0].models,[changed.models[0]])
    assert.equal((await row(user.name)).generation,original.generation)
    await assert.rejects(send(changed),{status:409})
    await assert.rejects(send({...changed,revision:2,key:token(),endpoint:endpoint+'/new'}),{status:400})
    assert.equal(requests.length,3)
    const port=await relayPort(cfg)
    const call=()=>fetch('http://'+relayHost(cfg)+':'+port+'/provider/'+binding+'/v1/chat/completions',{
      method:'POST',headers:{authorization:'Bearer '+access,'content-type':'application/json','x-test-tenant':'client'},
      body:JSON.stringify({model:model.id,max_tokens:128,stream:true,stream_options:{include_usage:true},messages:[]})})
    const completed=await call()
    assert.equal(completed.status,200)
    assert.equal(completed.headers.get('x-test-tenant'),null)
    assert.match(await completed.text(),/表 1[\s\S]*2026-12-01 OK/)
    assert.equal((await send({...changed,revision:2,headers:{...changed.headers,'x-test-tenant':nextSecret}})).renewGrants,false)
    echo=true
    const blocked=await call()
    assert.equal(blocked.status,502)
    assert(!(await blocked.text()).includes(nextSecret.slice(0,12)))
    assert.equal(requests.length,6)
    assert(requests.every(r=>r.good))
    assert.deepEqual(requests.map(r=>r.rotated),[false,false,false,false,true,true])
    const diagnostics=await until(async()=>{
      const path=join(cfg.state,'relay-diagnostics.ndjson')
      const entries=(await readFile(path,'utf8').catch(()=>'')).trim().split('\n')
      return entries.length>=2&&entries.join('\n')
    },'Missing relay diagnostics')
    assert.match(diagnostics,/usage_missing/)
    assert.match(diagnostics,/unsafe_response/)
    const records=JSON.stringify((await pool.query('SELECT * FROM activity')).rows)+diagnostics
    for(const value of [apiKey,secret,nextSecret,endpoint])assert(!records.includes(value))
    const usage=await pool.query('SELECT outcome FROM model_usage WHERE provider_id=$1',[id])
    assert.deepEqual(usage.rows,[{outcome:'incomplete'},{outcome:'incomplete'}])
    await migrate(pool,cfg)
    assert.deepEqual(await catalog(),current)
    assert.deepEqual((await get()).ordinaryHeaders,['x-version'])
    console.log('Legacy migration, online update, owner checks, encrypted header rotation, compat and split response redaction passed')
    await user.context.close()
    await stopStack(cfg,pool)
    await pool.end()
    await compose(cfg,['stop'])
    const archive=await backup(cfg)
    await verifyBackup(cfg,archive.id)
    await withLab(async target=>{
      const restored=(await providerList(target.pool)).find(p=>p.id===id)
      assert.deepEqual(restored.headerNames,[])
      assert.deepEqual(restored.ordinaryHeaders,[])
      assert(!restored.enabled&&!restored.configured)
      assert.deepEqual(restored.config,changed.config)
      assert.deepEqual(restored.models,changed.models)
      assert.equal((await target.pool.query('SELECT 1 FROM model_secrets')).rowCount,0)
      assert.equal((await target.pool.query('SELECT 1 FROM effective_models')).rowCount,0)
      await assert.rejects(manageProvider(target.cfg,target.pool,{id,action:'enable',revision:restored.revision}),{status:400})
      console.log('Restored deployment retained non-secret capabilities only. New credentials required.')
    },{recoverFrom:{cfg,id:archive.id}})
  } finally {
    server.closeAllConnections()
    server.close()
    await browser.close()
  }
},{beforeUp})
