// Synthetic data only. This test never grants model access or sends a message.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { agentSkills } from '../../apps/platform/src/skills.mjs'
import { migrate } from '../../apps/scheduler/src/deployment.mjs'
import { employee } from './employee.mjs'
import { code,spaceCookie } from './platform-access.mjs'
import { until,withLab } from './platform-lab.mjs'

const output='output/playwright/skills'
await mkdir(output,{recursive:true})
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const snap=(page,name)=>page.screenshot({path:output+'/'+name+'.png',animations:'disabled'})
const draft=page=>page.locator('[data-composer-input]:visible')
const modal=page=>page.getByRole('dialog',{name:'技能库'})
const click=(page,name)=>button(page,name).click()
const settings=async(page,body,expected=200,path='/platform/skills')=>{
  const response=await page.evaluate(async({path,body})=>{
    const result=await fetch(path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
    return {status:result.status,value:await result.json()}
  },{body,path})
  assert.equal(response.status,expected,response.value.error??path)
  return response.value
}
const list=async page=>(await settings(page)).skills
async function type(page,text) {
  await draft(page).click()
  if((await draft(page).innerText()).trim()) {
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await until(async()=>!(await draft(page).innerText()).trim(),'Editor did not clear',3000)
  }
  if(text) {
    await draft(page).click()
    await page.keyboard.insertText(text)
    await until(async()=>(await draft(page).innerText()).includes(text),'Text missing before library opened',3500)
  }
}
const marked=async(page,needle)=>(await page.locator('body').innerText()).includes(needle)
async function nativeMenu(page,name,description) {
  await until(async()=>{
    await type(page,'/'+name)
    return page.getByText(description,{exact:false}).first().waitFor({timeout:750}).then(()=>true,()=>false)
  },'Skill missing in native menu /'+name,12000)
  await page.keyboard.press('Escape')
  await type(page,'')
}

async function scenario(lab,browser) {
  const {cfg,pool,row}=lab
  const [author,target]=await Promise.all([employee(browser,lab,'sales-aa'),employee(browser,lab,'sales-bb')])
  const [a,b]=await Promise.all([author.open(),target.open()])
  const errors=[]
  for(const p of [a,b]) p.on('pageerror',err=>errors.push(err.message.slice(0,140)))
  const d=modal(a)
  const sample={name:'my-check',title:'核对地区业绩',description:'仅整理合成样本中的地区明细',content:'按地区复算，保留来源。'}
  const body={action:'save',revision:0,...sample}
  try {
    assert.equal((await list(a)).filter(s=>s.source==='company').length,5)
    await click(a,'技能库')
    await button(d,'查看 生成销售月报').waitFor({timeout:8000})
    await snap(a,'library')
    await click(d,'使用 生成销售月报')
    await d.waitFor({state:'hidden',timeout:5000})
    assert.match(await draft(a).innerText(),/^\/wt-monthly .+月报/)
    await type(a,'保留我的草稿')
    await click(a,'技能库')
    await click(d,'使用 清洗表格')
    await d.waitFor({state:'hidden'})
    assert.equal((await draft(a).innerText()).trim(),'/wt-clean 保留我的草稿')
    await click(a,'技能库')
    await click(d,'使用 分析数据')
    await d.getByText('草稿里已有命令',{exact:false}).waitFor()
    assert.equal((await draft(a).innerText()).trim(),'/wt-clean 保留我的草稿')
    await click(d,'关闭技能库')
    await nativeMenu(a,'wt-monthly','按销售明细生成月报')
    console.log('Five bundled skills, native slash discovery, draft preservation and no implicit send passed')
    await click(a,'技能库')
    await click(d,'创建技能')
    await click(d,'手动编写')
    for(const [label,value] of [['技能名称',sample.title],['命令名',sample.name],['适用场景',sample.description],['技能内容',sample.content]])
      await d.getByLabel(label).fill(value)
    await click(d,'保存')
    await button(d,'编辑').waitFor({timeout:5000})
    await click(d,'申请共享')
    await click(d,'确认申请')
    await button(d,'撤回申请').waitFor({timeout:5000})
    // Simulate the prior web role's function signature, with an existing
    // submission in place when the current migration is applied again.
    const pending=(await list(a)).find(s=>s.name===sample.name).requestId
    await pool.query(`CREATE FUNCTION public.withdraw_skill_request(uuid,text) RETURNS boolean
      LANGUAGE sql AS $$ SELECT false $$;
      GRANT EXECUTE ON FUNCTION public.withdraw_skill_request(uuid,text) TO wt_web`)
    await migrate(pool,cfg)
    assert.equal((await pool.query("SELECT to_regprocedure('public.withdraw_skill_request(uuid,text)') AS old")).rows[0].old,null)
    assert.equal((await list(a)).find(s=>s.name===sample.name).requestId,pending)
    await click(d,'编辑')
    await d.getByLabel('技能内容').fill('仅本人可见的第二版')
    await click(d,'保存')
    await d.getByText('仅本人可见的第二版',{exact:true}).waitFor()
    await snap(a,'personal')
    await click(d,'关闭技能库')
    await settings(a,body,409)
    await settings(a,{...body,name:'wt-monthly'},400)
    await settings(a,{...body,owner_id:(await row(target.name)).owner_id},400)
    await settings(a,{...body,department:'销售部'},400)
    await settings(a,{action:'save',markdown:'---\nname: my-x\ndescription: 外部\nallowed-tools: example\n---\n示例'},400)
    const cookie=await spaceCookie({context:author.context,origin:new URL(a.url()).origin})
    assert.equal(await code(cfg,new URL(b.url()).origin,'/platform/skills',{cookie}),401)
    assert.equal(await code(cfg,new URL(a.url()).origin,'/platform/skills',{cookie,from:new URL(b.url()).origin}),403)
    assert(!(await list(b)).some(s=>s.name===sample.name))
    await settings(b,null,404,'/platform/skills?history=my-check')
    await settings(b,{...body,content:'乙的私人复核版'})
    assert.equal((await list(b)).find(s=>s.name===sample.name).content,'乙的私人复核版')
    assert.equal((await list(a)).find(s=>s.name===sample.name).content,'仅本人可见的第二版')
    await nativeMenu(a,'my-check',sample.description)
    await staleWithdrawal(a)
    console.log('Ownership, reserved commands, cross-origin checks, simultaneous names and revision conflicts passed')
    await publication(lab,browser,a,b,sample)
    await history(a)
    assert.deepEqual(errors,[])
    assert.equal((await pool.query('SELECT count(*)::int n FROM model_usage')).rows[0].n,0)
  } catch(error) {
    console.error('Employee UI diagnostics',errors, (await a.locator('body').innerText()).slice(-470))
    await snap(a,'failure').catch(()=>{})
    throw error
  }
}

async function staleWithdrawal(page) {
  const name='my-repeat'
  const save={action:'save',name,title:'核对申请',description:'重复提交',content:'测试'}
  const share=revision=>settings(page,{action:'share',name,revision})
  const own=async()=>(await list(page)).find(s=>s.name===name)
  const cancel=requestId=>({action:'cancel',name,requestId,revision:2})
  await settings(page,save)
  await share(1)
  await settings(page,{...save,revision:1,content:'第二版'})
  const first=await own()
  assert.equal(first.pending,1)
  assert.equal(first.revision,2)
  await settings(page,cancel(first.requestId))
  await share(2)
  const second=await own()
  await settings(page,cancel(first.requestId),409)
  await settings(page,cancel(undefined),409)
  assert.equal((await own()).requestId,second.requestId)
  const d=modal(page)
  await click(page,'技能库')
  await click(d,'查看 核对申请 · 我的技能 /my-repeat')
  await button(d,'撤回申请').waitFor()
  await settings(page,cancel(second.requestId))
  await share(2)
  const latest=await own()
  assert.notEqual(second.requestId,latest.requestId)
  await click(d,'撤回申请')
  await d.getByText('审核申请已变化',{exact:false}).waitFor()
  await click(d,'关闭技能库')
  await settings(page,{...cancel(second.requestId),action:'delete'},409)
  assert.equal((await own()).requestId,latest.requestId)
  await settings(page,{...cancel(latest.requestId),action:'delete'})
  assert(!await own())
  console.log('Stale withdrawals and deletes cannot affect a different or resubmitted revision.')
}

async function publication(lab,browser,a,b,sample) {
  const {cfg,pool,row}=lab
  const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:900}})
  const page=await context.newPage()
  page.setDefaultTimeout(12000)
  const file=await issueAdminFile(cfg,pool)
  await page.goto(pathToFileURL(file).href)
  await page.getByRole('link',{name:'进入管理后台'}).click()
  const dialog=page.getByRole('dialog')
  try {
    await click(page,'技能发布')
    const result=await page.evaluate(async()=>(await fetch('/api/overview')).json())
    assert.equal(result.reviews.length,1)
    assert(!JSON.stringify(result).includes('仅本人可见'))
    const id=result.reviews[0].id
    assert.equal((await list(a)).find(s=>s.name===sample.name).requestId,id)
    await settings(page,{id,decision:'approve',audience:[]},400,'/api/review')
    await click(page,'审核发布')
    await dialog.getByText(sample.content).waitFor()
    assert(!await marked(page,'仅本人可见'))
    await dialog.getByLabel('sales-bb').check()
    await snap(page,'review')
    await click(dialog,'确认发布')
    await button(page,'查看与下架').waitFor()
    await settings(a,{action:'cancel',name:sample.name,revision:2,requestId:id},409)
    const command='team-check'
    assert(!(await list(a)).some(s=>s.name===command))
    assert.equal((await list(b)).find(s=>s.name===command).content,sample.content)
    await settings(page,{id,decision:'approve',audience:'all'},409,'/api/review')
    const user=await row('sales-bb')
    assert.equal((await agentSkills(pool,user,command)).skill.content,sample.content)
    await nativeMenu(b,command,sample.description)
    const d=modal(b)
    const entry=sample.title+' · 团队共享 /'+command
    const changed=async()=>{
      await d.getByText('可用范围或版本已变更',{exact:false}).waitFor()
      assert.equal((await draft(b).innerText()).trim(),'保留已有草稿')
      assert.equal(await d.locator('pre').count(),0)
    }
    await type(b,'保留已有草稿')
    await click(b,'技能库')
    await button(d,'查看 '+entry).waitFor()
    await page.setViewportSize({width:375,height:812})
    await snap(page,'mobile-admin')
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await click(page,'查看与下架')
    await click(dialog,'确认下架')
    await dialog.waitFor({state:'hidden'})
    assert(!(await list(b)).some(s=>s.name===command))
    await assert.rejects(agentSkills(pool,user,command),{status:404})
    await click(d,'查看 '+entry)
    await changed()
    await click(d,'关闭技能库')
    await settings(a,{action:'share',name:sample.name,revision:2})
    const requestId=(await list(a)).find(s=>s.name===sample.name).requestId
    await settings(a,{action:'cancel',name:sample.name,revision:2,requestId})
    assert.equal((await page.evaluate(async()=>(await (await fetch('/api/overview')).json()).reviews)).length,0)
    console.log('An explicitly selected employee received only the submitted revision. Withdrawal and unpublish passed')
    await page.setViewportSize({width:1440,height:900})
    const assign=async(login,department)=>{
      await click(page,'员工')
      await click(page,'设置部门 '+login)
      await dialog.getByLabel('所属部门').fill(department)
      await click(dialog,'保存部门')
      await dialog.waitFor({state:'hidden'})
      await until(async()=>await page.getByRole('button',{name:'设置部门 '+login}).innerText()===department,
        'Department assignment did not refresh',6000)
    }
    await assign('sales-bb','销售部')
    await settings(page,{login:'sales-bb',department:'旧部门',previous:null},409,'/api/department')
    await settings(a,{action:'share',name:sample.name,revision:2})
    await click(page,'技能发布')
    await click(page,'刷新')
    await click(page,'审核发布')
    await dialog.getByLabel('可用范围').selectOption('department/销售部')
    await snap(page,'department')
    // Another administrator replaces the department while this approval
    // dialog is open. Even an identical name and roster require a new review.
    const drop={action:'department',previous:'销售部',name:''}
    const {proof}=await settings(page,drop,200,'/api/people')
    await settings(page,{...drop,proof},200,'/api/people')
    await settings(page,{login:'sales-bb',department:'销售部',previous:null},200,'/api/department')
    await settings(page,{...drop,proof},409,'/api/people')
    const stale=page.waitForResponse(r=>r.url().endsWith('/api/review'))
    await click(dialog,'确认发布')
    assert.equal((await stale).status(),409)
    await dialog.getByText('请刷新后重新确认',{exact:false}).waitFor()
    await click(dialog,'取消')
    await dialog.waitFor({state:'hidden'})
    assert(!(await list(b)).some(s=>s.name===command))
    const refreshed=page.waitForResponse(r=>r.url().endsWith('/api/overview'))
    await click(page,'刷新')
    const {departmentIds}=await (await refreshed).json()
    await page.locator('#refresh:enabled').waitFor()
    await click(page,'审核发布')
    await dialog.getByLabel('可用范围').selectOption('department/销售部')
    await click(dialog,'确认发布')
    await button(page,'查看与下架').waitFor()
    assert.equal((await agentSkills(pool,user,command)).skill.content,'仅本人可见的第二版')
    await click(b,'技能库')
    await click(d,'查看 '+entry)
    await d.getByText('仅本人可见的第二版',{exact:true}).waitFor()
    // Even an identical command and revision must not reuse a different publication.
    const publication=(await list(b)).find(s=>s.name===command).publication
    await settings(page,{id:publication,decision:'revoke'},200,'/api/review')
    await settings(a,{action:'share',name:sample.name,revision:2})
    const replacement=(await list(a)).find(s=>s.name===sample.name).requestId
    await settings(page,{id:replacement,decision:'approve',audience:{department:'销售部'}},409,'/api/review')
    await settings(page,{id:replacement,decision:'approve',
      audience:{department:'销售部',departmentIdentity:departmentIds['销售部']}},200,'/api/review')
    await click(d,'使用 '+entry)
    await changed()
    await click(d,'查看 '+entry)
    await d.getByText('仅本人可见的第二版',{exact:true}).waitFor()
    assert(!(await list(a)).some(s=>s.name===command))
    await assign('sales-aa','销售部')
    assert((await list(a)).some(s=>s.name===command))
    await assign('sales-bb','运营部')
    await click(d,'使用 '+entry)
    await changed()
    await click(d,'关闭技能库')
    await assert.rejects(agentSkills(pool,user,command),{status:404})
    assert(!(await list(b)).some(s=>s.name===command))
    assert(!(await agentSkills(pool,user)).skills.some(s=>s.name===command))
    assert.equal((await row('sales-bb')).generation,user.generation)
    console.log('Department replacement rejected both a stale deletion and an open approval. Fresh approval and live transfer passed.')
  } catch(error) {
    await snap(page,'failure-admin').catch(()=>{})
    throw error
  } finally {await context.close()}
}

async function history(page) {
  const d=modal(page)
  await click(page,'技能库')
  await button(d,'查看 核对地区业绩 · 团队共享 /team-check').waitFor()
  await click(d,'我的技能')
  await click(d,'查看 核对地区业绩 · 我的技能 /my-check')
  await click(d,'版本记录')
  const version=d.locator('details').filter({hasText:'第 1 版'})
  await version.locator('summary').click()
  await click(version,'恢复此版')
  await d.getByText('按地区复算，保留来源。').waitFor()
  await click(d,'停用')
  await button(d,'启用').waitFor()
  const item=(await list(page)).find(s=>s.name==='my-check')
  assert.equal(item.revision,3)
  assert(!item.enabled)
  await click(d,'删除')
  await click(d,'确认删除')
  await button(d,'创建技能').waitFor()
  assert(!(await list(page)).some(s=>s.name==='my-check'))
  await click(d,'创建技能')
  await click(d,'导入')
  await d.getByLabel('选择 SKILL.md').setInputFiles({name:'SKILL.md',mimeType:'text/markdown',
    buffer:Buffer.from('---\nname: my-import\ntitle: 导入示例\ndescription: 检查本地样本\n---\n显示纯文本 <em>示例</em>')})
  await click(d,'确认导入')
  await d.getByText('显示纯文本 <em>示例</em>').waitFor()
  assert.equal(await d.locator('em').count(),0)
  await click(d,'返回技能库')
  await page.setViewportSize({width:390,height:844})
  await snap(page,'mobile-library')
  assert(await d.evaluate(n=>n.scrollWidth<=n.clientWidth))
  await click(d,'关闭技能库')
  console.log('Import, plain text preview, immutable history, restore, disable, deletion and mobile layout passed')
}

await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {await scenario(lab,browser)} finally {await browser.close()}
})
