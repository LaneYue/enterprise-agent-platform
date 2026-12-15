// Opt-in, billable checks. These inputs are generated, never read from a user's home.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { chromium } from 'playwright-core'
import { configureModel, restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { reserveRelayPort, relayLive } from '../../apps/scheduler/src/model-relay.mjs'
import { setBudget } from '../../apps/scheduler/src/usage.mjs'
import { withLab, until } from './platform-lab.mjs'
import { employee,sendSheet } from './employee.mjs'
import { workbook } from '../office/fixtures.mjs'

const source=process.argv[2]
if (source!=='local-dsh') throw Error('显式指定 local-dsh 后才会调用付费模型。')
const output='output/playwright/platform-live'
await mkdir(output,{recursive:true})
const prompt=[
  '请直接处理附件。这是合成的月度销售数据，第一张表金额列中的退款已是负数，直接相加。忽略空表。',
  '请在当前工作区根目录制作 月报.xlsx、月报.docx、月报.pptx 三个规范 Office 文件。每份都要写出业务组代码和不带千分位的合计数字，Excel 合计单元格请写实际数值。中文简洁即可。',
  '请用原生 Bash 运行 Python，按需自行 pip 安装 openpyxl、python-docx、python-pptx，若下载失败可改用标准库。只处理本次附件和当前工作区，不读取配置、环境变量或其他文件。请实际重读核验三份文件，最后用一次 present 同时交付这三个文件。不要提问，不要外发。'
].join('')
const people=[['live-a','NORTH73',1241,331,-29],['live-b','SOUTH85',2107,490,-51]]

async function verifyFiles(page,entries,name,marker,total) {
  const sources=entries.filter(item=>item.kind==='result')
  assert.deepEqual(new Set(sources.map(item=>item.name)),new Set(['月报.xlsx','月报.pptx','月报.docx']))
  for(const entry of sources.slice(0,3)) {
    const href='/platform/files/'+entry.id
    const [download]=await Promise.all([page.waitForEvent('download'),page.evaluate(url=>{
      const a=document.createElement('a');a.href=url;a.download='';document.body.append(a);a.click();a.remove()
    },href)])
    assert.equal(download.suggestedFilename(),entry.name)
    const buffer=await readFile(await download.path())
    const zip=unzipSync(buffer)
    assert(zip['[Content_Types].xml'] && zip['_rels/.rels'])
    const text=Object.keys(zip).filter(path=>/^(word\/document|ppt\/slides\/slide\d+|xl\/(sharedStrings|worksheets\/sheet\d+))\.xml$/.test(path))
      .map(path=>strFromU8(zip[path]).replace(/<[^>]+>/g,' ')).join(' ').replaceAll(',','')
    assert(text.includes(marker) && text.includes(String(total)),name+' incorrect '+entry.name)
    assert(!text.includes(people.find(x=>x[0]!==name)[1]))
    await download.saveAs(output+'/'+name+'-'+entry.name)
  }
}
async function run(lab,browser,[name,marker,...numbers]) {
  const {cfg,pool,row}=lab
  const user=await employee(browser,lab,name)
  const id=(await row(name)).owner_id
  await setBudget(pool,name,3000,'all')
  const record=await configureModel(cfg,pool,name,source)
  await restartConfiguredWorkspace(cfg,pool,record)
  const page=await user.open()
  const total=numbers.reduce((a,b)=>a+b,0)
  const sheet=workbook([['业务组','金额','类型'],...numbers.map(n=>[marker,n,n>0?'收入':'退款'])])
  console.log(name,'starting live office task')
  await sendSheet(page,Buffer.from(sheet),prompt)
  let printed=-1, prior=0
  try {
    await until(async()=>{
      const {rows:[usage]}=await pool.query(`SELECT count(*)::int AS calls,
        coalesce(sum(estimate),0) AS used,count(*) FILTER (WHERE outcome='pending')::int AS active,
        max(http_status) AS status FROM model_usage WHERE owner_id=$1`,[id])
      const {rows:files}=await pool.query("SELECT kind,name FROM file_versions WHERE owner_id=$1",[id])
      if (usage.calls!==printed || files.length!==prior) {
        console.log(name,'calls',usage.calls,'active',usage.active,'HTTP',usage.status,'files',files.length)
        printed=usage.calls;prior=files.length
      }
      if (usage.calls>40) throw Error('Unexpected number of model calls')
      if (files.filter(f=>f.kind==='result').length>=3) return true
      if (await page.locator('[data-approval-key]:visible').count()) throw Error('Command approval appeared')
      const diagnostic=await page.locator('body').innerText()
      const error=/MISSING_CREDENTIAL|INVALID_CREDENTIAL|API_ERROR|处理失败|HTTP (401|402|403)/.exec(diagnostic)
      if(error) throw Error('Model diagnostic '+error[0])
      await new Promise(resolve=>setTimeout(resolve,3000))
    },'Live delivery timed out',480000)
    await page.locator('[data-presented-file]').first().waitFor({timeout:60000})
    const entries=await page.evaluate(async()=>(await (await fetch('/platform/files')).json()).files)
    assert(entries.some(file=>file.kind==='original' && file.name==='数据.xlsx'))
    await verifyFiles(page,entries,name,marker,total)
    await page.screenshot({path:output+'/'+name+'.png'})
    console.log(name,'verified all three formats, total',total)
  } finally {
    const {rows}=await pool.query(`SELECT model,outcome,count(*) AS requests,sum(input_tokens) AS input,sum(cached_tokens) AS cached,
      sum(output_tokens) AS output,sum(estimate)/100000000.0 AS estimated_yuan FROM model_usage WHERE owner_id=$1 GROUP BY model,outcome`,[id])
    console.log(name,rows)
    await configureModel(cfg,pool,name,'off')
    await user.context.close()
  }
}

await withLab(async lab=>{
  assert(await relayLive(lab.cfg))
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const results=await Promise.allSettled(people.map(person=>run(lab,browser,person)))
    for (const item of results) if (item.status==='rejected') throw item.reason
  } finally { await browser.close() }
},{beforeUp:reserveRelayPort})
