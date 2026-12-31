// By default, 20 simultaneously authenticated users, with bounded active containers.
// Omitting the explicit local-dsh option uses a deterministic offline adapter.
import assert from 'node:assert/strict'
import { freemem } from 'node:os'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { mkdir,writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { unzipSync } from 'fflate'
import { withLab,until } from './platform-lab.mjs'
import { employee,sendSheet } from './employee.mjs'
import { post } from './platform-access.mjs'
import { word,slides,workbook } from '../office/fixtures.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { RuntimeHost,resources,inspect,requireLabels } from '../../apps/scheduler/src/docker.mjs'
import { poolFile,subnetChoices } from '../../apps/scheduler/src/network-pool.mjs'
import { configureModel } from '../../apps/scheduler/src/model-access.mjs'
import { reserveRelayPort } from '../../apps/scheduler/src/model-relay.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'

const live=process.argv[2]==='local-dsh'
if (process.argv[2] && process.argv[2]!=='offline' && !live) throw Error('使用 local-dsh 进行付费验收，或使用 offline 进行离线测试。')
const output='output/verification'
const peakRunning=Number(process.argv[3]||6)
assert(Number.isInteger(peakRunning) && peakRunning>=3 && peakRunning<=20)
const path=output+(live?'/load-live':'/load-offline')+'-'+peakRunning
await mkdir(output,{recursive:true})
const count=Number(process.argv[4]??20)
assert(Number.isInteger(count) && count>=peakRunning && count<=20)
const distribute=!live && process.argv[5]==='apps'
const prompt='这是一项月报验收。请在当前工作目录用 Bash 直接运行已安装的 wt-report 命令。它无需参数，自动读取本次上传的数据.xlsx、计算金额并核验三个文件。请使用一次 present 同时交付当前工作区的 月报.xlsx、月报.docx 和 月报.pptx，在回复里报出合计。工具成功时不要再生成文件，不访问其他资料。'
const report=readFileSync(new URL('./load-report.py',import.meta.url),'utf8').replaceAll('\r\n','\n')
const fake=readFileSync(new URL('./load-adapter.mjs',import.meta.url),'utf8')
const templates={
  xlsx:workbook([['业务组','金额合计'],['GROUP_CODE',9999999]]),
  docx:word(['月度销售简报','业务组 GROUP_CODE','当月销售净额 9999999 元。']),
  pptx:slides(['月度销售简报 · GROUP_CODE','净额合计 9999999 元']),
}
const base64=bytes=>Buffer.from(bytes).toString('base64')
const setup=[
  "import {mkdirSync,writeFileSync,appendFileSync} from 'node:fs'",
  "const home=process.env.HOME",
  "mkdirSync(home+'/test-templates',{recursive:true})",
  "writeFileSync(home+'/.local/bin/wt-report',"+JSON.stringify(report)+",{mode:0o700})",
  ...Object.entries(templates).map(([ext,data])=>
    "writeFileSync(home+'/test-templates/form."+ext+"',Buffer.from('"+base64(data)+"','base64'))"),
  ...live?[]:[
    "const dir=process.env.WORKTHINK_HOME+'/profiles/web'",
    "const mock=dir+'/node_modules/workthink-load-test'",
    "mkdirSync(mock,{recursive:true})",
    "writeFileSync(mock+'/package.json',JSON.stringify({name:'workthink-load-test',type:'module',exports:'./index.js'}))",
    "writeFileSync(mock+'/index.js',"+JSON.stringify(fake)+")",
    "appendFileSync(dir+'/workthink-local.yml',"+JSON.stringify([
      '- id: agent-default-model','  config:','    provider: test-load','    model: local',
      '- insert:','    - id: load-test','      name: workthink-load-test','',
    ].join('\n'))+')',
  ],
].join('\n')

async function prepare(lab,host,browser,index) {
  const name='staff-'+String(index+1).padStart(2,'0')
  const u=await employee(browser,lab,name)
  const row=await lab.row(name)
  await docker(['exec','-i',row.container_id,'node','--input-type=module'],{input:setup})
  if(live) {
    await configureModel(lab.cfg,lab.pool,name,'local-dsh')
  }
  await post(u.context,lab.cfg.origin,'/platform/logout')
  await host.stop(row)
  await lab.pool.query("UPDATE workspaces SET state='stopped',address=NULL WHERE id=$1 AND generation=$2",[row.id,row.generation])
  const marker='TEST'+randomBytes(3).toString('hex').toUpperCase()
  const numbers=[13040+index*311,530+index,-181]
  const total=numbers.reduce((a,b)=>a+b,0)
  const sheet=Buffer.from(workbook([['业务组','金额','类型'],...numbers.map(n=>[marker,n,n<0?'退款':'收入'])]))
  return {u,name,index,marker,total,sheet,owner:row.owner_id}
}

const round=n=>Math.round(n*10)/10
const percentile=(list,r)=>list.slice().sort((a,b)=>a-b)[Math.max(0,Math.ceil(list.length*r)-1)]
const summary=values=>({p50:round(percentile(values,.5)),p95:round(percentile(values,.95)),max:round(Math.max(...values))})
function memoryMiB(value) {
  const m=/([\d.]+)(GiB|MiB|KiB|B)/.exec(value)
  return m?Number(m[1])*({GiB:1024,MiB:1,KiB:1/1024,B:1/1048576})[m[2]]:0
}
async function sample(lab,stats) {
  const {rows}=await lab.pool.query("SELECT state,count(*)::int AS n FROM workspaces GROUP BY state")
  const state=Object.fromEntries(rows.map(r=>[r.state,r.n]))
  if (state.ready===peakRunning && state.queued>0) stats.queuedAtCapacity=true
  stats.peakReady=Math.max(stats.peakReady,state.ready||0)
  stats.peakQueue=Math.max(stats.peakQueue,state.queued||0)
  stats.peakStarting=Math.max(stats.peakStarting,state.starting||0)
  const ids=(await docker(['ps','--filter','label=io.workthink.project='+lab.cfg.project,'-q'])).split('\n').filter(Boolean)
  if(!ids.length)return
  const samples=await docker(['stats','--no-stream','--format','{{.CPUPerc}}|{{.MemUsage}}',...ids])
  let cpu=0,mem=0
  for(const line of samples.split('\n')) {
    const [percent,size]=line.split('|')
    cpu+=parseFloat(percent)||0
    mem+=memoryMiB(size)
  }
  stats.peakCPU=round(Math.max(stats.peakCPU,cpu))
  stats.peakMiB=round(Math.max(stats.peakMiB,mem))
  stats.samples++
}

async function task(lab,person,start,all,barrier) {
  const {u,name,index,marker,total,sheet,owner}=person
  const result={employee:name,receivedFrames:0,ownMarker:false}
  const channels=new Map()
  let foreign=false
  // Bind before the first navigation and again on a new tab after reconnect.
  // Keep counts only. A silent listener cannot establish traffic isolation.
  u.context.on('page',tab=>{
    channels.set(tab,0)
    tab.on('websocket',ws=>{
      if(new URL(ws.url()).pathname!=='/api/remote.mux')return
      ws.on('framereceived',({payload})=>{
        channels.set(tab,channels.get(tab)+1)
        result.receivedFrames++
        const frame=payload.toString()
        if(frame.includes(marker))result.ownMarker=true
        if(all.some(other=>other.name!==name&&frame.includes(other.marker)))foreign=true
      })
    })
  })
  const seconds=()=>round((Date.now()-start)/1000)
  const login=await post(u.context,lab.cfg.origin,'/platform/login',{username:name,password:u.password})
  assert.equal(login.status(),200)
  result.login=seconds()
  const wake=await post(u.context,lab.cfg.origin,'/platform/workspace/ensure')
  assert([200,202].includes(wake.status()))
  let page
  try {
    const generation=await until(async()=>{
      const r=await lab.row(name)
      if(r.state==='failed') throw Error(name+' startup '+r.failure)
      if(r.state==='ready') return r.generation
      await delay(800)
    },name+' timed out waiting for capacity',1000000)
    result.ready=seconds()
    const {rows:[stamp]}=await lab.pool.query(`SELECT extract(epoch FROM
      (min(occurred_at) FILTER (WHERE kind='starting') - min(occurred_at) FILTER (WHERE kind='wake_requested'))) AS queued
      FROM activity WHERE owner_id=$1 AND generation=$2`,[owner,generation])
    assert(stamp.queued!=null&&Number(stamp.queued)>=0)
    result.queue=round(Number(stamp.queued))
    page=await u.open()
    if (peakRunning===count) {
      barrier.arrived++
      await until(()=>{
        if (freemem()<2304*1024**2 || Date.now()-start>155000) barrier.earlyRelease=true
        return barrier.arrived===count || barrier.earlyRelease
      },'Staggered browser warm-up timed out',165000)
    }
    await sendSheet(page,sheet,prompt)
    result.sent=seconds()
    if (index===0&&live) {
      await until(async()=>(await lab.pool.query('SELECT 1 FROM model_usage WHERE owner_id=$1 LIMIT 1',[owner])).rowCount,
        'No model request before tab close',30000)
      await page.close()
      page=null
      result.tabClosed=true
    }
    const data=await until(async()=>{
      const {rows}=await lab.pool.query('SELECT id,name,kind,sha256 FROM file_versions WHERE owner_id=$1',[owner])
      if(rows.filter(f=>f.kind==='result').length>=3) return rows
      if(page && await page.locator('[data-approval-key]:visible').count()) throw Error('Unexpected command prompt')
      await delay(1200)
    },name+' missing report',270000)
    result.published=seconds()
    if(!page) page=await u.open()
    assert(data.find(r=>r.kind==='original' && r.sha256===digest(sheet)))
    const files=data.filter(r=>r.kind==='result')
    assert.equal(files.length,3)
    assert.equal(new Set(files.map(f=>f.name)).size,3)
    for(const f of files) {
      assert(/^月报\.(docx|xlsx|pptx)$/.test(f.name))
      const bytes=Buffer.from(await page.evaluate(async id=>{
        const response=await fetch('/platform/files/'+id)
        if(!response.ok) throw Error('Download unavailable')
        return Array.from(new Uint8Array(await response.arrayBuffer()))
      },f.id))
      assert.equal(digest(bytes),f.sha256)
      const pkg=unzipSync(bytes)
      const xml=Object.values(pkg).map(data=>Buffer.from(data).toString('utf8')).join('')
      assert(xml.includes(marker)&&xml.includes(String(total)),name+' received wrong report')
      assert(!all.some(other=>other.name!==name&&xml.includes(other.marker)))
    }
    await until(()=>channels.get(page)>0&&(result.ownMarker||result.tabClosed),
      name+' missing authenticated workspace traffic',20000)
    assert([...channels.values()].every(n=>n>0),name+' did not observe the original connection')
    if(!result.tabClosed)assert(result.ownMarker,name+' did not receive its own report marker')
    assert(!foreign,name+' received another employee marker')
    result.checked=seconds()
    result.execution=round(result.checked-result.sent)
    result.total=total
    if(live) {
      const {rows:[usage]}=await lab.pool.query(`SELECT count(*)::int AS calls FROM model_usage
        WHERE owner_id=$1 AND outcome='success'`,[owner])
      assert(usage.calls>0)
      result.calls=usage.calls
    }
    console.log(name,'verified 3 downloads, ready',result.ready,'s, finished',result.checked,'s')
    return result
  } finally {
    if (page) await page.close().catch(()=>{})
    await u.context.close()
  }
}

await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const host=new RuntimeHost(lab.cfg)
  await host.initialize()
  const stats={live,count,peakRunning,peakCPU:0,peakMiB:0,peakReady:0,peakQueue:0,peakStarting:0,samples:0,missedSamples:0}
  const people=[]
  const preparing=Date.now()
  let timer,sampling
  try {
    // Dedicated to this disposable stack. Never change the daemon defaults.
    const pool=process.env.WORKTHINK_LOAD_CIDR
    if(pool)await writeFile(join(lab.cfg.state,poolFile),pool,{flag:'wx',mode:0o600})
    stats.dedicatedPool=!!pool
    await lab.pool.query('UPDATE runtime_policy SET max_running=$1,max_starting=3,idle_minutes=$2,after_hours_minutes=$2',
      [peakRunning,peakRunning===count?10:1])
    for(let i=0;i<count;i+=3) {
      const batch=await Promise.allSettled(Array.from({length:Math.min(3,count-i)},(_,j)=>prepare(lab,host,browser,i+j)))
      const error=batch.find(r=>r.status==='rejected')
      if(error) throw error.reason
      people.push(...batch.map(r=>r.value))
      console.log('Prepared synthetic employees',people.length)
    }
    assert.equal(new Set(people.map(p=>p.marker)).size,count)
    const subnets=new Set()
    for(const person of people){
      const spec=resources(lab.cfg.project,await lab.row(person.name),lab.cfg.relayBridge)
      const network=await inspect('network',spec.network)
      requireLabels(network.Labels,spec)
      assert.equal(network.Driver,'bridge')
      const subnet=network.IPAM.Config.find(item=>item.Subnet&&!item.Subnet.includes(':'))?.Subnet
      assert(subnet&&!subnets.has(subnet))
      if(pool)assert(subnetChoices(pool,spec.labels.workspace).includes(subnet))
      subnets.add(subnet)
    }
    stats.distinctNetworks=subnets.size
    assert.equal(stats.distinctNetworks,count)
    let catalog
    if(distribute) {
      const {lifecycle,sample,notion}=await import('./distribution-fixture.mjs')
      catalog=lifecycle(lab)
      const cli=['feishu','wecom','dingtalk','tencent-meeting'].map(id=>({kind:'official',id}))
      const apps=[sample,notion,...cli]
      stats.apps=apps.map(app=>app.id)
      for(const app of apps) {
        await catalog.publish(app)
        await catalog.grant(app.id,{kind:'all'})
      }
      assert.equal((await catalog.list()).deliveries.filter(d=>d.status==='pending').length,count*apps.length)
    }
    const start=Date.now()
    stats.preparation=round((start-preparing)/1000)
    stats.started=new Date(start).toISOString()
    timer=setInterval(()=>{
      if(!sampling) sampling=sample(lab,stats).catch(()=>stats.missedSamples++).finally(()=>{sampling=null})
    },3500)
    const barrier={arrived:0,earlyRelease:false}
    const results=await Promise.allSettled(people.map(p=>task(lab,p,start,people,barrier)))
    clearInterval(timer)
    await sampling
    const measured=results.filter(r=>r.status==='fulfilled').map(r=>r.value)
    stats.duration=round((Date.now()-start)/1000)
    stats.completed=measured.length
    stats.downloads=measured.length*3
    if(distribute) {
      await until(async()=>{
        const {deliveries}=await catalog.list()
        stats.appDeliveries=deliveries.filter(d=>d.status==='synced'&&d.applied===1).length
        return stats.appDeliveries===count*stats.apps.length
      },'Offline applications did not synchronize',45000)
    }
    stats.intakeWindowSeconds=measured.length ? round(Math.max(...measured.map(m=>m.sent))-Math.min(...measured.map(m=>m.sent))):null
    stats.pagesWaitedTogether=peakRunning===count && barrier.arrived===count && !barrier.earlyRelease
    stats.simultaneous=measured.length===count && Math.max(...measured.map(m=>m.sent))<Math.min(...measured.map(m=>m.published))
    stats.observedTraffic=measured.filter(m=>m.receivedFrames>0).length
    stats.verifiedMarkers=measured.filter(m=>m.ownMarker).length
    stats.errors=results.flatMap((r,i)=>r.status==='rejected'?[{name:people[i].name,error:r.reason.name}]:[])
    stats.latency=Object.fromEntries(['login','queue','ready','execution','checked'].map(key=>[key,summary(measured.map(m=>m[key]))]))
    stats.stopped=(await lab.pool.query("SELECT count(*)::int AS n FROM activity WHERE kind='idle_stopped'")).rows[0].n
    stats.usage=(await lab.pool.query(`SELECT model,outcome,count(*)::int AS requests,sum(input_tokens) AS input,
      sum(cached_tokens) AS cached,sum(output_tokens) AS output,sum(input_tokens+cached_tokens+output_tokens) AS tokens
      FROM model_usage GROUP BY model,outcome`)).rows
    console.log(JSON.stringify(stats))
    await writeFile(path+'.json',JSON.stringify({...stats,measured},null,2))
    const failure=results.find(r=>r.status==='rejected')
    if(failure) throw failure.reason
    assert.equal(stats.completed,count)
    if (count===peakRunning+1) {
      assert.equal(stats.peakReady,peakRunning)
      assert(stats.queuedAtCapacity)
    }
    assert(stats.peakReady<=peakRunning && stats.peakStarting<=3 && stats.peakMiB>0 && stats.stopped>=count-peakRunning)
  } finally {clearInterval(timer);await sampling;await browser.close()}
},{beforeUp:live?reserveRelayPort:undefined})
