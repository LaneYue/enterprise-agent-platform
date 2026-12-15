// Offline deterministic controller of the same real tools as the live test.
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
function* call(name,id,input) {
  const args=JSON.stringify(input)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
export const inject=['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-load'],new class extends LlmAdapter {
    async listModels(provider) {return [{provider,id:'local',name:'负载验收'}]}
    async *stream({purpose,messages}) {
      const result=id=>messages.findLast(m=>m.role==='tool' && m.toolCallId===id)
      if(!purpose && !result('report')) return yield* call('bash','report',{command:'wt-report',description:'计算并核对报表'})
      if(!purpose && !result('files')) return yield* call('present','files',{files:['docx','xlsx','pptx'].map(ext=>({path:'月报.'+ext}))})
      const text=purpose?'月度经营简报':'已生成三份月报。'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
