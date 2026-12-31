import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { fixture, docText, pythonFixture } from './fixtures.mjs'
import { slides, workbook, xml, pagedTable, gridWorkbook, revisionWord } from '../office/fixtures.mjs'
import { checkPagedTable } from './office.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { onlyRuntime } from '../../apps/scheduler/src/idle.mjs'
import { until } from './platform-lab.mjs'
import { rpc } from './mcp-fixture.mjs'

const doc = 'pilot-a-sales.docx'
const sheet = 'pilot-a-totals.xlsx'
const deck = 'pilot-a-report.pptx'
const table = 'pilot-a-table.docx'
const grid = 'pilot-a-grid.xlsx'
const pdf = 'pilot-a-invoice.pdf'
const review = 'review.docx'
const locked = 'protected.docx'
const workspace = '/home/workthink/.workthink/workspaces/default-workspace/'
const run = (id,...args) => docker(['exec',id,...args])
const native = process.env.WORKTHINK_OFFICE_EDITOR !== 'preview'
const ready = '.wo-better[data-ready="true"]'

// The harness writes only into the synthetic pilot's private test container.
// The model adapter is never present in a deployment image.
export async function prepareOffice(id) {
  const book = workbook([['部门','本月业绩'],['渠道一组',210],['渠道二组',182],['合计',0]])
  const input = [pythonFixture({sales:true}),
    "const path = join(options.home,'workspaces','default-workspace')",
    "writeFileSync(join(path,'" + review + "'),Buffer.from('" + revisionWord().toString('base64') + "','base64'))",
    "writeFileSync(join(path,'" + locked + "'),Buffer.from('" + revisionWord({protected:true}).toString('base64') + "','base64'))",
    "writeFileSync(join(path,'" + doc + "'),Buffer.from('" + Buffer.from(fixture()).toString('base64') + "','base64'))",
    "writeFileSync(join(path,'" + sheet + "'),Buffer.from('" + Buffer.from(book).toString('base64') + "','base64'))",
    "writeFileSync(join(path,'" + deck + "'),Buffer.from('" + Buffer.from(slides()).toString('base64') + "','base64'))",
    "writeFileSync(join(path,'" + table + "'),Buffer.from('" + pagedTable().toString('base64') + "','base64'))",
    "writeFileSync(join(path,'" + grid + "'),Buffer.from('" + Buffer.from(gridWorkbook()).toString('base64') + "','base64'))",
  ].join('\n')
  await docker(['exec','-i',id,'/usr/local/bin/node','--input-type=module'],{input})
  await run(id,'/opt/workthink/office-env/bin/python','-c',[
    'from reportlab.pdfgen.canvas import Canvas',
    "page = Canvas('"+workspace+pdf+"')",
    "page.drawString(50, 700, 'Invoice 132')",
    'page.save()',
  ].join('\n'))
}

async function savedDoc(id,name=doc) {
  const encoded = await run(id,'base64','-w','0',workspace+name)
  return Buffer.from(encoded,'base64')
}

export async function checkSaved(id) {
  const body=xml(await savedDoc(id))
  return native ? body.includes('PILOT-A-EDIT') : body===xml(fixture())
}

async function reopenedWord(page,text) {
  const editor=page.locator('.wo-browser:visible')
  await editor.locator(ready).waitFor({timeout:45000})
  await editor.getByRole('button',{name:'更多',exact:true}).click()
  const download=page.waitForEvent('download')
  await editor.getByRole('group',{name:'文档操作'}).getByRole('button',{name:'下载草稿'}).click()
  assert(xml(await readFile(await (await download).path())).includes(text))
}

export async function checkTools(id,other) {
  assert.equal(await run(id,'wt-sum'),'WT_TOTAL=100')
  assert.equal(await run(id,'cat',workspace+'result.txt'),'WT_TOTAL=100')
  await run(id,'sh','-ec','test ! -e "$HOME/result.txt" && test ! -e "$WORKTHINK_HOME/profiles/wt-denied"')
  await run(other,'sh','-ec','test ! -f "$HOME/result.txt" && ! command -v wt-sum')
  for (const name of [doc,sheet,'result.txt','.wt-npm']) await run(other,'test','!','-e',workspace+name)
}

async function rewriteTitle(page,id,screenshot) {
  const original=await savedDoc(id)
  const editor=page.locator('.wo-editor:visible')
  const sidebar=page.locator('[data-sidebar-toggle]')
  await sidebar.click()
  const input=editor.getByRole('textbox',{name:'文档输入'})
  await input.press('Control+Home')
  await input.press('Shift+End')
  const prompt=editor.getByRole('textbox',{name:'改写要求'})
  const ai=editor.getByRole('toolbar',{name:'选区工具栏'}).getByRole('button',{name:'AI 编辑'})
  await ai.waitFor()
  assert.equal(await prompt.count(),0)
  await screenshot(page,'word-selection-tools')
  await ai.click()
  await prompt.fill('把标题翻译成中文')
  const viewport=page.viewportSize()
  await page.emulateMedia({colorScheme:'dark'})
  await page.setViewportSize({width:375,height:760})
  await prompt.click({trial:true})
  await editor.getByRole('button',{name:'发送改写'}).click({trial:true})
  assert(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await screenshot(page,'word-mobile-dark')
  await page.setViewportSize(viewport)
  await page.emulateMedia({colorScheme:'light'})
  if (await sidebar.getAttribute('aria-label')==='打开侧边栏') await sidebar.click()
  assert.equal(await prompt.inputValue(),'把标题翻译成中文')
  await prompt.press('Enter')
  await editor.locator('.wo-mark').first().waitFor()
  await page.getByText('已翻译标题并保存。',{exact:true}).first().waitFor()
  assert.equal(await page.locator('.wo-comparison, [aria-label="修改对比"]').count(),0)
  assert.equal(await page.getByRole('button',{name:'定位修改',exact:true}).count(),0)
  const body=xml(await savedDoc(id))
  assert.match(body,/办公文档往返验证/)
  assert.match(body,/PILOT-A-EDIT/)
  assert(!body.includes(docText))
  await screenshot(page,'word-rewrite')
  const mark = await editor.locator('.wo-mark').first().boundingBox()
  const y = mark.y + mark.height / 2
  await page.mouse.move(mark.x + mark.width - 2,y)
  await page.mouse.down()
  await page.mouse.move(mark.x + 2,y,{steps:12})
  await screenshot(page,'word-drag')
  assert.equal(await prompt.count(),0)
  assert.equal(await ai.count(),0)
  await page.mouse.up()
  await ai.click()
  await prompt.waitFor()
  await prompt.press('Escape')
  await prompt.waitFor({state:'hidden'})
  await editor.locator('.wo-mark').first().waitFor({state:'hidden'})
  assert.equal(await prompt.count(),0)
  await editor.getByRole('button',{name:'撤销改写'}).click()
  await editor.getByText('已撤销改写并保存。').waitFor()
  assert.deepEqual(await savedDoc(id),original)
  await closeOffice(page,id,doc)
  console.log('Selection rewrite, automatic save, exact rollback and editor cleanup passed')
}

function officeAction(response,action) {
  return response.url().endsWith('/office/edit') &&
    response.request().headers()['content-type']==='application/json' &&
    response.request().postDataJSON().action===action
}

async function closeOffice(page,id,name) {
  const closed=page.waitForResponse(r=>officeAction(r,'close'))
  await page.getByRole('tab').filter({hasText:name}).locator('[data-dockkit-tab-close]').click()
  assert((await closed).ok())
  await until(async()=>onlyRuntime(await docker(['top',id,'-eo','pid,comm'])),'Office process remained after close',12000)
}

async function checkRevisions(page,id,openFile,screenshot) {
  const editor=page.locator('.wo-editor[data-format="docx"]:visible')
  const button=name=>editor.getByRole('button',{name,exact:true})
  const input=editor.getByRole('textbox',{name:'文档输入'})
  async function change(from,to) {
    await button(from).click()
    await page.getByRole('menuitemradio',{name:new RegExp('^'+to)}).click()
    await button(to).waitFor()
  }
  async function showReview() {
    await button('工具栏切换').click()
    await button('专业工具栏').click()
  }
  const original=await savedDoc(id,review)
  await openFile(review)
  await editor.locator(ready).waitFor()
  await showReview()
  await change('修订','编辑')
  await screenshot(page,'word-direct')
  await change('编辑','修订')
  await screenshot(page,'word-tracking')
  assert.deepEqual(await savedDoc(id,review),original)
  await input.press('Control+End')
  await page.keyboard.insertText(' REVIEWED')
  await editor.getByText('保存',{exact:true}).waitFor()
  const viewport=page.viewportSize()
  await page.emulateMedia({colorScheme:'dark'})
  await page.setViewportSize({width:375,height:760})
  assert(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await screenshot(page,'word-revisions-narrow-dark')
  await page.setViewportSize(viewport)
  await page.emulateMedia({colorScheme:'light'})
  await change('修订','编辑')
  await input.press('Control+Home')
  await page.keyboard.insertText('DIRECT ')
  await editor.getByText('保存',{exact:true}).waitFor()
  await button('保存').click()
  await editor.getByText('已保存',{exact:true}).waitFor()
  const body=xml(await savedDoc(id,review))
  assert.match(body,/DRAFT/)
  assert.match(body,/FINAL/)
  const inserts=[...body.matchAll(/<w:ins\b[^>]*>([\s\S]*?)<\/w:ins>/g)].map(m=>m[1]).join('')
  assert.match(inserts,/REVIEWED/)
  assert.doesNotMatch(inserts,/DIRECT/)
  assert.match(body,/DIRECT/)
  await closeOffice(page,id,review)
  await openFile(review)
  await editor.locator(ready).waitFor()
  await showReview()
  await button('编辑').waitFor()
  await closeOffice(page,id,review)
  await openFile(locked)
  await editor.locator(ready).waitFor()
  await editor.getByText('只读',{exact:true}).waitFor()
  await editor.getByLabel('缩放',{exact:true}).selectOption('125')
  await until(async()=>await editor.getByLabel('缩放',{exact:true}).inputValue()==='125','Read-only zoom failed',5000)
  assert.equal(await button('编辑').count(),0)
  assert.equal(await button('修订').count(),0)
  assert.equal(await button('工具栏切换').count(),0)
  assert.equal(await button('保存').count(),0)
  await button('更多').click()
  await button('下载原件').waitFor()
  assert.equal(await button('历史版本').count(),0)
  await screenshot(page,'word-protected')
  await button('下载原件').press('Escape')
  await closeOffice(page,id,locked)
  console.log('Word direct and tracked edits, persistence, narrow view and protection passed')
}

async function switchPart(page,paper,picker,part) {
  const response=page.waitForResponse(r=>r.url().endsWith('/office/edit') &&
    r.request().postDataJSON().event?.op==='part')
  await picker.selectOption(String(part))
  const state=await (await response).json()
  assert.equal(state.part,part)
  await paper.locator('canvas[data-frame="'+state.frame+'"]').waitFor()
  return state
}

function sheetFields(page) {
  const editor=page.locator('.wo-editor[data-format="xlsx"]:visible')
  const address=editor.getByLabel('名称框',{exact:true})
  const cell=editor.getByLabel('输入值或公式',{exact:true})
  async function select(name,value=name) {
    await address.fill(name)
    await address.press('Enter')
    await until(async()=>await address.inputValue()===name && await cell.inputValue()===value,'Wrong value for '+name,8000)
    await editor.getByRole('gridcell',{name:new RegExp('^'+name+','),selected:true}).waitFor({state:'attached'})
  }
  return {editor,address,cell,select}
}

async function checkGrid(page,id,openFile,screenshot) {
  const {editor,address,cell,select}=sheetFields(page)
  const gridView=editor.getByTestId('xlsx-scroll')
  async function inspect() {
    // Verify the rendered F47 fill independently of the editor's accessibility grid.
    const {data,info}=await sharp(await gridView.screenshot({scale:'css'})).removeAlpha().raw().toBuffer({resolveWithObject:true})
    let left=info.width,right=0,top=info.height,bottom=0
    for(let i=0;i<data.length;i+=info.channels) {
      if(data[i]>190 && data[i+1]<70 && data[i+2]<70) {
        const x=(i/info.channels)%info.width,y=Math.floor(i/info.channels/info.width)
        left=Math.min(left,x)
        right=Math.max(right,x+1)
        top=Math.min(top,y)
        bottom=Math.max(bottom,y+1)
      }
    }
    if(right<=left || bottom<=top) return
    const box=await gridView.boundingBox()
    return {x:box.x+(left+right)/2,y:box.y+(top+bottom)/2}
  }
  await openFile(grid)
  await editor.locator(ready).waitFor()
  await select('F47')
  await until(inspect,'Missing F47 fill after scrolling',8000)
  const zoom=editor.getByLabel('缩放',{exact:true})
  const original=await savedDoc(id,grid)
  await zoom.selectOption('125')
  await until(async()=>await zoom.inputValue()==='125' && await inspect(),'Lost F47 after zoom',8000)
  await screenshot(page,'excel-f47')
  await zoom.selectOption('fit')
  await until(async()=>Number(await zoom.inputValue())<100 &&
    await gridView.evaluate(e=>e.scrollWidth<=e.clientWidth) && await inspect(),'Sheet did not fit',8000)
  assert.equal(await address.inputValue(),'F47')
  await zoom.selectOption('100')
  await until(async()=>await zoom.inputValue()==='100','Could not reset sheet zoom',5000)
  assert.deepEqual(await savedDoc(id,grid),original)
  const viewport=page.viewportSize()
  await page.emulateMedia({colorScheme:'dark'})
  await page.setViewportSize({width:1250,height:760})
  await select('F49')
  const red=await until(inspect,'Missing F47 fill after resizing',8000)
  await screenshot(page,'excel-f47-dark')
  await page.mouse.click(red.x,red.y)
  await until(async()=>await address.inputValue()==='F47' && await cell.inputValue()==='F47','Wrong cell on click',5000)
  await cell.fill('CHECKED')
  await cell.press('Enter')
  await editor.getByText('保存',{exact:true}).waitFor()
  await editor.getByRole('button',{name:'保存',exact:true}).click()
  await editor.getByText('已保存',{exact:true}).waitFor()
  await closeOffice(page,id,grid)
  await page.setViewportSize(viewport)
  await page.emulateMedia({colorScheme:'light'})
  await openFile(grid)
  await editor.locator(ready).waitFor()
  await editor.getByRole('tab',{name:'任务',exact:true}).click()
  await select('A1','跟进人')
  await editor.getByRole('tab',{name:'月度业绩',exact:true}).click()
  await select('F46')
  await select('F48')
  await select('F49')
  await select('F50')
  await select('F47','CHECKED')
  await until(inspect,'Missing saved F47 fill',8000)
  await closeOffice(page,id,grid)
  console.log('XLSX rendered fill, cursor, click and saved cell agree after scrolling and resizing')
}

async function editWorkbook(page,id,openFile,screenshot,fromCard=false) {
  const {editor,cell,select}=sheetFields(page)
  const formula='=SUM(B2:B3)'
  const amount=fromCard?'438':'338'
  await openFile(sheet)
  await editor.locator(ready).waitFor()
  await select('B2',fromCard?'338':'210')
  await cell.fill(amount)
  await cell.press('Enter')
  await select('B4',fromCard?formula:'0')
  if (!fromCard) {
    await cell.fill(formula)
    await cell.press('Enter')
  }
  await editor.getByRole('button',{name:'保存',exact:true}).click()
  await editor.getByText('已保存',{exact:true}).waitFor()
  const body=xml(await savedDoc(id,sheet),'xl/worksheets/sheet1.xml')
  assert.equal(body.match(/<c r="B2"[^>]*><v>(\d+)<\/v><\/c>/)?.[1],amount)
  assert.equal(body.match(/<c r="B4"[^>]*><f[^>]*>SUM\(B2:B3\)<\/f><v>(\d+)<\/v><\/c>/)?.[1],fromCard?'620':'520')
  await closeOffice(page,id,sheet)
  await openFile(sheet)
  await editor.locator(ready).waitFor()
  await select('B2',amount)
  await select('B4',formula)
  await screenshot(page,fromCard?'excel-card-reopened':'excel-reopened')
  if (!fromCard) {
    const prior = await savedDoc(id,sheet)
    await run(id,'/opt/workthink/office-env/bin/python','-c',[
      'import sys, openpyxl',
      'book = openpyxl.load_workbook(sys.argv[1])',
      'book.active["B4"] = "=B2+B3"',
      'book.save(sys.argv[1])',
    ].join('\n'),workspace+sheet)
    const undo = editor.getByRole('button',{name:'撤销外部修改'})
    await undo.waitFor()
    await editor.locator(ready).waitFor()
    await select('B4','=B2+B3')
    await undo.click()
    await editor.getByText('已撤销外部修改并保存。').waitFor()
    await editor.locator(ready).waitFor()
    await select('B4',formula)
    assert.deepEqual(await savedDoc(id,sheet),prior)
    console.log('Python workbook refresh and exact rollback kept the employee’s edits')
  }
  await closeOffice(page,id,sheet)
  console.log('XLSX cell, formula, cached total, selection and reopen passed')
}

async function selectedLine(page) {
  await page.keyboard.press('Home')
  const selected=page.waitForResponse(r=>r.url().endsWith('/office/edit') &&
    r.request().postDataJSON().event?.key==='End' && r.request().postDataJSON().event.shift)
  await page.keyboard.press('Shift+End')
  const {id,sessionId}=(await selected).request().postDataJSON()
  return page.evaluate(async data=>{
    const r=await fetch('/workthink/office/edit',{method:'POST',body:JSON.stringify(data),
      headers:{'Content-Type':'application/json','X-Workthink-Office':'1'}})
    if (!r.ok) throw Error('Cannot read selected line: '+r.status)
    return (await r.json()).text.trim()
  },{id,sessionId,action:'selection'})
}

async function editSlides(page,id,openFile,screenshot,fromCard=false) {
  const editor=page.locator('.wo-editor[data-format="pptx"]:visible')
  const picker=editor.getByLabel('幻灯片',{exact:true})
  const paper=editor.locator('.wo-paper[data-rendered="true"]')
  async function selectTitle() {
    const box=await paper.boundingBox()
    await paper.dblclick({position:{x:box.width*.112,y:box.height*.18}})
    return selectedLine(page)
  }
  const switchTo=part=>switchPart(page,paper,picker,part)
  const original=await savedDoc(id,deck)
  await openFile(deck)
  await paper.waitFor()
  assert.equal(await picker.inputValue(),'0')
  assert.equal(await picker.locator('option').count(),2)
  assert.equal((await switchTo(1)).dirty,false)
  const before=fromCard?'下月重点项目':'下月工作安排'
  const after=fromCard?'季度复核计划':'下月重点项目'
  assert.equal(await selectTitle(),before)
  await page.keyboard.insertText(after)
  const save=editor.getByRole('button',{name:'保存',exact:true})
  await save.waitFor()
  assert((await switchTo(0)).dirty)
  assert((await switchTo(1)).dirty)
  assert.deepEqual(await savedDoc(id,deck),original)
  await save.click()
  await editor.getByText('已保存',{exact:true}).waitFor()
  const bytes=await savedDoc(id,deck)
  assert.match(xml(bytes,'ppt/slides/slide1.xml'),/月度经营简报/)
  const second=xml(bytes,'ppt/slides/slide2.xml')
  assert(second.includes(after) && !second.includes(before))
  await closeOffice(page,id,deck)
  await openFile(deck)
  await paper.waitFor()
  assert.equal((await switchTo(1)).dirty,false)
  await screenshot(page,fromCard?'pptx-card-reopened':'pptx-reopened')
  assert.equal(await selectTitle(),after)
  await closeOffice(page,id,deck)
  console.log('PPTX slide switching, unsaved text, save and reopen passed')
}

export async function checkOfficeCards(page,id,screenshot) {
  if (!native) return
  const button=name=>page.getByRole('button',{name,exact:true})
  const draft=page.locator('[data-composer-input]:visible')
  await draft.click()
  await page.keyboard.insertText('交付三份办公文件')
  await button('发送消息').click()
  await page.getByText('已交付三份办公文件。',{exact:true}).first().waitFor({timeout:35000})
  const title='海棠验收月报'
  const {sessionId}=(await rpc(page,'session/list',{_request:{}})).items.find(s=>!s.blank)
  await rpc(page,'session/rename',{request:{sessionId,title}})
  async function openCard(name) {
    const card=page.locator('[data-presented-file]').filter({hasText:name})
    await card.getByRole('button',{name:/^在侧边栏预览 /}).first().click()
    await page.locator('.wo-editor:visible').locator(name===deck ? '.wo-paper[data-rendered="true"]' : ready).waitFor()
    assert.equal(await page.getByRole('tab').filter({hasText:name}).count(),1)
  }
  await editWorkbook(page,id,openCard,screenshot,true)
  await editSlides(page,id,openCard,screenshot,true)
  await openCard(doc)
  const input=page.getByRole('textbox',{name:'文档输入'})
  const original=await savedDoc(id)
  assert.match(xml(original),/PILOT-A-EDIT/)
  await input.press('Control+End')
  await input.press('Enter')
  await page.keyboard.insertText('CARD-EDIT')
  await page.locator('.wo-browser:visible').getByText('保存',{exact:true}).waitFor()
  await draft.drop({files:{name:'keep.csv',mimeType:'text/csv',buffer:Buffer.from('数量\n42\n')}})
  const attachment=page.locator('div[title="keep.csv"]').getByText(/^CSV /)
  await attachment.waitFor()
  const viewport=page.viewportSize()
  const sidebar=page.locator('[data-sidebar-opener]:visible')
  const showSidebar=async()=>{if(await sidebar.isVisible()) await sidebar.click()}
  const library=page.getByRole('dialog',{name:'技能库'})
  const checkDraft=async text=>{
    await draft.waitFor()
    assert.equal((await draft.innerText()).trim(),text)
    await attachment.waitFor()
    await until(async()=>xml(await savedDoc(id)).includes('CARD-EDIT'),'Draft on the file card was lost',12000)
  }
  for (const [width,scheme] of [[1440,'light'],[390,'light'],[1440,'dark'],[390,'dark']]) {
    await page.setViewportSize({width,height:viewport.height})
    await page.emulateMedia({colorScheme:scheme})
    if (width===390 && await button('收起右侧边栏').isVisible()) await button('收起右侧边栏').click()
    await draft.click()
    await page.keyboard.insertText('保留工作草稿')
    await showSidebar()
    await button('搜索会话').click()
    await page.getByPlaceholder('搜索会话名称').fill('海棠验收')
    await page.getByLabel('搜索结果').first().getByText(title).first().click()
    await checkDraft('保留工作草稿')
    await showSidebar()
    await button('技能库').click()
    await library.getByRole('button',{name:'使用 清洗表格',exact:true}).click()
    await library.waitFor({state:'hidden'})
    if (width===390) {
      if (await button('收起侧边栏').isVisible()) await button('收起侧边栏').click()
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-sidebar-mask]')).opacity==='0')
    }
    await checkDraft('/wt-clean 保留工作草稿')
    await screenshot(page,'draft-'+width+'-'+scheme)
    await showSidebar()
    await button('应用').click()
    await button('添加 MCP 服务器').waitFor()
    await showSidebar()
    await page.getByText(title,{exact:true}).first().click()
    await checkDraft('/wt-clean 保留工作草稿')
    await until(async()=>{
      await draft.click()
      await draft.press('Escape')
      await draft.press('Control+a')
      await draft.press('Backspace')
      return !(await draft.innerText()).trim()
    },'Failed to clear skill command',5000)
  }
  await page.setViewportSize(viewport)
  await page.emulateMedia({colorScheme:'light'})
  if (await button('打开右侧边栏').isVisible()) await button('打开右侧边栏').click()
  await button('保存').click()
  await page.locator('.wo-editor:visible').getByText('已保存',{exact:true}).waitFor()
  assert.match(xml(await savedDoc(id)),/CARD-EDIT/)
  await closeOffice(page,id,doc)
  await openCard(doc)
  await reopenedWord(page,'CARD-EDIT')
  await closeOffice(page,id,doc)
  console.log('Delivery cards, session search, skill draft, attachment and Word autosave passed in wide/narrow light/dark layouts')
}

export async function exerciseOffice(a, b, id, other, screenshot) {
  const {page} = a
  await page.getByRole('button',{name:'选择工作区',exact:true}).filter({hasText:'默认工作区'}).waitFor()
  const web = createServer((req,res)=>{
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'})
    res.end('<!doctype html><title>指标</title><h1>指标说明</h1><p>测试口径</p>')
  })
  web.listen(0,'127.0.0.1')
  await once(web,'listening')
  try {
    const site = 'http://127.0.0.1:' + web.address().port + '/terms'
    await page.getByRole('button',{name:'打开右侧边栏'}).click()
    await page.getByRole('button',{name:/^浏览器/}).first().click()
    const address = page.getByLabel('输入 HTTP(S) 地址',{exact:true})
    await address.fill(site)
    await address.press('Enter')
    await page.frameLocator('iframe[src$="/terms"]').getByRole('heading',{name:'指标说明'}).waitFor()
    async function openFile(name) {
      await page.getByRole('button',{name:'新标签页',exact:true}).click()
      const files = page.getByRole('button',{name:/^文件 浏览工作区文件树/})
      const item = page.getByRole('button',{name}).first()
      await files.or(item).first().waitFor()
      if (await files.isVisible()) await files.click()
      await item.click()
    }
    const invoice = await savedDoc(id,pdf)
    await openFile(pdf)
    await page.locator('[data-pdf-page="1"] canvas[role="img"]:visible').waitFor()
    assert.equal(await page.locator('.wo-editor:visible').count(),0)
    await screenshot(page,'pdf-preview')
    await page.getByRole('tab').filter({hasText:pdf}).locator('[data-dockkit-tab-close]').click()
    assert.deepEqual(await savedDoc(id,pdf),invoice)
    if (native) {
      await checkRevisions(page,id,openFile,screenshot)
      await checkGrid(page,id,openFile,screenshot)
      await openFile(table)
      await checkPagedTable(page,name=>screenshot(page,name))
      assert.match(xml(await savedDoc(id,table)),/CHECKED/)
      await closeOffice(page,id,table)
      await openFile(table)
      await reopenedWord(page,'CHECKED')
      await closeOffice(page,id,table)
      await editWorkbook(page,id,openFile,screenshot)
      await editSlides(page,id,openFile,screenshot)
    } else {
      assert.equal(await page.locator('link[data-workthink-office]').count(),0)
      // Exercise a script-produced workbook with an explicit default row height.
      const report='pilot-a-preview.xlsx'
      await run(id,'python','-c',`from openpyxl import load_workbook
book=load_workbook('${workspace+sheet}')
book.active.sheet_format.defaultRowHeight=15
book.active['B4']=book.active['B2'].value+book.active['B3'].value
book.save('${workspace+report}')`)
      for(const name of [report,deck,doc]) {
        const original=await savedDoc(id,name)
        await openFile(name)
        const preview=page.locator('[data-document-preview="@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office"]:visible')
        if(name===report) {
          await preview.getByText('月度业绩',{exact:true}).first().waitFor()
          // The read-only grid announces the selected cell via a screen-reader alert.
          const canvas=preview.locator('[data-excel-preview] canvas').first()
          await canvas.waitFor()
          const box=await canvas.boundingBox()
          await page.mouse.click(box.x+244,box.y+92) // B4 on the overlay above the canvas
          await preview.getByRole('alert').filter({hasText:/\b392\b/}).first().waitFor({state:'attached'})
        } else {
          await preview.locator('[data-pdf-page="1"] canvas[role="img"]').waitFor({timeout:75000})
          if(name===deck) await preview.getByText('月度经营简报',{exact:true}).first().waitFor()
          assert.equal(await page.locator('.wo-editor').count(),0)
        }
        assert.equal(await preview.locator('[data-textpreview-failed]').count(),0)
        await screenshot(page,name.split('.').at(-1)+'-preview')
        await page.getByRole('tab').filter({hasText:name}).locator('[data-dockkit-tab-close]').click()
        assert.deepEqual(await savedDoc(id,name),original)
      }
      console.log('Read-only DOCX, XLSX and PPTX previews preserved the original bytes')
    }
    if (native) {
      const editor=page.locator('.wo-browser:visible')
      const [opened]=await Promise.all([
        page.waitForResponse(r=>officeAction(r,'open')),
        openFile(doc),
        editor.locator(ready).waitFor({timeout:45000}),
      ])
      const {sessionId,engine}=opened.request().postDataJSON()
      assert.equal(engine,'better')
      const {id:editorId}=await opened.json()
      assert(editorId)
      const denied=await b.page.evaluate(async data=>(await fetch('/workthink/office/edit',{
        method:'POST',headers:{'Content-Type':'application/json','X-Workthink-Office':'1'},body:JSON.stringify(data),
      })).status,{id:editorId,sessionId,action:'download'})
      assert.equal(denied,410)
      assert(onlyRuntime(await docker(['top',id,'-eo','pid,comm'])))
      const input=editor.getByRole('textbox',{name:'文档输入'})
      await input.press('Control+End')
      await input.press('Enter')
      await page.keyboard.insertText('PILOT-A-EDIT')
      await editor.getByText('保存',{exact:true}).waitFor()
      // Switching the global main panel must not discard an unsaved editor.
      await page.getByRole('button',{name:'应用',exact:true}).click()
      await page.getByRole('button',{name:'添加 MCP 服务器',exact:true}).waitFor()
      await page.getByText('新会话',{exact:true}).last().click()
      await editor.locator(ready).waitFor()
      await until(()=>checkSaved(id),'DOCX edits did not reach the personal volume',12000)
      await editor.getByText('已保存',{exact:true}).waitFor()
      await screenshot(page,'word')
      // Inline edits must keep any existing composer draft.
      await page.locator('[data-composer-input]:visible').click()
      await page.keyboard.insertText('请分析这份表格')
      await rewriteTitle(page,id,screenshot)
      assert.deepEqual([...a.traffic.failures],[])
      const original=await savedDoc(id)
      for (const status of [403,413,500]) {
        const message='模拟打开失败 '+status
        await page.route('**/workthink/office/edit',route=>route.fulfill({status,json:{message}}),{times:1})
        if (status===403) await openFile(doc)
        else await editor.getByRole('button',{name:'重新打开',exact:true}).click()
        await editor.getByText(message,{exact:true}).waitFor()
        assert.equal(await editor.getByRole('textbox',{name:'文档输入'}).count(),0)
        assert(a.traffic.failures.delete(status+' /workthink/office/edit'))
      }
      await editor.getByRole('button',{name:'重新打开',exact:true}).click()
      await editor.locator(ready).waitFor()
      assert.deepEqual(await savedDoc(id),original)
      await closeOffice(page,id,doc)
    }
    await page.getByRole('button',{name:'收起右侧边栏',exact:true}).click()
    console.log('Sidebar browser and',native?'BetterOffice edits':'read-only previews','verified for the correct employee')
  } finally { web.close() }

  const draft = page.locator('[data-composer-input]:visible')
  await draft.drop({files:{name:'pilot-a-data.csv',mimeType:'text/csv',
    buffer:Buffer.from('月份,数量\n一月,25\n二月, 75 \n退款,-13\n')}})
  await page.locator('div[title="pilot-a-data.csv"]').getByText(/^CSV /).waitFor()
  if (native) assert.match(await draft.innerText(),/请分析这份表格/)
  else {
    await draft.click()
    await page.keyboard.insertText('请分析这份表格')
  }
  await page.getByRole('button',{name:'发送消息',exact:true}).click()
  const finished = page.getByText('汇总已完成，合计为 87。',{exact:true}).first()
  const blocked = page.locator('[data-approval-key]:visible').or(page.getByText('工具测试未完成。',{exact:true}))
  await finished.or(blocked).first().waitFor({timeout:35000})
  assert(await finished.isVisible(),'Native Bash should install offline pip and npm packages within policy without a command prompt')
  await page.locator('[data-presented-file]').filter({hasText:'pilot-a-summary.csv'}).first().waitFor()
  const csv = await run(id,'cat','/home/workthink/.workthink/workspaces/default-workspace/pilot-a-summary.csv')
  assert.equal(csv.replaceAll('\r',''),'记录数,数量合计\n3,87')
  await checkTools(id,other)
  await screenshot(page,'python')
  const link = page.getByRole('link',{name:'下载文件',exact:true}).first()
  const [saved] = await Promise.all([page.waitForEvent('download'),link.click()])
  assert.equal(await saved.failure(),null)
  assert.equal(saved.suggestedFilename(),'pilot-a-summary.csv')
  assert.equal((await readFile(await saved.path(),'utf8')).trim(),csv)
  const coordinates = await link.getAttribute('href')
  // Unknown and not-yet-committed cards are indistinguishable for this owner.
  assert.equal(await b.page.evaluate(async url=>(await fetch(url)).status,coordinates),409)
  console.log('Employee browser downloaded the advertised CSV and verified its contents')
  assert(!b.traffic.frames.some(text=>/pilot-a-data|PILOT-A-EDIT|WT_TOTAL|personal_python_demo/.test(text)))
  assert(!a.traffic.frames.some(text=>text.includes('pilot-b')))
  console.log('Uploaded CSV aggregated to 87 in a verified result file and delivery card via autonomous pip and Python')
  return coordinates
}
