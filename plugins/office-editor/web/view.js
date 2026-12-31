// Better Sidebar owns the title and path. Keep one formatting row here.
import { surfaceComponent } from './surface.js'

const zoomLevels = [10, 25, 50, 75, 100, 125, 150, 200, 250, 300]

export function connect(sessionId) {
  let id, tail = Promise.resolve(), closed = false
  async function request(action, data = {}, signal) {
    const { bytes, ...fields } = data
    const header = JSON.stringify({ ...fields, id, sessionId, action })
    const response = await fetch(new URL('./edit', import.meta.url), {
      method: 'POST', headers: { 'Content-Type': bytes ? 'application/octet-stream' : 'application/json', 'X-Workthink-Office': '1' },
      body: bytes ? new Blob([header, '\n', bytes]) : header, signal, keepalive: action === 'close',
    })
    if (!response.ok) {
      const info = await response.json().catch(() => ({}))
      throw Object.assign(new Error(info.message ?? '请检查连接和登录状态。'), { status: response.status })
    }
    if (action === 'download' || action === 'version') return response.blob()
    if (action === 'render') return {
      blob: await response.blob(),
      frame: Number(response.headers.get('X-Office-Frame')),
      top: Number(response.headers.get('X-Office-Top')),
      grid: JSON.parse(response.headers.get('X-Office-Grid') ?? 'null'),
    }
    const result = await response.json()
    if (action === 'open') id = result.id
    return result
  }
  return {
    send(action, data, signal) {
      if (closed) return Promise.reject(new Error('文档已关闭。'))
      const run = tail.then(() => request(action, data, signal))
      tail = run.catch(() => {})
      return run
    },
    close() {
      if (closed) return
      closed = true
      tail.then(() => id && request('close')).catch(() => {})
    },
  }
}

const icons = {
  undo: 'M9 5 3 11l6 6M4 11h10a6 6 0 0 1 6 6v2',
  redo: 'm15 5 6 6-6 6m5-6H10a6 6 0 0 0-6 6v2',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  history: 'M3 5v5h5M4 9a9 9 0 1 1 0 7m8-9v5l3 2',
  bold: 'M6 4h7a4 4 0 1 1 0 8H6zm0 8h8a4 4 0 0 1 0 8H6z',
  italic: 'M10 4h9M5 20h9M14 4l-4 16',
  underline: 'M6 3v8a6 6 0 1 0 12 0V3M4 21h16',
  more: 'M5 12a1 1 0 1 0 0 .1Zm7 0a1 1 0 1 0 0 .1Zm7 0a1 1 0 1 0 0 .1Z',
  down: 'm6 9 6 6 6-6',
  expand: 'm6 6 6 6 6-6M6 12l6 6 6-6',
  compact: 'M3 6h18v12H3zM3 11h18',
  full: 'M3 4h18v6H3zM3 14h18v6H3z',
  hide: 'M3 4h18v16H3zM7 8h10M9 15l3-3 3 3',
  menu: 'M4 6h16M4 12h16M4 18h16',
  find: 'M4 10a6 6 0 1 0 12 0 6 6 0 1 0-12 0m11 5 5 5',
  edit: 'M12 6l3 3m-1-5a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L7 19l-5 1 1-5zM5 3v5M2.5 5.5h5M17 14v6m-3-3h6',
  previous: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  saved: 'm4 12 5 5L20 6',
  close: 'm6 6 12 12m0-12L6 18',
  reload: 'M20 4v6h-6m6-1a8.5 8.5 0 1 0 0 6',
}
const tools = [
  ['undo', '撤销', 'Undo'], ['redo', '重做', 'Redo'],
  ['bold', '加粗', 'Bold'], ['italic', '斜体', 'Italic'], ['underline', '下划线', 'Underline'],
]
const sizes = [9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48].map(n => [n, n])
const alignments = [['左对齐', 'LeftPara'], ['居中', 'CenterPara'], ['右对齐', 'RightPara']]

async function sendEdit(ctx, sessionId, title, review, instruction, draft) {
  const binding = ctx.sessions.binding(sessionId)
  if (!binding) throw new Error('当前会话不可用，请重新打开文档。')
  const quote = '文档选区：“' + review.before + '”\n选区编号 reference=' + review.reference
  const hint = instruction.trim()
  if (!draft) {
    // Send only this instruction. A half-written chat message, attachments
    // and references in the main composer must stay untouched.
    const message = quote.replace(/\r\n?/g, '\n').split('\n').map(line => '> ' + line).join('\n') + '\n\n' + hint
    const outcome = await ctx.conversation.sendSession(binding.session, message, [], 'queue')
    if (outcome.kind !== 'success') throw new Error('发送失败，请检查模型和对话状态。')
    return
  }
  const input = ctx.conversation.input.for(binding.ctx)
  if (!input.actions.insertQuote(quote, { label: '文档选区', title, body: review.before })) {
    throw new Error('无法添加选区，请检查对话草稿。')
  }
  if (hint) input.actions.insertText(hint, input.actions.captureInsertion())
  input.focus()
}

export function controls(React, ctx) {
  const { createElement: h, useEffect, useRef, useState } = React

  function glyph(name) {
    return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: name === 'bold' ? 2.75 : 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: icons[name] }))
  }

  function icon(name, title, click, disabled) {
    return h('button', { type: 'button', key: name, title, 'aria-label': title, disabled, onClick: click }, glyph(name))
  }

  function action(title, click, disabled = false, primary = false) {
    return h('button', { type: 'button', key: title, onClick: click, disabled,
      className: primary ? 'wo-primary' : '' }, title)
  }

  function ToolbarMenu({ name, label, disabled, mode, children }) {
    const [open, toggle] = useState(false)
    const root = useRef()
    const trigger = useRef()
    useEffect(() => {
      if (!open) return
      const close = e => { if (!root.current?.contains(e.target)) toggle(false) }
      document.addEventListener('pointerdown', close, true)
      return () => document.removeEventListener('pointerdown', close, true)
    }, [open])
    function item(icon, text, run, props) {
      return h('button', { type: 'button', key: text, ...props, onClick: () => {
        toggle(false)
        trigger.current.focus({ preventScroll: true })
        run()
      } }, glyph(icon), text)
    }
    return h('div', { className: 'wo-more', ref: root,
      onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) toggle(false) },
      onKeyDown: e => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        toggle(false)
        trigger.current.focus({ preventScroll: true })
      } },
      h('button', { type: 'button', 'aria-label': name, title: mode ? label : name, 'aria-expanded': open,
        'data-tracking': mode?.tracking, disabled, ref: trigger, onClick: () => toggle(!open) },
        mode && name, glyph(mode ? 'down' : 'more')),
      open && !disabled && h('div', { className: 'wo-options', role: 'group', 'aria-label': label }, children(item)))
  }

  function RevisionMenu({ mode, change, disabled }) {
    const { tracking, show } = mode
    return h(ToolbarMenu, { name: tracking ? '修订模式' : '直接编辑', label: '编辑模式', mode, disabled }, item => [
      item('saved', '直接编辑', () => change(false, show), { 'aria-pressed': !tracking }),
      item('saved', '修订模式', () => change(true, !tracking || show), { 'aria-pressed': tracking }),
      item('saved', '显示修订标记', () => change(tracking, !show), { role: 'switch', 'aria-checked': show }),
      h('small', { key: 'hint' }, '切换后保留修改，清除选区和撤销记录。'),
    ])
  }

  function Prompt({ review, send, sessionId, title, warn, dismiss, box, sequence, autoFocus = !!review }) {
    const [prompt, change] = useState('')
    const [busy, setBusy] = useState(false)
    const [sent, setSent] = useState(false)
    async function submit(draft) {
      if (busy || review?.shared || (!draft && !prompt.trim())) return
      setBusy(true)
      let selection = review
      try {
        // Do not lock the document or capture any text on ordinary selection.
        // Only a deliberate send or quote starts the existing grant flow.
        selection ??= (await send('capture'))?.review
        if (!selection) return
        const { reference } = selection
        if (selection.sequence !== sequence) throw new Error('选区已变化，请重新选择后发送。')
        if (!await send('share', { reference })) {
          await send('discard', { reference })
          return
        }
        setSent(!draft)
        await sendEdit(ctx, sessionId, title, selection, prompt, draft)
      } catch (error) {
        if (selection) await send('discard', { reference: selection.reference })
        warn(error)
      } finally {
        setBusy(false)
      }
    }
    async function cancel() {
      if (!review || await send('discard', { reference: review.reference })) dismiss()
    }
    if (review?.shared) return h('div', { className: 'wo-row wo-pending' },
      h('span', { className: 'wo-space', role: 'status' },
        review.running ? '正在改写选区…' : sent ? '已发送，等待处理…' : '请在对话中发送改写要求'),
      action('取消改写', cancel))
    return h('section', { className: 'wo-prompt', 'aria-label': 'AI 编辑',
      onBlur: e => {
        // A captured cell is locked until released. Clicking away dismisses
        // it without requiring a second button next to the confirmation.
        if (review && !busy && !e.currentTarget.contains(e.relatedTarget)) void cancel()
      },
      onKeyDown: e => {
        e.stopPropagation()
        if (busy || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape') void cancel()
      } },
      h('textarea', { ref: box, autoFocus, 'aria-label': '改写要求', rows: 1, maxLength: 1000,
        'aria-keyshortcuts': 'Control+Enter Meta+Enter',
        placeholder: '说说你想怎么修改', value: prompt, disabled: busy,
        onChange: e => change(e.target.value), onKeyDown: e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void submit(e.ctrlKey || e.metaKey)
          }
        } }),
      h('button', { className: 'wo-submit', type: 'button', 'aria-label': '发送改写',
        disabled: busy || !prompt.trim(), onMouseDown: e => e.preventDefault(), onClick: () => submit(false) },
        glyph('saved')))
  }

  return { glyph, icon, action, ToolbarMenu, RevisionMenu, Prompt }
}

export function createEditor(React, ctx) {
  const { createElement: h, useEffect, useRef, useState } = React
  const { glyph, icon, action, ToolbarMenu, RevisionMenu, Prompt } = controls(React, ctx)
  const Surface = surfaceComponent(React)

  function SheetBar({ doc, edit, cellInput, focus, save, onDraft }) {
    const [address, setAddress] = useState(doc.address || 'A1')
    const [value, setValue] = useState(doc.formula ?? '')
    const box = useRef()
    const draft = useRef(false)
    function change(text) {
      draft.current = true
      onDraft(true)
      setValue(text)
    }
    function commit() {
      if (!draft.current) return
      draft.current = false
      onDraft(false)
      edit(value ? { op: 'text', text: value } : { op: 'key', key: 'Delete' })
    }
    useEffect(() => {
      cellInput.current = text => {
        change(text)
        box.current.focus({ preventScroll: true })
      }
      return () => { cellInput.current = null }
    }, [])
    useEffect(() => {
      setAddress(doc.address || 'A1')
    }, [doc.address, doc.part])
    useEffect(() => {
      if (!draft.current) setValue(doc.formula ?? '')
    }, [doc.address, doc.formula, doc.part])
    return h('div', { className: 'wo-row wo-sheet' },
      h('input', { 'aria-label': '定位单元格', value: address, maxLength: 10, onChange: e => setAddress(e.target.value.toUpperCase()),
        onKeyDown: e => { if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          edit({ op: 'command', command: 'GoToCell', address })
          focus()
        } } }),
      h('i', null, 'fx'),
      h('input', { ref: box, 'aria-label': '单元格内容', value, maxLength: 8192, placeholder: '输入值，按回车写入',
        onBlur: commit, onChange: e => change(e.target.value), onKeyDown: e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            draft.current = false
            onDraft(false)
            setValue(doc.formula ?? '')
            focus()
          } else if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault()
            e.stopPropagation()
            commit()
            save()
          } else if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            commit()
            focus()
          }
        } }))
  }

  return function OfficeEditor({ scope: { sessionId }, path, visible }) {
    const [doc, setDoc] = useState()
    const [error, setError] = useState()
    const [saving, setSaving] = useState(false)
    const [switching, setSwitching] = useState(false)
    const [noticeHidden, hideNotice] = useState()
    const [history, showHistory] = useState()
    const [zoom, setZoom] = useState(0)
    const [version, restart] = useState(0)
    const [generation, remount] = useState(0)
    const [dismissed, hidePrompt] = useState()
    const [loading, setLoading] = useState(true)
    const [count, pending] = useState(0)
    const [cellDraft, changeCellDraft] = useState(false)
    const cellInput = useRef()
    const opened = useRef(false)
    const box = useRef()
    const editor = useRef()
    const client = useRef()
    const title = path.split(/[\\/]/).at(-1)
    const focus = () => editor.current?.focus({ preventScroll: true })
    const warn = e => setError(current => current?.status === 410 ? current : e)
    const interrupted = error?.status === 410
    const revisions = doc?.revisions
    const readOnly = revisions?.readOnly
    const locked = Boolean(interrupted || doc?.review || history || readOnly || switching)
    const disabled = locked || saving
    const modeDisabled = disabled || count > 0 || doc?.external
    const dirty = doc?.dirty || cellDraft
    const changed = dirty || count > 0
    const ref = doc?.change?.reference
    useEffect(() => {
      const connection = connect(sessionId)
      client.current = connection
      setError(null)
      setLoading(true)
      showHistory(null)
      changeCellDraft(false)
      setDoc(null)
      connection.send('open', { path }).then(state => {
        if (connection === client.current) {
          opened.current = true
          setDoc(state)
        }
      }).catch(e => { if (connection === client.current) warn(e) })
        .finally(() => { if (connection === client.current) setLoading(false) })
      const hide = e => { if (!e.persisted) connection.close() }
      window.addEventListener('pagehide', hide)
      return () => {
        client.current = null
        window.removeEventListener('pagehide', hide)
        connection.close()
      }
    }, [sessionId, path, version])

    useEffect(() => {
      if (!doc || visible === false || error?.status === 410) return
      const update = () => {
        if (!document.hidden) void send('status')
      }
      update()
      const poll = setInterval(update, doc.review?.shared ? 450 : 5000)
      document.addEventListener('visibilitychange', update)
      return () => {
        clearInterval(poll)
        document.removeEventListener('visibilitychange', update)
      }
    }, [visible, doc?.id, doc?.review?.shared, loading, error?.status === 410])

    useEffect(() => {
      if (!changed) return
      const confirm = e => { e.preventDefault(); e.returnValue = true }
      window.addEventListener('beforeunload', confirm)
      return () => window.removeEventListener('beforeunload', confirm)
    }, [changed])

    async function send(name, fields, signal) {
      const connection = client.current
      if (!connection) return
      try {
        const result = await connection.send(name, fields, signal)
        if (connection !== client.current || signal?.aborted) return
        if (result.format) setDoc(result)
        if (name === 'open' || name === 'save' || name === 'reload' || name === 'restore' || name === 'capture') setError(null)
        return result
      } catch (e) {
        if (connection === client.current && !signal?.aborted) warn(e)
      }
    }
    async function undoChange() {
      if (disabled || changed || !ref) return
      setSaving(true)
      try {
        if (await send('undo-rewrite', { reference: ref })) setError(null)
      } finally { setSaving(false) }
    }
    function edit(event) {
      if (locked) return
      if (event.command === 'Undo' && ref && !changed) return void undoChange()
      pending(n => n + 1)
      send('edit', { event }).finally(() => pending(n => n - 1))
    }
    async function save() {
      if (saving || locked || !changed) return
      setSaving(true)
      try { await send('save') } finally { setSaving(false) }
    }
    async function changeRevisions(tracking, show) {
      if (modeDisabled || (tracking === revisions.tracking && show === revisions.show)) return
      // Reopening the native view releases its selection and the floating prompt.
      if (box.current?.value) {
        box.current.focus({ preventScroll: true })
        return warn(new Error('请先发送或清空选区中的改写要求，再切换修订设置。'))
      }
      setSwitching(true)
      try {
        if (await send('revisions', { tracking, show })) {
          if (tracking) hideNotice(doc.id)
          setError(null)
        }
      } finally { setSwitching(false) }
    }
    async function download() {
      const file = await send('download')
      if (!file) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = title
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    }
    async function loadVersions() {
      if (history) return showHistory(null)
      const result = await send('history')
      if (result) showHistory(result.versions)
    }
    async function reload(id) {
      setSaving(true)
      try {
        if (await send(id ? 'restore' : 'reload', { version: id })) {
          showHistory(null)
          hideNotice(undefined)
          remount(n => n + 1)
        }
      } finally { setSaving(false) }
    }
    const sheet = doc?.format === 'xlsx'
    const word = doc?.format === 'docx'
    const canUndoRewrite = ref && !dirty && !readOnly
    const selection = doc && [doc.id, generation, doc.epoch, doc.sequence].join('/')
    function ask() {
      if (disabled) return
      if (box.current) box.current.focus({ preventScroll: true })
      else void send('capture')
    }
    function format(command, size) {
      focus()
      edit({ op: 'command', command, size })
    }
    function picker(label, options, onChange) {
      return h('select', { 'aria-label': label, value: '', disabled, onChange: e => onChange(e.target.value) },
        h('option', { value: '', disabled: true }, label),
        ...options.map(([name, value]) => h('option', { key: value, value }, name)))
    }
    // A drag or repeated Shift+Arrow can leave intermediate selection
    // responses in flight. Expose only the final, actionable selection.
    const showPrompt = !readOnly && (doc?.review || (!sheet && doc?.selection.length && !count && dismissed !== selection && !disabled))
    const prompt = showPrompt ? h(Prompt, {
      key: selection, review: doc.review, send, sessionId, title, warn, box, sequence: doc.sequence,
      dismiss() { hidePrompt(selection); focus() },
    }) : null
    const panel = history && h('section', { className: 'wo-panel', 'aria-label': '历史版本' },
      h('div', { className: 'wo-row' }, h('strong', null, '历史版本'), h('span', { className: 'wo-space' }),
        icon('close', '关闭历史', () => showHistory(null))),
      h('div', { className: 'wo-sub' }, history.length ? '最多保留 5 份。恢复为草稿后，保存才会更新文件。' : '暂无版本。保存前会自动备份原文件。'),
      ...history.map(entry => h('div', { className: 'wo-row wo-version', key: entry.id },
        entry.kind === 'recovery' ? '未保存草稿' : entry.kind === 'draft' ? '改写前' : '保存前',
        h('span', { className: 'wo-sub' }, new Date(entry.time).toLocaleString('zh-CN', { hour12: false })),
        h('span', { className: 'wo-space' }), action('恢复为草稿', () => reload(entry.id), saving))))
    return h('section', { className: 'wo-editor', 'aria-label': 'Office 原生编辑器',
      'aria-description': title, 'data-format': doc?.format, onKeyDown: e => {
        if ((e.metaKey || e.ctrlKey) && e.key === 's' && doc) {
          e.preventDefault()
          e.stopPropagation()
          void save()
        }
      } },
      error && h('div', { className: 'wo-error', role: 'alert' },
        h('span', null, error.message),
        doc && error.status === 409 && action('重新载入', () => reload(), switching),
        (!doc || error.status === 410) ? action('重新打开', () => restart(n => n + 1))
          : icon('close', '关闭提示', () => setError(null))),
      !error && doc?.external && h('div', { className: 'wo-error', role: 'alert' },
        h('span', null, changed ? '原文件已经变化。重新载入会将当前内容保留为历史草稿。' : '原文件已经变化，可载入最新内容。'),
        action('载入最新内容', () => reload(), saving || switching)),
      !error && doc?.recovery && !doc.external && !locked && h('div', { className: 'wo-row wo-recovery', role: 'status' },
        h('span', { className: 'wo-space' }, '历史版本中有一份未保存的草稿。'),
        action('恢复为草稿', () => reload(doc.recovery), saving)),
      !error && doc?.message && h('div', { className: 'wo-row wo-recovery', role: 'status' },
        h('span', { className: 'wo-space' }, doc.message), icon('close', '关闭提示', () => send('acknowledge'))),
      loading && h('div', { className: 'wo-loading', role: 'status' }, '正在打开 ' + title + '…'),
      doc && !interrupted && h(React.Fragment, null,
        readOnly ? h('div', { className: 'wo-recovery', role: 'status' }, readOnly) :
          revisions?.sourceTracking && !revisions.tracking && noticeHidden !== doc.id &&
          h('div', { className: 'wo-row wo-recovery', role: 'status' },
            h('span', { className: 'wo-space' }, '原文档已开启修订，当前为直接编辑。'),
            action('继续修订', () => changeRevisions(true, true), modeDisabled),
            icon('close', '关闭修订提示', () => hideNotice(doc.id))),
        h('div', { className: 'wo-row wo-tools', role: 'group', 'aria-label': '编辑工具' },
          canUndoRewrite && h('button', { className: 'wo-revert', type: 'button', disabled: disabled || changed || doc.external,
            onClick: undoChange }, glyph('undo'), '撤销改写'),
          h('div', { className: 'wo-row wo-format' },
            ...tools.slice(canUndoRewrite ? 2 : 0).map(([name, label, command]) =>
              icon(name, label, () => format(command), disabled)),
            !sheet && picker('字号', sizes, size => format('FontHeight', Number(size))),
            picker('对齐', alignments, command => format(command)),
            sheet && action('插入行', () => format('InsertRowsBefore'), disabled),
            sheet && action('插入列', () => format('InsertColumnsBefore'), disabled),
            sheet && action('AI 编辑', ask, disabled || !doc.cell),
            doc.format === 'pptx' && action('复制本页', () => format('DuplicatePage'), disabled)),
          h('span', { className: 'wo-space' }),
          word && revisions && !readOnly && h(RevisionMenu, { mode: revisions, change: changeRevisions, disabled: modeDisabled }),
          readOnly ? h('span', { className: 'wo-sub', role: 'status' }, '只读') :
          dirty && !saving && !switching ? action('保存', save, disabled, true) :
            h('span', { className: 'wo-row wo-sub', role: 'status' },
              !saving && !switching && glyph('saved'), saving || switching ? '处理中…' : '已保存'),
          h(ToolbarMenu, { name: '更多', label: '文档操作', disabled: readOnly ? saving : disabled }, item => [
            !readOnly && item('history', '历史版本', loadVersions),
            item('download', readOnly ? '下载原件' : '下载草稿', download),
            item('reload', '重新载入', () => reload()),
          ])),
        sheet && !locked && h(SheetBar, { doc, edit, cellInput, focus, save, onDraft: changeCellDraft }),
        panel,
        h(Surface, { key: generation, doc, client: client.current, zoom, setZoom, locked, editor, edit, save, ask, warn, cellInput,
          prompt }),
        h('div', { className: 'wo-row wo-footer' },
          word ? h('span', null, '共 ' + doc.parts.length + ' 页') :
            h('select', { 'aria-label': sheet ? '工作表' : '幻灯片', value: doc.part, disabled,
              onChange: e => edit({ op: 'part', part: Number(e.target.value) }) },
            ...doc.parts.map((label, i) => h('option', { key: i, value: i }, sheet ? label : '第 ' + (i + 1) + ' 张，共 ' + doc.parts.length + ' 张'))),
          h('span', { className: 'wo-space wo-hint' }, sheet ? '单击单元格后编辑' : word ? null : '双击文本框编辑'),
          h('select', { 'aria-label': '缩放', title: '按住 Ctrl 滚动鼠标滚轮缩放', value: zoom, onChange: e => setZoom(Number(e.target.value)) },
            h('option', { value: 0 }, sheet ? '默认' : '自动缩放'),
            !sheet && h('option', { value: -1 }, '适应宽度'),
            zoom > 0 && !zoomLevels.includes(zoom) && h('option', { value: zoom, hidden: true }, Math.round(zoom) + '%'),
            ...zoomLevels.map(n => h('option', { key: n, value: n }, n + '%'))))))
  }
}
