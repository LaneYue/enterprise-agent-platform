import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'

// Optional, host-local outbound HTTP(S) proxy for personal containers.
// Never accepts browser input or embedded credentials. Existing containers
// keep their launch environment until recreated or upgraded.
export const proxyFile = 'workspace-proxy.json'

const allowedKeys = new Set(['url', 'http', 'https', 'noProxy'])
const loopbackNoProxy = ['localhost', '127.0.0.1', '::1', '[::1]']
const dockerHosts = ['host.docker.internal', 'gateway.docker.internal']
const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const loopbackV4 = new RegExp(`^127\\.${octet}\\.${octet}\\.${octet}$`)
const hostnameLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const controlOrSpace = /[\x00-\x20\x7f]/

const failure = message => Object.assign(new Error(message), { code: 'network_config' })

function isLoopbackOrUnspecified(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (mapped) {
    const hi = Number.parseInt(mapped[1], 16)
    const lo = Number.parseInt(mapped[2], 16)
    return (hi >>> 8) === 127 || (hi === 0 && lo === 0)
  }
  const bare = host.startsWith('::ffff:') ? host.slice(7) : host
  return bare === '0.0.0.0' || loopbackV4.test(bare)
}

function parseProxyUrl(value) {
  if (typeof value !== 'string') throw failure('代理地址必须是 http:// 或 https:// 字符串。')
  const trimmed = value.trim()
  if (!trimmed || controlOrSpace.test(trimmed)) throw failure('代理地址格式无效。')
  let parsed
  try { parsed = new URL(trimmed) } catch { throw failure('代理地址格式无效。') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw failure('代理仅支持 http:// 或 https:// 协议。')
  }
  if (parsed.username || parsed.password || trimmed.includes('@')) {
    throw failure('个人容器代理地址不得包含用户名或密码。')
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw failure('代理地址仅接受协议、主机与端口，不得附带路径或参数。')
  }
  if (!parsed.hostname || isLoopbackOrUnspecified(parsed.hostname)) {
    throw failure('个人容器代理地址不能指向本机回环或未指定地址。')
  }
  return parsed.origin
}

function validPort(text) {
  if (!/^[1-9]\d{0,4}$/.test(text)) return false
  const port = Number(text)
  return port >= 1 && port <= 65535
}

function validHostname(host) {
  const clean = host.replace(/\.$/, '')
  if (!clean || clean.length > 253) return false
  const labels = clean.split('.')
  if (labels.some(label => !hostnameLabel.test(label))) return false
  // Reject all-numeric last label that is not a valid IPv4 (e.g. 192.168.1.999).
  if (/^\d+$/.test(labels.at(-1))) return false
  return true
}

function parseNoProxyEntry(value) {
  if (typeof value !== 'string') throw failure('noProxy 条目必须是字符串。')
  const raw = value.trim()
  if (!raw || controlOrSpace.test(raw) || raw.includes(',')) {
    throw failure('noProxy 条目格式无效。')
  }
  if (raw === '*') throw failure('noProxy 不允许使用通配符 *；如需停用代理请移走配置文件。')
  if (raw.includes('://')) throw failure('noProxy 仅填写主机名、域名后缀或具体 IP，不得包含协议前缀。')
  if (raw.includes('/')) {
    throw failure('noProxy 不支持 CIDR 网段（如 192.168.0.0/16），请改写为具体 IP、主机名或域名后缀。')
  }

  let hostPart = raw
  let portPart
  if (raw.startsWith('[')) {
    const close = raw.indexOf(']')
    if (close < 2) throw failure('noProxy 中的 IPv6 地址格式无效。')
    const inner = raw.slice(1, close)
    const rest = raw.slice(close + 1)
    if (rest && (!rest.startsWith(':') || !validPort(rest.slice(1)))) {
      throw failure('noProxy 端口无效。')
    }
    if (isIP(inner) !== 6) throw failure('noProxy 中的 IPv6 地址格式无效。')
    const canonical = new URL('http://[' + inner + ']').hostname
    return rest ? canonical + rest : canonical
  }

  const firstColon = raw.indexOf(':')
  if (firstColon !== -1) {
    if (raw.indexOf(':', firstColon + 1) === -1) {
      hostPart = raw.slice(0, firstColon)
      portPart = raw.slice(firstColon + 1)
      if (!validPort(portPart)) throw failure('noProxy 端口无效。')
    } else {
      if (isIP(raw) !== 6) throw failure('noProxy 中的 IPv6 地址格式无效。')
      return new URL('http://[' + raw + ']').hostname
    }
  }

  let prefix = ''
  let bare = hostPart
  if (bare.startsWith('*.')) {
    prefix = '.'
    bare = bare.slice(2)
  } else if (bare.startsWith('.')) {
    prefix = '.'
    bare = bare.slice(1)
  }

  if (prefix) {
    if (isIP(bare) || !validHostname(bare)) throw failure('noProxy 域名后缀无效。')
    return (prefix + bare.replace(/\.$/, '')).toLowerCase() + (portPart ? ':' + portPart : '')
  }
  if (isIP(bare) === 4) {
    return bare + (portPart ? ':' + portPart : '')
  }
  if (!validHostname(bare)) throw failure('noProxy 主机名或 IP 无效。')
  return bare.replace(/\.$/, '').toLowerCase() + (portPart ? ':' + portPart : '')
}

export function parseWorkspaceProxy(text) {
  if (typeof text !== 'string') throw failure('代理配置内容无效。')
  let data
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw failure('workspace-proxy.json 不是有效的 JSON 文件。')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw failure('workspace-proxy.json 顶层必须是 JSON 对象。')
  }
  for (const key of Object.keys(data)) {
    if (!allowedKeys.has(key)) throw failure('workspace-proxy.json 包含未知配置项。')
  }
  const hasUrl = Object.hasOwn(data, 'url') && data.url !== undefined
  const hasHttp = Object.hasOwn(data, 'http') && data.http !== undefined
  const hasHttps = Object.hasOwn(data, 'https') && data.https !== undefined
  if (hasUrl && (hasHttp || hasHttps)) {
    throw failure('workspace-proxy.json 中 url 不能与 http/https 同时配置。')
  }
  if (!hasUrl && !hasHttp && !hasHttps) {
    throw failure('workspace-proxy.json 至少需要配置 url、http 或 https 之一。')
  }

  const http = hasUrl ? parseProxyUrl(data.url) : hasHttp ? parseProxyUrl(data.http) : undefined
  const https = hasUrl ? http : hasHttps ? parseProxyUrl(data.https) : undefined

  const noProxy = []
  if (Object.hasOwn(data, 'noProxy') && data.noProxy !== undefined) {
    if (!Array.isArray(data.noProxy)) throw failure('workspace-proxy.json 中的 noProxy 必须是字符串数组。')
    const seen = new Set()
    for (const item of data.noProxy) {
      const normalized = parseNoProxyEntry(item)
      if (!seen.has(normalized)) {
        seen.add(normalized)
        noProxy.push(normalized)
      }
    }
  }
  return { ...(http ? { http } : {}), ...(https ? { https } : {}), noProxy }
}

export async function readWorkspaceProxy(state) {
  let raw
  try {
    raw = await readFile(join(state, proxyFile), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw failure('无法读取个人容器代理配置文件。')
  }
  return parseWorkspaceProxy(raw)
}

export function workspaceProxyEnv(config, { project, relayBridge, workspaceBridge, lanIP } = {}) {
  if (!config) return {}
  const bypass = []
  const seen = new Set()
  const add = entry => {
    if (!entry) return
    const key = entry.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      bypass.push(entry)
    }
  }
  for (const entry of loopbackNoProxy) add(entry)
  for (const entry of dockerHosts) add(entry)
  if (project) add(project + '-gateway-1')
  if (relayBridge) add(relayBridge)
  if (workspaceBridge) add(workspaceBridge)
  if (lanIP) add(lanIP)
  for (const entry of config.noProxy ?? []) add(entry)

  const noProxy = bypass.join(',')
  return {
    ...(config.http ? { HTTP_PROXY: config.http, http_proxy: config.http } : {}),
    ...(config.https ? { HTTPS_PROXY: config.https, https_proxy: config.https } : {}),
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  }
}

export function proxyArgs(env) {
  return Object.entries(env).flatMap(([key, value]) => ['-e', key + '=' + value])
}
