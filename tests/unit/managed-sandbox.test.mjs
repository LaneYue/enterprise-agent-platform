import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempDisposableSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { workspaceWritableRoots } from '@deepseek-ai/dsh-sandbox'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import { managedSandbox } from '../../dsh/scripts/managed-sandbox.mjs'

function temporaryHome(t) {
  const tmp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), 'workthink-sandbox-'))
  t.after(() => tmp.remove())
  return tmp.path
}

test('managed workspace grants only tool directories and skills, never read-only writes', t => {
  const home = temporaryHome(t)
  const policy = SandboxPolicyService.Config(managedSandbox(home))
  assert.deepEqual(workspaceWritableRoots(policy).map(root => relative(home, root).replaceAll('\\', '/')), [
    '.workthink/documents', '.workthink/skills', '.venv', '.local/bin', '.local/lib/node_modules',
    '.local/share/pipx', '.local/share/man', '.local/state/pipx', '.config/matplotlib',
  ])
  assert.deepEqual(workspaceWritableRoots({ ...policy, mode: 'read-only' }), [])
  assert.deepEqual(managedSandbox(home), policy)
})

test('managed sandbox skips aliased parent directories without writing through them', t => {
  const home = temporaryHome(t)
  const privateDir = join(home, 'private')
  mkdirSync(privateDir)
  try { symlinkSync(privateDir, join(home, '.local'), 'junction') }
  catch (error) {
    if (error.code === 'EPERM') return t.skip('Host cannot create test junctions')
    throw error
  }
  t.mock.method(console, 'warn', () => {})
  const { additionalWritableRoots } = managedSandbox(home)
  assert(!additionalWritableRoots.includes(join(home, '.local/bin')))
  assert(!existsSync(join(privateDir, 'bin')))
  assert(additionalWritableRoots.includes(join(home, '.venv')))
})
