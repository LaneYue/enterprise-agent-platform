import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gatewayImage as image } from '../../apps/scheduler/src/deployment.mjs'
import { keepBeforeBuild,keepImage,previousGateway } from '../../apps/scheduler/src/image-history.mjs'

const prior='sha256:'+'a'.repeat(64)
const digest='sha256:'+'b'.repeat(64)
const target={Id:'sha256:'+'c'.repeat(64),Os:'linux',Architecture:'amd64'}
const container={Image:prior,ImageManifestDescriptor:{digest}}
const missing=async()=>null
const unexpected=async()=>{throw Error('Unexpected Docker command')}

test('prefer the original local image even if a new build is different',async()=>{
  const lookup=async(kind,id)=>{assert.equal(kind,'image');assert.equal(id,prior);return {Id:prior}}
  assert.equal(await previousGateway({Image:prior},target,lookup,unexpected),prior)
})

test('missing image index needs an identical, verified platform-specific manifest',async()=>{
  const run=async args=>{
    assert.deepEqual(args,['image','inspect','--platform','linux/amd64','--format','{{.Id}}',target.Id])
    return digest
  }
  assert.equal(await previousGateway(container,target,missing,run),target.Id)
  for(const operation of [()=>previousGateway(container,target,missing,async()=>target.Id),
    ()=>previousGateway({Image:prior},target,missing,unexpected),
    ()=>previousGateway(container,target,missing,unexpected),
    ()=>previousGateway(container,{...target,Architecture:'bad flag'},missing,run)])
    await assert.rejects(operation,/无法确认原网关的回退镜像/)
})

test('retain in-use images before a same-tag build without overwriting an existing reference',async()=>{
  const retained='workthink-control:retained-'+prior.slice(7)
  const images=new Map([[image,{Id:prior}]])
  const lookup=async(kind,name)=>{assert.equal(kind,'image');return images.get(name)}
  let users='',writes=0
  const run=async args=>{
    if(args[0]==='ps'){
      assert.deepEqual(args,['ps','-aq','--filter','ancestor='+prior])
      return users
    }
    assert.deepEqual(args,['image','tag',prior,retained])
    images.set(retained,{Id:prior})
    writes++
  }
  await keepBeforeBuild(image,lookup,run)
  assert.equal(writes,0)
  users='container'
  await keepBeforeBuild(image,lookup,run)
  await keepBeforeBuild(image,lookup,run)
  assert.equal(writes,1)
  images.set(retained,{Id:target.Id})
  await assert.rejects(keepBeforeBuild(image,lookup,run),/无法核对保留镜像/)
  assert.equal(writes,1)
  await assert.rejects(keepImage(image,prior,missing,async()=>{}),/无法核对保留镜像/)
})
