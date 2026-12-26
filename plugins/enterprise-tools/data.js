// Read-only, per-employee MCP bridge. No process stays alive between calls.
import { Client,StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp,rename,rm } from 'node:fs/promises'
import { join,relative } from 'node:path'
import { isAllowedSessionDirectory } from '../shared/session-directory.js'
import { intake } from '../shared/intake.js'

const failure=text=>({isError:true,content:[{type:'text',text}]})

export async function withDataClient(config,signal,operation) {
  const url=new URL('http://'+config.host+':3091/internal/'+config.id+'/'+config.generation+'/mcp')
  const transport=new StreamableHTTPClientTransport(url,{
    requestInit:{headers:{authorization:'Bearer '+config.key}},
    fetch:(target,init)=>{
      // Streamable HTTP normally attempts a background GET for SSE. The
      // private server is stateless and has no independent event stream.
      if(new URL(target).href!==url.href || init?.method!=='POST') return Promise.resolve(new Response(null,{status:405}))
      return fetch(url,{...init,redirect:'error',
        signal:AbortSignal.any([init.signal,signal,AbortSignal.timeout(12000)].filter(Boolean))})
    },
  })
  const client=new Client({name:'workthink-personal',version:'1.0.0'})
  try {
    await client.connect(transport)
    return await operation(client)
  } finally {await client.close()}
}

export function dataDirectory(ctx,session,env=process.env) {
  // The session header keeps its initial path after a workspace switch.
  const cwd=session && ctx.workingDirectory.get(session)
  if(!isAllowedSessionDirectory(env,cwd)) throw Error('Workspace unavailable')
  return cwd
}

async function exportData(view,exec,ctx) {
  const cwd=dataDirectory(ctx,exec.agent?.session)
  const input=JSON.stringify({fields:view.fields,records:view.records})
  if (createHash('sha256').update(input).digest('hex')!==view.digest) throw Error('Snapshot differs')
  const dir=await mkdtemp(join(cwd,'企业数据-'))
  const filename=join(dir,view.name+'-v'+view.revision+'.xlsx')
  try {
    await new Promise((resolve,reject)=>{
      const child=execFile('/opt/workthink/office-env/bin/python',['-I','-B','-m','workthink_office.dataset'],
        {cwd:dir,timeout:60000,signal:exec.signal},error=>error?reject(error):resolve())
      child.stdin.on('error',reject)
      child.stdin.end(input)
    })
    await rename(join(dir,'source.xlsx'),filename)
    const result={path:relative(cwd,filename),dataset:view.name,revision:view.revision,fields:view.fields,
      count:view.records.length,sourceSha256:view.digest}
    return {content:[{type:'text',text:JSON.stringify(result)}]}
  } catch(error) {
    // The temporary directory was exclusively created by this call.
    await rm(join(dir,'source.xlsx'),{force:true}).catch(()=>{})
    throw error
  }
}

async function discoverTools(signal) {
  return withDataClient(await intake(),signal,client=>client.listTools())
}

export function registerDataBridge(ctx,discover=discoverTools) {
  const abort=new AbortController()
  const {signal}=abort
  const registered=new Map()
  const remove=name=>{registered.get(name)?.();registered.delete(name)}
  const clear=()=>{for(const key of registered.keys())remove(key)}
  ctx.effect(()=>()=>{
    abort.abort()
    clear()
  })
  ctx.on('workthink/catalog',async({data=[]})=>{
    // Failed discovery withdraws tools without blocking skill discovery.
    try {await sync(data)} catch {clear()}
  })
  async function sync(keys) {
    for(const key of registered.keys()) if(!keys.includes(key)) remove(key)
    if(!keys.some(key=>!registered.has(key))) return
    const {tools}=await discover(signal)
    for(const tool of tools) {
      // External aliases include a service and catalog revision. They cannot
      // collide with the [a-z][a-z0-9_]* names of local table snapshots.
      const remote=tool.name.startsWith('x-')
      const version=remote?null:tool.inputSchema.properties.revision.const
      const key=remote?keys.find(id=>id.startsWith(tool.name+'@')):tool.name+'@'+version
      if(signal.aborted || !keys.includes(key) || registered.has(key)) continue
      const definition=createMcpToolDefinition(ctx,{
        name:'mcp__workthink__'+tool.name,rawName:tool.name,description:tool.description,inputSchema:tool.inputSchema,
        async call(args,exec) {
          if(!remote&&args.revision!==version) return failure('请选择当前授权的数据版本。')
          try {
            const response=await withDataClient(await intake(),exec.signal,client=>
              client.callTool({name:tool.name,arguments:args},{signal:exec.signal}))
            if(remote||response.isError) return response
            const view=response.structuredContent
            if(view.name!==tool.name||view.revision!==version) return failure('数据版本已变更。')
            return await exportData(view,exec,ctx)
          } catch(error) {
            if(exec.signal?.aborted) throw error
            return failure(remote?'暂时无法使用该工具，请检查授权或稍后重试。':'暂时无法取得数据，请核对授权、版本和工作区可用空间。')
          }
        },
      })
      // A personal extension can occupy one name. Leave that registration
      // intact, publish the rest and retry missing entries on the next poll.
      try { registered.set(key,ctx.tools.register(definition)) } catch { continue }
    }
  }
}
