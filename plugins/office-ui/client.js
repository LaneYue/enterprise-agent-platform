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
      if (document.querySelector('link[data-workthink-office]')) {
        const React = require('react')
        // Durable, turn-local comparisons are produced by the successful
        // edit tool only. Replaying chat history never triggers another edit.
        const changesKey = 'workthink-office-changes'
        const selectionKey = 'workthink-office-selection'
        const active = new Map()
        const listeners = new Set()
        function subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
        function bindChange(reference, handler) {
          active.set(reference, handler)
          for (const update of listeners) update()
          return () => {
            if (active.get(reference) === handler) active.delete(reference)
            for (const update of listeners) update()
          }
        }
        function Change({ change, sessionId, openFile }) {
          const editor = React.useSyncExternalStore(subscribe, () => active.get(change.reference))
          return h('section', { className: 'wo-comparison', 'aria-label': '修改对比' },
            h('div', { className: 'wo-comparison-title' },
              h('strong', null, '修改对比'),
              h('span', { title: change.title }, change.title),
              editor?.sessionId === sessionId && h('button', {
                type: 'button', onClick() { openFile(editor.path); editor.locate() },
              }, '定位修改')),
            h('div', { className: 'wo-pair' },
              h('div', null, h('strong', null, '原文'), h('blockquote', null, change.before)),
              h('div', null, h('strong', null, '修改后'), h('blockquote', null, change.after))),
            h('div', { className: 'wo-explanation' }, h('strong', null, '修改说明'), h('p', null, change.reason)))
        }
        function Selection({ node }) {
          const [expanded, expand] = React.useState(false)
          return h('button', { className: 'wo-quote', type: 'button', title: node.data.text,
            'aria-expanded': expanded, onClick: () => expand(value => !value) },
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' },
          h('path', { d: 'M3 1.5h6L13 5.5v9H3z M9 1.5v4h4 M5.5 8h5 M5.5 11h4' })),
          expanded ? node.data.text : '文档选区')
        }
        put('conversation.user.text.node', Selection, { key: selectionKey, priority: 100 })
        ctx.inject(['uiConversation'], fork => {
          fork.effect(() => fork.uiConversation.userText.register({
            id: selectionKey, order: -20,
            match(text, from) {
              const pattern = /^> 文档选区：“([^\n]*(?:\n> [^\n]*)*?)”\n> 选区编号 reference=[a-f0-9-]{36}\n> 只用 office_edit_selection 修改此选区，完成后保存。$/gm
              pattern.lastIndex = from
              const m = pattern.exec(text)
              if (m) return { id: selectionKey, start: m.index, end: pattern.lastIndex,
                data: { text: m[1].replaceAll('\n> ', '\n') } }
            },
          }), 'workthink: selection quote')
          fork.effect(() => fork.uiConversation.events.register({
            kind: changesKey,
            match(event) {
              if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
              if (event.type === 'tool/result' && event.data.meta?.workthinkOfficeChange &&
                !event.data.message?.isError) return { id: String(event.data.turn), role: 'update' }
              return null
            },
            start: (_, match) => ({ turn: match.event.data.turn, items: [] }),
            update({ state }, { event }) {
              const item = event.data.meta?.workthinkOfficeChange
              if (!item || !['reference', 'title', 'before', 'after', 'reason'].every(key => typeof item[key] === 'string')
                || state.items.some(row => row.reference === item.reference)) return state
              return { ...state, items: [...state.items, item] }
            },
            buildLocationData({ state }, scope, previous) {
              if (scope !== 'turn' || !state?.items.length) return null
              if (previous?.value === state.items) return previous
              return { kind: 'turn', turn: state.turn, key: changesKey, value: state.items }
            },
          }), 'workthink: office comparisons')
        })
        put('conversation.chat.turnTail', ({ turn, sessionId, openFile }) =>
          turn.data.get(changesKey)?.map(change => h(Change, {
            key: change.reference, change, sessionId, openFile,
          })) ?? null, { id: changesKey, order: 40 })
        const Editor = React.lazy(async () => {
          const { createEditor } = await import('/workthink/office/view.js')
          return { default: createEditor(React, ctx, bindChange) }
        })
        ctx.inject(['betterSidebar'], fork => {
          fork.effect(() => fork.betterSidebar.registerFileViewer({
            id: 'workthink:office', title: 'Office 原生编辑',
            priority: 20, exts: ['docx', 'xlsx', 'pptx'], fetchStrategy: 'mediaUrl',
            component: props => h(React.Suspense, { fallback: '正在加载编辑器…' },
              h(Editor, { key: props.scope.sessionId + ':' + props.path, ...props })),
          }), 'workthink: Office file viewer')
        })
      }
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
