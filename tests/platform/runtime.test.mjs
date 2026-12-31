import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createArgs, createPersonal, resources, requireLabels, verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import { deployment, gatewayImage, managedImage, releaseVersion } from '../../apps/scheduler/src/deployment.mjs'
import { allowedPath, forwardedHeaders, Gateway, responseHeaders, target } from '../../apps/platform/src/gateway.mjs'
import { lanRoute, parseURL } from '../../apps/platform/src/server.mjs'

const row = {id:randomUUID(),owner_id:randomUUID(),volume_id:randomUUID()}
const spec = resources('wt-dev',row)
const labels = Object.fromEntries(Object.entries(spec.labels).map(([k,v])=>['io.workthink.'+k,v]))
const image = 'sha256:'+'a'.repeat(64)

test('release image tags follow the root version and stay aligned across workspaces',()=>{
  const read=path=>JSON.parse(readFileSync(new URL('../../'+path,import.meta.url),'utf8'))
  const rootPkg=read('package.json')
  assert.match(rootPkg.version,/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.equal(releaseVersion,rootPkg.version)
  assert.equal(managedImage,'workthink-managed:v'+rootPkg.version)
  assert.equal(gatewayImage,'workthink-control:v'+rootPkg.version)
  for(const path of ['apps/platform/package.json','apps/scheduler/package.json','dsh/package.json','plugins/office-ui/package.json']){
    assert.equal(read(path).version,rootPkg.version)
  }
  assert.equal(read('dsh/package.json').dependencies['@workthink/office-ui'],rootPkg.version)
  const bundle=read('plugins/office-ui/package.json')
  assert(!bundle.exports['.'] && !bundle.dsh.client)
  for(const [name,version] of Object.entries(bundle.dependencies)){
    const plugin=read('plugins/'+name.slice('@workthink/'.length)+'/package.json')
    assert.equal(plugin.name,name)
    assert.equal(plugin.version,version)
  }
})

test('deployment, image and volume identities come from structured, internal IDs',()=>{
  assert.throws(()=>deployment({WORKTHINK_STACK:'../dev'}))
  assert.throws(()=>deployment({WORKTHINK_STACK:'not a project'}))
  assert.throws(()=>resources('wt- a',row),{code:'invalid_identity'})
  for (const key of Object.keys(row)) assert.throws(()=>resources('wt-dev',{...row,[key]:'x'}),{code:'invalid_identity'})
  assert.notEqual(resources('wt-other',row).volume,spec.volume)
  assert.throws(()=>createArgs(spec,'latest'),{code:'invalid_image'})
  assert.throws(()=>requireLabels(null,spec),{code:'identity_mismatch'})
  for (const key of Object.keys(labels)) {
    assert.throws(()=>requireLabels({...labels,[key]:randomUUID()},spec),{code:'identity_mismatch'})
  }
})

test('Linux relay bridge configuration survives host restarts and rejects drift',()=>{
  const stack='qa'+randomUUID().replaceAll('-','').slice(0,12)
  const env={WORKTHINK_STACK:stack,WORKTHINK_PLATFORM_PORT:'39991',WORKTHINK_RELAY_BRIDGE:'172.17.0.1'}
  const created=deployment(env,true)
  try {
    assert.equal(JSON.parse(readFileSync(created.state+'/deployment.json','utf8')).relayBridge,'172.17.0.1')
    assert.equal(deployment({WORKTHINK_STACK:stack,WORKTHINK_PLATFORM_PORT:env.WORKTHINK_PLATFORM_PORT}).relayBridge,
      '172.17.0.1')
    assert.throws(()=>deployment({...env,WORKTHINK_RELAY_BRIDGE:'172.17.0.2'}),/与部署记录不符/)
  } finally {rmSync(created.state,{recursive:true,force:true})}
})

test('managed editing defaults to native Office and can fall back to read-only preview',t=>{
  t.mock.property(process,'env',{...process.env})
  delete process.env.WORKTHINK_OFFICE_EDITOR
  assert(createArgs(spec,image).includes('WORKTHINK_OFFICE_EDITOR=native'))
  process.env.WORKTHINK_OFFICE_EDITOR='preview'
  assert(createArgs(spec,image).includes('WORKTHINK_OFFICE_EDITOR=preview'))
})

test('the employee launch template never publishes a port or mounts a host path',()=>{
  const args = createArgs(spec,image)
  assert(!args.includes('--add-host'))
  const linux=createArgs(spec,image,'172.17.0.1')
  assert.equal(linux[linux.indexOf('--add-host')+1],'host.docker.internal:172.17.0.1')
  assert.equal(args.at(-1),image)
  assert(args.includes('--pull=never'))
  assert.equal(args[args.indexOf('--mount')+1],'type=volume,source='+spec.volume+',target=/home/workthink')
  assert.equal(args.filter(arg=>arg==='--mount').length,1)
  assert.equal(args[args.indexOf('--user')+1],'workthink')
  assert.equal(args[args.indexOf('--network')+1],spec.network)
  for (const flag of ['--cpus','--memory','--pids-limit','--read-only','--cap-drop','--security-opt']) {
    assert(args.includes(flag))
  }
  assert(!args.some(arg=>/docker\.sock|--publish|--privileged|PASSWORD|KEY|token/.test(arg)))
})

test('each workspace creation resolves the current local image after a rebuild',async()=>{
  let current = image
  const creates = []
  const create = () => createPersonal(spec,async()=>current,async args=>creates.push(args.at(-1)))
  await create()
  current = 'sha256:'+'b'.repeat(64)
  await create()
  assert.deepEqual(creates,[image,current])
})

test('a rebuild between image lookup and create retries the replacement once with the same home',async()=>{
  const next = 'sha256:'+'b'.repeat(64)
  const ids = [image,next]
  const calls = []
  const used = await createPersonal(spec,async()=>ids.shift(),async args=>{
    calls.push(args)
    if (args.at(-1) === image) throw Object.assign(new Error('image removed'),{code:'not_found'})
  })
  assert.equal(used,next)
  assert.deepEqual(calls,[createArgs(spec,image),createArgs(spec,next)])
})

test('other Docker errors and missing resources with unchanged image do not retry',async()=>{
  for (const code of ['docker_timeout','docker_failed','not_found']) {
    let attempts = 0
    await assert.rejects(createPersonal(spec,async()=>image,async()=>{
      attempts++
      throw Object.assign(new Error('create failed'),{code})
    }),{code})
    assert.equal(attempts,1)
  }
})

test('an existing Docker object must have the expected ownership, mount and network before reuse',()=>{
  const baseline = {
    Config:{Labels:labels,User:'workthink'},
    Mounts:[{Name:spec.volume,Type:'volume',Destination:'/home/workthink',RW:true}],
    HostConfig:{NetworkMode:spec.network,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],
      Privileged:false,ReadonlyRootfs:true,PortBindings:{},Memory:2147483648,NanoCpus:2000000000,PidsLimit:512},
    NetworkSettings:{Networks:{[spec.network]:{}}},
  }
  verifyContainer(baseline,spec)
  assert.throws(()=>verifyContainer(baseline,{...spec,relayBridge:'172.17.0.1'}),{code:'container_mismatch'})
  const bridged=structuredClone(baseline)
  bridged.HostConfig.ExtraHosts=['host.docker.internal:172.17.0.1']
  verifyContainer(bridged,{...spec,relayBridge:'172.17.0.1'})
  for (const change of [
    c=>{c.Mounts[0].Name='unrelated'},
    c=>{c.Mounts.push({Type:'bind'})},
    c=>{c.Config.User='root'},
    c=>{c.HostConfig.ReadonlyRootfs=false},
    c=>{c.HostConfig.Privileged=true},
    c=>{c.HostConfig.CapDrop=[]},
    c=>{c.HostConfig.SecurityOpt=[]},
    c=>{c.HostConfig.PidsLimit=0},
    c=>{c.HostConfig.Memory=0},
    c=>{c.HostConfig.NanoCpus=0},
    c=>{c.HostConfig.CapAdd=['ALL']},
    c=>{c.HostConfig.PortBindings={host:[]}},
    c=>{c.NetworkSettings.Networks.another={}},
  ]) {
    const copy = structuredClone(baseline)
    change(copy)
    assert.throws(()=>verifyContainer(copy,spec),{code:'container_mismatch'})
  }
})

test('gateway admits native RPC and sidebar paths without exposing internal account management',()=>{
  const allowed = (path,ws)=>allowedPath(parseURL(path),ws)
  for (const path of ['/','/assets/main.js','/api/session/list','/api/auth/me','/sidebar/file',
    '/plugins/plugin.js','/manifest.webmanifest','/open-in-app/apps']) assert(allowed(path))
  for (const path of ['/login','/setup','/api/auth/setup','/api/auth/login','/api/auth/admin/users',
    '/api/auth%2fadmin/users','/api/pair','/api/token','/open-in-app/open','/platform/session','/sidebar//x']) {
    assert(!allowed(path))
  }
  assert(allowed('/api/remote.mux',true))
  assert(allowed('/sidebar/ws/changes',true))
  assert(!allowed('/api/session/list',true))
  assert(!allowed('/api/auth/me',true))
})

test('LAN workspaces expose the editor and its bundled assets under the workspace prefix',()=>{
  const host='192.168.10.20:3090'
  for (const asset of ['edit','view.js','surface.js','office.css','better/index.js','better/index.css','better/licenses.txt',
    'better/assets/Ba_43-YT.wasm','better/assets/1WQMQju2.js','better/assets/SHTuApV8.zst','better/assets/LQAMj23h.json']) {
    const route='/workthink/office/'+asset
    const req={headers:{host},url:'/w-'+row.id+route}
    assert.deepEqual(lanRoute(req,host),{workspace:row.id})
    assert.equal(req.url,route)
    assert(allowedPath(parseURL(req.url)))
    assert(!allowedPath(parseURL(req.url),true))
  }
  for (const path of ['/workthink-office/edit','/workthink/office/engine.js','/workthink/office/edit/',
    '/workthink/office/better/build.mjs','/workthink/office/better/assets/private.js',
    '/workthink/office/better/assets/abcd1234.js.map','/workthink/office/better/assets%2Fabcd1234.js',
    '/workthink/office/edit%2Fother','/workthink%2foffice/edit']) assert(!allowedPath(parseURL(path)))
})

test('only rendered Office tiles carry the frame, position and validated spreadsheet headers',()=>{
  const path='/workthink/office/edit'
  const input={'content-type':'image/png','x-office-frame':'12','x-office-top':'30',
    'x-office-grid':'unused','set-cookie':'private'}
  const tile=responseHeaders(input,path)
  assert.equal(tile['x-office-top'],'30')
  assert.equal(tile['x-office-frame'],'12')
  assert(!tile['set-cookie'] && !tile['x-office-grid'])
  assert(!responseHeaders(input,'/sidebar/file')['x-office-top'])
  assert(!responseHeaders({...input,'content-type':'application/json'},path)['x-office-top'])
  assert(!responseHeaders({...input,'x-office-top':'invalid'},path)['x-office-top'])
  const grid={rows:[[0,'0'],[17,'1']],columns:[[0,''],[136,'A']]}
  const sheet={...input,'x-office-grid':JSON.stringify({...grid,extra:'private'})}
  assert.deepEqual(JSON.parse(responseHeaders(sheet,path)['x-office-grid']),grid)
  const forward=fields=>JSON.parse(responseHeaders({...input,
    'x-office-grid':JSON.stringify({...grid,...fields,extra:'private'})},path)['x-office-grid'])
  const cell=[9000,13800,1800,300,5,46]
  const scale=82/1500
  assert.deepEqual(forward({scale,cell}),{...grid,scale,cell})
  const last=[0,0,1,1,16383,1048575]
  for(const scale of [1/160,1]) assert.deepEqual(forward({scale,cell:last}),{...grid,scale,cell:last})
  for(const scale of ['0.1',null,0,1/161,1.01]) assert.deepEqual(forward({scale,cell}),{...grid,cell})
  for(const cell of [null,{},[0,0,1,1,1],[0,0,1,1,1,1,'private'],[0,0,1,1,1,'1'],
    [-1,0,1,1,0,0],[0,0.5,1,1,0,0],[0,0,0,1,0,0],[0,0,1,0,0,0],
    [0x7fffffff,0,1,1,0,0],[0,0x7fffffff,1,1,0,0],[0,0,1,1,16384,0],[0,0,1,1,0,1048576]]) {
    assert.deepEqual(forward({scale,cell}),{...grid,scale})
  }
  assert(!responseHeaders(sheet,'/sidebar/file')['x-office-grid'])
  assert(!responseHeaders({...sheet,'content-type':'application/json'},path)['x-office-grid'])
  for(const rows of [null,[[0,'bad label']],[[1.5,'1']],Array(257).fill([0,'1'])]) {
    assert(!responseHeaders({...input,'x-office-grid':JSON.stringify({...grid,rows})},path)['x-office-grid'])
  }
})

test('upstream authority and credentials are server controlled for HTTP and WebSocket',()=>{
  for (const address of [undefined,'localhost','::1','127.0.0.1','1.2.3.4','172.32.1.2','10.1.1.2:9090']) {
    assert.throws(()=>target(address),{status:503})
  }
  const incoming = {host:'untrusted.invalid',origin:'http://client.invalid',cookie:'browser=private',
    authorization:'other','x-user-id':'test','x-forwarded-for':'other',range:'bytes=5-9','sec-websocket-key':'sample'}
  const headers = forwardedHeaders(incoming,'172.25.0.3','dsh_session=internal')
  assert.deepEqual(headers,{host:'172.25.0.3:3080',origin:'http://172.25.0.3:3080',
    cookie:'dsh_session=internal',range:'bytes=5-9'})
  const ws = forwardedHeaders(incoming,'10.1.1.2','dsh_session=internal',true)
  assert.equal(ws.upgrade,'websocket')
  assert.equal(ws.cookie,'dsh_session=internal')
  assert.equal(ws['sec-websocket-key'],'sample')
  assert(!ws.authorization)
})

test('gateway closes stale streams on revocation, generation change or lost authorization state',async t=>{
  let live = [{sid:'active',address:'172.21.0.2',id:row.id,generation:1}]
  const gateway = new Gateway({async query(){if(!live) throw new Error('offline');return {rows:live}}},'for-tests')
  t.after(()=>gateway.close())
  const closed = []
  for (const sid of ['active','expired','restarted']) {
    gateway.entries.set(sid,{...live[0],channels:new Set([{destroy:()=>closed.push(sid)}])})
  }
  live.push({...live[0],sid:'restarted',generation:2})
  await gateway.sweep()
  assert.deepEqual(closed,['expired','restarted'])
  assert(gateway.entries.has('active'))
  live = null
  await gateway.sweep()
  assert.deepEqual(closed,['expired','restarted','active'])
})
