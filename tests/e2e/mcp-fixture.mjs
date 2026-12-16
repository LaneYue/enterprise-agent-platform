// One ephemeral loopback origin. These two services deliberately use the
// same tool name with different results and randomly generated credentials.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Server,createMcpHandler } from '@modelcontextprotocol/server'
import { token } from '../../apps/platform/src/shared.mjs'

export function rpc(page,method,args) {
  return page.evaluate(async({method,args})=>{
    const response=await fetch('/api/'+method,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId:'mcp-'+Date.now(),method,payload:{args}})})
    const info=await response.json()
    if(!info.result?.ok) throw Error(method)
    return info.result.value
  },{method,args})
}

export async function loopbackMcp() {
  const state=value=>({key:token(),calls:0,value,mode:'ready',reads:0})
  const services={east:state(120),west:state(230)}
  let port
  const server=createServer(async(req,res)=>{
    const item=Object.hasOwn(services,req.url.slice(1))?services[req.url.slice(1)]:null
    if(!item||req.headers.authorization!=='Bearer '+item.key) return res.writeHead(401).end()
    item.reads++
    if(item.mode==='offline') return res.writeHead(503).end(item.key)
    if(item.mode==='redirect') return res.writeHead(307,{location:'/west'}).end()
    try {
      const handler=createMcpHandler(()=>{
        const sdk=new Server({name:'test-only',version:'1.0.0'},{capabilities:{tools:{}}})
        sdk.setRequestHandler('tools/list',async({params})=>{
          await item.beforeList?.()
          const description=item.mode==='changed'?'新的口径':item.mode==='expose'?item.key:'根据月份读取合成净额'
          const inputSchema={type:'object',properties:{period:{type:'string'}},required:['period'],additionalProperties:false}
          if(item.mode==='headers') inputSchema.properties.period['x-mcp-header']='invalid '+item.key
          if(item.mode==='paged' && !params?.cursor) return {tools:[],nextCursor:'second'}
          return {tools:[
            {name:'sales',description,inputSchema,annotations:{readOnlyHint:item.mode!=='write'}},
            {name:item.mode==='duplicate'?'sales':'unavailable',description:'需要写权限',inputSchema,annotations:{readOnlyHint:false}},
          ]}
        })
        sdk.setRequestHandler('tools/call',async({params})=>{
          item.calls++
          await item.beforeReply?.()
          if(params.name!=='sales'||params.arguments?.period!=='2026-12') {
            return {isError:true,content:[{type:'text',text:'error should stay local '+item.key}]}
          }
          const text=item.mode==='echo'?item.key:item.mode==='host'?req.headers.host:'合成净额为 '+item.value+' 元'
          return {content:[{type:'text',text}],structuredContent:{net:item.value}}
        })
        return sdk
      })
      const chunks=[]
      for await(const chunk of req) chunks.push(chunk)
      const reply=await handler.fetch(new Request('http://127.0.0.1:'+port+req.url,{
        method:req.method,headers:req.headers,body:Buffer.concat(chunks),
      }))
      res.writeHead(reply.status,{'content-type':reply.headers.get('content-type')??'application/json'})
      res.end(Buffer.from(await reply.arrayBuffer()))
    } catch {res.writeHead(500).end()}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  port=server.address().port
  const prior=process.env.WORKTHINK_MCP_TEST_PORT
  process.env.WORKTHINK_MCP_TEST_PORT=String(port)
  return {...services,endpoint:id=>'http://127.0.0.1:'+port+'/'+id,
    async close() {
      if(prior===undefined) delete process.env.WORKTHINK_MCP_TEST_PORT
      else process.env.WORKTHINK_MCP_TEST_PORT=prior
      const done=once(server,'close')
      server.close()
      server.closeAllConnections()
      await done
    }}
}
