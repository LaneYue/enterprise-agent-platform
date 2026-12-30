// Offline model for the disposable workspace. Only the two synthetic fields
// parsed from the live MCP tool result may enter the workbook.
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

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
    async listModels(provider){return [{provider,id:'local',name:'应用验收'}]}
    async *stream({purpose,messages,tools=[]}) {
      const current=messages.slice(messages.findLastIndex(m=>m.role==='user'))
      // Skill loading may inject another user message in the same step.
      const managed=[...JSON.stringify(messages).matchAll(/APP32-(NOTION|LINEAR|DOCS|MINUTES|PRIOR|RECONNECTED|BLOCK|SCHEDULE|CHANGED|WAKE|OWN|HEALED|WRITE|NATIVEWRITE|REVOKED|BUSY|FIRST|RESTORED|REGRANT|RELOGIN|ONCE|PAGES|CLIS|UNLOADED|RES-[A-Z]+)/g)].at(-1)?.[1]
      const called=id=>(managed?messages:current).findLast(m=>m.role==='tool'&&m.toolCallId===id)
      const official={NOTION:'notion',NATIVEWRITE:'notion',OWN:'notion',LINEAR:'linear',DOCS:'tencent-docs'}[managed]
      const prefix='mcp__'+(official??'workthink-minutes')+'__'
      const notes=managed?prefix+'notes':'mcp__agenda__notes'
      // A tool-list change can append runtime context after the original chat or schedule prompt.
      const check=[...JSON.stringify(messages).matchAll(/APP-ACCESS-(CHAT|SCHEDULE)-(DISABLED|REMOVED)/g)].at(-1)
      const resource=managed?.startsWith('RES-')&&managed.slice(4)
      let text='合成纪要'
      if(!purpose&&(managed==='CLIS'||managed==='UNLOADED')) {
        const apps={feishu:'lark-cli',wecom:'wecom-cli',dingtalk:'dws','tencent-meeting':'tmeet'}
        const commands=['set -e']
        let available=0
        for(const [id,name] of Object.entries(apps)) {
          const skill=called(managed+id)
          if(!skill)return yield* call(managed+id,'skill',{name:id})
          if(!skill.isError)available++
          const path='/opt/workthink/cli/'+id+'/bin/'+name
          if(managed==='CLIS'&&!JSON.stringify(messages).includes(path))throw Error('Missing CLI path '+id)
          commands.push(path+' --version >/dev/null')
        }
        const result=called(managed+'-bash')
        if(!result)return yield* call(managed+'-bash','bash',{description:'核对四款命令和本地计算',
          command:commands.concat('python -c "print(20+22)"').join('\n')})
        text=managed+' skills='+available+' '+(!result.isError&&JSON.stringify(result).includes('42')?'BASH OK':'FAILED')
      }else if(!purpose&&managed==='PAGES') {
        const result=called('pages')
        if(!result)return yield* call('pages','list_mcp_resources',{server:'workthink-minutes'})
        const body=JSON.stringify(result)
        text=!result.isError&&body.includes('PAGE-1')&&body.includes('PAGE-2')?'PAGES COMPLETE':'FAILED'
      }else if(!purpose&&resource) {
        const server=['OWN','OFFICIAL'].includes(resource)?'notion':'workthink-minutes'
        const results=[]
        for(const name of ['read_mcp_resource','list_mcp_resources','list_mcp_resource_templates']) {
          const id=resource+'-'+name
          const result=called(id)
          if(!result)return yield* call(id,name,name==='read_mcp_resource'?{server,uri:'test://minutes/one'}:{server})
          const raw=JSON.stringify(result)
          const owner=/RESOURCE-(Test[A-Z]+)/.exec(raw)?.[1]
          if(result.isError)results.push(!owner&&raw.includes('应用不可用或已撤回')?'DENIED':'FAILED')
          else results.push(owner??'FAILED')
        }
        text='RES-'+resource+' '+(results.every(r=>r===results[0])?results[0]:results.join(' '))
      }else if(!purpose&&managed==='BUSY') {
        if(!called('office-env'))return yield* call('office-env','bash',{description:'在个人工作区复核本地 Python 和 npm 项目',
          command:`set -eu
mkdir qa-project
cd qa-project
python -m venv .venv
.venv/bin/python -m pip install --no-index /tmp/wt_probe-1.0-py3-none-any.whl
printf '%s' '{"name":"local-demo","version":"1.0.0","scripts":{"postinstall":"touch npm.ok"}}' > package.json
npm install --offline --no-audit --no-fund
test -f npm.ok
touch /tmp/qa32-busy
for i in $(seq 1 40); do test -f /tmp/qa32-next && break; sleep 1; done
test -f /tmp/qa32-next
.venv/bin/python -c 'import wt_probe;print("WT_TOTAL="+str(wt_probe.total()))'`})
        const result=called('office-env')
        text=!result.isError&&JSON.stringify(result).includes('WT_TOTAL=100')?'项目合计 100':'本地安装失败'
      }else if(!purpose&&managed==='ONCE') {
        const result=called('write-once')
        if(!result)return yield* call('write-once',prefix+'update',{})
        const next=called('send-after-write')
        if(!next)return yield* call('send-after-write',prefix+'send',{})
        text=!result.isError&&JSON.stringify(result).includes('APPLIED update TestA')&&next.isError?'WRITE CONFIRMED SEND BLOCKED':'FAILED'
      }else if(!purpose&&['WRITE','NATIVEWRITE','REVOKED'].includes(managed)) {
        const actions=['update','send','delete']
        const result=name=>called(managed+'-'+name)
        for(const name of actions)if(!result(name))return yield* call(managed+'-'+name,prefix+name,{})
        const matches=(verb,owner)=>actions.every(name=>JSON.stringify(result(name)).includes(verb+' '+name+' '+owner))
        if(managed==='REVOKED')text=actions.every(name=>result(name).isError)?'REVOKED DENIED':'FAILED'
        else if(matches('APPLIED','TestA')&&actions.every(name=>!result(name).isError))text=managed+' APPLIED'
        else if(matches('DENIED','TestB')&&actions.every(name=>result(name).isError))text='PROVIDER DENIED'
        else text='FAILED'
      }else if(!purpose&&managed) {
        const id=managed.toLowerCase()
        const read=called(id+'-read'),skill=called(id+'-skill')
        if(!skill&&!official){
          // Inspect the first model step, before the skill can change its snapshot.
          if(['FIRST','RESTORED','REGRANT','RELOGIN'].includes(managed)&&tools.filter(t=>t.name===notes).length!==1)
            throw Error('Expected exactly one minutes tool on the first step')
          return yield* call(id+'-skill','skill',{name:'app-minutes'})
        }
        if(!read)return yield* call(id+'-read',notes,{})
        const note=/OWNER=(Test[A-Z]+) DUE=(\d{4}-\d{2}-\d{2})/.exec(JSON.stringify(read))
        const version=/MINUTES-V(\d)/.exec(JSON.stringify(skill)??'')?.[1]
        if(!note||read.isError)text='APP32-'+managed+(read.isError&&skill?.isError?' DENIED':' FAILED')
        else if(managed==='MINUTES'&&version==='1') {
          if(!called('sheet'))return yield* call('sheet','bash',{
            command:`/opt/workthink/office-env/bin/python -c 'from openpyxl import Workbook; w=Workbook(); w.active.append(["事项","负责人","截止日期"]); w.active.append(["核对项目纪要","${note[1]}","${note[2]}"]); w.save("minutes.xlsx")'`,
            description:'将合成纪要整理为 Excel 表格'})
          if(!called('show'))return yield* call('show','present',{files:[{path:'minutes.xlsx',description:'项目待办'}]})
          text=called('show').isError?'交付失败':'已交付 '+note[1]+' '+note[2]
        } else text='APP32-'+managed+' '+note[1]+' v'+(version??0)
      }else if(!purpose&&check) {
        const exposed=tools.some(t=>t.name===notes)
        const id='revoked-notes-'+check[1]+'-'+check[2]
        const result=messages.findLast(m=>m.role==='tool'&&m.toolCallId===id)
        // Even a model that remembers the old tool name must be refused.
        if(!exposed&&!result) return yield* call(id,notes,{})
        text='APP-RESULT-'+check[1]+'-'+check[2]+(exposed||!result?.isError?' FAILED':' DENIED')
      }else if(!purpose){
        if(!called('get-notes'))return yield* call('get-notes',notes,{})
        const match=/OWNER=(Test[A-Z]+) DUE=(\d{4}-\d{2}-\d{2})/.exec(JSON.stringify(called('get-notes')))
        text='未取得模拟纪要'
        if(match){
          if(!called('create'))return yield* call('create','bash',{
            command:`/opt/workthink/office-env/bin/python -c 'from openpyxl import Workbook; w=Workbook(); w.active.append(["负责人","截止日期"]); w.active.append(["${match[1]}","${match[2]}"]); w.save("actions.xlsx")'`,
            description:'用个人连接读取的两项合成数据生成 Excel'})
          if(!called('deliver'))return yield* call('deliver','present',{files:[{path:'actions.xlsx',description:'模拟会议待办'}]})
          text=called('deliver').isError?'未能交付待办':'已交付待办 '+match[1]+' '+match[2]
        }
      }
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  })
}
