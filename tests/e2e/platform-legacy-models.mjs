// Opt in with node tests/e2e/platform-legacy-models.mjs on a machine that
// retains both stage4-packages images. No pulls, tag changes or existing
// deployment state. Both upstream model services are local test doubles.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile,writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { availableModels } from '../../apps/platform/src/model-grants.mjs'
import { digest,token } from '../../apps/platform/src/shared.mjs'
import { compose,database,docker,gatewayImage,managedImage } from '../../apps/scheduler/src/deployment.mjs'
import { createPersonal,inspect,resources,RuntimeHost,verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { grantFile,modelRelay,relayPort,relayHost,reserveRelayPort,workspaceModelAccess } from '../../apps/scheduler/src/model-relay.mjs'
import { manageProvider,providerList,resolveManaged,selectionFor } from '../../apps/scheduler/src/providers.mjs'
import { rollback,upgrade } from '../../apps/scheduler/src/upgrade.mjs'
import { employee } from './employee.mjs'
import { mock } from './model-service.mjs'
import { until,withLab } from './platform-lab.mjs'

const [old,oldGateway,next,nextGateway]=await Promise.all([
  'workthink-managed:stage4-packages','workthink-control:stage4-packages',managedImage,gatewayImage,
].map(tag=>inspect('image',tag)))
assert(old&&oldGateway&&next&&nextGateway,'This test requires local stage4-packages and current images')
assert.notEqual(old.Id,next.Id)
assert.notEqual(oldGateway.Id,nextGateway.Id)
assert.notEqual(old.Config.Labels?.['io.workthink.live-models'],'1')
assert.equal(next.Config.Labels?.['io.workthink.live-models'],'1')

async function turn(user,service,other) {
  const page=await user.open()
  try {
    const click=name=>page.getByRole('button',{name,exact:true}).first().click()
    await click('新建会话')
    await page.locator('[data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-composer-input]:visible').first().waitFor()
    await page.getByText(service.profile.models[0].name,{exact:true}).first().waitFor()
    const before=service.state.completed,unrelated=other.state.turns
    await page.locator('[data-composer-input]:visible').click()
    await page.keyboard.insertText('请用工具核对合成合计。')
    await click('发送消息')
    await page.getByText(service.profile.label+' 已核实 34。',{exact:true}).first().waitFor({timeout:30000})
    assert(service.state.completed>before)
    assert.equal(other.state.turns,unrelated)
  } finally {await page.close()}
}

await withLab(async lab=>{
  const {cfg,pool}=lab
  assert.match(cfg.stack,/^qa[a-f0-9]{18}$/)
  assert(cfg.port>3090)
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const a=await mock('旧授权甲',true),b=await mock('新授权乙',false)
  let db=pool,legacy
  try {
    const user=await employee(browser,lab,'legacy-models',{start:false})
    const initial=await lab.row(user.name),spec=resources(cfg.project,initial,cfg.relayBridge)
    const current=async()=>(await db.query('SELECT * FROM workspaces WHERE id=$1',[initial.id])).rows[0]
    const idle=()=>until(async()=>{
      const r=await current()
      return r.pulse_at&&!r.runtime_busy&&!r.archive_pending&&!r.archive_error&&
        !(await db.query("SELECT 1 FROM model_usage WHERE outcome='pending'")).rowCount
    },'Workspace did not settle')
    const check=async(personal,gateway)=>{
      const w=await current(),c=await inspect('container',spec.name)
      verifyContainer(c,spec)
      assert.equal(c.Id,w.container_id)
      assert.equal(c.Image,personal.Id)
      assert.equal((await inspect('container',await compose(cfg,['ps','-q','gateway']))).Image,gateway.Id)
      assert.equal(w.owner_id,initial.owner_id)
      assert.equal(w.volume_id,initial.volume_id)
      assert.equal(w.state,'ready')
      return w
    }
    for(const s of [a,b]){
      s.profile.models[0].name=s.profile.label+'模型'
      await manageProvider(cfg,db,{action:'save',...s.profile})
    }
    const providers=await providerList(db)
    const [first,second]=[a,b].map(s=>providers.find(p=>p.label===s.profile.label).binding+'/same-id')
    const selection={models:[first,second],preferred:first}
    const managed=await selectionFor(db,selection)
    const host=new RuntimeHost(cfg,db)
    await host.initialize()
    await host.volume(initial,spec,()=>db.query('UPDATE workspaces SET volume_registered=true WHERE id=$1',[initial.id]))
    await host.network(spec)
    await createPersonal(spec,async()=>old.Id,docker,cfg.relayBridge)
    const original=await inspect('container',spec.name)
    verifyContainer(original,spec)
    await db.query('UPDATE workspaces SET container_id=$2 WHERE id=$1',[initial.id,original.Id])

    // Before migration, reproduce only the historical file-based authorization
    // at an ephemeral relay. The old DSH, static YAML, credential store and
    // supplier protocols are real. Shut this listener before the upgrade.
    const prior='wt_'+initial.id+'_'+token()
    const file=grantFile(cfg,initial.id)
    await writeFile(file,JSON.stringify({source:'managed',owner:initial.owner_id,volume:initial.volume_id,
      generation:initial.generation,hash:digest(prior),...selection}),{flag:'wx',mode:0o600})
    legacy=modelRelay(async(access,request)=>{
      const g=JSON.parse(await readFile(file,'utf8')),w=await current()
      if(g.hash!==digest(access)||w.owner_id!==g.owner||w.volume_id!==g.volume||
        w.container_id!==original.Id||w.state!=='ready')return
      const route=await resolveManaged(cfg,db,g,request)
      if(route)return {...route,owner:w.owner_id,workspace:w.id,generation:w.generation}
    },fetch,db)
    legacy.listen(0,relayHost(cfg))
    await once(legacy,'listening')
    const script="import { initProfile,settings } from './dsh/scripts/runtime.mjs'\ninitProfile({...settings(),personal:true})\n"+
      await readFile(new URL('../../apps/scheduler/src/model-profile.mjs',import.meta.url),'utf8')
    const prepared=await docker(['run','--rm','-i','--network','none','--user','workthink','--pull=never',
      '--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true',
      '--mount','type=volume,source='+spec.volume+',target=/home/workthink','-e','WORKTHINK_MANAGED=1',
      '--entrypoint','/usr/local/bin/node',old.Id,'--input-type=module','-e',script],
    {input:JSON.stringify({access:prior,port:legacy.address().port,managed})})
    assert.equal(prepared,'configured')
    await user.wake()
    const before=await check(old,oldGateway)
    assert.equal((await availableModels(db,before.owner_id)).routes.length,0)
    await turn(user,a,b)
    await idle()
    legacy.close()
    legacy.closeAllConnections()
    console.log('Old image used static A through a file grant, with no SQL model grants')

    delete cfg.gatewayImage
    await db.end()
    const backup=await upgrade(cfg)
    db=await database(cfg)
    const upgraded=await check(next,nextGateway)
    assert.notEqual(upgraded.container_id,before.container_id)
    assert(upgraded.generation>before.generation)
    const policy=()=>availableModels(db,initial.owner_id)
    assert.equal((await policy()).preferred,first)
    await turn(user,a,b)
    const change=async(enabled,resources)=>{
      const body={action:'assign',scope:{kind:'person',id:user.name},enabled,preferred:second,resources}
      const preview=await manageGroups(cfg,db,body)
      await manageGroups(cfg,db,{...body,proof:preview.proof})
    }
    await change(true,[])
    assert.equal((await policy()).preferred,second)
    await turn(user,b,a)
    assert.equal((await current()).generation,upgraded.generation)
    await change(false,[{kind:'model',resource:first,revision:1}])
    await idle()
    // No container for this employee existed at the time of upgrade.
    const later=await employee(browser,{...lab,pool:db},'later-member',{start:false})
    const batch={action:'assign',scope:{kind:'person',id:later.name},enabled:true,
      preferred:second,resources:[{kind:'model',resource:second,revision:1}]}
    await manageGroups(cfg,db,{...batch,proof:(await manageGroups(cfg,db,batch)).proof})
    const count=a.state.requests
    console.log('Imported A, changed to B live on same generation, then revoked A')

    await db.end()
    await rollback(cfg,backup)
    db=await database(cfg)
    const restored=await check(old,oldGateway)
    assert.equal(restored.container_id,before.container_id)
    assert(restored.generation>upgraded.generation)
    const actual=await policy()
    assert.equal(actual.preferred,second)
    assert.deepEqual(actual.routes.map(r=>r.binding),[second.split('/')[0]])
    await turn(user,b,a)
    const port=await relayPort(cfg)
    const denied=async(route,access)=>{
      const open=route===first
      const response=await fetch('http://'+relayHost(cfg)+':'+port+'/provider/'+route.split('/')[0]+'/v1/'+(open?'chat/completions':'messages'),
        {method:'POST',headers:{'content-type':'application/json',...(open?{authorization:'Bearer '+access}:{'x-api-key':access})},
          body:JSON.stringify({model:'same-id',max_tokens:64,stream:true,messages:[{role:'user',content:'QA-direct'}]})})
      await response.text()
      assert.equal(response.status,403)
    }
    await denied(first,workspaceModelAccess(cfg,restored))
    await denied(second,prior)
    await denied(second,workspaceModelAccess(cfg,upgraded))
    const backLab={cfg,pool:db,row:async login=>(await db.query('SELECT w.* FROM workspaces w JOIN employees e ON w.owner_id=e.id WHERE e.login=$1',[login])).rows[0]}
    const laterUser={...later,wake:async()=>{
      const {post}=await import('./platform-access.mjs')
      assert([200,202].includes((await post(later.context,cfg.origin,'/platform/workspace/ensure')).status()))
      return until(async()=>{const w=await backLab.row(later.name);return w.state==='ready'&&w},'No new workspace after rollback',90000)
    }}
    const after=await laterUser.wake()
    assert.equal((await inspect('container',after.container_id)).Image,next.Id)
    await turn(laterUser,b,a)
    console.log('First login after rollback reached the authorized service through the new workspace and prior gateway.')
    assert.equal(a.state.requests,count)
    assert.equal(b.state.direct,0)
    assert.equal(a.state.invalid+b.state.invalid,0)
    console.log('Original container and gateway returned. B ran via native Bash. A and stale capabilities remained denied')
  } finally {
    for(const server of [legacy,a.server,b.server]) if(server?.listening){server.close();server.closeAllConnections()}
    await browser.close()
    if(db!==pool&&!db.ended)await db.end()
  }
},{beforeUp:async cfg=>{cfg.gatewayImage=oldGateway.Id;await reserveRelayPort(cfg)}})
