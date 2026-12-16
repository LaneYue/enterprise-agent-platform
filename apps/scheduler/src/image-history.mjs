import { docker } from './deployment.mjs'
import { inspect } from './docker.mjs'

const digest=/^sha256:[a-f0-9]{64}$/
const unavailable=()=>new Error('无法确认原网关的回退镜像。请恢复对应镜像后再升级。')

// A rebuilt tag may point at another OCI index even when the manifest
// actually used by this Linux container is byte-for-byte identical.
export async function previousGateway(container,target,lookup=inspect,run=docker) {
  if(!digest.test(container.Image))throw unavailable()
  const original=await lookup('image',container.Image)
  if(original?.Id===container.Image)return original.Id
  const manifest=container.ImageManifestDescriptor?.digest
  const platform=[target.Os,target.Architecture,target.Variant].filter(Boolean).join('/')
  if(!digest.test(manifest)||!digest.test(target.Id)||!/^linux\/[a-z0-9_]+(?:\/v[0-9]+)?$/.test(platform))
    throw unavailable()
  let found
  try {
    found=await run(['image','inspect','--platform',platform,'--format','{{.Id}}',target.Id])
  } catch {throw unavailable()}
  if(found!==manifest)throw unavailable()
  return target.Id
}

// The container may outlive the mutable tag. Keep its image addressable
// by ID, including on Docker Desktop's containerd image store.
export async function keepImage(image,id,lookup=inspect,run=docker) {
  if(!digest.test(id)||!/^workthink-(?:managed|control):/.test(image))throw unavailable()
  const tag=image.split(':')[0]+':retained-'+id.slice(7)
  const existing=await lookup('image',tag)
  if(!existing)await run(['image','tag',id,tag])
  if((existing??await lookup('image',tag))?.Id!==id)
    throw Error('无法核对保留镜像，请检查本机镜像标签。')
}

export async function keepBeforeBuild(image,lookup=inspect,run=docker) {
  const prior=await lookup('image',image)
  if(prior && await run(['ps','-aq','--filter','ancestor='+prior.Id]))
    await keepImage(image,prior.Id,lookup,run)
}
