import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash,X509Certificate } from 'node:crypto'
import { readFileSync,writeFileSync,unlinkSync } from 'node:fs'
import { request } from 'node:https'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { privateIPv4 } from '../../apps/scheduler/src/deployment.mjs'
import { issueAdminFile } from '../../apps/admin/src/operations.mjs'
import { token } from '../../apps/platform/src/shared.mjs'
import { withLab } from './platform-lab.mjs'

const ip=process.env.WORKTHINK_TEST_LAN_IP||Object.values(networkInterfaces()).flat().find(i=>privateIPv4(i.address))?.address
assert(privateIPv4(ip),'Set WORKTHINK_TEST_LAN_IP to a private IPv4 address on this host')
const host='admin.example.test'
const config={ip,host,allow:[ip+'/32']}
const path=cfg=>join(cfg.state,'admin-lan.json')
function beforeUp(cfg){
  execFileSync(process.env.OPENSSL||'openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host+',IP:'+ip,'-keyout','admin-lan.key','-out','admin-lan.crt'],
    {cwd:cfg.state,stdio:'ignore'})
  writeFileSync(path(cfg),JSON.stringify(config))
}

await withLab(async({cfg,pool})=>{
  const ca=readFileSync(join(cfg.state,'admin-lan.crt'))
  const pin=createHash('sha256').update(new X509Certificate(ca).publicKey.export({type:'spki',format:'der'})).digest('base64')
  const cli=action=>execFileSync(process.execPath,['apps/scheduler/src/cli.mjs',action],
    {env:{...process.env,WORKTHINK_STACK:cfg.stack,WORKTHINK_PLATFORM_PORT:String(cfg.port)},encoding:'utf8'})
  const status=()=>cli('status').match(/^管理端 HTTPS (.+)$/m)?.[1]
  const port=()=>Number(readFileSync(join(cfg.state,'admin-port'),'utf8'))
  const origin='https://'+host+':'+port()
  assert.equal(status(),origin)
  const call=(url,body,headers={},target=port(),domain=host)=>new Promise((resolve,reject)=>{
    const req=request({host:ip,port:target,servername:domain===ip?'':domain,ca,path:url,agent:false,method:body?'POST':'GET',
      headers:{host:domain+':'+target,origin:'https://'+domain+':'+target,'content-type':'application/json',...headers}},res=>{
        res.resume()
        resolve(res.statusCode)
      })
    req.on('error',reject)
    req.end(JSON.stringify(body))
  })
  const reload=()=>cli('restart-scheduler')
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true,
    args:['--no-proxy-server','--host-resolver-rules=MAP '+host+' '+ip,'--ignore-certificate-errors-spki-list='+pin]})
  try {
    const local=await browser.newPage()
    const remote=await browser.newPage({viewport:{width:375,height:812},colorScheme:'dark'})
    for(const page of [local,remote])page.setDefaultTimeout(10000)
    const emergency=async()=>{
      await local.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
      const link=local.getByRole('link',{name:'进入管理后台'})
      const ticket=new URLSearchParams(new URL(await link.getAttribute('href')).hash.slice(1)).get('ticket')
      assert.equal(await call('/api/session',{ticket}),403)
      await link.click()
      await local.waitForSelector('#setup')
    }
    const setPassword=async password=>{
      await local.click('#setup')
      const fields=local.locator('#fields input')
      for(const [i,value] of ['operator',password,password].entries())await fields.nth(i).fill(value)
      await local.click('#apply')
      await local.waitForSelector('#how')
    }
    const password=token()
    await emergency()
    await setPassword(password)
    await assert.rejects(fetch('http://'+ip+':'+port()+'/',{signal:AbortSignal.timeout(3000)}))
    assert.equal(await call('/',undefined,{host:'localhost:'+port()}),421)
    assert.equal(await call('/api/session',{login:'operator',password},{origin:cfg.origin}),403)
    assert.equal(await call('/api/session',{login:'operator',password:token()}),401)
    await remote.goto(origin)
    await remote.fill('#how [name=login]','operator')
    await remote.fill('#how [name=password]',password)
    await remote.click('#how button')
    await remote.waitForSelector('#app')
    assert(await remote.isHidden('#setup'))
    await remote.reload()
    await remote.waitForSelector('#app')
    const auth=(await remote.context().cookies(origin)).find(c=>c.name==='__Host-wt_operator')
    assert(auth.secure&&auth.httpOnly&&auth.sameSite==='Strict'&&auth.path==='/')
    const cookie=auth.name+'='+auth.value
    assert.equal(await call('/api/groups',{action:'list'},{cookie}),200)
    assert.equal(await call('/api/admin-account',{login:'operator',password:token()},{cookie}),403)
    await local.context().addCookies([{url:local.url(),name:'wt_operator',value:auth.value}])
    assert.equal(await local.evaluate(async()=>(await fetch('/api/overview')).status),401)
    await emergency()
    const recovery=(await local.context().cookies()).find(c=>c.name==='wt_operator')
    assert.equal(await call('/api/overview',undefined,{cookie:auth.name+'='+recovery.value}),401)
    await setPassword(token())
    assert.equal(await call('/api/overview',undefined,{cookie}),401)
    console.log('Verified trusted TLS, admin login, cookie isolation, local recovery and revocation')
    writeFileSync(path(cfg),JSON.stringify({ip,allow:[ip]}))
    reload()
    assert.equal(status(),'https://'+ip+':'+port())
    assert.equal(await call('/',undefined,{},port(),ip),200)
    writeFileSync(path(cfg),JSON.stringify({...config,allow:[ip==='10.0.0.1'?'10.0.0.2':'10.0.0.1']}))
    reload()
    assert.equal(await call('/',undefined,{'x-forwarded-for':'10.0.0.1'}),403)
    const previous=port()
    writeFileSync(path(cfg),JSON.stringify({...config,host:'wrong.example.test'}))
    reload()
    assert.match(status(),/^未启动/)
    await assert.rejects(call('/',undefined,{},previous),{code:'ECONNREFUSED'})
    await local.goto('http://admin-'+cfg.stack+'.localhost:'+port())
    await local.waitForSelector('#how')
    unlinkSync(path(cfg))
    reload()
    assert.equal(status(),'未启用')
    await assert.rejects(call('/'),{code:'ECONNREFUSED'})
    await local.goto('http://admin-'+cfg.stack+'.localhost:'+port())
    await local.waitForSelector('#how')
    console.log('Source filtering, certificate rejection, local fallback and LAN shutdown passed')
  } finally {await browser.close()}
},{beforeUp})
