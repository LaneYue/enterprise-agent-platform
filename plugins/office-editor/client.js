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
      // This controls visibility only. Session authority stays in the gateway.
      const office = document.querySelector('link[data-workthink-office]')
      if (office) {
        const formats = office.dataset.workthinkOffice
        const selectionKey = 'workthink-office-selection'
        function Selection({ node }) {
          const [expanded, expand] = React.useState(false)
          return h('button', { className: 'wo-quote', type: 'button', title: node.data.text,
            'aria-expanded': expanded, onClick: () => expand(value => !value) },
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' },
          h('path', { d: 'M3 1.5h6L13 5.5v9H3z M9 1.5v4h4 M5.5 8h5 M5.5 11h4' })),
          expanded ? node.data.text : '文档选区')
        }
        const slot = 'conversation.user.text.node'
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: selectionKey, priority: 100 }, Selection))
        ctx.inject(['uiConversation'], fork => {
          fork.effect(() => fork.uiConversation.userText.register({
            id: selectionKey, order: -20,
            match(text, from) {
              const pattern = /^> 文档选区：“([^\n]*(?:\n> [^\n]*)*?)”\n> 选区编号 reference=[a-f0-9-]{36}(?:\n> 只用 office_edit_selection 修改此选区，完成后保存。)?$/gm
              pattern.lastIndex = from
              const m = pattern.exec(text)
              if (m) return { id: selectionKey, start: m.index, end: pattern.lastIndex,
                data: { text: m[1].replaceAll('\n> ', '\n') } }
            },
          }), 'workthink: selection quote')
        })
        const dir = base + 'workthink/office/'
        const Editor = React.lazy(async () => {
          const { createEditor } = await import(dir + 'view.js')
          return { default: createEditor(React, ctx) }
        })
        const drafts = new Map()
        function BrowserEditor({ scope: { sessionId }, path }) {
          const host = React.useRef()
          const [error, fail] = React.useState()
          React.useEffect(() => {
            let cancelled = false, dispose
            const key = { sessionId, path }
            Promise.all([import(dir + 'better/index.js'), import(dir + 'view.js')]).then(([module, view]) => {
              if (!cancelled) dispose = module.mount(host.current, { ctx, path, sessionId,
                connect: view.connect, controls: view.controls, onFlush: fn => drafts.set(key, fn) })
            }).catch(() => { if (!cancelled) fail('编辑器加载失败，请重新打开文件。') })
            return () => { cancelled = true; drafts.delete(key); dispose?.() }
          }, [sessionId, path])
          return h('div', { ref: host, className: 'wo-host' }, error)
        }
        ctx.inject(['betterSidebar'], fork => {
          // DSH's composer keeps its draft and attachments when admission rejects.
          fork.effect(() => {
            const conversation = ctx.conversation
            const original = conversation.sendSession
            conversation.sendSession = async function (session, ...args) {
              for (const [key, flush] of drafts) if (key.sessionId === session.sessionId) await flush()
              return original.call(this, session, ...args)
            }
            return () => { conversation.sendSession = original }
          }, 'workthink: save open documents before sending')
          fork.effect(() => fork.betterSidebar.registerFileViewer({
            id: 'workthink:office', title: 'Office 原生编辑',
            priority: 20, exts: formats.split(','), fetchStrategy: 'mediaUrl',
            component: props => h(React.Suspense, { fallback: '正在加载编辑器…' },
              h(/\.(docx|xlsx)$/i.test(props.path) ? BrowserEditor : Editor,
                { key: props.scope.sessionId + ':' + props.path, ...props })),
          }), 'workthink: Office file viewer')
        })
      }
    }

    return { inject: ['slots', 'conversation', 'sessions'], apply }
  },
})
