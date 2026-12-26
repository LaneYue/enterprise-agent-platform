import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { archive } from '../../apps/platform/src/files.mjs'
import { internalUsername } from '../../apps/platform/src/internal-login.mjs'
import { digest,token,transaction } from '../../apps/platform/src/shared.mjs'
import { compose,database,docker,gatewayImage,managedImage } from '../../apps/scheduler/src/deployment.mjs'
import { createPersonal,inspect,resources,RuntimeHost,verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { stopStack } from '../../apps/scheduler/src/cli.mjs'
import { reachable,repairColdGateway } from '../../apps/scheduler/src/maintenance.mjs'
import { configureModel,restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { replacePersonalModels } from '../../apps/scheduler/src/personal-models.mjs'
import { grantFile,relayLive,relayPort } from '../../apps/scheduler/src/model-relay.mjs'
import { upgrade,rollback,preflightUpgrade } from '../../apps/scheduler/src/upgrade.mjs'
import { employee } from './employee.mjs'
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
const next=await images(managedImage,gatewayImage)
const old=from?await images('workthink-managed:'+from,'workthink-control:'+from):next
if(from)assert.notEqual(old.personal,next.personal,'Expected a distinct baseline workspace image')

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
  await host.network(spec)
  const port=await relayPort(cfg)
  assert(port)
  await createPersonal(spec,async()=>old.personal,args=>docker([
    ...args.slice(0,-1),'-e','WORKTHINK_RELAY_PORT='+port,
    '-e','WORKTHINK_CONNECTOR_OWNER='+internalUsername({...initial,login:user.name}),
    '-e','WORKTHINK_OAUTH_ORIGIN=http://w-'+initial.id+'.localhost:'+cfg.port,args.at(-1),
  ]),cfg.relayBridge)
  const original=await inspect('container',spec.name)
  verifyContainer(original,spec)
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
    let profile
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
          await rpc(page,'pluginManager/setBundleEnabled',{name:app,enabled:true})
          await rpc(page,'settings/mutate',{ns:'ui-chat',ops:[{op:'set',path:['transcriptView'],value:'standard'}]})
        }
        const [bundle]=await rpc(page,'pluginManager/listBundles',{options:{names:[app]}})
        assert.equal(bundle.enabled,true)
        const {namespaces}=await rpc(page,'settings/describe',{})
        assert.equal(namespaces.find(item=>item.ns==='ui-chat').value.transcriptView,'standard')
        const dir='/home/workthink/.workthink/profiles/web'
        const manifest=async file=>JSON.parse(await docker(['exec',state.container_id,'cat',dir+'/'+file])).dsh.profile.bundles
        const web=await manifest('package.json')
        assert.equal(web.at(-1),'@workthink/office-ui')
        assert.deepEqual(await manifest('workthink-apps/package.json'),[...web,app])
        profile??=web
        assert.deepEqual(web,profile)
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
    assert.deepEqual((await preflightUpgrade(cfg)).workspaces.map(w=>w.wasReady),[true])
    await db.end()
    const id=await upgrade(cfg)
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
      assert.deepEqual((await preflightUpgrade(cfg)).workspaces.map(w=>w.wasReady),[false])
      await db.end()
      await upgrade(cfg)
      db=await database(cfg)
      assert.equal((await stateOf()).state,'stopped')
      const awake=await inspectOnline(next)
      assert(awake.generation>fresh.generation)
      assert.notEqual(awake.container_id,replacement.container_id)
      console.log('Re-upgraded a sleeping workspace. First wake reused the same home, sessions and file history.')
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
