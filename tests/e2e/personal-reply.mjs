// This adapter is copied only into a disposable Docker Compose project.
// The DSH Bash tool runs fixed, offline commands. No input becomes code.
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./sales.py',import.meta.url))
const sales = existsSync(script)
const resultFile = sales ? 'result.txt' : '"$HOME/result.txt"'
const command = [
  'set -eu',
  'test "$(id -u)" = 1000',
  'test "$(command -v python)" = "$VIRTUAL_ENV/bin/python"',
  'python -m pip install --no-index --disable-pip-version-check --quiet "$HOME"/wt_probe-1.0-py3-none-any.whl',
  'python -c "import wt_probe; assert wt_probe.total() == 100"',
  'wt-sum > ' + resultFile,
  'cat ' + resultFile,
  ...(sales ? [
    'mkdir -p .wt-npm/pkg',
    'echo "{}" > .wt-npm/package.json',
    `echo '{"name":"wt-probe","version":"1.0.0"}' > .wt-npm/pkg/package.json`,
    '(cd .wt-npm && npm install --offline --no-save --no-audit --no-fund --ignore-scripts ./pkg)',
    'node - <<\\JS',
    'const assert=require("node:assert/strict")',
    'assert.equal(require("./.wt-npm/node_modules/wt-probe/package.json").version,"1.0.0")',
    'for(const file of [process.env.DSH_HOME+"/profiles/wt-denied",process.env.HOME+"/result.txt"])',
    '  assert.throws(()=>require("node:fs").writeFileSync(file,"denied",{flag:"wx"}),/EACCES|EPERM|EROFS/)',
    'JS',
    'python "' + script + '"',
  ] : []),
].join('\n')

function* call(tools,name,id,params) {
  if (!tools?.some(t=>t.name===name)) throw new Error('Missing native tool ' + name)
  const args = JSON.stringify(params)
  yield { type:'block-start', index:0, blockType:'tool-call' }
  yield { type:'tool-call-delta', index:0, id, name, argumentsDelta:args }
  yield { type:'block-end', index:0, block:{type:'tool-call', id, name, arguments:args} }
  yield { type:'finish', reason:{kind:'tool-calls'} }
}

function* reply(text) {
  yield { type:'block-start', index:0, blockType:'text' }
  yield { type:'text-delta', index:0, text }
  yield { type:'block-end', index:0, block:{type:'text', text} }
  yield { type:'finish', reason:{kind:'stop'} }
}

export const inject = sales ? ['llm'] : ['llm', 'officeKit']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-plan'], new class extends LlmAdapter {
    async listModels(provider) {
      return [{ provider, id:'local', name:'本地装包测试' }]
    }
    async *stream({ purpose, tools, messages }) {
      // Bash exit notices also use the user role.
      const prompt=messages.findLast(m=>m.role==='user' && m.source.kind==='user')
      if (!purpose && sales && prompt?.content.some(b=>b.type==='text' && b.text.includes('交付三份办公文件'))) {
        const batch=messages.findLast(m=>m.role==='tool' && m.toolCallId==='pilot_office')
        if (!batch) return yield* call(tools,'present','pilot_office',{
          files:['pilot-a-sales.docx','pilot-a-totals.xlsx','pilot-a-report.pptx'].map(path=>({path})),
        })
        return yield* reply(batch.isError?'交付失败。':'已交付三份办公文件。')
      }
      const selection=prompt?.content.find(b=>b.type==='text' && b.text.includes('文档选区'))?.text
      if (!purpose && sales && selection) {
        const reference=selection.match(/reference=([a-f0-9-]{36})/)?.[1]
        if (!reference || !selection.includes('把标题翻译成中文')) throw Error('Missing DOCX selection or instruction')
        const result=messages.findLast(m=>m.role==='tool' && m.toolCallId==='pilot_rewrite')
        if (!result) return yield* call(tools,'office_edit_selection','pilot_rewrite',{
          reference,text:'办公文档往返验证',reason:'将英文标题译为中文。',
        })
        return yield* reply(result.isError ? '选区未写入。' : '已翻译标题并保存。')
      }
      const replay=sales && prompt?.content.some(b=>b.type==='text' && b.text.includes('验证超时恢复'))
      if (!purpose && replay) {
        const output=name=>messages.findLast(m=>m.role==='tool' && m.toolCallId===name)
        if (!output('probe_timeout')) return yield* call(tools,'bash','probe_timeout',{
          command:'timeout 0.1s python -c "import time; time.sleep(1)" || { echo TASK_TIMEOUT; exit 1; }',
          description:'验证超时状态',
        })
        if (!output('probe_timeout').content.some(b=>b.text?.includes('TASK_TIMEOUT'))) throw Error('Expected timeout')
        if (!messages.some(m=>m.source?.kind==='workthink-bash-exit' &&
          m.source.callId==='probe_timeout' && m.source.exitCode===1)) throw Error('Expected timeout exit notice')
        if (!output('retry_csv')) return yield* call(tools,'bash','retry_csv',{
          command:'python "'+script+'" && printf "合计已复核\\n" >> pilot-a-summary.csv',
          description:'重试并核对结果',
        })
        if (!output('retry_csv').content.some(b=>b.text?.includes('NET_TOTAL=87'))) throw Error('Expected retry')
        if (!output('retry_delivery')) return yield* call(tools,'present','retry_delivery',{
          files:[{path:'pilot-a-summary.csv',description:'核对后汇总'}],
        })
      }
      const id = 'personal_python_demo'
      const result = messages.findLast(m => m.role === 'tool' && m.toolCallId === id)
      if (!purpose && !result) {
        return yield* call(tools,'bash',id,{ command, description:'安装本地示例包并用 Python 汇总' })
      }
      const report = messages.findLast(m => m.role === 'tool' && m.toolCallId === 'pilot_report')
      const match = result?.content.map(b=>b.text).join('\n').match(sales ? /NET_TOTAL=(-?\d+)/ : /WT_TOTAL=(\d+)/)
      const ok = result && !result.isError && match && !report?.isError
      if (!purpose && !sales && ok) {
        // Exercise the running DSH provider with the image's effective font settings.
        const { pdf } = await ctx.officeKit.convert({
          extension:'docx', priority:'foreground',
          source:{ key:'/tmp/test.docx', version:'1', read:async () => ({bytes:readFileSync('/tmp/test.docx'), version:'1'}) },
        })
        writeFileSync('/tmp/test.pdf', pdf)
      }
      if (!purpose && sales && ok && !report) {
        return yield* call(tools,'present','pilot_report',{files:[{path:'pilot-a-summary.csv',description:'数量汇总'}]})
      }
      const text = purpose ? '个人 Python 工具' : replay ? '超时后已恢复并发布第二版。' :
        (ok ? '汇总已完成，合计为 ' + match[1] + '。' : '工具测试未完成。')
      yield* reply(text)
    }
  })
}
