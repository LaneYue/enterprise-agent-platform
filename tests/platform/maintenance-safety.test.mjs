import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { PassThrough,Readable,Writable } from 'node:stream'
import { test } from 'node:test'
import { volumeBytes } from '../../apps/admin/src/metrics.mjs'
import { internalPassword,rewrapLogin } from '../../apps/platform/src/internal-login.mjs'
import { derive } from '../../apps/platform/src/shared.mjs'
import { archiveStream,ArchiveTimeout } from '../../apps/scheduler/src/archive-stream.mjs'
import { withDeploymentLock } from '../../apps/scheduler/src/deployment-lock.mjs'
import { resources } from '../../apps/scheduler/src/docker.mjs'

const project=()=>'wt-qa'+randomBytes(9).toString('hex')
const secrets=()=>({userKey:randomBytes(32).toString('hex'),adminKey:randomBytes(32).toString('hex')})

test('offline operations nest in one command and serialize only their own project',async()=>{
  const cfg={project:project()}
  const opened=Promise.withResolvers(),finish=Promise.withResolvers()
  const operation=withDeploymentLock(cfg,async()=>{
    await withDeploymentLock({...cfg},async()=>opened.resolve())
    return finish.promise
  })
  try {
    await Promise.race([opened.promise,operation])
    await assert.rejects(withDeploymentLock(cfg,()=>assert.fail('concurrent admission')),/独占/)
    assert.equal(await withDeploymentLock({project:project()},()=>13),13)
  } finally {finish.resolve();await operation}
  await assert.rejects(withDeploymentLock(cfg,()=>{throw Error('interrupted')}),/interrupted/)
  assert.equal(await withDeploymentLock(cfg,()=>true),true)
})

test('a copied home keeps only its sealed DSH password across successive restores',()=>{
  const source=secrets(),a=secrets(),b=secrets(),row={id:randomUUID(),provisioned:true}
  const recovered=rewrapLogin(source,a,row)
  assert(recovered.setup===null)
  const copied={...row,dsh_login:recovered.login}
  const original=derive(source.userKey,'employee',row.id)
  assert(recovered.login!==original&&internalPassword(a.userKey,copied)===original)
  assert.throws(()=>internalPassword(source.userKey,copied))
  assert.throws(()=>internalPassword(a.userKey,{...copied,id:randomUUID()}))
  const second=rewrapLogin(a,b,copied)
  assert(recovered.login!==second.login)
  assert(internalPassword(b.userKey,{...copied,dsh_login:second.login})===original)
  const partial=rewrapLogin(source,a,{...row,provisioned:false})
  const interrupted={...row,dsh_setup:partial.setup}
  assert(internalPassword(a.adminKey,interrupted,true)===derive(source.adminKey,'setup',row.id))
  assert.throws(()=>internalPassword(a.userKey,interrupted,true))
})

test('archive watchdog bounds stalled data and hung child exits; successful streams remain intact',async()=>{
  const sink=()=>new Writable({write(chunk,encoding,done){done()}})
  for(const input of [new PassThrough(),Readable.from(['done'])]) {
    const stopped=Promise.withResolvers()
    const signals=[]
    let cleaned=false
    const runner={exit:stopped.promise,child:{kill:signal=>{signals.push(signal);stopped.resolve()}},
      cleanup:async()=>{cleaned=true}}
    await assert.rejects(archiveStream(runner,input,new PassThrough(),sink(),{idleMs:35,exitMs:35}),ArchiveTimeout)
    assert.deepEqual(signals,['SIGTERM'])
    assert(cleaned&&input.destroyed)
  }
  let bytes=''
  const output=new Writable({write(chunk,encoding,done){bytes+=chunk;done()}})
  await archiveStream(null,Readable.from(['a','bc']),new PassThrough(),output)
  assert.equal(bytes,'abc')
})

test('a volume scan checks both owners and cannot create a volume or run under the employee process tree',async()=>{
  const host={cfg:{project:project()}}
  const row={id:randomUUID(),owner_id:randomUUID(),volume_id:randomUUID(),container_id:'a'.repeat(64)}
  const spec=resources(host.cfg.project,row)
  const labels=Object.fromEntries(Object.entries(spec.labels).map(([k,v])=>['io.workthink.'+k,v]))
  const fixture={
    Id:row.container_id,Image:'sha256:'+'f'.repeat(64),Name:'/'+spec.name,State:{Running:true},
    Config:{Labels:labels,User:'workthink'},
    Mounts:[{Name:spec.volume,Type:'volume',Destination:'/home/workthink',RW:true}],
    HostConfig:{NetworkMode:spec.network,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],
      Privileged:false,ReadonlyRootfs:true,PortBindings:{},Memory:2147483648,NanoCpus:2000000000,PidsLimit:512},
    NetworkSettings:{Networks:{[spec.network]:{}}}
  }
  let launches=0
  const run=async args=>{
    launches++
    assert.equal(args[0],'run')
    assert.equal(args[args.indexOf('--volumes-from')+1],fixture.Id+':ro')
    assert.equal(args[args.indexOf('--network')+1],'none')
    assert(args.includes(fixture.Image))
    for(const flag of ['--read-only','--rm','--pull=never','--memory','--cpus']) assert(args.includes(flag))
    return '1234\t/home/workthink'
  }
  const inspect=async kind=>kind==='container'?fixture:{Labels:labels}
  assert.equal(await volumeBytes(host,row,run,inspect),1234)
  await assert.rejects(volumeBytes(host,row,run,async kind=>kind==='container'?fixture:{Labels:{}}),{code:'identity_mismatch'})
  fixture.Config.Labels={}
  await assert.rejects(volumeBytes(host,row,run,inspect),{code:'identity_mismatch'})
  assert.equal(launches,1)
})
