import { createYrsSession, saveYrsDocx, textRangeToRaw } from '@betteroffice/docx/yrs'
import { initWasm, openWorkbook } from '@betteroffice/xlsx'
import { check, OfficeError } from './files.js'
import { validReplacement } from './ai.js'
import { inspectWord, prepareWord } from './revisions.js'
import { cellTarget, cellText, wordRange } from './web/targets.js'

const stale = '选区或内容已变化，请重新选择。'
const unsupported = '无法安全改写此选区，请换一段文字或一个单元格。'
const index = value => Number.isSafeInteger(value) && value >= 0

function replaceParagraphs(doc, read, range, target, before, text) {
  const lines = before.split('\n')
  const replacement = text.split('\n')
  const suggest = target.tracking ? { author: 'WorkThink', date: new Date().toISOString() } : undefined
  // Keep paragraph styles and validate the old text at each exact offset.
  if (lines.length === replacement.length) {
    const steps = lines.flatMap((previous, i) => {
      if (previous === replacement[i]) return []
      const { paraId } = read.paragraphs[target.index + i]
      const offset = i ? 0 : target.offset
      const start = { paraId, offset }
      const end = { paraId, offset: offset + previous.length }
      return [{ op: 'replaceText', target: { kind: 'range', ...range, start, end },
        text: replacement[i], expect: { text: previous }, suggest }]
    })
    const result = doc.applyEdits({ expectVersion: read.version, source: 'agent', steps })
    check(result.ok && result.applied, 422, unsupported)
    return
  }

  // Joining paragraphs uses raw offsets. Never join across a hidden revision or table.
  const { story } = target
  const spans = doc.paragraphSpans(story)
  check(lines.every((_, i) => spans[target.index + i]?.length === read.paragraphs[target.index + i].text.length),
    422, unsupported)
  const raw = textRangeToRaw(doc.storySegments(story), range)
  check(raw.ok, 409, stale)
  const author = suggest && { name: suggest.author, date: suggest.date }
  const receipt = doc.replaceRange({ story, ...raw.range }, replacement[0], author)
  let cursor = { story, ...receipt.range.end }
  for (const line of replacement.slice(1)) {
    const { secondParaId } = doc.splitParagraph(cursor, author)
    cursor = { story, paraId: secondParaId, offset: 0 }
    if (line) cursor = { story, ...doc.insertText(cursor, line, author).range.end }
  }
}

async function word(bytes, target, before, text) {
  const { story, tracking, length, offset } = target
  check(typeof story === 'string' && story.length > 0 && story.length <= 256 && index(target.index) &&
    index(offset) && length === before.length && typeof tracking === 'boolean')
  check(!before.includes('\ufffc'), 422, unsupported)
  const state = inspectWord(bytes)
  check(!state.readOnly, 403, state.readOnly)
  const doc = await createYrsSession()
  try {
    doc.openDocx(bytes, true)
    const read = doc.readParagraphs({ story, view: 'accepted' })
    const range = read.ok && wordRange(read.paragraphs, target)
    check(range, 409, stale)
    const lines = before.split('\n')
    check(range.end.paraId === read.paragraphs[target.index + lines.length - 1]?.paraId && lines.every((line, i) => {
      const value = read.paragraphs[target.index + i]?.text
      return value?.slice(i ? 0 : offset, i === lines.length - 1 ? range.end.offset : undefined) === line
    }), 409, stale)
    if (text === undefined) return
    replaceParagraphs(doc, read, range, target, before, text)
    const saved = await saveYrsDocx(doc)
    const result = prepareWord(saved.bytes, { tracking, show: true })
    check(!result.revisions.readOnly, 422, unsupported)
    return { bytes: Buffer.from(result.bytes), target: { ...target, length: text.length } }
  } finally {
    doc.destroy()
  }
}

async function sheet(bytes, target, before, text) {
  const { sheetIndex, row, col } = target
  check(index(sheetIndex) && index(row) && row < 1048576 && index(col) && col < 16384)
  await initWasm()
  const doc = openWorkbook(bytes)
  try {
    const sheetId = doc.sheetInfo().sheetIds[sheetIndex]
    check(sheetId, 409, stale)
    const cell = cellTarget(sheetId, target)
    const read = doc.readCells({ ranges: [cell] })
    check(read.ok && cellText(read) === before && !/[\r\n\t]/.test(before), 409, stale)
    if (text === undefined) return
    // Write a typed value so text cannot become a formula, number or date.
    const result = doc.applyEdits({ expectVersion: read.version, source: 'agent', steps: [
      { op: 'setCellValues', target: cell, values: [[{ kind: 'text', value: text }]] },
    ] })
    check(result.ok && result.applied, 422, unsupported)
    return { bytes: Buffer.from(doc.save()), target }
  } finally {
    doc.dispose()
  }
}

async function processTarget(format, bytes, target, before, text) {
  check(format === 'docx' || format === 'xlsx')
  check(target && typeof before === 'string' && before.trim() && before.length <= 12000)
  try {
    return await (format === 'docx' ? word : sheet)(bytes, target, before, text)
  } catch (error) {
    if (error instanceof OfficeError) throw error
    throw new OfficeError(422, unsupported)
  }
}

export function checkTarget(format, bytes, target, before) {
  check(before?.length <= 6000, 422, '请选中 1 至 6000 个字符。')
  return processTarget(format, bytes, target, before)
}

export async function replaceTarget(format, bytes, target, before, text) {
  const replacement = validReplacement(text, format).replace(/\r\n?/g, '\n')
  const result = await processTarget(format, bytes, target, before, replacement)
  await processTarget(format, result.bytes, result.target, replacement)
  return result
}
