import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { derive, digest, hashPassword, token, transaction, validLogin, validPassword,
  validToken, verifyPassword } from '../../apps/platform/src/shared.mjs'
import { cookie, destination, hostname, lanRoute, parseURL, platform } from '../../apps/platform/src/server.mjs'
import { session, status } from '../../apps/platform/src/store.mjs'

test('employee IDs stay compatible with both the database and ordinary DSH logins',()=>{
  for (const name of ['pilot01','a','demo-1_me','b'.repeat(32)]) assert(validLogin(name))
  for (const name of ['','UPPER','a'.repeat(33),'-admin','a b','员工','x/..',null,{}]) assert(!validLogin(name))
  for (const value of [null,{},'','x'.repeat(7),'a'.repeat(257)]) assert(!validPassword(value))
  assert(validPassword('x'.repeat(8)))
  assert(validPassword('🐳'.repeat(256)))
  assert(!validPassword('🐳'.repeat(7)))
  assert(validPassword('x'.repeat(12)))
  assert(validPassword('y'.repeat(256)))
})

test('password verifiers are salted and the whole password has to match',async()=>{
  const value = token()
  const hash = await hashPassword(value)
  assert(!hash.includes(value))
  assert.notEqual(hash,await hashPassword(value))
  assert(await verifyPassword(value,hash))
  assert(!await verifyPassword(value.slice(1),hash))
  assert(!await verifyPassword(value))
  assert(!await verifyPassword(value,'bad:record'))
  await assert.rejects(hashPassword('short'))
})

test('opaque tokens and derived keys cannot be reused for different roles or workspaces',async()=>{
  const secret = token(), id = randomUUID()
  assert(validToken(secret))
  assert.match(digest(secret),/^[a-f0-9]{64}$/)
  assert.notEqual(derive(secret,'setup',id),derive(secret,'employee',id))
  assert.notEqual(derive(secret,'employee',id),derive(secret,'employee',randomUUID()))
  for (const invalid of [undefined,'',secret+' ',secret.slice(1),{},[secret]]) {
    assert(!validToken(invalid))
    assert.equal(await session(null,invalid),null)
  }
})

test('errors roll transactions back before releasing the client',async()=>{
  const actions = []
  const client = {query:async sql=>actions.push(sql),release:()=>actions.push('release')}
  const pool = {connect:async()=>client}
  assert.equal(await transaction(pool,async ()=>1),1)
  await assert.rejects(transaction(pool,async()=>{throw new Error('cancelled')}))
  assert.deepEqual(actions,['BEGIN','COMMIT','release','BEGIN','ROLLBACK','release'])
})

test('workspace progress omits private route, container, owner and volume identifiers',()=>{
  const safe = {state:'starting',generation:2,operationId:randomUUID(),failure:null}
  const value = status({...safe,operation_id:safe.operationId,owner_id:randomUUID(),
    volume_id:randomUUID(),address:'172.18.1.9',container_id:'local',password_hash:'private'})
  assert.deepEqual(value,safe)
})

test('only the exact portal and workspace origins of this deployment are recognized',()=>{
  const id = randomUUID()
  assert.deepEqual(destination('127.0.0.1:3090',3090),{portal:true})
  assert.deepEqual(destination(hostname(id,3090),3090),{workspace:id})
  for (const host of ['localhost:3080','127.0.0.1:3091','w-foo.localhost:3090',hostname(id,3090)+'.site',
    'app.'+hostname(id,3090),undefined]) assert.throws(()=>destination(host,3090),{status:421})
  assert.equal(cookie({cookie:'id=right; valid=1'},'id'),'right')
  assert.equal(cookie({cookie:'id=one; id=two'},'id'),undefined)
  assert.equal(cookie({cookie:'other-id=secret'},'id'),undefined)
  for (const raw of ['https://example.invalid/','//other','/../api','/\\private','/a#b','/?token=invalid']) {
    assert.throws(()=>parseURL(raw),{status:400})
  }
})

test('portal rejects cross-origin writes and invalid sessions before touching Docker or PostgreSQL',async t=>{
  const server = createServer()
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const valid = platform({},{port:server.address().port,key:token()})
  await new Promise(resolve=>server.close(resolve))
  valid.listen(+new URL(base).port,'127.0.0.1')
  await once(valid,'listening')
  t.after(()=>{ valid.close(); valid.closeAllConnections() })
  const send = (path,origin,body='{}')=>fetch(base + path,{method:'POST',
    headers:{origin,'content-type':'application/json'},body})
  assert.equal((await send('/platform/workspace/ensure','http://example.invalid')).status,403)
  assert.equal((await send('/platform/workspace/ensure',base)).status,401)
  assert.equal((await send('/platform/login',base,'invalid')).status,400)
  assert.equal((await send('/platform/activate',base)).status,400)
  assert.equal((await send('/platform/login',base,'a'.repeat(8200))).status,413)
  assert.deepEqual(await (await fetch(base + '/platform/session')).json(),{login:null})
  const page = await fetch(base+'/login')
  assert.equal(page.headers.get('cache-control'),'no-store')
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  const body = await page.text()
  assert.match(body,/登录 WorkThink/)
  assert.match(body,/href="\/favicon\.svg"/)
  assert.match(body,/src="\/platform\/glass\.js"/)
  assert.match(body,/id="togglePw"[^>]*data-visible="false"/)
  assert.match(body,/class="pw-eye"/)
  assert.doesNotMatch(body,/>显示<\/button>/)
  assert.doesNotMatch(body,/使用工作账号进入个人工作区|数据分析 · 表格处理 · 文档写作/)
  const glass = await fetch(base + '/platform/glass.js')
  assert.equal(glass.status,200)
  assert.match(glass.headers.get('content-type') ?? '',/^text\/javascript\b/)
  const glassSrc = await glass.text()
  assert(glassSrc.includes('WorkThinkGlass'))
  assert(glassSrc.includes('Copyright (c) 2026 Bilal Abdullah Gürşen'))
  assert(glassSrc.includes('Copyright (c) 2026 Jakub Antalik'))
  assert(glassSrc.includes('Permission is hereby granted, free of charge'))
  assert(glassSrc.includes('THE SOFTWARE IS PROVIDED "AS IS"'))
  assert(!glassSrc.includes('cssText') && !glassSrc.includes('data:image/svg+xml'))
  const favicon = await fetch(base + '/favicon.svg')
  assert.equal(favicon.status,200)
  assert.match(favicon.headers.get('content-type') ?? '',/^image\/svg\+xml\b/)
  const svg = await favicon.text()
  assert(svg.includes('#83ca41') && svg.includes('#ff8621'))
  const logo = await fetch(base + '/platform/logo.png')
  assert.equal(logo.status,200)
  assert.equal(logo.headers.get('content-type'),'image/png')
  const bytes = Buffer.from(await logo.arrayBuffer())
  assert.deepEqual(bytes.subarray(0,4),Buffer.from([0x89,0x50,0x4e,0x47]))
})

test('a direct TLS entry binds HTTP, auth root calls and WebSocket paths to the configured IP and workspace',()=>{
  const host='192.168.10.20:3090', id=randomUUID(), prefix='/w-'+id+'/'
  for(const path of ['api/remote.mux','platform/files?offset=0','mcp/oauth/callback/'+'a'.repeat(64),'']) {
    const req={headers:{host},url:prefix+path}
    assert.deepEqual(lanRoute(req,host),{workspace:id})
    assert.equal(req.url,'/'+path)
  }
  for(const [method,url] of [['GET','/api/auth/me'],['GET','/api/auth/capabilities'],['POST','/api/auth/logout'],['GET','/logout']]) {
    const call=referer=>lanRoute({headers:{host,referer},method,url},host)
    assert.deepEqual(call('https://'+host+prefix),{workspace:id})
    for(const source of [undefined,'https://other.test'+prefix,'http://'+host+prefix,'https://'+host+'/'])
      assert.throws(()=>call(source),{status:403})
  }
  assert.throws(()=>lanRoute({headers:{host:'127.0.0.1:3090'},url:prefix},host),{status:421})
  assert.throws(()=>destination(host,3090),{status:421})
})
