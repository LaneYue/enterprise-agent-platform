// This adapter is copied only into a disposable Docker Compose project.
// The DSH Bash tool runs one fixed, offline command. No input becomes code.
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

const command = [
  'set -eu',
  'test "$(id -u)" = 1000',
  'test "$(command -v python)" = "$VIRTUAL_ENV/bin/python"',
  'python -m pip install --no-index --disable-pip-version-check --quiet "$HOME"/wt_probe-1.0-py3-none-any.whl',
  'python -c "import wt_probe; assert wt_probe.total() == 100"',
  'wt-sum > "$HOME/result.txt"',
  'cat "$HOME/result.txt"',
].join('\n')

export const inject = ['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['test-personal'], new class extends LlmAdapter {
    async listModels(provider) {
      return [{ provider, id:'local', name:'本地装包测试' }]
    }
    async *stream({ purpose, tools, messages }) {
      const id = 'personal_python_demo'
      const result = messages.findLast(m => m.role === 'tool' && m.toolCallId === id)
      if (!purpose && !result) {
        if (!tools?.some(t => t.name === 'bash')) throw new Error('Native Bash not present')
        const args = JSON.stringify({ command, description:'安装本地示例包并用 Python 汇总' })
        yield { type:'block-start', index:0, blockType:'tool-call' }
        yield { type:'tool-call-delta', index:0, id, name:'bash', argumentsDelta:args }
        yield { type:'block-end', index:0, block:{type:'tool-call', id, name:'bash', arguments:args} }
        yield { type:'finish', reason:{kind:'tool-calls'} }
        return
      }
      const ok = result && !result.isError && result.content.some(b => b.text?.includes('WT_TOTAL=100'))
      const text = purpose ? '个人 Python 工具' : (ok ? '汇总已完成，合计为 100。' : '工具测试未完成。')
      yield { type:'block-start', index:0, blockType:'text' }
      yield { type:'text-delta', index:0, text }
      yield { type:'block-end', index:0, block:{type:'text', text} }
      yield { type:'finish', reason:{kind:'stop'} }
    }
  })
}
