import { existsSync, lstatSync, mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

// DSH rejects the entire command if any additional root is missing or aliased.
export function managedSandbox(home) {
  const roots = []
  const pipx = existsSync(join(home, '.local/pipx')) ? '.local/pipx' : '.local/share/pipx'
  for (const path of ['.workthink/skills', '.venv', '.local/bin', '.local/lib/node_modules',
    pipx, '.local/share/man', '.local/state/pipx', '.config/matplotlib']) {
    let dir = home
    try {
      for (const part of path.split('/')) {
        dir = join(dir, part)
        const entry = lstatSync(dir, { throwIfNoEntry: false })
        if (!entry) mkdirSync(dir, { mode: 0o700 })
        else if (!entry.isDirectory()) throw Error()
      }
      roots.push(dir)
    } catch {
      console.warn('个人工具目录不可用，未授予写入权限。', path)
    }
  }
  return { mode: 'workspace-write', workspaceRoot: join(home, '.workthink/documents'), additionalWritableRoots: roots }
}

// The platform doctor mounts a disposable home and uses the installed DSH runner.
if (import.meta.main) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: Sandbox } = await import('@deepseek-ai/dsh-sandbox-local')
  const home = mkdtempSync('/home/workthink/check-')
  const policy = managedSandbox(home)
  mkdirSync(policy.workspaceRoot)
  const sandbox = new Sandbox(new Context(), Sandbox.Config({}))
  const { argv } = await sandbox.confine(['/bin/bash', '-ec',
    'echo ok > done && echo ok > ../skills/check && ! touch ../outside'], policy)
  const result = spawnSync(argv[0], argv.slice(1), { cwd: policy.workspaceRoot, timeout: 5000 })
  if (result.status !== 0 || existsSync(join(home, '.workthink/outside'))) throw Error('Sandbox check failed')
  const { runner, enforcement } = await sandbox.describe()
  console.log(runner, enforcement)
}
