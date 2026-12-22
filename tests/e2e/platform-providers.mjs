// Two loopback-only providers with the same model ID. Exercise native DSH
// transports, including a real tool turn, without a cloud credential.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile,writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { digest,token } from '../../apps/platform/src/shared.mjs'
import { manageProvider,providerList,selectionFor } from '../../apps/scheduler/src/providers.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { authorizeModel,grantFile,relayPort,relayHost,reserveRelayPort,workspaceModelAccess } from '../../apps/scheduler/src/model-relay.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'
import { mock } from './model-service.mjs'

const id='same-id'

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const mocks=[]
  try {
    const user=await employee(browser,lab,'provider-demo')
    const send=body=>manageProvider(cfg,pool,body)
    for(const [label,openai] of [['模拟甲',false],['模拟乙',true]]) {
      const m=await mock(label,openai)
      mocks.push(m)
      const saved=await send({action:'save',...m.profile})
      m.provider=(await providerList(pool)).find(p=>p.id===saved.id)
      assert(m.provider&&!JSON.stringify(m.provider).includes(m.state.key))
      const edit={id:saved.id,revision:1,action:'save',...m.profile}
      await assert.rejects(send({...edit,key:token()}),{status:502})
      assert.equal((await providerList(pool)).find(p=>p.id===saved.id).revision,1)
      const pick=m.provider.binding+'/'+id
      const current=await configureModel(cfg,pool,user.name,'managed',{models:[pick],preferred:pick})
      await restartConfiguredWorkspace(cfg,pool,current)
      const page=await user.open()
      const draft=page.locator('[data-composer-input]:visible')
      if(openai) {
        // An old conversation must never silently migrate to another provider.
        await page.getByText('模拟甲 已核实 34。',{exact:true}).first().waitFor()
        const old=mocks[0].state.requests
        await draft.click()
        await page.keyboard.insertText('验证旧会话不会复用已撤销的模型。')
        await page.getByRole('button',{name:'发送消息',exact:true}).click()
        await page.getByText(/原模型已不可用/).first().waitFor()
        assert.equal(mocks[0].state.requests,old)
        assert.equal(m.state.requests,0)
        await page.getByRole('button',{name:'新建会话',exact:true}).first().click()
        await page.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
      }
      await draft.click()
      await page.keyboard.insertText('执行合成测试并核对结果。')
      await page.getByRole('button',{name:'发送消息',exact:true}).click()
      await page.getByText(label+' 已核实 34。',{exact:true}).first().waitFor({timeout:28000}).catch(async error=>{
        console.log('Model turn diagnostics',label,{requests:m.state.requests,turns:m.state.turns,completed:m.state.completed,invalid:m.state.invalid},
          (await page.locator('body').innerText()).replaceAll(m.state.key,'[redacted]').replace(/wt_[\w-]{80}/g,'[redacted]').slice(-480))
        throw error
      })
      assert(m.state.completed>0)
      await page.close()
      const samples=async()=>(await pool.query('SELECT * FROM model_usage WHERE provider_id=$1',[saved.id])).rows
      await until(async()=>{const r=await samples();return r.length>0&&r.every(u=>u.outcome==='success')},'No complete usage',12000)
      for(const u of await samples()) {
        assert.deepEqual([u.input_tokens,u.cached_tokens,u.output_tokens],[15,5,10])
        assert(!('estimate' in u||'pricing' in u||'reserved' in u))
        assert.equal(u.model,id)
        assert.equal(u.provider_name,label)
      }
      const rotated=token()
      m.state.key=rotated
      await send({...edit,key:rotated})
      assert.equal((await samples())[0].input_tokens,15)
      assert.equal(m.state.invalid,1)
      await until(async()=>!(await row(user.name)).runtime_busy,'Workspace still busy')
      console.log(label,'native stream + Bash result, route, key rotation and token counts passed')
    }
    // Keep two grants at once. The first provider is the explicit default
    // even though the previous conversation was using the other one.
    const [primary,alternate]=mocks
    const models=mocks.map(m=>m.provider.binding+'/'+id)
    const both=await configureModel(cfg,pool,user.name,'managed',{models,preferred:models[0]})
    await restartConfiguredWorkspace(cfg,pool,both)
    const chat=await user.open()
    await chat.getByRole('button',{name:'新建会话',exact:true}).first().click()
    await chat.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
    const ask=async text=>{
      await chat.locator('[data-composer-input]:visible').click()
      await chat.keyboard.insertText(text)
      await chat.getByRole('button',{name:'发送消息',exact:true}).click()
    }
    const runs=primary.state.completed,other=alternate.state.turns
    await ask('两家均已授权，请使用默认模型执行合成核算。')
    await chat.getByText('模拟甲 已核实 34。',{exact:true}).first().waitFor({timeout:25000})
    assert(primary.state.completed>runs)
    assert.equal(alternate.state.turns,other)
    await send({id:primary.provider.id,action:'disable',revision:2})
    const count=primary.state.turns
    await ask('默认服务停用后不要发送给其他服务。')
    await chat.getByText(/当前模型不可用或授权已变化|原模型已不可用/).first().waitFor({timeout:20000}).catch(async e=>{
      const text=await chat.locator('body').innerText()
      console.log('Reported status',text.match(/AUTH|NO_ADAPTER|HTTP \d{3}|403|处理失败|访问被拒绝|未获授权|不可用/g))
      throw e
    })
    assert.equal(primary.state.turns,count)
    assert.equal(alternate.state.turns,other)
    await send({id:primary.provider.id,action:'enable',revision:3})
    await chat.close()
    await until(async()=>!(await row(user.name)).runtime_busy,'Workspace still busy')
    const receipts=JSON.stringify((await pool.query('SELECT kind,source,resource FROM activity')).rows)
    const log=await readFile(join(cfg.state,'scheduler.log'),'utf8')
    const grant=JSON.stringify((await pool.query("SELECT * FROM resource_grants WHERE kind='model'")).rows)
    for(const m of mocks)for(const secret of [m.state.key,m.profile.key]) {
      assert(!receipts.includes(secret)&&!log.includes(secret)&&!grant.includes(secret))
    }
    console.log('Two authorized routes, explicit default, no automatic fallback and secret-free host records passed')
    // Simulate the synthetic workspace and a stale generation without reading its local store.
    const previous=await row(user.name)
    const {profile,state,provider}=mocks[1]
    const access=workspaceModelAccess(cfg,previous)
    const stale=workspaceModelAccess(cfg,{...previous,generation:previous.generation-1})
    const legacy='wt_'+previous.id+'_'+token()
    const pick=provider.binding+'/'+id
    await configureModel(cfg,pool,user.name,'managed',{models:[pick],preferred:pick})
    // A legacy file alone cannot authorize a withdrawn route.
    await writeFile(grantFile(cfg,previous.id),JSON.stringify({hash:digest(legacy),owner:previous.owner_id,
      volume:previous.volume_id,source:'managed',models:[models[0]],preferred:models[0],generation:previous.generation}))
    for(const bearer of [stale,legacy]) assert.equal(await authorizeModel(cfg,pool,bearer,true,
      {binding:provider.binding,model:id,protocol:provider.protocol}),undefined)
    const port=await relayPort(cfg)
    const call=async(body={},binding=provider.binding)=>fetch('http://'+relayHost(cfg)+':'+port+'/provider/'+binding+'/v1/chat/completions',
      {method:'POST',headers:{authorization:'Bearer '+access,'content-type':'application/json'},
        body:JSON.stringify({model:id,stream:true,max_tokens:2048,messages:[{role:'user',content:'QA-direct'}],...body})})
    const denied=async(promise,status)=>{
      const response=await promise
      assert.equal(response.status,status)
      const detail=await response.text()
      assert(!detail.includes(state.key)&&!detail.includes(profile.key)&&!detail.includes(access))
    }
    await denied(call({model:'unknown'}),403)
    await denied(call({},mocks[0].provider.binding),403)
    await denied(call({max_completion_tokens:22}),400)
    await denied(call({n:2}),400)
    assert.equal(state.direct,0)
    const current={id:provider.id,revision:2}
    await send({...current,action:'disable'})
    await denied(call(),403)
    await assert.rejects(send({...current,revision:3,action:'enable',key:state.key}),{status:400})
    await assert.rejects(send({...current,action:'enable'}),{status:409})
    await send({...current,revision:3,action:'enable'})
    assert.equal(state.direct,0)
    const previousCount=(await pool.query('SELECT id FROM model_usage WHERE provider_id=$1',[provider.id])).rowCount
    assert.match(await (await call()).text(),/模拟供应商测试/)
    assert.equal(state.direct,1)
    const ledger=async()=>(await pool.query(`SELECT outcome,input_tokens+cached_tokens+output_tokens AS tokens,http_status FROM model_usage
      WHERE provider_id=$1 ORDER BY started_at`,[provider.id])).rows
    await until(async()=>(await ledger()).slice(previousCount).some(x=>x.outcome==='success'&&x.tokens===30),
      'Token usage missing after rotation')
    for(const mode of ['json-error','sse-error']) {
      state.mode=mode
      await denied(call(),502)
    }
    state.mode='partial'
    assert.match(await (await call()).text(),/partial/)
    state.mode='normal'
    await until(async()=>(await ledger()).filter(x=>x.outcome==='incomplete'&&x.tokens===0).length===3,
      'Incomplete requests must be flagged without estimated usage')
    const failed=(await pool.query("SELECT id FROM model_usage WHERE provider_id=$1 AND outcome='incomplete'",
      [provider.id])).rows
    const traceFile=join(cfg.state,'relay-diagnostics.ndjson')
    await until(async()=>{
      const lines=(await readFile(traceFile,'utf8')).split('\n').slice(0,-1)
      const entries=lines.map(line=>JSON.parse(line))
      return failed.every(u=>entries.some(row=>row.requestId===u.id))
    },'No diagnostic for an incomplete request',10000)
    const reports=await readFile(traceFile,'utf8')
    const events=reports.trim().split('\n').map(line=>JSON.parse(line))
    assert.equal(new Set(events.map(r=>r.requestId)).size,events.length)
    for(const secret of [access,profile.key,state.key,'QA-direct','OFFICE-34','模拟供应商测试'])
      assert(!reports.includes(secret))
    const reasons=events.filter(r=>failed.some(u=>u.id===r.requestId)).map(r=>r.result).sort()
    assert.deepEqual(reasons,['provider_error','provider_error','usage_missing'])
    for(const protocol of ['openai-completions','anthropic-messages'])
      assert(events.some(r=>r.protocol===protocol&&r.result==='complete'&&r.terminal&&r.firstTokenMs!==null))
    console.log('Host-only diagnostics matched three ledger failures, both native protocols and redaction checks')
    const before=state.direct
    const db=await pool.connect()
    let pending
    try {
      await db.query('BEGIN')
      await db.query('SELECT id FROM employees WHERE id=$1 FOR NO KEY UPDATE',[previous.owner_id])
      pending=call()
      await until(async()=>(await pool.query(`SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock'
        AND query LIKE 'SELECT id FROM employees WHERE id=%enabled FOR UPDATE%'`)).rowCount,
        'The queued relay did not reach the employee lock')
      // Revoke while the request is waiting; the FK audit write may be
      // queued too. Verify invalidation before letting requests through.
      const revoke=configureModel(cfg,pool,user.name,'off')
      await until(async()=>!await authorizeModel(cfg,pool,access,true,{binding:provider.binding,model:id,
        protocol:provider.protocol}),'Old grant not revoked')
      await db.query('COMMIT')
      await revoke
    } finally {
      await db.query('ROLLBACK').catch(()=>{})
      db.release()
    }
    await denied(pending,403)
    await denied(call(),403)
    assert.equal(state.direct,before)
    await until(async()=>(await ledger()).some(u=>u.http_status===403&&u.tokens===0),
      'Unsent requests must not count towards usage')
    assert.equal((await row(user.name)).volume_id,previous.volume_id)
    assert(mocks.every(m=>m.state.invalid===1))
    const changed=await send({...current,...profile,revision:4,key:state.key,action:'save',
      models:[{...profile.models[0],maxTokens:8192}]})
    assert.equal(changed.renewGrants,true)
    await assert.rejects(selectionFor(pool,{models:[pick],preferred:pick}),{status:409})
    await send({...current,action:'disable',revision:5})
    await send({...current,action:'delete',revision:6})
    assert.equal((await pool.query('SELECT 1 FROM model_secrets WHERE provider_id=$1',[provider.id])).rowCount,0)
    assert((await ledger()).length>0)
    console.log('Stream errors, missing usage, stale binding, pending and future revocation, deletion and retained samples passed')
  } finally {
    for(const {server} of mocks){ server.close();server.closeAllConnections() }
    await browser.close()
  }
},{beforeUp:reserveRelayPort})
