import assert from 'node:assert/strict'
import { readFile,mkdir,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { zipSync } from 'fflate'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { enterprise } from '../../apps/admin/src/enterprise.mjs'
import { agentSkills } from '../../apps/platform/src/skills.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { withLab,until } from './platform-lab.mjs'

const click=(page,name)=>page.getByRole('button',{name,exact:true}).first().click()
const name='org-sales'
const script=`from openpyxl import load_workbook
from pathlib import Path
root=Path(__file__).resolve().parents[1]
book=load_workbook(root/'assets/template.xlsx')
values=[int(line.split(',')[1]) for line in (root/'references/sales.csv').read_text().splitlines()]
book.active['B2']=sum(values)
book.save('sales.xlsx')`
const markdown='---\nname: sales\ntitle: 销售月报\ndescription: 统计合成销售明细\n---\nQA-ENTERPRISE-SALES scripts/report.py'

await withLab(async lab=>{
  const {pool,cfg,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const admin=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
  admin.setDefaultTimeout(12000)
  const errors=[]
  admin.on('pageerror',error=>errors.push(error.message))
  const group=body=>manageGroups(cfg,pool,body)
  const confirm=async body=>group({...body,proof:(await group(body)).proof})
  try {
    const a=await employee(browser,lab,'sales-agent')
    const b=await employee(browser,lab,'sales-manager')
    const owner=await row(a.name)
    await installAdapter(lab,owner,'packages')
    await restartConfiguredWorkspace(cfg,pool,owner)
    const current=await row(a.name),other=await row(b.name)
    const python=(source,input)=>docker(['exec','-i',current.container_id,'/opt/workthink/office-env/bin/python','-c',source],{input})
    const bundle=async revision=>{
      const encoded=await python(`import io,base64,openpyxl
b=openpyxl.Workbook()
b.active['A1']='v${revision}'
f=io.BytesIO()
b.save(f)
print(base64.b64encode(f.getvalue()).decode())`)
      return {'SKILL.md':Buffer.from(markdown),'scripts/report.py':Buffer.from(script),
        'references/sales.csv':Buffer.from('A,19\nB,35\nC,-2'),'assets/template.xlsx':Buffer.from(encoded,'base64')}
    }
    const first=await bundle(1)
    const folder=join(cfg.state,'sales')
    for(const [path,bytes] of Object.entries(first)){
      await mkdir(join(folder,path,'..'),{recursive:true})
      await writeFile(join(folder,path),bytes)
    }
    const sales=await confirm({action:'save',name:'销售组',members:[a.name]})
    const managers=await confirm({action:'save',name:'区域经理组',members:[]})
    const grant=(id,revision,enabled=true)=>({action:'assign',enabled,scope:{kind:'group',id},
      resources:[{kind:'skill',resource:name,revision}]})
    await admin.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
    await admin.getByRole('link',{name:'进入管理后台'}).click()
    await admin.click('#groups')
    const dialog=admin.getByRole('dialog')
    const save=async()=>{
      await click(dialog,'预览')
      await dialog.getByText('文件清单',{exact:false}).or(admin.locator('#problem:not(:empty)')).first().waitFor()
      assert.equal(await admin.locator('#problem').innerText(),'')
      await Promise.all([admin.waitForResponse(r=>r.url().endsWith('/api/groups')),click(dialog,'确认保存')])
      await dialog.waitFor({state:'hidden'})
      await admin.getByRole('button',{name:'企业技能库',exact:true}).waitFor()
    }
    await click(admin,'企业技能库')
    await click(admin,'新建企业技能')
    await dialog.getByLabel('命令名').fill('notes')
    await dialog.getByLabel('技能名称').fill('测试说明')
    await dialog.getByLabel('用途').fill('核对样本')
    await dialog.getByLabel('操作说明').fill('核对合计')
    const sizes=[[0,'0 B'],[1,'1 B'],[1023,'1023 B'],[1024,'1.0 KiB'],[1536,'1.5 KiB'],[1048576,'1.0 MiB'],[1572864,'1.5 MiB']]
    const attachments=[{name:'sample.py',mimeType:'text/plain',buffer:Buffer.from('raise RuntimeError()')},
      ...sizes.map(([bytes])=>({name:bytes+'.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(bytes)}))]
    await dialog.getByLabel(/脚本、模板/).setInputFiles(attachments)
    const checkSizes=async()=>{
      await dialog.getByText(/sample.py/).waitFor()
      const lines=await dialog.locator('.org-preview > span').allTextContents()
      for(const [bytes,label] of sizes)assert(lines.includes(bytes+'.bin · '+label),label)
    }
    await click(dialog,'预览')
    await checkSizes()
    await click(dialog,'返回修改')
    assert.equal(await dialog.getByLabel('操作说明').inputValue(),'核对合计')
    assert.equal(await dialog.getByLabel(/脚本、模板/).evaluate(f=>f.files.length),attachments.length)
    await save()
    await click(admin,'企业技能库')
    await click(admin.locator('tr').filter({hasText:'/org-notes'}),'预览')
    await checkSizes()
    await dialog.locator('#apply').click()
    const notes={kind:'skill',resource:'org-notes',revision:1}
    await confirm({...grant(managers.id,1),resources:[notes]})
    for(const filename of ['SKILL.md','bundle.zip']){
      await click(admin,'企业技能库')
      await click(admin,'导入技能包')
      const entry=Buffer.from(markdown.replace('name: sales','name: '+(filename==='SKILL.md'?'single':'archive')))
      const buffer=filename==='SKILL.md'?Buffer.from('\uFEFF'+entry.toString().replaceAll('\n','\r\n')):
        Buffer.from(zipSync({'outer/SKILL.md':entry,'outer/assets/demo.txt':Buffer.from('ok')}))
      await dialog.getByLabel('选择技能文件').setInputFiles({name:filename,mimeType:'application/octet-stream',buffer})
      await save()
    }
    const single={kind:'skill',resource:'org-single',revision:1}
    await confirm({...grant(sales.id,1),resources:[single]})
    await click(admin,'企业技能库')
    await click(admin,'导入技能包')
    await dialog.getByLabel('准备方式').selectOption('folder')
    await dialog.getByLabel('选择技能包文件夹').setInputFiles(folder)
    await admin.waitForFunction(()=>document.querySelector('input[webkitdirectory]').files.length===4)
    await save()
    const visible=async employee=>(await agentSkills(pool,employee)).skills.find(s=>s.name===name)?.revision
    assert.equal(await visible(current),undefined)
    const preview={action:'preview',zip:Buffer.from(zipSync(first)).toString('base64')}
    await assert.rejects(enterprise(pool,preview),{status:409})
    await assert.rejects(enterprise(pool,{action:'save',digest:'stale',files:[
      {path:'SKILL.md',data:Buffer.from(markdown.replace('name: sales','name: stale')).toString('base64')}
    ]}),{status:409})
    for(const path of ['../escape','assets/../../bad','bad\\name','nested/SKILL.md']){
      await assert.rejects(enterprise(pool,{action:'preview',files:[{path,data:''}]}),{status:400})
    }
    await assert.rejects(enterprise(pool,{action:'preview',files:[{path:'a.txt',data:''}]}),{status:400})
    await admin.emulateMedia({colorScheme:'dark'})
    await admin.setViewportSize({width:375,height:812})
    await click(admin,'企业技能库')
    const salesRow=admin.locator('tr').filter({hasText:'/org-sales'})
    await salesRow.getByText('预览').click()
    await dialog.getByText(/assets\/template.xlsx/).waitFor()
    assert(await admin.evaluate(()=>document.body.scrollWidth<=innerWidth))
    assert(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth))
    await dialog.locator('#apply').click()
    await admin.setViewportSize({width:1440,height:900})
    await admin.emulateMedia({colorScheme:'light'})
    const pending=Promise.withResolvers()
    await admin.route('**/api/enterprise',route=>pending.resolve(route),{times:1})
    await salesRow.getByText('预览').click()
    const detail=await pending.promise
    await click(admin,'新建企业技能')
    await dialog.getByLabel('技能名称').fill('未保存的草稿')
    await dialog.getByLabel(/脚本、模板/).setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('demo')})
    await Promise.all([admin.waitForEvent('requestfinished',r=>r.url().endsWith('/api/enterprise')),detail.continue()])
    await admin.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.equal(await dialog.getByLabel('技能名称').inputValue(),'未保存的草稿')
    assert.equal(await dialog.getByLabel(/脚本、模板/).evaluate(f=>f.files[0].name),'draft.txt')
    await dialog.locator('#cancel').click()
    await click(admin,'下发资源')
    await admin.getByLabel('授权对象').selectOption({label:'用户组 · 销售组'})
    await admin.locator('label').filter({hasText:'/org-sales'}).locator('input').check()
    await admin.locator('label').filter({hasText:'/org-notes'}).locator('input').check()
    const extra=admin.getByLabel('区域经理组',{exact:true})
    const owned=admin.locator('label').filter({hasText:'/org-single'}).locator('input')
    assert.equal(await owned.count(),0)
    await extra.check()
    await owned.check()
    await extra.uncheck()
    assert.equal(await owned.count(),0)
    await extra.check()
    assert(!await owned.isChecked())
    await owned.check()
    const slow=Promise.withResolvers()
    await admin.route('**/api/groups',route=>slow.resolve(route),{times:1})
    await click(admin,'预览影响')
    const previewRequest=await slow.promise
    const point=await extra.boundingBox()
    await admin.mouse.click(point.x+point.width/2,point.y+point.height/2)
    assert(await extra.isChecked(),'Additional group changed during preview')
    await previewRequest.continue()
    await dialog.getByText(/当前成员.*sales-agent/).waitFor()
    await dialog.getByText('/org-notes 已有第 1 版，无需重复下发。').waitFor()
    await dialog.getByText('/org-single 已有第 1 版，无需重复下发。').waitFor()
    await click(dialog,'确认下发')
    await dialog.waitFor({state:'hidden'})
    assert.equal(await visible(current),1)
    assert.equal((await pool.query("SELECT count(*)::int n FROM activity WHERE kind='resource_granted' AND resource='skill/org-notes@1'")).rows[0].n,2)
    const grants=(await group({action:'list'})).grants
    for(const item of [single,notes])assert.deepEqual(grants.filter(g=>g.resource===item.resource)
      .map(g=>g.scope_id).sort(),[sales.id,managers.id].sort())
    console.log('Slow preview kept the selected groups and filled complementary missing skills')
    assert.equal(await visible(other),undefined)
    const denied=async (actor,revision)=>assert.rejects(agentSkills(pool,actor,name+'@'+revision),{status:404})
    await denied(other,1)
    await denied({...current,generation:current.generation-1},1)
    const outsider=await b.open()
    assert.equal(await outsider.evaluate(async()=> (await (await fetch('/platform/skills')).json()).skills.some(s=>s.name==='org-sales')),false)
    await outsider.close()
    const page=await a.open()
    page.setDefaultTimeout(14000)
    async function report(version,fresh=true){
      if(fresh){
        await click(page,'新建会话')
        await page.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
      }
      await click(page,'技能库')
      const library=page.getByRole('dialog',{name:'技能库'})
      await click(library,'使用 销售月报 · 团队共享 /org-sales')
      const draft=page.locator('[data-composer-input]:visible').first()
      await draft.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.insertText(' 生成合成月报')
      await click(page,'发送消息')
      await page.getByText('销售月报已提交。',{exact:true}).first().waitFor({timeout:45000})
      const card=page.locator('[data-presented-file]').filter({hasText:'sales.xlsx'}).last()
      const [download]=await Promise.all([page.waitForEvent('download'),card.getByRole('link',{name:'下载文件'}).click()])
      const bytes=await readFile(await download.path())
      assert.equal(await python(`import sys,base64,io,openpyxl
s=openpyxl.load_workbook(io.BytesIO(base64.b64decode(sys.stdin.read()))).active
print(s['A1'].value,s['B2'].value)`,bytes.toString('base64')),'v'+version+' 52')
      console.log('Downloaded and reopened sales.xlsx, version',version,'total 52')
    }
    await report(1,false)
    const membership=async(id,members)=>{
      const item=(await group({action:'list'})).groups.find(g=>g.id===id)
      return confirm({action:'save',id,name:item.name,revision:item.revision,members})
    }
    await membership(managers.id,[a.name,b.name])
    assert.equal(await visible(other),1)
    await click(admin,'企业技能库')
    await admin.locator('tr').filter({hasText:'/org-sales'}).getByText('添加新版本').click()
    await dialog.getByLabel('准备方式').selectOption('file')
    await dialog.getByLabel('选择技能文件').setInputFiles({name:'sales.skill',mimeType:'application/zip',
      buffer:Buffer.from(zipSync(await bundle(2)))})
    await save()
    assert.equal(await visible(current),1)
    const stale=await group(grant(sales.id,2))
    assert.deepEqual(stale.impacts[0].versions.map(v=>[v.before,v.after]),[[1,2]])
    const changeVersion=async (from,to)=>{
      await admin.locator('.org-tabs').getByText('下发资源').click()
      await admin.getByLabel('授权对象').selectOption({label:'用户组 · 销售组'})
      await admin.locator('label').filter({hasText:'/org-sales'}).filter({hasText:'第 '+to+' 版'}).locator('input').check()
      await click(admin,'预览影响')
      await dialog.getByText(a.name+' · 第 '+from+' 版 → 第 '+to+' 版',{exact:false}).waitFor()
      await Promise.all([admin.waitForResponse(r=>r.url().endsWith('/api/groups')&&r.request().postDataJSON().action==='list'),
        click(dialog,'确认下发')])
    }
    await changeVersion(1,2)
    await assert.rejects(group({...grant(sales.id,2),proof:stale.proof}),{status:409})
    assert.equal(await visible(current),2)
    assert.equal(await visible(other),1)
    await denied(current,1)
    await denied(other,2)
    await click(admin,'员工权限')
    await admin.getByLabel('核对员工').selectOption(a.name)
    await salesRow.getByText('当前生效 · 第 2 版').waitFor()
    assert.equal(await salesRow.count(),1)
    assert.match(await salesRow.innerText(),/销售组 第 2 版/)
    assert.match(await salesRow.innerText(),/区域经理组 第 1 版/)
    const withdrawal=await group(grant(sales.id,2,false))
    assert.deepEqual(withdrawal.impacts[0].versions.map(v=>[v.before,v.after]),[[2,1]])
    await report(2)
    await click(admin,'企业技能库')
    await salesRow.filter({hasText:'第 2 版'}).getByText('用户组 · 销售组').waitFor()
    await salesRow.filter({hasText:'第 1 版'}).getByText('用户组 · 区域经理组').waitFor()
    await changeVersion(2,1)
    await denied(current,2)
    await report(1)
    await membership(sales.id,[])
    assert.equal(await visible(current),1)
    const send=async marker=>{
      await page.locator('[data-composer-input]:visible').first().click()
      await page.keyboard.insertText(marker)
      await click(page,'发送消息')
    }
    await send('QA-SCHEDULE-CHECK')
    await until(async()=> (await row(a.name)).automation_key,'Schedule was not registered',20000)
    await confirm(grant(managers.id,1,false))
    await denied(current,1)
    assert.equal(await visible(current),undefined)
    await until(async()=>!(await page.evaluate(async()=> (await (await fetch('/platform/skills')).json()).skills.some(s=>s.name==='org-sales'))),'Old session retained enterprise access')
    assert.equal((await pool.query("SELECT * FROM resource_grants WHERE kind<>'skill'")).rowCount,0)
    assert.equal((await pool.query("SELECT * FROM activity WHERE kind='enterprise_rollback'")).rowCount,1)
    await send('QA-DIRECT-CHECK')
    await page.getByText('会话调用已拒绝。',{exact:true}).first().waitFor()
    await page.getByText('定时调用已拒绝。',{exact:true}).first().waitFor({timeout:75000})
    console.log('Native skill calls from the existing session and scheduled task were denied after revocation')
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
