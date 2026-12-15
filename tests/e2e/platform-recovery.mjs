import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile,writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { archive } from '../../apps/platform/src/files.mjs'
import { digest,token } from '../../apps/platform/src/shared.mjs'
import { stopStack } from '../../apps/scheduler/src/cli.mjs'
import { compose,docker } from '../../apps/scheduler/src/deployment.mjs'
import { configureModel } from '../../apps/scheduler/src/model-access.mjs'
import { backup,restore,verifyBackup } from '../../apps/scheduler/src/recovery.mjs'
import { withLab } from './platform-lab.mjs'
import { post } from './platform-access.mjs'
import { employee } from './employee.mjs'
import { wheel } from './fixtures.mjs'

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const user=await employee(browser,lab,'recover-test')
    const first=await row(user.name)
    const marker=token()
    const payload=Buffer.from(marker)
    const version=await archive(pool,first,{kind:'original',name:'sample.csv',source:'upload:test',size:1,sha256:digest(payload)},payload)
    const code="const fs=require('node:fs');fs.writeFileSync('/home/workthink/recovery.txt',"+JSON.stringify(marker)+
      ");fs.writeFileSync('/home/workthink/wt_probe-1.0-py3-none-any.whl',Buffer.from("+JSON.stringify(wheel('1.0'))+",'base64'))"
    await docker(['exec','-i',first.container_id,'node'],{input:code})
    await docker(['exec',first.container_id,'python','-m','pip','install','--no-index','/home/workthink/wt_probe-1.0-py3-none-any.whl'])
    await writeFile(join(cfg.state,'.credentials.yaml'),'version: 1\nrefs:\n  DEEPSEEK_API_KEY: '+token()+'\n',
      {flag:'wx',mode:0o600})
    await configureModel(cfg,pool,user.name,'platform')
    await assert.rejects(backup(cfg),/停止此部署/)
    await user.context.close()
    await stopStack(cfg,pool)
    await pool.end()
    await compose(cfg,['stop'])
    const {id,homes}=await backup(cfg)
    assert.equal(homes,1)
    assert.equal((await verifyBackup(cfg,id)).length,2)
    await assert.rejects(restore(cfg,id,cfg.stack,cfg.port),/新部署名/)
    console.log('Encrypted database and home backup verified. Live backup and restore in place rejected')
    await withLab(async target=>{
      const current=await target.row(user.name)
      assert.equal(current.id,first.id)
      assert.equal(current.volume_id,first.volume_id)
      assert.equal(current.state,'stopped')
      for (const table of ['admin_tickets','login_sessions','invitations','handoffs']) {
        assert.equal((await target.pool.query('SELECT 1 FROM '+table)).rowCount,0)
      }
      const context=await browser.newContext({baseURL:target.cfg.origin,locale:'zh-CN'})
      assert.equal((await post(context,target.cfg.origin,'/platform/login',{username:user.name,password:user.password})).status(),200)
      const page=await context.newPage()
      await page.goto('/')
      await page.locator('[data-workthink-name]').first().waitFor({timeout:90000})
      assert.equal(await page.evaluate(async id=>await (await fetch('/platform/files/'+id)).text(),version),marker)
      const second=await target.row(user.name)
      assert.notEqual(second.container_id,first.container_id)
      assert.equal(await docker(['exec',second.container_id,'cat','/home/workthink/recovery.txt']),marker)
      assert.equal(await docker(['exec',second.container_id,'wt-sum']),'WT_TOTAL=100')
      await docker(['exec',second.container_id,'node','-e',
        'if(require("node:fs").readFileSync(process.env.WORKTHINK_HOME+"/profiles/web/workthink-local.yml","utf8").includes("WORKTHINK_MODEL_ACCESS"))process.exit(1)'])
      await context.close()
      console.log('Independent restore passed. Same employee, original snapshot, home bytes and Python CLI without old grants')
    },{recoverFrom:{cfg,id}})
    const file=join(cfg.state,'backups',id,'metadata.bin')
    const bytes=await readFile(file)
    assert(!bytes.includes(marker))
    bytes[50]^=1
    await writeFile(file,bytes)
    await assert.rejects(verifyBackup(cfg,id),/备份校验/)
    console.log('A damaged encrypted archive was refused before restoration')
  } finally {await browser.close()}
})
