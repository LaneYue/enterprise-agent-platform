/* DSH browser bundle. React comes from the host, so the editor and its draft
 * keep the same identity when the user switches between tasks. */
window.__ModuleLoader__.load({
  id: '@workthink/office-editor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const workspacePath = location.protocol==='https:' &&
      /^(\/w-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})(?:\/|$)/.exec(location.pathname)?.[1]
    const base = workspacePath ? workspacePath + '/' : '/'

    function apply(ctx) {
      function put(name, view, options = {}) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, view))
      }
      // This controls visibility only. Session authority stays in the gateway.
      const managed = workspacePath || /^w-[0-9a-f-]{36}\.localhost$/.test(location.hostname)
      const office = document.querySelector('link[data-workthink-office]')
      if (office) {
        const formats = office.dataset.workthinkOffice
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
          const { createEditor } = await import(base + 'workthink/office/view.js')
          return { default: createEditor(React, ctx, bindChange) }
        })
        ctx.inject(['betterSidebar'], fork => {
          function Viewer(props) {
            const [Fallback, select] = React.useState()
            if (Fallback) return h(Fallback, props)
            const sidebar = fork.betterSidebar
            const superdoc = managed && /\.docx$/i.test(props.path) && sidebar.isViewerEnabled('superdoc:docx') &&
              sidebar.getFileViewers().find(viewer => viewer.id === 'superdoc:docx')?.component
            return h(Editor, { ...props, fallback: superdoc && (() => select(() => superdoc)) })
          }
          fork.effect(() => fork.betterSidebar.registerFileViewer({
            id: 'workthink:office', title: 'Office 原生编辑',
            priority: 20, exts: formats.split(','), fetchStrategy: 'mediaUrl',
            component: props => h(React.Suspense, { fallback: '正在加载编辑器…' },
              h(Viewer, { key: props.scope.sessionId + ':' + props.path, ...props })),
          }), 'workthink: Office file viewer')
        })
      }
    }

    return { inject: ['slots', 'conversation', 'sessions'], apply }
  },
})
