import test from 'node:test'
import assert from 'node:assert/strict'
import { createYrsSession, saveYrsDocx } from '@betteroffice/docx/yrs'
import { initWasm, openWorkbook } from '@betteroffice/xlsx'
import { captureTarget, locateTarget } from '../../plugins/office-editor/web/targets.js'
import { checkTarget, replaceTarget } from '../../plugins/office-editor/better-engine.js'
import { inspectWord } from '../../plugins/office-editor/revisions.js'
import { word, revisionWord, workbook, xml } from './fixtures.mjs'

async function openDoc(t, bytes) {
  const doc = await createYrsSession()
  t.after(() => doc.destroy())
  doc.openDocx(bytes, true)
  return doc
}

test('a split draft and repeated text retain the exact selected occurrence across save and reload', async t => {
  const doc = await openDoc(t, word(['前言内容 内容', '内容 内容']))
  const { secondParaId } = doc.splitParagraph({ story: 'body', paraId: 'body:p0', offset: 2 })
  const info = doc.selectionText({ story: 'body', start: { paraId: secondParaId, offset: 3 },
    end: { paraId: secondParaId, offset: 5 } })
  const { version } = doc.readParagraphs({ view: 'accepted' })
  const api = { readSelectionInfo: () => info, readParagraphs: options => doc.readParagraphs(options) }
  const { target, before } = await captureTarget('docx', api, { version, selection: {}, mode: 'editing' })
  const { bytes } = await saveYrsDocx(doc)
  await checkTarget('docx', bytes, target, before)
  const result = await replaceTarget('docx', bytes, target, before, '改写结果')
  const reopened = await openDoc(t, result.bytes)
  const current = reopened.readParagraphs({ view: 'accepted' })
  assert.deepEqual(current.paragraphs.map(p => p.text),
    ['前言', '内容 改写结果', '内容 内容'])
  const navigation = { scrollToParagraph(paragraph, options) {
    assert.deepEqual(paragraph, { story: 'body', paraId: current.paragraphs[1].paraId })
    assert.equal(options.expectVersion, current.version)
    assert.equal(options.focus, false)
    return { ok: true }
  } }
  const anchor = await locateTarget('docx', { readParagraphs: options => reopened.readParagraphs(options) },
    result.target, { navigation })
  assert.equal(anchor.range.start.offset, 3)
  assert.equal(reopened.selectionText(anchor.range).selectedText, '改写结果')
  await assert.rejects(checkTarget('docx', result.bytes, target, before), { status: 409 })
  await assert.rejects(captureTarget('docx', api, { version: 'older', selection: {} }), /变化/)
})

test('Word preserves surrounding text and records tracked edits when joining and splitting paragraphs', async t => {
  const bytes = word(['前原文', '第二段后'])
  const before = '原文\n第二段'
  const target = { story: 'body', index: 0, offset: 1, length: before.length, tracking: true }
  for (const text of ['简写', '新的\n两段', '新的\n三\n段']) {
    const result = await replaceTarget('docx', bytes, target, before, text)
    assert.equal(inspectWord(result.bytes).tracking, true)
    assert.match(xml(result.bytes), /<w:del\b/)
    assert.match(xml(result.bytes), /<w:ins\b/)
    const doc = await openDoc(t, result.bytes)
    assert.equal(doc.readParagraphs({ view: 'accepted' }).paragraphs.map(p => p.text).join('\n'), '前' + text + '后')
  }
  await assert.rejects(checkTarget('docx', revisionWord({ protected: true }), target, before), { status: 403 })
})

test('Excel edits only the selected cell on the chosen worksheet and refuses stale or formula targets', async t => {
  await initWasm()
  const doc = openWorkbook(workbook([['跟进人', 12], ['跟进人', 17]]))
  t.after(() => doc.dispose())
  doc.editCell(0, 2, 1, '=SUM(B1:B2)')
  const bytes = doc.save()
  const version = doc.readCells({ ranges: [] }).version
  const cell = { row: 0, col: 0 }
  const selection = { sheetId: 'sheet:1', sheetIndex: 1, cells: { anchor: cell, focus: cell } }
  const { before, target } = await captureTarget('xlsx', doc, { selection, version })
  const result = await replaceTarget('xlsx', bytes, target, before, '001')
  const reopened = openWorkbook(result.bytes)
  t.after(() => reopened.dispose())
  const read = reopened.readCells({ ranges: [{ sheetId: 'sheet:1', range: { kind: 'a1', a1: 'A1' } }] })
  assert.deepEqual(read.ranges[0].cells[0][0].value, { kind: 'text', value: '001' })
  assert.equal(reopened.cell(0, 0, 0).input, '跟进人')
  await assert.rejects(checkTarget('xlsx', bytes, { sheetIndex: 0, row: 2, col: 1 }, '29'), { status: 409 })
  await assert.rejects(replaceTarget('xlsx', bytes, target, before, '=1+1'), { status: 422 })
  selection.cells.focus = { row: 1, col: 0 }
  await assert.rejects(captureTarget('xlsx', doc, { selection, version }), /单个/)
})
