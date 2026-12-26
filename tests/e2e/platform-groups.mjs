// Real DSH, MCP, Python and PostgreSQL in three synthetic homes. Both the
// external MCP server and model are local fixtures without paid upstreams.
import assert from 'node:assert/strict'
import { mkdir,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { strFromU8,unzipSync } from 'fflate'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { manageMcp } from '../../apps/admin/src/mcp.mjs'
import { publishTable } from '../../apps/admin/src/data.mjs'
import { setDepartment } from '../../apps/admin/src/publications.mjs'
import { agentSkills,modifySkill } from '../../apps/platform/src/skills.mjs'
import { stopStack,up } from '../../apps/scheduler/src/cli.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { remoteName } from '../../mcp/gateway/remote.mjs'
import { employee } from './employee.mjs'
import { loopbackMcp,rpc } from './mcp-fixture.mjs'
import { installAdapter } from './offline-model.mjs'
import { withLab,until } from './platform-lab.mjs'

const output='output/playwright/groups'
await mkdir(output,{recursive:true})
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const click=(page,name)=>button(page,name).click()
const serviceAlias=remoteName('east','sales',1)

// Ask the actual personal bridge to discover, and also attempt both tools
// directly by name. A browser hiding the entry does not prove revocation.
async function probe(owner,enabled) {
  const input=`import {readFile} from 'node:fs/promises'
    import {withDataClient} from '/opt/workthink/plugins/enterprise-tools/data.js'
    const info=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
    await withDataClient(info,undefined,async client=>{
      const tools=(await client.listTools()).tools.map(t=>t.name).sort()
      const local=await client.callTool({name:'regional',arguments:{revision:1}})
      const remote=await client.callTool({name:`+JSON.stringify(serviceAlias)+`,arguments:{period:'2026-12'}})
      console.log(JSON.stringify({tools,table:local.structuredContent?.records.length??'denied',
        remote:remote.structuredContent?.net??'denied'}))
    })`
  const result=JSON.parse(await docker(['exec','-i',owner.container_id,'node','--input-type=module'],{input}))
  assert.deepEqual(result,enabled?{tools:['regional',serviceAlias].sort(),table:3,remote:120}:
    {tools:[],table:'denied',remote:'denied'})
}

async function run(lab,mock,browser) {
  const {pool,cfg,row}=lab
  const admin=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  admin.setDefaultTimeout(16000)
  const issues=[]
  admin.on('pageerror',error=>issues.push(error.message))
  const {rows:units}=await pool.query(`INSERT INTO departments(name) VALUES ('销售部'),('运营部'),('复核部')
    RETURNING name,grant_identity`)
  const setup=async(login,department)=>{
    const person=await employee(browser,lab,login)
    const departmentIdentity=units.find(unit=>unit.name===department).grant_identity
    await setDepartment(pool,{login,department,departmentIdentity,previous:null})
    const owner=await row(login)
    if(login!=='viewer-c') {
      await installAdapter(lab,owner,'data')
      await restartConfiguredWorkspace(cfg,pool,owner)
    }
    return {...person,owner:await row(login)}
  }
  const [a,b,c]=await Promise.all([setup('sales-a','销售部'),setup('ops-b','运营部'),setup('viewer-c','运营部')])
  const [first,second]=await Promise.all([a.open(),b.open()])
  const source=join(cfg.state,'sample.json')
  await writeFile(source,JSON.stringify({name:'regional',title:'区域回款',description:'合成回款',
    fields:['流水','地区','金额'],records:[['0001','东',100],['0002','西',30],['0003','东',-10]]}))
  await publishTable(pool,source)
  const server={id:'east',version:0,title:'回款复核',auth:'bearer',token:mock.east.key,endpoint:mock.endpoint('east')}
  const {proof}=await manageMcp(cfg,pool,{...server,action:'test'})
  await manageMcp(cfg,pool,{...server,action:'save',proof})
  const name='my-sales'
  await modifySkill(pool,b.owner,{action:'save',name,title:'按地区核对回款',description:'仅供合成测试',content:'按地区复算，记录净额。'})
  await modifySkill(pool,b.owner,{action:'share',name,revision:1})

  await admin.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
  await admin.getByRole('link',{name:'进入管理后台'}).click()
  const origin=new URL(admin.url()).origin
  const outsider=await a.context.newPage()
  await outsider.goto(origin)
  assert.equal(await outsider.evaluate(async()=> (await fetch('/api/groups',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({action:'list'})})).status),401)
  await outsider.close()
  const dialog=admin.getByRole('dialog')
  const groups=admin.locator('.org')
  const list=async()=>(await manageGroups(cfg,pool,{action:'list'})).groups
  const line=name=>groups.getByRole('row').filter({hasText:name})
  const snap=async name=>{
    await admin.screenshot({path:output+'/'+name+'.png',fullPage:true})
    assert(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  const confirm=async action=>{
    const done=admin.waitForResponse(r=>r.url().endsWith('/api/overview'))
    await click(dialog,action)
    await dialog.waitFor({state:'hidden'})
    await done
  }
  const make=async name=>{
    await click(groups,'新建用户组')
    await dialog.getByLabel('用户组名称').fill(name)
    await dialog.getByLabel(a.name,{exact:false}).check()
    await click(dialog,'预览影响')
    await dialog.getByText('加入 · '+a.name,{exact:true}).waitFor()
    await confirm('确认保存')
    await line(name).waitFor()
    return (await list()).find(entry=>entry.name===name)
  }
  const assign=async(scope,count,remove=false)=>{
    if(typeof scope==='string') {
      await click(groups.locator('.org-tabs'),'下发资源')
      await groups.getByLabel('授权对象').selectOption({label:scope})
    } else await click(line(scope.name),'下发资源')
    if(remove) await groups.getByLabel('授权操作').selectOption('revoke')
    const checks=groups.getByRole('checkbox')
    await checks.first().waitFor()
    assert.equal(await checks.count(),count)
    for(const box of await checks.all()) await box.check()
    await click(groups,'预览影响')
    await dialog.locator('.org-preview').waitFor()
    assert.equal(await dialog.locator('.org-preview>div').count(),count)
    const commit=admin.waitForRequest(req=>req.url().endsWith('/api/groups') && !!req.postDataJSON().proof)
    await confirm(remove?'确认撤销':'确认下发')
    const action=(await commit).postDataJSON()
    if(remove) {
      const replay=await admin.evaluate(async body=> (await fetch('/api/groups',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)})).status,action)
      assert.equal(replay,409)
    }
  }
  try {
    await click(admin,'用户组与授权')
    const sales=await make('销售组')
    await click(admin,'技能发布')
    await click(admin,'审核发布')
    await dialog.getByLabel('可用范围').selectOption('group/'+sales.id)
    await confirm('确认发布')
    await button(admin,'查看与下架').waitFor()
    const command='team-sales'
    assert.equal((await agentSkills(pool,a.owner,command)).skill.revision,1)
    await assert.rejects(agentSkills(pool,b.owner,command),{status:404})
    await probe(a.owner,false)
    await click(admin,'用户组与授权')
    await assign(sales,2)
    await probe(a.owner,true)
    await probe(b.owner,false)
    await click(line('销售组'),'成员与名称')
    await dialog.getByLabel(b.name,{exact:false}).check()
    await click(dialog,'预览影响')
    await dialog.getByText('加入 · '+b.name,{exact:true}).waitFor()
    assert.equal(await dialog.locator('.org-preview>div').count(),3)
    await snap('membership')
    await confirm('确认保存')
    await probe(b.owner,true)
    const beforeCalls=mock.east.calls
    await probe(c.owner,false)
    assert.equal(mock.east.calls,beforeCalls)
    await assert.rejects(agentSkills(pool,c.owner,command),{status:404})
    console.log('Publishing a skill alone granted no data. A later cross-department member obtained both tools; an outsider could not call either.')

    const runReport=async(person,page)=>{
      const draft=page.locator('[data-composer-input]:visible')
      // Check native completion for one long-standing member. The newly
      // enrolled second member should be able to send straight away.
      if(person===a) {
        await until(async()=>{
          await draft.click()
          await page.keyboard.press('Control+a')
          await page.keyboard.insertText('/team-sales')
          return page.getByText('仅供合成测试',{exact:false}).first().waitFor({timeout:750}).then(()=>true,()=>false)
        },'Native DSH did not discover the shared skill',15000)
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+a')
        await page.keyboard.press('Backspace')
        await until(async()=>!(await draft.innerText()).trim(),'Editor did not clear',3500)
      }
      await click(page,'技能库')
      const menu=page.getByRole('dialog',{name:'技能库'})
      await click(menu,'使用 按地区核对回款 · 团队共享 /team-sales')
      await menu.waitFor({state:'hidden'})
      assert.match(await draft.innerText(),/team-sales/)
      await draft.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.insertText('请核对区域回款并交付汇总表。')
      await click(page,'发送消息')
      const report=await until(async()=>{
        if(await page.locator('[data-approval-key]:visible').count()) throw Error('Unexpected approval')
        if((await page.locator('body').innerText()).includes('未取得数据副本')) throw Error('Missing tool result for '+person.name)
        const result=await pool.query("SELECT id,name,bytes FROM file_versions WHERE owner_id=$1 AND kind='result'",[person.owner.owner_id])
        return result.rows[0]
      },'Missing workbook for '+person.name,70000)
      assert.equal(report.name,'分析汇总.xlsx')
      const book=unzipSync(report.bytes)
      assert.match(strFromU8(book['xl/worksheets/sheet1.xml']),/<v>120(?:\.0+)?<\/v>/)
      assert(strFromU8(book['xl/worksheets/sheet3.xml']).includes('0001'))
      assert.equal((await row(person.name)).generation,person.owner.generation)
      return report.id
    }
    const [left,right]=await Promise.all([runReport(a,first),runReport(b,second)])
    assert.notEqual(left,right)
    const download=(page,id)=>page.evaluate(async id=>(await fetch('/platform/files/'+id)).status,id)
    assert.equal(await download(first,left),200)
    assert.equal(await download(first,right),404)
    assert.equal(await download(second,left),404)
    console.log('Two DSH workspaces independently published same-name XLSX reports with a verified net of 120, without restart.')

    await click(admin,'用户组与授权')
    const project=await make('核对项目组')
    await assign(project,3)
    await click(groups,'员工权限')
    await groups.getByLabel('核对员工').selectOption(a.name)
    await groups.getByText('用户组 · 核对项目组',{exact:false}).first().waitFor()
    await snap('sources')
    await admin.emulateMedia({colorScheme:'dark'})
    await admin.setViewportSize({width:375,height:812})
    await snap('narrow-dark')
    await click(groups,'用户组')
    await snap('narrow-list')
    await admin.setViewportSize({width:1440,height:900})
    await click(line('销售组'),'成员与名称')
    await dialog.getByLabel(a.name,{exact:false}).uncheck()
    await click(dialog,'预览影响')
    await dialog.getByText('仍可使用',{exact:false}).first().waitFor()
    await confirm('确认保存')
    await probe(a.owner,true)
    const checkSources=async expected=>{
      await click(groups,'员工权限')
      await groups.getByLabel('核对员工').selectOption(a.name)
      const rows=groups.locator('tbody tr')
      await rows.first().waitFor()
      assert.equal(await rows.count(),3)
      for(const tr of await rows.all()) {
        const sources=await tr.locator('td').last().innerText()
        assert.deepEqual(sources.split('、').sort(),expected.slice().sort())
      }
    }
    await checkSources(['用户组 · 核对项目组'])
    await assign('部门 · 销售部',3)
    await assign('员工 · '+a.name,3)
    await checkSources(['部门 · 销售部','用户组 · 核对项目组','个人直授'])
    await click(admin,'员工')
    // The dialog refers to a department that has been replaced under the
    // same label. The newly granted table must not leak to the old form.
    await click(admin,'设置部门 '+c.name)
    await dialog.getByLabel('所属部门').fill('复核部')
    await pool.query(`DELETE FROM departments WHERE name='复核部';
      INSERT INTO departments(name) VALUES ('复核部');
      INSERT INTO resource_grants(kind,resource,revision,scope_kind,department)
        VALUES('data','regional',1,'department','复核部')`)
    const stale=admin.waitForResponse(r=>r.url().endsWith('/api/department'))
    await click(dialog,'保存部门')
    assert.equal((await stale).status(),409)
    await dialog.getByText(/目标部门已变化/).waitFor()
    await click(dialog,'取消')
    await probe(c.owner,false)
    await pool.query("DELETE FROM departments WHERE name='复核部'")
    await click(admin,'设置部门 '+a.name)
    await dialog.getByLabel('所属部门').fill('运营部')
    await confirm('保存部门')
    await click(admin,'用户组与授权')
    await checkSources(['用户组 · 核对项目组','个人直授'])
    await assign('员工 · '+a.name,3,true)
    await probe(a.owner,true)
    console.log('Department transfer removed that source only; the personal and group grants remained independent.')

    // Schedule while still authorized. A new DSH session must fetch data
    // afresh instead of reusing the first report's tool result.
    const plan=await rpc(first,'schedule/create',{request:{title:'复查授权明细',prompt:'重新读取区域回款第 1 版。',
      target:{kind:'new_once'},timing:{kind:'after',after_seconds:40}}})
    await until(async()=>{const state=await row(a.name); return state.automation_key&&!state.runtime_busy},
      'No pending refresh task',16000)
    await click(first,'技能库')
    const old=first.getByRole('dialog',{name:'技能库'})
    await click(old,'查看 区域回款')
    await button(old,'返回技能库').waitFor()
    await assign(project,3,true)
    await click(old,'使用 区域回款')
    await old.getByText('可用范围或版本已变更',{exact:false}).waitFor()
    await probe(a.owner,false)
    await probe(b.owner,true)
    await assert.rejects(agentSkills(pool,a.owner,command),{status:404})
    assert.equal(await download(first,left),200)
    await click(line(project.name),'解散')
    await click(dialog,'预览影响')
    await confirm('确认解散')
    assert(!(await list()).some(item=>item.id===project.id))
    await click(admin,'技能发布')
    await click(admin,'查看与下架')
    await confirm('确认下架')
    await assert.rejects(agentSkills(pool,b.owner,command),{status:404})
    assert.equal((await agentSkills(pool,b.owner,name)).skill.revision,1)
    await probe(b.owner,true)
    await probe(c.owner,false)
    assert.deepEqual(issues,[])
    console.log('Multiple sources, retained access, final revocation in an old dialog and original workbook retention passed.')

    await Promise.all([first.close(),second.close(),admin.close()])
    await stopStack(cfg,pool)
    await pool.query("UPDATE workspaces SET sleep_until=automation_at+interval '2 seconds' WHERE id=$1",[a.owner.id])
    await up(cfg,false)
    const awake=await until(async()=>{
      const state=await row(a.name)
      return state.state==='ready' && state.generation>a.owner.generation && state.pulse_at &&
        !state.runtime_busy && !state.automation_key && state
    },'Scheduled recheck did not finish',125000)
    const restored=await a.open()
    const task=(await rpc(restored,'schedule/catalog',{})).find(item=>item.id===plan.id)
    assert.equal(task.status,'ended')
    const sessionId=task.lastDelivery?.targetSessionId
    assert(sessionId)
    const request={address:{kind:'session',sessionId}}
    await until(async()=>{
      const {records}=await rpc(restored,'session/events',{request})
      return records.some(item=>JSON.stringify(item.event).includes('未取得数据副本。'))
    },'Scheduled session did not report revoked access',24000)
    await probe(awake,false)
    assert.equal(await download(restored,left),200)
    assert.equal((await pool.query("SELECT count(*)::int n FROM activity WHERE owner_id=$1 AND kind='data_read' AND generation=$2",
      [a.owner.owner_id,awake.generation])).rows[0].n,0)
    assert.equal((await pool.query("SELECT count(*)::int n FROM file_versions WHERE owner_id=$1 AND kind='result'",
      [a.owner.owner_id])).rows[0].n,1)
    assert.equal((await pool.query('SELECT count(*)::int n FROM model_usage')).rows[0].n,0)
    console.log('A previously scheduled DSH task woke without renewed access and could not publish a second report.')
  } catch(error) {
    await admin.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{})
    await first.screenshot({path:output+'/sales-failure.png'}).catch(()=>{})
    await second.screenshot({path:output+'/ops-failure.png'}).catch(()=>{})
    if(issues.length) console.error('UI errors',issues)
    throw error
  }
}

const mock=await loopbackMcp()
try {
  await withLab(async lab=>{
    const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
    try {await run(lab,mock,browser)} finally {await browser.close()}
  })
} finally {await mock.close()}
