import React, { useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { DocxEditor, defineDocxPlugin } from '@betteroffice/docx-react'
import '@betteroffice/docx-react/styles.css'
import { XlsxEditor, defineXlsxPlugin } from '@betteroffice/xlsx-react'
import { EditorTools, SelectionTools } from './toolbars.jsx'
import { configureFontCdn } from '@betteroffice/fonts'
import { zhCN as wordCN } from '@betteroffice/docx-i18n'
import { zhCN as sheetCN } from '@betteroffice/xlsx-i18n'
import { captureTarget, locateTarget } from './targets.js'
import { ViewControls } from './viewport.jsx'

configureFontCdn({ baseUrl: false, remote: 'off' })

// One editor per Better Sidebar tab. File identity, history and edit grants stay on the server.
export function mount(host, { ctx, sessionId, path, connect, controls, onFlush }) {
  const root = createRoot(host)
  const client = connect(sessionId)
  const { Prompt, ToolbarMenu, icon, glyph } = controls(React, ctx)
  const title = path.split(/[\\/]/).at(-1)
  const word = /\.docx$/i.test(path)
  const format = word ? 'docx' : 'xlsx'
  const box = React.createRef()
  const viewport = { fit: word }
  let layout = 'compact', hidden = false, asking = false
  let initialZoom
  let doc, file, api, context, mode, history, failure, mark, anchor, dismissed, selection
  let writing, poll, timer, deadline, currentSheet, scroll, generation = 0, edit = 0
  let dirty = false, conflict = false, loading = false, disposed = false, restoring = false
  const readonly = () => doc?.revisions?.readOnly
  const warn = error => { failure = error; render() }
  const change = () => !dirty && !conflict && doc?.change
  const editor = () => host.querySelector('.wo-better')
  const scrollArea = () => editor()?.querySelector(word ? '.docx-editor__scroll-container' : '[data-testid="xlsx-scroll"]')

  function Overlay({ context: active, geometry }) {
    const point = useRef()
    const snapshot = active.snapshot
    const range = snapshot.selection?.displayRange
    const selected = word && snapshot.selectionSettled && range && range.from !== range.to
    const key = word ? (selected ? [range.story, range.from, range.to].join(':') : null)
      : JSON.stringify(snapshot.selection?.cells)
    const result = mark && !word ? null : geometry.getAnchorGeometry(mark || { kind: 'selection' })
    const rects = mark && !word ? [geometry.getCellRect(mark)].filter(Boolean) : result?.rects
    const first = rects?.[0]
    useLayoutEffect(() => {
      context = active
      if (loading || doc?.review?.shared) return
      // The Word worker briefly drops displayRange while remapping a selection after zoom.
      if (word && snapshot.selectionSettled && !snapshot.readOnly &&
          (!range || range.layoutId !== snapshot.layout?.id)) return
      if (selection !== key) {
        selection = key
        asking = false
        dismissed = undefined
        if (doc?.review) void discard()
        if (mark && selected) {
          // Ask for the new selection's geometry instead of reusing the highlight coordinates.
          mark = anchor = undefined
          active.setState(s => !s)
          return
        }
      }
      if (mark) return
      if (snapshot.readOnly || !first || (word && !selected)) {
        if (selected && key === anchor?.key && box.current?.value && !snapshot.readOnly) return
        if (anchor && !box.current?.matches(':focus')) { anchor = undefined; render() }
        return
      }
      const node = point.current.getBoundingClientRect()
      const stage = host.querySelector('.wo-stage').getBoundingClientRect()
      const left = Math.max(6, Math.min(stage.width - (word ? 382 : 326), node.left - stage.left))
      const top = node.top - stage.top
      const edge = (scrollArea()?.getBoundingClientRect().top ?? stage.top) - stage.top
      const y = top >= edge + 44 ? top - 42 : top + first.height + 3
      const above = y > stage.height / 2
      if (anchor?.left !== left || anchor?.top !== y || anchor?.key !== key || anchor.above !== above) {
        anchor = { left, top: y, key, above }
        render()
      }
    })
    return <>
      {first && <span ref={point} style={{ position:'absolute', left:first.x, top:first.y, pointerEvents:'none' }}/>}
      {mark && rects?.map((r, i) => <span key={i} className="wo-mark"
        style={{ position:'absolute', pointerEvents:'none', left:r.x, top:r.y, width:r.width, height:r.height }}/>)}
    </>
  }

  const plugins = [(word ? defineDocxPlugin : defineXlsxPlugin)({
    id: 'workthink.selection', createState: () => null,
    onEvent(active, event) {
      context = active
      if (event.type === 'layout-change' || event.type === 'viewport-change') viewport.refresh?.()
    },
    overlay: Overlay,
  })]

  function clearTimers() {
    clearTimeout(timer)
    clearTimeout(deadline)
    deadline = undefined
  }

  function dirtyChange() {
    if (!api || readonly()) return
    dirty = true
    edit++
    mark = undefined
    restoring = false
    if (doc.review) void discard()
    clearTimeout(timer)
    timer = setTimeout(autoSave, 1000)
    deadline ??= setTimeout(autoSave, 6000)
    render()
  }

  function autoSave() {
    clearTimers()
    if (dirty && !restoring) void flush(conflict).catch(warn)
  }

  async function flush(checkpoint = false, force = false) {
    if (writing) await writing
    if (!api || readonly() || (!dirty && !force)) return
    if (restoring && !force && !checkpoint) throw new Error('正在查看历史草稿，请先保存或重新载入文件。')
    if (conflict && !checkpoint) throw new Error('文件已在别处修改，请先核对最新内容。')
    clearTimers()
    const saving = async () => {
      const revision = edit
      const bytes = await api.save()
      const result = await client.send(checkpoint ? 'checkpoint' : 'save',
        { epoch: doc.epoch, tracking: mode === 'suggesting', bytes })
      if (!checkpoint) {
        doc = result
        if (revision === edit) dirty = restoring = false
        failure = undefined
      } else doc.recovery = result.recovery
    }
    writing = saving()
    render()
    try { await writing } catch (error) {
      if (error.status === 409) conflict = true
      warn(error)
      throw error
    } finally { writing = undefined; render() }
  }

  async function discard() {
    const reference = doc.review?.reference
    if (!reference) return
    doc.review = null
    dismissed = selection
    render()
    await client.send('discard', { reference }).catch(warn)
  }

  async function send(action, data) {
    try {
      if (action === 'capture') {
        await flush()
        const selected = await captureTarget(format, api, context.snapshot)
        data = { ...selected, epoch: doc.epoch }
      }
      const result = await client.send(action, data)
      if (result.format) doc = result
      render()
      return result
    } catch (error) { warn(error) }
  }

  async function locate() {
    if (!change()?.target || !context) return
    const token = generation
    const next = await locateTarget(format, api, doc.change.target, context)
    if (generation !== token || dirty) return
    mark = next
    dismissed = selection
    // Ask the editor to repaint the overlay, without touching the document.
    context.setState(s => !s)
    render()
  }

  function ready(value) {
    api = value
    // Opening a file whose first paragraph follows a table would otherwise scroll to its end.
    if (word) api.blur()
    loading = false
    render()
    const token = generation
    requestAnimationFrame(async () => {
      if (token !== generation || disposed) return
      try {
        if (change()?.target) await locate()
        else if (!word && currentSheet && context) {
          const { sheetIndex, cells } = currentSheet
          const info = await api.readCells({ ranges: [] })
          const sheetId = info.sheets?.[sheetIndex]?.sheetId
          if (sheetId && cells) await context.navigation.selectCells({ sheetId, selection: cells }, { expectVersion: info.version })
        }
        if (scroll && !change()?.target) scrollArea()?.scrollTo(scroll)
      } catch (error) { warn(error) }
    })
  }

  function swap(bytes, state, draft = false) {
    if (api) initialZoom = word && viewport.fit ? undefined : api.commands.getState('zoom').value
    const area = scrollArea()
    scroll = area ? { top: area.scrollTop, left: area.scrollLeft } : undefined
    currentSheet = context?.snapshot.selection
    api = context = anchor = selection = dismissed = mark = history = failure = undefined
    asking = false
    generation++
    file = bytes
    doc = state
    mode = doc.revisions?.tracking ? 'suggesting' : 'editing'
    conflict = false
    dirty = restoring = draft
    render()
  }

  async function load(action, data) {
    if (loading) return
    loading = true
    const revision = edit
    try {
      if (writing) await writing
      if (dirty) await flush(true)
      const state = action === 'version' ? doc : await client.send(action, data)
      const result = await client.send(action === 'version' ? action : 'download', data)
      const bytes = new Uint8Array(await result.arrayBuffer())
      if (edit !== revision) {
        conflict = true
        throw new Error('载入期间有新编辑，已保留当前草稿。')
      }
      swap(bytes, state, action === 'version')
    } catch (error) {
      loading = false
      warn(error)
    }
  }
  async function checkStatus() {
    if (disposed || !doc || loading || writing || checking) return
    checking = true
    try {
      const state = await client.send('status')
      if (loading || writing || disposed) return
      if (state.epoch !== doc.epoch || state.external) {
        if (!dirty && !composing && api) await commitInput()
        if (dirty || box.current?.value || composing) {
          if (conflict) return
          conflict = true
          if (dirty) await flush(true)
          render()
        } else {
          await load('reload')
        }
        return
      }
      if (doc.review && !state.review) dismissed = selection
      if (state.message !== doc.message || JSON.stringify(state.review) !== JSON.stringify(doc.review)) {
        doc = state
        render()
      }
    } catch (error) { warn(error) }
    finally { checking = false }
  }

  async function download() {
    try {
      const result = readonly() ? await client.send('download') : new Blob([await api.save()])
      const link = document.createElement('a')
      link.href = URL.createObjectURL(result)
      link.download = title
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    } catch (error) { warn(error) }
  }

  function undo() {
    if (change()) void load('undo-rewrite', { reference: doc.change.reference })
  }

  function dismissMark(event) {
    if (!mark) return
    for (const node of host.querySelectorAll('.wo-mark')) {
      const r = node.getBoundingClientRect()
      if (event.clientX >= r.left && event.clientX <= r.right &&
          event.clientY >= r.top && event.clientY <= r.bottom) return
    }
    mark = undefined
    dismissed = selection
    context?.setState(s => !s)
    render()
  }

  function changeLayout(next) {
    hidden = next === 'hidden'
    if (!hidden) layout = next
    render()
  }

  function keydown(e) {
    if (e.key === 'Escape' && word && anchor && !asking && !doc.review &&
        !host.querySelector('.wo-toolbar [aria-expanded=true],.wo-floating [aria-expanded=true],.wo-floating input')) {
      dismissed = selection
      render()
      return
    }
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return
    if (e.key === 'F1' && api && !readonly()) {
      e.preventDefault()
      e.stopPropagation()
      changeLayout(hidden ? layout : 'hidden')
      return
    }
    if (box.current === e.target) return
    if (e.key.toLowerCase() === 's') {
      e.preventDefault()
      e.stopPropagation()
      void saveRequest()
    } else if (e.key.toLowerCase() === 'z' && change() && !e.target.closest('.wo-navigation')) {
      e.preventDefault()
      e.stopPropagation()
      undo()
    }
  }

  async function versions() {
    history = history ? null : (await send('history'))?.versions
    render()
  }

  function Status() {
    return <>
      {failure && <div role="alert" className="wo-error"><span>{failure.message}</span>
        {!api && <button onClick={() => doc ? load('reload') : open()}>重新打开</button>}
        {icon('close','关闭提示', () => { failure = undefined; render() })}</div>}
      {conflict && <div className="wo-error" role="alert"><span>原文件已经变化。载入前会保留当前草稿。</span>
        <button onClick={() => load('reload')}>载入最新内容</button></div>}
      {doc?.recovery && !readonly() && !conflict && !restoring && !history && <div className="wo-recovery wo-row">
        <span className="wo-space">历史版本中有一份未保存的草稿。</span>
        <button onClick={() => load('version', { version: doc.recovery })}>恢复为草稿</button></div>}
      {doc?.message && <div className="wo-row wo-recovery" role="status"><span className="wo-space">{doc.message}</span>
        {icon('close', '关闭提示', () => send('acknowledge'))}</div>}
      {history && <section className="wo-panel" aria-label="历史版本">
        <div className="wo-row"><strong className="wo-space">历史版本</strong>
          {icon('close','关闭历史',versions)}</div>
        <div className="wo-sub">{history.length ? '最多保留 5 份。恢复为草稿后，保存才会更新文件。' : '暂无版本。'}</div>
        {history.map(item => <div key={item.id} className="wo-row wo-version">
          {item.kind === 'recovery' ? '未保存草稿' : item.kind === 'draft' ? '改写前' : '保存前'}
          <span className="wo-space">{new Date(item.time).toLocaleString('zh-CN',{ hour12:false })}</span>
          <button onClick={() => load('version',{version:item.id})}>恢复为草稿</button></div>)}
      </section>}
    </>
  }

  function SelectedCount() {
    const [count, setCount] = React.useState(0)
    React.useEffect(() => {
      let active = true
      api.readSelectionInfo().then(info => {
        if (active && info?.selectedText) setCount(Array.from(info.selectedText).length)
      }).catch(() => {}) // Counts are optional while the selection is changing.
      return () => { active = false }
    }, [])
    return count > 0 ? <span className="wo-count">已选 {count} 个字</span> : null
  }

  function Footer() {
    const disabled = !api || !!writing || loading
    return <div className="wo-footer wo-row">
      {api && <ViewControls key={generation} api={api} word={word} area={scrollArea}
        viewport={viewport} icon={icon} warn={warn}/>}
      {word && api && selection && !mark && <SelectedCount key={selection}/>}
      {change() && !readonly() && <button className="wo-revert" disabled={disabled} onClick={undo}>
        {glyph('undo')}{doc.change.external ? '撤销外部修改' : '撤销改写'}</button>}
      {!word && !readonly() && <button disabled={disabled || !!doc?.review} onMouseDown={e=>e.preventDefault()}
        onClick={() => send('capture')}>AI 编辑</button>}
      <span className="wo-space"/>
      {readonly() ? <span>只读</span> : <button disabled={disabled || conflict} aria-label="保存" className={dirty?'wo-primary':'wo-row'}
        onClick={saveRequest}>{writing ? '保存中…' : dirty ? '保存' : '已保存'}</button>}
      <ToolbarMenu name="更多" label="文档操作" disabled={disabled}>{item=>[
        !readonly() && item('history','历史版本',versions),
        item('download',readonly()?'下载原件':'下载草稿', download),
        item('reload','重新载入',()=>load('reload')),
      ]}</ToolbarMenu>
    </div>
  }

  function render() {
    if (disposed) return
    const pending = doc?.review
    const show = !readonly() && (pending || word && selection && anchor?.key === selection && dismissed !== selection && !mark)
    const tools = word && !asking && !pending
    const colorMode = document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
    const toolbar = readonly() ? null : <div className="wo-toolbar" data-layout={layout} hidden={hidden}>
      <EditorTools word={word} layout={layout} change={changeLayout} glyph={glyph}/>
    </div>
    const props = { file, fileName:title, initialZoom, plugins, readOnly:!!readonly(), downloadOnSave:false,
      onReady:ready, onDocumentChange:dirtyChange, onError:error => { if (!api) loading = false; warn(error) },
      onSaveRequest:saveRequest }
    root.render(<section className="wo-editor wo-browser" data-format={format} aria-label="Office 编辑器"
      aria-description={title} onKeyDownCapture={keydown}
      onCompositionStart={()=>{composing = true}} onCompositionEnd={()=>{composing = false}}>
      <Status/>
      {readonly() && <div className="wo-row wo-recovery">{readonly()}</div>}
      <div className="wo-stage">
        <div className="wo-better" data-ready={!!api} onPointerDownCapture={e => {
          if (pending && !e.target.closest('.wo-switcher')) void discard()
        }}>
          {file && (word ? <DocxEditor key={generation} {...props} mode={mode} onModeChange={setMode}
            colorMode={colorMode} showFileOpen={false} showHelpMenu={false} showZoomControl={false}
            i18n={wordCN} toolbar={toolbar}/> :
            <XlsxEditor key={generation} {...props} i18n={sheetCN} toolbar={toolbar}/>)}
        </div>
        {hidden && api && !readonly() && <button type="button" className="wo-expand" aria-label="展开工具栏"
          aria-keyshortcuts="Control+F1 Meta+F1" title="展开工具栏 (Ctrl+F1)" onMouseDown={e=>e.preventDefault()} onClick={() => changeLayout(layout)}>{glyph('expand')}</button>}
        {show && <div className="wo-floating" data-above={anchor?.above} style={{ left:anchor?.left ?? 8, top:anchor?.top ?? 6 }}>
          {tools ? <SelectionTools api={api} colorMode={colorMode} glyph={glyph} start={() => { asking = true; render() }}/> :
            <Prompt review={pending} send={send} sessionId={sessionId} title={title} warn={warn} box={box}
              autoFocus sequence={doc.epoch} dismiss={()=>{dismissed=selection;render()}}/>}
        </div>}
      </div>
      {doc && <Footer/>}
    </section>)
  }

  function setMode(value) { mode = value; render() }
  async function saveRequest() {
    try {
      await commitInput()
      // An unchanged export would consume the script undo and could reformat the file.
      await flush(false, restoring || (word && (mode === 'suggesting') !== !!doc?.revisions?.tracking))
    } catch (error) { warn(error) }
    return false
  }
  let checking = false, composing = false
  const open = () => load('open', { path, engine:'better' })
  const confirm = e => {
    if (dirty || writing || box.current?.value) { e.preventDefault(); e.returnValue = true }
  }
  window.addEventListener('beforeunload', confirm)
  document.addEventListener('pointerdown', dismissMark, true)
  const theme = new MutationObserver(render)
  theme.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  async function commitInput() {
    if (word) await api?.flushPendingInput()
    else if (api) await api.version()
  }
  onFlush(async () => {
    try {
      await commitInput()
      await flush()
    } catch (error) { warn(error); throw error }
  })
  render()
  void open()
  poll = setInterval(checkStatus, 800)
  return () => {
    disposed = true
    clearTimers()
    clearInterval(poll)
    theme.disconnect()
    window.removeEventListener('beforeunload', confirm)
    document.removeEventListener('pointerdown', dismissMark, true)
    commitInput().then(() => flush(conflict || restoring)).catch(() => flush(true)).catch(() => {}).finally(() => {
      root.unmount()
      client.close()
    })
  }
}
