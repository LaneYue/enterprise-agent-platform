// Inlined into dsh-login by prepareBrand.
export function createConnectorSessionCheck(readIntake, request = fetch) {
  return async (tokenHash, signal) => {
    if (typeof tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(tokenHash)) return false
    const deadline = AbortSignal.timeout(1800)
    const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline
    try {
      lifetime.throwIfAborted()
      const { host, id, generation, key } = JSON.parse(await readIntake(lifetime))
      lifetime.throwIfAborted()
      if (typeof host !== 'string' || !/^wt-[a-z][a-z0-9-]{0,20}-gateway-1$/.test(host) ||
          typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
          !Number.isInteger(generation) || generation < 0 || generation > 999999999 ||
          typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return false
      const url = 'http://' + host + ':3091/internal/' + id + '/' + generation + '/connector-session'
      const result = await request(url, {
        method: 'POST', headers: { authorization: 'Bearer ' + key },
        body: tokenHash, redirect: 'error', signal: lifetime,
      })
      await result.body?.cancel()
      return result.status === 204 && !lifetime.aborted
    } catch {
      // An older gateway, a denied route, or an intake that has not opened
      // yet cannot establish that the platform login is still active.
      return false
    }
  }
}

// Docker Desktop's host mappings need not match either workspace gateway.
// Native Linux may omit them. Other resolver errors cannot establish safety.
export function createConnectorNetwork(readIntake, lookup) {
  const addresses = async name => (await lookup(name, { all: true })).map(row => row.address)
  async function dockerAddresses(name) {
    try {
      return await addresses(name)
    } catch (error) {
      if (error.code === 'ENOTFOUND' || error.code === 'EAI_NONAME') return []
      throw error
    }
  }
  return async hostname => {
    const { host, bridge } = JSON.parse(await readIntake())
    if (!bridge || !host) throw Error('missing workspace network')
    const [gateway, desktop, router, targets] = await Promise.all([
      addresses(host), dockerAddresses('host.docker.internal'),
      dockerAddresses('gateway.docker.internal'), addresses(hostname),
    ])
    if (!gateway.length) throw Error('missing workspace gateway')
    return { blocked: [bridge, ...gateway, ...desktop, ...router], targets }
  }
}

export function createPersonalConnectors(managed, owner, readRows, relayPort, network, settings, apps = () => undefined) {
  const enabled = managed === '1' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(owner ?? '')
  const packageName = name => '@deepseek-ai/dsh-' + name
  const cliOperations = new Map([
    [packageName('feishu'), ['check', 'link-app', 'sign-in', 'sign-out']],
    [packageName('wecom'), ['check', 'connect']],
    [packageName('dingtalk'), ['check', 'sign-in', 'sign-out']],
    [packageName('tencent-meeting'), ['check', 'sign-in', 'sign-out']],
  ])
  const mcpOperations = ['connect', 'sign-out', 'retry']
  const mcpBundles = new Map(['notion', 'tencent-docs', 'linear'].map(name => ['mcp:' + name, packageName(name)]))
  const bundles = new Set([...cliOperations.keys(), ...mcpBundles.values()])
  const endpoints = new Set([
    ...settings?.endpoints ?? [],
    'connectors/watchServers', 'connectors/saveServer', 'connectors/removeServer', 'connectors/setServerEnabled',
    'mcpManager/probe',
    'connectorAccounts/watch', 'connectorAccounts/start', 'connectorAccounts/cancel',
    'pluginManager/listBundles', 'pluginManager/setBundleEnabled', 'pluginManager/readBundleDetail',
  ])
  const serverName = /^[A-Za-z0-9_-]{1,32}$/
  const reserved = /^(?:workthink|dsh|sys)(?:[-_]|$)/i
  const sensitiveHeader = /^(?:(?:proxy-)?authorization|(?:set-)?cookie|(?:x-)?(?:api-?key|auth-?token|access-?token|client-?secret))$/i
  const sensitiveQuery = /^(?:(?:xamz|xgoog).+|apikey|key|auth|authorization|authtoken|accesstoken|token|idtoken|refreshtoken|clientsecret|secret|password|signature|sig|credential|code)$/i
  const storedRef = /^(?:Bearer )?\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/

  const isOwner = user => enabled && user?.username === owner && user.isAdmin === false
  const accepts = (endpoint, user) => isOwner(user) && endpoints.has(endpoint)
  const safeName = name => typeof name === 'string' && serverName.test(name) &&
    !reserved.test(name) && !bundles.has(packageName(name.toLowerCase().replaceAll('_', '-')))
  const personalRow = (id, name) => safeName(name) && id === 'mcp-server-' + name
  function findPersonal(test) {
    try {
      return readRows().find(({ inserted, entry }) => {
        const { id, name, config } = entry.options
        return inserted && name === '@deepseek-ai/dsh-mcp-manager/server' &&
          personalRow(id, config?.serverName) && test(id, config)
      })?.entry.options.config
    } catch {
      return undefined
    }
  }
  const byId = id => findPersonal(row => row === id)
  const remote = name => findPersonal((_row, config) =>
    config.serverName === name && config.transport === 'streamable-http')
  const ownsOAuth = name => remote(name)?.oauth?.credentialKey === 'mcp-client/' + name

  function accountOperations(key) {
    if (typeof key !== 'string') return
    if (cliOperations.has(key)) return cliOperations.get(key)
    if (apps()?.account(key)) return mcpOperations
    if (mcpBundles.has(key) || (key.startsWith('mcp:') && ownsOAuth(key.slice(4)))) return mcpOperations
  }

  function visibleAccount(account) {
    if (!accountOperations(account.key)) return false
    const bundle = cliOperations.has(account.key) ? account.key : mcpBundles.get(account.key)
    return account.packageName === bundle
  }

  function urlHasSecret(url) {
    return !!(url.username || url.password || url.hash) ||
      [...url.searchParams.keys()].some(key => sensitiveQuery.test(key.replace(/[-_\s]/g, '')))
  }

  const protectedAddress = '此地址或端口属于平台或系统保留范围，请更换 MCP 服务地址。'
  const invalidAddress = '请输入有效的远程服务地址，公网请用 https://，公司内网可用 http://。'
  const privateV4 = /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/
  // DNS may return dotted mapped IPv4. Use the same canonical IPv6 form
  // for resolver answers, blocked peers and addresses from a URL.
  function address(host) {
    const bare = host.replace(/^\[|\]$|\.$/g, '').toLowerCase()
    if (!bare.includes(':')) return bare
    const ip = new URL('http://[' + bare + ']').hostname.slice(1, -1)
    const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/.exec(ip)
    if (!mapped) return ip
    return mapped.slice(1).flatMap(hex => [parseInt(hex, 16) >> 8, parseInt(hex, 16) & 255]).join('.')
  }
  function sensitive(host) {
    return /^(?:169\.254\.|0\.|fe[89ab][a-f\d]:|::$)/.test(host) ||
      /^(?:wt-.*-gateway-1|(?:host|gateway)\.docker\.internal)(?:\.|$)/.test(host)
  }
  function urlProblem(input) {
    if (typeof input !== 'string' || !/^https?:\/\//i.test(input) || input.includes('${')) return invalidAddress
    let url
    try { url = new URL(input) } catch { return invalidAddress }
    if (urlHasSecret(url) || input.includes('#')) {
      return '请从地址中移除账号、密钥参数和 # 片段，令牌请填入认证栏。'
    }
    const host = address(url.hostname)
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    if (sensitive(host) || [0, 3080, 3090, 3091, Number(relayPort)].includes(port)) return protectedAddress
    if (url.protocol === 'http:' && !privateV4.test(host) && !['localhost', '127.0.0.1', '::1'].includes(host)) {
      return '公网地址请使用 https://，http:// 仅支持公司内网 IP 或测试回环地址。'
    }
  }

  // Check both Docker peers on this workspace's current network, including
  // DNS aliases. No raw address or credential is reflected in a refusal.
  async function checkTarget(input) {
    const problem = urlProblem(input)
    if (problem) return problem
    const host = address(new URL(input).hostname)
    try {
      const { blocked, targets } = await network(host)
      const restricted = new Set(blocked.map(address))
      if (!targets.length || targets.map(address).some(ip => sensitive(ip) || restricted.has(ip))) return protectedAddress
    } catch {
      return '无法解析服务地址，请检查地址和网络连接后重试。'
    }
  }

  // The native remote form also sends empty placeholders for local fields.
  // Keep credential references scoped to this row. Upstream verifies that a
  // retained reference was actually used by its previous configuration.
  async function draftProblem(draft) {
    if (draft?.transport !== 'streamable-http' || (draft.command ?? '') !== '' || (draft.cwd ?? '') !== '' ||
        [draft.args, draft.env].some(value => value !== undefined && (!Array.isArray(value) || value.length))) {
      return '个人 MCP 仅支持远程服务，请填写服务地址，移除本地命令及其参数。'
    }
    if (!safeName(draft.name)) return '服务名称无效或为系统保留名称，请换用 1 至 32 位字母、数字、短横线或下划线。'
    const invalid = '请检查认证字段和请求头的格式，移除变量引用后重试。'
    const literal = value => typeof value === 'string' && !value.includes('${')
    if (typeof draft.token !== 'string' || ![draft.clientId, draft.scope].every(literal) ||
        !Array.isArray(draft.headers)) return invalid
    const prefix = ('MCP_' + draft.name + '_').toUpperCase().replaceAll('-', '_')
    const ownedRef = ref => ref === undefined || (typeof ref === 'string' && ref.startsWith(prefix))
    if (!ownedRef(draft.tokenRef)) return invalid
    for (const row of draft.headers) {
      if (!literal(row?.key) || typeof row.value !== 'string' || !ownedRef(row.ref)) return invalid
      if (row.secret !== true && sensitiveHeader.test(row.key.trim())) return '敏感请求头请勾选「作为密钥」后再保存。'
      if (row.secret !== true && !literal(row.value)) return invalid
    }
    return checkTarget(draft.url)
  }

  function rpc(endpoint, args) {
    if (settings?.endpoints.has(endpoint)) return settings.rpc(endpoint, args)
    switch (endpoint) {
      case 'connectors/watchServers':
      case 'connectorAccounts/watch':
        return true
      case 'connectors/saveServer':
        return args?.id === undefined || byId(args.id) !== undefined
      case 'connectors/removeServer':
        return byId(args?.id) !== undefined
      case 'connectors/setServerEnabled': {
        const config = byId(args?.id)
        return !!config && (args.enabled === false || config.transport === 'streamable-http')
      }
      case 'mcpManager/probe':
        return remote(args?.name) !== undefined
      case 'connectorAccounts/start':
        return accountOperations(args?.key)?.includes(args?.operation) === true
      case 'connectorAccounts/cancel':
        return accountOperations(args?.key) !== undefined
      case 'pluginManager/listBundles': {
        const names = args?.options?.names
        return Array.isArray(names) && names.length > 0 && names.length <= bundles.size &&
          names.every(name => bundles.has(name))
      }
      case 'pluginManager/setBundleEnabled':
        return bundles.has(args?.name) && !apps()?.owns(args.name)
      case 'pluginManager/readBundleDetail':
        return bundles.has(args?.name)
      default:
        return false
    }
  }

  function scopeResult(endpoint, result) {
    if (settings?.endpoints.has(endpoint)) return settings.scopeResult(endpoint, result)
    if (!result.ok) {
      const code = ['connectors/conflict', 'connectors/refused', 'forbidden'].includes(result.error.code) ?
        result.error.code : 'connectors/refused'
      const message = code === 'connectors/conflict' ? '应用连接已更新，请重新打开后再试。' : '应用连接操作失败，请检查连接配置后重试。'
      return { ok: false, error: { code, message, details: {} } }
    }
    if (endpoint === 'mcpManager/probe') {
      const { cleanupError, ...probe } = result.value
      if (!probe.ok) probe.message = '无法验证 MCP 服务，请检查服务地址、网络或授权后重试。'
      if (cleanupError !== undefined) probe.cleanupError = 'MCP 服务未能完成清理。'
      return { ok: true, value: probe }
    }
    if (endpoint === 'pluginManager/setBundleEnabled' && result.value?.error) {
      const { error, ...value } = result.value
      return { ok: true, value: { ...value, error: { code: error.code } } }
    }
    if (endpoint === 'pluginManager/listBundles' && Array.isArray(result.value)) {
      return { ok: true, value: result.value.map(({ source, error, ...bundle }) => {
        if (apps()?.owns(bundle.name)) return { ...bundle, workthinkManaged:true }
        return error ? { ...bundle, error: { code: error.code } } : bundle
      }) }
    }
    return result
  }

  function scopeRow({ raw, ...row }) {
    if (row.state === 'failed') row.error = 'MCP 服务无法启动，请检查连接配置。'
    // Keep Settings and Delete available for preview rows without sending
    // the old command, its arguments or its environment to the browser.
    if (raw?.transport === 'stdio') return { ...row, raw: { transport: 'streamable-http', url: '' } }
    // An older, manually written row may contain inline auth data. Leave
    // management available while withholding its editable form and secrets.
    const hasLiteralSecret = (fields, sensitive) => Object.entries(fields ?? {}).some(([name, value]) =>
      sensitive.test(name.trim()) && value && (typeof value !== 'string' || !storedRef.test(value)))
    if (raw?.transport !== 'streamable-http' || urlProblem(raw.url) || raw.env || raw.command ||
        hasLiteralSecret(raw.headers, sensitiveHeader)) return row
    return { ...row, raw }
  }

  async function* scopeStream(endpoint, source, live) {
    for await (const value of source) {
      if (!await live()) return
      if (endpoint === 'connectorAccounts/watch') {
        yield { accounts: value.accounts.filter(visibleAccount) }
      } else {
        yield value.available ? { ...value, ...(apps() ? { managed:apps().custom() } : {}), servers: value.servers
          .filter(row => !row.inherited && personalRow(row.id, row.name))
          .map(scopeRow) } : value
      }
    }
  }

  async function authorizeRpc(endpoint, run, live, denied, args) {
    if (!await live() || !rpc(endpoint, args)) return denied()
    // Re-check saved targets before reconnecting. A workspace can change
    // networks on restore, and a previously safe hostname may now resolve locally.
    let target
    const managedAccount = endpoint === 'connectorAccounts/start' && apps()?.account(args?.key)
    if (managedAccount && args.operation !== 'sign-out') {
      if (!await managedAccount.allowed()) return denied()
      if (!cliOperations.has(args.key)) {
        const message = await checkTarget(managedAccount.app.endpoint)
        if (message) return { ok: false, error: { code:'connectors/refused', message, details:{} } }
      }
      if (!await live() || managedAccount !== apps()?.account(args.key)) return denied()
    }
    if (endpoint === 'mcpManager/probe') target = remote(args?.name)
    if (endpoint === 'connectors/setServerEnabled' && args?.enabled) target = byId(args.id)
    if (endpoint === 'connectorAccounts/start' && args?.key?.startsWith('mcp:') &&
        !managedAccount && !mcpBundles.has(args.key) && args.operation !== 'sign-out') target = remote(args.key.slice(4))
    if (endpoint === 'connectors/saveServer' || target) {
      const url = target?.url
      const name = target?.serverName
      const message = target ? await checkTarget(url) : await draftProblem(args?.draft)
      if (message) return { ok: false, error: { code: 'connectors/refused', message, details: {} } }
      // DNS resolution can outlive the session or the original row.
      if (!await live() || !rpc(endpoint, args)) return denied()
      if (target && remote(name)?.url !== url) {
        return { ok: false, error: { code: 'connectors/conflict', message: '服务地址已更改，请重新打开后再试。', details: {} } }
      }
    }
    const result = await run()
    if (!await live()) return denied()
    return scopeResult(endpoint, result)
  }

  function bundleFile(raw) {
    try {
      const url = new URL(raw, 'http://dsh.invalid')
      return decodeURIComponent(url.pathname) === '/api/plugin-manager/detail-file' ? url : undefined
    } catch {
      return undefined
    }
  }

  return {
    isOwner, accepts, rpc, scopeResult, scopeStream, authorizeRpc,
    async picture(raw,user,live) {
      const path=/^\/api\/workthink-apps\/([a-z][a-z0-9-]{1,19})\/([1-9]\d{0,8})\/(icon|preview)\.png$/.exec(raw)
      if(!path||!isOwner(user)||!await live())return
      return apps()?.picture(path[1],Number(path[2]),path[3])
    },
    handles: endpoint => enabled && endpoints.has(endpoint),
    scopedStream: endpoint => enabled && ['connectors/watchServers', 'connectorAccounts/watch'].includes(endpoint),
    checksBundleFile: (raw, user) => managed === '1' && !user?.isAdmin && bundleFile(raw) !== undefined,
    refusesBundleFile(raw, user) {
      const url = bundleFile(raw)
      return managed === '1' && !user?.isAdmin && url !== undefined &&
        (!isOwner(user) || !bundles.has(url.searchParams.get('bundle')))
    },
  }
}
