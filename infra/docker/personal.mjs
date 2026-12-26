import { join } from 'node:path'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { initProfile, settings } from '../../dsh/scripts/runtime.mjs'
import { startWeb } from '../../dsh/scripts/start.mjs'
import { managedSandbox } from '../../dsh/scripts/managed-sandbox.mjs'

// Never infer the personal permission profile from a user-supplied host or
// the UI mode. Only this image entrypoint opts in, never the shared server.
if (process.platform !== 'linux' || !existsSync('/.dockerenv') || process.getuid() !== 1000 ||
    process.env.HOME !== '/home/workthink' || process.env.WORKTHINK_HOME !== '/home/workthink/.workthink' ||
    process.env.WORKTHINK_EXISTING_WEB === '1') {
  throw new Error('请在独立的 workthink 个人 Docker 容器内启动。')
}
const addresses = Object.values(networkInterfaces()).flat().filter(n => !n.internal && n.family === 'IPv4')
if (addresses.length !== 1) throw new Error('个人容器需要一个独立的 IPv4 网络。')
const config = { ...settings(), personal: true, host: addresses[0].address,
  bundledPresets: true,
  managed: process.env.WORKTHINK_MANAGED==='1',
  managedApps:process.env.WORKTHINK_MANAGED==='1' && !!process.env.WORKTHINK_CONNECTOR_OWNER }
initProfile(config)
// Only hot-reloadable images use this overlay. Strip the legacy static
// section from a temporary copy, including the high-precedence default:
// otherwise DSH cannot save a changed default for a migrated employee.
if(config.managed){
  const port=Number(process.env.WORKTHINK_RELAY_PORT)
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('模型中继端口无效。')
  const input=join(config.home,'profiles/web/workthink-local.yml')
  const text=readFileSync(input,'utf8')
  const marker='# workthink managed model begin\n'
  const at=text.indexOf(marker)
  if(at!==-1&&(text.lastIndexOf(marker)!==at||!text.endsWith('# workthink managed model end\n')))
    throw Error('原模型配置段不完整，个人配置保持不变。')
  const base=at<0?text:text.slice(0,at)
  const generated=join(mkdtempSync('/tmp/workthink-runtime-'),'personal.yml')
  const adapters=readFileSync(new URL('./managed-models.yml',import.meta.url),'utf8')
    .replace('{RELAY_PORT}',String(port))
  const sandbox=config.managedApps && config.mode==='employee'
    ? '\n- id: sandbox-policy\n  config: '+JSON.stringify(managedSandbox(process.env.HOME))+'\n' : ''
  writeFileSync(generated,base.trimEnd()+'\n'+adapters+sandbox,{flag:'wx',mode:0o600})
  config.localOverlay=generated
}
await startWeb(config)
