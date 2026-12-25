// Managed personal containers only. The prompt and present guard use the same
// session root as the archive. Temporary files and shell commands are unaffected.
import { hash } from 'node:crypto'
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { maxFileBytes, prepareBatch } from './outbox.js'

export { maxFileBytes }
const prepared=new Map()
const deliveryKey=(session,callId)=>session.id+'\0'+callId

// Only the first component below HOME is reserved. This rejects both
// ../outside and .config/... while allowing project/.cache/... and HOME.
function visibleHomePath(root,path) {
  const rel=relative(root,path)
  return !isAbsolute(rel) && !rel.startsWith('.')
}

export function isAllowedSessionDirectory(env,cwd) {
  const root=env?.HOME,config=env?.WORKTHINK_HOME
  if(![root,config,cwd].every(path=>typeof path==='string' && isAbsolute(path))) return false
  try {
    // Never infer a wider HOME from a relocated or linked DSH store.
    if(root===dirname(root) || config!==join(root,'.workthink') ||
        realpathSync(root)!==root || realpathSync(config)!==config || !lstatSync(config).isDirectory()) return false
    const session=realpathSync(cwd)
    if(session!==resolve(cwd) || !lstatSync(session).isDirectory()) return false
    // Only a specific default workspace may enter the private DSH tree.
    return session.startsWith(join(config,'workspaces')+sep) || visibleHomePath(root,session)
  } catch { return false }
}

export function deliveryGuide(cwd) {
  return [
    'workthink 文件交付规则：当前会话工作目录为 '+JSON.stringify(cwd)+'。',
    '以本次指定的材料和版本为准。除非员工指定，勿用其他任务的脚本、数据或旧稿代替本次处理。续做前核对中间稿的来源和版本。',
    '执行前确认工作目录。Bash 管道用 set -o pipefail 检查上游失败，核对退出状态后再使用结果。',
    '处理 Excel 先核对工作表和表头，按范围集中读取并复用。修改 Word XML 时从 docx.oxml 导入 OxmlElement，从 docx.oxml.ns 导入 qn，保留模板样式。',
    '转换或预览文档可加载 office，按需调用 document_convert 或 document_render。读取 PDF 可用 pypdf、PyMuPDF 或 pdfplumber。',
    '临时计算可用其他目录。最终交付文件必须在当前会话工作目录内，建议放入相对路径“成果/本次任务/”。',
    '若你生成的成果在工作目录外，请先将它复制到工作目录内的新文件，保留原件，勿覆盖已有文件。不要复制或交付个人配置、凭据、主目录顶层的隐藏文件及隐藏目录内的文件。默认工作区内的成果可以正常交付。',
    '交付前重开本次生成的最终文件，依据源材料独立复核关键数据、缺项和版式。确认每份均为可读的普通文件，单份不超过 64 MiB，不用符号链接或硬链接。',
    '用 present 一次提交本批成果的相对路径。失败时按反馈修正并重试整批，不要让员工搬运文件或在失败时声称已交付。',
    '中断后续做时，先核对已有文件、工具结果和交付记录，再从未完成处继续。已成功提交的批次由平台自动重试归档，不重复提交或执行已完成的操作。'
  ].join('\n')
}

export function deliveryPaths(env,cwd,files) {
  if(!isAllowedSessionDirectory(env,cwd)||
      !Array.isArray(files)||!files.length||files.length>100) throw Error('invalid delivery')
  // Selecting HOME must not expose even a valid default workspace through it.
  const atHome=resolve(cwd)===env.HOME
  return files.map(({path})=>{
    const file=resolve(cwd,path)
    const name=basename(file)
    if(!file.startsWith(resolve(cwd)+sep) || (atHome && !visibleHomePath(env.HOME,file)) ||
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

export function registerDelivery(ctx,env=process.env) {
  const tasks=session=>ctx.sessionProjections.getProjections(session,['todos']).values.todos
  // A stopped or failed turn can leave an active step. Only the agent knows which steps succeeded.
  ctx.on('agent/status',({agent,status})=>{
    if(status!=='idle')return
    const todos=tasks(agent.session)
    if(todos?.some(item=>item.status==='in_progress')) {
      agent.session.append('todo/write',{todos:todos.map(item=>
        item.status==='in_progress'?{...item,status:'pending'}:item)})
    }
  })
  ctx.systemPrompt.context({
    name:'workthink:delivery',required:true,interpolate:false,
    order:ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY')+1,
    text:({agent})=>agent ? deliveryGuide(ctx.workingDirectory.get(agent.session)) : ''
  })
  // The native tool has resolved its paths, but DSH has not yet emitted
  // tools/result. An error here prevents a success card and reaches the model.
  ctx.on('tools/post-execute',async(exec,result,next)=>{
    // DSH treats a completed process as a successful tool dispatch. Preserve that contract and its output.
    if(exec.name==='bash' && exec.agent && !exec.parent && !exec.host && !result.isError) {
      const decision=await next()
      const value=result.value
      if(decision.kind!=='accept'||Object.hasOwn(decision,'value')||exec.signal?.aborted||
          value?.kind!=='foreground'||!Number.isInteger(value.exitCode)||value.exitCode===0||
          value.aborted||value.stopped!==undefined||value.timedOut||value.signal||
          value.sandbox?.denied||value.sandbox?.runnerFailed) return decision
      // Provider IDs are opaque. Never interpolate arbitrary upstream text into the notice.
      const label=/^[\w.-]{1,128}$/.test(exec.callId)?exec.callId:'sha256-'+hash('sha256',exec.callId).slice(0,16)
      const summary='命令退出码为 '+value.exitCode
      const notice=createUserMessage({
        source:{kind:'workthink-bash-exit',form:'notice',summary,callId:exec.callId,exitCode:value.exitCode},
        content:[{type:'text',text:'Bash 调用「'+label+'」的'+summary+'。请判断是否符合预期。若命令失败，先查明原因并核验修复结果，勿沿用旧文件。'}]
      })
      return {...decision,additionalContexts:[...decision.additionalContexts??[],notice]}
    }
    if(exec.name!=='present'||result.isError||!exec.agent) return next()
    const decision=await next()
    if(decision.kind!=='accept') return decision
    const session=exec.agent.session
    const cwd=ctx.workingDirectory.get(session)
    let paths
    try {
      const original=deliveryPaths(env,cwd,exec.arguments.files)
      paths=deliveryPaths(env,cwd,result.value.files)
      if(paths.length!==original.length || original.some((file,i)=>file!==paths[i])) throw Error('changed paths')
    } catch {
      if(!isAllowedSessionDirectory(env,cwd)) return {kind:'block',feedback:[{type:'text',text:
        '本批未交付。当前目录不可用于交付，请使用默认工作区或主目录下的普通项目目录。不要在原目录反复重试。'}]}
      return {kind:'block',feedback:[{type:'text',text:
        '本批未交付。请排除个人配置、凭据和主目录顶层隐藏项，不要复制或改名后提交。仅将本次生成的成果保存为当前会话工作目录 '+
        JSON.stringify(cwd)+' 内的新文件（例如 成果/报告.docx），检查可读、无链接、单份不超过 64 MiB，'+
        '再用相对路径重新调用 present 交付整批。不要修改原件。'}]}
    }
    try {
      const key=deliveryKey(session,exec.callId)
      if(prepared.has(key)) throw Error('duplicate delivery in progress')
      const batch=prepareBatch(join(env.WORKTHINK_HOME,'archive-outbox'),paths)
      prepared.set(key,{exec,batch,paths})
    } catch {
      return {kind:'block',feedback:[{type:'text',text:
        '本批未交付，保存快照失败。请保留原件及成果，核对文件是否已写完、存储空间是否足够，修复后整批重新调用 present。若仍失败，说明未完成部分，勿反复提交。'}]}
    }
    // present confirms this batch only. Reconcile against the full request before the final reply.
    if(!tasks(session)?.some(item=>item.status!=='completed'))return decision
    const notice=createUserMessage({
      source:{kind:'workthink-delivery-todos',form:'notice',summary:'核对交付进度'},
      content:[{type:'text',text:'请在答复前调用 todo_write，按本轮要求和实际交付结果逐项更新完整任务清单。已完成的标为 completed，未完成或失败的保留为 pending 并说明缺口。不要重复提交已交付的文件。'}]
    })
    return {...decision,additionalContexts:[...decision.additionalContexts??[],notice]}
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
