// One real DSH turn in a temporary deployment. Only the loopback mock
// disconnects. Leave all native retry, timeout and output settings intact.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { manageProvider,providerList } from '../../apps/scheduler/src/providers.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { reserveRelayPort } from '../../apps/scheduler/src/model-relay.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'
import { mock } from './model-service.mjs'
import { rpc } from './mcp-fixture.mjs'

await withLab(async lab=>{
  const {cfg,pool}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const {server,state,profile}=await mock('合成断流测试',true)
  const calls=[]
  try {
    const user=await employee(browser,lab,'stream-demo')
    const saved=await manageProvider(cfg,pool,{action:'save',...profile})
    const provider=(await providerList(pool)).find(p=>p.id===saved.id)
    const pick=provider.binding+'/'+profile.defaultModel
    const setup=await configureModel(cfg,pool,user.name,'managed',{models:[pick],preferred:pick})
    await restartConfiguredWorkspace(cfg,pool,setup)
    server.removeAllListeners('request')
    server.on('request',async(req,res)=>{
      const data=[]
      for await(const part of req)data.push(part)
      if(req.headers.authorization!=='Bearer '+state.key)return res.writeHead(401).end()
      const payload=JSON.parse(Buffer.concat(data))
      const turn=payload.tools?.some(t=>t.function?.name==='bash')
      const started=Date.now()
      const frame=delta=>'data: '+JSON.stringify({id:'chatcmpl-offline',object:'chat.completion.chunk',
        created:Math.floor(started/1000),model:profile.defaultModel,
        choices:[{index:0,delta,finish_reason:null}]})+'\n\n'
      res.setHeader('content-type','text/event-stream')
      if(!turn){
        res.write(frame({role:'assistant',content:'合成测试'}))
        return res.end('data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":3}}\n\ndata: [DONE]\n\n')
      }
      calls.push(payload.max_tokens??payload.max_completion_tokens)
      res.write(frame({role:'assistant',content:''}))
      for(let n=0;n<240&&!res.destroyed;n++){
        res.write(frame({content:'Row '+n+' synthetic stream diagnostic text.\n'}))
        await delay(process.env.WORKTHINK_SLOW_STREAM==='1'?100:4)
      }
      console.log('Simulated 200 stream cut',calls.length,Date.now()-started,'ms')
      res.destroy()
    })
    const page=await user.open()
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText('单次合成长输出验收，仅返回文本。')
    await page.getByRole('button',{name:'发送消息',exact:true}).click()
    const sid=await until(async()=>{
      const sessions=await rpc(page,'session/list',{_request:{}})
      return sessions.items.find(s=>!s.blank)?.sessionId
    },'No synthetic session')
    await until(async()=>calls.length>=6&&!(await lab.row(user.name)).runtime_busy,'Native recovery not finished',260000)
    const request={address:{kind:'session',sessionId:sid},maxMessages:200}
    const {records}=await rpc(page,'session/events',{request})
    const events=records.map(r=>r.event)
    const retries=events.filter(e=>e.type==='llm/retry')
    const error=events.filter(e=>e.type==='turn/end'&&e.data.reason?.kind==='error')
    const traces=(await readFile(join(cfg.state,'relay-diagnostics.ndjson'),'utf8')).trim().split('\n').map(s=>JSON.parse(s))
    const {rows}=await pool.query("SELECT id,http_status,output_tokens FROM model_usage WHERE provider_id=$1 AND outcome='incomplete'",[provider.id])
    const cut=traces.filter(r=>rows.some(row=>row.id===r.requestId))
    console.log('attempts, retries, failed turns, incomplete, reasons',calls.length,retries.length,error.length,
      rows.length,cut.map(t=>[t.result,t.code,t.status,t.terminal]))
    assert.equal(calls.length,6)
    assert.equal(retries.length,5)
    assert.equal(error.length,1)
    assert.equal(new Set(calls).size,1)
    assert.equal(rows.length,6)
    assert.equal(cut.length,6)
    assert(rows.every(r=>r.http_status===200&&r.output_tokens===0))
    assert(cut.every(r=>r.result==='upstream_transport'&&r.status===200&&r.usage==='missing'&&
      !r.terminal&&!r.eof&&r.bytes>10000))
    console.log('Original DSH retry sequence and six relay failures verified')
  } finally {server.closeAllConnections();server.close();await browser.close()}
},{beforeUp:reserveRelayPort})
