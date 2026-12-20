import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { pythonFixture, wheel } from './fixtures.mjs'
import { chromium } from 'playwright-core'
import { managedImage } from '../../apps/scheduler/src/deployment.mjs'

const composeFile = fileURLToPath(new URL('../../infra/docker/compose.yaml', import.meta.url))
const overlay = process.argv.includes('--candidate')
  ? ['-f', fileURLToPath(new URL('./personal-candidate.yaml', import.meta.url))] : []
const suffix = randomBytes(10).toString('hex')
const projects = new Set()

// Use two new project-scoped volumes and ephemeral loopback ports. Never
// inherit the project name or the port of a running personal workspace.
function project(person) {
  const name = 'workthink-' + person
  function run(args, input) {
    return execFileSync('docker', ['compose', '-p', name, '-f', composeFile, ...overlay, ...args], {
      env: { ...process.env, WT_CANDIDATE_IMAGE:managedImage, WORKTHINK_PERSON:person, WORKTHINK_HTTP_PORT:'0' },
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

const password = () => randomBytes(24).toString('hex')
let browser
async function scenario() {
  const primary = project('test-a-' + suffix)
  const other = project('test-b-' + suffix)
  primary.init(pythonFixture())
  // Simulate an existing personal environment with an employee-provided module.
  other.init(`
    import { execFileSync } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    const env = process.env.VIRTUAL_ENV
    execFileSync('/usr/local/bin/python3', ['-m','venv',env])
    writeFileSync(env + '/lib/python3.12/site-packages/pypdf.py','employee = True')
    writeFileSync(process.env.HOME + '/wt_probe-2.0-py3-none-any.whl',Buffer.from('${wheel('2.0')}','base64'))
  `)
  const baseURL = primary.up()
  const secondURL = other.up()
  other.check('python', '-c', 'import pypdf, pdfplumber, pymupdf, pandas, matplotlib, xlrd, pyxlsb, reportlab; assert pypdf.employee')
  primary.check('python','-c',`
from io import BytesIO
from subprocess import check_output
import warnings
from matplotlib.figure import Figure
from reportlab.pdfgen.canvas import Canvas
import pymupdf, pdfplumber, pypdf, pandas, docx
sheet = BytesIO()
pandas.DataFrame({'amount':[12, 30]}).to_excel(sheet, index=False)
assert pandas.read_excel(sheet)['amount'].sum() == 42
fig = Figure()
ax = fig.subplots()
ax.bar(['上海', '北京'], [12, 30])
ax.set_title('月度汇总（元）')
with warnings.catch_warnings():
    warnings.filterwarnings('error', message='Glyph .* missing')
    fig.savefig('/tmp/chart.png')
canvas = Canvas('/tmp/chart.pdf')
canvas.drawImage('/tmp/chart.png', 0, 0, width=480, height=360)
canvas.save()
assert pypdf.PdfReader('/tmp/chart.pdf').pages[0].images
report = docx.Document()
report.add_paragraph('workthink 42')
report.save('/tmp/test.docx')
assert b'workthink 42' in check_output(['unzip', '-p', '/tmp/test.docx', 'word/document.xml'])
doc = pymupdf.open()
doc.new_page().insert_text((72, 72), 'workthink 42')
pdf = doc.tobytes()
assert len(pypdf.PdfReader(BytesIO(pdf)).pages) == 1
with pdfplumber.open(BytesIO(pdf)) as parsed:
    assert 'workthink 42' in parsed.pages[0].extract_text()
assert check_output(['file','-b','--mime-type','-'],input=pdf).strip() == b'application/pdf'
assert b'workthink 42' in check_output(['pdftotext','-','-'],input=pdf)
assert check_output(['fc-list',':lang=zh-cn'])
for family, names in [
    ('Noto Serif CJK SC', ['宋体','SimSun','新宋体','NSimSun','仿宋','FangSong','仿宋_GB2312','楷体','KaiTi','楷体_GB2312']),
    ('Noto Sans CJK SC', ['黑体','SimHei','微软雅黑','Microsoft YaHei','等线','DengXian',
        '等线 Light','DengXian Light','微软雅黑 UI','Microsoft YaHei UI','Arial Unicode MS']),
]:
    for name in names:
        for lang in ('', ':lang=zh-cn'):
            found = check_output(['fc-match','-f','%{family}',name + lang],text=True)
            assert family in found, (name, lang, found)
for family, names in [('Carlito', ['Aptos','Aptos Display','Segoe UI']), ('OpenSymbol', ['Symbol','Wingdings'])]:
    for name in names:
        assert family in check_output(['fc-match','-f','%{family}',name],text=True)
`)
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
  other.check('python', '-c', `
from pathlib import Path
from sysconfig import get_path
site = Path(get_path('purelib'))
site.rename(site.with_name('saved'))
`)
  other.up(true)
  other.check('python', '-c', 'import sysconfig; from pathlib import Path; assert not Path(sysconfig.get_path("purelib")).exists()')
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
