// Content order: native page, active selection, input caret. Preserve the
// paper's white background and use the DSH focus color for overlays only.
// Pointer and tile coordinates share one twips-to-CSS-pixel transform.
const navigation = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End',
  'PageUp', 'PageDown', 'Enter', 'Tab', 'Backspace', 'Delete', 'Escape'])
const shortcuts = { a: 'SelectAll', b: 'Bold', i: 'Italic', u: 'Underline', z: 'Undo', y: 'Redo' }

function placeTile(canvas, { x, y, w, h }, scale) {
  Object.assign(canvas.style, { left: x * scale + 'px', top: y * scale + 'px',
    width: w * scale + 'px', height: h * scale + 'px' })
}

// Writer returns transparent gaps on Linux and white gaps on Windows.
// Clear only the incoming band, then clip it to the actual sheets of paper.
function paintTile(canvas, image, top, pages, { x, y, w, h }) {
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, top, image.width, image.height)
  if (pages?.length) {
    const sx = canvas.width / w, sy = canvas.height / h
    ctx.save()
    ctx.beginPath()
    for (const [left, start, width, height] of pages) {
      if (start < y + h && start + height > y) {
        ctx.rect((left - x) * sx, (start - y) * sy, width * sx, height * sy)
      }
    }
    ctx.clip()
  }
  ctx.drawImage(image, 0, top)
  if (pages?.length) ctx.restore()
}

export function surfaceComponent(React) {
  const { createElement: h, useEffect, useLayoutEffect, useRef, useState } = React
  function labels(entries, row, ratio, active) {
    return entries?.slice(1).map(([end, label], index) => {
      const start = entries[index][0]
      if (!label || end <= start) return null
      const offset = start / ratio, length = (end - start) / ratio
      return h('span', {
        key: index, 'data-active': label === active,
        style: row ? { top: offset, height: length } : { left: offset, width: length },
      }, label)
    })
  }
  return function Surface({ doc, client, zoom, setZoom, locked, editor, edit, save, ask, warn, cellInput, prompt, reveal }) {
    const scroller = useRef()
    const surface = useRef()
    const canvas = useRef()
    const popup = useRef()
    const picture = useRef()
    const rows = useRef()
    const columns = useRef()
    const [grid, setGrid] = useState({})
    const drag = useRef()
    const clicks = useRef()
    const composing = useRef(false)
    const [space, size] = useState([0, 0])
    const [painted, paintedOnce] = useState(false)
    const [failed, paintError] = useState(false)
    const [retry, refresh] = useState(0)
    const [width, height] = space
    const sheet = doc.format === 'xlsx'
    const slides = doc.format === 'pptx'
    // Dismissing an overlay must never consume the undo entry. Only a
    // different saved edit or an explicit locate can show it again.
    const [hiddenMark, hideMark] = useState()
    const markId = doc.change && doc.change.reference + '/' + reveal
    const marked = markId && hiddenMark !== markId && doc.change.part === doc.part ? doc.change.rects : []
    // Zoom can move the cursor without an edit. A later click can change
    // the active address without repainting the sheet.
    const cell = grid.cell?.length === 6 && grid.cell[4] === doc.cell?.[4] && grid.cell[5] === doc.cell[5]
      ? grid.cell : doc.cell
    const targets = sheet && cell ? [cell] : doc.selection
    const selected = targets.toSorted((a, b) => a[1] - b[1] || a[0] - b[0])
    const fit = sheet ? 1 / 15 : Math.min((Math.max(width, slides ? 0 : 500) - 16) / doc.width,
      slides ? (height - 16) / doc.height : 1 / 15)
    const scale = zoom > 0 ? zoom / 1500 : Math.max(1 / 150, zoom === -1 ? (width - 16) / doc.width : fit)
    const caret = sheet ? cell : doc.caret
    const bounds = rect => ({
      left: rect[0] * scale, top: rect[1] * scale,
      width: Math.max(1, rect[2] * scale), height: Math.max(2, rect[3] * scale),
    })

    useLayoutEffect(() => {
      const frame = scroller.current
      const observer = new ResizeObserver(() => {
        size([frame.clientWidth, frame.clientHeight])
      })
      observer.observe(frame)
      return () => observer.disconnect()
    }, [])

    useLayoutEffect(() => {
      scroller.current.scrollTo(0, 0)
    }, [doc.part, client])

    useLayoutEffect(() => {
      paintedOnce(false)
      picture.current = null
      setGrid({})
    }, [doc.part, client, doc.epoch])

    const previousScale = useRef(0)
    const wheel = useRef()
    useLayoutEffect(() => {
      const stage = scroller.current.parentElement
      const reduced = matchMedia('(prefers-reduced-motion: reduce)')
      let animation, anchor
      function step() {
        animation = null
        const p = wheel.current
        if (!p) return
        const remaining = p.target - p.zoom
        if (Math.abs(remaining) < 0.25 || reduced.matches) {
          p.zoom = p.target
        } else {
          p.zoom += remaining * 0.45
          animation = requestAnimationFrame(step)
        }
        setZoom(p.zoom)
      }
      function onWheel(e) {
        if (!e.ctrlKey || !e.deltaY) return
        e.preventDefault()
        const scale = previousScale.current
        if (!scale) return
        // One notch is typically 100 CSS pixels or three lines. Keep fractional deltas.
        const delta = e.deltaY * (e.deltaMode === 1 ? 10 / 3 : e.deltaMode === 2 ? 30 : 0.1)
        const start = scale * 1500
        const pending = wheel.current?.target ?? start
        const from = (pending - start) * delta > 0 ? start : pending
        const target = Math.max(10, Math.min(300, from - delta))
        if (target === start) {
          wheel.current = null
          return
        }
        const rect = surface.current.getBoundingClientRect()
        const { clientX, clientY } = e
        // Keep subpixel precision across a burst. Scroll offsets round to CSS pixels.
        const at = (offset, previous) => Math.abs(offset - previous * scale) < 1 ? previous : offset / scale
        anchor = wheel.current = {
          x: at(clientX - rect.left, anchor?.x), y: at(clientY - rect.top, anchor?.y),
          clientX, clientY, zoom: start, target }
        if (!animation) animation = requestAnimationFrame(step)
      }
      stage.addEventListener('wheel', onWheel, { passive: false })
      return () => {
        stage.removeEventListener('wheel', onWheel)
        cancelAnimationFrame(animation)
        wheel.current = null
      }
    }, [client, doc.part, doc.epoch, setZoom])

    useLayoutEffect(() => {
      if (!width || !height) return
      const frame = scroller.current
      const ratio = scale / previousScale.current
      if (previousScale.current && ratio !== 1) {
        const p = wheel.current
        if (p && p.zoom === zoom) {
          // Measure after layout to include centered slides and sheet headers.
          const rect = surface.current.getBoundingClientRect()
          frame.scrollBy(rect.left + p.x * scale - p.clientX, rect.top + p.y * scale - p.clientY)
          if (p.zoom === p.target) wheel.current = null
        } else {
          wheel.current = null
          if (frame.scrollTop > 0) frame.scrollTop = (frame.scrollTop + height / 2) * ratio - height / 2
          if (frame.scrollLeft > 0) frame.scrollLeft = (frame.scrollLeft + width / 2) * ratio - width / 2
        }
        // Keep the last tile visible until the sharp native repaint arrives.
        if (picture.current) placeTile(canvas.current, picture.current, scale)
      }
      previousScale.current = scale
      delete canvas.current.dataset.frame
    }, [width, height, scale])

    // The sheet frame is ready when React has committed its headers and cursor.
    useLayoutEffect(() => {
      if (grid.tile && grid.tile === picture.current) canvas.current.dataset.frame = String(grid.tile.frame)
    }, [grid])

    // Paint a window, not a full document. A fast scroll or revision change
    // supersedes pending images. Never display a late frame over newer text.
    useEffect(() => {
      if (!width || !height) return
      const frame = scroller.current
      const controller = new AbortController()
      let disposed = false, running = false, pending = false, timer
      const draw = async () => {
        if (running || disposed) return
        running = true
        pending = false
        const pad = 64
        const x = Math.max(0, Math.floor((frame.scrollLeft - pad) / scale))
        const y = Math.max(0, Math.floor((frame.scrollTop - pad) / scale))
        const w = Math.min(doc.width - x, Math.ceil((width + 2 * pad) / scale))
        const h = Math.min(doc.height - y, Math.ceil((height + 2 * pad) / scale))
        // At 10% a default row can collapse to a single raster pixel.
        const minRatio = sheet ? Math.max(1, 1 / (75 * scale)) : 1.25
        const ratio = Math.min(Math.max(devicePixelRatio, minRatio), 2, 3000 / (scale * Math.max(w, h)),
          1960 / (scale * Math.sqrt(w * h)))
        const pixelsX = Math.max(1, Math.round(w * scale * ratio))
        const pixelsY = Math.max(1, Math.round(h * scale * ratio))
        try {
          if (w <= 0 || h <= 0) return
          const key = [x, y, w, h, pixelsX, pixelsY, doc.part].join()
          const since = picture.current?.key === key ? picture.current.frame : undefined
          const { blob, top, grid, frame: version } = await client.send('render',
            { x, y, width: w, height: h, pixelsX, pixelsY, since }, controller.signal)
          if (disposed) return
          const image = await createImageBitmap(blob)
          if (!disposed) {
            const target = canvas.current
            // A partial paint keeps the previous canvas and its padded bounds.
            const full = since === undefined || !!grid
            const tile = full ? { key, x, y, w, h, frame: version } : { ...picture.current, frame: version }
            if (full) {
              if (target.width !== image.width) target.width = image.width
              if (target.height !== image.height) target.height = image.height
            }
            if (grid?.scale) {
              tile.w = image.width / grid.scale
              tile.h = image.height / grid.scale
            }
            paintTile(target, image, top, doc.pages, tile)
            picture.current = tile
            if (grid) setGrid({ ...grid, scale: grid.scale ?? pixelsX / w, tile })
            else target.dataset.frame = String(version)
            placeTile(target, tile, scale)
            paintedOnce(true)
            paintError(false)
          }
          image.close()
        } catch (error) {
          if (!disposed) {
            paintError(true)
            warn(error)
          }
        } finally {
          running = false
          if (pending && !disposed) void draw()
        }
      }
      const update = () => {
        if (disposed || !canvas.current) return
        delete canvas.current.dataset.frame
        if (rows.current) rows.current.style.transform = 'translateY(' + (-frame.scrollTop) + 'px)'
        if (columns.current) columns.current.style.transform = 'translateX(' + (-frame.scrollLeft) + 'px)'
        pending = true
        clearTimeout(timer)
        timer = setTimeout(draw, wheel.current ? 100 : 25)
      }
      update()
      frame.addEventListener('scroll', update, { passive: true })
      return () => {
        disposed = true
        controller.abort()
        clearTimeout(timer)
        frame.removeEventListener('scroll', update)
      }
    }, [client, scale, doc.part, doc.frame, doc.epoch, doc.width, doc.height, width, height, retry])

    useLayoutEffect(() => {
      if (!caret || locked || drag.current || document.activeElement !== editor.current) return
      const frame = scroller.current
      const box = bounds(caret)
      const { scrollLeft: left, scrollTop: top } = frame
      if (box.top < top || box.top + box.height > top + height) frame.scrollTop = Math.max(0, box.top - height / 3)
      if (box.left < left || box.left > left + width) frame.scrollLeft = Math.max(0, box.left - width / 3)
    }, [doc.sequence])

    // The menu lives in the viewport, not the document. Never adjust the
    // document's layout just to get a prompt onto a narrow or scrolled page.
    useLayoutEffect(() => {
      const element = popup.current
      const frame = scroller.current
      if (!element || !width || !height) return
      const position = () => {
        const host = frame.parentElement.getBoundingClientRect()
        const area = surface.current.getBoundingClientRect()
        const left = area.left - host.left
        const top = area.top - host.top
        const boxes = selected.map(bounds)
        const anchor = boxes.find(r => top + r.top + r.height > 0 && top + r.top < host.height &&
          left + r.left + r.width > 0 && left + r.left < host.width)
        element.style.visibility = anchor || doc.review || element.contains(document.activeElement) ? 'visible' : 'hidden'
        const x = anchor ? left + anchor.left : 8
        const y = anchor ? top + anchor.top : 8
        const above = y - element.offsetHeight
        const end = boxes.at(-1)
        const afterSelection = end ? top + end.top + end.height : y
        const below = afterSelection + element.offsetHeight <= host.height - 6 ? afterSelection : y + (anchor?.height ?? 0)
        element.style.left = Math.max(6, Math.min(x, host.width - element.offsetWidth - 6)) + 'px'
        element.style.top = Math.max(6, Math.min(above >= 6 ? above : below, host.height - element.offsetHeight - 6)) + 'px'
      }
      position()
      const observer = new ResizeObserver(position)
      observer.observe(element)
      frame.addEventListener('scroll', position, { passive: true })
      return () => { observer.disconnect(); frame.removeEventListener('scroll', position) }
    }, [doc.selection, cell, prompt, width, height, scale])

    useLayoutEffect(() => {
      if (!marked.length) return
      function dismiss(e) {
        if (e.button !== 0 || !e.isPrimary) return
        const paper = surface.current
        if (paper.contains(e.target)) {
          const area = paper.getBoundingClientRect()
          const x = (e.clientX - area.left) / scale
          const y = (e.clientY - area.top) / scale
          if (marked.some(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h)) return
        }
        hideMark(markId)
      }
      document.addEventListener('pointerdown', dismiss, true)
      return () => document.removeEventListener('pointerdown', dismiss, true)
    }, [markId, marked, scale])

    // Locate by the new layout, including when an AI rewrite reflows onto
    // another page. Normal scrolls are never pinned by status polling.
    useLayoutEffect(() => {
      if (!marked.length || !width || !height) return
      const frame = scroller.current
      const first = bounds(marked[0])
      const last = bounds(marked.at(-1))
      if (first.top < frame.scrollTop || last.top + last.height > frame.scrollTop + height || reveal > 0) {
        frame.scrollTop = Math.max(0, first.top - height / 3)
      }
      if (first.left < frame.scrollLeft || first.left + first.width > frame.scrollLeft + width) {
        frame.scrollLeft = Math.max(0, first.left - 32)
      }
    }, [doc.change?.reference, reveal, doc.part, !!width, !!height])

    function point(e, type, count) {
      const rect = surface.current.getBoundingClientRect()
      const x = Math.min(doc.width, Math.max(0, Math.round((e.clientX - rect.left) / scale)))
      const y = Math.min(doc.height, Math.max(0, Math.round((e.clientY - rect.top) / scale)))
      return { op: 'pointer', type, x, y, count, shift: e.shiftKey }
    }
    function down(e) {
      if (locked || failed || !painted || e.button !== 0 || !e.isPrimary) return
      e.preventDefault()
      const prev = clicks.current
      const count = prev && e.timeStamp - prev.t < 420 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 6
        ? prev.count % 3 + 1 : 1
      clicks.current = { count, t: e.timeStamp, x: e.clientX, y: e.clientY }
      surface.current.setPointerCapture(e.pointerId)
      editor.current.focus({ preventScroll: true })
      const start = point(e, 0, count)
      drag.current = { start, time: e.timeStamp }
      edit(start)
    }
    function move(e) {
      const active = drag.current
      if (!active || e.timeStamp - active.time < 65) return
      active.time = e.timeStamp
      edit(point(e, 2, active.start.count))
    }
    function up(e) {
      const active = drag.current
      if (!active) return
      drag.current = null
      const last = point(e, 1, active.start.count)
      if (last.x !== active.start.x || last.y !== active.start.y) edit({ ...last, type: 2 })
      edit(last)
    }

    function keyboard(e) {
      e.stopPropagation()
      if (locked || e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return
      const ctrl = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (ctrl && key === 's') {
        e.preventDefault()
        save()
      } else if (ctrl && Object.hasOwn(shortcuts, key)) {
        e.preventDefault()
        edit({ op: 'command', command: key === 'z' && e.shiftKey ? 'Redo' : shortcuts[key] })
      } else if (ctrl && (key === 'c' || key === 'x')) {
        e.preventDefault()
        client.send('selection').then(async ({ text, sequence }) => {
          if (!text) return
          await navigator.clipboard.writeText(text)
          if (key === 'x') edit({ op: 'cut', sequence })
        }).catch(warn)
      } else if (e.altKey && key === 'd') {
        e.preventDefault()
        ask()
      } else if (navigation.has(e.key)) {
        if (e.key === 'Tab' && !sheet) return
        e.preventDefault()
        edit({ op: 'key', key: e.key, shift: e.shiftKey, ctrl })
      }
    }
    function type(text) {
      if (!text || locked) return
      if (sheet && cellInput.current) cellInput.current(text)
      else edit({ op: 'text', text })
    }
    // Keep the input mounted while the number of selection rectangles changes.
    // This preserves keyboard focus and OS IME composition across reflows.
    const input = h('textarea', {
      key: 'document-input', ref: editor, className: 'wo-input', 'aria-label': sheet ? '表格输入' : slides ? '幻灯片输入' : '文档输入',
      readOnly: locked, spellCheck: false, autoComplete: 'off',
      style: caret && { left: caret[0] * scale, top: caret[1] * scale },
      onKeyDown: keyboard,
      onCompositionStart() { composing.current = true },
      onCompositionEnd(e) {
        composing.current = false
        type(e.data)
        e.target.value = ''
      },
      onInput(e) {
        if (!composing.current && !e.nativeEvent.isComposing) {
          type(e.target.value)
          e.target.value = ''
        }
      },
      onPaste(e) {
        e.preventDefault()
        const text = e.clipboardData.getData('text/plain')
        if (text && !locked) edit({ op: 'text', text })
      },
    })
    const anchor = doc.selection[0]
    return h('div', { className: 'wo-stage', 'data-frame': doc.frame },
      sheet && h('div', { className: 'wo-columns', 'aria-hidden': true },
        h('div', { ref: columns }, labels(grid.columns, false, grid.scale / scale, doc.address?.replace(/\d+/g, '')))),
      sheet && h('div', { className: 'wo-rows', 'aria-hidden': true },
        h('div', { ref: rows }, labels(grid.rows, true, grid.scale / scale, doc.address?.replace(/\D+/g, '')))),
      h('div', { ref: scroller, className: 'wo-scroll' },
        h('div', {
          ref: surface, className: doc.pages?.length ? 'wo-paper wo-paged' : 'wo-paper',
          style: { width: doc.width * scale, height: doc.height * scale,
            marginTop: slides ? Math.max(0, (height - doc.height * scale) / 2) : 0 },
          onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up,
          'data-rendered': painted && !failed ? 'true' : 'false',
        },
        doc.pages?.map((page, i) => h('span', { key: 'page-' + i, className: 'wo-page', 'aria-hidden': true, style: bounds(page) })),
        h('canvas', { ref: canvas, 'aria-label': 'Office 页面', role: 'img', hidden: !painted }),
        ...marked.map((item, i) => h('span', { key: 'change-' + i, 'aria-hidden': true,
          className: 'wo-mark', style: bounds(item) })),
        ...doc.selection.map((item, i) => h('span', { key: i, className: 'wo-highlight', style: bounds(item) })),
        doc.object && h('span', { className: 'wo-object', style: bounds(doc.object) }),
        cell && h('span', { className: 'wo-cell', style: bounds(cell) }),
        !sheet && !anchor && doc.caret && h('span', { className: 'wo-caret', style: bounds(doc.caret) }),
        input)),
      prompt && !drag.current && h('div', { className: 'wo-floating', ref: popup }, prompt),
      !painted && !failed && h('div', { className: 'wo-loading', role: 'status' }, '正在排版…'),
      failed && h('button', { type: 'button', className: 'wo-loading', onClick: () => refresh(retry + 1) }, '重新绘制页面'))
  }
}
