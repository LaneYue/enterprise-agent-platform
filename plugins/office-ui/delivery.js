// Managed personal containers only. The prompt and present guard use the same
// session root as the archive. Temporary files and shell commands are unaffected.
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { maxFileBytes, prepareBatch } from './outbox.js'

export { maxFileBytes }
const prepared=new Map()
const deliveryKey=(session,callId)=>session.id+'\0'+callId

function contains(parent,child) {
  const rel=relative(parent,child)
  return rel==='' || (!isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep))
}

// Managed personal containers keep DSH data under WORKTHINK_HOME while the
// native session directory may live directly in the container home. Accept
// both layouts, but never treat the private DSH store as a deliverable root.
export function isAllowedSessionDirectory(home,cwd) {
  if(typeof home!=='string'||typeof cwd!=='string'||!isAbsolute(home)||!isAbsolute(cwd)) return false
  try {
    const configRoot=realpathSync(home)
    const containerRoot=dirname(configRoot)
    const sessionRoot=realpathSync(cwd)
    if(configRoot!==resolve(home)||sessionRoot!==resolve(cwd)||
        !lstatSync(configRoot).isDirectory()||!lstatSync(sessionRoot).isDirectory()) return false
    const managedRoot=join(configRoot,'workspaces')
    return (sessionRoot!==managedRoot && contains(managedRoot,sessionRoot)) ||
      (contains(containerRoot,sessionRoot) && !contains(configRoot,sessionRoot))
  } catch { return false }
}

export function deliveryGuide(cwd) {
  return [
    'workthink 文件交付规则：当前会话工作目录为 '+JSON.stringify(cwd)+'。',
    '临时计算可用其他目录。最终交付文件必须在当前会话工作目录内，建议放入相对路径“成果/本次任务/”。',
    '若你生成的成果在主目录或临时目录，请先将它复制到工作目录内的新文件，保留原件，勿覆盖已有文件。不要交付配置、凭据或无关文件。',
    '请核对内容，确认每份均为可读的普通文件，单份不超过 64 MiB，不用符号链接或硬链接。',
    '用 present 一次提交本批成果的相对路径。失败时按反馈修正并重试整批，不要让员工搬运文件或在失败时声称已交付。',
    '中断后续做时，先核对已有文件、工具结果和交付记录，再从未完成处继续。已成功提交的批次由平台自动重试归档，不重复提交或执行已完成的操作。'
  ].join('\n')
}

export function deliveryPaths(home,cwd,files) {
  if(!isAllowedSessionDirectory(home,cwd)||
      !Array.isArray(files)||!files.length||files.length>100) throw Error('invalid delivery')
  // The native picker can select HOME itself. A file below it may still
  // belong to the DSH store, including another workspace or the outbox.
  const managed=contains(join(home,'workspaces'),cwd)
  return files.map(({path})=>{
    const file=resolve(cwd,path)
    const name=basename(file)
    if(!file.startsWith(resolve(cwd)+sep) || (!managed && contains(home,file)) ||
        name.length>255 || /[\\\0-\x1f\x7f]/.test(name) ||
        realpathSync(file)!==file) throw Error('invalid delivery path')
    const stat=lstatSync(file)
    if(!stat.isFile()||stat.size>maxFileBytes||stat.nlink!==1) throw Error('invalid delivery file')
    accessSync(file,constants.R_OK)
    return file
  })
}

// The event is emitted by DSH only for a committed tool result. A failed
// or cancelled call must never create a new downloadable file version.
export function publishDelivery(session,event) {
  const key=deliveryKey(session,event.data.callId)
  const entry=prepared.get(key)
  if(!entry) throw Error('missing prepared batch')
  prepared.delete(key)
  const files=event.data.files
  if(files.length!==entry.paths.length || files.some((file,i)=>file.path!==entry.paths[i]))
    throw Error('unexpected delivery')
  entry.batch.publish(session.id,event.seq)
  return files.length
}

export function registerDelivery(ctx,home) {
  ctx.systemPrompt.context({
    name:'workthink:delivery',required:true,interpolate:false,
    order:ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY')+1,
    text:({agent})=>agent ? deliveryGuide(ctx.workingDirectory.get(agent.session)) : ''
  })
  // The native tool has resolved its paths, but DSH has not yet emitted
  // tools/result. An error here prevents a success card and reaches the model.
  ctx.on('tools/post-execute',async(exec,result,next)=>{
    if(exec.name!=='present'||result.isError||!exec.agent) return next()
    const decision=await next()
    if(decision.kind!=='accept') return decision
    const session=exec.agent.session
    const cwd=ctx.workingDirectory.get(session)
    let paths
    try {
      const original=deliveryPaths(home,cwd,exec.arguments.files)
      paths=deliveryPaths(home,cwd,result.value.files)
      if(paths.length!==original.length || original.some((file,i)=>file!==paths[i])) throw Error('changed paths')
    } catch {
      return {kind:'block',feedback:[{type:'text',text:
        '本批未交付。请检查所有路径。仅将本次生成的成果复制为当前会话工作目录 '+
        JSON.stringify(cwd)+' 内的新文件（例如 成果/报告.docx），检查可读、无链接、单份不超过 64 MiB，'+
        '再用相对路径重新调用 present 交付整批。不要修改原件。'}]}
    }
    try {
      const key=deliveryKey(session,exec.callId)
      if(prepared.has(key)) throw Error('duplicate delivery in progress')
      const batch=prepareBatch(join(home,'archive-outbox'),paths)
      prepared.set(key,{exec,batch,paths})
      return decision
    } catch {
      return {kind:'block',feedback:[{type:'text',text:
        '本批未交付，保存快照失败。请保留原件及成果，核对文件是否已写完、存储空间是否足够，修复后整批重新调用 present。若仍失败，说明未完成部分，勿反复提交。'}]}
    }
  })
  ctx.on('tools/result',(exec,result)=>{
    if(!result.isError || exec.name!=='present' || !exec.agent) return
    const key=deliveryKey(exec.agent.session,exec.callId)
    const entry=prepared.get(key)
    if(entry?.exec===exec) {
      prepared.delete(key)
      entry.batch.discard()
    }
  })
}
