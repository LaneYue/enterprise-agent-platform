import assert from 'node:assert/strict'
import { mkdir,readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { unzipSync } from 'fflate'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { until,withLab } from './platform-lab.mjs'

const button=(root,name)=>root.getByRole('button',{name,exact:true}).first()
const click=(root,name)=>button(root,name).click()
const library=page=>page.getByRole('dialog',{name:'技能库'})
const draft=page=>page.locator('[data-composer-input]:visible')
const name='个人技能包 /my-quarter'
async function send(page,text) {
  await click(page,'发送消息')
  await page.getByText(text,{exact:true}).first().waitFor({timeout:36000})
  assert.equal(await page.locator('[data-approval-key]:visible').count(),0)
}

async function folderImport(cfg,page) {
  const folder=join(cfg.state,'folder-copy')
  await mkdir(join(folder,'assets'),{recursive:true})
  await writeFile(join(folder,'SKILL.md'),'---\nname: copied-folder\ndescription: 测试文件夹\n---\n读取 assets/table.bin')
  const binary=Buffer.from([1,2,128,255])
  await writeFile(join(folder,'assets','table.bin'),binary)
  const dialog=library(page)
  await click(page,'技能库')
  await click(dialog,'创建技能')
  await click(dialog,'导入')
  await dialog.getByLabel('选择技能包文件夹').setInputFiles(folder)
  await click(dialog,'确认导入技能包')
  await click(dialog,'查看 个人技能包 /copied-folder')
  const [download]=await Promise.all([page.waitForEvent('download'),click(dialog,'导出 ZIP')])
  const zip=unzipSync(await readFile(await download.path()))
  assert.deepEqual(Buffer.from(zip['copied-folder/assets/table.bin']),binary)
  await click(dialog,'关闭技能库')
  console.log('Folder import and binary resource round-trip passed.')
}

await mkdir('output/playwright/packages',{recursive:true})
await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const {cfg,pool,row}=lab
  let a,b
  try {
    const [author,other]=await Promise.all(['package-author','package-other'].map(n=>employee(browser,lab,n)))
    for(const user of [author,other]) {
      const record=await row(user.name)
      await installAdapter(lab,record,'packages')
      await restartConfiguredWorkspace(cfg,pool,record)
    }
    a=await author.open()
    b=await other.open()
    const errors=[]
    let firstSession
    a.on('request',req=>{
      if(req.url().endsWith('/workthink/skill-packages')) firstSession??=req.postDataJSON().sessionId
    })
    for(const page of [a,b]) page.on('pageerror',e=>errors.push(e.message.slice(0,120)))
    await draft(a).click()
    await a.keyboard.insertText('QA-CREATE-PACK')
    const d=library(a)
    await send(a,'个人技能包已创建。')
    await until(async()=>{
      await draft(a).click()
      await a.keyboard.press('Control+a')
      await a.keyboard.insertText('/my-quarter')
      return a.getByText('汇总季度合成样本',{exact:false}).first().waitFor({timeout:800}).then(()=>true,()=>false)
    },'Native menu did not refresh',15000)
    await a.keyboard.press('Escape')
    await a.keyboard.press('Control+a')
    await a.keyboard.press('Backspace')
    await click(a,'技能库')
    await click(d,'我的技能')
    await click(d,'查看 '+name)
    assert.equal(await button(d,'申请共享').count(),0)
    await d.getByText('scripts/total.py',{exact:false}).last().waitFor()
    assert((await d.innerText()).includes('assets/format.txt'))
    await a.screenshot({path:'output/playwright/packages/personal.png',animations:'disabled'})
    const [download]=await Promise.all([a.waitForEvent('download'),click(d,'导出 ZIP')])
    const buffer=await readFile(await download.path())
    assert.equal(Object.keys(unzipSync(buffer)).length,4)
    await click(d,'关闭技能库')
    await click(a,'新建会话')
    await a.locator('[data-workthink-starters]:visible').first().waitFor()
    await click(a,'技能库')
    await click(d,'使用 '+name)
    await d.waitFor({state:'hidden'})
    assert.equal((await draft(a).innerText()).trim(),'/my-quarter')
    await draft(a).click()
    await a.keyboard.press('Control+End')
    await a.keyboard.insertText(' 核对样本')
    await send(a,'模板和参考资料核对通过，合计 42。')
    console.log('Native conversation produced a discoverable package. Fresh conversation ran its script against both resources.')
    await click(b,'技能库')
    const db=library(b)
    await button(db,'创建技能').waitFor()
    assert.equal(await button(db,'查看 '+name).count(),0)
    await b.setViewportSize({width:390,height:844})
    assert(await db.evaluate(element=>element.scrollWidth<=element.clientWidth))
    await b.screenshot({path:'output/playwright/packages/mobile.png',animations:'disabled'})
    await b.setViewportSize({width:1440,height:900})
    assert(firstSession)
    assert.equal(await b.evaluate(async sessionId=>(await fetch('/workthink/skill-packages',{method:'POST',
      headers:{'content-type':'application/json','x-workthink-package':'1'},
      body:JSON.stringify({sessionId,action:'detail',name:'my-quarter'})})).status,firstSession),403)
    await click(db,'创建技能')
    await click(db,'导入')
    const upload={name:'example.skill',mimeType:'application/zip',buffer}
    await db.getByLabel('选择 SKILL.md').setInputFiles(upload)
    await click(db,'确认导入技能包')
    await button(db,'查看 '+name).waitFor()
    await click(db,'创建技能')
    await click(db,'导入')
    await db.getByLabel('选择 SKILL.md').setInputFiles(upload)
    await db.getByText('当前会话已有同名技能',{exact:false}).waitFor()
    await click(db,'取消')
    await click(db,'关闭技能库')
    await draft(b).drop({files:{name:'demo.csv',mimeType:'text/csv',buffer:Buffer.from('数量\n42\n')}})
    const attachment=b.locator('div[title="demo.csv"]').getByText(/^CSV /)
    await attachment.waitFor()
    await draft(b).click()
    await b.keyboard.insertText('保留原始草稿')
    await b.emulateMedia({colorScheme:'dark'})
    await b.setViewportSize({width:390,height:844})
    await b.screenshot({path:'output/playwright/packages/mobile-draft.png',animations:'disabled'})
    await b.locator('[data-sidebar-opener]:visible').click()
    await click(b,'技能库')
    await button(db,'创建技能').waitFor()
    assert.equal(await b.getByRole('button',{name:'创建技能',exact:true}).count(),1)
    await click(db,'创建技能')
    await db.getByLabel('想重复使用哪项工作？').fill('按季度汇总样本')
    await db.getByText('自定义命令名',{exact:true}).click()
    const command=db.getByLabel('命令名（选填）')
    await command.fill('Bad Name')
    await click(db,'带入对话')
    await db.getByText('命令名以 my- 开头',{exact:false}).waitFor()
    assert(await db.evaluate(element=>element.scrollWidth<=element.clientWidth))
    await b.screenshot({path:'output/playwright/packages/create-mobile.png',animations:'disabled'})
    await command.fill('my-sample')
    await click(db,'带入对话')
    await db.waitFor({state:'hidden'})
    assert.match(await draft(b).innerText(),/my-sample[\s\S]+按季度汇总样本[\s\S]+保留原始草稿/)
    assert(await attachment.isVisible())
    console.log('Creating from the library kept the draft and attachment without sending.')
    await b.close()
    const previous=await row(other.name)
    await restartConfiguredWorkspace(cfg,pool,previous)
    b=await other.open()
    await click(b,'技能库')
    await click(library(b),'使用 '+name)
    await library(b).waitFor({state:'hidden'})
    await draft(b).click()
    await b.keyboard.press('Control+End')
    await b.keyboard.insertText(' 从副本核对')
    await send(b,'模板和参考资料核对通过，合计 42。')
    await folderImport(cfg,b)
    for (const table of ['skill_reviews','skill_versions','personal_skills'])
      assert.equal((await pool.query('SELECT 1 FROM '+table+' LIMIT 1')).rowCount,0,'Packages must remain in the personal volume')
    assert.deepEqual(errors,[])
    console.log('Isolation, ZIP export, .skill import, collision refusal and persistent reuse passed.')
  } catch(error) {
    for(const p of [a,b]) if(p && !p.isClosed()) console.log((await p.locator('body').innerText()).slice(-390))
    throw error
  } finally {await browser.close()}
})
