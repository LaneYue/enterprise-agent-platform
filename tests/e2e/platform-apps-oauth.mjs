import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import Authorization from '@deepseek-ai/dsh-authorization'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Notion from '@deepseek-ai/dsh-notion'
import notionManifest from '@deepseek-ai/dsh-notion/package.json' with {type:'json'}
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Tools from '@deepseek-ai/dsh-tools'
import { Server, createMcpHandler } from '@modelcontextprotocol/server'
import { chromium } from 'playwright-core'
import { Gateway } from '../../apps/platform/src/gateway.mjs'
import { hostname, platform } from '../../apps/platform/src/server.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { oauthCallback } from '../../dsh/patches/oauth-callback.mjs'

const mcpModule = import.meta.resolve('@deepseek-ai/dsh-mcp-client')
const patch = registerHooks({load(url,context,next) {
  const result = next(url,context)
  if (url !== mcpModule) return result
  const input = Buffer.from(result.source).toString()
  if (input.includes('const listenerOrigin = webServer.getOrigin();')) return result
  return {...result, source:oauthCallback(input,(text,anchor,replacement)=>{
    assert.equal(text.split(anchor).length,2)
    return text.replace(anchor,()=>replacement)
  })}
}})
const { McpClientHost } = await import(mcpModule)
patch.deregister()
const { default:McpManager } = await import('@deepseek-ai/dsh-mcp-manager')

async function listen(server,port=0) {
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  return server.address().port
}

const close = server => new Promise(resolve=>server.close(resolve))
async function waitFor(read, matches, describe) {
  const deadline = Date.now()+7000
  do {
    const value = read()
    if (matches(value)) return value
    await delay(20)
  } while (Date.now()<deadline)
  throw new Error(describe)
}

const workspace = randomUUID()
const browserSession = 'a'.repeat(43)
const otherSession = 'b'.repeat(43)
const grantKey = 'mcp-client/notion'
const clientId = 'workthink-synthetic-client'
const accessToken = 'synthetic-access-token'
const minutes = '模拟纪要：周五前完成样表核对。'
const callbackPath = '/mcp/oauth/callback/'+digest(grantKey)
const reservation = createServer()
const port = await listen(reservation)
await close(reservation)
const browserOrigin = 'http://'+hostname(workspace,port)
const callback = browserOrigin+callbackPath
process.env.WORKTHINK_MANAGED = '1'
process.env.WORKTHINK_OAUTH_ORIGIN = browserOrigin

const syntheticMcp = createMcpHandler(()=>{
  const server = new Server({name:'synthetic-notion',version:'1'},{capabilities:{tools:{}}})
  server.setRequestHandler('tools/list',async()=>({tools:[
    {name:'fetch_minutes',inputSchema:{type:'object',properties:{page:{type:'string'}},required:['page']}},
  ]}))
  server.setRequestHandler('tools/call',async({params})=>{
    assert.equal(params.name,'fetch_minutes')
    assert.deepEqual(params.arguments,{page:'synthetic-page'})
    return {content:[{type:'text',text:minutes}]}
  })
  return server
})
const codes = new Map()
let exchanges = 0
let deny = false
let issuer
const oidc = createServer((req,res)=>handleIssuer(req,res).catch(error=>{
  console.error('Synthetic OAuth provider failed for '+new URL(req.url,issuer).pathname,error.message)
  res.writeHead(500).end()
}))

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString()
}

async function handleIssuer(req,res) {
  const url = new URL(req.url,issuer)
  const sendJson = data => res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(data))
  if (url.pathname === '/mcp') {
    if (req.headers.authorization !== 'Bearer '+accessToken) {
      return res.writeHead(401,{'www-authenticate':'Bearer resource_metadata="'+issuer+'/.well-known/oauth-protected-resource/mcp"'}).end()
    }
    if (req.method !== 'POST') return res.writeHead(405).end()
    const request = new Request(url,{method:req.method,headers:req.headers,body:await readBody(req)})
    const response = await syntheticMcp.fetch(request)
    return res.writeHead(response.status,Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
  }
  if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
    return sendJson({resource:issuer+'/mcp',authorization_servers:[issuer]})
  }
  if (url.pathname === '/.well-known/oauth-authorization-server') {
    return sendJson({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',
      registration_endpoint:issuer+'/register',response_types_supported:['code'],
      code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']})
  }
  if (url.pathname === '/register') {
    const metadata = JSON.parse(await readBody(req))
    assert.deepEqual(metadata.redirect_uris,[callback])
    return sendJson({...metadata,client_id:clientId})
  }
  if (url.pathname === '/authorize') {
    const params = url.searchParams
    assert.equal(params.get('client_id'),clientId)
    assert.equal(params.get('redirect_uri'),callback)
    assert.equal(params.get('code_challenge_method'),'S256')
    const code = randomUUID()
    if (!deny) codes.set(code,params.get('code_challenge'))
    const response = new URL(callback)
    response.searchParams.set('state',params.get('state'))
    if (deny) response.searchParams.set('error','access_denied')
    else response.searchParams.set('code',code)
    const link = response.href.replaceAll('&','&amp;')
    return res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
      .end('<!doctype html><a href="'+link+'">Return to workthink</a>')
  }
  if (url.pathname === '/token') {
    const params = new URLSearchParams(await readBody(req))
    const code = params.get('code')
    assert.equal(params.get('client_id'),clientId)
    assert.equal(params.get('redirect_uri'),callback)
    assert.equal(params.get('grant_type'),'authorization_code')
    assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'),codes.get(code))
    codes.delete(code)
    exchanges++
    return sendJson({access_token:accessToken,token_type:'Bearer',expires_in:3600})
  }
  return res.writeHead(404).end()
}

const temp = await mkdtemp(join(tmpdir(),'workthink-apps-oauth-'))
const credentialsFile = join(temp,'test-credentials.yml')
const ctx = new Context()
const originalForward = Gateway.prototype.forward
const observations = []
let browser
let gateway
let owner
let expiringOwner
try {
  issuer = 'http://127.0.0.1:'+await listen(oidc)
  await ctx.plugin(LocalCredentials,{path:credentialsFile,watch:false}).await()
  await ctx.plugin(Authorization).await()
  const web = ctx.plugin(WebServer,{host:'127.0.0.1',port:0,compression:'none'})
  await web.await()
  await waitFor(()=>ctx.webServer.port,Boolean,'DSH temporary web server did not bind')
  const mcpHost = ctx.plugin(McpClientHost)
  await mcpHost.await()

  const ownerFor = timeout => ctx.mcpClientHost.authorization(ctx.mcpClientHost.validate({
    serverName:'workthink-oauth-test',transport:'streamable-http',url:issuer+'/mcp',
    oauth:{credentialKey:grantKey,authorizationTimeoutMs:timeout},
  },['mcp']),()=>{})
  owner = ownerFor(10000)
  const row = {sid:randomUUID(),id:workspace,generation:1,state:'ready'}
  let generation = row.generation
  const pool = {async query(sql,args) {
    assert.match(sql,/s.generation=w.generation AND w.state='ready'/)
    return {rows:args[0]===digest(browserSession) && args[1]===workspace && generation===row.generation ? [row] : []}
  }}
  // The production proxy requires a private container address. This isolated
  // test uses a real DSH listener on loopback behind the same platform route.
  Gateway.prototype.forward = async function(current,req,res,head,options) {
    assert.equal(current,row)
    assert.equal(req.method,'POST')
    assert.equal(head,undefined)
    assert(options.path.startsWith(callbackPath+'?'))
    const answer = await fetch(ctx.webServer.getOrigin()+options.path,{redirect:'manual'})
    await answer.body?.cancel()
    res.writeHead(answer.status).end()
  }
  gateway = platform(pool,{port,key:'synthetic'})
  gateway.prependListener('request',req=>{
    if (req.url.startsWith(callbackPath)) observations.push({
      method:req.method,site:req.headers['sec-fetch-site'],cookie:!!req.headers.cookie,
      origin:req.headers.origin,referer:req.headers.referer,
    })
  })
  await listen(gateway,port)
  browser = await chromium.launch({channel:process.env.WORKTHINK_BROWSER || 'chrome',headless:true})
  async function browserPage(value) {
    const isolated = await browser.newContext()
    await isolated.addCookies([{name:'wt_space_'+port,value,url:browserOrigin,httpOnly:true,sameSite:'Strict'}])
    return isolated.newPage()
  }
  const employee = await browserPage(browserSession)
  const other = await browserPage(otherSession)
  const authorizing = async native => {
    const view = await waitFor(()=>native.current(),current=>['waiting-browser','failed'].includes(current?.phase),
      'DSH did not publish an OAuth authorization URL')
    assert.equal(view.phase,'waiting-browser',view.lastError)
    return view
  }
  async function returnThroughBrowser(page,url,expected) {
    await page.goto(url)
    const returned = page.waitForResponse(response=>response.url()===callback && response.request().method()==='POST')
    await page.getByRole('link',{name:'Return to workthink'}).click()
    const status = (await returned).status()
    assert([expected].flat().includes(status),'Unexpected OAuth callback response '+status)
    assert.equal(page.url(),callback)
  }

  const rejected = await owner.start()
  const first = await authorizing(owner)
  await returnThroughBrowser(other,first.authorizationUrl,401)
  assert.equal(owner.current().phase,'waiting-browser')
  assert.equal(exchanges,0)
  generation++
  await returnThroughBrowser(employee,first.authorizationUrl,401)
  generation--
  const tampered = new URL(first.authorizationUrl)
  tampered.searchParams.set('state','z'.repeat(43))
  await returnThroughBrowser(employee,tampered.href,400)
  await owner.cancel(rejected.id)
  assert.equal(owner.current().phase,'cancelled')
  await returnThroughBrowser(employee,first.authorizationUrl,404)
  assert.equal(exchanges,0)

  expiringOwner = ownerFor(2000)
  await expiringOwner.start()
  const expiring = await authorizing(expiringOwner)
  await waitFor(()=>expiringOwner.current(),view=>view?.phase==='failed','DSH OAuth timeout did not settle')
  await returnThroughBrowser(employee,expiring.authorizationUrl,[404,410])
  await expiringOwner.dispose()
  assert.equal(exchanges,0)

  deny = true
  await owner.start()
  const denied = await authorizing(owner)
  await returnThroughBrowser(employee,denied.authorizationUrl,200)
  await employee.getByRole('status').filter({hasText:'授权未完成。'}).waitFor()
  const refreshed = await employee.reload()
  assert.equal(refreshed.status(),200)
  await employee.getByText('请回到本人工作区的应用页面查看连接状态。').waitFor()
  assert.equal(owner.current().phase,'cancelled')
  assert.equal(exchanges,0)
  deny = false

  await owner.start()
  const valid = await authorizing(owner)
  const observationsStart = observations.length
  await returnThroughBrowser(employee,valid.authorizationUrl,200)
  const [landing,submission] = observations.slice(observationsStart)
  assert.deepEqual(landing,{method:'GET',site:'cross-site',cookie:false,origin:undefined,referer:issuer+'/'})
  assert.deepEqual(submission,{method:'POST',site:'same-origin',cookie:true,origin:browserOrigin,referer:callback})
  await waitFor(()=>owner.current(),view=>view?.phase==='authorized','DSH did not commit the OAuth grant')
  assert.equal((await ctx.credentials.readRecord(grantKey)).kind,'grant')
  await returnThroughBrowser(employee,valid.authorizationUrl,[404,410])
  assert.equal(exchanges,1)
  console.log('MCP OAuth completed through Chromium with one PKCE exchange. Wrong account, stale generation, state mismatch, cancellation, expiry and replay were refused.')

  await owner.dispose()
  owner = undefined
  await mcpHost.dispose()
  assert.equal(notionManifest.version,'0.3.0-rc.1')
  // Prompt assembly is outside this test. The plugin, manager, and tool registry run natively.
  await ctx.plugin(scope=>{
    scope.provide('systemPrompt',{getSectionOrder:()=>0,section:()=>()=>{},tools:()=>{}})
  }).await()
  await ctx.plugin(Tools).await()
  await ctx.plugin(NativeToolRegistry).await()
  await ctx.plugin(McpManager).await()
  await ctx.plugin(Notion,{url:issuer+'/mcp',toolLoading:'eager'}).await()
  const toolName = 'mcp__notion__fetch_minutes'
  const tool = await waitFor(()=>ctx.tools.getAll().find(entry=>entry.name===toolName),Boolean,
    'Notion did not register the synthetic minutes tool')
  const result = await tool.execute({page:'synthetic-page'},{signal:AbortSignal.timeout(3000)})
  assert.deepEqual(result.content,[{type:'text',text:minutes}])
  await ctx.mcpManager.signOut('notion')
  assert.equal(await ctx.credentials.readRecord(grantKey),undefined)
  assert(!ctx.tools.get(toolName))
  assert.equal(exchanges,1)
  console.log('The native Notion plugin listed and read the synthetic minutes. Signing out removed its grant and tool.')
} finally {
  await browser?.close()
  if (gateway) await close(gateway)
  await owner?.dispose()
  await expiringOwner?.dispose()
  await ctx.fiber.dispose()
  await close(oidc)
  Gateway.prototype.forward = originalForward
  await rm(credentialsFile,{force:true})
  await rmdir(temp)
}
