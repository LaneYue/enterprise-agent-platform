import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'

await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const {cfg,pool,row}=lab
  const name='delivery-test'
  try{
    const user=await employee(browser,lab,name)
    const workspace=await row(name)
    await installAdapter(lab,workspace,'delivery')
    await restartConfiguredWorkspace(cfg,pool,workspace)
    const page=await user.open()
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText('请交付两份合成成果。')
    await page.getByRole('button',{name:'发送消息',exact:true}).click()
    const response=page.getByText(/^(两份成果已重新提交|未拦截错误路径|未成功重试|缺少全局路径提示)$/).first()
    await response.waitFor({timeout:40000}).catch(async err=>{
      console.log('Synthetic delivery state',(await page.locator('body').innerText()).slice(-430))
      throw err
    })
    assert.equal(await response.innerText(),'两份成果已重新提交')
    const {rows}=await until(async()=>{
      const data=await pool.query("SELECT name,batch,batch_size,revision FROM file_versions WHERE kind='result'")
      return data.rowCount>=2&&data
    },'Missing delivered files')
    assert.equal(rows.length,2)
    assert.equal(new Set(rows.map(r=>r.batch)).size,1)
    assert(rows.every(r=>r.batch_size===2&&r.revision===1))
    const cards=page.locator('[data-presented-file]')
    assert.equal(await cards.count(),2)
    for(const [file,expected] of [['report.txt','TEST42'],['data.csv','123']]){
      const [download]=await Promise.all([page.waitForEvent('download'),
        cards.filter({hasText:file}).first().getByRole('link',{name:'下载文件',exact:true}).click()])
      assert.equal((await readFile(await download.path(),'utf8')),expected)
    }
    await until(async()=>{
      const s=await row(name)
      return !s.runtime_busy&&!s.archive_pending&&!s.archive_error
    },'The failed attempt must not leave a sticky fault')
    console.log('Prompt, failed mixed batch, one autonomous retry, two downloads and healthy heartbeat verified')
  }finally{await browser.close()}
})
