import { setTimeout as delay } from 'node:timers/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

// Synthetic replies, real DSH Shell, present, archive and employee downloads.
function* call(id,name,input) {
  const args=JSON.stringify(input)
  yield {type:'block-start',index:0,blockType:'tool-call'}
  yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
  yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
  yield {type:'finish',reason:{kind:'tool-calls'}}
}

function* reply(text) {
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text}
  yield {type:'block-end',index:0,block:{type:'text',text}}
  yield {type:'finish',reason:{kind:'stop'}}
}

export const inject=['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-plan'],new class extends LlmAdapter {
    async listModels(provider){return [{provider,id:'local',name:'交付验收'}]}
    async *stream({purpose,messages,system,signal,tools=[]}) {
      const result=id=>messages.findLast(m=>m.role==='tool'&&m.toolCallId===id)
      const prompt=JSON.stringify([messages,system])
      const sample=[...prompt.matchAll(/QA-PLUGIN-(\d+)/g)].at(-1)?.[1]
      if(sample&&!purpose){
        const id='publish-'+sample
        if(!result(id)) return yield* call(id,'present',{files:[{path:'review.docx'}]})
        const names=tools.map(t=>t.name)
        // DSH keeps previous context snapshots when a session crosses releases.
        const latest=[...prompt.matchAll(/workthink (新版交付验收|文件交付规则)：当前会话工作目录为/g)].at(-1)
        const edition=!latest?'缺失':latest[1]==='新版交付验收'?'新版':'原版'
        const ok=!result(id).isError && names.length===new Set(names).size &&
          ['present','skill','bash','mcp__workthink__regional'].every(name=>names.includes(name))
        const text=ok?`第${sample}次 ${edition}交付 ${names.includes('office_edit_selection')?'原生':'备用'}编辑`:'交付或工具目录异常'
        return yield* reply(text)
      }
      const home=prompt.includes('请在主目录')
      const cwd=home?'/home/workthink':prompt.includes('请在自定义工作区')?
        '/home/workthink/newyork':'/home/workthink/.workthink/workspaces/default-workspace'
      const guide='workthink 文件交付规则：当前会话工作目录为 '+JSON.stringify(cwd)+'。'
      const guided=prompt.includes(JSON.stringify(guide).slice(1,-1)) &&
        prompt.includes('独立的临时目录 $TMPDIR') && !prompt.includes('成果/本次任务')
      // HOME permits report.txt. Mix in a synthetic dotfile to test rejection there.
      const doc=home?'.wt-qa-config':'/home/workthink/report.txt'
      const other={path:'data.csv',description:'表格'}
      const stop=prompt.includes('测试手动停止')
      if(!purpose&&(stop||prompt.includes('测试部分交付'))){
        const id=stop?'cancel':'partial'
        if(!result(id))return yield* call(id,'todo_write',{todos:[
          {content:'生成明细',status:'completed'},{content:'交付报告',status:'in_progress'}]})
        if(stop){
          yield {type:'block-start',index:0,blockType:'text'}
          yield {type:'text-delta',index:0,text:'等待手动停止'}
          await delay(30000,undefined,{signal})
          throw Error('Expected cancellation')
        }
        if(!result('detail'))return yield* call('detail','present',{files:[other]})
        if(!result('missing'))return yield* call('missing','present',{files:[{path:'missing.txt'}]})
        if(result('detail').isError||!result('missing').isError)throw Error('Expected a partial delivery')
        // Deliberately omit the final todo_write despite the reminder.
      }else if(!purpose){
        const todos=[{content:'生成明细',status:'in_progress'},{content:'交付报告',status:'pending'}]
        if(!result('plan'))return yield* call('plan','todo_write',{todos})
        if(!result('probe'))return yield* call('probe','bash',{
          command:'test -n "$TMPDIR" && test "$TMPDIR" = "$TEMP" && test "$TMPDIR" = "$TMP" && '+
            'printf QA_PROBE > "$TMPDIR/check" && cat "$TMPDIR/check" && (exit 7)',description:'检查临时目录和命令退出状态'})
        if(!result('make'))return yield* call('make','bash',{
          command:`python -c 'from pathlib import Path; import tempfile; d = Path(tempfile.gettempdir()); assert (d / "check").read_text() == "QA_PROBE"; print(d)' && printf 123 > data.csv`+
            (home?' && printf SYNTHETIC > .wt-qa-config':''),description:'生成合成成果'})
        if(!result('bad'))return yield* call('bad','present',{files:[other,{path:doc}]})
        if(result('bad').isError&&JSON.stringify(result('bad').content).includes('重新调用 present')){
          if(!result('fix'))return yield* call('fix','bash',{
            command:'mkdir -p 复核材料 && cp "$HOME/report.txt" 复核材料/report.txt',description:'复制到当前会话工作区'})
          if(!result('good'))return yield* call('good','present',{files:[other,{path:'复核材料/report.txt'}]})
          if(!result('done')&&messages.some(m=>m.source?.kind==='workthink-delivery-todos'))
            return yield* call('done','todo_write',{todos:todos.map(t=>({...t,status:'completed'}))})
        }
      }
      const notices=messages.filter(m=>m.source?.kind==='workthink-bash-exit')
      const checked=result('make')?.content.some(b=>/\/tmp\/workthink-session-[a-f0-9]{64}/.test(b.text))&&
        notices.length===1&&notices[0].source.callId==='probe'&&notices[0].source.exitCode===7&&
        notices[0].content.some(b=>b.text?.includes('「probe」'))&&
        !result('probe')?.isError&&result('probe')?.content.some(b=>b.text?.includes('QA_PROBE'))
      const text=purpose?'合成交付':result('missing')?'报告未交付':!guided?'缺少全局路径提示':!checked?'命令退出状态异常':
        !result('bad')?.isError?'未拦截错误路径':!result('good')||result('good').isError?'未成功重试':'两份成果已重新提交'
      yield* reply(text)
    }
  })
}
