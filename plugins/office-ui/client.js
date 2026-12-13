/* DSH browser bundle. React comes from the host, so the editor and its draft
 * keep the same identity when the user switches between tasks. */
window.__ModuleLoader__.load({
  id: '@workthink/office-ui',
  factory(require) {
    const { createElement: h } = require('react')
    const starters = [
      ['分析数据', '请分析这份表格，先核对列名和统计口径，再比较主要指标的变化，列出依据并生成汇总表。'],
      ['整理表格', '请检查重复行、缺失值和格式不一致的地方，先告诉我每项会影响多少行。确认后另存一份清洗结果，保留原表。'],
      ['撰写文档', '请根据我提供的材料起草一份 Word 文档。先确认读者和用途，列出提纲，再按反馈完善正文。'],
    ]

    function Mark({ size }) {
      return h('svg', {
        viewBox: '0 0 32 32', width: size, height: size, fill: 'none',
        'aria-hidden': 'true', 'data-workthink-mark': '',
      }, h('path', {
        d: 'M3.5 7.5 10 24 16 12 22 24 28.5 7.5',
        stroke: 'currentColor', strokeWidth: 4.4, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }
    function Name() {
      return h('span', { 'data-workthink-name': '' }, 'workthink')
    }
    function Suggestions({ context, sessionId, inputActions, useInput }) {
      const available = useInput(input => input.phase === 'plain' && input.draft.length === 0)
      if (!available) return null
      return h('div', { 'data-workthink-starters': '', role: 'group', 'aria-label': '办公示例' },
        ...starters.map(([name, prompt]) => h('button', {
          key: name, type: 'button', title: prompt,
          // Insert at the captured revision. Never submit, clear attachments,
          // or replace edits made while a suggestion was being selected.
          onClick() {
            const binding = context.sessions.binding(sessionId)
            if (!binding) return
            const input = context.conversation.input.for(binding.ctx)
            if (inputActions.insertText(prompt, inputActions.captureInsertion())) input.focus()
          },
        }, name)))
    }

    function apply(ctx) {
      function put(name, view, options = {}) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, view))
      }
      put('sidebar.brand.mark', Mark)
      put('sidebar.brand.name', Name)
      put('conversation.hero.brand.mark', Mark)
      put('conversation.input.dock', props => h(Suggestions, { ...props, context: ctx }),
        { id: 'workthink.starters', order: 100 })
    }

    return { inject: ['slots', 'conversation', 'sessions'], apply }
  },
  meta: () => ({
    stylesheets: {
      'workthink.css': {
        text: () => `
          [data-workthink-name] {
            display: inline-block; font: 650 19px/24px "Segoe UI", system-ui, sans-serif;
            letter-spacing: -.04em; white-space: nowrap;
          }
          [data-workthink-starters] {display: none}
          [data-content-phase="hero"]:not([data-conversation-variant="embedded"]) [data-workthink-starters] {
            display: flex; align-items: center; justify-content: center; flex-wrap: wrap;
            gap: 8px; order: 10; padding: 8px 12px 0;
          }
          [data-workthink-starters] button {
            min-height: 34px; padding: 5px 14px; border-radius: 20px; cursor: pointer;
            color: var(--dsw-alias-label-secondary); background: transparent;
            border: 1px solid var(--dsw-alias-border-l2); font: inherit; font-size: 13px;
          }
          [data-workthink-starters] button:hover {
            color: var(--dsw-alias-label-primary); background: color-mix(in srgb, currentColor 5%, transparent);
          }
          [data-workthink-starters] button:focus-visible {outline: 2px solid currentColor; outline-offset: 2px}
          @media (max-width: 480px) {
            [data-workthink-starters] button {min-height: 40px; padding: 6px 10px}
          }
        `,
      },
    },
  }),
})
