import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { Gateway, allowedPath, isOAuthCallback, oauthCallbackQuery } from '../../apps/platform/src/gateway.mjs'
import { hostname, platform } from '../../apps/platform/src/server.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { oauthCallback } from '../../dsh/patches/oauth-callback.mjs'

const workspace = randomUUID()
const accountCookie = 'b'.repeat(43)
const callbackState = 'c'.repeat(43)
const path = '/mcp/oauth/callback/' + 'a'.repeat(64)
const query = 'state=' + callbackState + '&code=synthetic%26code'
const callbackURL = path + '?' + query
const deniedQuery = 'state='+callbackState+'&error=access_denied'
const externalPort = 3090
const authority = hostname(workspace,externalPort)

function call(port,{host=authority,path=callbackURL,method='GET',headers={},payload}={}) {
  return new Promise((resolve,reject) => {
    const req = request({host:'127.0.0.1',port,path,method,headers:{host,...headers}}, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}))
      res.on('error',reject)
    })
    req.on('error',reject)
    req.end(payload)
  })
}

test('OAuth only accepts the fixed MCP callback path and forwards validated OAuth fields',()=>{
  assert(isOAuthCallback(path))
  assert.equal(allowedPath(new URL(callbackURL,'http://test.invalid')),false)
  for (const invalid of [path+'/',path+'0',path.toUpperCase(),'/mcp/oauth/callback/short','/api/mcp/oauth/callback/'+path.split('/').at(-1)]) {
    assert.equal(isOAuthCallback(invalid),false)
  }
  assert.deepEqual([...oauthCallbackQuery(query+'&session_state=ignored')],[
    ['state',callbackState],['code','synthetic&code'],
  ])
  assert.deepEqual([...oauthCallbackQuery('state='+callbackState+'&error=access_denied')],[
    ['state',callbackState],['error','access_denied'],
  ])
  for (const invalid of ['',null,'state=short&code=synthetic',query+'&code=second',query+'&error=denied',
    query+'&iss=https://issuer.invalid&iss=https://second.invalid','state='+callbackState+'&code=%0A',
    query+'&state='+callbackState,'state='+callbackState,'state='+callbackState+'&code='+ 'x'.repeat(8192)]) {
    assert.throws(()=>oauthCallbackQuery(invalid),{status:400})
  }
})

test('OAuth landing page is static and submits only through a current same-origin workspace session',async t=>{
  let revoked = false
  let generation = 7
  const row = {sid:randomUUID(),id:workspace,generation,login_generation:generation,state:'ready',address:'172.24.0.6'}
  const pool = {async query(sql,args) {
    assert.match(sql,/s.generation=w.generation AND w.state='ready'/)
    const ready = args[0] === digest(accountCookie) && args[1] === workspace && !revoked && generation === row.generation
    return {rows:ready ? [row] : []}
  }}
  const forwarded = t.mock.method(Gateway.prototype,'forward',async (current,req,res,head,options)=>{
    assert.equal(current,row)
    assert.equal(req.method,'POST')
    assert.equal(head,undefined)
    assert([callbackURL,path+'?'+deniedQuery].includes(options.path))
    res.writeHead(200).end('accepted')
  })
  const server = platform(pool,{port:externalPort,key:'synthetic'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const port = server.address().port

  const landing = await call(port,{headers:{'sec-fetch-site':'cross-site','x-forwarded-host':'untrusted.invalid'}})
  assert.equal(landing.status,200)
  assert.equal(landing.headers['cache-control'],'no-store')
  assert.match(landing.headers['content-security-policy'],/frame-ancestors 'none'/)
  assert(!landing.body.includes(callbackState))
  assert(!landing.body.includes('synthetic'))
  assert.equal(forwarded.mock.callCount(),0)
  const script = /<script>([\s\S]*?)<\/script>/.exec(landing.body)[1]
  const hash = createHash('sha256').update(script).digest('base64')
  assert(landing.headers['content-security-policy'].includes("'sha256-"+hash+"'"))
  for (const [search,message] of [[query,/已返回 WorkThink/],[deniedQuery,/授权未完成。.*重试/]]) {
    const history = {replaceState:t.mock.fn()}
    const fetch = t.mock.fn(async (url,options)=>{
      assert.equal(history.replaceState.mock.callCount(),1)
      assert.equal(history.replaceState.mock.calls[0].arguments[2],path)
      assert.equal(url,path)
      assert.equal(options.mode,'same-origin')
      assert.equal(options.credentials,'same-origin')
      assert.deepEqual(JSON.parse(options.body),{query:search})
      return {ok:true}
    })
    const status = {}
    await runInNewContext(script,{location:{pathname:path,search:'?'+search},URLSearchParams,history,document:{querySelector:()=>status},fetch})
    assert.match(status.textContent,message)
    assert.equal(fetch.mock.callCount(),1)
  }

  const refreshed = await call(port,{path})
  assert.equal(refreshed.status,200)
  assert.equal(refreshed.headers['cache-control'],'no-store')
  assert.match(refreshed.headers['content-type'],/^text\/html/)
  assert.match(refreshed.body,/请回到本人工作区的应用页面查看连接状态/)
  assert.doesNotMatch(refreshed.body,/<script>/)
  assert.equal(forwarded.mock.callCount(),0)

  const validHeaders = {'content-type':'application/json',origin:'http://'+authority,
    'sec-fetch-site':'same-origin',cookie:'wt_space_'+externalPort+'='+accountCookie}
  const post = {path,method:'POST',headers:validHeaders,payload:JSON.stringify({query})}
  assert.equal((await call(port,{...post,headers:{...validHeaders,cookie:''}})).status,401)
  assert.equal((await call(port,{...post,headers:{...validHeaders,origin:'http://untrusted.invalid'}})).status,403)
  assert.equal((await call(port,{...post,headers:{...validHeaders,'sec-fetch-site':'cross-site'}})).status,403)
  assert.equal((await call(port,{...post,path:callbackURL})).status,400)
  assert.equal((await call(port,{...post,host:'attacker.localhost:'+externalPort})).status,421)
  const other = hostname(randomUUID(),externalPort)
  assert.equal((await call(port,{...post,host:other,headers:{...validHeaders,origin:'http://'+other}})).status,401)
  assert.equal((await call(port,{...post,payload:JSON.stringify({query:query+'&state=duplicate'})})).status,400)
  assert.equal(forwarded.mock.callCount(),0)
  assert.equal((await call(port,post)).body,'accepted')
  assert.equal((await call(port,{...post,payload:JSON.stringify({query:deniedQuery})})).status,200)
  assert.equal(forwarded.mock.callCount(),2)
  generation++
  assert.equal((await call(port,post)).status,401)
  generation--
  revoked = true
  assert.equal((await call(port,post)).status,401)
  assert.equal(forwarded.mock.callCount(),2)
})

test('the managed compatibility patch advertises only the configured workthink origin',()=>{
  const raw = readFileSync(new URL(import.meta.resolve('@deepseek-ai/dsh-mcp-client')),'utf8')
  // The local install may already have the branding transform applied.
  const source = raw.includes('const listenerOrigin = webServer.getOrigin();') ? raw : oauthCallback(raw,(value,before,after)=>{
    assert.equal(value.split(before).length,2)
    return value.replace(before,()=>after)
  })
  const start = source.indexOf('const listenerOrigin = webServer.getOrigin();')
  const end = source.indexOf('attempt.removeCallback =',start)
  const choose = source.slice(start,end) + '\n({advertised:redirectUri, listener:redirect.origin})'
  const lookup = env => runInNewContext(choose,{
    process:{env},URL,path,webServer:{getOrigin:()=> 'http://172.24.0.6:3080'},McpLocalError:Error,
  })
  assert.equal(lookup({}).advertised,'http://172.24.0.6:3080'+path)
  const external = 'http://'+authority
  const managed = lookup({WORKTHINK_MANAGED:'1',WORKTHINK_OAUTH_ORIGIN:external})
  assert.equal(managed.advertised,external+path)
  assert.equal(managed.listener,'http://172.24.0.6:3080')
  const lanOrigin = 'https://192.168.10.20:'+externalPort+'/w-'+workspace
  const lanManaged = lookup({WORKTHINK_MANAGED:'1',WORKTHINK_OAUTH_ORIGIN:lanOrigin})
  assert.equal(lanManaged.advertised,lanOrigin+path)
  assert.equal(lanManaged.listener,'http://172.24.0.6:3080')
  for (const configured of [
    undefined,'https://attacker.invalid',external+'/other',external+'@attacker.invalid',
    'http://192.168.10.20:'+externalPort+'/w-'+workspace,
    'https://198.51.100.10:'+externalPort+'/w-'+workspace,
    'https://192.168.10.999:'+externalPort+'/w-'+workspace,
    'https://192.168.010.20:'+externalPort+'/w-'+workspace,
    'https://192.168.10.20:3080/w-'+workspace,
    lanOrigin+'/',lanOrigin+'/extra',
  ]) {
    assert.throws(()=>lookup({WORKTHINK_MANAGED:'1',WORKTHINK_OAUTH_ORIGIN:configured}),/callback origin is unavailable/)
  }
})

test('LAN HTTPS path routing handles OAuth callbacks, settings sign-out and workspace-scoped healthz',async t=>{
  const lanHost = '192.168.10.20:'+externalPort
  const prefix = '/w-'+workspace
  const row = {sid:randomUUID(),id:workspace,generation:3,login_generation:3,state:'ready',address:'172.24.0.6'}
  let revoked = false
  const pool = {
    async query(sql,args) {
      if (sql.includes('AS paused FROM scheduler_state')) return {rows:[{paused:false}]}
      const ready = args[0] === digest(accountCookie) && args[1] === workspace && !revoked
      return {rows:ready ? [row] : []}
    },
    async connect() {
      return {
        async query(sql) { if (sql.includes('revoked_at=now()')) revoked = true },
        release() {},
      }
    },
  }
  const forwarded = t.mock.method(Gateway.prototype,'forward',async (current,req,res,head,options)=>{
    assert.equal(current,row)
    assert.equal(options.path,callbackURL)
    res.writeHead(200).end('lan-accepted')
  })
  const server = platform(pool,{port:externalPort,key:'synthetic',lan:{host:lanHost,cert:'',key:''}})
  t.after(()=>server.close())
  const invoke = ({method='GET',url,headers={},payload}) => new Promise(resolve => {
    const req = Object.assign(Readable.from(payload ? [Buffer.from(payload)] : []),{
      method,url,headers:{host:lanHost,...headers},socket:{encrypted:true},
    })
    const resHeaders = {}
    const res = {
      socket:{encrypted:true},
      setHeader(k,v){ resHeaders[k.toLowerCase()] = v },
      writeHead(code,extra={}){
        for (const [k,v] of Object.entries(extra)) resHeaders[k.toLowerCase()] = v
        this.statusCode = code
        return this
      },
      end(body=''){ resolve({status:this.statusCode,headers:resHeaders,body:String(body)}) },
    }
    server.emit('request',req,res)
  })
  assert.equal((await invoke({url:'/healthz'})).status,200)
  assert.equal((await invoke({url:prefix+'/healthz'})).status,401)
  const landing = await invoke({url:prefix+callbackURL,headers:{'sec-fetch-site':'cross-site'}})
  assert.equal(landing.status,200)
  assert.match(landing.body,/<script>/)
  const refreshed = await invoke({url:prefix+path})
  assert.equal(refreshed.status,200)
  assert.doesNotMatch(refreshed.body,/<script>/)
  const postHeaders = {
    'content-type':'application/json',origin:'https://'+lanHost,'sec-fetch-site':'same-origin',
    cookie:'__Host-wt_space_'+externalPort+'='+accountCookie,
  }
  const submitted = await invoke({method:'POST',url:prefix+path,headers:postHeaders,payload:JSON.stringify({query})})
  assert.equal(submitted.status,200)
  assert.equal(submitted.body,'lan-accepted')
  assert.equal(forwarded.mock.callCount(),1)
  const logout = await invoke({
    method:'POST',url:'/api/auth/logout',
    headers:{...postHeaders,referer:'https://'+lanHost+prefix+'/'},
  })
  assert.equal(logout.status,200)
  assert.equal(revoked,true)
  assert.match(logout.headers['set-cookie'],/__Host-wt_space_3090=; Secure;/)
  assert.equal(logout.headers['clear-site-data'],'"cache", "storage"')
})
