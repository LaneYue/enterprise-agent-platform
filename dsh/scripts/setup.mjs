import { prepareBrand } from './branding.mjs'
import { checkVersions, initProfile, modules, settings, verify } from './runtime.mjs'

const config = settings()
checkVersions()
const changed = await prepareBrand(modules)
initProfile(config)
await verify(config)
console.log('workthink 准备就绪。更新的安装文件数', changed.length)
console.log('启动命令 npm start')
