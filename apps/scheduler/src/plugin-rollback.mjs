import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { docker,managedImage } from './deployment.mjs'
import { inspect } from './docker.mjs'

const plugins=['office-editor','delivery','models','skills','enterprise-tools','workbench','apps']
const local=/^workthink-managed:[a-zA-Z0-9_.-]+$/

// Prepare a candidate, never move a deployment's release tag. Use existing
// local image tags for BuildKit, checking both IDs again before publication.
export async function buildPluginRollback(plugin,previous,current=managedImage) {
  if(!plugins.includes(plugin)||!/^sha256:[a-f0-9]{64}$/.test(previous)||!local.test(current))
    throw Error('请指定功能插件及已验证的本机旧版个人镜像完整摘要。')
  const base=await inspect('image',current)
  const donor=await inspect('image',previous)
  const source=donor?.RepoTags?.find(tag=>local.test(tag))
  if(!base || !source || donor.Id!==previous || base.Id===previous)
    throw Error('请核对当前镜像和不同版本的本机 workthink-managed 镜像。')
  const tag='workthink-managed:rollback-'+plugin+'-'+randomUUID()
  const input=await readFile(new URL('../../../infra/docker/plugin-rollback.Dockerfile',import.meta.url),'utf8')
  try {
    await docker(['build','--network=none','--pull=false','--tag',tag,
      '--build-arg','CURRENT='+current,'--build-arg','PREVIOUS='+source,'--build-arg','PLUGIN='+plugin,'-'],
    {input,timeout:300000})
  } catch(error) {
    throw Error('无法构建单插件回退镜像，请核对本机 BuildKit、插件清单、依赖锁和 DSH 补丁版本。',{cause:error})
  }
  if((await inspect('image',current))?.Id!==base.Id || (await inspect('image',source))?.Id!==previous)
    throw Error('构建期间本机镜像标签发生变化，请勿发布本次候选镜像。')
  const image=await inspect('image',tag)
  if(!image || image.Config.User!=='workthink') throw Error('无法核对单插件回退镜像。')
  return {tag,id:image.Id,base:base.Id}
}
