import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { createServer as servePage } from 'node:http'
import { dirname, join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate'
import { project, modules, initProfile, verify, childEnv } from '../../dsh/scripts/runtime.mjs'

const out = join(project, 'output', 'workthink')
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
  const name = req.url === '/report' ? '月度报告' : '指标说明'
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
  await verify(instance)
  const env = childEnv(instance, Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|USERPROFILE|HOMEDRIVE|HOMEPATH|HOME|TEMP|TMP|TMPDIR|LOCALAPPDATA|APPDATA|LANG|LC_ALL|PROGRAMFILES|PROGRAMDATA)$/i.test(key))))
  Object.assign(env, {
    WORKTHINK_HOME: home, WORKTHINK_PORT: String(port), WORKTHINK_MODE: instance.mode,
    WORKTHINK_EXISTING_WEB: instance.existing ? '1' : '0',
  })
  service = spawn(process.execPath, [join(project, 'dsh/scripts/start.mjs')], {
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

async function dismissIntro() {
  await page.locator('[data-workthink-name]').first().waitFor({ state: 'visible', timeout: 18000 })
  for (const title of ['预览版说明', '开始使用']) {
    const box = page.getByRole('dialog', { name: title })
    const button = box.getByRole('button', { name: title === '开始使用' ? '关闭' : '继续', exact: true })
    if (await button.isVisible() || await button.waitFor({ timeout: 1200 }).then(() => true).catch(() => false)) {
      await button.click()
    }
  }
}

async function checkSideBrowser() {
  pages.listen(0, '127.0.0.1')
  await once(pages, 'listening')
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
  console.log('Sidebar browser: URLs, previous/next, refresh and reopening passed')
  await button('新标签页').click()
}

async function exercise() {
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
  await page.fill('#username', 'tester')
  await page.fill('#password', password)
  await page.fill('#confirm', password)
  await page.click('#submit')
  await page.waitForURL(baseURL + '/')
  await dismissIntro()
  await snap('admin')
  const employee = { username: 'office', password: pw(), isAdmin: false }
  const create = await admin.request.post('/api/auth/admin/users', { data: employee, headers: { origin: baseURL } })
  assert.equal(create.status(), 201)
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
  for (const [label, excerpt] of [['分析数据', '请分析这份表格'], ['整理表格', '请检查重复行'], ['撰写文档', '请根据我提供的材料']]) {
    await page.getByRole('button', { name: label, exact: true }).click()
    await page.getByText(excerpt, { exact: false }).first().waitFor({ timeout: 3000 })
    await page.locator('[contenteditable="true"]:focus').first().waitFor({ timeout: 3000 })
    if (label === '整理表格') await snap('starter')
    await page.keyboard.press('Control+z')
    await page.getByRole('button', { name: label, exact: true }).waitFor()
  }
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
  await checkSideBrowser()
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
  await page.getByRole('button',{name:'保存',exact:true}).click()
  for(let i=0;i<40;i++) {
    await delay(250)
    const xml=strFromU8(unzipSync(readFileSync(path))['word/document.xml'])
    if(xml.includes('WT-CHECK')) {console.log('DOCX round trip passed');break}
    if(i===39) throw new Error('The edit did not reach the test document')
  }
  // Reuse the same account and document in an existing Web profile. Mimic
  // its original five bundles, so workthink is supplied only by --patch.
  await admin.close()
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
  const prefs = readFileSync(settingsFile)
  await launch({ ...options, existing: true })
  const reconnected = await browser.newContext(settings)
  page = await openPage(reconnected)
  await page.goto('/')
  await page.fill('#username', employee.username)
  await page.fill('#password', employee.password)
  await page.click('#submit')
  await page.waitForURL(baseURL + '/')
  await dismissIntro()
  assert.equal(await page.locator('[data-workthink-name]').first().innerText(), 'workthink')
  assert.deepEqual(readFileSync(profilePath), previous)
  assert.deepEqual(readFileSync(join(localLogin, 'dist/index.js')), readFileSync(pristine))
  assert.deepEqual(readFileSync(settingsFile), prefs)
  assert(strFromU8(unzipSync(readFileSync(path))['word/document.xml']).includes('WT-CHECK'))
  await reconnected.close()
  await stop()
  await launch({ ...options, existing: true })
  assert.deepEqual(readFileSync(profilePath), previous)
  assert.deepEqual(readFileSync(settingsFile), prefs)
  console.log('Legacy Web profile: two clean restarts with the account, DOCX and original plugin intact')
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
  console.error(log.replace(/([?&]token=)[^\s&]+/gi, '$1[hidden]').slice(-1250))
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
