import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { archive } from '../../apps/platform/src/files.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { compose,docker } from '../../apps/scheduler/src/deployment.mjs'
import { inspect,resources,RuntimeHost } from '../../apps/scheduler/src/docker.mjs'
import { reclaim } from '../../apps/scheduler/src/idle.mjs'
import { reachable } from '../../apps/scheduler/src/maintenance.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { addWorkspace,employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'

// Use separate disposable homes so quota, restart and revision checks are
// identical for provisioned, user-created and HOME workspaces.
for(const [location,cwd] of [
  ['默认工作区','/home/workthink/.workthink/workspaces/default-workspace'],
  ['自定义工作区','/home/workthink/newyork'],
  ['主目录','/home/workthink'],
]) await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const {cfg,pool,row}=lab
  const name='delivery-test'
  try{
    const user=await employee(browser,lab,name)
    const workspace=await row(name)
    await installAdapter(lab,workspace,'delivery')
    await restartConfiguredWorkspace(cfg,pool,workspace)
    const active=await row(name)
    // The session may read this source outside its workspace, but cannot create it there.
    await docker(['exec',active.container_id,'sh','-ec','printf TEST42 > "$HOME/report.txt"'])
    // The isolated account has room for the three-byte CSV but not the second file.
    await pool.query('UPDATE runtime_policy SET archive_mib=1')
    const filler=Buffer.alloc(1024*1024-4)
    await archive(pool,active,{kind:'original',name:'quota.bin',source:'test:quota',size:1,sha256:digest(filler)},filler)
    let page=await user.open()
    if(location==='自定义工作区') await addWorkspace(page,'newyork')
    if(location==='主目录') await addWorkspace(page)
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText('请在'+location+'交付两份合成成果。')
    await page.getByRole('button',{name:'发送消息',exact:true}).click()
    const response=page.getByText(/^(两份成果已重新提交|未拦截错误路径|未成功重试|缺少全局路径提示|命令退出状态异常)$/).first()
    await response.waitFor({timeout:40000}).catch(async err=>{
      console.log('Synthetic delivery state',(await page.locator('body').innerText()).slice(-430))
      throw err
    })
    assert.equal(await response.innerText(),'两份成果已重新提交')
    const checkTodos=async(complete=true)=>{
      const panel=page.getByTestId('todo-panel')
      const summary=panel.getByRole('button')
      await summary.filter({hasText:complete?/2 已完成$/:/1 已完成.*1 待处理$/}).waitFor()
      await summary.click()
      assert.deepEqual(await panel.locator('li').evaluateAll(items=>items.map(i=>[i.textContent,i.dataset.status])),
        [['生成明细','completed'],['交付报告',complete?'completed':'pending']])
      await summary.click()
    }
    await checkTodos()
    assert.equal(await page.locator('[data-approval-key]:visible').count(),0)
    await until(async()=>{
      const s=await row(name)
      return s.archive_error&&s.archive_pending===1
    },'Expected an interrupted batch')
    assert.equal((await pool.query("SELECT id FROM file_versions WHERE kind='result'")).rowCount,1)
    assert.equal(await page.locator('[data-presented-file]').count(),2)
    const before=await page.evaluate(async()=>{
      const history=await (await fetch('/platform/files')).json()
      const links=[...document.querySelectorAll('[data-workthink-download]')]
      return {results:history.files.filter(file=>file.kind==='result').length,
        cards:await Promise.all(links.map(async a=>(await fetch(a.href,{method:'HEAD'})).status))}
    })
    assert.deepEqual(before,{results:0,cards:[409,409]})
    await page.close()
    const markIdle=()=>pool.query("UPDATE workspaces SET last_active_at=now()-interval '36 hours' WHERE id=$1",[active.id])
    const checkProtected=async pending=>{
      const {rows:[policy]}=await pool.query('SELECT * FROM runtime_policy')
      assert(policy.auto_sleep)
      await markIdle()
      await reclaim(pool,new RuntimeHost(cfg),policy)
      const held=await row(name)
      assert.equal(held.archive_pending,pending)
      assert(held.runtime_busy)
      assert.equal(held.state,'ready')
      assert.equal(held.pending_at,null)
    }
    if(location==='默认工作区')await checkProtected(1)
    // Simulate a late edit and a process restart while the employee is away.
    // Only the immutable queued copy may appear in the final archive.
    await docker(['exec','-w',cwd,active.container_id,'sh','-ec',
      'test ! -e 成果 && test ! -e work && test -f 复核材料/report.txt && printf edited > 复核材料/report.txt'])
    // An operator-requested restart must protect the pending archive.
    // Reproduce an unplanned shutdown separately in this disposable home.
    await assert.rejects(restartConfiguredWorkspace(cfg,pool,active),{status:409})
    await docker(['stop','--time','15',active.container_id])
    await until(async()=>(await row(name)).state==='stopped','Interrupted container was not reconciled')
    const network=await inspect('network',resources(cfg.project,active,cfg.relayBridge).network)
    assert.deepEqual(Object.keys(network.Containers??{}),[])
    await compose(cfg,['restart','gateway'])
    await until(()=>reachable(cfg),'Gateway unreachable with an interrupted archive')
    const recovered=await user.wake()
    await docker(['exec',recovered.container_id,'sh','-ec','test -z "$(find /tmp -name check -path \"/tmp/workthink-session-*/check\")"'])
    await pool.query('UPDATE runtime_policy SET archive_mib=DEFAULT')
    const results=async()=>(await pool.query("SELECT id,name,batch,batch_size,revision FROM file_versions WHERE kind='result' ORDER BY id")).rows
    const rows=await until(async()=>{
      const data=await results()
      return data.length>=2&&data
    },'Missing delivered files')
    assert.deepEqual(rows.map(r=>r.name).sort(),['data.csv','report.txt'])
    assert.equal(new Set(rows.map(r=>r.batch)).size,1)
    assert(rows.every(r=>r.batch_size===2&&r.revision===1))
    const settled=()=>until(async()=>{
      const s=await row(name)
      return s.pulse_at&&!s.runtime_busy&&!s.archive_pending&&!s.archive_error
    },'The failed attempt must not leave a sticky fault')
    await settled()
    if(location==='默认工作区'){
      await markIdle()
      await until(async()=>{
        const s=await row(name)
        return s.state==='stopped'&&!s.sleep_until
      },'The recovered workspace did not sleep',60000)
      assert.equal((await pool.query("SELECT 1 FROM activity WHERE kind='idle_stopped' AND owner_id=$1 AND generation=$2",
        [recovered.owner_id,recovered.generation])).rowCount,1)
      const awake=await user.wake()
      assert.equal(awake.volume_id,recovered.volume_id)
      assert.equal(awake.container_id,recovered.container_id)
      assert.equal(awake.generation,recovered.generation+1)
      await settled()
    }
    page=await user.open()
    const cards=page.locator('[data-presented-file]')
    if(!await cards.count()) await page.getByText('合成交付',{exact:true}).first().click()
    await cards.nth(1).waitFor()
    assert.equal(await cards.count(),2)
    await checkTodos()
    for(const [file,expected] of [['report.txt','TEST42'],['data.csv','123']]){
      const [download]=await Promise.all([page.waitForEvent('download'),
        cards.filter({hasText:file}).first().getByRole('link',{name:'下载文件',exact:true}).click()])
      assert.equal((await readFile(await download.path(),'utf8')),expected)
    }
    if(location==='默认工作区'){
      assert.deepEqual(await results(),rows)
      console.log('Pending archive prevented sleep. After retry, idle sleep and wake preserved both original downloads without duplication.')
      for(const prompt of ['测试部分交付','测试手动停止']){
        await page.locator('[data-composer-input]:visible').click()
        await page.keyboard.insertText(prompt)
        await page.getByRole('button',{name:'发送消息',exact:true}).click()
        const stop=page.getByRole('button',{name:'停止生成',exact:true})
        if(prompt==='测试手动停止'){
          await page.getByText('等待手动停止').first().waitFor()
          const pulse=(await row(name)).pulse_at
          await until(async()=>{
            const s=await row(name)
            return s.pulse_at>pulse&&s.runtime_busy&&!s.archive_pending&&!s.archive_error
          },'Missing active-turn heartbeat after the previous batch settled',12000)
          await checkProtected(0)
          await stop.click()
        }else{
          await page.getByText('报告未交付',{exact:true}).first().waitFor()
          await cards.nth(2).waitFor()
        }
        await stop.waitFor({state:'hidden'})
        await checkTodos(false)
      }
    }
    await page.getByRole('button',{name:'文件记录',exact:true}).click()
    const link=page.getByRole('link',{name:'下载 report.txt 第 1 版',exact:true})
    const [saved]=await Promise.all([page.waitForEvent('download'),link.click()])
    const path=await saved.path()
    assert.equal(await readFile(path,'utf8'),'TEST42')
    await writeFile(path,'employee edit')
    assert.equal(await readFile(path,'utf8'),'employee edit')
    const part=await link.evaluate(async el=>{
      const response=await fetch(el.href,{headers:{Range:'bytes=4-'}})
      return [response.status,await response.text()]
    })
    assert.deepEqual(part,[206,'42'])
    console.log(cwd,'Prompt, mixed batch rejection and retry, invisible partial archive, offline restart and immutable downloads passed')
  }finally{await browser.close()}
})
