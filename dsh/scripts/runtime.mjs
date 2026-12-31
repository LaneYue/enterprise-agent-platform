import { mkdirSync, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createServer, isIPv4 } from 'node:net'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import { parseDocument } from 'yaml'
import { CREDENTIALS_FILENAME, parseCredentialsDocument } from '@deepseek-ai/dsh-credentials-local'
import { prepareBrand } from './branding.mjs'
import { validPersonalValue } from '../patches/personal-settings.mjs'

export const project = fileURLToPath(new URL('../../', import.meta.url))
export const installAnchor = join(project, 'dsh/package.json')
export const modules = join(project, 'node_modules')
export const template = join(project, 'dsh/profiles/employee')
const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const required = json(join(template, 'package.json')).dsh.profile.bundles
const retiredViewer = 'dsh-sidebar-superdoc-docx'
// Keep the persisted bundle name readable by the previous image. Only its
// installation-owned patch maps the profile to the individual DSH plugins.
const pluginVersions = json(join(project, 'plugins/office-ui/package.json')).dependencies
// Only older images allowed the employee to append official bundles.
const officialApps = new Set(['feishu','wecom','dingtalk','tencent-docs','tencent-meeting','notion','linear']
  .map(id => '@deepseek-ai/dsh-' + id))
const useApps = options => options.personal && options.managedApps && !options.existing && options.mode === 'employee'

export function settings(env = process.env) {
  if (!['', '0', '1'].includes(env.WORKTHINK_EXISTING_WEB ?? '')) throw new Error('WORKTHINK_EXISTING_WEB 只支持 0 或 1。')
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
  const dependencies = { ...json(installAnchor).dependencies, ...pluginVersions }
  for (const [name, version] of Object.entries(dependencies)) {
    const pkg = json(join(modules, name, 'package.json'))
    if (pkg.version !== version || pkg.name !== name) throw new Error('组件版本不符，请运行 npm ci。组件 ' + name)
    versions[name] = pkg.version
  }
  return versions
}

// Ignore the retired viewer only in its original slot. Leave old manifests intact for rollback.
function activeManifest(text) {
  const manifest = JSON.parse(text)
  const names = manifest.dsh?.profile?.bundles
  const index = required.length - 1
  if (Array.isArray(names) && names[index] === retiredViewer) names.splice(index, 1)
  return manifest
}

export function checkProfile({ home, existing }) {
  const dir = join(home, 'profiles/web')
  const file = join(dir, 'package.json')
  if (!existsSync(file)) throw new Error('尚无工作配置，请先运行 npm run setup。')
  const names = activeManifest(read(file)).dsh?.profile?.bundles
  const expected = existing ? required.slice(0, -1) : required
  if (!Array.isArray(names) || names.length !== expected.length ||
      names.some((name, index) => name !== expected[index])) {
    throw new Error('该目录不属于匹配的 workthink 配置。请指定独立的 WORKTHINK_HOME，原文件未修改。')
  }
  return dir
}

// In DSH, a profile-local node_modules wins over the installation map.
// Use a separate, dependency-free resolution root for the original
// bundles. Preferences, credentials, sessions and documents remain in place.
export function runtimeDirectory(options, create = false) {
  const original = checkProfile(options)
  // Keep the original Web manifest and DSH profile identity on upgrade.
  if (useApps(options)) {
    const dir = join(original, 'workthink-apps')
    const file = join(dir, 'package.json')
    if (!existsSync(dir)) {
      if (!create) return dir
      mkdirSync(dir, { mode:0o700 })
    }
    if (!lstatSync(dir).isDirectory() || existsSync(join(dir,'node_modules'))) {
      throw new Error('个人应用配置目录异常。')
    }
    if (create && readdirSync(dir).length === 0) {
      writeFileSync(file, read(join(template,'package.json')), {flag:'wx',mode:0o600})
    }
    if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error('个人应用清单不可用。')
    const previous = read(file)
    const names = activeManifest(previous).dsh?.profile?.bundles
    if (!Array.isArray(names) || required.some((name,i) => names[i] !== name) ||
        new Set(names).size !== names.length || names.slice(required.length).some(name => !officialApps.has(name))) {
      throw new Error('个人应用列表与当前版本不匹配。')
    }
    if (create && names.length > required.length) {
      // Remove only the optional suffix. Older images still need their viewer slot.
      const backup = file + '.' + randomUUID() + '.bak'
      writeFileSync(backup, previous, {flag:'wx',mode:0o600,flush:true})
      if (read(backup) !== previous) throw new Error('无法备份个人应用清单。')
      const manifest = JSON.parse(previous)
      manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => !officialApps.has(name))
      const temp = backup + '.tmp'
      writeFileSync(temp, JSON.stringify(manifest,null,2)+'\n', {flag:'wx',mode:0o600,flush:true})
      renameSync(temp,file)
    }
    return dir
  }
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
      JSON.stringify(activeManifest(read(pkg))) !== JSON.stringify(manifest) ||
      existsSync(join(dir, 'node_modules')) || existsSync(join(dir, 'cordis.patch.yml'))) {
    throw new Error('workthink-web 配置目录已被占用。请保留现有文件并检查目录。')
  }
  return dir
}

export async function resolvedWebProfile(options, create = false) {
  const { loadProfileDirectory } = await import('@deepseek-ai/dsh-app-boot')
  const original = checkProfile(options)
  const dir = runtimeDirectory(options, create)
  // The pinned bundle list was validated above. Avoid the DSH CLI profile
  // initializer: even a config dump rewrites the user's cordis.yml.
  let profile
  try {
    profile = loadProfileDirectory('dsh', original, installAnchor)
    if (dir !== original && existsSync(dir)) {
      const runtime = loadProfileDirectory('dsh', dir, installAnchor, { userLayer: false })
      profile = { ...runtime, patchPath: profile.patchPath, patches: profile.patches }
    } else if (dir !== original) {
      // The old profile may still own the plugin before we create the separate runtime.
      profile.layers = profile.layers.filter(layer => layer.packageName !== retiredViewer)
    }
  } catch {
    throw new Error('无法加载 Web 配置，请检查插件清单和个人设置的格式。')
  }
  const skippedBundles = profile.skippedBundles.filter(entry => entry.packageName !== retiredViewer)
  return { ...profile, dir, name: basename(dir), skippedBundles }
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
  else if (existsSync(dir) || [CREDENTIALS_FILENAME, 'sessions', '.dsh-login', 'cordis.patch.yml']
    .some(name => existsSync(join(home, name))) ||
    ['workspaces', 'documents', 'storages'].some(name =>
      existsSync(join(home, name)) && readdirSync(join(home, name)).length > 0)) {
    throw new Error('已有运行数据且配置不完整，请使用全新的 WORKTHINK_HOME 或从备份恢复。')
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  mkdirSync(join(home, 'documents'), { recursive: true, mode: 0o700 })
  for (const name of ['package.json', 'cordis.yml', 'cordis.patch.yml']) {
    const dest = join(dir, name)
    if (!existsSync(dest)) writeFileSync(dest, read(join(template, name)), { flag: 'wx', mode: 0o600 })
  }
  if (useApps(options)) runtimeDirectory(options,true)
  // Keep the default workspace local to this isolated instance. The profile
  // layer remains DSH-owned; machine-specific absolute paths stay outside Git.
  const local = join(dir, 'workthink-local.yml')
  if (!existsSync(local)) {
    writeFileSync(local, '- id: workspace-controller\n  config:\n    documentsDirectory: ' +
      JSON.stringify(join(home, 'documents')) + '\n', { flag: 'wx', mode: 0o600 })
  }
}

function basePatchFiles(options) {
  const dir = checkProfile(options)
  const overlay = options.existing
    ? join(project, 'plugins/office-ui/cordis.patch.yml')
    : options.localOverlay ?? join(dir, 'workthink-local.yml')
  const files = [overlay]
  if (process.env.WORKTHINK_OFFICE_EDITOR !== 'native') files.push(join(template, 'patches', 'office-fallback.yml'))
  if (options.personal) {
    if (options.existing) throw new Error('个人容器不能沿用共享 Web 数据。')
    files.push(join(project, 'infra/docker/permissions.yml'))
    if (!options.bundledPresets || !useApps(options)) files.push(join(project, 'infra/docker/personal-presets.yml'))
  }
  if (options.mode === 'employee') files.push(join(template, 'patches', 'office-identity.yml'))
  return files
}

export function patchFiles(options) {
  const files = basePatchFiles(options)
  if (options.mode === 'employee') {
    for (const file of ['office-native.yml', 'office-sidebar.yml']) {
      files.push(join(template, 'patches', file))
    }
    if (useApps(options)) files.push(join(template, 'patches', 'office-apps.yml'))
  }
  return files
}

export function childEnv({ home }, env = process.env) {
  return { ...env, DSH_HOME: home }
}

function bindHost(options) {
  if (!options.personal) return '127.0.0.1'
  if (!isIPv4(options.host) || options.host === '0.0.0.0') throw new Error('必须指定容器的独立 IPv4 地址。')
  return options.host
}

export function webArgs(options) {
  return ['--host', bindHost(options), '--port', String(options.port), '--no-open']
}

// Reject an accidental second launch before DSH writes its runtime root.
// DSH still performs the actual bind. Doctor can inspect a running instance.
export async function checkAvailablePort(options) {
  const { port } = options
  const probe = createServer(socket => socket.destroy())
  await new Promise((resolve, reject) => {
    probe.once('error', error => reject(error.code === 'EADDRINUSE'
      ? new Error('本机端口 ' + port + ' 已被占用。请检查是否已经启动了 workthink 或 DSH Web。')
      : error))
    probe.listen({ host:bindHost(options), port, exclusive:true }, () => probe.close(resolve))
  })
}

const displayConfig = value => value != null && Object.getPrototypeOf(value) === Object.prototype &&
  !Object.hasOwn(value, '__jsExpr')

// Cordis replaces a row's entire config. Keep the fields the display
// patches do not manage, including preferences for other sidebar tabs.
function displayOverrides(entries, patches) {
  return patches.map(patch => {
    if (!patch.config) return patch
    if (!['ui-settings', 'ui-chat', 'better-sidebar'].includes(patch.id)) {
      throw new Error('只可合并界面显示配置。')
    }
    const prior = entries.find(row => row.id === patch.id)?.config
    if (prior == null) return patch
    if (!displayConfig(prior)) throw new Error('显示配置必须是对象。')
    const config = { ...prior, ...patch.config }
    if (patch.id === 'better-sidebar') {
      config.tabsEnabled = { ...prior.tabsEnabled, ...patch.config.tabsEnabled }
    }
    return { ...patch, config }
  })
}

const legacyCommand = row => row.name === '@deepseek-ai/dsh-mcp-manager/server' &&
  row.config?.transport === 'stdio' && row.id === 'mcp-server-' + row.config.serverName && row.disabled !== true

const chatDefaults = {
  transcriptView: 'compact', collapseTiming: 'completion', foldedReplies: 'final',
  performanceUsage: 'compact', linkOpening: 'sidebar',
}

function validStoredChat(field, value) {
  if (field === 'linkOpening') return value === 'sidebar'
  if (field === 'transcriptView' && ['normal', 'expanded'].includes(value)) return true
  return validPersonalValue('ui-chat', field, value)
}

// Earlier managed images accepted these values before checking that the
// workspace could use them. Never repair an unknown permission into full access.
function personalRepairs(patches, entries) {
  const repairs = []
  for (const [id, field, fallback] of [
    ['permission', 'defaultPreset', 'read-only'],
    ['agent-preset-registry', 'selectedDefault', 'standard'],
    ['bash-sandbox', 'timeoutMs', 60000],
    ['bash-sandbox', 'maxOutputBytes', 64000],
  ]) {
    const index = patches.findLastIndex(row => row.id === id && row.config)
    const config = patches[index]?.config
    if (!config || !Object.hasOwn(config, field)) continue
    const valid = value => validPersonalValue(id, field, value, () => entries)
    if (!valid(config[field]) && valid(fallback)) repairs.push({ index, field, fallback })
  }
  // Cordis replaces the whole row, even for an old profile with one preference.
  const index = patches.findLastIndex(row => row.id === 'ui-chat' && Object.hasOwn(row, 'config'))
  if (index < 0) return repairs
  const chat = patches[index]?.config
  if (!displayConfig(chat)) repairs.push({ index, fallback: { ...chatDefaults } })
  else for (const [field, fallback] of Object.entries(chatDefaults)) {
    if (!validStoredChat(field, chat[field])) repairs.push({ index, field, fallback })
  }
  return repairs
}

function repairedPatches(patches, repairs, document) {
  const result = structuredClone(patches)
  for (const { index, field, fallback } of repairs) {
    if (field) {
      result[index].config[field] = fallback
      document?.setIn([index, 'config', field], fallback)
    } else {
      result[index].config = fallback
      document?.setIn([index, 'config'], document.createNode(fallback))
    }
  }
  return result
}

export async function composition(options, profile) {
  const { composeEntries, loadOverlayPatches, readProfilePatches } = await import('@deepseek-ai/dsh-app-boot')
  const files = patchFiles(options)
  const baseFiles = basePatchFiles(options)
  const display = files.slice(baseFiles.length)
  const context = {
    dir: profile.dir, name: profile.name, patchPath: profile.patchPath,
    home: options.home, installAnchor, overlayPaths: baseFiles,
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
  }
  try {
    // A launch overlay would keep the same id disabled even after the user
    // replaces a command with a URL. Model the native editable switch instead.
    const switches = useApps(options) ? composeEntries([profile.patches ?? []])
      .filter(legacyCommand).map(({ id }) => ({ id, disabled: true })) : []
    const effective = switches.length ? { ...profile, patches: [...profile.patches, ...switches] } : profile
    let base = readProfilePatches('dsh', context, effective)
    const defaults = composeEntries([base])
    if (!display.length) return { entries: defaults, files }
    const patches = display.flatMap(file => loadOverlayPatches('dsh', file))
    // Launch overlays lock native forms. Managed defaults live below the user layer.
    const editable = useApps(options) && options.bundledPresets
    const repairs = editable ? personalRepairs(profile.patches, defaults) : []
    if (repairs.length) {
      const patches = repairedPatches(effective.patches, repairs)
      base = readProfilePatches('dsh', context, { ...effective, patches })
    }
    const merged = displayOverrides(defaults, editable ? patches.filter(p => p.id !== 'ui-settings' && p.id !== 'ui-chat') : patches)
    // Preset personas take precedence over the deployment prefix, and Cordis replaces config as a whole.
    const identity = defaults.find(row => row.id === 'system-prompt').config.personaPrefix
    for (const { id, config } of defaults.filter(row => row.name === '@deepseek-ai/dsh-agent-preset')) {
      const persona = config.plugins.find(plugin => plugin.id === 'persona' && plugin.name === '@deepseek-ai/dsh-persona')
      if (!persona) continue
      const prefix = id === 'preset-cordis' ? identity + '\nYou help the user customize DeepSeek Harness itself.' : identity
      const plugins = config.plugins.map(plugin => plugin === persona
        ? { ...plugin, config: { ...plugin.config, prefix } }
        : plugin)
      merged.push({ id, config: { ...config, plugins } })
    }
    // Keep the launch guard only for entries outside the editable profile.
    if (useApps(options)) {
      for (const row of defaults.filter(legacyCommand)) merged.push({ id: row.id, disabled: true })
    }
    const entries = composeEntries([base, merged])
    if (isDeepStrictEqual(merged, patches)) return { entries, files, switches, repairs }
    return { entries, files: baseFiles, display: stringifyEntryYaml(merged), switches, repairs }
  } catch {
    // A parser error can quote personal settings.
    throw new Error('DSH 配置合并失败。请核对配置格式与显示偏好。')
  }
}

// Like DSH's plugin manager, append a separate {id, disabled} override. Both
// its editor and a later remove can then change it without a workspace restart.
function updatePersonalPatch(profile, switches, repairs) {
  const file = profile.patchPath
  try {
    if (!lstatSync(file).isFile()) throw Error()
    const before = read(file)
    const document = parseDocument(before, {
      customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }],
    })
    if (document.errors.length) throw document.errors[0]
    if (!isDeepStrictEqual(loadOptionalPatches('dsh', file), profile.patches)) throw Error()
    for (const row of switches) document.add(row)
    const expected = repairedPatches([...profile.patches, ...switches], repairs, document)
    const backup = file + '.' + randomUUID() + (repairs.length ? '.before-settings' : '.before-remote-mcp')
    const tmp = file + '.' + randomUUID() + '.tmp'
    writeFileSync(tmp, String(document), { flag: 'wx', mode: 0o600 })
    try {
      if (!isDeepStrictEqual(loadOptionalPatches('dsh', tmp), expected)) throw Error()
      writeFileSync(backup, before, { flag: 'wx', mode: 0o600 })
      if (read(backup) !== before || read(file) !== before) throw Error()
      renameSync(tmp, file)
    } finally {
      rmSync(tmp, { force: true })
    }
    profile.patches = expected
  } catch {
    if (repairs.length) throw new Error('无法安全修复旧版个人设置，已停止启动。请检查个人配置文件。')
    throw new Error('无法安全停用旧版个人 MCP 命令，已停止启动。请检查个人配置文件。')
  }
}

// Only startup writes the editable switch and the combined display layer.
export function startupPatches(profile, plan) {
  if (plan.switches?.length || plan.repairs?.length) updatePersonalPatch(profile, plan.switches, plan.repairs)
  if (!plan.display) return plan.files
  const file = join(profile.dir, 'workthink-display.generated.yml')
  const marker = '# workthink display preferences (generated)\n'
  if (existsSync(file)) {
    if (!lstatSync(file).isFile() || !read(file).startsWith(marker)) {
      throw new Error('显示配置文件名已被占用，原文件未修改。')
    }
    if (read(file) === marker + plan.display) return [...plan.files, file]
  }
  const tmp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, marker + plan.display, { mode: 0o600, flag: 'wx' })
  renameSync(tmp, file)
  return [...plan.files, file]
}

function hasLocalAdmin(entries, home) {
  const store = entries.find(row => row.id === 'credentials')
  const ref = entries.find(row => row.id === 'dsh-login')?.config?.password
  // Only the supported local store can be checked without starting DSH.
  if (store?.name !== '@deepseek-ai/dsh-credentials-local' || (store.disabled ?? false) !== false ||
      store.config?.path != null || store.config?.dshHome != null || typeof ref !== 'string') return false
  const file = join(home, CREDENTIALS_FILENAME)
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) return false
    const { refs } = parseCredentialsDocument(read(file), file)
    const records = JSON.parse(refs.get(ref + '_USERS'))
    return Array.isArray(records) && records.some(user => user?.isAdmin === true && !user.disabled &&
      user.username && user.salt && user.hash)
  } catch {
    // Never echo account records, credential parser errors or raw input.
    return false
  }
}

export async function preflight(options) {
  const versions = checkVersions()
  await prepareBrand(modules, { check: true })
  const { createRuntimeResolution } = await import('@deepseek-ai/dsh-app-boot')
  const profile = await resolvedWebProfile(options)
  if (profile.skippedBundles.length) throw new Error('存在未加载的 Web 组件。')
  if (profile.layers.some(layer => layer.packageName === retiredViewer)) throw new Error('检测到已停用的旧文档组件，请用 npm ci 恢复当前依赖。')
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: options.home })
  const selectedApps = useApps(options) ? activeManifest(read(join(profile.dir,'package.json'))).dsh.profile.bundles.slice(required.length) : []
  for (const name of [...required, ...Object.keys(pluginVersions), ...selectedApps]) {
    const found = resolution.entries.find(entry => entry.name === name)
    if (!found || realpathSync(found.packageDir) !== realpathSync(join(modules, name))) {
      throw new Error('运行时组件来源与锁定的安装不一致。组件 ' + name)
    }
  }
  const plan = await composition(options, profile)
  checkComposition(plan.entries, options)
  if (options.existing && !hasLocalAdmin(plan.entries, options.home)) {
    throw new Error('无法确认原 Web 管理员账号。已停止启动，请核对本地数据目录及备份。')
  }
  return { versions, profile, plan }
}

export async function verify(options) {
  return (await preflight(options)).versions
}

export function checkComposition(entries, options) {
  const { mode, port } = options
  if (!Array.isArray(entries)) throw new Error('缺少 Web 配置。')
  const row = id => {
    const matches = entries.filter(item => item.id === id)
    if (matches.length > 1) throw new Error('存在重复的 Web 组件 ' + id)
    return matches[0]
  }
  const startup = row('web-startup')
  const server = row('webserver')
  const config = server?.config ?? {}
  // Accept the pinned native expressions or the exact requested literals.
  // No !!js expression from a profile is evaluated during inspection.
  if (startup?.name !== '@deepseek-ai/dsh-web-app/startup' || (startup.disabled ?? false) !== false ||
      server?.name !== '@deepseek-ai/dsh-host-webserver' || (server.disabled ?? false) !== false ||
      (config.host !== bindHost(options) && !isDeepStrictEqual(config.host, { __jsExpr: "ctx.webStartup.host ?? '127.0.0.1'" })) ||
      (config.port !== port && !isDeepStrictEqual(config.port, { __jsExpr: 'ctx.webStartup.port ?? 3080' }))) {
    throw new Error('Web 配置与本机监听地址或指定端口不一致，已停止启动。')
  }
  for (const id of ['dsh-login', 'ui-chat', 'ui-approval', 'ui-attachment',
    'ui-deliverables', 'ui-user-questions', 'better-sidebar']) {
    if (!row(id) || row(id).disabled === true) throw new Error('缺少必要组件 ' + id)
  }
  // Check the package as well as the ID. A second ID can otherwise install
  // another request handler or publish a delivery twice.
  const installed = new Map()
  function collect(rows) {
    for (const item of rows) {
      if (typeof item?.name === 'string' && item.name.startsWith('@workthink/')) {
        if (installed.has(item.name)) throw new Error('存在重复的工作区插件 ' + item.name)
        installed.set(item.name, item)
      }
      const group = item?.group || item?.name === 'cordis:group' || item?.name === '@deepseek-ai/cordis-plugin-group'
      const children = group ? item.config : item?.config?.plugins
      if (Array.isArray(children)) collect(children)
    }
  }
  collect(entries)
  const plugin = (id, name, optional = false) => {
    const item = row(id)
    if (optional && !item && !installed.has(name)) return
    const disabled = item?.disabled ?? false
    if (!item || installed.get(name) !== item || (disabled !== false && !(optional && disabled === true))) {
      throw new Error('缺少必要组件或组件来源不符 ' + id)
    }
    installed.delete(name)
  }
  for (const name of ['workbench', 'models', 'skills', 'enterprise-tools', 'apps', 'delivery']) {
    plugin('workthink-' + name, '@workthink/' + name)
  }
  plugin('workthink-discovery', '@workthink/skills/discovery')
  plugin('workthink-office-editor', '@workthink/office-editor', true)
  if (options.managed) plugin('workthink-official', '@workthink/models/official')
  if (installed.size) throw new Error('不可同时加载旧工作区插件或未知组件。')
  const login = row('dsh-login')
  if (options.personal) {
    const policy = row('permission')
    const selected = policy?.config?.defaultPreset
    const selectable = useApps(options) && ['read-only','workspace-write','danger-full-access'].includes(selected) &&
      policy.config.presets?.[selected]?.sandbox === selected
    if (!policy || policy.disabled || (selected !== 'personal' && !selectable) ||
        policy.config.presets?.personal?.sandbox !== 'danger-full-access' ||
        policy.config.presets.personal.approval !== 'ask') {
      throw new Error('个人容器的执行配置未正确加载。')
    }
    if (login.config?.autoTrustHosts !== false || login.config?.remoteWebUiCompat !== false ||
        !isDeepStrictEqual(login.config?.trustedHosts, { __jsExpr: "[ctx.webServer.host + ':' + ctx.webServer.port]" })) {
      throw new Error('个人容器的访问地址配置未正确加载。')
    }
  }
  const browser = row('ui-sidebar-browser')
  if (browser?.name !== '@deepseek-ai/dsh-client-ui-sidebar-browser' || browser.disabled !== false) {
    throw new Error('右侧浏览器未启用。')
  }
  if (login.name !== '@islibaodong/dsh-login' || (login.disabled ?? false) !== false ||
      login.config?.enabled !== true || login.config?.takeOverWebRuntime !== true ||
      (Object.hasOwn(login.config, 'apiBridgeAuth') && login.config.apiBridgeAuth !== true) ||
      row('web-runtime')?.disabled !== true || row('ui-brand-official')?.disabled !== true) {
    throw new Error('登录插件或品牌配置未启用。已停止启动。')
  }
  const tabs = row('better-sidebar').config?.tabsEnabled
  const codeView = row('ui-settings')?.config?.enabled
  const editable = useApps(options) && options.bundledPresets
  const chat = row('ui-chat').config
  const validChat = displayConfig(chat) && Object.entries(chatDefaults).every(([field, value]) =>
    editable ? validStoredChat(field, chat[field]) : chat[field] === value)
  if (mode === 'employee' && (!validChat || (codeView !== false && !(editable && codeView === true)) ||
      row('ui-sidebar-terminal')?.disabled !== true || row('ui-plugin-manager')?.disabled !== !useApps(options) ||
      (useApps(options) && row('client-ui-connectors')?.name !== '@deepseek-ai/dsh-client-ui-connectors') ||
      tabs?.['terminal-bottom'] !== false || !tabs.browser || !tabs.files || !tabs.editor)) {
    throw new Error('员工显示配置未正确合并。')
  }
}
