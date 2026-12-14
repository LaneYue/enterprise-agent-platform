// Installed only inside an isolated QA home. Drive the native schedule,
// Bash and present tools locally, without external requests or a model key.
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
    async listModels(provider){return [{provider,id:'local',name:'定时验收'}]}
    async *stream({purpose,messages}) {
      const completed=id=>messages.some(m=>m.role==='tool'&&m.toolCallId===id)
      const scheduled=messages.some(m=>m.role==='user' && JSON.stringify(m).includes('SCHEDULED-LEDGER-92'))
      if(!purpose && !scheduled && !completed('plan')) {
        const due=new Date(Date.now()+145000).toISOString().split('.')[0].replaceAll(/[:-]/g,'')+'Z'
        return yield* call('schedule_create','plan',{title:'核对分区汇总',prompt:'SCHEDULED-LEDGER-92 生成本地合成报表。',
          target:'this_session',rrule:'DTSTART:'+due+'\nRRULE:FREQ=DAILY;COUNT=1'})
      }
      if(!purpose && scheduled && !completed('work')) return yield* call('bash','work',{
        command:"printf '地区,金额\\n东区,12.42\\n西区,21.77\\n' > input.csv && wt-office analyze input.csv > results.json && python -c 'import json,shutil; r=json.load(open(\"results.json\")); assert r[\"total\"]==\"34.19\";shutil.copyfile(r[\"files\"][0][\"path\"],\"定时报表.xlsx\")'",
        description:'核算合成数据并检查分区合计'})
      if(!purpose && scheduled && !completed('delivery')) return yield* call('present','delivery',{files:[{path:'定时报表.xlsx'}]})
      const text=purpose?'定时验收':scheduled?'定时结果已交付。':'已登记测试计划。'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
