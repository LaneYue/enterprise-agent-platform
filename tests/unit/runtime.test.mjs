import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import {
  checkComposition, checkProfile, checkVersions, childEnv, cli, cliOptions, initProfile,
  modules, project, resolvedWebProfile, runtimeDirectory, settings, verify, webArgs,
} from '../../dsh/scripts/runtime.mjs'
import { prepareBrand, replaceOnce } from '../../dsh/scripts/branding.mjs'

function testHome(t) {
  const root = realpathSync(tmpdir())
  const home = mkdtempSync(join(root, 'workthink-test-'))
  t.after(() => {
    if (dirname(realpathSync(home)) === root && /^workthink-test-[a-z0-9]{6}$/i.test(basename(home))) {
      rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  return settings({ WORKTHINK_HOME: home })
}

test('default installation is separate from the DSH personal profile', () => {
  assert.equal(basename(settings({DSH_HOME:'/unused'}).home), '.workthink')
  assert.equal(settings({}).mode, 'employee')
  assert.equal(settings({}).port, 3080)
  assert.throws(() => settings({ WORKTHINK_HOME: './relative' }))
  assert.throws(() => settings({ WORKTHINK_EXISTING_WEB: '1' }))
  assert.throws(() => settings({ WORKTHINK_MODE: 'other' }))
})

test('only local ports are selected, and environment does not enable extra flags', t => {
  for (const value of ['0', '-1', '1023', '65536', '3080 --host 0.0.0.0', '5000.3']) {
    assert.throws(() => settings({WORKTHINK_PORT:value}))
  }
  const options = testHome(t)
  initProfile(options)
  assert.deepEqual(webArgs(options).slice(-5), ['--host','127.0.0.1','--port','3080','--no-open'])
  assert.equal(childEnv(options, {}).DSH_HOME, options.home)
})

test('reruns preserve settings, and refuse a mismatched profile', t => {
  const options = testHome(t)
  initProfile(options)
  const dir = checkProfile(options)
  const file = join(dir, 'cordis.patch.yml')
  const value = '# local preferences\n[]\n'
  writeFileSync(file, value)
  initProfile(options)
  assert.equal(readFileSync(file, 'utf8'), value)
  writeFileSync(join(dir, 'package.json'), '{}')
  assert.throws(() => initProfile(options))
  assert.equal(readFileSync(file, 'utf8'), value)
})

test('orphaned data must not trigger first-run setup', t => {
  const options = testHome(t)
  mkdirSync(join(options.home,'sessions'))
  assert.throws(() => initProfile(options))
  assert.equal(existsSync(join(options.home,'profiles/web/package.json')), false)
})

test('existing Web mode never creates a new account store', t => {
  const options = { ...testHome(t), existing: true }
  assert.throws(() => initProfile(options))
  assert(!existsSync(join(options.home,'profiles')))
})

test('a user-installed plugin does not override the release or user settings', async t => {
  const options = testHome(t)
  initProfile(options)
  const dir = checkProfile(options)
  const file = join(dir, 'package.json')
  const legacy = JSON.parse(readFileSync(file))
  legacy.dsh.profile.bundles.pop()
  writeFileSync(file, JSON.stringify(legacy))
  const userPatch = join(dir, 'cordis.patch.yml')
  writeFileSync(userPatch, '- id: ui-chat\n  config:\n    performanceUsage: compact\n')
  options.existing = true
  const profile = await resolvedWebProfile(options)
  assert.notEqual(profile.dir, dir)
  assert.equal(profile.patchPath, userPatch)
  assert.equal(profile.patches[0].config.performanceUsage, 'compact')
  assert.equal((await resolvedWebProfile(options)).dir, profile.dir)
  mkdirSync(join(profile.dir, 'node_modules'))
  assert.throws(() => runtimeDirectory(options), /目录已被占用/)
})

test('installed versions and root lockfile agree', () => {
  const lock = JSON.parse(readFileSync(join(project, 'package-lock.json'), 'utf8'))
  const versions = checkVersions()
  for (const [name,version] of Object.entries(versions)) {
    const node = lock.packages['node_modules/' + name]
    assert.equal((node.link ? lock.packages[node.resolved] : node).version, version)
  }
  for (const pkg of Object.values(lock.packages)) {
    if (pkg.resolved && !pkg.link) {
      assert.equal(new URL(pkg.resolved).origin, 'https://registry.npmjs.org')
      assert.match(pkg.integrity, /^sha(256|384|512)-/)
    }
  }
})

test('patch anchors reject unknown and ambiguous sources', () => {
  assert.equal(replaceOnce('hello vendor', 'vendor', 'workthink'), 'hello workthink')
  assert.throws(() => replaceOnce('hello', 'vendor', 'x'))
  assert.throws(() => replaceOnce('vendor vendor', 'vendor', 'x'))
})

test('installation is idempotent and retains login endpoints', async () => {
  assert.deepEqual(await prepareBrand(modules, {check:true}), [])
  const view = readFileSync(join(modules,'@islibaodong/dsh-login/dist/index.js'), 'utf8')
  assert(view.includes('登录 workthink'))
  assert(view.includes('初始化 workthink'))
  assert(view.includes('/api/auth/login'))
  assert(view.includes('/api/auth/setup'))
  assert(view.includes('autocomplete="current-password"'))
  const web = join(modules,'@deepseek-ai/dsh-web-frontend/dist')
  assert.equal(JSON.parse(readFileSync(join(web,'manifest.webmanifest'))).short_name, 'workthink')
  assert.match(readFileSync(join(web,'index.html'), 'utf8'), /<title>workthink<\/title>/)
  for(const size of [192,512]) {
    const image=readFileSync(join(web,'icon-'+size+'.png'))
    assert.equal(image.readUInt32BE(16),size)
    assert.equal(image.readUInt32BE(20),size)
  }
})

test('DSH merges both interface profiles and retains required components', async t => {
  const options = testHome(t)
  initProfile(options)
  for (const mode of ['employee','developer']) await verify({ ...options, mode })
  const dump = spawnSync(process.execPath, [cli,...cliOptions(options),'--dump-config'], {
    env: childEnv(options), encoding:'utf8', windowsHide:true,
  })
  assert.equal(dump.status,0)
  assert.doesNotThrow(() => checkComposition(dump.stdout, 'employee'))
  const missing = dump.stdout.replace('- id: ui-approval\n', '- id: removed-approval\n')
  assert.throws(() => checkComposition(missing,'employee'),/ui-approval/)
  const unsafe = dump.stdout.replace('takeOverWebRuntime: true', 'takeOverWebRuntime: false')
  assert.throws(() => checkComposition(unsafe,'employee'),/登录插件/)
  const noBrowser = dump.stdout.replace('- id: ui-sidebar-browser\n', '- id: removed-browser\n')
  assert.throws(() => checkComposition(noBrowser, 'employee'), /浏览器/)
})
