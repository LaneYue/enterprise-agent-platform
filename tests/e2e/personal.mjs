import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { chromium } from 'playwright-core'

const composeFile = fileURLToPath(new URL('../../infra/docker/compose.yaml', import.meta.url))
const suffix = randomBytes(10).toString('hex')
const projects = new Set()

// Use two new project-scoped volumes and ephemeral loopback ports. Never
// inherit the project name or the port of a running personal workspace.
function project(person) {
  const name = 'workthink-' + person
  function run(args, input) {
    return execFileSync('docker', ['compose', '-p', name, '-f', composeFile, ...args], {
      env: { ...process.env, WORKTHINK_PERSON:person, WORKTHINK_HTTP_PORT:'0' },
      input, timeout:120000, encoding:'utf8', windowsHide:true,
    }).trim()
  }
  assert.equal(run(['ps', '-a', '-q']), '')
  const volumes = execFileSync('docker', ['volume', 'ls', '-q'], { encoding:'utf8', windowsHide:true })
  assert(!volumes.split(/\r?\n/).includes(name + '_home'))
  projects.add(run)
  return {
    init(script) {
      run(['run', '--rm', '--no-deps', '--pull', 'never', '-T', '--entrypoint', 'node', 'workthink', '--input-type=module'], script)
    },
    up(recreate = false) {
      run(['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '80',
        ...(recreate ? ['--force-recreate'] : [])])
      const address = run(['port', 'workthink', '3080'])
      assert.match(address, /^127\.0\.0\.1:\d+$/)
      return 'http://' + address
    },
    check(...args) { return run(['exec', '-T', 'workthink', ...args]) },
  }
}

// Minimal pure-Python wheel containing a module and one CLI. Neither the
// fixture nor its installation needs a public package registry.
function wheel(version) {
  const info = 'wt_probe-' + version + '.dist-info/'
  const files = {
    'wt_probe.py': strToU8('def total(): return sum([25, 75])\ndef main(): print("WT_TOTAL=" + str(total()))\n'),
    [info+'WHEEL']: strToU8('Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n'),
    [info+'METADATA']: strToU8('Metadata-Version: 2.1\nName: wt-probe\nVersion: ' + version + '\n'),
    [info+'entry_points.txt']: strToU8('[console_scripts]\nwt-sum = wt_probe:main\n'),
  }
  files[info+'RECORD'] = strToU8([...Object.keys(files), info+'RECORD'].map(n => n + ',,\n').join(''))
  return Buffer.from(zipSync(files)).toString('base64')
}

function prepare(primary) {
  const fixture = readFileSync(new URL('./personal-reply.mjs', import.meta.url), 'utf8')
  primary.init([
    "import { initProfile, settings } from './dsh/scripts/runtime.mjs'",
    "import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    'const options = settings()',
    'initProfile(options)',
    "const dir = join(options.home, 'profiles/web')",
    "const mock = join(dir, 'node_modules/workthink-python-test')",
    'mkdirSync(mock, {recursive:true})',
    "writeFileSync(join(mock,'package.json'), JSON.stringify({name:'workthink-python-test',type:'module',exports:'./index.js'}))",
    "writeFileSync(join(mock,'index.js')," + JSON.stringify(fixture) + ')',
    "writeFileSync(join(process.env.HOME,'wt_probe-1.0-py3-none-any.whl'),Buffer.from('" + wheel('1.0') + "','base64'))",
    "appendFileSync(join(dir,'workthink-local.yml')," + JSON.stringify([
      '- id: agent-default-model', '  config:', '    provider: test-personal', '    model: local',
      '- insert:', '    - id: python-test', '      name: workthink-python-test', '',
    ].join('\n')) + ')',
  ].join('\n'))
}

const password = () => randomBytes(24).toString('hex')
let browser
async function scenario() {
  const primary = project('test-a-' + suffix)
  const other = project('test-b-' + suffix)
  prepare(primary)
  other.init("import {writeFileSync} from 'node:fs'; writeFileSync(process.env.HOME + " +
    "'/wt_probe-2.0-py3-none-any.whl',Buffer.from('" + wheel('2.0') + "','base64'))")
  const baseURL = primary.up()
  const secondURL = other.up()
  assert.notEqual(baseURL, secondURL)
  browser = await chromium.launch({ channel:process.env.WORKTHINK_BROWSER || 'chrome', headless:true })
  const admin = await browser.newContext({ baseURL, locale:'zh-CN' })
  const first = await admin.newPage()
  await first.goto('/')
  assert.equal(await first.title(), '初始化 · workthink')
  const temporary = password()
  await first.fill('#username', 'setup-' + suffix)
  await first.fill('#password', temporary)
  await first.fill('#confirm', temporary)
  await first.click('#submit')
  await first.waitForURL(baseURL + '/')
  const employee = { username:'test-' + suffix, password:password(), isAdmin:false }
  const create = await admin.request.post('/api/auth/admin/users', { data:employee, headers:{origin:baseURL} })
  assert.equal(create.status(), 201)
  await admin.close()
  const user = await browser.newContext({ baseURL, locale:'zh-CN' })
  const page = await user.newPage()
  await page.goto('/')
  await page.fill('#username', employee.username)
  await page.fill('#password', employee.password)
  await page.click('#submit')
  await page.waitForURL(baseURL + '/')
  await page.locator('[data-workthink-name]').first().waitFor()
  for (const title of ['预览版说明','开始使用']) {
    const box = page.getByRole('dialog', {name:title})
    const button = box.getByRole('button', {name:title === '开始使用' ? '关闭' : '继续', exact:true})
    if (await button.waitFor({timeout:1500}).then(() => true).catch(() => false)) await button.click()
  }
  await page.getByRole('button', {name:'分析数据',exact:true}).click()
  await page.getByRole('button', {name:'发送消息',exact:true}).click()
  const completion = page.getByText('汇总已完成，合计为 100。', {exact:true}).first()
  const blocked = page.locator('[data-approval-key]:visible').or(page.getByText('工具测试未完成。', {exact:true}))
  await completion.or(blocked).first().waitFor({timeout:30000})
  assert(await completion.isVisible(), 'Expected a real Bash tool result without a per-command approval')
  await user.close()
  console.log('Employee chat installed and executed a Python module and CLI through native Bash')
  assert.equal(primary.check('wt-sum'), 'WT_TOTAL=100')
  other.check('sh', '-ec', 'test ! -f "$HOME/result.txt" && ! command -v wt-sum')
  other.check('python', '-c', 'import importlib.util; assert importlib.util.find_spec("wt_probe") is None')
  other.check('python', '-m', 'pip', 'install', '--no-index', '/home/workthink/wt_probe-2.0-py3-none-any.whl')
  const version = instance => instance.check('python', '-c', 'from importlib.metadata import version; print(version("wt-probe"))')
  assert.equal(version(primary), '1.0')
  assert.equal(version(other), '2.0')
  console.log('Separate files and independent versions of the same Python package verified')
  const restored = primary.up(true)
  assert.equal(primary.check('wt-sum'), 'WT_TOTAL=100')
  assert.equal(primary.check('cat','/home/workthink/result.txt'), 'WT_TOTAL=100')
  const login = await browser.newPage({locale:'zh-CN'})
  await login.goto(restored)
  assert.equal(await login.title(),'登录 · workthink')
  await login.fill('#username', employee.username)
  await login.fill('#password', employee.password)
  await login.click('#submit')
  await login.waitForURL(restored + '/')
  await login.locator('[data-workthink-name]').first().waitFor()
  console.log('Account store, result and installed CLI survive container replacement')
}

try {
  await scenario()
} finally {
  const cleanups = new DisposableStack()
  for (const run of projects) cleanups.defer(() => run(['down', '--volumes', '--timeout', '10']))
  try { await browser?.close() } finally { cleanups.dispose() }
}
