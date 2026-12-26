// Only synthetic rows and one-off employee homes. No company data source.
import assert from 'node:assert/strict'
import { mkdir,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { strFromU8,unzipSync } from 'fflate'
import { publishTable,setDataAccess } from '../../apps/admin/src/data.mjs'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { reserveRelayPort } from '../../apps/scheduler/src/model-relay.mjs'
import { addWorkspace,employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { withLab,until } from './platform-lab.mjs'
import { workbook } from '../office/fixtures.mjs'

const output='output/playwright/data'
const live=process.argv[2]==='local-dsh'
if(process.argv[2]&&!live) throw Error('请使用默认的本地测试，或明确指定 local-dsh。')
const table={name:'regional',title:'区域回款',description:'合成测试，人民币金额，退货已记为负数。',
  fields:['流水','地区','金额'],records:[['0001','华东',162.19],['0002','华东',50.10],['0003','华北',-10.03]]}
await mkdir(output,{recursive:true})
const button=(node,name)=>node.getByRole('button',{name,exact:true})
const click=(node,name)=>button(node,name).click()
const sources=page=>page.evaluate(async()=>(await (await fetch('/platform/skills')).json()).sources)
async function probe(row,call=false) {
  const input=`import {readFile} from 'node:fs/promises'
    import {withDataClient} from '/opt/workthink/plugins/enterprise-tools/data.js'
    const config=JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))
    await withDataClient(config,undefined,async client=>{
      const {tools}=await client.listTools()
      let denied
      if (`+JSON.stringify(call)+`) {
        const result=await client.callTool({name:'regional',arguments:{revision:1}})
        denied=!!result.isError && !result.structuredContent
      }
      console.log(JSON.stringify({names:tools.map(t=>t.name),denied}))
    })`
  return JSON.parse(await docker(['exec','-i',row.container_id,'node','--input-type=module'],{input}))
}

// Keep explicit live runs single-shot. Cover both workspace layouts offline.
for(const custom of live?[false]:[false,true]) await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const name='data-authorized'
  let a,admin,enabled=false
  try {
    const [alice,bob]=await Promise.all([employee(browser,lab,name),employee(browser,lab,'data-other')])
    const first=await row(name)
    if(live) {
      await configureModel(cfg,pool,name,'local-dsh')
      enabled=true
    } else await installAdapter(lab,first,'data')
    await restartConfiguredWorkspace(cfg,pool,first)
    const file=join(cfg.state,'sample.json')
    await writeFile(file,JSON.stringify(table))
    const person=await row(name),other=await row(bob.name)
    a=await alice.open()
    if(custom) await addWorkspace(a,'newyork')
    const b=await bob.open()
    assert.deepEqual(await sources(a),[])
    assert.deepEqual(await probe(other,true),{names:[],denied:true})
    admin=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
    await admin.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
    await admin.getByRole('link',{name:'进入管理后台'}).click()
    const line=admin.getByRole('row').filter({hasText:name})
    const dialog=admin.getByRole('dialog')
    await click(admin,'导入数据表')
    await dialog.getByLabel('数据文件').setInputFiles({name:table.title+'.xlsx',
      mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer:Buffer.from(workbook([table.fields,...table.records]))})
    await dialog.getByLabel('适用场景').fill(table.description)
    await dialog.getByLabel('数据标识').fill(table.name)
    await click(dialog,'核对明细')
    await dialog.getByLabel('工作表').selectOption('月度业绩')
    await click(dialog,'核对明细')
    await dialog.getByText('3 条数据',{exact:false}).waitFor({timeout:12000})
    await admin.screenshot({path:output+'/import.png'})
    await click(dialog,'确认登记')
    await dialog.waitFor({state:'hidden'})
    await assert.rejects(publishTable(pool,file),{status:409})
    assert.deepEqual(await sources(a),[])
    console.log('Manual XLSX selection, independent preview, explicit publication and default deny passed')
    const grant=async action=>{
      await click(line,'数据授权')
      await dialog.getByText('第 1 版',{exact:false}).waitFor()
      assert(!JSON.stringify(await admin.evaluate(async()=>(await fetch('/api/overview')).json())).includes('162.19'))
      await admin.screenshot({path:output+'/permission.png'})
      await Promise.all([admin.waitForResponse(resp=>resp.url().endsWith('/api/overview')),click(dialog,action)])
      await dialog.waitFor({state:'hidden'})
    }
    await grant('确认授权')
    assert.deepEqual((await sources(a)).map(s=>s.name),[table.name])
    assert.deepEqual(await sources(b),[])
    assert.deepEqual(await probe(person),{names:['regional']})
    assert.deepEqual(await probe(other,true),{names:[],denied:true})
    console.log('MCP tool discovery and invocation scoped to the approved account')
    await click(a,'技能库')
    const library=a.getByRole('dialog',{name:'技能库'})
    await click(library,'企业数据')
    await a.screenshot({path:output+'/employee.png'})
    await click(library,'使用 区域回款')
    await library.waitFor({state:'hidden'})
    const draft=a.locator('[data-composer-input]:visible')
    assert.match(await draft.innerText(),/wt-analysis.*regional/)
    await draft.click()
    await a.keyboard.press('Control+End')
    await a.keyboard.insertText('请调用已授权的 MCP 工具取第 1 版，在个人工作区用 wt-office analyze 按地区计算金额净额。交付一份含来源的分析汇总.xlsx，不外发。')
    await click(a,'发送消息')
    await until(async()=>{
      const result=await pool.query(`SELECT count(*)::int AS n FROM file_versions WHERE kind='result' AND owner_id=$1`,[person.owner_id])
      if((await a.locator('body').innerText()).includes('未取得数据副本')) throw Error('Tool result unavailable')
      if(await a.locator('[data-approval-key]:visible').count()) throw Error('Unexpected command approval')
      return result.rows[0].n
    },'No summary delivered',live?300000:46000)
    const {rows:results}=await pool.query(`SELECT name,bytes FROM file_versions WHERE kind='result' AND owner_id=$1`,[person.owner_id])
    assert.equal(results.length,1)
    if(!live) {
      const cwd=custom?'/home/workthink/newyork':'/home/workthink/.workthink/workspaces/default-workspace'
      await docker(['exec','-w',cwd,person.container_id,'sh','-ec',
        'test -s 企业数据-*/regional-v1.xlsx && test -s 分析汇总.xlsx'])
    }
    const zip=unzipSync(results[0].bytes)
    const sheet=strFromU8(zip['xl/worksheets/sheet1.xml'])
    for(const number of ['212.29','-10.03','202.26']) assert(sheet.includes('<v>'+number+'</v>'),number)
    assert(strFromU8(zip['xl/worksheets/sheet3.xml']).includes('0001'))
    await writeFile(output+'/分析汇总.xlsx',results[0].bytes)
    await a.locator('[data-presented-file]').first().waitFor()
    await a.screenshot({path:output+'/delivery.png'})
    console.log(custom?'newyork':'default','Native DSH + MCP + isolated Python + presented XLSX verified, net 202.26')
    await draft.click()
    await a.keyboard.insertText('请保留这段文字')
    const original=await draft.innerText()
    await click(a,'技能库')
    await click(library,'查看 区域回款')
    await button(library,'返回技能库').waitFor()
    await grant('确认撤销')
    await click(library,'使用 区域回款')
    await library.getByText('可用范围或版本已变更',{exact:false}).waitFor()
    assert.equal(await button(library,'查看 区域回款').count(),0)
    assert.equal(await draft.innerText(),original)
    await click(library,'关闭技能库')
    assert.deepEqual(await sources(a),[])
    assert.deepEqual(await probe(person,true),{names:[],denied:true})
    await setDataAccess(pool,{login:name,name:table.name,revision:1,enabled:true})
    await publishTable(pool,file,'1')
    assert.deepEqual(await probe(person,true),{names:[],denied:true})
    await assert.rejects(setDataAccess(pool,{login:name,name:table.name,revision:1,enabled:true}),{status:409})
    const facts=(await pool.query("SELECT kind FROM activity WHERE resource='regional@1'")).rows.map(r=>r.kind)
    for(const kind of ['data_read','data_denied','data_granted','data_revoked']) assert(facts.includes(kind))
    const {rows:[summary]}=await pool.query('SELECT count(*)::int n,sum(input_tokens+cached_tokens+output_tokens) AS tokens FROM model_usage')
    if(!live) assert.equal(summary.n,0)
    console.log('Revocation, stale revision protection and scoped audit passed',summary)
  } catch(error) {
    if (a) {
      console.log('Synthetic employee display', (await a.locator('body').innerText()).slice(-550))
      await a.screenshot({path:output+'/failure.png'}).catch(()=>{})
    }
    if(admin) await admin.screenshot({path:output+'/failure-admin.png'}).catch(()=>{})
    console.log((await pool.query("SELECT kind,resource FROM activity WHERE kind like 'data_%' ORDER BY seq DESC LIMIT 7")).rows)
    throw error
  } finally {
    if(enabled) await configureModel(cfg,pool,name,'off')
    await browser.close()
  }
},{beforeUp:live?reserveRelayPort:undefined})
