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
      const home=prompt.includes('请在主目录')
      const cwd=home?'/home/workthink':prompt.includes('请在自定义工作区')?
        '/home/workthink/newyork':'/home/workthink/.workthink/workspaces/default-workspace'
      const guide='workthink 文件交付规则：当前会话工作目录为 '+JSON.stringify(cwd)+'。'
      const guided=prompt.includes(JSON.stringify(guide).slice(1,-1))
      // HOME permits report.txt. Mix in a synthetic dotfile to test rejection there.
      const doc=home?'.wt-qa-config':'/home/workthink/report.txt'
      const other={path:'data.csv',description:'表格'}
      if(!purpose){
        if(!result('probe'))return yield* call('probe','bash',{
          command:'printf QA_PROBE && (exit 7)',description:'检查命令退出状态'})
        if(!result('make'))return yield* call('make','bash',{
          command:'printf 123 > data.csv && printf TEST42 > "$HOME/report.txt"'+
            (home?' && printf SYNTHETIC > .wt-qa-config':''),description:'生成合成成果'})
        if(!result('bad'))return yield* call('bad','present',{files:[other,{path:doc}]})
        if(result('bad').isError&&JSON.stringify(result('bad').content).includes('重新调用 present')){
          if(!result('fix'))return yield* call('fix','bash',{
            command:'mkdir -p 成果 && cp "$HOME/report.txt" 成果/report.txt',description:'复制到当前会话工作区'})
          if(!result('good'))return yield* call('good','present',{files:[other,{path:'成果/report.txt'}]})
        }
      }
      const notices=messages.filter(m=>m.source?.kind==='workthink-bash-exit')
      const checked=notices.length===1&&notices[0].source.callId==='probe'&&notices[0].source.exitCode===7&&
        notices[0].content.some(b=>b.text?.includes('「probe」'))&&
        !result('probe')?.isError&&result('probe')?.content.some(b=>b.text?.includes('QA_PROBE'))
      const text=purpose?'合成交付':!guided?'缺少全局路径提示':!checked?'命令退出状态异常':
        !result('bad')?.isError?'未拦截错误路径':!result('good')||result('good').isError?'未成功重试':'两份成果已重新提交'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
