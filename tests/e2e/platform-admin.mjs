import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { archive } from '../../apps/platform/src/files.mjs'
import { digest,token } from '../../apps/platform/src/shared.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { onlyRuntime,reclaim } from '../../apps/scheduler/src/idle.mjs'
import { RuntimeHost } from '../../apps/scheduler/src/docker.mjs'
import { beginUsage,finishUsage,setModelScope } from '../../apps/scheduler/src/usage.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'

const output='output/playwright/admin'
await mkdir(output,{recursive:true})
async function scenario(lab) {
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const host=new RuntimeHost(cfg)
  await host.initialize()
  try {
    const a=await employee(browser,lab,'analyst-01')
    const b=await employee(browser,lab,'editor-02',{start:false})
    const a1=await row(a.name)
    await until(async()=>(await row(a.name)).pulse_at,'Missing DSH status',18000)
    const processList=()=>docker(['top',a1.container_id,'-eo','pid,comm'])
    const initial=await processList()
    if(!onlyRuntime(initial)) console.log('Idle process names',initial.slice(0,200))
    assert(onlyRuntime(initial))
    const file=await issueAdminFile(cfg,pool)
    const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:900}})
    const page=await context.newPage()
    page.setDefaultTimeout(14000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.name))
    const open=async p=>{
      await p.goto(pathToFileURL(file).href)
      await p.getByRole('link',{name:'进入管理后台'}).click()
    }
    const button=name=>page.getByRole('button',{name,exact:true})
    const dialog=page.getByRole('dialog')
    const dialogButton=name=>dialog.getByRole('button',{name,exact:true})
    const line=login=>page.getByRole('row').filter({hasText:login})
    const action=(login,name)=>line(login).getByRole('button',{name,exact:true}).click()
    const snap=name=>page.screenshot({path:output+'/'+name+'.png',fullPage:true,animations:'disabled'})
    const saved=async label=>{
      await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/overview')),dialogButton(label).click()])
      await dialog.waitFor({state:'hidden'})
    }
    await open(page)
    await line(a.name).waitFor()
    const dimensions=()=>page.locator('aside').evaluate(aside=>({
      width:aside.offsetWidth,color:getComputedStyle(aside).backgroundColor,
      theme:getComputedStyle(aside).getPropertyValue('--dsw-specific-sidebar-fill').trim(),
      brand:getComputedStyle(aside.querySelector('.brand')).fontSize,
    }))
    await page.emulateMedia({colorScheme:'light'})
    const light=await dimensions()
    assert.equal(light.width,280)
    assert.equal(light.brand,'19px')
    assert(light.theme && light.color===light.theme)
    await snap('desktop')
    await button('收起侧边栏').click()
    assert.equal((await dimensions()).width,56)
    await snap('compact')
    await button('展开侧边栏').click()
    await page.emulateMedia({colorScheme:'dark'})
    await page.waitForSelector('body[data-ds-dark-theme]')
    assert.notEqual((await dimensions()).color,light.color)
    await snap('dark')
    await page.emulateMedia({colorScheme:'light'})
    await page.waitForSelector('body:not([data-ds-dark-theme])')
    const admin=new URL(page.url()).origin
    assert(!new URL(page.url()).hash)
    const denied=await b.context.newPage()
    await open(denied)
    await denied.locator('#how').waitFor()
    assert.equal(await denied.evaluate(async()=>(await fetch('/api/overview')).status),401)
    assert.deepEqual(errors,[])
    console.log('Admin ticket is single use. Employee session cannot read the admin console')
    await button('邀请员工').click()
    await dialog.getByLabel('员工账号').fill('sales-03')
    await dialogButton('生成启用链接').click()
    const link=await dialog.getByLabel('启用链接').inputValue()
    assert(link.startsWith(cfg.origin+'/#activate=') && link.endsWith('&user=sales-03'))
    await dialogButton('关闭').click()
    await line('sales-03').waitFor()
    await action(b.name,'停用')
    await saved('停用账号')
    await line(b.name).getByText('已停用',{exact:true}).waitFor()
    await page.locator('#toast').waitFor({state:'hidden'})
    await snap('employees')
    await page.setViewportSize({width:390,height:844})
    await snap('mobile')
    assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
    assert(await line(a.name).getByRole('button',{name:'模型授权'}).isVisible())
    await page.setViewportSize({width:1440,height:900})
    await action(b.name,'恢复')
    await saved('恢复账号')
    await button('模型用量').click()
    await action(a.name,'范围')
    await dialog.getByLabel('允许的模型').selectOption('flash')
    assert.equal(await dialog.getByLabel(/预算|单价/).count(),0)
    // A stale scope edit must not undo another operator's pause.
    await setModelScope(pool,a.name,'all',true)
    await dialog.getByRole('button',{name:'保存',exact:true}).click()
    await dialog.getByText(/模型范围已变化/).waitFor()
    assert.equal((await pool.query('SELECT paused FROM model_policy WHERE owner_id=$1',[a1.owner_id])).rows[0].paused,true)
    await setModelScope(pool,a.name,'all',false,{models:'all',paused:true})
    await saved('保存')
    const subject={workspace:a1.id,owner:a1.owner_id,generation:a1.generation}
    const run=model=>beginUsage(pool,subject,{model,max_tokens:1024})
    const results=await Promise.all([run('deepseek-flash'),run('deepseek-flash')])
    assert(results.every(r=>r.id))
    assert.equal((await run('deepseek-v4-pro')).denied,403)
    await finishUsage(pool,results[1],200,{input:29,cached:4,output:11})
    await finishUsage(pool,results[0],200,{input:18000,cached:15200,output:1791})
    const again=await run('deepseek-flash')
    assert(again.id)
    await finishUsage(pool,again,429)
    await writeFile(join(cfg.state,'.credentials.yaml'),'version: 1\nrefs:\n  DEEPSEEK_API_KEY: '+token()+'\n',
      {flag:'wx',mode:0o600})
    await action(a.name,'授权')
    await dialog.getByLabel('宿主凭据来源').selectOption('platform')
    await saved('确认变更')
    await line(a.name).getByText('平台专用',{exact:true}).waitFor()
    await snap('models')
    await action(a.name,'授权')
    await dialog.getByLabel('宿主凭据来源').selectOption('off')
    await saved('确认变更')
    console.log('Concurrent token records, model scopes and revocation passed')
    await button('运行资源').click()
    await button('调整资源策略').click()
    await dialog.getByLabel('工作时段空闲分钟数').fill('1')
    await dialog.getByLabel('其他时段空闲分钟数').fill('1')
    await dialog.getByLabel('每位员工的文件存档上限（MiB）').fill('1')
    await saved('保存策略')
    const policy=(await pool.query('SELECT * FROM runtime_policy')).rows[0]
    assert.equal(policy.idle_minutes,1)
    const add=(seq,index,n,data)=>{
      const batch='demo-session:'+seq
      return archive(pool,a1,{kind:'result',name:'月报.csv',source:batch+':'+index,batch,size:n,sha256:digest(data)},data)
    }
    const workspace=await a.open()
    const card=seq=>workspace.evaluate(async seq=>{
      const response=await fetch('/workthink/delivery?sessionId=demo-session&seq='+seq+'&index=0')
      return response.ok?await response.text():response.status
    },seq)
    assert.equal(await card(1),409)
    assert.equal(await card('1&path=other'),400)
    const first=Buffer.from('first version')
    const version=await add(1,0,1,first)
    assert.equal(await add(1,0,1,first),version)
    const current=await add(2,0,1,Buffer.from('new version'))
    assert.notEqual(current,version)
    await add(3,0,2,Buffer.from('partial'))
    await assert.rejects(add(3,1,2,Buffer.alloc(1024*1024)),{status:507})
    assert.equal(await card(1),'first version')
    assert.equal(await card(2),'new version')
    assert.equal(await card(3),409)
    const files=await workspace.evaluate(async()=>(await (await fetch('/platform/files')).json()).files)
    assert.deepEqual(files.map(file=>file.revision),[2,1])
    assert.equal(await workspace.evaluate(async id=>await(await fetch('/platform/files/'+id)).text(),version),'first version')
    await pool.query('DELETE FROM file_versions WHERE owner_id=$1 AND batch=$2',[a1.owner_id,'demo-session:3'])
    await snap('resources')
    console.log('Historical file version, deduplication, incomplete batch and storage limit passed')

    // Use an old activity timestamp in this temporary project. All probes,
    // the grace period and the actual Docker pause/wake are real.
    const idle=async()=>pool.query("UPDATE workspaces SET last_active_at=now()-interval '15 minutes' WHERE id=$1",[a1.id])
    const ready=()=>until(async()=>{
      const r=await row(a.name)
      return !r.runtime_busy && r.pulse_at && Date.now()-r.pulse_at<6000
    },'Telemetry not ready')
    await ready()
    await docker(['exec','-d',a1.container_id,'python','-c',
      'from pathlib import Path\nimport time\nwhile not Path("/tmp/end-probe").exists(): time.sleep(.1)'])
    await until(async()=>!onlyRuntime(await processList()),'Background probe not started')
    await idle()
    await reclaim(pool,host,policy)
    assert.equal((await row(a.name)).pending_at,null)
    await docker(['exec',a1.container_id,'touch','/tmp/end-probe'])
    await until(async()=>onlyRuntime(await processList()),'Background probe did not stop')
    await idle()
    await until(async()=>(await row(a.name)).pending_at,'Missing graceful sleep candidate')
    assert.equal(await workspace.evaluate(async()=>(await fetch('/platform/activity',{method:'POST'})).status),204)
    assert.equal((await row(a.name)).pending_at,null)
    await workspace.close()
    await idle()
    await until(async()=>{const r=await row(a.name);return r.state==='stopped'&&!r.sleep_until},
      'The idle employee environment was not reclaimed',55000)
    const a2=await a.wake()
    assert.equal(a1.container_id,a2.container_id)
    assert.equal(a1.volume_id,a2.volume_id)
    assert.equal(a2.generation,a1.generation+1)
    console.log('Background Python protected. Late activity cancelled sleep. Idle stop and in-place wake passed')
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/report')),button('操作记录').click()])
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/report')),button('刷新').click()])
    await page.getByRole('cell',{name:'空闲休眠',exact:true}).first().waitFor()
    await snap('activity')
    // Hold an already-read overview past logout, even if fetch was aborted.
    await page.evaluate(()=>{
      const original=window.fetch
      window.fetch=async(path,options)=>{
        const response=await original(path,options)
        if(path!=='/api/overview') return response
        const body=await response.json()
        window.fetch=original
        return {ok:true,status:200,json:()=>new Promise(resolve=>{window.releaseOverview=()=>resolve(body)})}
      }
      window.slowRefresh=document.getElementById('refresh').onclick()
    })
    await page.waitForFunction(()=>!!window.releaseOverview)
    await button('退出管理').click()
    await page.locator('#how').waitFor()
    await page.evaluate(async()=>{window.releaseOverview();await window.slowRefresh})
    assert(await page.locator('#app').isHidden())
    assert.equal(await page.locator('#rows tr').count(),0)
    assert.equal(await page.evaluate(async()=>(await fetch('/api/overview')).status),401)
    assert.equal(new URL(page.url()).origin,admin)
    assert.deepEqual(errors,[])
  } catch(error) {
    const result=await pool.query('SELECT state,runtime_busy,archive_pending,archive_error,pulse_at,last_active_at,pending_at FROM workspaces')
    console.log(result.rows)
    throw error
  } finally {await browser.close()}
}
await withLab(scenario)
