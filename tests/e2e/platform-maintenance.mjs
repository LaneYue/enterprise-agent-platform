// Offline two-stack drill. No operator-chosen project, credentials or data.
import assert from 'node:assert/strict'
import { mkdir,readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { strFromU8,unzipSync } from 'fflate'
import { publishTable } from '../../apps/admin/src/data.mjs'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { manageMaintenance } from '../../apps/admin/src/maintenance.mjs'
import { internalPassword } from '../../apps/platform/src/internal-login.mjs'
import { library } from '../../apps/platform/src/skills.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { invite } from '../../apps/scheduler/src/cli.mjs'
import { compose,deployment,docker } from '../../apps/scheduler/src/deployment.mjs'
import { inspect } from '../../apps/scheduler/src/docker.mjs'
import { onlyRuntime } from '../../apps/scheduler/src/idle.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { InvalidBackup,verifyBackup } from '../../apps/scheduler/src/recovery.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { code,observeDisconnect,post,spaceCookie } from './platform-access.mjs'
import { until,withLab } from './platform-lab.mjs'

const output='output/playwright/maintenance'
await mkdir(output,{recursive:true})
const button=(node,name)=>node.getByRole('button',{name,exact:true})
const click=(node,name)=>button(node,name).click()

async function deliver(lab,user) {
  const {cfg,pool,row}=lab
  const first=await row(user.name)
  await installAdapter(lab,first,'data')
  await restartConfiguredWorkspace(cfg,pool,first)
  const file=join(cfg.state,'sample.json')
  await writeFile(file,JSON.stringify({name:'regional',title:'区域回款',description:'本地恢复验收',
    fields:['流水','地区','金额'],records:[['0001','华东',162.19],['0002','华东',50.10],['0003','华北',-10.03]]}))
  await publishTable(pool,file)
  const {rows:[group]}=await pool.query("INSERT INTO user_groups(name) VALUES('汇总组') RETURNING id")
  await pool.query('INSERT INTO user_group_members(group_id,owner_id) VALUES($1,$2)',[group.id,first.owner_id])
  await pool.query("INSERT INTO resource_grants(kind,resource,revision,scope_kind,group_id) VALUES('data','regional',1,'group',$1)",[group.id])
  const page=await user.open()
  await page.locator('[data-composer-input]:visible').click()
  await page.keyboard.insertText('汇总各区域回款并交付表格。')
  await click(page,'发送消息')
  await page.getByText('已交付汇总。',{exact:true}).first().waitFor({timeout:60000})
  await page.locator('[data-presented-file]').first().waitFor()
  await page.close()
  const {rows:[result]}=await pool.query("SELECT id,bytes FROM file_versions WHERE kind='result' AND owner_id=$1",[first.owner_id])
  assert(strFromU8(unzipSync(result.bytes)['xl/worksheets/sheet1.xml']).includes('<v>202.26</v>'))
  return result
}

// Emulate a lost maintenance process just after stopping this QA gateway.
// The worker must reopen it before accepting another backup.
async function interruption({cfg,pool}) {
  const id=await compose(cfg,['ps','-q','gateway'])
  const gateway=await inspect('container',id)
  assert.equal(gateway.Id,id)
  assert.match(cfg.project,/^wt-qa[a-f0-9]{18}$/)
  assert.equal(gateway.Config.Labels['com.docker.compose.project'],cfg.project)
  assert.equal(gateway.Config.Labels['com.docker.compose.service'],'gateway')
  const db=await pool.connect()
  try {
    await db.query('SELECT pg_advisory_lock(803411)')
    const {rows:[run]}=await db.query(`INSERT INTO maintenance_runs(action,actor,phase,gateway_id)
      VALUES('backup','admin','stopping',$1) RETURNING id`,[id])
    await db.query('UPDATE scheduler_state SET maintenance_id=$1',[run.id])
    await docker(['stop','--time','10',gateway.Id])
    return run.id
  } finally {db.release(true)}
}

async function checkClone(source,id,target,user) {
  for(const key of ['dbOwner','dbWeb','adminKey','userKey']) assert(source[key]!==target.cfg[key])
  await assert.rejects(verifyBackup({...source,adminKey:target.cfg.adminKey},id),InvalidBackup)
  const owner=await target.row(user.name)
  assert(owner.dsh_login&&owner.dsh_setup===null)
  assert.throws(()=>internalPassword(source.userKey,owner))
  return owner
}

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.name))
  const dialog=page.getByRole('dialog')
  const api=async(body,expected=200)=>{
    const result=await page.evaluate(async data=>{
      const reply=await fetch('/api/maintenance',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
      return {status:reply.status,value:await reply.json()}
    },body)
    assert.equal(result.status,expected,body.action+' returned '+result.status)
    return result.value
  }
  const submit=async(action,label)=>{
    const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/maintenance')&&
      r.request().postDataJSON().action===action),click(dialog,label)])
    assert.equal(response.status(),200)
    await dialog.waitFor({state:'hidden'})
    return (await response.json()).id
  }
  const finish=async(id,phase='success',reason=null)=>{
    const run=await until(async()=>{
      const job=(await api({action:'status'})).runs.find(r=>r.id===id)
      return job?.finished_at&&job
    },'Maintenance timed out',150000)
    assert.deepEqual([run.phase,run.reason],[phase,reason],run.action+' '+run.phase+' '+run.reason)
    return run.archive_id
  }
  const due=async()=>{
    const {rows:[previous]}=await pool.query("SELECT id FROM maintenance_runs WHERE actor='system' ORDER BY created_at DESC LIMIT 1")
    await pool.query("UPDATE backup_schedule SET next_at=now()-interval '1 minute'")
    return until(async()=>{
      const run=(await api({action:'status'})).runs.find(r=>r.actor==='system')
      return run&&run.id!==previous?.id&&run.id
    },'No automatic backup')
  }
  try {
    await page.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
    await page.getByRole('link',{name:'进入管理后台'}).click()
    await click(page,'系统设置')
    await click(page,'计划备份')
    await dialog.getByLabel('自动备份').selectOption('yes')
    const time=String((new Date().getUTCHours()+14)%24).padStart(2,'0')+':30'
    await dialog.getByLabel('备份时间（北京时间）').fill(time)
    await submit('schedule','保存计划')
    await page.getByText('每天 '+time,{exact:false}).waitFor()
    await api({action:'schedule',enabled:false,time,revision:0},409)
    await api({action:'backup',confirm:'not-this-stack'},400)
    await finish(await due())
    assert(new Date((await api({action:'status'})).schedule.next_at)>new Date())
    await finish(await interruption(lab),'failed','interrupted')
    assert.equal((await fetch(cfg.origin+'/healthz')).status,200)
    const {rows:[expired]}=await pool.query(`INSERT INTO maintenance_runs(action,actor,created_at)
      VALUES('backup','admin',now()-interval '1 hour') RETURNING id`)
    await finish(expired.id,'deferred','scheduler')
    console.log('Scheduled backup, stale plan rejection and orphaned gateway recovery passed')

    const user=await employee(browser,lab,'ops-user')
    const denied=await user.context.newPage()
    await denied.goto(new URL(page.url()).origin)
    assert.equal(await denied.evaluate(async()=>(await fetch('/api/maintenance',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({action:'status'})})).status),401)
    await denied.close()
    const result=await deliver(lab,user)
    const ready=async()=>{
      const current=await row(user.name)
      return current.state==='ready'&&current.pulse_at&&!current.runtime_busy&&!current.archive_pending&&current
    }
    const worker=await until(ready,'No quiet pulse')
    const overview=await until(async()=>{
      const snapshot=await page.evaluate(async()=>(await fetch('/api/overview')).json())
      return !snapshot.machine.collecting&&snapshot.employees[0]?.metrics?.sampledAt&&snapshot
    },'No metrics',18000)
    const {cpu,pids,mem,diskBytes}=overview.employees[0].metrics
    assert(cpu&&pids&&mem&&diskBytes>0&&overview.machine.memoryTotalBytes>0&&overview.machine.diskTotalBytes>0)
    await finish(await due(),'deferred','awake')
    const next=new Date((await api({action:'status'})).schedule.next_at)
    assert(next>Date.now()+220000&&next<Date.now()+310000)
    const backup=async()=>(await api({action:'backup',confirm:cfg.stack})).id
    const quiet=async()=>onlyRuntime(await docker(['top',worker.container_id,'-eo','pid,comm']))
    await docker(['exec','-d',worker.container_id,'python','-c',
      'from pathlib import Path\nimport time\nwhile not Path("/tmp/end-probe").exists(): time.sleep(.1)'])
    try {
      await until(async()=>!await quiet(),'No background process')
      await finish(await backup(),'deferred','background')
    } finally {await docker(['exec',worker.container_id,'touch','/tmp/end-probe'])}
    await until(quiet,'Background probe is still running')
    const origin='http://w-'+worker.id+'.localhost:'+cfg.port
    const cookie=await spaceCookie({context:user.context,origin})
    const closed=await observeDisconnect(cfg,origin,cookie)
    const invitation=await invite(pool,'waiting-user')
    const late=await backup()
    await until(async()=>(await pool.query('SELECT maintenance_id FROM scheduler_state')).rows[0].maintenance_id===late,'No admission gate')
    assert.equal((await post(user.context,cfg.origin,'/platform/workspace/ensure')).status(),503)
    assert.equal((await post(user.context,cfg.origin,'/platform/activate',{invitation,password:user.password})).status(),503)
    assert.equal((await post(user.context,cfg.origin,'/platform/login',{username:user.name,password:user.password})).status(),503)
    assert.equal(await code(cfg,origin,'/api/remote.mux',{ws:true,cookie}),503)
    await api({action:'backup',confirm:cfg.stack},409)
    await closed()
    assert.equal((await (await fetch(cfg.origin+'/healthz')).json()).paused,true)
    await pool.query('UPDATE workspaces SET last_active_at=now() WHERE id=$1',[worker.id])
    await finish(late,'deferred','changed')
    assert.equal((await row(user.name)).generation,worker.generation)
    console.log('Employee access denied. Host, volume, live activity, competing jobs, admissions and late activity checked')

    await pool.query(`WITH mock AS (INSERT INTO model_providers(label,protocol,endpoint,models,default_model)
      VALUES('离线测试','anthropic-messages','https://example.invalid','[]','local') RETURNING id)
      INSERT INTO model_secrets(provider_id,sealed) SELECT id,'synthetic' FROM mock`)
    await pool.query("INSERT INTO mcp_services(id,title,status) VALUES('offline','离线测试','connected')")
    await pool.query("INSERT INTO mcp_connections(id,config) VALUES('offline','synthetic')")
    await click(page,'立即备份')
    await dialog.getByRole('checkbox').check()
    const id=await finish(await submit('backup','确认备份'))
    await until(async()=>(await ready())?.generation>worker.generation,'Original workspace did not resume',100000)
    const entry=page.locator('.maintenance-line').filter({hasText:id,has:button(page,'校验')})
    await entry.getByText('校验通过').waitFor()
    await click(entry,'校验')
    await finish(await submit('verify','开始校验'))
    await page.getByText('校验备份 · 完成').first().waitFor()
    await page.locator('#toast').waitFor({state:'hidden'})
    await page.screenshot({path:output+'/desktop.png',fullPage:true,animations:'disabled'})
    await page.setViewportSize({width:375,height:812})
    await page.emulateMedia({colorScheme:'dark'})
    await page.screenshot({path:output+'/mobile.png',fullPage:true,animations:'disabled'})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await api({action:'restore',id,target:cfg.stack,port:cfg.port},409)
    await api({action:'schedule',enabled:false,time,revision:1})
    const restore=async(source,archive,stack,port)=>{
      await click(entry,'恢复到新部署')
      await dialog.getByLabel('新部署名').fill(stack)
      await dialog.getByLabel('新的空闲端口').fill(String(port))
      await finish(await submit('restore','校验并恢复'))
      return deployment({WORKTHINK_STACK:stack,WORKTHINK_PLATFORM_PORT:String(port)})
    }
    await withLab(async target=>{
      const current=await checkClone(cfg,id,target,user)
      assert.equal(current.volume_id,worker.volume_id)
      assert.equal(current.state,'stopped')
      for(const table of ['admin_tickets','login_sessions','invitations','handoffs','model_secrets','mcp_connections','maintenance_runs']) {
        assert.equal((await target.pool.query('SELECT 1 FROM '+table)).rowCount,0)
      }
      for(const table of ['model_providers','mcp_services','backup_schedule']) {
        assert.deepEqual((await target.pool.query('SELECT enabled FROM '+table)).rows,[{enabled:false}])
      }
      assert.equal((await target.pool.query('SELECT 1 FROM user_group_members WHERE owner_id=$1',[worker.owner_id])).rowCount,1)
      const context=await browser.newContext({baseURL:target.cfg.origin,locale:'zh-CN'})
      assert.equal((await post(context,target.cfg.origin,'/platform/login',{username:user.name,password:user.password})).status(),200)
      const restored=await context.newPage()
      await restored.goto('/')
      await restored.locator('[data-workthink-name]').first().waitFor({timeout:90000})
      const after=await target.row(user.name)
      assert.deepEqual((await library(target.pool,after)).sources.map(s=>s.name),['regional'])
      if(!await restored.getByText('已交付汇总。',{exact:true}).first().isVisible()) {
        await restored.getByText('数据验收',{exact:true}).first().click()
      }
      await restored.getByText('已交付汇总。',{exact:true}).first().waitFor()
      const bytes=await restored.evaluate(async id=>Array.from(new Uint8Array(await (await fetch('/platform/files/'+id)).arrayBuffer())),result.id)
      assert.equal(digest(Buffer.from(bytes)),digest(result.bytes))
      assert.notEqual(after.container_id,(await row(user.name)).container_id)
      await context.close()
      console.log('Independent restore preserved account, group access, DSH conversation and the exact delivered XLSX. No external connections copied')
      await until(async()=>{
        const w=await target.row(user.name)
        return w.pulse_at&&!w.runtime_busy&&!w.archive_pending
      },'Restored user did not become idle')
      const again=await manageMaintenance(target.cfg,target.pool,{action:'backup',confirm:target.cfg.stack})
      const copy=await until(async()=>{
        const job=(await target.pool.query('SELECT * FROM maintenance_runs WHERE id=$1',[again.id])).rows[0]
        return job?.finished_at&&job
      },'Clone backup incomplete',160000)
      assert.equal(copy.phase,'success',copy.reason)
      assert.equal(copy.service_check,'restored')
      await withLab(async next=>{
        const person=await checkClone(target.cfg,copy.archive_id,next,user)
        assert(person.dsh_login!==current.dsh_login)
        assert.equal(person.volume_id,current.volume_id)
        const session=await browser.newContext({baseURL:next.cfg.origin,locale:'zh-CN'})
        assert.equal((await post(session,next.cfg.origin,'/platform/login',{username:user.name,password:user.password})).status(),200)
        const tab=await session.newPage()
        await tab.goto('/')
        await tab.locator('[data-workthink-name]').first().waitFor({timeout:90000})
        const bytes=await tab.evaluate(async id=>Array.from(new Uint8Array(await (await fetch('/platform/files/'+id)).arrayBuffer())),result.id)
        assert.equal(digest(Buffer.from(bytes)),digest(result.bytes))
        await session.close()
        console.log('A second clone of the restored home used fresh master keys and still opened its original DSH account and file')
      },{recoverFrom:{cfg:target.cfg,id:copy.archive_id}})
    },{recoverFrom:{cfg,id,restore}})
    const file=join(cfg.state,'backups',id,'metadata.bin')
    const damaged=await readFile(file)
    damaged[50]^=1
    await writeFile(file,damaged)
    await finish((await api({action:'verify',id})).id,'failed','verify_failed')
    const status=await api({action:'status'})
    assert.equal(status.archives.items.find(a=>a.id===id).status,'failed')
    assert.equal((await row(user.name)).state,'ready')
    const {rows}=await pool.query("SELECT kind,actor,outcome FROM activity WHERE kind LIKE 'maintenance_%'")
    assert(rows.some(r=>r.kind==='maintenance_backup'&&r.actor==='system'&&r.outcome==='success'))
    assert(rows.some(r=>r.kind==='maintenance_restore'&&r.actor==='admin'&&r.outcome==='success'))
    assert(rows.some(r=>r.kind==='maintenance_verify'&&r.outcome==='failed'))
    assert.deepEqual(errors,[])
    console.log('Rejected damaged metadata. Independent source, audit history and inspection results verified')
  } catch(error) {
    await page.screenshot({path:output+'/error.png',fullPage:true}).catch(()=>{})
    throw error
  } finally {
    await browser.close()
    await until(async()=>!(await pool.query('SELECT 1 FROM maintenance_runs WHERE finished_at IS NULL')).rowCount,
      'Maintenance still active',160000)
  }
})
