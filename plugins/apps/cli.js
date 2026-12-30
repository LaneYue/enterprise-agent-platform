import { access, constants, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isCli, official, packageName } from './release.js'

const root='/opt/workthink/cli'
const guides={
  wecom:'skills/wecomcli-shared/SKILL.md',
  dingtalk:'dingtalk-shared/SKILL.md',
  'tencent-meeting':'skills/tmeet-skill/SKILL.md',
}

// Used by both the networkless publication probe and the employee workspace.
// Never fall back to the CLI's downloader or resolve a program through PATH.
export async function cliConfig(app) {
  if(!isCli(app))throw Error('unsupported')
  const directory=join(root,app.id)
  const config={binDir:join(directory,'bin')}
  const plugin=await import(packageName(app))
  try {
    await access(join(config.binDir,official.get(app.id).program),constants.X_OK)
    if(guides[app.id]) {
      config.skillsDir=join(directory,'guides')
      await access(join(config.skillsDir,guides[app.id]),constants.R_OK)
    }
    return {plugin,options:plugin.Config(config),directory}
  } catch {throw Error('unsupported')}
}

export async function attachCli(ctx,app,personal) {
  if(personal)return ()=>{}
  if(app.id==='tencent-meeting') {
    const profile=await lstat(join(homedir(),'.tmeet')).catch(()=>null)
    if(!profile?.isDirectory())throw Error('conflict')
  }
  const {plugin,options,directory}=await cliConfig(app)
  // DwsRelease prunes unused versions in its profile. Provide the isolated
  // cache from an already active context, before the plugin reads it.
  const scope=app.id==='dingtalk'?ctx.isolate('profileContext'):ctx
  const release=scope===ctx?null:scope.provide('profileContext',{...ctx.get('profileContext'),home:directory,name:'image'})
  let fiber
  const dispose=async()=>{try{await fiber?.dispose()}finally{await release?.()}}
  try {
    if(release&&scope.get('profileContext')?.home!==directory)throw Error('cache')
    fiber=scope.plugin({name:'workthink-app-'+app.id,inject:plugin.inject,apply:child=>plugin.apply(child,options)})
    await fiber
    return dispose
  } catch {
    await dispose()
    throw Error('activation')
  }
}
