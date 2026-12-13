import { mkdirSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'
import { prepareBrand } from './branding.mjs'

export const project = fileURLToPath(new URL('../../', import.meta.url))
export const installAnchor = join(project, 'dsh/package.json')
export const modules = join(project, 'node_modules')
export const cli = join(modules, '@deepseek-ai/dsh/lib/bin.js')
export const template = join(project, 'dsh/profiles/employee')
const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const required = json(join(template, 'package.json')).dsh.profile.bundles

export function settings(env = process.env) {
  const existing = env.WORKTHINK_EXISTING_WEB === '1'
  if (existing && !env.WORKTHINK_HOME) throw new Error('沿用已有 Web 配置时必须明确指定 WORKTHINK_HOME。')
  const home = env.WORKTHINK_HOME || join(homedir(), '.workthink')
  if (!isAbsolute(home)) throw new Error('WORKTHINK_HOME 必须是绝对路径。')
  const port = env.WORKTHINK_PORT || '3080'
  if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error('WORKTHINK_PORT 应在 1024 至 65535 之间。')
  }
  const mode = env.WORKTHINK_MODE || 'employee'
  if (!['employee', 'developer'].includes(mode)) throw new Error('WORKTHINK_MODE 只支持 employee 或 developer。')
  return { home: resolve(home), port: Number(port), mode, existing }
}

export function checkVersions() {
  const versions = {}
  const { dependencies } = json(installAnchor)
  for (const [name, version] of Object.entries(dependencies)) {
    const pkg = json(join(modules, name, 'package.json'))
    if (pkg.version !== version || pkg.name !== name) throw new Error('组件版本不符，请运行 npm ci。组件 ' + name)
    versions[name] = pkg.version
  }
  return versions
}

export function checkProfile({ home, existing }) {
  const dir = join(home, 'profiles/web')
  const file = join(dir, 'package.json')
  if (!existsSync(file)) throw new Error('尚无工作配置，请先运行 npm run setup。')
  const names = json(file).dsh?.profile?.bundles
  const expected = existing ? required.slice(0, -1) : required
  if (!Array.isArray(names) || names.length !== expected.length ||
      names.some((name, index) => name !== expected[index])) {
    throw new Error('该目录不属于匹配的 workthink 配置。请指定独立的 WORKTHINK_HOME，原文件未修改。')
  }
  return dir
}

// In DSH, a profile-local node_modules wins over the installation map.
// Use a separate, dependency-free resolution root for the original five
// bundles. Preferences, credentials, sessions and documents remain in place.
export function runtimeDirectory(options, create = false) {
  const original = checkProfile(options)
  if (!options.existing) return original
  const dir = join(options.home, 'profiles', 'workthink-web')
  const pkg = join(dir, 'package.json')
  const manifest = {
    name: 'workthink-profile-runtime', private: true, dependencies: {},
    dsh: { profile: { bundles: required.slice(0, -1) } },
  }
  if (!existsSync(dir)) {
    if (!create) return dir
    mkdirSync(dir, { mode: 0o700 })
    writeFileSync(pkg, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
  if (lstatSync(dir).isSymbolicLink() || !existsSync(pkg) ||
      JSON.stringify(json(pkg)) !== JSON.stringify(manifest) ||
      existsSync(join(dir, 'node_modules')) || existsSync(join(dir, 'cordis.patch.yml'))) {
    throw new Error('workthink-web 配置目录已被占用。请保留现有文件并检查目录。')
  }
  return dir
}

export async function resolvedWebProfile(options) {
  const { loadProfileDirectory } = await import('@deepseek-ai/dsh-app-boot')
  const original = loadProfileDirectory('dsh', checkProfile(options), installAnchor)
  if (!options.existing) return original
  const dir = runtimeDirectory(options, true)
  const runtime = loadProfileDirectory('dsh', dir, installAnchor, { userLayer: false })
  return { ...runtime, patchPath: original.patchPath, patches: original.patches }
}

export function initProfile(options) {
  if (options.existing) {
    // Overlay the office plugin at launch, without writing into the original profile.
    checkProfile(options)
    return
  }
  const { home } = options
  const dir = join(home, 'profiles/web')
  const file = join(dir, 'package.json')
  // Refuse to adopt an existing DSH store or overwrite user preferences.
  if (existsSync(file)) checkProfile(options)
  else if (existsSync(dir) || existsSync(join(home, '.credentials.yaml')) ||
           existsSync(join(home, 'sessions')) || existsSync(join(home, '.dsh-login'))) {
    throw new Error('已有运行数据且配置不完整，请使用全新的 WORKTHINK_HOME 或从备份恢复。')
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  mkdirSync(join(home, 'documents'), { recursive: true, mode: 0o700 })
  for (const name of ['package.json', 'cordis.yml', 'cordis.patch.yml']) {
    const dest = join(dir, name)
    if (!existsSync(dest)) writeFileSync(dest, read(join(template, name)), { flag: 'wx', mode: 0o600 })
  }
  // Keep the default workspace local to this isolated instance. The profile
  // layer remains DSH-owned; machine-specific absolute paths stay outside Git.
  const local = join(dir, 'workthink-local.yml')
  if (!existsSync(local)) {
    writeFileSync(local, '- id: workspace-controller\n  config:\n    documentsDirectory: ' +
      JSON.stringify(join(home, 'documents')) + '\n', { flag: 'wx', mode: 0o600 })
  }
}

export function patchFiles(options) {
  const dir = checkProfile(options)
  const overlay = options.existing
    ? join(project, 'plugins/office-ui/cordis.patch.yml')
    : join(dir, 'workthink-local.yml')
  const files = [overlay]
  if (options.mode === 'employee') {
    for (const file of ['office-native.yml', 'office-sidebar.yml']) {
      files.push(join(template, 'patches', file))
    }
  }
  return files
}

export function cliOptions(options) {
  return ['--profile', 'web', ...patchFiles(options).flatMap(file => ['--patch', file])]
}

export function childEnv({ home }, env = process.env) {
  return { ...env, DSH_HOME: home }
}

export function webArgs(options) {
  return ['--host', '127.0.0.1', '--port', String(options.port), '--no-open']
}

export async function verify(options) {
  const versions = checkVersions()
  await prepareBrand(modules, { check: true })
  const { createRuntimeResolution, loadProfileDirectory } = await import('@deepseek-ai/dsh-app-boot')
  const profile = loadProfileDirectory('dsh', checkProfile(options), installAnchor, { userLayer: false })
  profile.dir = runtimeDirectory(options)
  if (profile.skippedBundles.length) throw new Error('存在未加载的 Web 组件。')
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: options.home })
  for (const name of required) {
    const found = resolution.entries.find(entry => entry.name === name)
    if (!found || realpathSync(found.packageDir) !== realpathSync(join(modules, name))) {
      throw new Error('运行时组件来源与锁定的安装不一致。组件 ' + name)
    }
  }
  const result = spawnSync(process.execPath, [cli, ...cliOptions(options), '--dump-config'], {
    env: childEnv(options), cwd: project, windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 8 << 20,
  })
  // Never log the user's composed profile: it can contain provider settings.
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('DSH 配置合并失败。请核对配置和插件版本。')
  checkComposition(result.stdout, options.mode)
  return versions
}

export function checkComposition(source, mode) {
  // Read DSH's native !!js fields as strings. Do not run profile expressions.
  const document = parseDocument(source, { logLevel: 'silent' })
  if (document.errors.length) throw new Error('合并配置无法解析。')
  const entries = document.toJS()
  if (!Array.isArray(entries)) throw new Error('缺少 Web 配置。')
  const row = id => entries.find(item => item.id === id)
  for (const id of ['dsh-login', 'workthink-office-ui', 'ui-chat', 'ui-approval', 'ui-attachment',
    'ui-deliverables', 'ui-user-questions', 'better-sidebar', 'dsh-sidebar-superdoc-docx']) {
    if (!row(id) || row(id).disabled === true) throw new Error('缺少必要组件 ' + id)
  }
  const login = row('dsh-login')
  const browser = row('ui-sidebar-browser')
  if (browser?.name !== '@deepseek-ai/dsh-client-ui-sidebar-browser' || browser.disabled !== false) {
    throw new Error('右侧浏览器未启用。')
  }
  if (login.name !== '@islibaodong/dsh-login' || (login.disabled ?? false) !== false ||
      login.config?.enabled !== true || login.config?.takeOverWebRuntime !== true ||
      row('web-runtime')?.disabled !== true || row('ui-brand-official')?.disabled !== true) {
    throw new Error('登录插件或品牌配置未启用。已停止启动。')
  }
  if (mode === 'employee' && (row('ui-chat').config?.transcriptView !== 'compact' ||
      row('ui-sidebar-terminal')?.disabled !== true || row('ui-plugin-manager')?.disabled !== true ||
      row('better-sidebar').config?.tabsEnabled?.['terminal-bottom'] !== false)) {
    throw new Error('员工显示配置未正确合并。')
  }
}
