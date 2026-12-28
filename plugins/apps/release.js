import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

// The three pinned packages use DSH's native personal OAuth and MCP lifecycle.
// CLI-based official apps remain available through the existing personal UI.
export const official = new Map([
  ['notion', ['Notion', 'https://mcp.notion.com/mcp']],
  ['linear', ['Linear', 'https://mcp.linear.app/mcp']],
  ['tencent-docs', ['腾讯文档', 'https://docs.qq.com/openapi/mcp']],
])
const reserved = new Set([...official.keys(), 'feishu', 'wecom', 'dingtalk', 'tencent-meeting'])
const reservedTitles = new Set(['飞书','企业微信','钉钉','腾讯会议',...reserved,...[...official.values()].map(([name])=>name.toLowerCase())])
export const sha = value => createHash('sha256').update(value).digest('hex')
export const serverName = app => app.kind === 'official' ? app.id : 'workthink-' + app.id
export const packageName = app => app.kind === 'official' ? '@deepseek-ai/dsh-' + app.id : '@workthink-app/' + app.id
export const accountKey = app => 'mcp:' + serverName(app)
export const validId = id => typeof id === 'string' && /^[a-z][a-z0-9-]{1,19}$/.test(id) && !id.includes('--') && !id.endsWith('-')

function check(ok, message) {
  if (!ok) throw Error(message)
}

// A release is public metadata. Do not accept headers, credentials, startup
// commands or arbitrary package paths, even if a client bypasses the form.
export function manifest(input, lab = false) {
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(k => ['id','kind','title','endpoint','skill','tools','clientId','scope'].includes(k)),
    '应用包含不支持的字段。请移除密钥、脚本或其他非公开参数。')
  const { id, kind, skill = '', tools = [], clientId='', scope='' } = input
  check(validId(id), '应用标识需为 2 至 20 个小写字母、数字或短横线，以字母开头。')
  const builtin = official.get(id)
  check(kind === 'official' ? !!builtin : kind === 'custom' && !reserved.has(id) && !/^(workthink|dsh|sys)(-|$)/.test(id),
    '该应用标识已保留或当前版本不支持下发。')
  const title = input.title ?? builtin?.[0]
  check(typeof title === 'string' && title.trim() === title && title.length >= 1 && title.length <= 48 &&
    title.isWellFormed() && !/[\p{C}]/u.test(title) &&
    (builtin ? title === builtin[0] : !reservedTitles.has(title.normalize('NFKC').toLowerCase())),
    '请填写有效且与官方应用不同的应用名称。')
  const raw = input.endpoint ?? builtin?.[1]
  const invalid = '请使用可信的 HTTPS 服务地址，不能包含账号、密钥、参数、片段或平台端口。'
  check(typeof raw === 'string' && raw.length <= 1024 && !/[?#\\@$\s\x00-\x1f]/.test(raw), invalid)
  let url
  try { url = new URL(raw) } catch { throw Error(invalid) }
  const local = lab && url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) > 3091
  check(local || (url.protocol === 'https:' && url.hostname.includes('.') && !isIP(url.hostname) &&
    !/(^|\.)(localhost|internal|local)\.?$/.test(url.hostname) &&
    !['0','2375','2376','3080','3090','3091','5432'].includes(url.port)), invalid)
  check(!builtin || url.href === builtin[1] || local, '官方应用使用镜像内置的服务地址。')
  check(typeof clientId==='string'&&typeof scope==='string'&&(!builtin||(!clientId&&!scope))&&
    /^[a-zA-Z0-9._:-]{0,180}$/.test(clientId)&&scope.length<=512&&
    (!scope||/^[a-zA-Z0-9._:/-]+( [a-zA-Z0-9._:/-]+)*$/.test(scope)),
    '请核对公开的 OAuth 客户端 ID 和授权范围，多个范围用空格分隔。')
  check(builtin || ![...official.values()].some(([,endpoint]) => endpoint === url.href),
    '请直接选择对应的官方应用。')
  check(typeof skill === 'string' && skill.isWellFormed() && !skill.includes('\0') &&
    Buffer.byteLength(skill) <= 32768 && !/-----BEGIN [\w ]*PRIVATE KEY|Bearer\s+[^\s]{10,}|(?:access_token|refresh_token|client_secret|api_key)\s*["']?\s*[:=]/i.test(skill),
    '技能说明限 32 KiB，请勿包含密钥、令牌或登录信息。')
  check(Array.isArray(tools) && tools.length <= 64 && new Set(tools).size === tools.length &&
    tools.every(t => typeof t === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(t)),
    '工具名应为不重复的字母、数字、下划线或短横线。')
  return { id, kind, title, endpoint:url.href, skill:skill.trim(), tools:[...tools].sort(),
    ...(clientId?{clientId}:{}),...(scope?{scope}:{}) }
}

export const identity = app => JSON.stringify([app.id,app.kind,app.endpoint,app.clientId,app.scope])
export const credentialKey = app => 'mcp-client/'+serverName(app)+
  (app.kind==='official'?'':'-'+sha(identity(app)).slice(0,24))
export const compatible = (a,b) => identity(a)===identity(b) &&
  JSON.stringify(a.tools) === JSON.stringify(b.tools)

export function permits(app, tool) {
  return tool?.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true &&
    (!app.tools.length || app.tools.includes(tool.name))
}

// A closed template lets the installer verify every file, including the entry,
// without importing executable code from a writable employee volume.
export function bundleFiles(app, revision) {
  const name = packageName(app)
  const pkg = { name, version:revision + '.0.0', type:'module', main:'./index.js',
    dsh:{ manifestVersion:1, bundle:{ patch:'./cordis.patch.yml' } }, workthink:app }
  return {
    'package.json': JSON.stringify(pkg),
    'cordis.patch.yml': "- insert:\n    - id: " + serverName(app) + "\n      name: '" + name + "'\n",
    'index.js': "import { apply as register, inject } from '@workthink/apps/connector'\nexport { inject }\n" +
      "export const apply = ctx => register(ctx, " + JSON.stringify(app) + ")\n",
    ...(app.skill ? { 'SKILL.md':app.skill } : {}),
  }
}
