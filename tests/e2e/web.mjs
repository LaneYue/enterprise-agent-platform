import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { createServer as servePage } from 'node:http'
import { dirname, join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate'
import { project, modules, initProfile, verify, childEnv } from '../../dsh/scripts/runtime.mjs'

const native = process.argv.includes('--office')
const out = join(project, 'output', native ? 'workthink-office' : 'workthink')
mkdirSync(out, { recursive: true })
// Keeping the profile under the repository masks missing package resolution.
const temp = realpathSync(tmpdir())
const home = mkdtempSync(join(temp, 'workthink-isolated-'))
const pw = () => randomBytes(24).toString('hex')
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
probe.close()
await once(probe, 'close')
const options = { home, port, mode: 'employee' }
const baseURL = 'http://127.0.0.1:' + port
const docName = 'workthink-check.docx'
const docText = 'Office round trip'
let service, browser, page, log = ''
const errors = []
const pages = servePage((req, res) => {
  const name = req.url === '/report' ? '月度报告' : req.url === '/reference' ? '对话里的指标说明' : '指标说明'
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end('<!doctype html><title>' + name + '</title><h1>' + name + '</h1>')
})

function fixture() {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' + docText + '</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>'),
  })
}

async function launch(instance = options) {
  initProfile(instance)
  if (!instance.existing) {
    const dir = join(home, 'profiles/web')
    const fixture = join(dir, 'node_modules/workthink-local-reply')
    mkdirSync(fixture, { recursive: true })
    writeFileSync(join(fixture, 'package.json'), JSON.stringify({
      name: 'workthink-local-reply', type: 'module', exports: './index.js',
    }))
    cpSync(join(project, 'tests/e2e/local-reply.mjs'), join(fixture, 'index.js'))
    appendFileSync(join(dir, 'workthink-local.yml'), [
      '- id: agent-default-model', '  config:', '    provider: test-local', '    model: local',
      '- insert:', '    - id: local-test-reply', '      name: workthink-local-reply', '',
    ].join('\n'))
  }
  await verify(instance)
  const env = childEnv(instance, Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|USERPROFILE|HOMEDRIVE|HOMEPATH|HOME|TEMP|TMP|TMPDIR|LOCALAPPDATA|APPDATA|LANG|LC_ALL|PROGRAMFILES|PROGRAMDATA)$/i.test(key))))
  Object.assign(env, {
    WORKTHINK_HOME: home, WORKTHINK_PORT: String(port), WORKTHINK_MODE: instance.mode,
    WORKTHINK_EXISTING_WEB: instance.existing ? '1' : '0',
    WORKTHINK_TEST_PAGE_PORT: String(pages.address().port),
  })
  service = spawn(process.execPath, [join(project, 'dsh/scripts/start.mjs'), ...(native ? ['--native-office'] : [])], {
    env, cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const record = data => { log = (log + data.toString()).slice(-5000) }
  service.stdout.on('data', record)
  service.stderr.on('data', record)
  for (let i = 0; i < 100 && service.exitCode == null; i++) {
    const res = await fetch(baseURL + '/login', { signal: AbortSignal.timeout(2000) }).catch(() => null)
    if (res?.status === 200) {
      const html = await res.text()
      assert(html.includes(instance.existing ? '登录 workthink' : '初始化 workthink'),
        'The instance did not serve the expected branded login or setup view')
      return
    }
    await delay(300)
  }
  throw new Error('Isolated web process did not become ready')
}

async function stop() {
  if (service && service.exitCode === null && service.signalCode === null) {
    const done = once(service, 'close')
    service.kill()
    await done
  }
}

async function snap(name) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
}

function openPage(context) {
  return context.newPage().then(p => {
    p.setDefaultTimeout(10000)
    p.on('pageerror', e => errors.push(e.message.slice(0, 180)))
    p.on('console', m => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource:')) {
        errors.push(m.text().slice(0, 175))
      }
    })
    return p
  })
}

async function dismissIntro(target = page) {
  await target.locator('[data-workthink-name]').first().waitFor({ state: 'visible', timeout: 18000 })
  for (const title of ['预览版说明', '开始使用']) {
    const box = target.getByRole('dialog', { name: title })
    const button = box.getByRole('button', { name: title === '开始使用' ? '关闭' : '继续', exact: true })
    if (await button.isVisible() || await button.waitFor({ timeout: 1200 }).then(() => true).catch(() => false)) {
      await button.click()
    }
  }
}

async function signIn(target, account) {
  await target.goto('/')
  await target.fill('#username', account.username)
  await target.fill('#password', account.password)
  await target.click('#submit')
  await target.waitForURL(baseURL + '/')
  await dismissIntro(target)
}

async function send(text, target = page) {
  const button = target.getByRole('button', { name:'发送消息', exact:true })
  await button.waitFor()
  await target.locator('[data-composer-input]:visible').click()
  await target.keyboard.insertText(text)
  await button.click()
}

async function checkSideBrowser() {
  const origin = 'http://127.0.0.1:' + pages.address().port
  const button = name => page.getByRole('button', { name, exact: true })
  await page.getByRole('button', { name: /^浏览器/ }).first().click()
  const address = page.getByLabel('输入 HTTP(S) 地址', { exact: true })
  const frame = path => page.frameLocator('iframe[src*="' + origin + path + '"]')
  const check = async (path, name) => {
    await frame(path).getByRole('heading', { name }).waitFor()
    assert.equal(await address.inputValue(), origin + path)
  }
  await address.fill(origin + '/terms')
  await address.press('Enter')
  await check('/terms', '指标说明')
  await address.fill(origin + '/report')
  await button('前往').click()
  await check('/report', '月度报告')
  await button('后退').click()
  await check('/terms', '指标说明')
  await button('前进').click()
  await check('/report', '月度报告')
  const refreshed = page.waitForResponse(origin + '/report')
  await button('刷新').click()
  await refreshed
  await check('/report', '月度报告')
  assert.notEqual(await page.locator('iframe[src*="' + origin + '"]').first().getAttribute('sandbox'), null)
  assert(await button('在系统浏览器中打开').isEnabled())
  await snap('browser')
  await button('收起右侧边栏').click()
  await button('打开右侧边栏').click()
  await check('/report', '月度报告')
  const desktop = page.viewportSize()
  await page.setViewportSize({ width: 375, height: 667 })
  await page.locator('[data-sidebar-right-open][data-sidebar-right-panel="fullscreen"]').waitFor()
  await button('后退').click()
  await check('/terms', '指标说明')
  await button('前进').click()
  await check('/report', '月度报告')
  await snap('browser-mobile')
  await button('收起右侧边栏').click()
  await button('分析数据').click()
  const draft = page.locator('[data-composer-input]:visible')
  await draft.filter({hasText:'请分析这份表格'}).waitFor()
  await draft.press('Control+z')
  await page.getByRole('group', {name:'办公示例'}).waitFor()
  await button('打开右侧边栏').click()
  await check('/report', '月度报告')
  await page.setViewportSize(desktop)
  await page.locator('[data-sidebar-right-open][data-sidebar-right-panel="push"]').waitFor()
  console.log('Desktop and narrow sidebar: navigation, refresh, reopening and draft passed')
  await button('新标签页').click()
  return check
}

async function exercise() {
  pages.listen(0, '127.0.0.1')
  await once(pages, 'listening')
  await launch()
  console.log('Isolated workthink started')
  browser = await chromium.launch({ channel: process.env.WORKTHINK_BROWSER || 'chrome', headless: true })
  const settings = { locale: 'zh-CN', baseURL, viewport: { width: 1440, height: 900 } }
  const admin = await browser.newContext(settings)
  page = await openPage(admin)
  await page.goto('/')
  assert.equal(new URL(page.url()).pathname, '/login')
  assert.equal(await page.title(), '初始化 · workthink')
  await snap('setup')
  const password = pw()
  await page.fill('#username', 'admin-' + randomBytes(5).toString('hex'))
  await page.fill('#password', password)
  await page.fill('#confirm', password)
  await page.click('#submit')
  await page.waitForURL(baseURL + '/')
  await dismissIntro()
  await snap('admin')
  const newEmployee = () => ({ username: 'office-' + randomBytes(5).toString('hex'), password: pw(), isAdmin: false })
  const employee = newEmployee()
  const colleague = newEmployee()
  for (const account of [employee, colleague]) {
    const create = await admin.request.post('/api/auth/admin/users', { data: account, headers: { origin: baseURL } })
    assert.equal(create.status(), 201)
  }
  await admin.close()
  console.log('Setup and administrator sign-in passed')
  const user = await browser.newContext(settings)
  page = await openPage(user)
  await page.goto('/')
  assert.equal(await page.title(), '登录 · workthink')
  await snap('login')
  await page.setViewportSize({ width: 390, height: 844 })
  await snap('login-mobile')
  await page.setViewportSize({ width: 375, height: 667 })
  assert(await page.locator('#submit').evaluate(el => el.getBoundingClientRect().bottom <= window.innerHeight))
  await page.setViewportSize(settings.viewport)
  await page.fill('#username', employee.username)
  await page.fill('#password', employee.password)
  await page.click('#submit')
  await page.waitForURL(baseURL + '/')
  await dismissIntro()
  await page.locator('[data-workthink-starters] button').first().waitFor()
  if (native) {
    const { office } = await import('./office.mjs')
    await office({ home, employee, colleague, browser, settings, page, snap, openPage, signIn, send })
    assert.deepEqual(errors, [])
    return
  }
  await snap('employee')
  await page.emulateMedia({ colorScheme: 'dark' })
  await delay(350)
  await snap('dark')
  await page.emulateMedia({ colorScheme: 'light' })
  assert.match(await page.title(), /workthink$/)
  assert.equal(await page.locator('[data-workthink-name]').first().innerText(), 'workthink')
  assert.equal(await page.getByRole('button', { name:'插件', exact:true }).count(), 0)
  assert.equal(await page.getByRole('button', { name:'用户管理', exact:true }).count(), 0)
  const manifest = await user.request.get('/manifest.webmanifest')
  assert.equal((await manifest.json()).name, 'workthink')
  console.log('Ordinary account and workthink branding passed')
  const draft = page.locator('[data-composer-input]:visible')
  const starters = page.getByRole('group', { name: '办公示例' })
  for (const [label, excerpt] of [['分析数据', '请分析这份表格'], ['整理表格', '请检查重复行'], ['撰写文档', '请根据我提供的材料']]) {
    await page.getByRole('button', { name: label, exact: true }).click()
    await draft.filter({ hasText: excerpt }).waitFor()
    assert(await draft.evaluate(el => el === document.activeElement))
    await starters.waitFor({ state: 'hidden' })
    if (label === '整理表格') await snap('starter')
    await draft.press('Control+z')
    await starters.waitFor()
    assert.equal((await draft.innerText()).trim(), '')
  }
  await draft.pressSequentially('already typing')
  await starters.waitFor({ state: 'hidden' })
  await draft.press('Control+a')
  await draft.press('Backspace')
  await starters.waitFor()
  console.log('All three suggestions insert editable drafts and support undo')
  await page.setViewportSize({width: 390, height: 844})
  await delay(500)
  await snap('mobile')
  assert(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth))
  await page.setViewportSize(settings.viewport)
  await delay(500)
  const userDir = join(home, 'workspaces', employee.username)
  mkdirSync(userDir, { recursive: true })
  const path = join(userDir, docName)
  writeFileSync(path, fixture())
  await page.getByRole('button',{ name:'打开右侧边栏' }).click()
  await page.getByRole('button', { name: /^浏览器/ }).first().waitFor()
  await snap('guide')
  const checkBrowser = await checkSideBrowser()
  const files = page.getByRole('button', { name: /^文件 浏览工作区文件树/ })
  const item = page.getByRole('button', { name: docName }).first()
  await files.or(item).first().waitFor()
  if (await files.isVisible()) await files.click()
  await item.waitFor()
  for (const text of ['新建终端', 'Git 变更', '子代理', '线索收集']) {
    assert.equal(await page.getByRole('button', { name: new RegExp('^' + text) }).count(), 0)
  }
  await snap('sidebar')
  await item.click()
  const editor = page.getByRole('textbox', {name:/SuperDoc body/})
  await editor.waitFor({timeout:20000})
  await snap('word')
  await page.getByText(docText,{exact:true}).first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' WT-CHECK', { delay: 50 })
  const save = page.getByRole('button', { name:'保存', exact:true })
  const webTab = page.getByRole('tab').filter({ hasText: /127\.0\.0\.1/ }).first()
  const wordTab = page.getByRole('tab').filter({ hasText: docName }).first()
  await save.click({ trial: true })
  await webTab.click()
  await checkBrowser('/report', '月度报告')
  await page.getByRole('button', { name: '后退', exact: true }).click()
  await checkBrowser('/terms', '指标说明')
  await wordTab.click()
  await editor.waitFor()
  await save.click({ trial: true })
  await webTab.click()
  await checkBrowser('/terms', '指标说明')
  await page.getByRole('button', { name: '前进', exact: true }).click()
  await checkBrowser('/report', '月度报告')
  await wordTab.click()
  await editor.waitFor()
  await save.click()
  for(let i=0;i<40;i++) {
    await delay(250)
    const xml=strFromU8(unzipSync(readFileSync(path))['word/document.xml'])
    if(xml.includes('WT-CHECK')) {console.log('DOCX round trip passed');break}
    if(i===39) throw new Error('The edit did not reach the test document')
  }
  await webTab.click()
  await page.frameLocator('iframe[src$="/report"]').getByRole('heading', { name:'月度报告' }).waitFor()
  await wordTab.click()
  await editor.waitFor()
  console.log('Word edits and sidebar browser history survive tab switches')
  await page.getByRole('button', { name:'收起右侧边栏',exact:true }).click()
  const sheet = '示例指标.csv'
  await draft.drop({ files: {
    name: sheet, mimeType: 'text/csv', buffer: Buffer.from('月份,数量\n一月,23\n二月,41\n'),
  } })
  const attachment = page.locator('div[title="' + sheet + '"]')
  await attachment.getByText(/^CSV /).waitFor()
  await page.getByRole('button', {name:'整理表格',exact:true}).press('Enter')
  await draft.filter({ hasText:'请检查重复行' }).waitFor()
  await attachment.getByText(/^CSV /).waitFor()
  await snap('attachment')
  await draft.press('Control+z')
  await starters.waitFor()
  await attachment.getByText(/^CSV /).waitFor()
  console.log('The native CSV attachment survives keyboard insertion and undo')
  await page.getByRole('button', {name:'分析数据',exact:true}).click()
  await page.getByRole('button', {name:'发送消息',exact:true}).click()
  const link = page.getByText('查看指标说明', { exact: true }).first()
  await link.waitFor({ timeout: 18000 })
  await link.click()
  await page.frameLocator('iframe[src$="/reference"]').getByRole('heading', { name:'对话里的指标说明' }).waitFor()
  assert.equal(user.pages().length, 1)
  assert.equal(await page.getByLabel('输入 HTTP(S) 地址', {exact:true}).inputValue(),
    'http://127.0.0.1:' + pages.address().port + '/reference')
  await snap('chat-link')
  console.log('Local model response link opens in the sidebar')
  const delivery = () => page.locator('[data-presented-file]').filter({ hasText: docName }).first()
  const preview = () => delivery().getByRole('button', { name: /^在侧边栏预览 / }).first()
  await preview().click()
  await editor.waitFor()
  assert.equal(await page.getByRole('tab').filter({ hasText: docName }).count(), 1)
  await page.getByText(/Office round trip.*WT-CHECK/).filter({ visible:true }).first().waitFor()
  await snap('delivery')
  console.log('Native delivery card reopens the edited DOCX')
  await page.getByRole('button', { name:'收起右侧边栏',exact:true }).click()
  const second = await browser.newContext(settings)
  const other = await openPage(second)
  await signIn(other, colleague)
  await page.bringToFront()
  await send('选择统计周期')
  const question = page.locator('[data-question-key]:visible').filter({ hasText:'请选择统计周期' })
  const month = question.getByRole('radio', { name:'按月', exact:true })
  await month.click()
  assert.equal(await month.getAttribute('aria-checked'), 'true')
  await snap('question')
  await other.bringToFront()
  await send('选择报告语言', other)
  const language = other.locator('[data-question-key]:visible').filter({ hasText:'请选择报告语言' })
  await language.getByRole('radio', { name:'中文', exact:true }).click()
  assert.equal(await other.getByText('请选择统计周期', {exact:true}).count(), 0)
  assert.equal(await page.getByText('请选择报告语言', {exact:true}).count(), 0)
  await language.getByRole('button', { name:'提交', exact:true }).click()
  await other.getByText('已收到中文报告的选择。', { exact:true }).first().waitFor()
  await page.bringToFront()
  assert.equal(await month.getAttribute('aria-checked'), 'true')
  const submitting = page.waitForResponse(response =>
    decodeURIComponent(new URL(response.url()).pathname) === '/api/$events/result')
  await question.getByRole('button', { name:'提交', exact:true }).click()
  const submitted = await submitting
  assert.equal(submitted.status(), 200)
  const outcome = await submitted.json()
  assert.equal(outcome?.result?.ok, true)
  await question.waitFor({state:'hidden'})
  await page.getByText('已收到按月统计的选择。', { exact:true }).first().waitFor()
  console.log('Two ordinary accounts answered different pending questions independently')
  await send('显示模拟审批卡片')
  const decision = page.locator('[data-approval-key]:visible')
  await decision.getByText('仅测试审批卡片，不执行操作。', { exact:true }).waitFor()
  await snap('approval')
  assert.equal(await other.locator('[data-approval-key]').count(), 0)
  await decision.getByRole('button', { name:'拒绝', exact:true }).click()
  await page.getByText('已收到拒绝，未执行任何操作。', { exact:true }).first().waitFor()
  console.log('Native approval rejection reached the local fixture')
  await second.close()
  await send('等待我停止')
  await page.getByText('正在等待手动停止', { exact:true }).first().waitFor()
  const stopButton = page.getByRole('button', { name:'停止生成', exact:true })
  await stopButton.click()
  await stopButton.waitFor({ state:'hidden' })
  await send('继续对话')
  await page.getByText('已恢复正常对话。', { exact:true }).first().waitFor()
  console.log('Stop a pending turn and continue the same conversation passed')
  // Reuse the same account and document in an existing Web profile. Mimic
  // its original five bundles, so workthink is supplied only by --patch.
  await user.close()
  await stop()
  const profilePath = join(home, 'profiles/web/package.json')
  const original = JSON.parse(readFileSync(profilePath, 'utf8'))
  assert.equal(original.dsh.profile.bundles.pop(), '@workthink/office-ui')
  // A previously installed login package next to the user's original profile
  // must not shadow the one in the new release. Use pristine dependency bytes.
  const localLogin = join(home, 'profiles/web/node_modules/@islibaodong/dsh-login')
  const upstream = JSON.parse(readFileSync(join(project, 'dsh/patches/upstream.json'), 'utf8'))
  const pristine = join(modules, '.workthink-upstream', upstream['@islibaodong/dsh-login/dist/index.js'])
  cpSync(join(modules, '@islibaodong/dsh-login'), localLogin, { recursive: true })
  writeFileSync(join(localLogin, 'dist/index.js'), readFileSync(pristine))
  original.dependencies['@islibaodong/dsh-login'] = JSON.parse(readFileSync(join(localLogin, 'package.json'))).version
  writeFileSync(profilePath, JSON.stringify(original))
  const previous = readFileSync(profilePath)
  const settingsFile = join(home, 'profiles/web/cordis.patch.yml')
  const profileRoot = join(home, 'profiles/web/cordis.yml')
  const originalRoot = '# original Web runtime root\n[]\n'
  writeFileSync(profileRoot, originalRoot)
  writeFileSync(settingsFile, '- id: better-sidebar\n  config:\n    guideRows: 4\n    editorExplorer: true\n')
  const prefs = readFileSync(settingsFile)
  await launch({ ...options, existing: true })
  const reconnected = await browser.newContext(settings)
  page = await openPage(reconnected)
  await signIn(page, employee)
  assert.equal(await page.locator('[data-workthink-name]').first().innerText(), 'workthink')
  await page.getByText('模拟月度指标', { exact:true }).first().click()
  await page.getByText('已恢复正常对话。', { exact:true }).first().waitFor()
  await preview().click()
  await page.getByRole('textbox', { name:/SuperDoc body/ }).waitFor({ timeout: 20000 })
  await page.getByText(/Office round trip.*WT-CHECK/).filter({ visible:true }).first().waitFor()
  console.log('Sign-in after restart restores the conversation, delivery and saved edit')
  assert.deepEqual(readFileSync(profilePath), previous)
  assert.deepEqual(readFileSync(join(localLogin, 'dist/index.js')), readFileSync(pristine))
  assert.deepEqual(readFileSync(settingsFile), prefs)
  assert.equal(readFileSync(profileRoot, 'utf8'), originalRoot)
  assert(strFromU8(unzipSync(readFileSync(path))['word/document.xml']).includes('WT-CHECK'))
  await reconnected.close()
  await stop()
  await launch({ ...options, existing: true })
  assert.deepEqual(readFileSync(profilePath), previous)
  assert.deepEqual(readFileSync(settingsFile), prefs)
  assert.equal(readFileSync(profileRoot, 'utf8'), originalRoot)
  console.log('Legacy Web profile: two clean restarts with the account, DOCX and original plugin intact')
  await stop()
  // Disable only the Better Sidebar viewer. A new document should now use
  // the host's own Office preview rather than mounting an editable surface.
  const fallbackName = 'fallback.docx'
  writeFileSync(join(userDir, fallbackName), fixture())
  appendFileSync(settingsFile, '    viewersEnabled:\n      "superdoc:docx": false\n')
  const disabledViewer = readFileSync(settingsFile)
  await launch({ ...options, existing:true })
  const fallback = await browser.newContext(settings)
  page = await openPage(fallback)
  await signIn(page, employee)
  await page.getByRole('button', { name:'打开右侧边栏' }).click()
  await page.getByRole('button', { name:/^文件 浏览工作区文件树/ }).click()
  await page.getByRole('button', {name:fallbackName}).first().click()
  const office = page.locator('[data-document-preview="@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office"]:visible')
  await office.locator('[data-pdf-page="1"] canvas[role="img"]').waitFor({timeout:75000})
  assert.equal(await page.getByRole('textbox', {name:/SuperDoc body/}).count(), 0)
  assert.equal(await office.locator('[data-textpreview-failed], [role="alert"]').count(), 0)
  assert.deepEqual(readFileSync(settingsFile), disabledViewer)
  await snap('word-preview')
  await fallback.close()
  console.log('Native read-only Office preview renders with the SuperDoc viewer off')
  assert.deepEqual(errors, [])
}

try {
  await exercise()
  console.log('workthink Web checks passed')
} catch(error) {
  if(page && !page.isClosed()){
    await snap('failure').catch(()=>{})
    console.error((await page.locator('body').innerText().catch(()=>'' )).slice(0,460))
  }
  console.error(log.replace(/([?&]token=)[^\s&]+/gi, '$1[hidden]').slice(native ? -4000 : -1250))
  console.error(errors.slice(0,4))
  throw error
} finally {
  await browser?.close()
  if (pages.listening) pages.close()
  await stop()
  // Only remove the new, isolated test home. Never touch the caller's profile.
  if (dirname(realpathSync(home)) === temp && /^workthink-isolated-[a-zA-Z0-9]+$/.test(basename(home))) {
    rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
}
