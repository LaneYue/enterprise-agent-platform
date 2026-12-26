// Synthetic personal model. Learn tool aliases only from DSH's advertised
// catalog, then request the two independently authorized upstream services.
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

function* call(name,id,input={period:'2026-12'}) {
  const args=JSON.stringify(input)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
export const inject=['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-plan'],new class extends LlmAdapter {
    async listModels(provider){return [{provider,id:'local',name:'MCP 验收'}]}
    async *stream({purpose,messages,tools=[]}) {
      // DSH may append a skill catalog update after the scheduled user message.
      const prompt=messages.filter(m=>m.role==='user').map(m=>JSON.stringify(m)).findLast(text=>text.includes('MCP-'))??''
      const find=service=>tools.find(tool=>tool.name.startsWith('mcp__workthink__x-'+service+'-sales-'))
      const result=id=>messages.findLast(message=>message.role==='tool'&&message.toolCallId===id)
      let text='测试会话已打开。'
      if(!purpose && /MCP-(WAKE|RESUME)/.test(prompt)) {
        const wake=prompt.includes('MCP-WAKE')
        const method=wake?'wake-method':'resume-method',read=wake?'wake-east':'resume-east'
        const east=find('east')
        const onlyEast=east && tools.filter(t=>t.name.startsWith('mcp__workthink__')).length===1
        if(onlyEast && !result(method)) return yield* call('skill',method,{name:'team-reconcile'})
        const loaded=JSON.stringify(result(method)??'').includes('复核退款后再计算净额')
        if(loaded && onlyEast && !result(read)) return yield* call(east.name,read)
        text=loaded && onlyEast && /合成净额为 120 元/.test(JSON.stringify(result(read)))?
          (wake?'本次定时核对':'原会话重连后')+'仅可读取东区，净额 120 元。':'核对未取得正确授权。'
      } else if(!purpose && prompt.includes('MCP-CHECK')) {
        for(const service of ['east','west']) {
          const tool=find(service)
          if(tool && !result(service)) return yield* call(tool.name,service)
        }
        const value=id=>/合成净额为 (\d+) 元/.exec(JSON.stringify(result(id)))?.[1]
        const east=value('east'),west=value('west')
        text=east&&west?'东区 '+east+' 元，西区 '+west+' 元。':'未发现两项工具或数据缺失。'
      } else if(!purpose && prompt.includes('MCP-OFFLINE')) {
        text='其他会话功能正常。'
      }
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
