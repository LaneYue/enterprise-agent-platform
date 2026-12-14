import { LlmAdapter } from '@deepseek-ai/dsh-llm'
function* call(name,id,values) {
  const args=JSON.stringify(values)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}
export const inject=['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-plan'],new class extends LlmAdapter {
    async listModels(provider){return [{provider,id:'local',name:'数据验收'}]}
    async *stream({purpose,messages}) {
      const completed=id=>messages.findLast(m=>m.role==='tool'&&m.toolCallId===id)
      const fetched=completed('fetch-view')
      if(!purpose && !fetched) return yield* call('mcp__workthink__regional','fetch-view',{revision:1})
      if(!purpose && fetched && !completed('analyze')) {
        const match=/企业数据-[a-zA-Z0-9_-]+\/regional-v1.xlsx/.exec(JSON.stringify(fetched))
        if(match) return yield* call('bash','analyze',{
          command:'wt-office analyze "'+match[0]+'" --group 地区 --amount 金额 > result.json && python -c \'import json,shutil; j=json.load(open("result.json"));shutil.copyfile(j["files"][0]["path"],"分析汇总.xlsx")\'',
          description:'汇总授权明细'})
      }
      if(!purpose && completed('analyze') && !completed('files')) return yield* call('present','files',{files:[{path:'分析汇总.xlsx'}]})
      const text=purpose?'数据验收':completed('files')?'已交付汇总。':'未取得数据副本。'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
