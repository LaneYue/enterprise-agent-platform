import assert from 'node:assert/strict'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { manageApps } from '../../apps/admin/src/apps.mjs'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { credentialKey,isCli,sha,serverName } from '../../plugins/apps/release.js'
import { provider } from './connector-fixture.mjs'
import { until } from './platform-lab.mjs'

export const sample={kind:'custom',id:'minutes',title:'项目纪要',endpoint:'http://127.0.0.1:18495/mcp',
  ui:{description:'从本人可见的会议纪要提取待办。'},skill:'MINUTES-V1 使用项目纪要读取待办。'}
export const notion={kind:'official',id:'notion',endpoint:'http://127.0.0.1:18496/mcp'}

export async function fixture(container,app,owner) {
  const origin=await docker(['exec',container,'printenv','WORKTHINK_OAUTH_ORIGIN'])
  const file='/tmp/'+app.id+'-'+new URL(app.endpoint).port+'.py'
  const issuer=new URL(app.endpoint).origin
  const key=credentialKey(app)
  const callback=origin+'/mcp/oauth/callback/'+sha(key)
  await docker(['exec','-i',container,'python','-c','import sys;open(sys.argv[1],"w").write(sys.stdin.read())',file],{input:provider})
  await docker(['exec','-d',container,'python','-u',file,issuer,callback,owner])
  await until(()=>docker(['exec',container,'python','-c',
    'import urllib.request,sys;urllib.request.urlopen(sys.argv[1])',issuer+'/.well-known/oauth-authorization-server'])
    .then(()=>true,()=>false),'Test OAuth issuer unavailable')
  const count=type=>docker(['exec',container,'python','-c',
    'from pathlib import Path;import sys;p=Path(sys.argv[1]);print(len(p.read_text().splitlines()) if p.exists() else 0)',file+'.'+type]).then(Number)
  async function connect(user,page) {
    await user.context.route(issuer+'/authorize?*',async route=>{
      const auth=new URL(route.request().url()).searchParams
      assert.equal(auth.get('redirect_uri'),callback)
      assert.equal(auth.get('code_challenge_method'),'S256')
      const destination=new URL(callback)
      destination.searchParams.set('state',auth.get('state'))
      destination.searchParams.set('code',auth.get('code_challenge'))
      await route.fulfill({contentType:'text/html',body:'<a href="'+destination.href.replaceAll('&','&amp;')+'">Allow</a>'})
    })
    const account=page.locator('[data-connector-account-key="mcp:'+serverName(app)+'"]')
    const [popup]=await Promise.all([user.context.waitForEvent('page',{timeout:13000}),
      account.getByRole('button',{name:/连接/}).first().click()])
    const result=popup.waitForResponse(r=>r.url()===callback&&r.request().method()==='POST')
    await popup.getByRole('link',{name:'Allow'}).click()
    assert.equal((await result).status(),200)
    await popup.getByRole('status').filter({hasText:'已返回'}).waitFor()
    await popup.close()
    await page.locator('[data-connector-account="connected"][data-connector-account-key="mcp:'+serverName(app)+'"]').waitFor()
    assert.equal(await count('exchanges'),1)
    console.log('OAuth',user.name,app.id)
  }
  return {connect,count}
}

export async function ask(page,phase,expected) {
  await page.locator('[data-composer-input]:visible').first().click()
  await page.keyboard.insertText('APP32-'+phase+' 请核对这份项目纪要')
  await page.getByRole('button',{name:'发送消息',exact:true}).click()
  try {await page.getByText(expected,{exact:true}).first().waitFor({timeout:24000})}
  catch(error){console.log((await page.locator('body').innerText()).slice(-480));throw error}
  console.log('Reply',expected)
}
export function lifecycle(lab) {
  const {cfg,pool,row}=lab
  const admin=body=>manageApps(cfg,pool,body)
  const groups=body=>manageGroups(cfg,pool,body)
  const list=()=>admin({action:'list'})
  const grant=async (id,scope,enabled=true)=>{
    const {apps}=await list()
    const {revision}=apps.find(app=>app.id===id)
    const input={action:'assign',scope,enabled,resources:[{resource:id,revision,kind:'app'}]}
    const preview=await groups(input)
    assert.equal(preview.impacts[0].item.kind,'app')
    await groups({...input,proof:preview.proof})
  }
  async function publish(app) {
    const {id}=app
    const prior=(await list()).apps.find(r=>r.id===id)
    const payload={id,app,publication:prior?.publication}
    const test=await admin({...payload,action:'test'})
    const confirm={...payload,action:'publish',proof:test.proof}
    await assert.rejects(admin({...confirm,app:{...app,skill:'changed'}}),{status:isCli(app)?400:409})
    const result=await admin(confirm)
    await assert.rejects(admin(confirm),{status:409})
    console.log('Published',id,result.revision)
    return result.revision
  }
  async function synced(login,id,revision) {
    let last
    await until(async()=>{
      last=(await list()).deliveries.find(t=>t.login===login&&t.id===id)
      return last?.status==='synced'&&last.applied===revision
    },'Application did not synchronize',24000).catch(async e=>{
      console.log('Delivery',last)
      const item=await row(login)
      const lines=await docker(['logs','--tail','60',item.container_id]).catch(()=>'')
      console.log(lines.split('\n').filter(s=>/workthink-app|同步|[Ee]rror|failed/.test(s)).slice(-6).map(s=>s.slice(0,124)))
      throw e
    })
    assert.equal(Object.keys(last).sort().join(','),'applied,failure,id,login,revision,status,syncedAt')
    console.log('Synced',login,id,revision)
  }
  return {grant,groups,admin,publish,synced,list}
}
