import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { setEnabled } from '../../apps/scheduler/src/cli.mjs'
import { inspect } from '../../apps/scheduler/src/docker.mjs'
import { until } from './platform-lab.mjs'

export const post = (context,origin,path,data={}) => context.request.post(origin + path,{data,headers:{origin}})

export async function spaceCookie(person) {
  const cookies = await person.context.cookies(person.origin)
  const session = cookies.find(c=>c.name.startsWith('wt_space_'))
  assert(session?.httpOnly && session.sameSite === 'Strict')
  return session.name + '=' + session.value
}

// Node's system resolver on Windows may not resolve *.localhost, while the
// browser does. Always connect to this test's numeric loopback listener.
// Only return the response code so failed assertions cannot print cookies.
export function code(cfg,origin,path,{cookie,ws=false,ticket,from=origin,keep=false}={}) {
  const {host,port,hostname} = new URL(origin)
  assert.equal(port,String(cfg.port))
  assert.match(hostname,/^w-[0-9a-f-]{36}\.localhost$/)
  const headers = {host,origin:from}
  if (cookie) headers.cookie=cookie
  if (ws) Object.assign(headers,{upgrade:'websocket',connection:'Upgrade',
    'sec-websocket-version':'13','sec-websocket-key':randomBytes(16).toString('base64')})
  if (ticket) headers['content-type'] = 'application/x-www-form-urlencoded'
  return new Promise((resolve,reject)=>{
    const req = request({host:'127.0.0.1',port:cfg.port,path,headers,agent:false,
      method:ticket?'POST':'GET'},res=>{res.resume(); resolve(res.statusCode)})
    req.setTimeout(7000,()=>req.destroy(new Error('Timeout')))
    req.once('upgrade',(res,socket)=>{
      if (!keep) { socket.destroy(); resolve(res.statusCode); return }
      socket.setTimeout(0)
      socket.on('error',()=>socket.destroy())
      socket.resume()
      resolve(socket)
    })
    req.once('error',reject)
    req.end(ticket ? new URLSearchParams({ticket}).toString() : undefined)
  })
}

// Observe a second, authenticated channel independently of the browser page.
// A browser navigation may discard the page before emitting a close event.
export async function observeDisconnect(cfg,origin,cookie) {
  const socket = await code(cfg,origin,'/api/remote.mux',{ws:true,keep:true,cookie})
  assert.equal(socket.destroyed,false,'Expected a live mux channel')
  return async () => {
    try { await until(()=>socket.destroyed,'Stale mux channel is still open',8000) }
    finally { socket.destroy() }
  }
}

export async function checkBoundaries(cfg,a,b) {
  const space = await spaceCookie(a)
  const account = path=>code(cfg,a.origin,path,{cookie:space})
  assert.equal(await account('/api/auth/me'),200)
  assert.equal(await account('/api/auth/admin/users'),403)
  assert.equal(await account('/api/auth/setup'),403)
  assert.equal(await code(cfg,b.origin,'/api/auth/me',{cookie:space}),401)
  assert.equal(await code(cfg,b.origin,'/api/remote.mux',{cookie:space,ws:true}),401)
  assert.equal(await code(cfg,a.origin,'/api/remote.mux',{cookie:space,ws:true,from:b.origin}),403)
  assert.equal(await code(cfg,a.origin,'/api/remote.mux',{ws:true}),401)
  const bad = await post(a.context,cfg.origin,'/platform/workspace/ensure',{username:b.name})
  assert.equal(bad.status(),400)
  const handoff = await post(a.context,cfg.origin,'/platform/workspace/open')
  assert.equal(handoff.status(),200)
  const {ticket,destination} = await handoff.json()
  assert.equal(destination,a.origin + '/platform/enter')
  const enter = url=>code(cfg,url,'/platform/enter',{ticket,from:cfg.origin})
  assert.equal(await enter(b.origin),401)
  assert.equal(await enter(a.origin),200)
  assert.equal(await enter(a.origin),401)
  console.log('Workspace and origin checks, internal admin routes and one-use handoff passed')
}

export async function disableActive({cfg,pool,row},a,b,password) {
  const oldA = await spaceCookie(a)
  const oldB = await spaceCookie(b)
  const disconnected = await observeDisconnect(cfg,b.origin,oldB)
  const record = await row(b.name)
  const id = record.container_id
  await setEnabled(pool,b.name,false)
  assert.equal(await code(cfg,b.origin,'/api/auth/me',{cookie:oldB}),401)
  assert.equal(await code(cfg,b.origin,'/api/remote.mux',{cookie:oldB,ws:true}),401)
  assert.equal((await post(b.context,cfg.origin,'/platform/login',{username:b.name,password})).status(),401)
  await disconnected()
  await b.page.waitForURL(cfg.origin + '/login',{timeout:15000})
  await until(async ()=>(await row(b.name)).state === 'stopped','Disabled container kept running')
  assert(!(await inspect('container',id)).State.Running)
  assert.equal(await code(cfg,a.origin,'/api/auth/me',{cookie:oldA}),200)
  await setEnabled(pool,b.name,true)
  assert.equal(await code(cfg,b.origin,'/api/auth/me',{cookie:oldB}),401)
  console.log('Disable revoked live HTTP and WebSocket access and stopped only the target employee')
}
