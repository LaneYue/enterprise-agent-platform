import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { discoverRuntime } from '@deepseek-ai/libreoffice-kit'
import { openDocument } from '@deepseek-ai/libreoffice-kit/editor'
import { EditorService } from '../../plugins/office-ui/editor/service.js'
import { word, revisionWord, workbook, gridWorkbook, slides, xml } from './fixtures.mjs'

const runtime = await discoverRuntime()
const skip = runtime.nativePreview ? false : 'Host lacks a native Office editing engine'
const signal = new AbortController().signal
const alice = { username: 'alice' }, bob = { username: 'bob' }
const command = command => ({ op: 'command', command })
const pointer = (type, x, y, count = 1) => ({ op: 'pointer', type, x, y, count })
const text = text => ({ op: 'text', text })
const code = status => error => error.status === status
const userMessage = (api, name, reference) => api.observe(name, { type: 'user/message',
  data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'reference=' + reference }] } })
const elapsed = start => Math.round(performance.now() - start)

async function fixture(t, book = workbook()) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'workthink-native-'))
  for (const user of [alice, bob]) {
    user.personalRoot = join(home, user.username)
    await mkdir(user.personalRoot)
    await writeFile(join(user.personalRoot, 'test.docx'), word())
  }
  await writeFile(join(bob.personalRoot, 'test.xlsx'), book)
  await writeFile(join(alice.personalRoot, 'test.pptx'), slides())
  const byId = new Map([['a', alice], ['b', bob]])
  const ctx = {
    officeKit: { openDocument },
    sessions: { get: id => ({ header: { cwd: byId.get(id).personalRoot } }) },
    sandboxPolicy: { resolve: ({ session }) => ({ mode: 'workspace-write', workspaceRoot: session.header.cwd }) },
    dshLoginOwnership: { lookup: id => byId.get(id)?.username },
  }
  const api = new EditorService(ctx, home)
  t.after(async () => {
    await api.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const session = (who, data) => api.request(who, { sessionId: who === alice ? 'a' : 'b', ...data }, signal)
  async function open(who, format = 'docx') {
    const { id } = await session(who, { action: 'open', path: 'test.' + format })
    const run = (action, extra) => session(who, { id, action, ...extra })
    const edit = event => run('edit', { event })
    const click = async (x, y, count = 1) => {
      await edit(pointer(0, x, y, count))
      return edit(pointer(1, x, y, count))
    }
    return { id, run, edit, click }
  }
  return { open, session, api }
}

test('three simultaneous Office sessions isolate edits, render and export on CPU', { skip }, async t => {
  const { open, session, api } = await fixture(t)
  const start = performance.now()
  const [doc, grid, deck] = await Promise.all([open(alice), open(bob, 'xlsx'), open(alice, 'pptx')])
  const pids = [...api.records.values()].map(r => r.view.doc.processId)
  assert.equal(new Set(pids).size, 3)
  t.diagnostic('3 native processes ready in ' + elapsed(start) + ' ms')
  const render = performance.now()
  await Promise.all([doc, grid, deck].map(async view => {
    const { png } = await view.run('render', { x: 0, y: 0, width: 12000, height: 9600, pixelsX: 800, pixelsY: 640 })
    assert.equal(png.toString('ascii', 1, 4), 'PNG')
  }))
  t.diagnostic('3 first 800x640 PNGs in ' + elapsed(render) + ' ms')
  await assert.rejects(session(bob, { action: 'status', id: doc.id }), code(403))
  await assert.rejects(session(bob, { action: 'save', sessionId: 'a', id: doc.id }), code(403))
  await assert.rejects(session(bob, { action: 'open', path: join(alice.personalRoot, 'test.docx') }), code(403))
  await doc.edit(command('GoToStartOfDoc'))
  await doc.edit({ op: 'key', key: 'End', shift: true })
  const { review } = await doc.run('capture')
  assert.equal(review.before, '月度经营简报')
  await assert.rejects(doc.run('revisions', { tracking: true, show: true }), code(409))
  await assert.rejects(grid.run('revisions', { tracking: true, show: true }), code(400))
  await doc.run('share', review)
  userMessage(api, 'a', review.reference)
  await assert.rejects(api.rewrite('b', review.reference, '非法建议', '测试', signal), code(409))
  const change = await api.rewrite('a', review.reference, '销售周报', '聚焦销售主题', signal)
  assert.equal(change.before, '月度经营简报')
  assert.equal(change.after, '销售周报')
  const committed = await doc.run('status')
  assert.equal(committed.dirty, false)
  assert.equal(committed.review, null)
  assert.ok(committed.change.rects.length)
  assert.match(xml(await readFile(join(alice.personalRoot, 'test.docx'))), /销售周报/)
  await assert.rejects(api.rewrite('a', review.reference, '不能重复写', '测试', signal), code(409))
  await grid.click(3000, 420)
  assert.equal((await grid.run('selection')).text.trim(), '210')
  await grid.edit(text('345'))
  await grid.edit({ op: 'part', part: 1 })
  await grid.edit({ op: 'command', command: 'GoToCell', address: 'A1' })
  await grid.edit(text('业务负责人'))
  await deck.edit({ op: 'part', part: 1 })
  await deck.click(2150, 1960)
  await deck.click(2150, 1960, 2)
  assert.ok((await deck.run('selection')).text.length > 0)
  await deck.edit(text('汇总'))
  const save = performance.now()
  const saved = await Promise.all([doc, grid, deck].map(view => view.run('save')))
  assert.ok(saved.every(state => !state.dirty))
  t.diagnostic('3 exports and versioned writes in ' + elapsed(save) + ' ms')
  const body = xml(await readFile(join(alice.personalRoot, 'test.docx')))
  assert.match(body, /销售周报/)
  assert.match(body, /下月继续跟进/)
  assert.doesNotMatch(xml(await readFile(join(bob.personalRoot, 'test.docx'))), /销售周报/)
  const xlsx = await readFile(join(bob.personalRoot, 'test.xlsx'))
  assert.match(xml(xlsx, 'xl/worksheets/sheet1.xml'), /345/)
  assert.match(xml(xlsx, 'xl/sharedStrings.xml'), /业务负责人/)
  assert.match(xml(await readFile(join(alice.personalRoot, 'test.pptx')), 'ppt/slides/slide2.xml'), /汇总/)
  await Promise.all([doc, grid, deck].map(view => view.run('close')))
  assert.equal(api.records.size, 0)
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('Calc at 82% zoom and 1.5 DPR paints, selects and saves the same cell after scrolling', { skip }, async t => {
  const { open } = await fixture(t, gridWorkbook())
  const sheet = await open(bob, 'xlsx')
  const go = address => sheet.edit({ ...command('GoToCell'), address })
  await go('F47')
  // A 761 × 597 viewport scrolled to (120, 478) used to paint F47 over the F49 hit target.
  const area = { x: 1024, y: 7573, width: 16263, height: 13263, pixelsX: 1334, pixelsY: 1088 }
  const { png, grid } = await sheet.run('render', area)
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const xs = [], ys = []
  for (let i = 0; i < data.length; i += 3) {
    if (data[i] < 190 || data[i + 1] > 70 || data[i + 2] > 70) continue
    xs.push(i / 3 % info.width)
    ys.push(Math.floor(i / 3 / info.width))
  }
  assert.ok(xs.length, 'missing red F47 fill')
  const center = pixels => (Math.min(...pixels) + Math.max(...pixels)) / 2
  const x = Math.round(area.x + center(xs) / grid.scale)
  const y = Math.round(area.y + center(ys) / grid.scale)
  const selected = await sheet.click(x, y)
  assert.equal(selected.address, 'F47')
  assert.deepEqual(selected.cell, grid.cell)
  for (const [headers, label, point, axis] of [[grid.columns, 'F', x, 0], [grid.rows, '47', y, 1]]) {
    const cellCenter = grid.cell[axis] + grid.cell[axis + 2] / 2
    assert.ok(Math.abs(cellCenter - point) * grid.scale < 2, 'cell cursor must match the painted fill')
    const i = headers.findIndex(([, name]) => name === label)
    assert.ok(i > 0 && Math.abs((headers[i - 1][0] + headers[i][0]) / 2 - point * grid.scale) < 2, 'header ' + label)
  }
  await sheet.edit(text('CHECKED'))
  await sheet.run('save')
  await sheet.run('reload')
  for (const address of ['F46', 'E47', 'F47', 'G47', 'F48', 'F49']) {
    assert.equal((await go(address)).formula, address === 'F47' ? 'CHECKED' : address)
  }
})

test('Word revision controls preserve earlier changes and track only edits made while enabled', { skip }, async t => {
  const { open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const source = revisionWord()
  await writeFile(file, source)
  const doc = await open(alice)
  const mode = (tracking, show) => doc.run('revisions', { tracking, show })
  const paint = async () => (await doc.run('render', {
    x: 0, y: 0, width: 10800, height: 6000, pixelsX: 720, pixelsY: 400,
  })).png
  const title = async (before, after) => {
    await doc.edit(command('GoToStartOfDoc'))
    await doc.edit({ op: 'key', key: 'End', shift: true })
    assert.equal((await doc.run('selection')).text, before)
    await doc.edit(text(after))
  }
  const changes = body => [...body.matchAll(/<w:(ins|del)\b[^>]*>([\s\S]*?)<\/w:\1>/g)]
    .map(([, kind, runs]) => kind + ':' + runs.replace(/<[^>]*>/g, '')).sort()
  const initial = (await doc.run('status')).revisions
  assert.deepEqual([initial.tracking, initial.show, initial.sourceTracking], [false, false, true])
  await assert.rejects(mode(true, 'false'), code(400))
  const hidden = await paint()
  assert.equal((await mode(false, true)).dirty, false)
  assert.notDeepEqual(await paint(), hidden)
  await doc.run('save')
  assert.deepEqual(await readFile(file), source)
  assert.equal((await mode(false, false)).dirty, false)
  assert.deepEqual(await paint(), hidden)
  await title('Monthly report', 'Regional totals')
  assert.deepEqual(changes(xml((await doc.run('download')).bytes)), ['del:DRAFT', 'ins:FINAL'])
  const enabled = await mode(true, true)
  assert.ok(enabled.dirty && enabled.revisions.tracking && enabled.revisions.show)
  const other = await open(bob)
  const plain = (await other.run('status')).revisions
  assert.deepEqual([plain.tracking, plain.show, plain.sourceTracking], [false, false, false])
  await other.run('revisions', { tracking: true, show: false })
  await other.edit(command('GoToStartOfDoc'))
  await other.edit(text('Internal'))
  assert.deepEqual(changes(xml((await other.run('download')).bytes)), ['ins:Internal'])
  await other.run('close')
  await title('Regional totals', 'Verified numbers')
  assert.equal((await mode(false, false)).dirty, true)
  await doc.edit(command('GoToEndOfDoc'))
  await doc.edit(text(' today'))
  assert.deepEqual(await readFile(file), source)
  assert.equal((await doc.run('save')).dirty, false)
  const saved = xml(await readFile(file))
  assert.deepEqual(changes(saved), ['del:DRAFT', 'del:Regional totals', 'ins:FINAL', 'ins:Verified numbers'])
  assert.match(saved.replace(/<[^>]*>/g, ''), /Team A[\s\S]*120[\s\S]*Approval pending today/)
  await mode(true, true)
  await doc.run('close')
  const reopened = await open(alice)
  const { tracking, show } = (await reopened.run('status')).revisions
  assert.deepEqual([tracking, show], [false, false])
})

test('Word protected documents allow viewing but reject edits, revisions, save and restore', { skip }, async t => {
  const { open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const doc = await open(alice)
  await doc.edit(text('Earlier version'))
  await doc.run('save')
  const [previous] = (await doc.run('history')).versions
  const protectedFile = revisionWord({ protected: true })
  await writeFile(file, protectedFile)
  assert.ok((await doc.run('reload')).revisions.readOnly)
  const { png } = await doc.run('render', { x: 0, y: 0, width: 9000, height: 6000, pixelsX: 600, pixelsY: 400 })
  assert.ok(png.length)
  assert.deepEqual((await doc.run('download')).bytes, protectedFile)
  await assert.rejects(doc.edit(text('Blocked')), code(403))
  await assert.rejects(doc.run('revisions', { tracking: false, show: true }), code(403))
  await assert.rejects(doc.run('save'), code(403))
  await assert.rejects(doc.run('restore', { version: previous.id }), code(403))
  assert.equal((await doc.run('status')).dirty, false)
  assert.deepEqual(await readFile(file), protectedFile)
})

test('stale selection, same-file race, draft recovery and version restore', { skip }, async t => {
  const { open } = await fixture(t)
  const [a, b] = await Promise.all([open(alice), open(alice)])
  await a.edit(command('SelectAll'))
  const { review } = await a.run('capture')
  await a.edit(command('GoToStartOfDoc'))
  await assert.rejects(a.run('share', { reference: review.reference }), code(409))
  await a.edit(text('第一份'))
  await b.edit(text('第二份'))
  const results = await Promise.allSettled([a.run('save'), b.run('save')])
  const winner = results.findIndex(r => r.status === 'fulfilled')
  assert.notEqual(winner, -1)
  assert.equal(results[1 - winner].reason.status, 409)
  const loser = [a, b][1 - winner]
  assert.equal((await loser.run('status')).dirty, true)
  await loser.run('reload')
  const { versions } = await loser.run('history')
  assert.equal(versions.length, 2)
  const original = versions.find(v => v.kind === 'original')
  assert.ok(original)
  await assert.rejects(loser.run('restore', { version: '../test.docx' }), code(404))
  assert.equal((await loser.run('restore', { version: original.id })).dirty, true)
  const file = join(alice.personalRoot, 'test.docx')
  assert.match(xml(await readFile(file)), /第[一二]份/)
  await loser.run('save')
  assert.doesNotMatch(xml(await readFile(file)), /第[一二]份/)
  await loser.run('close')
  const reopened = await open(alice)
  assert.equal((await reopened.run('status')).dirty, false)
  await reopened.edit(command('SelectAll'))
  assert.match((await reopened.run('selection')).text, /本月营收/)
})

test('verified wrap geometry is transient and a single undo restores the prior bytes', { skip }, async t => {
  const { api, open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const original = await readFile(file)
  const a = await open(alice)
  await a.click(2200, 2820)
  await a.edit({ op: 'key', key: 'Home' })
  await a.edit({ op: 'key', key: 'End', shift: true })
  const { review } = await a.run('capture')
  const { reference } = review
  assert.equal(review.before, '本月营收 200 万元。')
  await a.run('share', { reference })
  userMessage(api, 'a', reference)
  const after = '本月营收达到 200 万元。' + '继续核对客户明细，跟进重点客户回款。'.repeat(3)
  await api.rewrite('a', reference, after, '补充分工', signal)
  const state = await a.run('status')
  assert.ok(state.change.rects.length >= 2)
  assert.equal(state.selection.length, 0)
  const body = xml(await readFile(file))
  assert.match(body, /本月营收达到/)
  assert.doesNotMatch(body, /w:highlight|w:shd[^>]*w:fill="FFFF00"/i)
  const switched = await a.run('revisions', { tracking: false, show: true })
  assert.deepEqual(switched.change.rects, [])
  await a.edit({ op: 'key', key: 'Home' })
  const undone = await a.run('undo-rewrite', { reference })
  assert.equal(undone.change, null)
  assert.equal(undone.dirty, false)
  assert.deepEqual(await readFile(file), original)
  await assert.rejects(a.run('undo-rewrite', { reference }), code(409))
})

test('draft-only, cancelled, replaced or conflicting grants cannot write a document', { skip }, async t => {
  const { api, open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const original = await readFile(file)
  const a = await open(alice)
  const share = async () => {
    await a.edit(command('SelectAll'))
    const { review } = await a.run('capture')
    await a.run('share', { reference: review.reference })
    return review.reference
  }
  const tryWrite = reference => api.rewrite('a', reference, '禁止写入', '测试', signal)
  await assert.rejects(tryWrite(await share()), code(409))
  const ref = await share()
  userMessage(api, 'a', ref)
  await a.run('discard', { reference: ref })
  await assert.rejects(tryWrite(ref), code(409))
  const tail = await share()
  userMessage(api, 'a', tail)
  api.observe('a', { type: 'turn/end' })
  await assert.rejects(tryWrite(tail), code(409))
  assert.deepEqual(await readFile(file), original)
  const stale = await share()
  userMessage(api, 'a', stale)
  await writeFile(file, word(['最新内容']))
  await assert.rejects(tryWrite(stale), code(409))
  assert.match(xml(await readFile(file)), /最新内容/)
})

test('auto-save and undo preserve the manual draft, then refuse to overwrite an external change', { skip }, async t => {
  const { api, open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const a = await open(alice)
  await a.edit(command('GoToStartOfDoc'))
  await a.edit(text('手动补充'))
  assert.doesNotMatch(xml(await readFile(file)), /手动补充/)
  async function change() {
    await a.edit(command('GoToStartOfDoc'))
    await a.edit({ op: 'key', key: 'End', shift: true })
    const { review } = await a.run('capture')
    const { reference } = review
    assert.match(review.before, /手动补充/)
    await a.run('share', { reference })
    userMessage(api, 'a', reference)
    await api.rewrite('a', reference, '年度销售情况', '调整标题', signal)
    return reference
  }
  const reference = await change()
  assert.match(xml(await readFile(file)), /年度销售情况/)
  await a.run('undo-rewrite', { reference })
  const restored = xml(await readFile(file))
  assert.match(restored, /手动补充/)
  assert.doesNotMatch(restored, /年度销售情况/)
  const next = await change()
  await writeFile(file, word(['来自其他窗口的保存']))
  await assert.rejects(a.run('undo-rewrite', { reference: next }), code(409))
  assert.match(xml(await readFile(file)), /来自其他窗口的保存/)
})

test('loss of login after replacement rolls back the editor as well as the file', { skip }, async t => {
  const { api, open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const original = await readFile(file)
  const a = await open(alice)
  await a.edit(command('GoToStartOfDoc'))
  await a.edit(text('保留草稿'))
  await a.edit(command('GoToStartOfDoc'))
  await a.edit({ op: 'key', key: 'End', shift: true })
  const { review: { reference } } = await a.run('capture')
  let live = alice
  await api.request(alice, { id: a.id, sessionId: 'a', action: 'share', reference }, signal, () => live)
  userMessage(api, 'a', reference)
  const { view } = api.records.get(a.id)
  const replace = view.replaceSelection.bind(view)
  view.replaceSelection = async next => {
    const rects = await replace(next)
    live = undefined
    return rects
  }
  await assert.rejects(api.rewrite('a', reference, '禁止保存', '测试权限', signal), code(403))
  const status = await a.run('status')
  assert.equal(status.dirty, true)
  assert.equal(status.change, null)
  assert.equal(status.review, null)
  const draft = xml((await a.run('download')).bytes)
  assert.match(draft, /保留草稿/)
  assert.doesNotMatch(draft, /禁止保存/)
  assert.deepEqual(await readFile(file), original)
})

test('a partial selection and a multi-paragraph edit keep the surrounding text and return new ranges', { skip }, async t => {
  const { api, open } = await fixture(t)
  const file = join(alice.personalRoot, 'test.docx')
  const a = await open(alice)
  const key = (key, shift = false) => a.edit({ op: 'key', key, shift })
  const replace = async (expected, after) => {
    const { review } = await a.run('capture')
    assert.equal(review.before.replace(/\r\n?/g, '\n'), expected)
    await a.run('share', { reference: review.reference })
    userMessage(api, 'a', review.reference)
    await api.rewrite('a', review.reference, after, '扩写', signal)
    return (await a.run('status')).change.rects
  }
  await a.edit(command('GoToStartOfDoc'))
  await key('ArrowDown')
  await key('Home')
  for (let i = 0; i < 2; i++) await key('ArrowRight')
  for (let i = 0; i < 2; i++) await key('ArrowRight', true)
  const range = await replace('营收', '实现营业收入')
  assert.equal(range.length, 1)
  const saved = xml(await readFile(file)).replace(/<[^>]*>/g, '')
  assert.match(saved, /本月实现营业收入 200 万元。/)
  await a.edit(command('GoToStartOfDoc'))
  await key('ArrowDown')
  await key('Home')
  await key('ArrowDown', true)
  await key('End', true)
  const rects = await replace('本月实现营业收入 200 万元。\n下月继续跟进重点客户。',
    '本月营收共计 200 万元。\n下月将继续跟进重点客户。')
  assert.ok(rects.length >= 2)
  const body = xml(await readFile(file))
  assert.match(body, /月度经营简报/)
  assert.match(body, /下月将继续跟进重点客户。/)
})
