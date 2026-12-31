import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { parseRequest } from '../../plugins/office-editor/http.js'
import { EditorService } from '../../plugins/office-editor/service.js'
import { revisionWord, word, workbook, xml } from '../office/fixtures.mjs'

const signal = new AbortController().signal
const report = text => Buffer.from(word([text]))

async function fixture(t, bytes = report('原稿'), name = 'report.docx') {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'workthink-browser-office-'))
  const personalRoot = join(home, 'employee')
  const path = join(personalRoot, name)
  const user = { username: 'employee', personalRoot }
  const policy = { mode: 'workspace-write', workspaceRoot: personalRoot }
  const service = new EditorService({
    dshLoginOwnership: { lookup: id => id === 'mine' ? user.username : 'other' },
    sessions: { get: () => ({ header: { cwd: personalRoot } }) },
    sandboxPolicy: { resolve: () => policy },
  }, home, () => assert.fail('browser documents must not start a native editor'))
  t.after(async () => {
    try { await service.dispose() } finally { await rm(home, { recursive: true, force: true, maxRetries: 3 }) }
  })
  await mkdir(personalRoot)
  await writeFile(path, bytes)
  const call = (action, data = {}, caller = user) =>
    service.request(caller, { sessionId: 'mine', action, ...data }, signal)
  const open = () => call('open', { engine: 'better', path })
  const { id } = await open()
  return { service, user, policy, path, bytes, open, run: (action, data, caller) => call(action, { id, ...data }, caller) }
}

test('binary saves accept split headers and raw Office bytes only for save and checkpoint', async () => {
  const parse = (body, headers) => parseRequest(Object.assign(Readable.from(body), {
    method: 'POST', headers: { host: 'localhost', origin: 'http://localhost',
      'x-workthink-office': '1', 'content-type': 'application/octet-stream', ...headers },
  }))
  const bytes = Buffer.from([0, 10, 13, 255])
  for (const action of ['save', 'checkpoint']) {
    const prefix = Buffer.from(JSON.stringify({ action, epoch: 0 }) + '\n')
    const parts = [prefix.subarray(0, 4), prefix.subarray(4), bytes]
    assert.deepEqual(await parse(parts), { action, epoch: 0, bytes })
    await assert.rejects(parse(parts, { origin: 'https://other.invalid' }), { status: 403 })
    await assert.rejects(parse([prefix]), { status: 400 })
  }
  for (const meta of ['{"action":"save"}', '{"action":"open"}\n', '{"action":"save","bytes":[]}\n']) {
    await assert.rejects(parse([Buffer.from(meta), bytes]), { status: 400 })
  }
  await assert.rejects(parse([Buffer.from('{"action":"save"}' + ' '.repeat(160 * 1024) + '\n'), bytes]), { status: 400 })
  await assert.rejects(parse([Buffer.from('{"action":"save","bytes":[]}')], { 'content-type': 'application/json' }), { status: 400 })
})

test('script writes settle after the last update; reload and undo preserve the last employee save', async t => {
  const { run, path, bytes } = await fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const saved = report('手动保存')
  await run('save', { bytes: saved, epoch: 0 })
  const { versions } = await run('history')
  assert.deepEqual((await run('version', { version: versions[0].id })).bytes, bytes)
  assert.equal((await run('status')).external, false)
  await writeFile(path, report('脚本中间结果'))
  assert.equal((await run('status')).external, false)
  t.mock.timers.tick(1000)
  const external = report('脚本合计 412')
  await writeFile(path, external)
  assert.equal((await run('status')).external, false)
  t.mock.timers.tick(1199)
  assert.equal((await run('status')).external, false)
  t.mock.timers.tick(1)
  assert.equal((await run('status')).external, true)
  const { epoch, change } = await run('reload')
  assert.equal(epoch, 1)
  assert.equal(change.external, true)
  assert.deepEqual((await run('download')).bytes, external)
  await assert.rejects(run('save', { bytes, epoch: 0 }), { status: 409 })
  assert.deepEqual(await readFile(path), external)
  const undone = await run('undo-rewrite', { reference: change.reference })
  assert.equal(undone.epoch, 2)
  assert.equal(undone.change, null)
  assert.deepEqual(await readFile(path), saved)
  await assert.rejects(run('undo-rewrite', { reference: change.reference }), { status: 409 })
})

test('closing an older tab last cannot turn the other tab’s save into a script rollback', async t => {
  const { open, run } = await fixture(t)
  const newer = await open()
  const bytes = report('另一标签已保存')
  await run('save', { id: newer.id, bytes, epoch: 0 })
  await run('close', { id: newer.id })
  await run('close')
  const reopened = await open()
  assert.equal(reopened.change, null)
  assert.deepEqual((await run('download', { id: reopened.id })).bytes, bytes)
})

test('a closed workbook keeps the pre-script baseline and supports the same undo request', async t => {
  const { run, open, path, bytes } = await fixture(t, Buffer.from(workbook()), 'sales.xlsx')
  await run('close')
  await writeFile(path, workbook([['销售额'], [412]]))
  const { id, change } = await open()
  assert.equal(change.external, true)
  await run('undo-rewrite', { id, reference: change.reference })
  assert.deepEqual(await readFile(path), bytes)
  await run('close', { id })
  assert.equal((await open()).change, null)
})

test('Word selection changes use the submitted reference and undo to the last manual save', async t => {
  const { run, path, service } = await fixture(t)
  const manual = report('核对过的原稿')
  await run('save', { bytes: manual, epoch: 0 })
  const target = { story: 'body', index: 0, offset: 4, length: 2, tracking: false }
  const selection = { before: '原稿', target, epoch: 0 }
  const { review: { reference } } = await run('capture', selection)
  await run('share', { reference })
  service.observe('mine', { type: 'user/message', data: { source: { kind: 'user' },
    content: [{ type: 'text', text: 'reference=' + reference }] } })
  const result = await service.rewrite('mine', reference, '报告', '调整称呼', signal)
  assert.equal(result.before, '原稿')
  assert.equal(result.after, '报告')
  assert.match(xml(await readFile(path)).replace(/<[^>]+>/g, ''), /核对过的报告/)
  assert.deepEqual((await run('status')).change.target, target)
  await assert.rejects(run('capture', selection), { status: 409 })
  await run('undo-rewrite', { reference })
  assert.deepEqual(await readFile(path), manual)
})

test('an unsaved conflicting draft remains recoverable alongside the externally edited file', async t => {
  const { run, path, open } = await fixture(t)
  const remote = report('外部修改')
  const local = report('未保存内容')
  await writeFile(path, remote)
  await assert.rejects(run('save', { bytes: local, epoch: 0 }), { status: 409 })
  const { recovery } = await run('status')
  assert.deepEqual((await run('version', { version: recovery })).bytes, local)
  const latest = report('继续编辑的草稿')
  const updated = await run('checkpoint', { bytes: latest, epoch: 0 })
  await assert.rejects(run('version', { version: recovery }), { status: 404 })
  await run('close')
  const reopened = await open()
  assert.equal(reopened.recovery, updated.recovery)
  assert.deepEqual((await run('version', { id: reopened.id, version: reopened.recovery })).bytes, latest)
  assert.deepEqual(await readFile(path), remote)
})

test('unauthorized requests and platform revocation before replacement cannot overwrite a browser file', async t => {
  const { user, run, policy, path, bytes } = await fixture(t)
  const edit = { bytes: report('修改'), epoch: 0 }
  await assert.rejects(run('save', edit, { ...user, username: 'other' }), { status: 403 })
  await assert.rejects(run('download', { sessionId: 'other' }), { status: 403 })
  policy.mode = 'read-only'
  await assert.rejects(run('save', edit), { status: 403 })
  policy.mode = 'workspace-write'
  let checks = 0
  user.checkPlatform = async () => ++checks === 1
  await assert.rejects(run('save', edit), { status: 403 })
  assert.equal(checks, 2)
  assert.deepEqual(await readFile(path), bytes)
})

test('protected Word files and incomplete or mismatched browser snapshots cannot be saved', async t => {
  const protectedDoc = revisionWord({ protected: true })
  const { run, path, bytes } = await fixture(t)
  for (const invalid of [Buffer.from(workbook()), bytes.subarray(0, 40)]) {
    await assert.rejects(run('save', { bytes: invalid, epoch: 0 }), { status: 422 })
  }
  await assert.rejects(run('save', { bytes: protectedDoc, epoch: 0 }), { status: 403 })
  assert.deepEqual(await readFile(path), bytes)
  await writeFile(path, Buffer.from('partial'))
  await assert.rejects(run('reload'), { status: 422 })
  assert.deepEqual((await run('download')).bytes, bytes)
  await writeFile(path, protectedDoc)
  const state = await run('reload')
  assert(state.revisions.readOnly)
  await assert.rejects(run('save', { bytes, epoch: state.epoch }), { status: 403 })
  assert.deepEqual((await run('download')).bytes, protectedDoc)
})

test('Word requires a document and body in the WordprocessingML namespace and keeps signed files read-only', async t => {
  const { run, path, bytes } = await fixture(t)
  const parts = unzipSync(bytes)
  for (const xml of ['<document><body/></document>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><body/></w:document>']) {
    const invalid = zipSync({ ...parts, 'word/document.xml': strToU8(xml) })
    await assert.rejects(run('save', { bytes: Buffer.from(invalid), epoch: 0 }), { status: 422 })
  }
  assert.deepEqual(await readFile(path), bytes)
  const signed = Buffer.from(zipSync({ ...parts, '_xmlsignatures/sig1.xml': strToU8('<Signature/>') }))
  await writeFile(path, signed)
  const state = await run('reload')
  assert(state.revisions.readOnly)
  await assert.rejects(run('save', { bytes, epoch: state.epoch }), { status: 403 })
  assert.deepEqual(await readFile(path), signed)
})

test('a valid workbook header cannot hide missing, truncated or mislinked sheet data', async t => {
  const { run, path, bytes } = await fixture(t, Buffer.from(workbook()), 'sales.xlsx')
  const sheet = 'xl/worksheets/sheet2.xml'
  const rels = 'xl/_rels/workbook.xml.rels'
  for (const damage of [
    entries => delete entries[sheet],
    entries => { entries[sheet] = entries[sheet].subarray(0, -4) },
    entries => { entries[sheet] = strToU8('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>') },
    entries => { entries[rels] = strToU8(xml(bytes, rels).replace('sheet2.xml', 'missing.xml')) },
    entries => { entries[rels] = strToU8(xml(bytes, rels).replace('sheet2.xml', 'sheet1.xml')) },
  ]) {
    const entries = unzipSync(bytes)
    damage(entries)
    await assert.rejects(run('save', { bytes: Buffer.from(zipSync(entries)), epoch: 0 }), { status: 422 })
  }
  assert.deepEqual(await readFile(path), bytes)
  const absolute = strToU8(xml(bytes, rels).replaceAll('Target="worksheets/', 'Target="/xl/worksheets/'))
  const current = Buffer.from(zipSync({ ...unzipSync(bytes), [rels]: absolute }))
  await run('save', { bytes: current, epoch: 0 })
  assert.deepEqual(await readFile(path), current)
})
