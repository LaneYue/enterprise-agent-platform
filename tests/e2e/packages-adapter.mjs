import { LlmAdapter } from '@deepseek-ai/dsh-llm'

// Only the model is simulated. Native DSH must provide the skill content
// and resource base before the second conversation can run the script.
const create=[
  'set -eu',
  'd="$DSH_HOME/skills/my-quarter"',
  'mkdir -p "$d/scripts" "$d/assets" "$d/references"',
  'echo "18 24" > "$d/references/items.txt"',
  'echo "SYNTHETIC-TOTAL={}" > "$d/assets/format.txt"',
  'cat > "$d/scripts/total.py" <<\\PY',
  'from pathlib import Path',
  'root=Path(__file__).resolve().parents[1]',
  'print((root/"assets/format.txt").read_text().format(sum(map(int,(root/"references/items.txt").read_text().split()))))',
  'PY',
  'cat > "$d/SKILL.md" <<\\MD',
  '---','name: my-quarter','description: 汇总季度合成样本','---','RUN-LOCAL-QUARTER scripts/total.py','MD',
  'python "$d/scripts/total.py"',
].join('\n')

function* call(id,command,name='bash') {
  const args=JSON.stringify(name==='bash'?{command,description:'验证合成样本'}:command)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}

export const inject=['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-plan'],new class extends LlmAdapter {
    async listModels(provider){return [{provider,id:'local',name:'技能包验收'}]}
    async *stream({purpose,messages}) {
      const request=JSON.stringify(messages)
      const result=id=>messages.findLast(m=>m.role==='tool' && m.toolCallId===id)
      const success=id=>JSON.stringify(result(id)??'').includes('SYNTHETIC-TOTAL=42')
      const base=/Base directory for this skill: (\/[a-zA-Z0-9._/-]+)/.exec(request)?.[1]
      const make=request.includes('QA-CREATE-PACK')
      const scheduled=messages.some(m=>m.role==='user'&&JSON.stringify(m).includes('QA-TIMED-CHECK'))
      const probe=scheduled?'timed-check':request.includes('QA-DIRECT-CHECK')?'direct-check':null
      if(!purpose&&probe&&!result(probe))return yield* call(probe,{name:'org-sales'},'skill')
      if(!purpose&&request.includes('QA-SCHEDULE-CHECK')&&!result('plan')&&!probe){
        const due=new Date(Date.now()+35000).toISOString().split('.')[0].replaceAll(/[:-]/g,'')+'Z'
        return yield* call('plan',{title:'检查授权',prompt:'QA-TIMED-CHECK',target:'this_session',
          rrule:'DTSTART:'+due+'\nRRULE:FREQ=DAILY;COUNT=1'},'schedule_create')
      }
      if(!purpose&&base&&request.includes('QA-ENTERPRISE-SALES')){
        if(!result('sales'))return yield* call('sales','/opt/workthink/office-env/bin/python "'+base+'/scripts/report.py"')
        if(!result('deliver'))return yield* call('deliver',{files:[{path:'sales.xlsx',description:'销售月报'}]},'present')
      }
      if(!purpose && make && !result('create-pack')) return yield* call('create-pack',create)
      if(!purpose && !make && base && request.includes('RUN-LOCAL-QUARTER') && !result('run-pack'))
        return yield* call('run-pack','python "'+base+'/scripts/total.py"')
      const text=purpose?'技能包测试':probe?(result(probe)?.isError?(scheduled?'定时调用已拒绝。':'会话调用已拒绝。'):'仍可调用。'):
        result('plan')?'已登记授权检查。':result('deliver')&&!result('deliver').isError?'销售月报已提交。':success('create-pack')?'个人技能包已创建。':
        success('run-pack')?'模板和参考资料核对通过，合计 42。':'技能包未就绪。'
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
