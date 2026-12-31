// A deterministic scenario for the disposable test profile. No model
// requests, command execution or model-generated paths are involved.
import { setTimeout as delay } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

function* reply(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function* call(tools, name, id, input) {
  if (!tools?.some(tool => tool.name === name)) throw new Error('Missing test tool ' + name)
  const args = JSON.stringify(input)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

export const inject = ['llm', 'agents', 'approval']
export function apply(ctx) {
  const port = Number(process.env.WORKTHINK_TEST_PAGE_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Missing local test page')
  ctx.llm.registerAdapter(['test-local'], new class extends LlmAdapter {
    step = 0
    async listModels(provider) {
      return [{ provider, id: 'local', name: '本地回归测试' }]
    }
    async *stream({ sessionId, signal, tools, purpose, messages }) {
      if (purpose) return yield* reply('模拟月度指标')
      const result = id => messages.findLast(m => m.role === 'tool' && m.toolCallId === id)
      this.firstSession ??= sessionId
      const latest = JSON.stringify(messages.findLast(m => m.role === 'user' &&
        /文档选区|查看报告|检查发送时保存/.test(JSON.stringify(m))) ?? '')
      if (latest.includes('检查发送时保存')) {
        const cwd = ctx.agents.get(sessionId).session.header.cwd
        const data = await readFile(join(cwd, 'workthink-check.docx'))
        const current = strFromU8(unzipSync(data)['word/document.xml']).includes('发消息前')
        await delay(1800, undefined, { signal })
        return yield* reply(current ? '收到了最新文件。' : '仍是旧的文件。')
      }
      const ref = latest.match(/reference=([a-f0-9-]{36})/)
      if (ref) {
        if (latest.includes('等待停止')) await delay(20000, undefined, { signal })
        if (latest.includes('失败测试')) return yield* reply('未能完成改写。')
        const id = 'wt_edit_' + ref[1].slice(0, 8)
        const revenue = latest.includes('本月营收')
        const final = latest.includes('最终验收段落')
        if (!result(id)) return yield* call(tools, 'office_edit_selection', id, {
          reference: ref[1],
          text: final ? '最终验收时，请逐项核对各渠道的回款金额、到账日期与业务凭证。若有差异，请记录原因，明确负责人和下一次复核时间。'
            : revenue ? '本月实现营收 200 万元。' : '下月将持续跟进重点客户，相关信息仍待复核。',
          reason: final ? '补充验收步骤和差异处理要求。'
            : revenue ? '补充动词“实现”，保留原始营收数字。' : '将“继续”调整为“将持续”，突出后续计划，保留复核提醒。',
        })
        if (result(id).isError) return yield* reply('选区未写入。')
        const receipt = result(id).content.find(b => b.type === 'text').text
        const saved = JSON.parse(receipt.slice(receipt.indexOf('{')))
        if (saved.reference !== ref[1] || !saved.before || !saved.after) throw Error('Missing saved edit')
        return yield* reply(revenue ? '已补充“实现”，保留了 200 万元的营收数字。' : '已保存修改。' + saved.after)
      }
      if (sessionId !== this.firstSession) {
        const other = result('wt_language')
        if (!other) return yield* call(tools, 'ask_user_question', 'wt_language', {
          questions: [{ id: 'language', question: '请选择报告语言', options: [{ label: '中文' }, { label: '英文' }] }],
        })
        const answer = JSON.parse(other.content.find(block => block.type === 'text').text)
        if (answer.answers[0].selected[0] !== '中文') throw new Error('Unexpected report language')
        return yield* reply('已收到中文报告的选择。')
      }
      switch (++this.step) {
        case 1:
          return yield* call(tools, 'present', 'wt_docx', {
            files: [{ path: 'workthink-check.docx', description: '本地示例文档' }],
          })
        case 2:
          if (result('wt_docx')?.isError) throw new Error('Test document was not presented')
          return yield* reply('本地测试 · [查看指标说明](http://127.0.0.1:' + port + '/reference)')
        case 3:
          return yield* call(tools, 'ask_user_question', 'wt_period', {
            questions: [{ id: 'period', question: '请选择统计周期', options: [{ label: '按月' }, { label: '按季' }] }],
          })
        case 4: {
          const answer = result('wt_period')
          const data = answer?.content.find(block => block.type === 'text')?.text
          if (answer?.isError || !data || JSON.parse(data).answers[0].selected[0] !== '按月') {
            throw new Error('Unexpected answer to test question')
          }
          return yield* reply('已收到按月统计的选择。')
        }
        case 5: {
          const decision = await ctx.approval.request({
            agent: ctx.agents.get(sessionId), signal, toolName: 'workthink-test',
            reason: '仅测试审批卡片，不执行操作。',
          })
          return yield* reply(decision === 'rejected' ? '已收到拒绝，未执行任何操作。' : '未收到预期决定。')
        }
        case 6:
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '正在等待手动停止' }
          try {
            await delay(30000, undefined, { signal })
          } catch (error) {
            this.cancelled = signal?.aborted === true
            throw error
          }
          throw new Error('Stop was not received')
        default:
          if (!this.cancelled) throw new Error('The local adapter did not receive cancellation')
          return yield* reply('已恢复正常对话。')
      }
    }
  })
}
