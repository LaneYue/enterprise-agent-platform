// Real Linux CLI programs and DSH plugins. Synthetic profile, no vendor login.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir,readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { docker,managedImage } from '../../apps/scheduler/src/deployment.mjs'
import { inspect,requireLabels,resources } from '../../apps/scheduler/src/docker.mjs'
import { restartConfiguredWorkspace } from '../../apps/scheduler/src/model-access.mjs'
import { withLab,until } from './platform-lab.mjs'
import { employee } from './employee.mjs'
import { installAdapter } from './offline-model.mjs'
import { ask,lifecycle } from './distribution-fixture.mjs'
import { rpc } from './mcp-fixture.mjs'

const apps={feishu:'飞书',wecom:'企业微信',dingtalk:'钉钉','tencent-meeting':'腾讯会议'}
const ids=Object.keys(apps).sort()
const key=id=>'@deepseek-ai/dsh-'+id
const home='/home/workthink/.workthink'
const output='output/playwright/cli-apps/'
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
const file='/tmp/cli-catalog'
// Hold the next successful poll while the admin withdraws the grant.
const observe=String.raw`
import {existsSync,writeFileSync} from 'node:fs'
const fetchApp=globalThis.fetch
globalThis.fetch=async (url,options)=>{
  const response=await fetchApp(url,options)
  if(String(url).endsWith('/app-index')&&existsSync('/tmp/cli-catalog.hold')){
    writeFileSync('/tmp/cli-catalog.waiting','1')
    while(existsSync('/tmp/cli-catalog.hold'))await new Promise(resolve=>setTimeout(resolve,20))
  }
  return response
}
`

console.log(await docker(['run','--rm','--pull=never','--network=none','--read-only','--user','workthink',
  '--cap-drop','ALL','--tmpfs','/opt/workthink/cli/dingtalk/cache/dingtalk/image:mode=1777',
  '--entrypoint','node','-i',managedImage,'--input-type=module'],
  {input:await readFile(new URL('./cli-image.mjs',import.meta.url),'utf8')}))
await mkdir(output,{recursive:true})
await withLab(async lab=>{
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const {publish,grant,synced,list}=lifecycle(lab)
    const user=await employee(browser,lab,'cli-personal')
    const row=()=>lab.row(user.name)
    const initial=await row(),cid=initial.container_id
    const exec=(...args)=>docker(['exec',cid,...args])
    await installAdapter(lab,initial,'apps')
    await docker(['exec','-i',cid,'node','-e',
      "const fs=require('node:fs');fs.appendFileSync(process.env.WORKTHINK_HOME+'/profiles/web/node_modules/workthink-qa-model/index.js',fs.readFileSync(0))"],
      {input:observe})
    // Simulate a previous image with personal selections but no downloaded CLI cache.
    const manifest=home+'/profiles/web/workthink-apps/package.json'
    await exec('node','-e',`
      const fs=require('node:fs'),file=process.argv[1],config=JSON.parse(fs.readFileSync(file))
      config.dsh.profile.bundles.push(...process.argv.slice(2))
      fs.writeFileSync(file,JSON.stringify(config))
    `,manifest,...ids.map(key))
    await restartConfiguredWorkspace(lab.cfg,lab.pool,initial)
    const active=await row()
    const page=await user.open()
    const stamp=await page.evaluate(()=>performance.timeOrigin)
    const shot=name=>page.screenshot({path:output+name+'.png',animations:'disabled'})
    await ask(page,'BLOCK','APP32-BLOCK DENIED')
    const sessionId=(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
    const resume=()=>page.getByText('合成纪要',{exact:true}).first().click()
    const skills=async()=> (await rpc(page,'skills/list',{request:{sessionId}})).skills.map(s=>s.name).filter(id=>ids.includes(id)).sort()
    const bundles=()=>rpc(page,'pluginManager/listBundles',{options:{names:ids.map(key)}})
    const personal=enabled=>rpc(page,'pluginManager/setBundleEnabled',{name:key('feishu'),enabled})
    const profile=()=>exec('sha256sum',manifest)
    const check=()=>rpc(page,'connectorAccounts/start',{key:key('feishu'),operation:'check'})
    const all={kind:'all'},individual={kind:'person',id:user.name}
    const marker=home+'/cache/dingtalk/workthink-apps/dws-previous/original'
    await exec('mkdir','-p',marker.slice(0,marker.lastIndexOf('/')))
    await exec('touch',marker)
    const feishu='/opt/workthink/cli/feishu/bin/lark-cli'
    // Configure only this disposable volume, without contacting Feishu to validate a dummy app.
    assert.match(lab.cfg.project,/^wt-qa[a-f0-9]{18}$/)
    const spec=resources(lab.cfg.project,active)
    requireLabels((await inspect('volume',spec.volume)).Labels,spec)
    const appId='cli_'+randomBytes(8).toString('hex')
    await docker(['run','--rm','--pull=never','--network=none','--read-only','--user','workthink',
      '--cap-drop','ALL','--tmpfs','/tmp:mode=1777','--mount','type=volume,source='+spec.volume+',target=/home/workthink',
      '--entrypoint',feishu,'-i',managedImage,'config','init','--app-id',appId,'--app-secret-stdin'],
      {input:randomBytes(16).toString('hex')+'\n'})
    const retained=async()=>{
      assert((await exec(feishu,'auth','status','--json')).includes(appId))
      await exec('test','-f',marker)
      assert.equal((await row()).container_id,cid)
      assert.equal((await row()).generation,active.generation)
      assert.equal(await page.evaluate(()=>performance.timeOrigin),stamp)
    }

    await click(page,'应用')
    const cards=page.locator('[data-connector]')
    await page.getByText('自定义 MCP 服务器',{exact:true}).waitFor()
    await page.getByRole('button',{name:'添加 MCP 服务器',exact:true}).waitFor()
    assert.deepEqual(await skills(),[])
    assert.deepEqual(await bundles(),[])
    assert.equal(await cards.count(),0)
    await assert.rejects(personal(true))
    await assert.rejects(check())
    const before=await profile()
    await shot('00-unassigned')
    for(const id of ids){await publish({kind:'official',id});await grant(id,all)}
    for(const id of ids)await synced(user.name,id,1)
    await until(async()=>await cards.count()===4,'CLI cards missing')
    assert.deepEqual(await skills(),ids)
    assert.equal((await bundles()).filter(b=>b.workthinkManaged).length,4)
    assert.equal(await page.getByRole('button',{name:/^安装 /}).count(),0)
    await shot('01-assigned')
    for(const id of ids)await grant(id,all,false)
    await until(async()=>!(await skills()).length&&!(await cards.count()),'CLI skills or cards retained')
    await retained()
    assert.equal(await profile(),before)
    await assert.rejects(personal(false))
    console.log('Legacy selections are inert, bundled skills work, and local profile survives withdrawal')

    for(const id of ids)await grant(id,all)
    await grant('feishu',individual)
    for(const id of ids)await synced(user.name,id,1)
    await until(async()=>await page.getByText('已下发',{exact:true}).count()===4,'CLI list was not refreshed')
    assert.deepEqual(await skills(),ids)
    assert.equal((await bundles()).filter(b=>b.workthinkManaged).length,4)
    await assert.rejects(personal(true))
    for(const id of ids){
      await click(page,'打开 '+apps[id])
      const account=page.locator('[data-connector-account-key="'+key(id)+'"]')
      await account.waitFor()
      assert.equal(await account.count(),1)
      await click(page,'返回 应用')
    }
    await resume()
    await ask(page,'CLIS','CLIS skills=4 BASH OK')
    await shot('02-existing-session')
    for(const id of ids)await grant(id,all,false)
    await until(async()=>(await skills()).join()==='feishu','Other grant was not retained')
    await synced(user.name,'feishu',1)
    await click(page,'应用')
    await click(page,'打开 飞书')
    const account=page.locator('[data-connector-account-key="'+key('feishu')+'"]')
    await account.waitFor()
    await until(()=>check().then(()=>true,()=>false),'Managed CLI account not available')
    await exec('touch',file+'.hold')
    try {
      await until(()=>exec('test','-f',file+'.waiting').then(()=>true,()=>false),'Catalog poll not paused')
      await grant('feishu',individual,false)
      assert.equal((await list()).deliveries.length,0)
      assert(await account.isVisible())
      await assert.rejects(check(),/connectorAccounts\/start/)
    } finally {await exec('unlink',file+'.hold')}
    await account.waitFor({state:'detached'})
    await until(async()=>!(await skills()).length,'CLI skills still visible')
    await until(async()=>!(await exec('find',home+'/managed-apps','-type','f')),'Stale release files')
    await page.getByText('自定义 MCP 服务器',{exact:true}).waitFor()
    await page.getByRole('button',{name:'添加 MCP 服务器',exact:true}).waitFor()
    assert.equal(await cards.count(),0)
    assert.equal(await page.locator('[data-connector-page]').count(),0)
    await assert.rejects(check())
    await shot('03-withdrawn')
    await resume()
    await ask(page,'UNLOADED','UNLOADED skills=0 BASH OK')
    await retained()
    assert.equal(await profile(),before)
    assert.equal((await bundles()).filter(b=>b.workthinkManaged).length,0)
    console.log('Multiple sources, stale account RPC denial, CLI unload and native Shell verified')
  } finally {await browser.close()}
})
