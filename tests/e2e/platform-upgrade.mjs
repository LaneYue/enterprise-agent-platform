import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { token,transaction } from '../../apps/platform/src/shared.mjs'
import { compose,database,docker } from '../../apps/scheduler/src/deployment.mjs'
import { inspect,resources } from '../../apps/scheduler/src/docker.mjs'
import { stopStack } from '../../apps/scheduler/src/cli.mjs'
import { reachable,repairColdGateway } from '../../apps/scheduler/src/maintenance.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { replacePersonalModels } from '../../apps/scheduler/src/personal-models.mjs'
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
    assert(previous.generation>current.generation)
    await docker(['exec',previous.container_id,'test','-e','/home/workthink/post-upgrade-test'])
    console.log('Verified backup, upgrade and rollback with preserved session, model grant and before/after files')

    // Rollback reuses the Docker ID. An older operation must not touch the
    // grant file, profile or running process of this later generation.
    const db=await database(cfg)
    try {
      const stale={...previous,generation:current.generation}
      await assert.rejects(replacePersonalModels(cfg,db,stale,null,{
        source:'platform',publish:async()=>assert.fail('Stale grant attempted to publish'),
      }),{status:409})
      const script=await readFile(new URL('../../apps/scheduler/src/model-profile.mjs',import.meta.url),'utf8')
      await assert.rejects(docker(['exec','-i',previous.container_id,'node','--input-type=module','-e',script],
        {input:JSON.stringify({access:'stale',live:true,expected:{id:stale.id,generation:stale.generation}})}),
      {code:'docker_failed'})
      await assert.rejects(restartConfiguredWorkspace(cfg,db,stale),{status:409})
      const {rows:[sample]}=await db.query(`INSERT INTO model_usage(owner_id,workspace_id,generation,model,outcome)
        VALUES($1,$2,$3,'synthetic','pending') RETURNING id`,[previous.owner_id,previous.id,previous.generation])
      await assert.rejects(restartConfiguredWorkspace(cfg,db,previous),{status:409})
      const stillRunning=await inspect('container',previous.container_id)
      assert(stillRunning.State.Running)
      assert.equal(stillRunning.State.StartedAt,previous.started_at)
      await db.query("UPDATE model_usage SET outcome='incomplete',completed_at=now() WHERE id=$1",[sample.id])
      await restartConfiguredWorkspace(cfg,db,previous)
      const fresh=(await db.query('SELECT state,generation FROM workspaces WHERE id=$1',[previous.id])).rows[0]
      assert.deepEqual(fresh,{state:'ready',generation:previous.generation+1})
      console.log('Reused ID retained its running generation on stale and busy requests. Idle restart claimed exactly one generation.')
      const gateway=await compose(cfg,['ps','-q','gateway'])
      const repair=()=>transaction(db,conn=>repairColdGateway(cfg,conn,gateway))
      assert.equal(await repair(),false)
      await stopStack(cfg,db)
      const {network}=resources(cfg.project,previous,cfg.relayBridge)
      await docker(['network','connect',network,gateway])
      assert.equal(await repair(),true)
      await until(()=>reachable(cfg),'Gateway did not recover on loopback')
      assert.equal((await inspect('container',gateway)).NetworkSettings.Networks[network],undefined)
      assert.equal(await repair(),false)
      console.log('Cold gateway dropped its idle interface once and recovered on loopback')
    } finally {await db.end()}
  } finally {await browser.close()}
})
