import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, token } from '../../apps/platform/src/shared.mjs'
import { authorizeModel, workspaceModelAccess, grantFile, modelRelay, readModelKey, relayPort, reserveRelayPort, startRelay } from '../../apps/scheduler/src/model-relay.mjs'

async function lab(t) {
  const state = await mkdtemp(join(tmpdir(),'workthink-model-'))
  t.after(()=>rm(state,{recursive:true}))
  return {state,port:3090,adminKey:token()}
}

test('only a valid, enabled, matching employee, workspace and volume may use a model grant',async t=>{
  const cfg=await lab(t)
  const id=randomUUID(), owner=randomUUID(), volume=randomUUID()
  const secret=token(), hash=digest(token())
  const row={id,owner_id:owner,volume_id:volume,generation:1}
  const access=workspaceModelAccess(cfg,row,hash)
  const grant=grantFile(cfg,id)
  let enabled=true
  const pool={async query(sql,values){
    assert.match(sql,/e.enabled AND w.state='ready'/)
    assert.deepEqual(values,[id,owner,volume])
    return {rowCount:Number(enabled),rows:enabled?[row]:[]}
  }}
  assert.equal(await startRelay(cfg,pool),undefined)
  assert.equal(await authorizeModel(cfg,pool,access),undefined)
  await writeFile(grant,JSON.stringify({hash,source:'platform',owner,volume}))
  await writeFile(join(cfg.state,'.credentials.yaml'),'version: 1\nrefs:\n  DEEPSEEK_API_KEY: "'+secret+'"\n')
  assert(await authorizeModel(cfg,pool,access)===secret)
  assert.equal(await authorizeModel(cfg,pool,access.replace(id,randomUUID())),undefined)
  assert.equal(await authorizeModel(cfg,pool,'wt_'+id+'_'+token()),undefined)
  row.generation++
  assert.equal(await authorizeModel(cfg,pool,access),undefined)
  assert(await authorizeModel(cfg,pool,workspaceModelAccess(cfg,row,hash))===secret)
  row.generation--
  enabled=false
  assert.equal(await authorizeModel(cfg,pool,access),undefined)
  enabled=true
  await unlink(grant)
  assert.equal(await authorizeModel(cfg,pool,access),undefined)
  await assert.rejects(readModelKey(cfg,'unknown'))
})

test('relay forwards only messages to the fixed upstream and drops caller headers and upstream secrets',async t=>{
  const apiKey=token(), localGrant=token()
  let calls=0
  const relay=modelRelay(async value=>value===localGrant?apiKey:undefined,async(url,request)=>{
    calls++
    assert.equal(url,'https://api.deepseek.com/anthropic/v1/messages')
    assert.equal(request.redirect,'error')
    assert(request.headers['x-api-key']===apiKey)
    assert(!request.headers.cookie && !request.headers.authorization)
    let text=''
    for await(const buf of request.body) text+=buf.toString()
    assert.equal(text,'{}')
    if (calls===1) return new Response(apiKey,{status:401})
    return new Response('data: ok\n\n',{headers:{'content-type':'text/event-stream','set-cookie':'foo='+apiKey}})
  })
  relay.listen(0,'127.0.0.1')
  await once(relay,'listening')
  t.after(()=>{relay.close();relay.closeAllConnections()})
  const send=(path,headers={})=>fetch('http://127.0.0.1:'+relay.address().port+path,{
    method:'POST',body:'{}',headers:{'content-type':'application/json','x-api-key':localGrant,
      authorization:'untrusted',cookie:'untrusted',...headers}})
  const path='/anthropic/v1/messages'
  assert.equal((await send(path,{'x-api-key':'invalid'})).status,403)
  assert.equal((await send(path,{origin:'http://example.invalid'})).status,404)
  assert.equal((await send('/anthropic/v1/files')).status,404)
  assert.equal((await send(path+'?other=1')).status,404)
  assert.equal(calls,0)
  const error=await send(path)
  assert.equal(error.status,401)
  assert(!(await error.text()).includes(apiKey))
  const ok=await send(path)
  assert.equal(ok.headers.get('set-cookie'),null)
  assert.equal(await ok.text(),'data: ok\n\n')
  assert.equal(calls,2)
})

test('the local relay stays on loopback across restarts and does not read credentials on an invalid request',async t=>{
  const cfg=await lab(t)
  const port=await reserveRelayPort(cfg)
  assert.equal(await relayPort(cfg),port)
  for (let i=0;i<2;i++){
    const server=await startRelay(cfg,null)
    try {
      assert.equal(server.address().address,'127.0.0.1')
      assert.equal(server.address().port,port)
      const response=await fetch('http://127.0.0.1:'+port+'/anthropic/v1/messages',{
        method:'POST',headers:{'content-type':'application/json'},body:'{}'})
      assert.equal(response.status,403)
    } finally { await new Promise(resolve=>server.close(resolve)) }
  }
})
