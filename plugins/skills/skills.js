// Enterprise resources stay outside both personal discovery roots.
import { mkdtemp,realpath,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshot } from '../../skills/package.mjs'
import { installPackage,readPackage } from './packages.js'
import { fileURLToPath } from 'node:url'
import { requestSkills } from '../shared/intake.js'
import { builtins } from '../../skills/definitions.mjs'

const bundled=new Map(builtins.map(item=>[item.name,item]))
const locator=item=>[item.publication??item.source,item.revision].join(':')
function candidate(item) {
  const company=item.source==='company'
  const info={name:item.name,description:item.description,provider:'workthink',
    source:company?'bundled':'custom',rank:10,locator:locator(item),
    invocation:{userInvocable:true,modelInvocable:true}}
  if(company) info.resourceBase={kind:'directory',path:fileURLToPath(new URL('../../skills/'+item.path,import.meta.url)).replaceAll('\\','/')}
  return info
}

export function provider(ctx,control,request=requestSkills) {
  const stable=builtins.map(candidate)
  // Keep the same grant object only while its version remains continuously visible.
  const grants=new Map()
  function discard(grant) {
    const pending=grant.directory
    delete grant.directory
    pending?.then(({root})=>rm(root,{recursive:true,force:true})).catch(()=>{})
  }
  async function resources(grant,skill) {
    const pack=snapshot(skill.files)
    if(pack.digest!==skill.digest)throw Error('Invalid skill package')
    const prior=grant.directory
    if(prior) {
      const {path}=await prior
      if(await readPackage(path,pack.files).then(item=>item.digest===pack.digest,()=>false))return path
      if(grant.directory===prior)discard(grant)
    }
    if(grants.get(locator(skill))!==grant)return
    if(!grant.directory) {
      const pending=realpath(tmpdir()).then(dir=>mkdtemp(join(dir,'wt-enterprise-'))).then(async root=>{
        try {return {root,path:await installPackage(root,pack)}}
        catch(error){await rm(root,{recursive:true,force:true});throw error}
      })
      grant.directory=pending
      pending.catch(()=>{if(grant.directory===pending)delete grant.directory})
    }
    return (await grant.directory).path
  }
  let changed,latest={candidates:stable,complete:false}
  ctx.on('workthink/catalog',({skills,data=[]})=>{
    if(control.signal.aborted) return
    const entries=skills?.map(candidate)??[]
    if(skills) {
      const visible=new Set(entries.filter(item=>item.name.startsWith('org-')).map(item=>item.locator))
      for(const [version,grant] of grants)if(!visible.has(version)){
        grants.delete(version)
        discard(grant)
      }
      for(const version of visible)if(!grants.has(version))grants.set(version,{})
    }
    latest={candidates:[...stable,...entries],complete:!!skills}
    const signature=JSON.stringify([entries,data])
    if (changed!==undefined && changed!==signature) {
      control.invalidate()
      ctx.emit('plugin-manager/changed',{reason:'plugin'})
    }
    changed=signature
  })
  control.signal.addEventListener('abort',()=>{
    for(const grant of grants.values())discard(grant)
    grants.clear()
  },{once:true})
  return {
    name:'workthink',
    async list() {
      await ctx.workthinkDiscovery.list()
      control.signal.throwIfAborted()
      return latest
    },
    async get({locator:version,rank,...summary},options={}) {
      const item=bundled.get(summary.name)
      if (item) return {...summary,content:item.content}
      try {
        const enterprise=summary.name.startsWith('org-')
        const grant=grants.get(version)
        if(enterprise&&!grant)return undefined
        const command=enterprise?version.replace(':','@'):summary.name
        const {skill}=await request('skill',command,options.signal??control.signal)
        if (skill.name===summary.name && locator(skill)===version) {
          if(!enterprise)return {...summary,content:skill.content}
          if(grants.get(version)!==grant)return undefined
          const path=await resources(grant,skill)
          if(!path||grants.get(version)!==grant)return undefined
          return {...summary,content:skill.content,resourceBase:{kind:'directory',path}}
        }
      } catch (error) {
        if (options.signal?.aborted) throw error
      }
      control.invalidate()
      return undefined
    },
  }
}
