// Managed personal containers only. The prompt and present guard use the same
// session root as the archive. Temporary files and shell commands are unaffected.
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'

export const maxFileBytes=64*1024*1024

export function deliveryGuide(cwd) {
  return [
    'workthink 文件交付规则：当前会话工作目录为 '+JSON.stringify(cwd)+'。',
    '临时计算可用其他目录。最终交付文件必须在当前会话工作目录内，建议放入相对路径“成果/本次任务/”。',
    '若你生成的成果在主目录或临时目录，请先将它复制到工作目录内的新文件，保留原件，勿覆盖已有文件。不要交付配置、凭据或无关文件。',
    '请核对内容，确认每份均为可读的普通文件，单份不超过 64 MiB，不用符号链接或硬链接。',
    '用 present 一次提交本批成果的相对路径。失败时按反馈修正并重试整批，不要让员工搬运文件或在失败时声称已交付。'
  ].join('\n')
}

export function deliveryPaths(home,cwd,files) {
  if(!isAbsolute(cwd)||!resolve(cwd).startsWith(join(home,'workspaces')+sep)||
      !Array.isArray(files)||!files.length||files.length>100) throw Error('invalid delivery')
  return files.map(({path})=>{
    const file=resolve(cwd,path)
    const name=basename(file)
    if(!file.startsWith(resolve(cwd)+sep) || name.length>255 || /[\\\0-\x1f\x7f]/.test(name) ||
        realpathSync(file)!==file) throw Error('invalid delivery path')
    const stat=lstatSync(file)
    if(!stat.isFile()||stat.size>maxFileBytes||stat.nlink!==1) throw Error('invalid delivery file')
    accessSync(file,constants.R_OK)
    return file
  })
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
    const cwd=exec.agent.session.header.cwd
    try {
      deliveryPaths(home,cwd,exec.arguments.files)
      deliveryPaths(home,cwd,result.value.files)
      return decision
    } catch {
      return {kind:'block',feedback:[{type:'text',text:
        '本批未交付。请检查所有路径。仅将本次生成的成果复制为当前会话工作目录 '+
        JSON.stringify(cwd)+' 内的新文件（例如 成果/报告.docx），检查可读、无链接、单份不超过 64 MiB，'+
        '再用相对路径重新调用 present 交付整批。不要修改原件。'}]}
    }
  })
}
