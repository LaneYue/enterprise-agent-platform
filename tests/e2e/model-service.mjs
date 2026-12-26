import { createServer } from 'node:http'
import { once } from 'node:events'
import { token } from '../../apps/platform/src/shared.mjs'

const id='same-id'
const args=JSON.stringify({command:'printf "OFFICE-%s" "$((21+13))"',description:'在个人容器中复核测试数字'})
function reply(openai,res,tool,text) {
  res.writeHead(200,{'content-type':'text/event-stream'})
  if(openai) {
    const chunk=(choices,usage)=>res.write('data: '+JSON.stringify({id:'chatcmpl-pilot',object:'chat.completion.chunk',
      created:Math.floor(Date.now()/1000),model:id,choices,usage})+'\n\n')
    const part=(delta,reason=null)=>chunk([{index:0,delta,finish_reason:reason}])
    part({role:'assistant'})
    part(tool?{tool_calls:[{index:0,id:'call_x',type:'function',function:{name:'bash',arguments:args}}]}:{content:text})
    part({},tool?'tool_calls':'stop')
    chunk([],{prompt_tokens:20,completion_tokens:10,total_tokens:30,prompt_tokens_details:{cached_tokens:5}})
    res.end('data: [DONE]\n\n')
  } else {
    const event=(type,fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n')
    event('message_start',{message:{id:'msg_pilot',type:'message',role:'assistant',model:id,
      content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:15,cache_read_input_tokens:5,output_tokens:0}}})
    event('content_block_start',{index:0,content_block:tool?{type:'tool_use',id:'call_y',name:'bash',input:{}}:{type:'text',text:''}})
    event('content_block_delta',{index:0,delta:tool?{type:'input_json_delta',partial_json:args}:{type:'text_delta',text}})
    event('content_block_stop',{index:0})
    event('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:10}})
    event('message_stop')
    res.end()
  }
}

export async function mock(label,openai) {
  const state={key:token(),posts:0,requests:0,direct:0,turns:0,completed:0,invalid:0}
  const server=createServer(async(req,res)=>{
    const key=openai?req.headers.authorization?.slice(7):req.headers['x-api-key']
    if(req.method==='GET'){
      if(req.url!=='/v1/models'||key!==state.key)return res.writeHead(403).end()
      res.setHeader('content-type','application/json')
      return res.end(JSON.stringify({data:[{id,display_name:'月报助手',context_window:131072,max_output_tokens:16384}]}))
    }
    // Count even failed, non-streaming and auxiliary calls without retaining messages.
    if(req.method==='POST')state.posts++
    const data=[]
    for await(const part of req) data.push(part)
    const payload=JSON.parse(Buffer.concat(data))
    if(key!==state.key||payload.model!==id||req.url!==(openai?'/v1/chat/completions':'/v1/messages')) {
      state.invalid++
      res.writeHead(401).end('do not forward '+key)
      return
    }
    if(!payload.stream){
      res.setHeader('content-type','application/json')
      return res.end(JSON.stringify(openai?{choices:[{message:{role:'assistant',content:'OK'}}]}:
        {type:'message',role:'assistant',content:[{type:'text',text:'OK'}]}))
    }
    state.requests++
    if(payload.messages[0]?.content==='QA-direct') {
      state.direct++
      if(state.mode==='json-error'){
        res.setHeader('content-type','application/json')
        return res.end(JSON.stringify({error:{message:'simulated '+key}}))
      }
      if(state.mode==='sse-error'){
        res.setHeader('content-type','text/event-stream')
        res.write('event: error\ndata: {"error":{"message":"'+key.slice(0,12))
        return res.end(key.slice(12)+'"}}\n\n')
      }
      if(state.mode==='partial') {
        res.setHeader('content-type','text/event-stream')
        return res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: [DONE]\n\n')
      }
    }
    const isTurn=payload.tools?.some(t=>(t.name??t.function?.name)==='bash')
    const done=payload.messages.some(m=>(m.role==='tool'||m.role==='user')&&JSON.stringify(m).includes('OFFICE-34'))
    if(isTurn)state.turns++
    if(isTurn&&done)state.completed++
    reply(openai,res,isTurn&&!done,isTurn?label+' 已核实 34。':'模拟供应商测试')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return {server,state,profile:{label,key:state.key,defaultModel:id,protocol:openai?'openai-completions':'anthropic-messages',
    endpoint:'http://127.0.0.1:'+server.address().port+(openai?'/v1':''),
    models:[{id,name:'月报助手',contextWindow:131072,maxTokens:16384}]}}
}
