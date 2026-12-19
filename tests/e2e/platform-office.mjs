import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { fixture, docText, pythonFixture } from './fixtures.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { until } from './platform-lab.mjs'

const doc = 'pilot-a-sales.docx'
const docPath = '/home/workthink/.workthink/workspaces/default-workspace/' + doc
const run = (id,...args) => docker(['exec',id,...args])

// The harness writes only into the synthetic pilot's private test container.
// The model adapter is never present in a deployment image.
export async function prepareOffice(id) {
  const input = [pythonFixture({sales:true}),
    "const path = join(options.home,'workspaces','default-workspace')",
    "writeFileSync(join(path,'" + doc + "'),Buffer.from('" + Buffer.from(fixture()).toString('base64') + "','base64'))",
  ].join('\n')
  await docker(['exec','-i',id,'/usr/local/bin/node','--input-type=module'],{input})
}

export async function checkSaved(id) {
  const encoded = await run(id,'base64','-w','0',docPath)
  return strFromU8(unzipSync(Buffer.from(encoded,'base64'))['word/document.xml']).includes('PILOT-A-EDIT')
}

export async function checkTools(id,other) {
  assert.equal(await run(id,'wt-sum'),'WT_TOTAL=100')
  assert.equal(await run(id,'cat','/home/workthink/result.txt'),'WT_TOTAL=100')
  await run(other,'sh','-ec','test ! -f "$HOME/result.txt" && ! command -v wt-sum && test ! -e "' + docPath + '"')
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
    await page.getByRole('button',{name:'新标签页',exact:true}).click()
    const files = page.getByRole('button',{name:/^文件 浏览工作区文件树/})
    const item = page.getByRole('button',{name:doc}).first()
    await files.or(item).first().waitFor()
    if (await files.isVisible()) await files.click()
    await item.click()
    await page.getByRole('textbox',{name:/SuperDoc body/}).waitFor({timeout:20000})
    await page.getByText(docText,{exact:true}).first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' PILOT-A-EDIT',{delay:35})
    // Switching the global main panel must not discard an unsaved editor.
    await page.getByRole('button',{name:'应用',exact:true}).click()
    await page.getByRole('button',{name:'添加 MCP 服务器',exact:true}).waitFor()
    await page.getByText('新会话',{exact:true}).last().click()
    await page.getByRole('textbox',{name:/SuperDoc body/}).waitFor()
    assert((await page.locator('body').innerText()).includes('PILOT-A-EDIT'))
    await page.getByRole('button',{name:'保存',exact:true}).click()
    await until(()=>checkSaved(id),'DOCX edits did not reach the personal volume',12000)
    await screenshot(page,'word')
    await page.getByRole('button',{name:'收起右侧边栏',exact:true}).click()
    console.log('Sidebar browser and native Word edits reached the correct employee volume')
  } finally { web.close() }

  const draft = page.locator('[data-composer-input]:visible')
  await draft.drop({files:{name:'pilot-a-data.csv',mimeType:'text/csv',
    buffer:Buffer.from('月份,数量\n一月,25\n二月, 75 \n退款,-13\n')}})
  await page.locator('div[title="pilot-a-data.csv"]').getByText(/^CSV /).waitFor()
  await page.getByRole('button',{name:'分析数据',exact:true}).click()
  await page.getByRole('button',{name:'发送消息',exact:true}).click()
  const finished = page.getByText('汇总已完成，合计为 87。',{exact:true}).first()
  const blocked = page.locator('[data-approval-key]:visible').or(page.getByText('工具测试未完成。',{exact:true}))
  await finished.or(blocked).first().waitFor({timeout:35000})
  assert(await finished.isVisible(),'Native Bash should run the fixed offline pip and Python test without a command prompt')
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
