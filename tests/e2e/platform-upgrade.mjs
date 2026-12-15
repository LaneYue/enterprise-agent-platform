import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { token } from '../../apps/platform/src/shared.mjs'
import { database,docker } from '../../apps/scheduler/src/deployment.mjs'
import { inspect } from '../../apps/scheduler/src/docker.mjs'
import { configureModel } from '../../apps/scheduler/src/model-access.mjs'
import { grantFile,relayLive } from '../../apps/scheduler/src/model-relay.mjs'
import { upgrade,rollback,preflightUpgrade } from '../../apps/scheduler/src/upgrade.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const user=await employee(browser,lab,'pilot-upgrade')
    const current=await row(user.name)
    await writeFile(join(cfg.state,'.credentials.yaml'),'version: 1\nrefs:\n  DEEPSEEK_API_KEY: '+token()+'\n',{flag:'wx',mode:0o600})
    await configureModel(cfg,pool,user.name,'platform')
    const identity=await readFile(grantFile(cfg,current.id),'utf8')
    await until(async()=>!(await row(user.name)).runtime_busy,'Expected the initial workspace to become idle')
    assert.equal((await preflightUpgrade(cfg)).workspaces.length,1)
    await docker(['exec',current.container_id,'touch','/home/workthink/pre-upgrade-test'])
    await pool.end()
    const id=await upgrade(cfg)
    const inspectOnline=async()=>{
      const db=await database(cfg)
      try {
        const state=(await db.query('SELECT * FROM workspaces WHERE id=$1',[current.id])).rows[0]
        assert.equal(state.volume_id,current.volume_id)
        assert.equal(state.owner_id,current.owner_id)
        assert.equal(state.state,'ready')
        assert(await relayLive(cfg))
        assert(identity===await readFile(grantFile(cfg,state.id),'utf8'))
        await docker(['exec',state.container_id,'test','-e','/home/workthink/pre-upgrade-test'])
        const page=await user.open()
        await page.getByRole('button',{name:'文件记录',exact:true}).waitFor()
        await page.close()
        return state
      } finally {await db.end()}
    }
    const replacement=await inspectOnline()
    assert.notEqual(replacement.container_id,current.container_id)
    assert(!(await inspect('container',current.container_id)).State.Running)
    await docker(['exec',replacement.container_id,'touch','/home/workthink/post-upgrade-test'])
    await rollback(cfg,id)
    const previous=await inspectOnline()
    assert.equal(previous.container_id,current.container_id)
    await docker(['exec',previous.container_id,'test','-e','/home/workthink/post-upgrade-test'])
    console.log('Verified backup, upgrade and rollback with preserved session, model grant and before/after files')
  } finally {await browser.close()}
})
