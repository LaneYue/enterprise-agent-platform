import { spawn } from 'node:child_process'
import { cli, childEnv, settings, verify, webArgs } from './runtime.mjs'

const config = settings()
await verify(config)
console.log('workthink · 仅在本机监听 ·', config.mode)
const child = spawn(process.execPath, [cli, ...webArgs(config)], {
  env: childEnv(config), cwd: config.home, stdio: 'inherit', windowsHide: true,
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { if (child.exitCode === null) child.kill(signal) })
}
child.on('close', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 0 : 1) })
