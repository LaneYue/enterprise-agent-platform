import { Server,createMcpHandler } from '@modelcontextprotocol/server'
import { availableData,readData } from '../database/views.mjs'

// Each incoming request has already passed the private gateway's IP,
// workspace, enabled-account and generation checks. Stateless MCP serving
// binds this single request to its authenticated employee.
export function dataService(pool,row) {
  return createMcpHandler(()=>{
    const server=new Server({name:'workthink',version:'1.0.0'},{capabilities:{tools:{}}})
    server.setRequestHandler('tools/list',async()=>{
      const views=await availableData(pool,row)
      return {tools:views.map(view=>({
        name:view.name,title:view.title,
        description:view.title+'（第 '+view.revision+' 版，'+view.count+' 条）。'+view.description+
          ' 读取获授权的只读数据表。工作台会将副本保存至当前工作区，返回文件路径。',
        annotations:{readOnlyHint:true,openWorldHint:false},
        inputSchema:{type:'object',additionalProperties:false,properties:{revision:{type:'integer',const:view.revision,
          description:'数据版本，使用 '+view.revision}},required:['revision']},
      }))}
    })
    server.setRequestHandler('tools/call',async({params})=>{
      const input=params.arguments
      const view=input && Object.keys(input).length===1 ? await readData(pool,row,params.name,input.revision):null
      if (!view) return {isError:true,content:[{type:'text',text:'数据表当前不可用。请检查授权和版本。'}]}
      return {content:[{type:'text',text:'已读取 '+view.records.length+' 条授权记录。'}],structuredContent:view}
    })
    return server
  })
}

export async function serveMcp(pool,row,req,res,bytes) {
  const headers=new Headers()
  for (const [name,value] of Object.entries(req.headers)) {
    if (name==='accept'||name==='content-type'||name.startsWith('mcp-')) headers.set(name,value)
  }
  const request=new Request('http://workthink.internal/mcp',{method:'POST',headers,body:bytes})
  const response=await dataService(pool,row).fetch(request)
  res.writeHead(response.status,{'content-type':response.headers.get('content-type')??'application/json',
    'cache-control':'no-store'})
  res.end(Buffer.from(await response.arrayBuffer()))
}
