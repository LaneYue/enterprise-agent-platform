import { settings, verify } from './runtime.mjs'

const config = settings()
const versions = await verify(config)
console.log('workthink · 安装、品牌文件和 Web 配置检查通过')
for (const [name, version] of Object.entries(versions)) console.log(name, version)
console.log('界面模式', config.mode, '本机端口', config.port)
