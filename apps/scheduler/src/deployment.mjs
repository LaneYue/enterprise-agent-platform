import { randomBytes } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { isIPv4 } from 'node:net'
import { networkError } from './network-pool.mjs'
import { transaction } from '../../platform/src/shared.mjs'
import { importPersonalModels } from './personal-models.mjs'

export const root = fileURLToPath(new URL('../../../', import.meta.url))
// Versioned tags let us build a release alongside the previous pilot.
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('项目版本号无效。')
export const releaseVersion = version
export const managedImage = 'workthink-managed:v' + releaseVersion
export const gatewayImage = 'workthink-control:v' + releaseVersion
const schema = ['schema','admin','mcp','groups','onboarding','maintenance','legacy'].map(name=>
  readFileSync(new URL('../../platform/src/'+name+'.sql',import.meta.url),'utf8')).join('\n')
const secret = () => randomBytes(32).toString('hex')
const keyNames = ['dbOwner', 'dbWeb', 'userKey', 'adminKey']

export function privateIPv4(value) {
  return typeof value==='string' && isIPv4(value) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(value)
}

function detectRelayBridge() {
  try {
    const value = execFileSync('docker', ['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}'],
      { encoding:'utf8', timeout:5000 }).trim()
    if (privateIPv4(value)) return value
  } catch {}
  throw Error('Linux 部署无法确认 Docker 网桥地址，请设置 WORKTHINK_RELAY_BRIDGE。')
}

function persistDeployment(file, value) {
  const temporary = file + '.' + process.pid + '.tmp'
  writeFileSync(temporary, JSON.stringify(value), {flag:'wx', mode:0o600})
  renameSync(temporary, file)
}

// All deployments are local. The browser cannot supply a stack name, an
// image, an executable, a port, a volume, or a Docker flag.
export function deployment(env = process.env, create = false) {
  const stack = env.WORKTHINK_STACK || 'dev'
  if (!/^[a-z][a-z0-9-]{0,20}$/.test(stack)) throw new Error('请使用小写字母开头的独立部署标识。')
  const state = join(root, '.local', 'platform', stack)
  const file = join(state, 'deployment.json')
  if (!existsSync(file)) {
    if (!create) throw new Error('请先启动平台。')
    const port = Number(env.WORKTHINK_PLATFORM_PORT || 3090)
    if (!validPort(port)) throw new Error('平台端口应在 1024 至 65535 之间，避开管理后台 3080。')
    mkdirSync(state, { recursive:true, mode:0o700 })
    const keys = Object.fromEntries(keyNames.map(name => [name, secret()]))
    const relayBridge = env.WORKTHINK_RELAY_BRIDGE ?? (process.platform==='linux' ? detectRelayBridge() : undefined)
    if (relayBridge!==undefined && !privateIPv4(relayBridge)) throw Error('请指定 Docker 网桥的私有 IPv4 地址。')
    writeFileSync(file, JSON.stringify({port, ...keys, ...(relayBridge ? {relayBridge} : {})}), {flag:'wx', mode:0o600})
  }
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  if (!validPort(stored.port) || !keyNames.every(name => /^[a-f0-9]{64}$/.test(stored[name]))) {
    throw new Error('本地部署记录损坏。请恢复该部署的备份。')
  }
  if (env.WORKTHINK_PLATFORM_PORT && Number(env.WORKTHINK_PLATFORM_PORT) !== stored.port) {
    throw new Error('端口与既有部署不符，请保留原端口或另设 WORKTHINK_STACK。')
  }
  const configuredBridge=stored.relayBridge
  if (configuredBridge!==undefined && !privateIPv4(configuredBridge)) throw Error('部署记录中的 Docker 网桥地址无效。')
  const requestedBridge=env.WORKTHINK_RELAY_BRIDGE
  if (requestedBridge!==undefined && !privateIPv4(requestedBridge)) throw Error('请指定 Docker 网桥的私有 IPv4 地址。')
  if (configuredBridge && requestedBridge && configuredBridge!==requestedBridge)
    throw Error('Docker 网桥地址与部署记录不符，请保留已登记地址。')
  const relayBridge=requestedBridge ?? configuredBridge ?? (process.platform==='linux' ? detectRelayBridge() : undefined)
  if (create && relayBridge && !configuredBridge) persistDeployment(file,{...stored,relayBridge})
  const localOrigin='http://127.0.0.1:'+stored.port
  const lanFile=join(state,'lan-ip')
  const lanIP=existsSync(lanFile)?readFileSync(lanFile,'utf8').trim():undefined
  if (lanIP!==undefined && !privateIPv4(lanIP)) throw Error('员工入口需要指定内网 IPv4 地址。')
  return { ...stored, state, stack, relayBridge, project:'wt-' + stack, localOrigin, lanIP,
    origin:lanIP?'https://'+lanIP+':'+stored.port:localOrigin }
}

function validPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 3080
}

export function docker(args, { env = process.env, timeout = 45000, input, stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', args, {cwd:root, env, windowsHide:true, timeout,
      encoding:'utf8', maxBuffer: 8 * 1024 * 1024}, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim())
      // Raw docker errors may contain arguments or environment values.
      const missing = /no such (object|volume|container|network|image)|(?:network|volume) \S+ not found/i.test(stderr)
      const failure = new Error('Docker ' + args[0] + ' 操作失败。')
      failure.code = networkError(args,stderr) ?? (missing ? 'not_found' : 'docker_failed')
      if (error.killed) failure.code = 'docker_timeout'
      reject(failure)
    })
    if (stream) {
      child.stdout.pipe(process.stdout, {end:false})
      child.stderr.pipe(process.stderr, {end:false})
    }
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

export function compose(cfg, args, opts = {}) {
  return docker(['compose', '-p', cfg.project, '-f', 'infra/docker/platform.yaml',
    ...(cfg.lanIP?['-f','infra/docker/lan.yaml']:[]), ...args], {
    ...opts, env:{ ...process.env, WT_LAN_IP:cfg.lanIP, WT_STATE:cfg.state, WT_PORT:String(cfg.port), WT_DB_OWNER_PASSWORD:cfg.dbOwner,
      WT_DB_WEB_PASSWORD:cfg.dbWeb, WT_USER_KEY:cfg.userKey, WT_GATEWAY_IMAGE:cfg.gatewayImage??gatewayImage },
  })
}

export async function database(cfg) {
  const address = await compose(cfg, ['port', 'db', '5432'])
  const match = /^127\.0\.0\.1:(\d+)$/.exec(address)
  if (!match) throw new Error('平台数据库未绑定到本机回环地址。')
  const pool = new pg.Pool({ host:'127.0.0.1', port:Number(match[1]), user:'wt_owner',
    password:cfg.dbOwner, database:'workthink', max:8, connectionTimeoutMillis:4000, statement_timeout:10000 })
  pool.on('error', () => console.error('数据库连接中断。'))
  return pool
}

export async function migrate(pool, cfg) {
  await transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(803104)')
    const found = await db.query("SELECT 1 FROM pg_roles WHERE rolname='wt_web'")
    if (!found.rowCount) {
      if (!/^[a-f0-9]{64}$/.test(cfg.dbWeb)) throw new Error('部署记录不完整。')
      await db.query("CREATE ROLE wt_web LOGIN PASSWORD '" + cfg.dbWeb + "'")
    }
    await db.query(schema)
    await importPersonalModels(db,cfg)
  })
}
