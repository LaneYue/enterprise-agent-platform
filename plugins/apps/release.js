import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

// Only the image determines executables and guides. CLI releases carry no URL or user config.
export const official = new Map([
  ['notion', {title:'Notion',endpoint:'https://mcp.notion.com/mcp'}],
  ['linear', {title:'Linear',endpoint:'https://mcp.linear.app/mcp'}],
  ['tencent-docs', {title:'腾讯文档',endpoint:'https://docs.qq.com/openapi/mcp'}],
  ['feishu', {title:'飞书',program:'lark-cli'}],
  ['wecom', {title:'企业微信',program:'wecom-cli'}],
  ['dingtalk', {title:'钉钉',program:'dws'}],
  ['tencent-meeting', {title:'腾讯会议',program:'tmeet'}],
])
const reservedTitles = new Set([...official.keys(),...[...official.values()].map(({title})=>title.toLowerCase())])
export const isCli = app => app.kind==='official' && !!official.get(app.id)?.program
export const sha = value => createHash('sha256').update(value).digest('hex')
export const serverName = app => app.kind === 'official' ? app.id : 'workthink-' + app.id
export const packageName = app => app.kind === 'official' ? '@deepseek-ai/dsh-' + app.id : '@workthink-app/' + app.id
export const accountKey = app => isCli(app) ? packageName(app) : 'mcp:' + serverName(app)
export const validId = id => typeof id === 'string' && /^[a-z][a-z0-9-]{1,19}$/.test(id) && !id.includes('--') && !id.endsWith('-')

function check(ok, message) {
  if (!ok) throw Error(message)
}

export const artwork = {icon:'assets/icon.png',preview:'assets/preview.png'}
export const maxArchive = 1024 * 1024
const sensitive = /-----BEGIN [\w ]*PRIVATE KEY|Bearer\s+[^\s]{10,}|(?:access_token|refresh_token|client_secret|api_key)\s*["']?\s*[:=]/i

function presentation(ui) {
  check(ui && typeof ui==='object' && !Array.isArray(ui) &&
    Object.keys(ui).every(k=>['description','accountTitle','connectLabel','connectHint','icon','preview'].includes(k)),
    '请按新版应用规范提供 ui 展示信息。')
  const result={}
  for(const [name,max] of Object.entries({description:120,accountTitle:48,connectLabel:24,connectHint:160})) {
    const value=ui[name]
    if(value===undefined&&name!=='description')continue
    check(typeof value==='string' && value.trim()===value && value.length>0 && value.length<=max &&
      value.isWellFormed() && !/[\p{C}<>]/u.test(value) && !sensitive.test(value),
      '应用展示文案只支持纯文本，请核对长度并移除标记、密钥和控制字符。')
    result[name]=value
  }
  for(const [role,path] of Object.entries(artwork)) {
    if(ui[role]===undefined)continue
    check(ui[role]===path,'应用图片仅支持包内的 '+path+'。')
    result[role]=path
  }
  return result
}

// A release is public metadata. Do not accept headers, credentials, startup
// commands or arbitrary package paths, even if a client bypasses the form.
export function manifest(input, lab = false) {
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(k => ['id','kind','title','endpoint','skill','ui','clientId','scope'].includes(k)),
    '应用包含不支持的字段。请移除密钥、脚本或其他非公开参数。')
  const { id, kind, skill = '', clientId='', scope='' } = input
  check(validId(id), '应用标识需为 2 至 20 个小写字母、数字或短横线，以字母开头。')
  const builtin = official.get(id)
  check(kind === 'official' ? !!builtin : kind === 'custom' && !builtin && !/^(workthink|dsh|sys)(-|$)/.test(id),
    '该应用标识已保留或当前版本不支持下发。')
  const title = input.title ?? builtin?.title
  check(typeof title === 'string' && title.trim() === title && title.length >= 1 && title.length <= 48 &&
    title.isWellFormed() && !/[\p{C}]/u.test(title) &&
    (builtin ? title === builtin.title : !reservedTitles.has(title.normalize('NFKC').toLowerCase())),
    '请填写有效且与官方应用不同的应用名称。')
  if (builtin?.program) {
    check(skill==='' && Object.keys(input).every(key=>['id','kind','title','skill'].includes(key)),
      '该应用使用员工镜像中的官方程序和技能，无需填写服务地址、授权参数或技能说明。')
    return {id,kind,title}
  }
  const raw = input.endpoint ?? builtin?.endpoint
  const invalid = '请使用可信的 HTTPS 服务地址，不能包含账号、密钥、参数、片段或平台端口。'
  check(typeof raw === 'string' && raw.length <= 1024 && !/[?#\\@$\s\x00-\x1f]/.test(raw), invalid)
  let url
  try { url = new URL(raw) } catch { throw Error(invalid) }
  const local = lab && url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) > 3091
  check(local || (url.protocol === 'https:' && url.hostname.includes('.') && !isIP(url.hostname) &&
    !/(^|\.)(localhost|internal|local)\.?$/.test(url.hostname) &&
    !['0','2375','2376','3080','3090','3091','5432'].includes(url.port)), invalid)
  check(!builtin || url.href === builtin.endpoint || local, '官方应用使用镜像内置的服务地址。')
  check(typeof clientId==='string'&&typeof scope==='string'&&(!builtin||(!clientId&&!scope))&&
    /^[a-zA-Z0-9._:-]{0,180}$/.test(clientId)&&scope.length<=512&&
    (!scope||/^[a-zA-Z0-9._:/-]+( [a-zA-Z0-9._:/-]+)*$/.test(scope)),
    '请核对公开的 OAuth 客户端 ID 和授权范围，多个范围用空格分隔。')
  check(builtin || ![...official.values()].some(({endpoint}) => endpoint === url.href),
    '请直接选择对应的官方应用。')
  check(typeof skill === 'string' && skill.isWellFormed() && !skill.includes('\0') &&
    Buffer.byteLength(skill) <= 32768 && !sensitive.test(skill),
    '技能说明限 32 KiB，请勿包含密钥、令牌或登录信息。')
  check(!builtin||input.ui===undefined,'官方应用使用内置界面。')
  return { id, kind, title, endpoint:url.href, skill:skill.trim(), ...(!builtin?{ui:presentation(input.ui)}:{}),
    ...(clientId?{clientId}:{}),...(scope?{scope}:{}) }
}

export const identity = app => JSON.stringify([app.id,app.kind,app.endpoint,app.clientId,app.scope])
export const credentialKey = app => 'mcp-client/'+serverName(app)+
  (app.kind==='official'?'':'-'+sha(identity(app)).slice(0,24))

// A closed template lets the installer verify every file, including the entry,
// without importing executable code from a writable employee volume.
export function bundleFiles(app, revision, assets = {}) {
  const name = packageName(app)
  const pkg = { name, version:revision + '.0.0', type:'module', main:'./index.js',
    dsh:{ manifestVersion:1, bundle:{ patch:'./cordis.patch.yml' } }, workthinkFormat:2, workthink:app }
  const images={}
  for(const [role,path] of Object.entries(artwork)) {
    if(!app.ui[role])continue
    check(app.ui[role]===path && Buffer.isBuffer(assets[path]),'缺少应用图片 '+path+'。')
    images[path]=assets[path]
  }
  check(Object.keys(images).length===Object.keys(assets).length,'应用包含未声明的图片。')
  return {
    'package.json': JSON.stringify(pkg),
    'cordis.patch.yml': "- insert:\n    - id: " + serverName(app) + "\n      name: '" + name + "'\n",
    'index.js': "import { apply as register, inject } from '@workthink/apps/connector'\nexport { inject }\n" +
      "export const apply = ctx => register(ctx, " + JSON.stringify(app) + ")\n",
    ...(app.skill ? { 'SKILL.md':app.skill } : {}),
    ...images,
  }
}
