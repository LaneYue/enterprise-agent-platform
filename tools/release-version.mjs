import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

const validVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.[1-9]\d*)?$/

const [mode, target] = process.argv.slice(2)
if (!(mode === '--check' && process.argv.length === 3 || mode === '--write' && process.argv.length === 4))
  throw Error('请运行 npm run release:check 或 npm run release:version -- 0.3.0。')

process.chdir(resolve(import.meta.dirname, '..'))
const files = new Map()
function read(path) {
  const data = JSON.parse(readFileSync(path, 'utf8'))
  files.set(path, { data, before: JSON.stringify(data) })
  return data
}

const root = read('package.json')
const version = target ?? root.version
if (!validVersion.test(version)) throw Error('版本号应为 0.3.0 或 0.3.0-rc.1 等格式。')
const lock = read('package-lock.json')
root.version = lock.version = lock.packages[''].version = version
const packages = {}
const plugins = {}
for (const path of globSync(root.workspaces.map(pattern => pattern + '/package.json'))) {
  const dir = dirname(path).split(sep).join('/')
  const pkg = packages[dir] = read(path)
  const entry = lock.packages[dir]
  const link = lock.packages['node_modules/' + pkg.name]
  if (entry?.name !== pkg.name || !link?.link || link.resolved !== dir)
    throw Error(`请核对 package-lock.json 中的工作区 ${pkg.name}。`)
  if (dir.startsWith('plugins/') && dir !== 'plugins/office-ui') {
    if (!validVersion.test(pkg.version)) throw Error(`${pkg.name} 版本号无效。`)
    plugins[pkg.name] = pkg.version
  } else pkg.version = version
  entry.version = pkg.version
}

const required = { dsh: { '@workthink/office-ui': version }, 'plugins/office-ui': plugins }
for (const [dir, deps] of Object.entries(required)) {
  const { dependencies } = packages[dir]
  for (const name of Object.keys(dependencies)) {
    if (name.startsWith('@workthink/') && !Object.hasOwn(deps, name)) throw Error(`${dir} 引用了未知工作区 ${name}。`)
  }
  for (const [name, value] of Object.entries(deps)) {
    if (!Object.hasOwn(dependencies, name)) throw Error(`${dir} 缺少依赖 ${name}。`)
    dependencies[name] = lock.packages[dir].dependencies[name] = value
  }
}

for (const [path, { data, before }] of files) {
  if (JSON.stringify(data) === before) continue
  if (mode === '--check') throw Error(`${path} 版本不一致，请运行 npm run release:version -- ${version}。`)
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
}
console.log(`WorkThink v${version} 版本已${target ? '同步' : '核对'}。`)
