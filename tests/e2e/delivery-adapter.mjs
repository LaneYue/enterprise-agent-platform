import { LlmAdapter } from '@deepseek-ai/dsh-llm'

// Synthetic replies, real DSH Shell, present, archive and employee downloads.
function* call(id,name,input) {
  const args=JSON.stringify(input)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}

export const inject=['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-plan'],new class extends LlmAdapter {
    async listModels(provider){return [{provider,id:'local',name:'交付验收'}]}
    async *stream({purpose,messages,system}) {
      const result=id=>messages.findLast(m=>m.role==='tool'&&m.toolCallId===id)
      const prompt=JSON.stringify([messages,system])
      const guided=prompt.includes('workthink 文件交付规则')&&prompt.includes('workspaces/delivery-test')
      const doc='/home/workthink/report.txt'
      const other={path:'data.csv',description:'表格'}
      if(!purpose){
        if(!result('make'))return yield* call('make','bash',{
          command:'printf 123 > data.csv && printf TEST42 > "$HOME/report.txt"',description:'生成合成成果'})
        if(!result('bad'))return yield* call('bad','present',{files:[other,{path:doc}]})
        if(result('bad').isError&&JSON.stringify(result('bad').content).includes('重新调用 present')){
          if(!result('fix'))return yield* call('fix','bash',{
            command:'mkdir -p 成果 && cp "$HOME/report.txt" 成果/report.txt',description:'复制到当前会话工作区'})
          if(!result('good'))return yield* call('good','present',{files:[other,{path:'成果/report.txt'}]})
        }
      }
      const text=purpose?'合成交付':!guided?'缺少全局路径提示':
        !result('bad')?.isError?'未拦截错误路径':!result('good')||result('good').isError?'未成功重试':'两份成果已重新提交'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
