import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { employeePluginManager, employeeConnectors } from '../patches/employee-apps.mjs'
import { oauthCallback } from '../patches/oauth-callback.mjs'
import { managedCompaction, managedPiAi } from '../patches/managed-models.mjs'
import { createOfficeInteractions, createOfficeLogin, loginWorkspace } from '../patches/office-interactions.mjs'
import { createConnectorNetwork, createConnectorSessionCheck, createPersonalConnectors } from '../patches/personal-connectors.mjs'
import { createPersonalSettings, validPersonalValue } from '../patches/personal-settings.mjs'

const assets = fileURLToPath(new URL('../branding/', import.meta.url))
const web = '@deepseek-ai/dsh-web-frontend/dist'
const text = file => readFileSync(file, 'utf8')
const hashes = JSON.parse(text(new URL('../patches/upstream.json', import.meta.url)))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

export function replaceOnce(input, before, after) {
  const pos = input.indexOf(before)
  if (pos < 0 || pos !== input.lastIndexOf(before)) throw new Error('模板锚点缺失或有多处匹配。请复核锁定的上游版本。')
  return input.slice(0, pos) + after + input.slice(pos + before.length)
}

function replaceSection(input, start, end, replacement) {
  const begin = input.indexOf(start)
  const stop = input.indexOf(end, begin)
  if (begin < 0 || stop < begin || begin !== input.lastIndexOf(start)) throw new Error('登录页模板已变化。')
  return replaceOnce(input, input.slice(begin, stop), replacement)
}

function loginView(js, logo) {
  const copy = text(join(assets, 'login.html')).trim()
  if (/[\x60]|\$\{|<script/i.test(copy)) throw new Error('登录页介绍只允许静态内容。')
  const icon = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,' + logo.toString('base64') + '">'
  js = replaceOnce(js, '</title>', '</title>\n  ' + icon)
  js = replaceOnce(js, '</style>', [
    '    .pane--light { --accent: #365ec1; }',
    '    .card button[type="submit"]:hover { background: #294faa; }',
    '    .card input::placeholder { color: #5c6981; }',
    '    @media (max-width: 880px) and (max-height: 760px) { .features { display: none; } }',
    '  </style>',
  ].join('\n'))
  js = replaceSection(js, '<header class="brand">', '<section class="pane pane--light">',
    copy + '\n      </div>\n    </section>\n    ')
  // Only adjust visible copy. Preserve the upstream form and request handlers.
  js = replaceSection(js, 'function renderLoginPage() {\n  return renderPage({', '    fields:', [
    'function renderLoginPage() {', '  return renderPage({',
    '    title: "登录 · WorkThink",', '    heading: "登录 WorkThink",',
    '    subtitle: "使用工作账号继续。",', '',
  ].join('\n'))
  return replaceSection(js, 'function renderSetupPage() {\n  return renderPage({', '    fields:', [
    'function renderSetupPage() {', '  return renderPage({',
    '    title: "初始化 · WorkThink",', '    heading: "初始化 WorkThink",',
    '    subtitle: "创建第一个管理员账号。",', '',
  ].join('\n'))
}

function loginInteractions(js) {
  js = 'import * as workspaceFs from "node:fs";\n' + js
  js = replaceOnce(js, 'const dir = join2(this.deps.workspaceRoot, sandboxSegment(username));',
    'const dir = this.deps.personalRoot(username);')
  js = replaceOnce(js, 'const provisioner = new DefaultWorkspaceProvisioner({\n    workspaceRoot,', [
    'const workspace = (' + loginWorkspace.toString().replaceAll('\r\n', '\n') + ')(',
    '    process.env.WORKTHINK_MANAGED === "1" && process.env.WORKTHINK_CONNECTOR_OWNER,',
    '    workspaceRoot, dataDir, sandboxSegment, join4, workspaceFs);',
    '  const provisioner = new DefaultWorkspaceProvisioner({',
    '    ...workspace,',
  ].join('\n'))
  // Resolve the live session on each request. Do not expose the cookie store,
  // a second credential verifier or any identity selected by the browser.
  const published = 'ctx.provide("dshLoginOwnership", ownership);'
  js = replaceOnce(js, published, published + '\n' + [
    '  if (process.env.WORKTHINK_OFFICE_EDITOR === "native" || process.env.WORKTHINK_MANAGED === "1") ctx.provide("workthinkOfficeLogin", (' +
      createOfficeLogin.toString().replaceAll('\r\n', '\n') + ')(',
    '    headers => {',
    '      const session = sessionFromHeaders(headers, store);',
    '      if (!session || process.env.WORKTHINK_MANAGED !== "1") return session?.user;',
    '      return { ...session.user, checkPlatform: signal => verifyWorkthinkConnectorToken(session.token, signal) };',
    '    }, ownership, workspace.personalRoot',
    '  ));',
  ].join('\n'))
  const init = 'const ownership = new OwnershipIndex(join4(dataDir, "ownership.json"));'
  js = replaceOnce(js, init, init + '\n  const interactions = (' +
    createOfficeInteractions.toString().replaceAll('\r\n', '\n') + ')(ownership, peerUser);')
  js = replaceOnce(js, 'createApiBridgeAuth({\n        store,', 'createApiBridgeAuth({\n        interactions,\n        store,')
  js = replaceOnce(js, 'if (!USER_ALLOWED.has(endpoint)) {',
    'if (!USER_ALLOWED.has(endpoint) && !deps.interactions?.accepts(request)) {')
  // Cordis proxies service methods. Match the actual registered property
  // when removing the original login hooks after a reload or partial start.
  for (const method of ['admit', 'dispatchRpc', 'openWireStream']) {
    js = replaceOnce(js, 'if (target.' + method + ' !== shadow) return;',
      'if (Object.getOwnPropertyDescriptor(target, "' + method + '")?.value !== shadow) return;')
  }
  return replaceSection(js, 'const uninstallAdmit = installAdmitShadow(', '      }, "dsh-login: dispatch-seam guard");', [
    'const gateway = tryGetService(fork, "typertGateway");',
    '        return interactions.install(gateway, [',
    '          () => installAdmitShadow(fork.connection, guardDeps, warnLog),',
    '          () => installDispatchShadows(gateway, guardDeps, warnLog),',
    '        ]);', '',
  ].join('\n'))
}

function loginConnectors(js) {
  const cryptoImport = 'import { randomBytes } from "node:crypto";'
  js = replaceOnce(js, cryptoImport, 'import { createHash as workthinkConnectorHash, randomBytes } from "node:crypto";\n' +
    'import { lookup as workthinkLookup } from "node:dns/promises";')
  js = replaceOnce(js, 'function createApiBridgeAuth(deps) {', [
    'const workthinkIntake = signal => readFile("/tmp/workthink-intake.json", {encoding:"utf8", signal});',
    'const verifyWorkthinkConnectorDigest = (' + createConnectorSessionCheck.toString().replaceAll('\r\n', '\n') + ')(workthinkIntake);',
    'const workthinkNetwork = (' + createConnectorNetwork.toString().replaceAll('\r\n', '\n') + ')(workthinkIntake, workthinkLookup);',
    'function verifyWorkthinkConnectorToken(token, signal) {',
    '  return verifyWorkthinkConnectorDigest(workthinkConnectorHash("sha256").update(token).digest("hex"), signal);',
    '}',
    'function createApiBridgeAuth(deps) {',
  ].join('\n'))
  const init = 'const ownership = new OwnershipIndex(join4(dataDir, "ownership.json"));'
  js = replaceOnce(js, init, init + '\n  ' + validPersonalValue.toString().replaceAll('\r\n', '\n') +
    '\n  const connectorAccess = (' +
    createPersonalConnectors.toString().replaceAll('\r\n', '\n') + ')(\n' +
    '    process.env.WORKTHINK_MANAGED, process.env.WORKTHINK_CONNECTOR_OWNER,\n' +
    '    () => ctx.get("configEditor")?.configuration() ?? [], process.env.WORKTHINK_RELAY_PORT, workthinkNetwork,\n' +
    '    (' + createPersonalSettings.toString().replaceAll('\r\n', '\n') + ')(id => ownership.lookup(id) === process.env.WORKTHINK_CONNECTOR_OWNER,\n' +
    '      () => ctx.get("configEditor")?.entries() ?? []), () => ctx.get("workthinkApps")\n' +
    '  );')
  js = replaceOnce(js, 'createApiBridgeAuth({\n        interactions,', 'createApiBridgeAuth({\n        connectorAccess,\n        interactions,')
  js = replaceOnce(js, '!deps.interactions?.accepts(request)) {',
    '!deps.interactions?.accepts(request) && !deps.connectorAccess.accepts(request.url?.split("?")[0].slice(5), user)) {')
  js = replaceOnce(js, 'if (request.method !== "POST") return next();', [
    'if (request.url?.startsWith("/api/workthink-apps/")) {',
    '  if (request.method !== "GET") return deny403(response);',
    '  const bytes = await deps.connectorAccess.picture(request.url, user, () => verifyWorkthinkConnectorToken(token));',
    '  if (!bytes) return deny403(response);',
    '  response.writeHead(200, {"content-type":"image/png","content-length":String(bytes.length),',
    '    "cache-control":"private, no-store","x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin"});',
    '  return response.end(bytes);',
    '}',
    'if (request.method !== "POST") {',
    '      if (deps.connectorAccess.refusesBundleFile(request.url, user)) return deny403(response);',
    '      if (deps.connectorAccess.checksBundleFile(request.url, user) &&',
    '          !await verifyWorkthinkConnectorToken(token)) return deny403(response);',
    '      return next();',
    '    }',
  ].join('\n'))
  const tag = 'Symbol("dsh-login.peer-user");'
  js = replaceOnce(js, tag, tag + '\nvar personalConnectorSessions = new WeakMap();')
  js = replaceOnce(js, '    tagPeer(peer, user);\n    peers.set(token, peer);',
    '    tagPeer(peer, user);\n    personalConnectorSessions.set(peer, token);\n    peers.set(token, peer);')
  js = replaceOnce(js, '  cache.set(key, wrapper);',
    '  personalConnectorSessions.set(wrapper, token);\n  cache.set(key, wrapper);')
  js = replaceOnce(js, 'const guardDeps = {\n      store,',
    'const guardDeps = {\n      connectorAccess,\n      store,')
  js = replaceOnce(js, 'function dispatchVerdict(endpoint, payload, peer, deps, warnedUnknown, warn) {\n  const user = peerUser(peer);', [
    'function liveConnectorOwner(peer, deps) {',
    '  if (!deps.connectorAccess.isOwner(peerUser(peer))) return false;',
    '  const token = personalConnectorSessions.get(peer);',
    '  const session = token === undefined ? undefined : deps.store.verify(token);',
    '  return deps.connectorAccess.isOwner({ username: session?.user, isAdmin: session?.isAdmin });',
    '}',
    'async function verifyConnectorOwner(peer, deps, signal) {',
    '  return liveConnectorOwner(peer, deps) &&',
    '    await verifyWorkthinkConnectorToken(personalConnectorSessions.get(peer), signal) && liveConnectorOwner(peer, deps);',
    '}',
    'function dispatchVerdict(endpoint, payload, peer, deps, warnedUnknown, warn) {',
    '  const user = peerUser(peer);',
    '  if (user !== void 0 && !user.isAdmin && deps.connectorAccess.handles(endpoint)) {',
    '    return liveConnectorOwner(peer, deps) && deps.connectorAccess.rpc(endpoint, payload?.args) ? "pass" : "deny";',
    '  }',
  ].join('\n'))
  js = replaceOnce(js, '    const result = await original.apply(this, args);\n    if (endpoint === WORKSPACE_FOLLOW_ENDPOINT)', [
    '    const user = peerUser(args[3]);',
    '    if (user !== void 0 && !user.isAdmin && deps.connectorAccess.scopedStream(endpoint)) {',
    '      const live = () => verifyConnectorOwner(args[3], deps, args[4]);',
    '      if (!await live()) throw deniedStreamError(endpoint);',
    '      const result = await original.apply(this, args);',
    '      return deps.connectorAccess.scopeStream(endpoint, result, live);',
    '    }',
    '    const result = await original.apply(this, args);',
    '    if (endpoint === WORKSPACE_FOLLOW_ENDPOINT)',
  ].join('\n'))
  js = replaceOnce(js, 'return deniedRpc();\n    return original.apply(this, args);', [
    'return deniedRpc();',
    '    const user = peerUser(args[3]);',
    '    if (user !== void 0 && !user.isAdmin && deps.connectorAccess.handles(args[0])) {',
    '      return deps.connectorAccess.authorizeRpc(args[0], () => original.apply(this, args),',
    '        () => verifyConnectorOwner(args[3], deps, args[2]), deniedRpc, args[1]?.args);',
    '    }',
    '    return original.apply(this, args);',
  ].join('\n'))
  return js
}

function docxViewer(input) {
  const patch = text(new URL('../patches/dsh-better-sidebar-0.34.1-docx.patch', import.meta.url))
  // The tree and chat must use the same session-scoped Office address.
  // Otherwise the same file gets two editors with independent drafts.
  const changes = patch.split(/\r?\n/).filter(line => /^[-+]\s+/.test(line))
  let output = input
  for (let i = 0; i < changes.length; i += 2) {
    const [removed, added] = changes.slice(i, i + 2)
    if (removed[0] !== '-' || added?.[0] !== '+') throw new Error('DOCX 补丁格式不匹配。')
    output = replaceOnce(output, removed.slice(1), added.slice(1))
  }
  if (sha(output) !== 'bec2e750109def5c0a04d96460aca6ad62f0df652f78157f09eae7ba5f7131f5') {
    throw new Error('DOCX 补丁与验收版本不一致。')
  }
  return output
}

// SuperDoc 0.1.0 pins requests to the origin root. Keep the workspace prefix
// even for the engine, whose dynamic import resolves against the CDN script.
function superDocPaths(js) {
  const anchor = 'const ASSET_BASE = '
  js = replaceOnce(js, anchor, 'const SIDEBAR_BASE = new URL("./sidebar/", document.baseURI).pathname;\n\t\t' + anchor)
  for (const route of ['superdoc/assets', 'superdoc/engine', 'superdoc/info', 'api/fs.read']) {
    js = replaceOnce(js, '"/sidebar/' + route + '"', 'SIDEBAR_BASE + "' + route + '"')
  }
  for (const route of ['file', 'superdoc/save']) {
    js = replaceOnce(js, 'return `/sidebar/' + route + '?', 'return `${SIDEBAR_BASE}' + route + '?')
  }
  return js
}

// With separate runtime and user directories the native editor already
// writes context.patchPath, but reads from context.dir. Read the same layer
// the loader uses so home-level edits keep the correct inherited prefix.
function configEditor(input) {
  const anchor = 'const profile = loadProfileDirectory("dsh", context.dir, context.installAnchor);'
  return replaceOnce(input, anchor, anchor +
    '\n\t\tif (profile.patchPath !== context.patchPath) profile.patches = loadOptionalPatches("dsh", context.patchPath) ?? [];')
}

function heroCopy(js) {
  // The distributed web client embeds its locale dictionary at build time.
  for (const [from, to] of [
    ['探索未至之境', 'WorkThink'], ['Into the Unknown', 'WorkThink'],
    ['描述你想要构建的内容, / 调用指令, @ 文件或对话', '描述要完成的工作，或拖入文件开始'],
    ['Describe what you want to build, / commands, @ files or sessions', 'Describe your task or drop files here'],
  ]) js = replaceOnce(js, '\x60' + from + '\x60', '\x60' + to + '\x60')
  return replaceOnce(
    js,
    '(0,react_jsx_runtime.jsxs)(\x60span\x60,{className:HeroShell_module_css_default.titleGroup,children:[(0,react_jsx_runtime.jsx)(\x60span\x60,{children:headline??t(\x60hero.headline\x60)}),headline===void 0&&(0,react_jsx_runtime.jsx)(\x60span\x60,{className:HeroShell_module_css_default.previewBadge,children:t(\x60hero.preview\x60)})]})',
    '(0,react_jsx_runtime.jsx)(\x60span\x60,{className:HeroShell_module_css_default.titleGroup,children:(0,react_jsx_runtime.jsx)(\x60span\x60,{children:headline??t(\x60hero.headline\x60)})})',
  )
}

function runningStatus(js, logo) {
  for (const [from, to] of [
    ['深度求索中', '正在处理中'],
    ['深度求索中，用时 {duration} ···', '正在处理中，用时 {duration} ···'],
    ['Deep diving', 'Working'],
    ['Deep diving for {duration} ···', 'Working for {duration} ···'],
  ]) js = replaceOnce(js, '\x60' + from + '\x60', '\x60' + to + '\x60')
  const paths = [...logo.toString('utf8').matchAll(/<path d="([^"]+)" fill="(#[0-9a-f]{6})"\/>/g)]
  if (paths.length !== 2 || paths.some(([, d]) => /[\x60\\]|\$\{/.test(d))) {
    throw new Error('品牌矢量图标结构无效。')
  }
  const [[, crownD, crownFill], [, arcD, arcFill]] = paths
  const whale = 'function RunningWhaleTail(){return(0,react_jsx_runtime.jsxs)(\x60span\x60,{className:ChatView_module_css_default.runningIcon,"aria-hidden":\x60true\x60,children:[(0,react_jsx_runtime.jsx)(\x60span\x60,{className:ChatView_module_css_default.runningWhaleAnimated}),(0,react_jsx_runtime.jsx)(\x60svg\x60,{className:ChatView_module_css_default.runningWhaleStill,width:\x60100%\x60,height:\x60100%\x60,viewBox:\x600 0 16 16\x60,fill:\x60none\x60,children:(0,react_jsx_runtime.jsx)(\x60path\x60,{d:REST_PATH,stroke:\x60currentColor\x60,strokeWidth:1})})]})}'
  const mark = 'function RunningWhaleTail(){return(0,react_jsx_runtime.jsx)(\x60span\x60,{className:ChatView_module_css_default.runningIcon,"data-workthink-running-mark":\x60\x60,"aria-hidden":\x60true\x60,children:(0,react_jsx_runtime.jsxs)(\x60svg\x60,{width:\x60100%\x60,height:\x60100%\x60,viewBox:\x600 0 192 192\x60,fill:\x60none\x60,children:[(0,react_jsx_runtime.jsx)(\x60path\x60,{"data-workthink-crown":\x60\x60,d:\x60' +
    crownD + '\x60,fill:\x60' + crownFill + '\x60}),(0,react_jsx_runtime.jsx)(\x60path\x60,{"data-workthink-arc":\x60\x60,d:\x60' +
    arcD + '\x60,fill:\x60' + arcFill + '\x60})]})})}'
  return replaceOnce(js, whale, mark)
}

function uiIcons(js) {
  const atom = '"think-outline":{size:16,svg:strokeWidth=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox=".75 .75 14.5 14.5" fill="none" stroke-width="${strokeWidth}"><path vector-effect="non-scaling-stroke" d="M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481Z" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z" stroke="currentColor"></path><path d="M8.86291 8.0002C8.86291 8.47549 8.47762 8.86087 8.00224 8.86087C7.52694 8.86087 7.1416 8.47549 7.1416 8.0002C7.1416 7.52485 7.52694 7.13953 8.00224 7.13953C8.47762 7.13953 8.86291 7.52485 8.86291 8.0002Z" fill="currentColor"></path></svg>`}'
  const bulb = '"think-outline":{size:16,svg:strokeWidth=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"><path vector-effect="non-scaling-stroke" d="M5.75 10.75C5.75 9.6 4.8 8.95 4.25 7.95C3.65 6.85 3.85 5.3 4.65 4.3C5.5 3.25 6.7 2.75 8 2.75C9.3 2.75 10.5 3.25 11.35 4.3C12.15 5.3 12.35 6.85 11.75 7.95C11.2 8.95 10.25 9.6 10.25 10.75" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M6 12.25H10" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M6.75 13.85H9.25" stroke="currentColor"></path></svg>`}'
  const oldChat = '"new-chat-outline":{size:16,svg:strokeWidth=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke-width="${strokeWidth}"><path vector-effect="non-scaling-stroke" d="M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M8 5V11" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M5 8H11" stroke="currentColor"></path></svg>`}'
  const sparkleChat = '"new-chat-outline":{size:16,svg:strokeWidth=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"><path vector-effect="non-scaling-stroke" d="M8.1 2.45C4.7 2.4 2.15 4.75 2.15 7.9C2.15 9.35 2.7 10.65 3.6 11.6L2.5 13.6L4.95 12.9C5.9 13.35 6.95 13.6 8.05 13.6C11.35 13.6 13.85 11.25 13.85 8.15" stroke="currentColor"></path><path d="M12.25 1.4L12.9 3.1L14.6 3.75L12.9 4.4L12.25 6.1L11.6 4.4L9.9 3.75L11.6 3.1L12.25 1.4Z" fill="#ff8621"></path></svg>`}'
  return replaceOnce(replaceOnce(js, atom, bulb), oldChat, sparkleChat)
}

// Skip the one-time upstream preview notice dialog while keeping model
// onboarding (`deepseek-official`) and provider settings intact.
function disableWelcomeNotice(js) {
  return replaceOnce(
    js,
    'if(!nativeShell)ctx.slots.inject(\x60settings.onboarding\x60,()=>ctx.slots.register({name:\x60settings.onboarding\x60,id:\x60welcome-notice\x60,order:-100,inject:welcomeInjected},WelcomeNotice));',
    '',
  )
}

function atomicWrite(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, bytes, { flag: 'wx' })
  renameSync(tmp, file)
}

// Never mutate linked package-store files in place. Validate every input
// before replacement. A rerun only accepts a known upstream or previous output.
export async function prepareBrand(modules, { check = false } = {}) {
  const logo = readFileSync(join(assets, 'mark.svg'))
  const transforms = {
    '@islibaodong/dsh-login/dist/index.js': js => loginConnectors(loginInteractions(loginView(js, logo))),
    '@deepseek-ai/dsh-api-gateway/lib/index.js': js => js,
    '@deepseek-ai/dsh-client-ui-layout/lib/client.js': js =>
      replaceOnce(js, 'const productTitle=\x60DeepSeek Harness\x60', 'const productTitle=\x60WorkThink\x60'),
    '@deepseek-ai/dsh-client-ui-conversation/lib/client.js': heroCopy,
    '@deepseek-ai/dsh-client-ui-chat/lib/client.js': js => runningStatus(js, logo),
    '@deepseek-ai/dsh-client-ui-primitives/lib/client.js': uiIcons,
    '@deepseek-ai/dsh-client-ui-settings-models/lib/client.js': disableWelcomeNotice,
    '@deepseek-ai/dsh-config-editor/lib/index.js': configEditor,
    '@deepseek-ai/dsh-compaction-basic/lib/index.js': js => managedCompaction(js, replaceOnce),
    '@deepseek-ai/dsh-llm-pi-ai/lib/index.js': js => managedPiAi(js, replaceOnce),
    '@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js': js => employeePluginManager(js, replaceOnce),
    '@deepseek-ai/dsh-client-ui-connectors/lib/client.js': js => employeeConnectors(js, replaceOnce),
    '@deepseek-ai/dsh-mcp-client/lib/index.js': js => oauthCallback(js, replaceOnce),
    'dsh-better-sidebar/lib/client.js': docxViewer,
    'dsh-sidebar-superdoc-docx/lib/client.js': superDocPaths,
    [web + '/index.html']: html => replaceOnce(
      replaceOnce(html, '<title>DeepSeek Harness</title>', '<title>WorkThink</title>'),
      'name="apple-mobile-web-app-title" content="DSH"', 'name="apple-mobile-web-app-title" content="WorkThink"'),
    [web + '/manifest.webmanifest']: data => JSON.stringify({
      ...JSON.parse(data), name: 'WorkThink', short_name: 'WorkThink',
    }, null, 2) + '\n',
    [web + '/favicon.svg']: () => logo,
    [web + '/favicon-dark.svg']: () => logo,
  }
  // Kit 0.2.5 / engine 0.2.4. Keep the upstream preview flag and all other callers unchanged.
  if (process.platform === 'linux' && process.arch === 'x64') {
    transforms['@deepseek-ai/libreoffice-kit/lib/editor.js'] = js => replaceOnce(js,
      'if (platformTarget()?.startsWith("linux-")) throw new Error("Native editing is unavailable',
      'if (platformTarget()?.startsWith("linux-") && !(process.env.WORKTHINK_MANAGED === "1" && ' +
      'process.env.WORKTHINK_OFFICE_EDITOR === "native" && ["docx", "xlsx", "pptx"].includes(request.format) && renderBackend === "raster")) ' +
      'throw new Error("Native editing is unavailable')
  }
  for (const [file, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192],
    ['icon-512.png', 512], ['icon-maskable-512.png', 512]]) {
    transforms[web + '/' + file] = () => file.startsWith('icon-maskable')
      ? sharp(logo, { density: 288 }).resize(384, 384)
        .extend({ top: 64, bottom: 64, left: 64, right: 64, background: '#ffffff' })
        .flatten({ background: '#ffffff' }).png().toBuffer()
      : sharp(logo, { density: 288 }).resize(size, size).png().toBuffer()
  }

  const manifest = join(modules, '.workthink-install.json')
  const prior = existsSync(manifest) ? JSON.parse(text(manifest)) : {}
  const changes = []
  const next = {}
  for (const [key, transform] of Object.entries(transforms)) {
    const file = join(modules, key)
    const current = readFileSync(file)
    const digest = sha(current)
    const original = digest === hashes[key]
    const copy = join(modules, '.workthink-upstream', hashes[key])
    if (!original && (digest !== prior[key] || !existsSync(copy) || sha(readFileSync(copy)) !== hashes[key])) {
      throw new Error('无法核对 ' + key + ' 的上游版本。请先用 npm ci 恢复依赖。')
    }
    const base = original ? current : readFileSync(copy)
    const output = Buffer.from(await transform(base.toString('utf8')))
    next[key] = sha(output)
    if (digest !== next[key]) changes.push({ file, output, current, copy, base, key })
  }
  if (check && changes.length) throw new Error('请运行 npm run setup。待处理文件数 ' + changes.length)
  if (!check && changes.length) {
    mkdirSync(join(modules, '.workthink-upstream'), { recursive: true })
    const applied = []
    try {
      for (const item of changes) {
        atomicWrite(item.copy, item.base)
        atomicWrite(item.file, item.output)
        applied.push(item)
      }
      atomicWrite(manifest, JSON.stringify(next, null, 2) + '\n')
    } catch (err) {
      for (const item of applied.reverse()) atomicWrite(item.file, item.current)
      throw err
    }
  }
  return changes.map(item => item.key)
}
