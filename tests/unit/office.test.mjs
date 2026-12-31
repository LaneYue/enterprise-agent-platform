import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { parseRequest } from '../../plugins/office-editor/http.js'
import { EditorService } from '../../plugins/office-editor/service.js'
import { changedBand, NativeView } from '../../plugins/office-editor/engine.js'
import { OfficeFile, officePath, workspace } from '../../plugins/office-editor/files.js'
import { editSelectionTool, validReplacement } from '../../plugins/office-editor/ai.js'
import { apply } from '../../plugins/office-editor/index.js'
import { createOfficeLogin, loginWorkspace } from '../../dsh/patches/office-interactions.mjs'

const code = status => error => error.status === status
const signal = new AbortController().signal

test('live login refuses ambiguous personal directories and expired sessions', () => {
  const owners = new Set(['account', 'other'])
  const verify = headers => headers.active ? { username: 'account', isAdmin: false } : undefined
  const login = createOfficeLogin(verify, { knownUsernames: () => owners },
    name => '/data/' + name.replace(/^_+|_+$/g, ''))
  assert.equal(login.current({ active: true }).personalRoot, '/data/account')
  assert.equal(login.current({ active: false }), undefined)
  owners.add('_ACCOUNT_')
  assert.equal(login.current({ active: true }), undefined)
})

test('managed login and Office agree on new and restored workspace paths without aliasing admins', async t => {
  const home = await mkdtemp(join(tmpdir(), 'workthink-login-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const owner = 'employee__a'
  const workspace = (volume, user = owner) => loginWorkspace(user, join(home, volume, 'workspaces'),
    join(home, volume, '.dsh-login'), name => name.replaceAll('__', '_'), join, fs)
  const legacy = volume => join(home, volume, 'workspaces', 'employee_a')
  const fresh = workspace('new')
  const directory = join(home, 'new', 'workspaces', 'default-workspace')
  assert.equal(fresh.title, '默认工作区')
  const login = createOfficeLogin(() => ({ username: owner, isAdmin: false }),
    { knownUsernames: () => [owner, 'sys_admin'] }, fresh.personalRoot)
  assert.equal(login.current({}).personalRoot, directory)
  await mkdir(legacy('new'), { recursive: true })
  assert.equal(workspace('new').personalRoot(owner), directory)
  await mkdir(legacy('old'), { recursive: true })
  assert.equal(workspace('old').personalRoot(owner), legacy('old'))
  const shared = workspace('shared', null)
  assert.equal(shared.title, undefined)
  assert.equal(shared.personalRoot(owner), legacy('shared'))
})

async function fixture(t, factory) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'workthink-storage-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  const personalRoot = join(home, 'workspaces', 'one')
  const user = { username: 'one', personalRoot }
  const path = join(personalRoot, 'test.docx')
  await mkdir(personalRoot, { recursive: true })
  await writeFile(path, 'original')
  const session = { header: { cwd: personalRoot } }
  const policy = { mode: 'workspace-write', workspaceRoot: personalRoot }
  const ctx = {
    dshLoginOwnership: { lookup: id => id === 'mine' ? 'one' : id === 'theirs' ? 'two' : undefined },
    sessions: { get: () => session },
    sandboxPolicy: { resolve: () => policy },
  }
  const file = new OfficeFile(home, user.username, personalRoot, path)
  const service = new EditorService(ctx, home, factory)
  const call = (payload, live) => service.request(user, { sessionId: 'mine', ...payload }, signal, live)
  return { ctx, policy, session, user, home, personalRoot, path, file, service, call }
}

test('workbench slots stay available without the Office client and only native mode registers Office views', async () => {
  const clients = new Map()
  const slots = [], services = []
  let office = null
  const host = {
    window: { __ModuleLoader__: { load: plugin => clients.set(plugin.id, plugin.factory(() => ({ lazy: () => null }))) } },
    location: { protocol: 'http:', hostname: 'localhost' },
    document: { querySelector: () => office },
  }
  const ctx = {
    slots: { inject: name => slots.push(name) },
    inject: ([service]) => services.push(service),
  }
  runInNewContext(await readFile(new URL('../../plugins/workbench/client.js', import.meta.url), 'utf8'), host)
  clients.get('@workthink/workbench').apply(ctx)
  assert.ok(slots.includes('conversation.input.dock'))
  runInNewContext(await readFile(new URL('../../plugins/office-editor/client.js', import.meta.url), 'utf8'), host)
  const editor = clients.get('@workthink/office-editor')
  editor.apply(ctx)
  assert.deepEqual(services, [])
  assert.ok(!slots.includes('conversation.chat.turnTail'))
  office = { dataset: { workthinkOffice: 'docx,xlsx,pptx' } }
  editor.apply(ctx)
  assert.deepEqual(services, ['uiConversation', 'betterSidebar'])
  assert.ok(!slots.includes('conversation.chat.turnTail'))
  assert.equal(slots.filter(name => name === 'conversation.user.text.node').length, 1)
})

test('native registration stays off on unsupported hosts and is opt-in', async t => {
  const mode = process.env.WORKTHINK_OFFICE_EDITOR
  t.after(() => {
    if (mode === undefined) delete process.env.WORKTHINK_OFFICE_EDITOR
    else process.env.WORKTHINK_OFFICE_EDITOR = mode
  })
  process.env.WORKTHINK_OFFICE_EDITOR = 'preview'
  apply({ inject: () => assert.fail('should not request an engine') })
  process.env.WORKTHINK_OFFICE_EDITOR = 'native'
  let checked, warning
  apply({ inject: (list, callback) => {
    assert.ok(list.includes('sandboxPolicy') && list.includes('workthinkOfficeLogin'))
    checked = callback({
      officeKit: { discoverRuntime: async () => ({ nativePreview: false }) },
      logger: { warn: message => { warning = message } },
    })
  } })
  await checked
  assert.match(warning, /原有侧栏/)
})

test('Office route requires same-origin JSON, a custom header and bounded input', async () => {
  const headers = { origin: 'http://localhost:3080', host: 'localhost:3080', 'sec-fetch-site': 'same-origin',
    'content-type': 'application/json', 'x-workthink-office': '1' }
  const request = (fields, text = '{"action":"status"}', method = 'POST') =>
    parseRequest(Object.assign(Readable.from([Buffer.from(text)]), { headers: { ...headers, ...fields }, method }))
  assert.equal((await request({})).action, 'status')
  await assert.rejects(request({ origin: 'https://invalid.example' }), code(403))
  await assert.rejects(request({ 'sec-fetch-site': 'cross-site' }), code(403))
  await assert.rejects(request({ 'x-workthink-office': undefined }), code(403))
  await assert.rejects(request({ 'content-type': 'text/plain' }), code(415))
  await assert.rejects(request({}, 'a'.repeat(160 * 1024 + 1)), code(413))
  await assert.rejects(request({}, 'bad'), code(400))
  await assert.rejects(request({}, '{}', 'GET'), code(405))
})

test('access requires both durable session ownership and the provisioned workspace with write permission', async t => {
  const { ctx, user, personalRoot, policy, home, session } = await fixture(t)
  assert.equal(workspace(ctx, user, 'mine'), personalRoot)
  assert.throws(() => workspace(ctx, user, 'theirs'), code(403))
  assert.throws(() => workspace(ctx, user, 'orphan'), code(403))
  assert.throws(() => workspace(ctx, { ...user, isAdmin: true }, 'theirs'), code(403))
  assert.throws(() => workspace(ctx, undefined, 'mine'), code(403))
  assert.throws(() => officePath(personalRoot, '../one-else/test.docx'), code(403))
  assert.throws(() => officePath(personalRoot, 'report.doc'), code(415))
  assert.throws(() => officePath(personalRoot, 'report.docx.txt'), code(415))
  assert.equal(officePath(personalRoot, 'TEST.PPTX').format, 'pptx')
  policy.mode = 'read-only'
  assert.throws(() => workspace(ctx, user, 'mine'), code(403))
  policy.mode = 'danger-full-access'
  session.header.cwd = policy.workspaceRoot = home
  assert.throws(() => workspace(ctx, user, 'mine'), code(403))
})

test('managed editing follows the current workspace and limits native editing to DOCX, XLSX and PPTX', async t => {
  const { ctx, user, home, session, policy } = await fixture(t)
  const config = join(home, '.workthink')
  t.mock.property(process, 'env', { ...process.env, WORKTHINK_MANAGED: '1', WORKTHINK_CONNECTOR_OWNER: user.username,
    HOME: home, WORKTHINK_HOME: config })
  user.isAdmin = false
  user.personalRoot = join(config, 'workspaces', 'default-workspace')
  const other = join(config, 'workspaces', 'other'), project = join(home, 'reports')
  for (const dir of [user.personalRoot, other, project]) await mkdir(dir, { recursive: true })
  policy.mode = 'danger-full-access'
  session.header.cwd = policy.workspaceRoot = user.personalRoot
  const current = () => workspace(ctx, user, 'mine')
  assert.throws(current, code(403))
  user.checkPlatform = async () => true
  assert.equal(current(), user.personalRoot)
  policy.workspaceRoot = other
  assert.throws(current, code(403))
  policy.workspaceRoot = project
  assert.equal(current(), project)
  assert.equal(officePath(project, 'report.DOCX').format, 'docx')
  assert.equal(officePath(project, 'report.XLSX').format, 'xlsx')
  assert.equal(officePath(project, 'report.PPTX').format, 'pptx')
  for (const ext of ['xls', 'xlsm', 'ppt', 'pptm']) assert.throws(() => officePath(project, 'report.' + ext), code(415))
  policy.workspaceRoot = home
  assert.equal(current(), home)
  assert.throws(() => officePath(home, join(user.personalRoot, 'private.docx')), code(403))
  assert.throws(() => officePath(home, '.ssh/private.docx'), code(403))
  assert.throws(() => officePath(home, '.ssh/private.xlsx'), code(403))
  assert.throws(() => officePath(home, '.ssh/private.pptx'), code(403))
  process.env.WORKTHINK_CONNECTOR_OWNER = 'other'
  assert.throws(current, code(403))
})

test('managed HOME checks the first path component after normalization', t => {
  const home = join(tmpdir(), 'office-home')
  t.mock.property(process, 'env', { ...process.env, WORKTHINK_MANAGED: '1', HOME: home })
  assert.throws(() => officePath(home, 'reports/../.private/notes.docx'), code(403))
  assert.throws(() => officePath(home, '../outside.docx'), code(403))
  assert.equal(officePath(home, 'reports/.cache/notes.docx').path, join(home, 'reports/.cache/notes.docx'))
})

test('a revoked platform login blocks opening, manual save and delayed selection writes', async t => {
  let active = false, replaced = 0
  const { call, user, path, service } = await fixture(t, async () => ({
    doc: { revision: 1 }, state: () => ({}), close: async () => {},
    selected: async () => 'original', snapshot: async () => ({ bytes: Buffer.from('edited') }),
    async replaceSelection() { replaced++; active = false },
  }))
  user.checkPlatform = async () => active
  await assert.rejects(call({ action: 'open', path }), code(403))
  active = true
  const { id } = await call({ action: 'open', path })
  const share = async () => {
    const { review: { reference } } = await call({ id, action: 'capture' })
    await call({ id, action: 'share', reference })
    service.observe('mine', { type: 'user/message', data: { source: { kind: 'user' },
      content: [{ type: 'text', text: 'reference=' + reference }] } })
    return () => service.rewrite('mine', reference, 'edited', '精简', signal)
  }
  const beforeTool = await share()
  active = false
  await assert.rejects(beforeTool(), code(403))
  assert.equal(replaced, 0)
  await assert.rejects(call({ id, action: 'save' }), code(403))
  active = true
  const beforeCommit = await share()
  await assert.rejects(beforeCommit(), code(403))
  assert.equal(replaced, 1)
  assert.equal((await call({ id, action: 'status' })).epoch, 1)
  assert.equal(await readFile(path, 'utf8'), 'original')
  await service.dispose()
})

test('save rejects stale same-length contents and lost authority; no partial target or extra draft', async t => {
  const { path, personalRoot, file } = await fixture(t)
  file.digest = (await file.read()).digest
  await writeFile(path, 'external')
  await assert.rejects(file.save(Buffer.from('mine'), () => {}), code(409))
  assert.deepEqual(await file.history(), [])
  file.digest = (await file.read()).digest
  await assert.rejects(file.save(Buffer.from('mine'), () => { throw new Error('session ended') }), /session ended/)
  assert.equal(await readFile(path, 'utf8'), 'external')
  assert.deepEqual(await readdir(personalRoot), ['test.docx'])
})

test('multiply linked source files are refused', async t => {
  const { path, home, file } = await fixture(t)
  await link(path, join(home, 'linked.docx'))
  await assert.rejects(file.read(), code(403))
})

test('a directory link cannot redirect a read or history write outside the authorized folder', async t => {
  const { home, personalRoot, file } = await fixture(t)
  const outside = join(home, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'outside.docx'), 'external')
  try {
    await symlink(outside, join(personalRoot, 'shortcut'), 'junction')
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('Host cannot create test junctions')
    throw error
  }
  const viaLink = new OfficeFile(home, 'one', personalRoot, 'shortcut/outside.docx')
  await assert.rejects(viaLink.read(), code(403))
  await symlink(personalRoot, join(home, 'office-history'), 'junction')
  await assert.rejects(file.remember(Buffer.from('hidden'), 'draft'), code(403))
  assert.deepEqual((await readdir(personalRoot)).sort(), ['shortcut', 'test.docx'])
})

test('only the last five versions are accessible and history identifiers are scoped to owner and file', async t => {
  const { file, home, personalRoot, path } = await fixture(t)
  for (let i = 0; i < 7; i++) await file.remember(Buffer.from(String(i)), 'draft')
  const versions = await file.history()
  assert.equal(versions.length, 5)
  const { id } = versions[0]
  assert.equal((await file.version(id)).toString(), '6')
  await assert.rejects(file.version('../../test.docx'), code(404))
  await assert.rejects(new OfficeFile(home, 'two', personalRoot, path).version(id), code(404))
  await assert.rejects(new OfficeFile(home, 'one', personalRoot, 'other.docx').version(id), code(404))
})

test('opening slots are reserved before async work; expiry backs up unsaved data and closes helpers', async t => {
  let closed = 0
  const { call, file, service, path, policy } = await fixture(t, async () => ({
    dirty: true, state: () => ({}), close: async () => { closed++ },
    snapshot: async () => ({ bytes: Buffer.from('edited') }),
  }))
  const open = () => call({ action: 'open', path })
  const attempts = [open(), open(), open()]
  await assert.rejects(open(), code(429))
  const [{ id }] = await Promise.all(attempts)
  await assert.rejects(call({ id, action: 'save' }, () => undefined), code(403))
  policy.mode = 'read-only'
  await assert.rejects(call({ id, action: 'save' }), code(403))
  await service.reap(Date.now() + 20 * 60 * 1000)
  assert.equal(closed, 3)
  assert.equal(service.records.size, 0)
  assert.equal(await readFile(path, 'utf8'), 'original')
  assert.equal((await file.version((await file.history())[0].id)).toString(), 'edited')
  await assert.rejects(call({ id, action: 'status' }), code(410))
  await service.dispose()
})

test('failed helpers keep the reopen action even if a render is already in flight', async t => {
  const { call, path, service } = await fixture(t, async () => ({
    state: () => ({}), close: async () => {},
    async render() { this.failed = true; throw Error('helper exited') },
  }))
  const { id } = await call({ action: 'open', path })
  for (const action of ['render', 'status', 'render', 'save', 'edit']) {
    await assert.rejects(call({ id, action }), err => err.status === 410 && /重新打开/.test(err.message))
  }
  await call({ id, action: 'close' })
  assert.equal(service.records.size, 0)
})

test('draft checkpoints are private to each editor and never replace an external edit', async t => {
  let snapshots = 0
  const { call, path, file, service, user } = await fixture(t, async () => ({
    dirty: false, frame: 1, state: () => ({}), close: async () => {},
    async snapshot() { snapshots++; return { bytes: Buffer.from(this.content) } },
  }))
  const a = await call({ action: 'open', path })
  const b = await call({ action: 'open', path })
  const first = service.records.get(a.id).view
  const second = service.records.get(b.id).view
  first.dirty = second.dirty = true
  first.content = 'first draft'
  second.content = 'other tab'
  await writeFile(path, 'external')
  user.checkPlatform = async () => false
  await assert.rejects(call({ id: a.id, action: 'status' }), code(403))
  assert.equal(snapshots, 0)
  user.checkPlatform = async () => true
  for (const id of [a.id, a.id, b.id]) await call({ id, action: 'status' })
  assert.equal(snapshots, 2)
  first.content = 'new draft'
  first.frame++
  await call({ id: a.id, action: 'status' })
  first.failed = second.failed = true
  for (const id of [a.id, b.id]) await call({ id, action: 'close' })
  const versions = await file.history()
  assert.equal(versions.length, 2)
  assert.equal((await file.version(versions[1].id)).toString(), 'other tab')
  const reopened = await call({ action: 'open', path })
  assert.equal((await file.version(reopened.recovery)).toString(), 'new draft')
  assert.equal(await readFile(path, 'utf8'), 'external')
  await call({ id: reopened.id, action: 'close' })
})

test('failed imports do not consume the per-user engine allowance', async t => {
  const { call, service, path } = await fixture(t, async () => { throw new Error('import failed') })
  for (let i = 0; i < 4; i++) await assert.rejects(call({ action: 'open', path }), /import failed/)
  assert.equal(service.records.size, 0)
  await service.dispose()
})

test('a failed or unauthorized Word mode change leaves the current draft and editor available', async t => {
  let active = true, fail = true, released = 0
  const { call, user, path, service, file } = await fixture(t, async (_kit, _file, bytes, _signal, mode) => ({
    revisions: mode ?? { tracking: false, show: false, sourceTracking: false },
    dirty: true, frame: 1,
    state() { return { revisions: this.revisions, dirty: this.dirty } },
    async snapshot() {
      if (mode) {
        assert.equal(bytes.toString(), 'my draft')
        if (fail) throw Error('cannot verify revisions')
        active = false
      }
      return { bytes: Buffer.from('my draft') }
    },
    async close() { released++ },
  }))
  user.checkPlatform = async () => active
  const { id } = await call({ action: 'open', path })
  const change = () => call({ id, action: 'revisions', tracking: true, show: true })
  await assert.rejects(change(), /cannot verify revisions/)
  fail = false
  await assert.rejects(change(), code(403))
  assert.equal(service.replacing, 0)
  assert.equal(released, 2)
  active = true
  assert.equal((await call({ id, action: 'status' })).revisions.tracking, false)
  assert.equal((await call({ id, action: 'download' })).bytes.toString(), 'my draft')
  assert.equal((await file.history())[0].kind, 'recovery')
  assert.equal(await readFile(path, 'utf8'), 'original')
  await service.dispose()
})

test('Writer uses individual page bounds and invalidates the whole tile after repagination', async () => {
  const initialInfo = { width: 9600, height: 16000, parts: [{}, {}],
    rectangles: '1700, 280, 6200, 8900; 0, 0, 0, 0; 350, 9460, 8900, 6200;' }
  const doc = {
    initialInfo, onEvent(callback) { this.notify = callback },
    input() { this.notify({ kind: 'callback', type: 0, payload: '2000, 500, 50, 180' }) },
    getInfo() { return { ...initialInfo, rectangles: '350, 280, 8900, 6200; 1700, 6760, 6200, 8900' } },
  }
  const view = new NativeView(doc, 'docx')
  assert.deepEqual(view.state().pages, [[1700, 280, 6200, 8900], [350, 9460, 8900, 6200]])
  await view.edit({ op: 'text', text: 'x' })
  assert.deepEqual(view.state().pages, [[350, 280, 8900, 6200], [1700, 6760, 6200, 8900]])
  assert.equal(changedBand(view.changes, 0, { y: 0, height: 16000 }, 800).height, 800)
})

test('Calc uses the same pixel scale for the cursor, headers, full tile and partial redraw', async () => {
  let viewport
  const view = new NativeView({
    initialInfo: { width: 18000, height: 32000, parts: [{}] },
    onEvent(callback) { this.notify = callback },
    setViewport(area) {
      viewport = area
      this.notify({ kind: 'callback', type: 17, payload: '6366, 13464, 1097, 292, 5, 46' })
    },
    getValues() { return '{"rows":[],"columns":[]}' },
    render(area, w, h) {
      assert.equal(w * area.height, h * area.width)
      assert.equal(h * viewport.twipSize, area.height * viewport.pixelSize)
      return { pixels: Buffer.alloc(4 * w * h) }
    },
  }, 'xlsx')
  const request = { x: 0, y: 7610, width: 15844, height: 13900, pixelsX: 950, pixelsY: 834 }
  const { grid } = await view.render(request)
  assert.equal(grid.scale, viewport.pixelSize / viewport.twipSize)
  assert.deepEqual(grid.cell, [6366, 13464, 1097, 292, 5, 46])
  view.changes.push({ frame: 1, band: [13464, 13756] })
  const patch = await view.render({ ...request, since: 0 })
  assert(patch.top > 0 && patch.top <= (13464 - request.y) * grid.scale)
  assert.equal(patch.top / grid.scale, Math.round(patch.top / grid.scale))
  await assert.rejects(view.render({ ...request, pixelsX: 3000, pixelsY: 100 }), code(400))
})

test('incremental paint covers every change since the last displayed frame, falling back for unknown damage', () => {
  const area = { x: 0, y: 1000, width: 3000, height: 5000 }
  const log = [{ frame: 5, band: [1800, 2150] }, { frame: 6, band: [2720, 3000] }]
  assert.equal(changedBand(log, 2, area, 500).height, 500)
  assert.equal(changedBand(log, 4, area, 500).height, 126)
  assert.equal(changedBand(log, 5, area, 500).height, 34)
  assert.equal(changedBand([...log, { frame: 7 }], 6, area, 500).height, 500)
})

test('only a reference in the current user turn can authorize a saved selection edit', async () => {
  const args = { reference: '4d74e274-09a8-4bf2-bda1-bf2c42d04551', text: '资料', reason: '精简表述。' }
  let start = 13
  const ctx = { agents: { turnBoundaryOf: () => ({ openTurnStartSeq: start }) } }
  let events = []
  const session = { id: 'mine', readEvents: async offset => { assert.equal(offset, 13); return events } }
  const tool = editSelectionTool(ctx, { rewrite: (...values) => {
    assert.deepEqual(values, ['mine', args.reference, args.text, args.reason, signal])
    return { before: '参考资料', after: args.text }
  } })
  const call = () => tool.execute(args, { agent: { session }, signal })
  const content = [{ type: 'text', text: '文档选区 reference=' + args.reference }]
  await assert.rejects(call(), code(403))
  events = [{ type: 'user/message', data: { source: { kind: 'system' }, content } }]
  await assert.rejects(call(), code(403))
  events[0].data.source.kind = 'user'
  const change = await call()
  assert.equal(change.after, '资料')
  assert.equal(tool.output.presentationMeta, undefined)
  assert.deepEqual(tool.output.render(args, change), [{ type: 'text', text: '已修改并保存。\n' + JSON.stringify(change) }])
  assert.doesNotMatch(tool.description, /UI renders|Reply briefly/)
  start = null
  await assert.rejects(call(), code(409))
})

test('spreadsheet rewrites must be plain text', () => {
  for (const text of [' =A1', '甲\t乙', '甲\n乙', '@数量']) assert.throws(() => validReplacement(text, 'xlsx'), code(422))
})
