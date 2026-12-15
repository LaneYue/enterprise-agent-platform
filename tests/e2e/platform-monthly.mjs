// Explicit, paid verification. Uploaded rows and instructions are synthetic.
// Keep credentials with the host model relay and only save the QA outputs.
import assert from 'node:assert/strict'
import { mkdir,readFile } from 'node:fs/promises'
import { strFromU8,unzipSync } from 'fflate'
import { chromium } from 'playwright-core'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { reserveRelayPort,relayLive } from '../../apps/scheduler/src/model-relay.mjs'
import { setBudget } from '../../apps/scheduler/src/usage.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { employee,sendSheet } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'
import { workbook } from '../office/fixtures.mjs'

const source=process.argv[2]
if(source!=='local-dsh') throw Error('请明确指定 local-dsh 后再调用付费模型。')
const folder='output/playwright/monthly'
// openpyxl writes some inline strings as XML numeric character references.
const xml=bytes=>strFromU8(bytes).replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>
  String.fromCodePoint(n.startsWith('x')?parseInt(n.slice(1),16):Number(n)))
const rows=[
  ['流水号','区域','订单日期','退款日期','交易类型','金额'],
  ['0001','上海','2026-11-01','','收入',1789.53],
  ['0002','北京','2026-11-02','','收入',583.2],
  ['0003','北京','2026-10-22','2026-11-09','退款',38.17],
  ['0004','上海','2026-11-01','2026-12-03','退款',90.21],
  ['0005','北京','2026-11-08','','收入',31.53],
  ['0005','北京','2026-11-08','','收入',31.53],
]
const prompt='/wt-monthly 用「月度业绩」里的合成明细做 2026 年 11 月销售月报。整行重复取第一条，退款按实际退款月扣除，其他按订单日期，单位元。请用工作台内置的月报工具生成默认模板的 Excel、Word、PPT，复核金额后一次交付。仅使用本次附件和内置办公技能，不读取账号配置，不外发。'
const check=async(page,files)=>{
  const results=files.filter(f=>f.kind==='result')
  assert.deepEqual(results.map(f=>f.name).sort(),['月报.docx','月报.pptx','月报.xlsx'])
  for(const result of results) {
    const [download]=await Promise.all([page.waitForEvent('download'),page.evaluate(id=>{
      const a=document.createElement('a')
      a.href='/platform/files/'+id
      a.download=''
      a.click()
    },result.id)])
    const bytes=await readFile(await download.path())
    assert.equal(digest(bytes),result.sha256)
    await download.saveAs(folder+'/'+result.name)
    const archive=unzipSync(bytes)
    const contents=Object.keys(archive).filter(path=>/^(word\/(document|header\d+|footer\d+)|ppt\/slides\/slide\d+|xl\/(sharedStrings|worksheets\/sheet\d+))\.xml$/.test(path))
      .map(path=>xml(archive[path]).replace(/<[^>]+>/g,' ')).join(' ').replaceAll(',','')
    for(const value of ['上海','北京','1789.53','576.56','2366.09','2026-11']) assert(contents.includes(value),result.name+' missing '+value)
    if(result.name.endsWith('.xlsx')) {
      for(const item of ['汇总','核对清单','计入明细','来源明细','处理说明']) assert(xml(archive['xl/workbook.xml']).includes(item))
      assert(archive['xl/charts/chart1.xml'])
      const numbers=Array.from(xml(archive['xl/worksheets/sheet1.xml']).matchAll(/<c r="E([678])"[^>]*><v>([^<]*)<\/v>/g),m=>m[2])
      assert.deepEqual(numbers,['1789.53','576.56','2366.09'])
    }
  }
}

await mkdir(folder,{recursive:true})
await withLab(async lab=>{
  const {cfg,pool,row}=lab
  assert(await relayLive(cfg))
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const name='monthly-demo'
  let page,last=0,enabled=false
  try {
    const user=await employee(browser,lab,name)
    const {owner_id}=await row(name)
    await setBudget(pool,name,3000,'all')
    const record=await configureModel(cfg,pool,name,source)
    enabled=true
    await restartConfiguredWorkspace(cfg,pool,record)
    page=await user.open()
    const sheet=Buffer.from(workbook(rows))
    await sendSheet(page,sheet,prompt)
    await until(async()=>{
      const {rows:[usage]}=await pool.query(`SELECT count(*)::int AS calls,max(http_status) AS status FROM model_usage WHERE owner_id=$1`,[owner_id])
      if (usage.calls!==last) {console.log('Model calls',usage.calls,'HTTP',usage.status);last=usage.calls}
      if (last>40) throw Error('Unexpected number of steps')
      if (await page.locator('[data-approval-key]:visible').count()) throw Error('Unexpected command approval')
      if (/MISSING_CREDENTIAL|INVALID_CREDENTIAL|API_ERROR|HTTP (401|402|403)/.test(await page.locator('body').innerText()))
        throw Error('Model unavailable')
      return (await pool.query("SELECT count(*)::int n FROM file_versions WHERE owner_id=$1 AND kind='result'",[owner_id])).rows[0].n>=3
    },'No completed report batch',480000)
    await page.locator('[data-presented-file]').first().waitFor({timeout:60000})
    const entries=await page.evaluate(async()=>(await (await fetch('/platform/files')).json()).files)
    assert(entries.some(f=>f.kind==='original' && f.sha256===digest(sheet)))
    await check(page,entries)
    const {rows:[info]}=await pool.query(`SELECT count(*)::int AS calls,sum(estimate)/100000000.0 AS yuan FROM model_usage WHERE owner_id=$1`,[owner_id])
    console.log('Native slash task, one unchanged upload, three verified Office files, net 2366.09 CNY',info)
  } finally {
    if(page) await page.screenshot({path:folder+'/delivery.png'}).catch(()=>{})
    if(enabled) await configureModel(cfg,pool,name,'off')
    await browser.close()
  }
},{beforeUp:reserveRelayPort})
