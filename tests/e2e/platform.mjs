import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { invite, inviteFile, stopStack, up, workerLive } from '../../apps/scheduler/src/cli.mjs'
import { compose, database, docker } from '../../apps/scheduler/src/deployment.mjs'
import { inspect, resources, verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { until, withLab } from './platform-lab.mjs'
import { prepareOffice, exerciseOffice, checkOfficeCards, checkSaved, checkTools } from './platform-office.mjs'
import { code, checkBoundaries, disableActive, observeDisconnect, post, spaceCookie } from './platform-access.mjs'

const output = 'output/playwright/platform/'
const secret = () => randomBytes(24).toString('hex')
mkdirSync(output,{recursive:true})

async function observe(context, name) {
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const traffic = {mux:0,closed:0,requests:new Set(),failures:new Set(),frames:[]}
  page.on('websocket', ws => {
    const path = new URL(ws.url()).pathname
    if (path === '/api/remote.mux') {
      traffic.mux++
      ws.on('close',()=>traffic.closed++)
      ws.on('framereceived',frame => traffic.frames.push(frame.payload.toString()))
    }
  })
  page.on('response',response => {
    const path = new URL(response.url()).pathname
    traffic.requests.add(path)
    if (response.status() >= 400) traffic.failures.add(response.status() + ' ' + path)
  })
  page.on('pageerror',error => console.log('Browser script error',error.name))
  return {page,context,name,traffic}
}

const screenshot = (page,name) => page.screenshot({path:output + name + '.png',fullPage:true})

async function checkPasswordSpacing(page) {
  const input = page.locator('#password')
  const toggle = page.locator('#togglePw')
  await input.fill('W'.repeat(100))
  await toggle.waitFor()
  for (const type of ['password','text']) {
    if (type === 'text') await toggle.click()
    assert.equal(await input.getAttribute('type'),type)
    const layout = await input.evaluate(field => ({
      padding:getComputedStyle(field).paddingRight,
      overflow:field.scrollWidth > field.clientWidth
    }))
    assert.deepEqual(layout,{padding:'34px',overflow:true},type+' at '+page.viewportSize().width+'px')
  }
  await input.fill('')
  assert.equal(await input.getAttribute('type'),'password')
}

async function signIn(person,origin,password) {
  await person.page.goto(origin+'/login')
  await person.page.fill('#username',person.name)
  await person.page.fill('#password',password)
  await person.page.click('#submit')
  await opened(person)
}

async function opened(person) {
  const {page,traffic,name} = person
  const received = traffic.frames.length
  try {
    await until(async () => {
      const url = new URL(page.url())
      if (/^w-[a-f0-9-]+\.localhost$/.test(url.hostname) && url.pathname === '/') return true
      const failure = await page.locator('#retry:visible').count()
      if (failure) throw new Error(await page.locator('#progress').textContent())
      if (await page.locator('#error:not(:empty)').count()) throw new Error(await page.locator('#error').textContent())
    }, 'Timed out opening employee workspace',100000)
    await page.locator('[data-workthink-name]').first().waitFor({timeout:15000})
    for (const title of ['预览版说明','开始使用']) {
      const box = page.getByRole('dialog', {name:title})
      const button = box.getByRole('button', {name:title === '开始使用' ? '关闭' : '继续', exact:true})
      if (await button.waitFor({timeout:1600}).then(()=>true,()=>false)) await button.click()
    }
    await until(()=>traffic.frames.length > received || (traffic.frames.length && traffic.closed < traffic.mux),
      'Missing remote.mux data',10000)
    console.log(name,'opened native workbench. Mux channels',traffic.mux)
    person.origin = new URL(page.url()).origin
    const user = await page.evaluate(async ()=>(await fetch('/api/auth/me')).json())
    assert.equal(user.username,name)
    assert.equal(user.isAdmin,false)
    const cookies = await person.context.cookies()
    assert(!cookies.some(c => c.name === 'dsh_session'))
    assert(cookies.filter(c=>c.name.startsWith('wt_')).every(c=>c.httpOnly && c.sameSite === 'Strict'))
  } catch (error) {
    console.log(name,'failed at',new URL(page.url()).pathname,'HTTP errors', [...traffic.failures])
    await screenshot(page,name+'-error').catch(()=>{})
    throw error
  }
}

async function scenario({cfg,pool,row}) {
  const browser = await chromium.launch({channel:process.env.WORKTHINK_BROWSER || 'chrome',headless:true})
  const origin = cfg.origin
  try {
    const context = () => browser.newContext({baseURL:origin,locale:'zh-CN',viewport:{width:1440,height:900}})
    const a = await observe(await context(),'pilot-a')
    const b = await observe(await context(),'pilot-b')
    const file = await inviteFile(cfg,pool,a.name)
    const second = await invite(pool,b.name)
    const passA = secret(), passB = secret()
    await a.page.goto('/login')
    assert.equal(await a.page.title(),'登录 · WorkThink')
    await screenshot(a.page,'login')
    await checkPasswordSpacing(a.page)
    await a.page.setViewportSize({width:375,height:760})
    // The submit button canvas resizes asynchronously after the viewport changes.
    await a.page.waitForFunction(()=>document.body.scrollWidth === innerWidth)
    await screenshot(a.page,'login-small')
    await checkPasswordSpacing(a.page)
    await a.page.setViewportSize({width:1440,height:900})
    await a.page.goto(pathToFileURL(file).href)
    const start = a.page.getByRole('link',{name:'设置密码并进入个人工作区'})
    const first = new URLSearchParams(new URL(await start.getAttribute('href')).hash.slice(1)).get('activate')
    await start.click()
    assert.equal(await a.page.inputValue('#username'),a.name)
    assert.equal(new URL(a.page.url()).hash,'')
    await a.page.fill('#password',passA)
    await a.page.fill('#confirm',passA)
    await a.page.click('#submit')
    await a.page.locator('#loading').waitFor({timeout:5000})
    await screenshot(a.page,'starting')
    const create = await post(b.context,origin,'/platform/activate',{invitation:second,password:passB})
    assert.equal(create.status(),200)
    assert.equal((await row(b.name)).state,'new')
    const ensure = () => post(b.context,origin,'/platform/workspace/ensure')
    const starts = await Promise.all(Array.from({length:6},ensure))
    const ops = await Promise.all(starts.map(r=>r.json()))
    assert(ops.every(r=>r.generation === 1 && r.operationId && r.operationId === ops[0].operationId))
    await b.page.goto('/')
    await Promise.all([opened(a),opened(b)])
    assert.deepEqual([...a.traffic.failures,...b.traffic.failures],[])
    assert.notEqual(a.origin,b.origin)
    await screenshot(a.page,'workbench')
    for (const person of [a,b]) {
      const record = await row(person.name)
      assert.equal(record.state,'ready')
      const spec = resources(cfg.project,record,cfg.relayBridge)
      const container = await inspect('container',spec.name)
      verifyContainer(container,spec)
      assert.equal(await docker(['port',container.Id]),'')
      assert.equal(container.Id,record.container_id)
    }
    console.log('Two different employee routes and homes, coalesced concurrent starts, no employee port published')
    await checkBoundaries(cfg,a,b)
    const originalWorker = (await pool.query('SELECT instance FROM scheduler_state')).rows[0].instance
    await up(cfg,false)
    assert.equal((await pool.query('SELECT instance FROM scheduler_state')).rows[0].instance,originalWorker)
    assert.equal((await row(a.name)).generation,1)
    assert.equal((await post(b.context,origin,'/platform/activate',{invitation:first,password:passB})).status(),400)
    const a1 = await row(a.name), b1 = await row(b.name)
    await until(async()=>(await row(a.name)).pulse_at,'No active DSH telemetry',18000)
    const oldCookie = await spaceCookie(a)
    await prepareOffice(a1.container_id)
    await docker(['stop','--time','10',a1.container_id])
    await until(async ()=>(await row(a.name)).state === 'stopped','Container stop was not detected')
    // Exercise the recovery action presented to a user on an already open tab.
    const resume=a.page.getByRole('button',{name:'重新进入工作区',exact:true})
    await resume.waitFor({timeout:18000})
    assert(await a.page.getByRole('button',{name:'退出登录',exact:true}).isVisible())
    await resume.click()
    await opened(a)
    const a2 = await row(a.name)
    assert.equal(a2.container_id,a1.container_id)
    assert.equal(a2.generation,2)
    assert.equal(await code(cfg,a.origin,'/api/auth/me',{cookie:oldCookie}),401)
    assert.equal(await code(cfg,a.origin,'/api/remote.mux',{cookie:oldCookie,ws:true}),401)
    // A deliberately interrupted request may be denied while stopped.
    // From the healthy workbench onwards, every office endpoint must work.
    a.traffic.failures.clear()
    console.log('Stopped workspace woke in place. The original login was accepted')
    try {
      const firstCard=await exerciseOffice(a,b,a2.container_id,b1.container_id,screenshot)
      assert.deepEqual([...a.traffic.failures],[])
      const snapshots=await until(async()=>{
        const result=await a.page.evaluate(async()=>(await fetch('/platform/files')).json())
        return result.files?.length>=2 && result.files
      },'Missing original or result snapshot',20000)
      const original=snapshots.find(file=>file.kind==='original')
      const result=snapshots.find(file=>file.kind==='result')
      assert.equal(original.name,'pilot-a-data.csv')
      assert.equal(result.name,'pilot-a-summary.csv')
      await a.page.getByRole('button',{name:'文件记录',exact:true}).click()
      await a.page.getByRole('dialog',{name:'文件记录'}).getByText(result.name,{exact:true}).waitFor()
      await screenshot(a.page,'history')
      await a.page.getByRole('dialog',{name:'文件记录'}).getByRole('button',{name:'关闭'}).click()
      const url='/platform/files/'+result.id
      assert.equal(await b.page.evaluate(async url=>(await fetch(url)).status,url),404)
      const partial=await a.page.evaluate(async url=>{
        const r=await fetch(url,{headers:{Range:'bytes=0-2'}})
        return [r.status,(await r.arrayBuffer()).byteLength]
      },url)
      assert.deepEqual(partial,[206,3])
      console.log('Immutable original, result, ownership and ranged browser downloads passed')
      await a.page.locator('[data-composer-input]:visible').click()
      await a.page.keyboard.insertText('验证超时恢复，并另存第二版。')
      await a.page.getByRole('button',{name:'发送消息',exact:true}).click()
      await a.page.getByText('超时后已恢复并发布第二版。',{exact:true}).first().waitFor({timeout:30000})
      const versions=await until(async()=>{
        const results=await a.page.evaluate(async()=>(await (await fetch('/platform/files')).json()).files.filter(f=>f.kind==='result'))
        return results.length===2 && results
      },'Failed to save a second version')
      assert.deepEqual(versions.map(v=>v.revision),[2,1])
      const [latest,earlier]=await a.page.evaluate(async ids=>Promise.all(ids.map(async id=>
        (await fetch('/platform/files/'+id)).text())),versions.map(v=>v.id))
      assert(latest.includes('合计已复核') && !earlier.includes('合计已复核'))
      assert.equal(await a.page.evaluate(async url=>(await fetch(url)).text(),firstCard),earlier)
      console.log('Timed-out tool retried without approval. Both published versions are independently downloadable')
      await checkOfficeCards(a.page,a2.container_id,screenshot)
      assert.deepEqual([...a.traffic.failures],[])
    } catch(error) {
      console.log('Workbench HTTP failures', [...a.traffic.failures])
      await screenshot(a.page,'office-error')
      throw error
    }

    // Simulate loss of just the disposable container. Keep the volume, then
    // check ownership, tools, chat and the actual edited file after recovery.
    const container = await inspect('container',a2.container_id)
    verifyContainer(container,resources(cfg.project,a2,cfg.relayBridge))
    await docker(['stop','--time','10',container.Id])
    await docker(['rm',container.Id])
    await until(async ()=>(await row(a.name)).state==='stopped','Container removal was not detected')
    await a.page.goto(origin)
    await opened(a)
    const a3 = await row(a.name)
    assert.notEqual(a3.container_id,a2.container_id)
    assert.equal(a3.volume_id,a2.volume_id)
    assert.equal(a3.generation,3)
    assert(await checkSaved(a3.container_id))
    await checkTools(a3.container_id,b1.container_id)
    await a.page.getByText('汇总已完成，合计为 87。',{exact:true}).first().waitFor()
    console.log('Replacement recovered the original DOCX, chat history, Python module and CLI from the same volume')
    await disableActive({cfg,pool,row},a,b,passB)
    const previous = await spaceCookie(a)
    const disconnected = await observeDisconnect(cfg,a.origin,previous)
    // The platform account is distinct from DSH's optional DeepSeek login.
    assert.equal(await a.page.getByRole('button',{name:'账号菜单',exact:true}).count(),0)
    assert.equal(await a.page.getByRole('button',{name:'退出登录',exact:true}).count(),0)
    await a.page.getByRole('button',{name:'设置',exact:true}).click()
    const settings=a.page.getByRole('dialog',{name:'设置',exact:true})
    await settings.getByRole('button',{name:'账户',exact:true}).click()
    await settings.getByText(a.name,{exact:true}).waitFor()
    await settings.getByRole('button',{name:'退出登录',exact:true}).click()
    await a.page.waitForURL(origin + '/login')
    assert.equal(await code(cfg,a.origin,'/api/auth/me',{cookie:previous}),401)
    await disconnected()
    assert.equal((await a.context.request.get('/platform/workspace')).status(),401)
    const switched = await observe(a.context,b.name)
    await signIn(switched,origin,passB)
    assert.equal(switched.origin,b.origin)
    assert(!await switched.page.getByText('汇总已完成，合计为 87。',{exact:true}).count())
    assert(!switched.traffic.frames.some(text=>/pilot-a|WT_TOTAL/.test(text)))
    console.log('One browser signed out and changed employee. No previous workspace data appeared')

    // Missing registered home is simulated with an independent metadata
    // record. Do not delete or rename any existing home to exercise it.
    const c = await observe(await context(),'pilot-missing')
    const activation = await invite(pool,c.name)
    assert.equal((await post(c.context,origin,'/platform/activate',{invitation:activation,password:secret()})).status(),200)
    const missing = await row(c.name)
    await pool.query(`UPDATE workspaces SET volume_registered=true,provisioned=true,generation=1,state='stopped'
      WHERE id=$1`,[missing.id])
    await c.page.goto(origin)
    await c.page.getByRole('button',{name:'重新进入',exact:true}).waitFor()
    assert.match(await c.page.locator('#progress').innerText(),/原工作区/)
    assert.equal((await row(c.name)).failure,'volume_missing')
    const missingSpec = resources(cfg.project,missing,cfg.relayBridge)
    assert.equal(await inspect('volume',missingSpec.volume),null)
    assert.equal(await inspect('container',missingSpec.name),null)
    assert.equal((await post(c.context,origin,'/platform/workspace/open')).status(),409)
    await c.context.close()
    console.log('A missing registered volume did not create an empty replacement home')

    // Restart the control plane too, not just the personal process. Docker
    // can assign a new host DB port. The harness reconnects the same way as CLI.
    await switched.context.close()
    await stopStack(cfg,pool)
    assert.equal(await workerLive(pool),false)
    await pool.end()
    await compose(cfg,['stop'])
    await up(cfg,false)
    const reopened = await observe(await context(),a.name)
    await signIn(reopened,origin,passA)
    const fresh = await database(cfg)
    try {
      assert(await workerLive(fresh))
      const after = (await fresh.query('SELECT * FROM workspaces WHERE id=$1',[a1.id])).rows[0]
      assert.equal(after.volume_id,a1.volume_id)
      assert.equal(after.state,'ready')
      assert(await checkSaved(after.container_id))
    } finally { await fresh.end() }
    console.log('Full control plane restart kept the platform login, workspace ID, volume and saved files')
  } catch (error) {
    const {rows} = await pool.query('SELECT state,failure,generation FROM workspaces').catch(()=>({rows:[]}))
    console.log('Workspace states',rows)
    console.log(readFileSync(join(cfg.state,'scheduler.log'),'utf8').slice(-500))
    throw error
  } finally { await browser.close() }
}

await withLab(scenario)
