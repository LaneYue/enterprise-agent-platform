// Admin lifecycle and dynamic audiences in a private, throwaway deployment.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { manageApps } from '../../apps/admin/src/apps.mjs'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { setDepartment } from '../../apps/admin/src/publications.mjs'
import { pack } from '../../plugins/apps/bundle.js'
import { manifest } from '../../plugins/apps/release.js'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'

const output='output/playwright/distribution-admin/'
await mkdir(output,{recursive:true})
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
const title='合同查询'
await withLab(async lab=>{
  const {cfg,pool}=lab
  const apps=body=>manageApps(cfg,pool,body)
  const list=()=>apps({action:'list'})
  const group=body=>manageGroups(cfg,pool,body)
  const confirm=async body=>group({...body,proof:(await group(body)).proof})
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  const shot=async label=>{
    await page.screenshot({path:output+label+'.png',animations:'disabled',fullPage:true})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(15000)
  try {
    const a=await employee(browser,lab,'dist-01',{start:false})
    const b=await employee(browser,lab,'dist-02',{start:false})
    await setDepartment(pool,{login:a.name,department:'销售部',previous:null})
    const {id}=await confirm({action:'save',name:'项目组',members:[a.name,b.name]})
    await page.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
    await page.getByRole('link',{name:'进入管理后台'}).click()
    const dialog=page.getByRole('dialog')
    const line=page.getByRole('row').filter({hasText:title})
    const saved=async label=>{
      const done=page.waitForResponse(r=>r.url().endsWith('/api/overview'))
      await click(dialog,label)
      await dialog.waitFor({state:'hidden'})
      await done
    }
    await click(page,'应用与连接器')
    await click(page,'添加自定义应用')
    await dialog.getByLabel('应用标识').fill('contract')
    await dialog.getByLabel('应用名称').fill(title)
    const url=dialog.getByLabel('个人授权服务地址')
    await url.fill('https://invalid.example/mcp?secret=synthetic')
    await click(dialog,'测试配置')
    await dialog.getByText(/可信的 HTTPS/).waitFor()
    assert.equal((await list()).apps.length,0)
    const app=manifest({kind:'custom',id:'contract',title,endpoint:'https://contract.example.org/mcp',
      clientId:'public-qa',scope:'contracts.read',skill:'按合同编号查询本人可访问的合同。'})
    const bundle=await pack(manifest({...app,tools:['notes']}),1)
    const upload=dialog.getByLabel(/导入应用包/)
    await upload.setInputFiles({name:'contract.tgz',mimeType:'application/gzip',buffer:bundle.archive})
    await until(async()=>await url.inputValue()===app.endpoint,'App import did not fill the form')
    assert.equal(await dialog.getByLabel('公开客户端 ID').inputValue(),app.clientId)
    assert.equal(await dialog.getByLabel('授权范围').inputValue(),app.scope)
    assert.equal(await dialog.getByLabel(/限制只读工具/).count(),0)
    await click(dialog,'测试配置')
    await dialog.getByText(/离线试装通过/).waitFor()
    await dialog.getByText(/本人授权范围内提供的全部功能/).waitFor()
    assert(await dialog.locator('.app-preview').evaluate(e=>e.getBoundingClientRect().bottom<=e.parentElement.getBoundingClientRect().bottom+1))
    await shot('01-preview')
    await saved('确认发布')
    await line.waitFor()
    assert.deepEqual((await list()).apps[0].manifest,app)
    assert.equal((await list()).deliveries.length,0)
    await click(page,'用户组与授权')
    await click(page.locator('.org-tabs'),'下发资源')
    await page.getByLabel('授权对象').selectOption({label:'用户组 · 项目组'})
    await page.getByLabel(/合同查询/).check()
    await click(page,'预览影响')
    await dialog.getByText(/dist-01/).first().waitFor()
    await shot('02-scope')
    await saved('确认下发')
    assert.equal((await list()).deliveries.length,2)
    const resource={kind:'app',resource:'contract',revision:1}
    await confirm({action:'assign',scope:{kind:'department',id:'销售部'},resources:[resource],enabled:true})
    const person=login=>group({action:'person',login})
    assert.equal((await person(a.name)).grants.filter(r=>r.kind==='app').length,2)
    const pending={app,id:app.id,publication:(await list()).apps[0].publication}
    const {proof}=await apps({...pending,action:'test'})
    const old=(await group({action:'list'})).groups.find(r=>r.id===id)
    await confirm({action:'save',id,name:old.name,revision:old.revision,members:[b.name]})
    // The same two recipients, but a different set of active sources.
    assert.equal((await list()).deliveries.length,2)
    await assert.rejects(apps({...pending,action:'publish',proof}),{status:409})
    assert.equal((await person(a.name)).grants.find(r=>r.kind==='app').source,'部门 · 销售部')
    await click(page,'应用与连接器')
    await click(line,'更新')
    await dialog.getByLabel(/随应用下发/).fill('按合同编号和日期查询可访问的合同。')
    await click(dialog,'测试配置')
    await dialog.getByText(/更新将同步给 2 名员工/).waitFor()
    await saved('确认发布')
    await line.getByText('第 2 版',{exact:true}).waitFor()
    const synced=await list()
    assert.equal(synced.deliveries.length,2)
    assert(synced.deliveries.every(d=>d.revision===2&&d.status==='pending'))
    await line.locator('summary').click()
    await shot('03-published')
    await page.emulateMedia({colorScheme:'dark'})
    await page.setViewportSize({width:390,height:844})
    await shot('04-mobile')
    await click(line,'停用')
    await saved('停用')
    await until(async()=>!(await list()).deliveries.length,'Distribution remained after disabling')
    await click(line,'启用')
    await saved('启用')
    assert.equal((await list()).deliveries.length,2)
    await click(line,'更新')
    await dialog.getByLabel('从历史版本载入配置').selectOption('1')
    assert.equal(await dialog.getByLabel(/随应用下发/).inputValue(),'按合同编号查询本人可访问的合同。')
    await click(dialog,'取消')
    assert.deepEqual(errors,[])
    console.log('Admin validation, publish, scope preview, group and department changes, version history, pause and resume passed')
  } catch(error) {
    console.log(errors,(await page.locator('#problem').innerText().catch(()=>'')))
    await shot('error').catch(()=>{})
    throw error
  } finally {await browser.close()}
})
