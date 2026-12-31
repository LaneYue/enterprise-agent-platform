const stale = '选区或内容已变化，请重新选择。'
const singleCell = '请选择单个非空、非公式单元格。'

// Paragraph ids belong to a live session and can change on export. Persist the
// paragraph ordinal and UTF-16 offsets, then resolve against each new session.
export function wordRange(paragraphs, { story, index, offset, length }) {
  const first = paragraphs[index]
  if (!first || offset > first.text.length) return
  let end = offset + length
  let last = first
  while (end > last.text.length) {
    end -= last.text.length + 1
    last = paragraphs[++index]
    if (!last) return
  }
  return { story, view: 'accepted', start: { paraId: first.paraId, offset }, end: { paraId: last.paraId, offset: end } }
}

export function cellTarget(sheetId, { row, col }) {
  return { sheetId, range: { kind: 'rowCol', start: { row, col }, end: { row, col } } }
}

export function cellText(read) {
  const cell = read.ranges?.[0].cells[0][0]
  if (cell?.formula !== null) return
  return cell.value.kind === 'text' ? cell.value.value : cell.displayText
}

export async function captureTarget(format, api, snapshot) {
  const { selection, version } = snapshot
  if (format === 'xlsx') {
    if (!selection?.cells || selection.chartId) throw new Error(singleCell)
    const { anchor, focus, range } = selection.cells
    if (anchor.row !== focus.row || anchor.col !== focus.col ||
        (range && (range.top !== range.bottom || range.left !== range.right))) throw new Error(singleCell)
    const target = { sheetIndex: selection.sheetIndex, row: anchor.row, col: anchor.col }
    const read = await api.readCells({ ranges: [cellTarget(selection.sheetId, target)] })
    if (!read.ok || read.version !== version || read.sheets[target.sheetIndex]?.sheetId !== selection.sheetId) throw new Error(stale)
    const before = cellText(read)
    if (!before?.trim() || /[\r\n\t]/.test(before)) throw new Error(singleCell)
    return { before, target }
  }

  const info = await api.readSelectionInfo()
  if (!info?.paraId || !info.selectedText.trim()) throw new Error('请在同一正文或表格单元格内选中文字。')
  const story = info.paraId.match(/^(.+:r\d+c\d+):p\d+$/)?.[1] ?? selection.displayRange?.story ?? 'body'
  const read = await api.readParagraphs({ story, view: 'accepted' })
  const index = read.ok ? read.paragraphs.findIndex(p => p.paraId === info.paraId) : -1
  if (index < 0 || read.version !== version || read.paragraphs[index].text !== info.paragraphText) throw new Error(stale)
  const before = info.selectedText
  return { before, target: { story, index, offset: info.before.length, length: before.length, tracking: snapshot.mode === 'suggesting' } }
}

export async function locateTarget(format, api, target, context) {
  if (format === 'xlsx') {
    const read = await api.readCells({ ranges: [] })
    const sheetId = read.sheets?.[target.sheetIndex]?.sheetId
    const cell = { row: target.row, col: target.col }
    if (!sheetId || !(await context.navigation.selectCells({ sheetId, selection: { anchor: cell, focus: cell } },
      { expectVersion: read.version })).ok) throw new Error(stale)
    return { sheetId, ...cell }
  }
  const read = await api.readParagraphs({ story: target.story, view: 'accepted' })
  const range = read.ok && wordRange(read.paragraphs, target)
  if (!range) throw new Error(stale)
  // scrollToRange also selects the text, which opens the rewrite prompt when the mark clears.
  const result = await context.navigation.scrollToParagraph(
    { story: range.story, paraId: range.start.paraId }, { expectVersion: read.version, block: 'center', focus: false })
  if (!result.ok) throw new Error(stale)
  return { kind: 'range', version: read.version, range }
}
