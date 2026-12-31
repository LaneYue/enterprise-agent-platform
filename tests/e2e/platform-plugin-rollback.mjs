// Local BuildKit + a disposable platform. The normal release tag is read only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { publishTable,setDataAccess } from '../../apps/admin/src/data.mjs'
import { modifySkill } from '../../apps/platform/src/skills.mjs'
import { compose,database,docker,managedImage } from '../../apps/scheduler/src/deployment.mjs'
import { inspect } from '../../apps/scheduler/src/docker.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { buildPluginRollback } from '../../apps/scheduler/src/plugin-rollback.mjs'
import { upgrade,rollback } from '../../apps/scheduler/src/upgrade.mjs'
import { word,xml } from '../office/fixtures.mjs'
import { employee } from './employee.mjs'
import { rpc } from './mcp-fixture.mjs'
import { installAdapter } from './offline-model.mjs'
import { withLab,until } from './platform-lab.mjs'

const stable=(await inspect('image',managedImage)).Id
const trial='workthink-managed:qa-plugins-'+randomUUID()
const temporary=new Map()

// A reproducible next release, even on the first split commit.
// Only alter observable assets. Both versions still use real editing and present.
async function candidates() {
  assert(!await inspect('image',trial))
  await docker(['build','--pull=false','--network=none','--tag',trial,'-'],{timeout:180000,input:`
FROM ${managedImage}
USER root
RUN echo '.wo-editor{--rollback-version:2}' >> plugins/office-editor/web/office.css && \\
    sed -i 's/应用同步暂不可用/新版应用同步暂不可用/g' plugins/apps/index.js && \\
    sed -i 's/workthink 文件交付规则/workthink 新版交付验收/g' plugins/delivery/delivery.js
USER workthink
`})
  const both=(await inspect('image',trial)).Id
  temporary.set(trial,both)
  const hashes=async id=>(await docker(['run','--pull=never','--rm','--network','none','--read-only',
    '--entrypoint','sh',id,'-ec','find plugins -type f -print0 | sort -z | xargs -0 sha256sum'])).split('\n')
  const [before,after]=await Promise.all([hashes(stable),hashes(both)])
  const restore=async name=>{
    const {tag,id}=await buildPluginRollback(name,stable,trial)
    temporary.set(tag,id)
    const selected=line=>line.includes('  plugins/'+name+'/')
    assert.notDeepEqual(after.filter(selected),before.filter(selected))
    assert.deepEqual((await hashes(id)).sort(),[...after.filter(line=>!selected(line)),...before.filter(selected)].sort())
    return id
  }
  await restore('apps')
  console.log('Verified application plugin rollback, all other plugin files unchanged')
  return {both,office:await restore('office-editor'),delivery:await restore('delivery')}
}

async function exercise(lab,{both,office,delivery}) {
  const {cfg,pool}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  let db=pool,sessionId,page
  try {
    const user=await employee(browser,lab,'plugin-pilot')
    const initial=await lab.row(user.name)
    const gateway=(await inspect('container',await compose(cfg,['ps','-q','gateway']))).Image
    const state=async()=>(await db.query('SELECT * FROM workspaces WHERE id=$1',[initial.id])).rows[0]
    const filename='/home/workthink/.workthink/workspaces/default-workspace/review.docx'
    await docker(['exec','-i',initial.container_id,'sh','-ec','base64 -d > "$1"','sh',filename],
      {input:Buffer.from(word(['原稿'])).toString('base64')})
    await installAdapter(lab,initial,'delivery')
    await restartConfiguredWorkspace(cfg,db,initial)
    await modifySkill(db,await state(),{action:'save',name:'my-recap',title:'合成复核',description:'检查合计',content:'复核合计。'})
    const table=join(cfg.state,'regional.json')
    await writeFile(table,JSON.stringify({name:'regional',title:'回款',description:'合成验收',fields:['地区','金额'],records:[['华东',42]]}))
    await publishTable(db,table)
    await setDataAccess(db,{login:user.name,name:'regional',revision:1,enabled:true})
    const versions=[]
    const read=async id=>Buffer.from(await docker(['exec',id,'base64','-w','0',filename]),'base64')
    let current=await read(initial.container_id)
    async function check(image,native=true) {
      page=await user.open()
      const w=await state()
      assert.equal(w.volume_id,initial.volume_id)
      assert.equal(w.owner_id,initial.owner_id)
      assert.equal((await inspect('container',w.container_id)).Image,image)
      assert.equal((await inspect('container',await compose(cfg,['ps','-q','gateway']))).Image,gateway)
      assert.deepEqual(await read(w.container_id),current)
      const button=name=>page.getByRole('button',{name,exact:true})
      for(const name of ['技能库','文件记录','搜索会话'])await button(name).waitFor()
      assert.equal(await page.locator('link[data-workthink-office]').count(),Number(native))
      const n=versions.length+1
      await page.locator('[data-composer-input]:visible').click()
      await page.keyboard.insertText('QA-PLUGIN-'+n)
      await button('发送消息').click()
      const message=await page.getByText(/^第\d+次 (新版|原版|缺失)交付|^交付或工具目录异常$/).nth(n-1).innerText()
      assert.equal(message,`第${n}次 ${image===both||image===office?'新版':'原版'}交付 ${native?'原生':'备用'}编辑`)
      sessionId??=(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
      const {records}=await rpc(page,'session/events',{request:{address:{kind:'session',sessionId}}})
      assert(records.some(r=>JSON.stringify(r.event).includes('QA-PLUGIN-'+n)))
      const skills=(await rpc(page,'skills/list',{request:{sessionId}})).skills
      assert.equal(skills.filter(t=>t.name==='my-recap').length,1)
      const cards=page.locator('[data-presented-file]')
      assert.equal(await cards.count(),n)
      versions.push(current)
      await until(async()=>(await db.query("SELECT 1 FROM file_versions WHERE kind='result'")).rowCount>=n,'Archive missing')
      const files=(await db.query("SELECT id,batch,revision FROM file_versions WHERE kind='result' ORDER BY revision")).rows
      assert.equal(files.length,n)
      assert.equal(new Set(files.map(f=>f.batch)).size,n)
      for(const [index,file] of files.entries()){
        assert.equal(file.revision,index+1)
        const data=await page.evaluate(async id=>Array.from(new Uint8Array(await (await fetch('/platform/files/'+id)).arrayBuffer())),file.id)
        assert.deepEqual(Buffer.from(data),versions[index])
      }
      if(native) {
        await cards.last().getByRole('button',{name:/^在侧边栏预览 /}).click()
        const editor=page.locator('.wo-editor[data-format=docx]:visible')
        await editor.locator('.wo-better[data-ready=true]').waitFor({timeout:30000})
        const version=await editor.evaluate(el=>getComputedStyle(el).getPropertyValue('--rollback-version').trim())
        assert.equal(version,image===both||image===delivery?'2':'')
        const input=editor.getByRole('textbox',{name:'文档输入'})
        await input.press('Control+End')
        await input.press('Enter')
        await page.keyboard.insertText('EDIT-'+n)
        await page.keyboard.press('Control+s')
        await until(async()=>xml(await read(w.container_id)).includes('EDIT-'+n),'Document save failed')
        await editor.getByText('已保存',{exact:true}).waitFor()
        current=await read(w.container_id)
        assert(xml(current).includes('EDIT-'+n))
        await page.getByRole('tab').filter({hasText:'review.docx'}).locator('[data-dockkit-tab-close]').click()
        await editor.waitFor({state:'detached'})
      }
      await page.close()
      await until(async()=>{const s=await state();return !s.runtime_busy&&!s.archive_pending&&!s.archive_error},'Not settled')
      console.log(message,'原卷、会话、技能、数据授权、文档及历史下载一致')
    }
    async function swap(image,back) {
      await db.end()
      const id=back?await rollback(cfg,back):await upgrade(cfg,{personal:image})
      db=await database(cfg)
      return id
    }

    await check(stable)
    await swap(both)
    await check(both)
    const officeStep=await swap(office)
    await check(office)
    await swap(both,officeStep)
    await check(both)
    await swap(delivery)
    await check(delivery)
    process.env.WORKTHINK_OFFICE_EDITOR='preview'
    const fallback=await swap(delivery)
    await check(delivery,false)
    process.env.WORKTHINK_OFFICE_EDITOR='native'
    await swap(delivery,fallback)
    await restartConfiguredWorkspace(cfg,db,await state())
    await check(delivery)
  } catch(error) {
    if(page&&!page.isClosed())console.log((await page.locator('body').innerText()).slice(-400))
    throw error
  } finally {
    await browser.close()
    if(db!==pool&&!db.ended)await db.end()
  }
}

try {
  process.env.WORKTHINK_OFFICE_EDITOR='native'
  const variants=await candidates()
  await withLab(lab=>exercise(lab,variants))
} finally {
  for(const [tag,id] of temporary) {
    if((await inspect('image',tag))?.Id===id)await docker(['image','rm','--no-prune',tag])
  }
  assert.equal((await inspect('image',managedImage)).Id,stable)
}
