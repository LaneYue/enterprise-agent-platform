import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { initProfile, settings } from '../../dsh/scripts/runtime.mjs'
import { startWeb } from '../../dsh/scripts/start.mjs'

// Never infer the personal permission profile from a user-supplied host or
// the UI mode. Only this image entrypoint opts in, never the shared server.
if (process.platform !== 'linux' || !existsSync('/.dockerenv') || process.getuid() !== 1000 ||
    process.env.HOME !== '/home/workthink' || process.env.WORKTHINK_HOME !== '/home/workthink/.workthink' ||
    process.env.WORKTHINK_EXISTING_WEB === '1') {
  throw new Error('请在独立的 workthink 个人 Docker 容器内启动。')
}
const addresses = Object.values(networkInterfaces()).flat().filter(n => !n.internal && n.family === 'IPv4')
if (addresses.length !== 1) throw new Error('个人容器需要一个独立的 IPv4 网络。')
const config = { ...settings(), personal: true, host: addresses[0].address }
initProfile(config)
await startWeb(config)
