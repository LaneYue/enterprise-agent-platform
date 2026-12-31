import React, { useLayoutEffect, useRef, useState } from 'react'

const levels = [10, 25, 50, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500]
const clamp = value => Math.max(10, Math.min(500, Math.round(value)))

export function ViewControls({ api, word, area, viewport, icon, warn }) {
  const [view, setView] = useState({ page: 1, count: 0, percent: 100 })
  const [draft, setDraft] = useState(null)
  const pending = useRef(null)
  const jump = useRef(null)
  const { page, count, percent } = view
  const scale = () => api.commands.getState('zoom').value || 1

  function paper(frame) {
    return (word ? frame.querySelector('[data-docx-pages-host]') : frame.firstElementChild)?.getBoundingClientRect()
  }

  function zoom(value, pointer) {
    const frame = area()
    if (!frame?.clientWidth) return
    const rect = paper(frame)
    if (!rect?.width) return
    viewport.fit = value === 'fit'
    // Leave room for Word's outline button and the paper edge.
    if (viewport.fit) value = Math.floor(100 * scale() * (frame.clientWidth - (word ? 53 : 0)) / rect.width)
    const to = clamp(value) / 100
    const bounds = frame.getBoundingClientRect()
    const x = pointer ? pointer.clientX : bounds.left + frame.clientLeft + frame.clientWidth / 2
    const y = pointer ? pointer.clientY : frame.scrollTop ? bounds.top + frame.clientHeight / 2 : rect.top
    // Wheel events can arrive before the previous zoom has painted. Keep the same document point.
    const position = { to, anchor: pending.current?.anchor ?? {
      x, y, left: (x - rect.left) / rect.width, top: (y - rect.top) / rect.width,
    } }
    pending.current = position
    api.commands.execute('zoom', { scale: to }).then(result => {
      if (!result.ok) throw new Error(result.failure.message)
      viewport.refresh?.()
    }).catch(error => {
      if (pending.current === position) { pending.current = null; warn(error) }
    })
  }

  function step(direction, pointer) {
    const current = Math.round((pending.current?.to ?? scale()) * 100)
    zoom(current + direction * 10, pointer)
  }

  useLayoutEffect(() => {
    const frame = area()
    if (!frame) return
    let next
    function read() {
      next = undefined
      const actual = scale()
      const position = pending.current
      if (position) {
        const rect = paper(frame)
        const { x, y, left, top } = position.anchor
        if (Math.abs(position.to - actual) < .0001) pending.current = null
        if (rect?.width) {
          const center = word ? (frame.scrollWidth - frame.clientWidth) / 2 : 0
          const dx = viewport.fit ? center - frame.scrollLeft : rect.left + left * rect.width - x
          frame.scrollBy(dx, rect.top + top * rect.width - y)
        }
      }
      const percent = clamp(actual * 100)
      const count = word ? api.getTotalPages() : 0
      if (jump.current && (jump.current.top !== frame.scrollTop || jump.current.page > count)) jump.current = null
      const page = jump.current?.page ?? (!word || frame.scrollTop === 0 ? 1 :
        frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 1 ? count : api.getCurrentPage())
      setView(old => old.percent === percent && old.page === page && old.count === count
        ? old : { percent, page, count })
    }
    function schedule() { next ??= requestAnimationFrame(read) }
    function wheel(event) {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return
      event.preventDefault()
      step(-Math.sign(event.deltaY), event)
    }
    viewport.refresh = schedule
    let width = frame.clientWidth
    const resize = new ResizeObserver(() => {
      if (viewport.fit && width !== frame.clientWidth) zoom('fit')
      width = frame.clientWidth
      schedule()
    })
    resize.observe(frame)
    frame.addEventListener('scroll', schedule, { passive: true })
    frame.addEventListener('wheel', wheel, { passive: false })
    schedule()
    return () => {
      viewport.refresh = null
      pending.current = null
      resize.disconnect()
      cancelAnimationFrame(next)
      frame.removeEventListener('scroll', schedule)
      frame.removeEventListener('wheel', wheel)
    }
  }, [api])

  function go(value) {
    setDraft(null)
    const n = Number(value)
    if (!Number.isInteger(n) || n < 1 || n > count) return
    api.scrollToPage(n)
    // Several pages can fit in one viewport. Keep an explicit jump until the user scrolls.
    jump.current = { page: n, top: area().scrollTop }
    viewport.refresh?.()
  }

  return <div className="wo-navigation wo-row">
    {word && <div className="wo-pages wo-row" role="group" aria-label="翻页">
      {icon('previous', '上一页', () => go(page - 1), page <= 1)}
      <input aria-label="页码" title="输入页码，按回车跳转" inputMode="numeric" maxLength={6}
        disabled={!count} value={draft ?? page} style={{ width: Math.max(3, String(count).length + 1) + 'ch' }}
        onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); go(e.target.value); e.target.blur() }
          if (e.key === 'Escape') e.target.blur()
        }}
        onBlur={() => setDraft(null)}/>
      <span>/</span><span aria-label="总页数">{count || '…'}</span>
      {icon('next', '下一页', () => go(page + 1), page >= count)}
    </div>}
    <div className="wo-zoom wo-row" role="group" aria-label="文档缩放">
      {icon('minus', '缩小', () => step(-1), percent <= 10)}
      <select aria-label="缩放" title="缩放比例" value={percent} onChange={e => zoom(e.target.value)}>
        <option value="fit">适应宽度</option>
        {!levels.includes(percent) && <option value={percent}>{percent}%</option>}
        {levels.map(n => <option key={n} value={n}>{n}%</option>)}
      </select>
      {icon('plus', '放大', () => step(1), percent >= 500)}
    </div>
  </div>
}
