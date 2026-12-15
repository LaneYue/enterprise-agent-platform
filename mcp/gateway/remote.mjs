// Remote MCP connections are server-side only. A fresh session per operation
// keeps provider state, cookies and capabilities out of employee containers.
import { Client,StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { lookup } from 'node:dns'
import { BlockList,isIP } from 'node:net'
import { Agent,fetch } from 'undici'
import { digest } from '../../apps/platform/src/shared.mjs'
import { HttpError } from '../../apps/platform/src/store.mjs'

const blocked=new BlockList()
for(const [address,bits] of [['0.0.0.0',8],['127.0.0.0',8],['169.254.0.0',16],['224.0.0.0',3],
  ['::',128],['::1',128],['fe80::',10],['ff00::',8]]) {
  blocked.addSubnet(address,bits,isIP(address)===6?'ipv6':'ipv4')
}

// Validate resolved addresses on the socket's own lookup (no second DNS
// resolution). Intranet HTTPS is allowed. No redirects or credential in URL.
function resolveServer(host,options,done) {
  lookup(host,{...options,all:true},(err,addresses)=>{
    if(err||!addresses?.length||addresses.some(a=>blocked.check(a.address,a.family===6?'ipv6':'ipv4')))
      return done(Error('MCP address unavailable'))
    if(options.all) return done(null,addresses)
    done(null,addresses[0].address,addresses[0].family)
  })
}

export function validateEndpoint(cfg,endpoint) {
  const invalid=()=>new HttpError(400,'请填写可信的 HTTPS 服务完整地址，不含账号、参数或片段。')
  if(typeof endpoint!=='string'||endpoint.length>1024||/[?#\\@\s\x00-\x1f]/.test(endpoint)) throw invalid()
  let url
  try {url=new URL(endpoint)} catch {throw invalid()}
  // Disposable labs can register one loopback fixture selected by their
  // launcher. A request body alone can never opt into the HTTP transport.
  const local=/^qa[a-f0-9]{18}$/.test(cfg.stack) && url.protocol==='http:' &&
    url.hostname==='127.0.0.1' && Number(url.port)>3091 && url.port===process.env.WORKTHINK_MCP_TEST_PORT
  if(!local && (url.protocol!=='https:' || !url.hostname.includes('.') || isIP(url.hostname) ||
      /(?:^|\.)(?:localhost|internal|local)\.?$/.test(url.hostname) ||
      ['2375','2376','3080','3090','3091','5432'].includes(url.port))) throw invalid()
  return {endpoint:url.href,local}
}

function publicContent(config,data) {
  const value=JSON.stringify(data)
  const lower=value.toLowerCase()
  if(lower.includes(new URL(config.endpoint).hostname) || (config.local && lower.includes('host.docker.internal')) ||
    (config.token && value.includes(JSON.stringify(config.token).slice(1,-1))))
    throw Error('MCP response contains private connection information')
  return data
}

// The high-level SDK listTools() warns to the console with raw names and
// header declarations for invalid providers. Use the same typed MCP request
// one page at a time. Never mirror employee-supplied arguments into headers.
async function readCatalog(client,opts,config) {
  const seen=new Set(), visible=[]
  let cursor
  for(let page=0;page<8;page++) {
    const result=await client.request({method:'tools/list',params:{cursor}},opts)
    for(const {name,description='',inputSchema,annotations,execution} of result.tools) {
      // A duplicate name can ambiguously denote both a read and a write.
      if(seen.has(name)) throw Error('Duplicate MCP tool')
      seen.add(name)
      if(annotations?.readOnlyHint!==true || execution?.taskSupport==='required') continue
      const schema=JSON.stringify(inputSchema)
      if(schema.includes('"x-mcp-header"')) continue
      if(!/^[a-zA-Z0-9_.-]{1,128}$/.test(name)||description.length>2048||!description.isWellFormed()||
        description.includes('\0')||inputSchema.type!=='object'||Buffer.byteLength(schema)>16384||
        schema.includes('\\u0000')||visible.length>=64) throw Error('Invalid MCP tool')
      visible.push({name,description,inputSchema})
    }
    cursor=result.nextCursor
    if(cursor===undefined) {
      if(Buffer.byteLength(JSON.stringify(visible))>262144) throw Error('MCP catalog too large')
      return publicContent(config,visible.sort((a,b)=>a.name<b.name?-1:1))
    }
  }
  throw Error('Too many MCP catalog pages')
}

async function remote(config,operation,gateway=false,signal) {
  const url=new URL(config.endpoint)
  if(gateway&&config.local&&process.env.WT_USER_KEY) url.hostname='host.docker.internal'
  const deadline=AbortSignal.timeout(9000)
  const dispatcher=new Agent(config.local?{}:{connect:{lookup:resolveServer}})
  let remaining=2*1024*1024
  const transport=new StreamableHTTPClientTransport(url,{
    requestInit:{headers:config.token?{authorization:'Bearer '+config.token}:{}},
    fetch:async(target,init)=>{
      if(new URL(target).href!==url.href || !['POST','DELETE'].includes(init.method))
        return new Response(null,{status:405})
      const options={...init,signal:AbortSignal.any([deadline,signal,init.signal].filter(Boolean)),redirect:'error'}
      const response=await fetch(url,{...options,dispatcher})
      if(!response.body) return response
      const bounded=response.body.pipeThrough(new TransformStream({
        transform(chunk,controller) {
          remaining-=chunk.length
          if(remaining<0) throw Error('MCP response too large')
          controller.enqueue(chunk)
        },
      }))
      return new Response(bounded,{status:response.status,headers:response.headers})
    },
  })
  const client=new Client({name:'workthink-gateway',version:'1.0.0'},{enforceStrictCapabilities:true})
  const opts={signal:AbortSignal.any([signal,deadline].filter(Boolean)),timeout:9000}
  try {
    await client.connect(transport,opts)
    const visible=await readCatalog(client,opts,config)
    return await operation(client,visible,opts)
  } finally {
    if(transport.sessionId) await transport.terminateSession().catch(()=>{})
    await client.close().finally(()=>dispatcher.destroy())
  }
}

export async function probeRemote(config) {
  const tools=await remote(config,(_,items)=>items)
  if(!tools.length) throw new HttpError(422,'未找到声明为只读的 MCP 工具，请核对服务端 readOnlyHint。')
  return tools
}

export function signature(tools) {
  // JSONB round trips may reorder object keys, including nested properties.
  return digest(JSON.stringify(tools,(_,v)=>v && typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1)):v))
}

export function remoteName(id,name,revision) {
  // 48 chars remain after DSH's mcp__workthink__ prefix. Include revision
  // in the suffix so a cached name cannot select a new tool definition.
  const readable=(id.slice(0,14)+'-'+name).slice(0,33).replaceAll('.','_')
  return 'x-'+readable+'-'+digest(id+'/'+name+'@'+revision).slice(0,12)
}

export function invokeRemote(config,expected,args,allowed,signal) {
  return remote(config,async(client,tools,opts)=>{
    const {name,description,inputSchema}=expected
    const current=tools.find(item=>item.name===name)
    if(!current || signature(current)!==signature({name,description,inputSchema}))
      throw Object.assign(Error('changed'),{code:'changed'})
    // A revocation during the remote handshake must stop the actual call.
    if(!await allowed()) throw Object.assign(Error('revoked'),{code:'revoked'})
    const result=await client.callTool({name,arguments:args},{...opts,toolDefinition:current})
    if(result.isError) return {isError:true,content:[{type:'text',text:'工具未能完成请求，请核对输入内容。'}]}
    const content=result.content.filter(item=>item.type==='text').map(item=>({type:'text',text:item.text}))
    if(!content.length && result.structuredContent!==undefined)
      content.push({type:'text',text:JSON.stringify(result.structuredContent)})
    if(!content.length) return {isError:true,content:[{type:'text',text:'此工具未返回文本或结构化数据。'}]}
    return publicContent(config,{content,structuredContent:result.structuredContent})
  },true,signal)
}
