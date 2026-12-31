import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { archive } from '../../apps/platform/src/files.mjs'
import { digest,token,transaction } from '../../apps/platform/src/shared.mjs'
import { compose,database,docker,gatewayImage,managedImage } from '../../apps/scheduler/src/deployment.mjs'
import { inspect,resources,RuntimeHost,verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { stopStack } from '../../apps/scheduler/src/cli.mjs'
import { reachable,repairColdGateway } from '../../apps/scheduler/src/maintenance.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { replacePersonalModels } from '../../apps/scheduler/src/personal-models.mjs'
import { grantFile,relayLive } from '../../apps/scheduler/src/model-relay.mjs'
import { upgrade,rollback,preflightUpgrade } from '../../apps/scheduler/src/upgrade.mjs'
import { employee } from './employee.mjs'
import { lifecycle, sample } from './distribution-fixture.mjs'
import { rpc } from './mcp-fixture.mjs'
import { withLab,until } from './platform-lab.mjs'

// Optional local workthink-managed:<tag> + workthink-control:<tag>. No pulls
// or moving the release tags. Without a baseline, exercise same-version restarts.
const from=process.env.WORKTHINK_UPGRADE_FROM_TAG
if(from!==undefined)assert.match(from,/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/)
async function images(personal,gateway) {
  const [a,b]=await Promise.all([inspect('image',personal),inspect('image',gateway)])
  assert(a&&b,'Build both local WorkThink images before the upgrade test')
  return {personal:a.Id,gateway:b.Id}
}
// Exercise an actual candidate without replacing the shared release tag.
const candidate=process.argv[2]
if(candidate)assert.match(candidate,/^workthink-managed:rollback-[a-z-]+-[a-f0-9-]{36}$/)
const release=await images(managedImage,gatewayImage)
const next=candidate?await images(candidate,gatewayImage):release
const old=from?await images('workthink-managed:'+from,'workthink-control:'+from):release
if(from||candidate)assert.notEqual(old.personal,next.personal,'Expected a distinct baseline workspace image')

// As in platform-legacy-models, provision only this random lab's initial
// container by image ID. All subsequent starts use the real scheduler.
async function provision(lab,user) {
  const {cfg,pool}=lab
  assert.match(cfg.stack,/^qa[a-f0-9]{18}$/)
  const initial=await lab.row(user.name)
  const spec=resources(cfg.project,initial,cfg.relayBridge)
  const host=new RuntimeHost(cfg,pool)
  await host.initialize()
  await host.volume(initial,spec,()=>pool.query('UPDATE workspaces SET volume_registered=true WHERE id=$1',[initial.id]))
  const net=await host.network(spec)
  const original=await host.createStopped({...initial,login:user.name},spec,net,()=>old.personal)
  await pool.query('UPDATE workspaces SET container_id=$2 WHERE id=$1',[initial.id,original.Id])
  await user.wake()
}

await withLab(async lab=>{
  const {cfg,pool,row}=lab
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  let db=pool
  try {
    const user=await employee(browser,lab,'pilot-upgrade',{start:!from})
    if(from)await provision(lab,user)
    delete cfg.gatewayImage
    const current=await row(user.name)
    await writeFile(join(cfg.state,'.credentials.yaml'),'version: 1\nrefs:\n  DEEPSEEK_API_KEY: '+token()+'\n',{flag:'wx',mode:0o600})
    await configureModel(cfg,pool,user.name,'platform')
    const identity=await readFile(grantFile(cfg,current.id),'utf8')
    const stateOf=async()=>(await db.query('SELECT * FROM workspaces WHERE id=$1',[current.id])).rows[0]
    const samples=[]
    const app='@deepseek-ai/dsh-notion'
    let profile,legacySelection=false
    async function inspectOnline(expected,add) {
      const page=await user.open()
      try {
        const state=await stateOf()
        assert.equal(state.volume_id,current.volume_id)
        assert.equal(state.owner_id,current.owner_id)
        assert.equal(state.state,'ready')
        assert.equal((await inspect('container',state.container_id)).Image,expected.personal)
        assert.equal((await inspect('container',await compose(cfg,['ps','-q','gateway']))).Image,expected.gateway)
        assert(await relayLive(cfg))
        assert(identity===await readFile(grantFile(cfg,state.id),'utf8'))
        await page.getByRole('button',{name:'文件记录',exact:true}).waitFor()
        if(!profile) {
          // Only pre-migration images expose unassigned packages.
          legacySelection=(await rpc(page,'pluginManager/listBundles',{options:{names:[app]}})).length>0
          if(legacySelection)await rpc(page,'pluginManager/setBundleEnabled',{name:app,enabled:true})
          await rpc(page,'settings/mutate',{ns:'ui-chat',ops:[{op:'set',path:['transcriptView'],value:'standard'}]})
        }
        const [bundle]=await rpc(page,'pluginManager/listBundles',{options:{names:[app]}})
        const oldSelection=legacySelection&&add==='pre'
        if(expected.personal===next.personal) {
          assert.equal(bundle,undefined)
          await assert.rejects(rpc(page,'pluginManager/setBundleEnabled',{name:app,enabled:true}))
        } else assert.equal(bundle?.enabled??false,oldSelection)
        const {namespaces}=await rpc(page,'settings/describe',{})
        assert.equal(namespaces.find(item=>item.ns==='ui-chat').value.transcriptView,'standard')
        const dir='/home/workthink/.workthink/profiles/web'
        const manifest=async file=>JSON.parse(await docker(['exec',state.container_id,'cat',dir+'/'+file])).dsh.profile.bundles
        const web=await manifest('package.json')
        assert.equal(web.at(-1),'@workthink/office-ui')
        assert.deepEqual(await manifest('workthink-apps/package.json'),oldSelection?[...web,app]:web)
        if(legacySelection&&!oldSelection) {
          const backups=await docker(['exec',state.container_id,'find',dir+'/workthink-apps','-name','package.json.*.bak'])
          assert.deepEqual(await manifest(backups.slice(dir.length+1)),[...web,app])
        }
        profile??=web
        assert.deepEqual(web,profile)
        if(add!=='pre' && expected.personal===next.personal) {
          const {publish,grant,synced}=lifecycle({cfg,pool:db,row:stateOf})
          if(add==='post') {
            await publish(sample)
            await grant(sample.id,{kind:'all'})
          }
          await synced(user.name,sample.id,1)
          await page.getByRole('button',{name:'应用',exact:true}).click()
          await page.getByText(sample.title,{exact:true}).waitFor()
        }
        if(add) {
          const title=add+'-upgrade-test'
          const name='my-'+title
          const folder='/home/workthink/.workthink/skills/'+name
          const markdown='---\nname: '+name+'\ndescription: 合成样本\n---\n'+title
          await docker(['exec','-i',state.container_id,'sh','-ec','mkdir -p "$1" && cat > "$1/SKILL.md"','sh',folder],
            {input:markdown})
          const {sessionId}=await rpc(page,'session/create',{request:{}})
          await rpc(page,'session/rename',{request:{sessionId,title}})
          const bytes=Buffer.from(title)
          const batch='upgrade:'+(samples.length+1)
          const id=await archive(db,state,{kind:'result',name:'report.txt',batch,source:batch+':0',size:1,sha256:digest(bytes)},bytes)
          samples.push({id,title,name,folder,markdown,sessionId})
        }
        assert.equal((await db.query("SELECT id FROM file_versions WHERE kind='result'")).rowCount,samples.length)
        for(const {id,title,name,folder,markdown,sessionId} of samples) {
          assert.equal(await docker(['exec',state.container_id,'cat',folder+'/SKILL.md']),markdown)
          const {records}=await rpc(page,'session/events',{request:{address:{kind:'session',sessionId}}})
          assert(records.some(({event})=>event.type==='session/title'&&event.data.title===title))
          await until(async()=>(await rpc(page,'skills/list',{request:{sessionId}})).skills
            .filter(skill=>skill.name===name).length===1,'Expected one discoverable /'+name,15000)
          assert.equal(await page.evaluate(async id=>await (await fetch('/platform/files/'+id)).text(),id),title)
        }
        return state
      } finally {await page.close()}
    }
    await inspectOnline(old,'pre')
    await until(async()=>!(await stateOf()).runtime_busy,'Expected the initial workspace to become idle')
    assert.deepEqual((await preflightUpgrade(cfg,next)).workspaces.map(w=>w.wasReady),[true])
    await db.end()
    const id=await upgrade(cfg,next)
    db=await database(cfg)
    const replacement=await inspectOnline(next,'post')
    assert.notEqual(replacement.container_id,current.container_id)
    assert(!(await inspect('container',current.container_id)).State.Running)
    for(let i=0;i<2;i++) {
      await restartConfiguredWorkspace(cfg,db,await stateOf())
      await inspectOnline(next)
    }
    await db.end()
    await rollback(cfg,id)
    db=await database(cfg)
    const previous=await inspectOnline(old)
    assert.equal(previous.container_id,current.container_id)
    assert(previous.generation>replacement.generation)
    console.log('Upgrade, two restarts and rollback retained sessions, app, preference, model grant and both downloads')

    // Rollback reuses the Docker ID. An older operation must not touch the
    // grant file, profile or running process of this later generation.
    {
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
      await assert.rejects(preflightUpgrade(cfg),/模型请求尚未结束/)
      await assert.rejects(rollback(cfg,id),/模型请求尚未结束/)
      const stillRunning=await inspect('container',previous.container_id)
      assert(stillRunning.State.Running)
      assert.equal(stillRunning.State.StartedAt,previous.started_at)
      await db.query("UPDATE model_usage SET outcome='incomplete',completed_at=now() WHERE id=$1",[sample.id])
      await restartConfiguredWorkspace(cfg,db,previous)
      const fresh=(await db.query('SELECT state,generation FROM workspaces WHERE id=$1',[previous.id])).rows[0]
      assert.deepEqual(fresh,{state:'ready',generation:previous.generation+1})
      console.log('Reused ID retained its running generation on stale and busy requests. Idle restart claimed exactly one generation.')
      await until(async()=>!(await stateOf()).runtime_busy,'Rolled-back workspace did not settle')
      await db.query("UPDATE workspaces SET last_active_at=now()-interval '36 hours' WHERE id=$1",[previous.id])
      await until(async()=>{const w=await stateOf();return w.state==='stopped'&&!w.sleep_until},'Expected idle sleep',60000)
      assert.deepEqual((await preflightUpgrade(cfg,next)).workspaces.map(w=>w.wasReady),[false])
      await db.end()
      await upgrade(cfg,next)
      db=await database(cfg)
      const spec=resources(cfg.project,previous,cfg.relayBridge)
      async function sleeping(expected) {
        const state=await stateOf()
        assert.equal(state.state,'stopped')
        assert.equal(state.generation,fresh.generation)
        const container=await inspect('container',spec.name)
        verifyContainer(container,spec)
        assert.equal(container.Id,state.container_id)
        assert.equal(container.Image,expected.personal)
        assert.equal(container.State.Status,'created')
        assert.deepEqual(Object.keys((await inspect('network',spec.network)).Containers??{}),[])
        return container
      }
      const middle=await sleeping(next)
      const name=spec.name
      // An older release may have parked the only container without creating its replacement.
      await docker(['rename',middle.Id,name+'-missing'])
      try {
        await assert.rejects(upgrade(cfg),/登记个人卷 1，可回退工作区 0/)
        assert(await reachable(cfg))
      } finally {await docker(['rename',middle.Id,name])}
      const plan=await preflightUpgrade(cfg)
      assert.equal(plan.registered,1)
      assert.deepEqual(plan.workspaces.map(w=>w.previous),[middle.Id])
      await db.end()
      // Two consecutive upgrades with no intervening wake. Even a same-tag run
      // must restore the exact middle container, not the most recent settings.
      const mode=process.env.WORKTHINK_OFFICE_EDITOR
      process.env.WORKTHINK_OFFICE_EDITOR=mode==='preview'?'native':'preview'
      let second
      try {second=await upgrade(cfg,old)}
      finally {
        if(mode===undefined)delete process.env.WORKTHINK_OFFICE_EDITOR
        else process.env.WORKTHINK_OFFICE_EDITOR=mode
      }
      db=await database(cfg)
      const latest=await sleeping(old)
      assert.notEqual(latest.Id,middle.Id)
      const editor=c=>c.Config.Env.find(s=>s.startsWith('WORKTHINK_OFFICE_EDITOR='))
      assert.notEqual(editor(latest),editor(middle))
      const awake=await inspectOnline(old)
      assert.equal(awake.container_id,latest.Id)
      assert(awake.generation>fresh.generation)
      await until(async()=>!(await stateOf()).runtime_busy,'First login did not settle')
      await db.end()
      await rollback(cfg,second)
      db=await database(cfg)
      assert.equal((await stateOf()).state,'stopped')
      const restored=await inspectOnline(next)
      assert.equal(restored.container_id,middle.Id)
      assert.equal(editor(await inspect('container',name)),editor(middle))
      console.log('Two sleeping upgrades, first login and rollback recovered the middle image, settings, home and both downloads.')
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
    }
  } finally {
    await browser.close()
    if(db!==pool&&!db.ended)await db.end()
  }
},{beforeUp:cfg=>{if(from)cfg.gatewayImage=old.gateway}})
