// Management console acceptance, isolated on a throwaway database and Docker
// project. Exercise the actual browser, model relay, activation and login.
import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { archive } from '../../apps/platform/src/files.mjs'
import { digest,token } from '../../apps/platform/src/shared.mjs'
import { reserveRelayPort } from '../../apps/scheduler/src/model-relay.mjs'
import { beginUsage,finishUsage,monthStart } from '../../apps/scheduler/src/usage.mjs'
import { providerList } from '../../apps/scheduler/src/providers.mjs'
import { code,post,spaceCookie,observeDisconnect } from './platform-access.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'
import { mock } from './model-service.mjs'

const output='output/playwright/console'
await mkdir(output,{recursive:true})
await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const service=await mock('模拟报表',true)
  try {
    const user=await employee(browser,lab,'report-01')
    const file=await issueAdminFile(cfg,pool)
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.name))
    page.setDefaultTimeout(15000)
    await page.goto(pathToFileURL(file).href)
    await page.getByRole('link',{name:'进入管理后台'}).click()
    const button=(name,item=page)=>item.getByRole('button',{name,exact:true})
    const click=(name,item)=>button(name,item).click()
    const dialog=page.getByRole('dialog')
    const formInput=label=>dialog.getByLabel(label,{exact:true})
    const line=login=>page.locator('#rows tr').filter({hasText:login})
    const wait=async(path,fn,status=200,timeout=30000)=>{
      const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/'+path),{timeout}),fn()])
      assert.equal(response.status(),status,path)
      return response
    }
    const saved=async(label,timeout)=>{
      await wait('overview',()=>click(label,dialog),200,timeout)
      await dialog.waitFor({state:'hidden'})
    }
    const snap=name=>page.screenshot({path:output+'/'+name+'.png',fullPage:true,animations:'disabled'})
    const csv=async()=>{
      const [download]=await Promise.all([page.waitForEvent('download'),click('导出 CSV')])
      return (await readFile(await download.path(),'utf8')).trim().split('\r\n')
    }
    await line(user.name).waitFor()
    const origin=new URL(page.url()).origin
    const adminPassword=token()
    await click('设置管理员账号')
    await formInput('管理员账号').fill('operator')
    await formInput('新密码').fill(adminPassword)
    await formInput('确认新密码').fill(adminPassword)
    await wait('admin-account',()=>click('保存并重新登录',dialog))
    await page.locator('#how').waitFor()
    await page.locator('#how [name=login]').fill('operator')
    await page.locator('#how [name=password]').fill(adminPassword)
    await wait('overview',()=>click('登录管理后台'))
    await line(user.name).waitFor()
    assert(await page.locator('#setup').isHidden())
    const request=(path,body)=>page.evaluate(async({path,body})=>{
      const r=await fetch('/api/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
      return {status:r.status,result:await r.json()}
    },{path,body})
    const outsider=await user.context.newPage()
    await outsider.goto(origin)
    await outsider.locator('#how').waitFor()
    for(const path of ['admin-account','people','groups','mcp','provider','report','maintenance','model']) {
      const status=await outsider.evaluate(async path=>(await fetch('/api/'+path,{
        method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,path)
      assert.equal(status,401,path)
    }
    await outsider.close()
    const text='员工账号,部门\nreport-01,财务部\nreport-02,销售部\nREPORT-02,综合部\n??,无效\nreport-03,销售部'
    await click('批量导入')
    await formInput('员工账号和部门').fill(text)
    const preview=await (await wait('people',()=>click('预览名单',dialog))).json()
    assert.equal(preview.count,2)
    await dialog.getByText('文件内账号重复',{exact:true}).waitFor()
    await dialog.getByText('账号已存在',{exact:true}).waitFor()
    await dialog.getByText('账号格式无效',{exact:true}).waitFor()
    await snap('import')
    await click('确认邀请 2 人',dialog)
    const invitation=new URLSearchParams(new URL(await formInput('report-02 · 销售部').inputValue()).hash.slice(1)).get('activate')
    await saved('完成')
    assert.equal((await request('people',{action:'import',text,proof:preview.proof})).status,409)
    assert.equal((await request('people',{action:'import',text})).result.count,0)
    assert.equal((await pool.query('SELECT login FROM invitations')).rowCount,2)
    await click('部门管理')
    await dialog.getByLabel('选择部门').selectOption({label:'销售部'})
    await formInput('部门名称').fill('销售一部')
    await click('预览影响',dialog)
    await dialog.getByText(/涉及 2 个账号或邀请/).waitFor()
    await saved('确认保存')
    const activating=await browser.newContext({baseURL:cfg.origin})
    const signup=()=>post(activating,cfg.origin,'/platform/activate',{invitation,password:token()})
    assert.equal((await signup()).status(),200)
    assert.equal((await signup()).status(),400)
    await wait('overview',()=>click('刷新'))
    await line('report-02').getByText('销售一部',{exact:true}).waitFor()
    await line('report-03').getByText('销售一部',{exact:true}).waitFor()
    // Directly creating another invite must not inherit a department. An
    // explicit resend preserves only the exact still-visible assignment.
    assert.equal((await request('invite',{login:'report-03'})).status,409)
    await click('重新邀请',line('report-03'))
    await dialog.getByText(/保留部门「销售一部」/).waitFor()
    await click('生成启用链接',dialog)
    await dialog.getByLabel('启用链接').waitFor()
    await click('关闭',dialog)
    const invite3=async()=>(await pool.query("SELECT department,expires_at FROM invitations WHERE login='report-03'")).rows[0]
    const before=await invite3()
    assert.equal(before.department,'销售一部')
    const expired={login:'report-03',previous:before}
    await pool.query("UPDATE invitations SET expires_at=now()-interval '1 second' WHERE login='report-03'")
    assert.equal((await request('invite',expired)).status,409)
    assert.equal((await request('invite',{login:'report-03'})).status,200)
    assert.equal((await invite3()).department,null)
    const issued=(await request('report',{type:'audit',kind:'invitation_issued',login:'report-02'})).result
    assert.equal(issued.rows[0].login,'report-02')
    assert.equal(issued.rows[0].source,'销售部')
    const activated=(await request('report',{type:'audit',kind:'activated',login:'report-02'})).result
    assert.equal(activated.rows[0].source,'销售一部')
    assert(activated.rows[0].employeeAction)
    await page.locator('#metrics button').filter({hasText:'员工账号'}).click()
    await page.getByText('共 2 人',{exact:true}).waitFor()
    assert.equal(await line('report-03').count(),0)
    await click('首页')
    await page.locator('#metrics button').filter({hasText:'运行中工作区'}).click()
    await page.getByText('共 1 人',{exact:true}).waitFor()
    await line(user.name).waitFor()
    await click('首页')
    await click('等待启动 0')
    await page.getByText('共 0 人',{exact:true}).waitFor()
    // Give the second real employee a single queued slot. Distinguish a
    // failed archive from a clean idle workspace and drill into both counts.
    const archiving=enabled=>pool.query(`UPDATE workspaces SET archive_error=$1
      WHERE owner_id=(SELECT id FROM employees WHERE login='report-02')`,[enabled])
    await archiving(true)
    await click('首页')
    await wait('overview',()=>click('刷新'))
    await click('工作区或归档异常 1')
    await line('report-02').getByText('归档异常').waitFor()
    assert.equal(await page.locator('#rows tr').count(),1)
    await archiving(false)
    const {rows:[policy]}=await pool.query('SELECT * FROM runtime_policy')
    assert.equal((await request('policy',{...policy,max_running:1,max_starting:1})).status,200)
    assert.equal((await post(activating,cfg.origin,'/platform/workspace/ensure')).status(),202)
    await until(async()=>(await row('report-02')).state==='queued','No queued employee')
    await click('首页')
    await wait('overview',()=>click('刷新'))
    await click('等待启动 1')
    await line('report-02').getByText('等待中').waitFor()
    assert.equal(await page.locator('#rows tr').count(),1)
    assert.equal((await request('policy',policy)).status,200)
    await until(async()=>(await row('report-02')).state==='ready','Restoring capacity did not release the queue',55000)
    await click('首页')
    await wait('overview',()=>click('刷新'))
    await page.locator('#metrics button').filter({hasText:'运行中工作区'}).click()
    await page.getByText('共 2 人',{exact:true}).waitFor()
    assert.equal((await row(user.name)).state,'ready')
    console.log('Archive problem, one real queued workspace, capacity restoration and ready totals passed')
    console.log('Bulk import, replays, department rename before activation, employee access and home drilldowns passed')

    await click('模型供应商')
    await click('添加供应商')
    assert.equal(await dialog.getByText(/单价|人民币/).count(),0)
    const profile=service.profile
    await formInput('接口根地址').fill(profile.endpoint)
    await formInput('服务端密钥').fill(profile.key)
    const discover=async()=>{
      const response=await wait('provider',()=>click('获取可用模型',dialog))
      assert.deepEqual(await response.json(),{models:profile.models})
    }
    await discover()
    await formInput('模型标识').click()
    await dialog.getByRole('listbox').getByRole('option').click()
    await formInput('供应商名称').fill(profile.label)
    await wait('provider',()=>click('测试连接',dialog))
    await dialog.getByText(/默认模型连接正常/).waitFor()
    assert.equal((await providerList(pool)).length,0)
    await saved('测试并保存')
    await click('编辑')
    assert.equal(await formInput('服务端密钥').inputValue(),'')
    await discover()
    assert.equal(await formInput('服务端密钥').inputValue(),'')
    await formInput('服务端密钥').fill(token())
    await dialog.getByText(/请重新获取模型/).waitFor()
    await wait('provider',()=>click('测试并保存',dialog),502)
    await dialog.getByText(/原配置保持不变/).waitFor()
    await click('取消',dialog)
    const [provider]=await providerList(pool)
    assert.equal(provider.revision,1)
    const overview=await page.evaluate(async()=>(await (await fetch('/api/overview')).text()))
    assert(!overview.includes(profile.key))
    await snap('providers')
    await click('员工')
    await click('模型授权',line(user.name))
    await dialog.getByLabel('宿主凭据来源').selectOption('managed')
    await dialog.getByLabel('月报助手 · same-id').check()
    assert(!await dialog.getByLabel(/立即重启个人容器/).isVisible())
    const ready=await row(user.name)
    await until(async()=>{const r=await row(user.name);return r.pulse_at&&!r.runtime_busy},'Missing metrics',30000)
    await saved('确认变更',145000)
    const current=await row(user.name)
    assert.equal(current.generation,ready.generation)
    const workspace=await user.open()
    await workspace.locator('[data-composer-input]:visible').click()
    await workspace.keyboard.insertText('使用合成数据核实结果。')
    await click('发送消息',workspace)
    const answer=page=>page.getByText('模拟报表 已核实 34。',{exact:true}).first().waitFor({timeout:30000})
    await answer(workspace)
    assert(service.state.completed>0)
    const id=await archive(pool,current,{kind:'result',name:'合成报表.csv',source:'history:1:0',batch:'history:1',
      size:1,sha256:digest(Buffer.from('34'))},Buffer.from('34'))
    const spaceOrigin=new URL(workspace.url()).origin
    const cookie=await spaceCookie({...user,origin:spaceOrigin})
    const disconnected=await observeDisconnect(cfg,spaceOrigin,cookie)
    const handoff=await (await post(user.context,cfg.origin,'/platform/workspace/open')).json()
    const password=token()
    await click('重置密码',line(user.name))
    await formInput('新密码').fill(password)
    await formInput('再次输入密码').fill(password)
    // Serialize the password reset and redeem behind the same session.
    // The worker holding the lock must never need the other worker's ticket.
    const blocker=await pool.connect()
    const waiting=async pattern=>until(async()=>(await pool.query(`SELECT 1 FROM pg_stat_activity WHERE
      datname=current_database() AND wait_event_type='Lock' AND query LIKE $1`,[pattern])).rowCount,
      'The login transition was not waiting on the expected lock',10000)
    try {
      await blocker.query('BEGIN')
      await blocker.query('SELECT id FROM login_sessions WHERE owner_id=$1 AND revoked_at IS NULL FOR UPDATE',[current.owner_id])
      const reset=saved('确认重置')
      await waiting('UPDATE login_sessions SET revoked_at=%')
      assert(await dialog.locator('#fields').evaluate(e=>e.inert))
      await page.keyboard.press('Escape')
      assert(await dialog.isVisible())
      assert(await button('取消',dialog).isDisabled())
      const enter=code(cfg,spaceOrigin,'/platform/enter',{ticket:handoff.ticket,from:cfg.origin})
      await waiting('%FOR UPDATE OF s,w%')
      await blocker.query('COMMIT')
      await reset
      assert.equal(await enter,401)
    } finally {
      await blocker.query('ROLLBACK').catch(()=>{})
      blocker.release()
    }
    await disconnected()
    assert.equal(await code(cfg,spaceOrigin,'/api/auth/me',{cookie}),401)
    assert.equal(await code(cfg,spaceOrigin,'/platform/enter',{ticket:handoff.ticket,from:cfg.origin}),401)
    assert.equal((await post(user.context,cfg.origin,'/platform/workspace/ensure')).status(),401)
    await workspace.close()
    const login=password=>post(user.context,cfg.origin,'/platform/login',{username:user.name,password})
    assert.equal((await login(user.password)).status(),401)
    assert.equal((await login(password)).status(),200)
    const again=await user.open()
    // Depending on the browser's last navigation position, native DSH may
    // open a new draft. Reopen the existing chat from its generated title.
    if(!await again.getByText('模拟报表 已核实 34。',{exact:true}).first().isVisible()){
      await again.getByText(/模拟供应商测试|使用合成数据核实结果/).first().click()
    }
    await answer(again)
    assert.equal(await again.evaluate(async id=>await (await fetch('/platform/files/'+id)).text(),id),'34')
    const same=await row(user.name)
    for(const prop of ['id','container_id','volume_id','generation'])assert.equal(same[prop],current[prop])
    await again.close()
    console.log('Browser provider configuration, failed rotation, real DSH turn, password reset, mux closure, file and history passed')

    // Each completed request counts once. Missing usage stays unknown and
    // simultaneous requests are independent of the size of the context.
    const subject={workspace:same.id,owner:same.owner_id,generation:same.generation,provider,profile:provider.models[0]}
    const begin=()=>beginUsage(pool,subject,{model:profile.defaultModel,max_completion_tokens:1000})
    const pause=async paused=>assert.equal((await request('model-scope',{
      login:user.name,models:'all',paused,previous:{models:'all',paused:!paused}
    })).status,200)
    assert.equal((await request('budget',{login:user.name,models:'all',monthlyFen:25})).status,404)
    await pause(true)
    // Outdated or missing state must not clear another operator's pause.
    const change={login:user.name,models:'flash',paused:false}
    assert.equal((await request('model-scope',change)).status,409)
    assert.equal((await request('model-scope',{...change,previous:{models:'all',paused:false}})).status,409)
    assert.equal((await begin()).denied,403)
    await pause(false)
    const [a,b,c]=await Promise.all([begin(),begin(),begin()])
    assert(a.id&&b.id&&c.id)
    await finishUsage(pool,a,200)
    await finishUsage(pool,a,200,{input:1,cached:0,output:1})
    await finishUsage(pool,b,200,{input:30,cached:8,output:2})
    await finishUsage(pool,b,200,{input:30,cached:8,output:2})
    await finishUsage(pool,c,200,{input:5,cached:10,output:15})
    const unknown=await pool.query('SELECT input_tokens,cached_tokens,output_tokens,outcome FROM model_usage WHERE id=$1',[a.id])
    assert.deepEqual(unknown.rows[0],{input_tokens:0,cached_tokens:0,output_tokens:0,outcome:'incomplete'})
    const usageFilter={type:'usage',login:user.name,provider:provider.id,model:profile.defaultModel}
    const dates=await pool.query(`SELECT (`+monthStart+` AT TIME ZONE 'Asia/Shanghai')::date::text AS first,
      ((`+monthStart+` AT TIME ZONE 'Asia/Shanghai')::date-1)::text AS prior`)
    const {first,prior}=dates.rows[0]
    await pool.query(`INSERT INTO model_usage(owner_id,workspace_id,generation,model,provider_id,provider_name,
      input_tokens,output_tokens,outcome,started_at) VALUES($1,$2,$3,$4,$5,$6,111,22,'success',`+monthStart+`-interval '1 second')`,
      [same.owner_id,same.id,same.generation,profile.defaultModel,provider.id,profile.label])
    await pool.query(`INSERT INTO model_usage(owner_id,workspace_id,generation,model,provider_id,provider_name,
      input_tokens,output_tokens,outcome,started_at) VALUES($1,$2,$3,$4,gen_random_uuid(),$5,10000,250,'success',`+monthStart+`-interval '1 second')`,
      [same.owner_id,same.id,same.generation,profile.defaultModel,profile.label])
    const old=(await request('report',{...usageFilter,from:prior,to:prior})).result
    assert.equal(old.options.filter(o=>o.name===profile.label).length,2)
    assert.equal(old.summary.count,1)
    assert.equal(Number(old.summary.tokens),133)
    const settled=(await request('report',{...usageFilter,from:first})).result
    assert.equal(settled.summary.limited,1)
    assert.equal(settled.summary.incomplete,1)
    assert.equal(settled.rows.find(r=>r.id===b.id).tokens,40)
    assert(!/"(estimate|reserved|pricing|held|amount|prices|monthlyFen)":/.test(JSON.stringify(settled)))
    assert.equal((await request('report',{...usageFilter,from:first,to:prior})).status,400)
    assert.equal((await request('report',{...usageFilter,from:'2026-02-31'})).status,400)
    await click('首页')
    const summary=await (await wait('overview',()=>click('刷新'))).json()
    const one=summary.employees.find(r=>r.login===user.name)
    assert.equal(one.tokens,Number(settled.summary.tokens))
    assert.equal(one.tokens,one.input+one.output+one.cached)
    for(const key of ['input','output','cached'])assert.equal(one[key],Number(settled.summary[key]))
    assert(!/"(estimate|reserved|pricing|held|amount|prices|monthlyFen)":/.test(JSON.stringify(summary)))
    assert(!/费用|预算|单价|¥/.test(await page.locator('main').innerText()))
    await snap('home-tokens')
    await click('模型用量')
    await page.getByText('本月用量',{exact:true}).waitFor()
    await snap('models-tokens')
    assert.equal(one.requests+one.limited,settled.summary.count)
    await wait('report',()=>page.locator('#metrics button').filter({hasText:'本月 Token'}).click())
    await page.locator('.ledger-summary').filter({hasText:'共 '+settled.summary.count+' 条'}).waitFor()
    await page.getByText('用量缺失',{exact:true}).first().waitFor()
    await page.locator('.ledger-table tr').filter({hasText:'成功'}).first().getByRole('button',{name:'详情'}).click()
    await dialog.getByText(/缓存命中.+输出.+Token/).waitFor()
    await click('关闭',dialog)
    await dialog.waitFor({state:'hidden'})
    const filters=page.locator('.report-filters')
    const labels=await filters.getByLabel('供应商').locator('option').allTextContents()
    assert.equal(new Set(labels.filter(text=>text.includes(profile.label))).size,2)
    await filters.getByLabel('供应商').selectOption(provider.id)
    await filters.getByLabel('员工账号').selectOption(user.name)
    await filters.getByLabel('模型标识').fill(profile.defaultModel)
    assert(await button('导出 CSV').isDisabled())
    await wait('report',()=>click('查询'))
    await button('导出 CSV').waitFor()
    const usageRows=await csv()
    assert.equal(usageRows.length,settled.summary.count+1)
    assert(usageRows.slice(1).every(r=>r.includes('模拟报表')&&r.includes(provider.id)&&r.includes('same-id')))
    assert(!/单价|费用|计价|预留|估算|人民币|CNY|金额|预算|¥/.test(usageRows.join('')))
    const values=usageRows.slice(1).map(line=>line.split(',').map(val=>val.slice(1,-1)))
    assert.deepEqual(values.find(v=>v.at(-1)===b.id).slice(6,10),['30','8','2','40'])
    assert.deepEqual(values.find(v=>v.at(-1)===a.id).slice(6,10),['','','',''])
    for(const [index,key] of ['input','cached','output','tokens'].entries()){
      assert.equal(values.reduce((acc,line)=>acc+Number(line[index+6]),0),one[key])
    }
    await page.locator('.ledger-summary').filter({hasText:'用量缺失 1 条'}).waitFor()
    await snap('tokens')
    await page.setViewportSize({width:390,height:844})
    assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
    await page.setViewportSize({width:1440,height:900})
    console.log('Concurrent requests, idempotent token totals, scoped access, month boundary and token export passed')

    // Audit a repeatable, multi-batch export, including safe CSV handling.
    // The direct model assignment above contributes one audited grant.
    const sensitive='sk-'+token()
    await pool.query(`INSERT INTO activity(kind,owner_id,actor,resource,source,outcome)
      SELECT 'resource_granted',$1,'admin',CASE i WHEN 2 THEN '=1+1' WHEN 3 THEN $2 ELSE 'dataset/report@'||i END,
      'group/demo','success' FROM generate_series(1,506) AS i`,[same.owner_id,sensitive])
    await wait('report',()=>click('操作记录'))
    await filters.getByLabel('操作类型').selectOption('resource_granted')
    await filters.getByLabel('员工账号').selectOption(user.name)
    await filters.getByLabel('开始日期').fill(first)
    const report=await wait('report',()=>click('查询'))
    const query=report.request().postDataJSON()
    assert.equal(query.kind,'resource_granted')
    assert.equal(query.login,user.name)
    assert.equal(query.from,first)
    assert.equal((await report.json()).summary.count,507)
    await page.locator('.ledger-summary').filter({hasText:'共 507 条记录'}).waitFor({timeout:5000}).catch(async error=>{
      await snap('report-error')
      throw error
    })
    await wait('report',()=>click('下一页'))
    await page.getByText('第 2 / 21 页').waitFor()
    await snap('records')
    const records=await csv()
    assert.equal(records.length,508)
    assert.equal(new Set(records.slice(1).map(r=>r.split(',').at(-1))).size,507)
    assert(records.slice(1).every(r=>r.includes('resource_granted')&&r.includes(user.name)))
    assert.equal(records.filter(r=>r.includes('group/demo')).length,506)
    assert.equal(records.filter(r=>r.includes('个人直授')&&r.includes('model/')&&r.includes('same-id')).length,1)
    assert(records.some(r=>r.includes('已隐藏')))
    assert(records.some(r=>r.includes("'=1+1")))
    for(const secret of [profile.key,password,user.password,invitation,sensitive])
      assert(!records.join('').includes(secret))
    const all=(await pool.query('SELECT kind,resource,source,actor,outcome FROM activity')).rows
    assert(all.some(a=>a.kind==='password_reset'&&a.actor==='admin'))
    for(const secret of [profile.key,password,user.password,invitation])assert(!JSON.stringify(all).includes(secret))
    await page.setViewportSize({width:390,height:844})
    await page.emulateMedia({colorScheme:'dark'})
    await snap('records-mobile')
    assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
    assert(await page.locator('nav [aria-current]').evaluate(item=>{
      const box=item.getBoundingClientRect(),parent=item.parentElement.getBoundingClientRect()
      return box.left>=parent.left-1&&box.right<=parent.right+1
    }))
    // A slow previous export must not download data after the operator
    // changes filters. Keep an expired invite selectable on refresh.
    await page.setViewportSize({width:1440,height:900})
    let submitted,release
    const expected=new Promise(resolve=>{submitted=resolve})
    const hold=new Promise(resolve=>{release=resolve})
    let finish
    const completed=new Promise(resolve=>{finish=resolve})
    await page.route('**/api/report',async route=>{
        if(!route.request().postDataJSON().export)return route.continue()
        submitted()
        await hold
        await route.fulfill({contentType:'text/csv',body:'stale'})
        finish()
    })
    let late=false
    page.once('download',()=>{late=true})
    await click('导出 CSV')
    await expected
    await filters.getByLabel('操作类型').selectOption('invitation_issued')
    await filters.getByLabel('员工账号').selectOption('report-03')
    await wait('report',()=>click('查询'))
    release()
    await completed
    await page.unroute('**/api/report')
    await pool.query("UPDATE invitations SET expires_at=now()-interval '1 minute' WHERE login='report-03'")
    const after=await wait('report',()=>click('刷新'))
    assert.equal(after.request().postDataJSON().login,'report-03')
    assert((await after.json()).rows.every(r=>r.login==='report-03'))
    assert.equal(await filters.getByLabel('员工账号').inputValue(),'report-03')
    assert.equal(late,false)
    await employee(browser,lab,'admin',{start:false})
    await employee(browser,lab,'system',{start:false})
    for(const login of ['admin','system']) {
      const {result}=await request('report',{type:'audit',login,kind:'login'})
      assert(result.rows.length&&result.rows.every(r=>r.actor===login&&r.employeeAction))
    }
    console.log('Obsolete export suppressed, expired invitation kept in filter, employee and operator names distinguished')
    assert.deepEqual(errors,[])
    console.log('Filtered audit page 2 of 21, unique CSV rows 507, redaction, formula guard and narrow navigation passed')
  } finally {
    service.server.close()
    service.server.closeAllConnections()
    await browser.close()
  }
},{beforeUp:reserveRelayPort})
