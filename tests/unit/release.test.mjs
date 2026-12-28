import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, globSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

test('release checks reject drift without writing and version updates preserve independent plugins', t => {
  const root = resolve(import.meta.dirname, '../..')
  const tmp = mkdtempDisposableSync(join(root, '.release-test-'))
  t.after(() => tmp.remove())
  const files = ['tools/release-version.mjs', 'package*.json', 'apps/*/package.json', 'dsh/package.json', 'plugins/*/package.json']
  for (const file of globSync(files, { cwd: root })) {
    const dest = join(tmp.path, file)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(join(root, file), dest)
  }
  const run = (...args) => spawnSync(process.execPath, ['tools/release-version.mjs', ...args], { cwd: tmp.path, encoding: 'utf8' })
  const read = file => JSON.parse(readFileSync(join(tmp.path, file)))
  const plugin = 'plugins/delivery/package.json'
  const original = read('package-lock.json')
  writeFileSync(join(tmp.path, plugin), JSON.stringify({ ...read(plugin), version: '6.1.2' }))
  assert.match(run('--check').stderr, /版本不一致/)
  assert.match(run('--write', 'v0.4.0').stderr, /版本号应为/)
  assert.deepEqual(read('package-lock.json'), original)
  const version = '0.4.0-rc.1'
  const update = run('--write', version)
  assert.equal(update.status, 0, update.stderr)
  const lock = read('package-lock.json')
  assert.equal(lock.version, version)
  assert.equal(lock.packages.dsh.dependencies['@workthink/office-ui'], version)
  assert.equal(lock.packages.dsh.dependencies['@deepseek-ai/dsh'], original.packages.dsh.dependencies['@deepseek-ai/dsh'])
  assert.equal(read('plugins/office-ui/package.json').dependencies['@workthink/delivery'], '6.1.2')
  assert.equal(lock.packages['plugins/delivery'].version, '6.1.2')
  const check = run('--check')
  assert.equal(check.status, 0, check.stderr)
})
