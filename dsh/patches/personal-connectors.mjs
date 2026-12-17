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

export function createPersonalConnectors(managed, owner, readRows, relayPort) {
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
    'connectors/watchServers', 'connectors/saveServer', 'connectors/removeServer', 'connectors/setServerEnabled',
    'mcpManager/probe',
    'connectorAccounts/watch', 'connectorAccounts/start', 'connectorAccounts/cancel',
    'pluginManager/listBundles', 'pluginManager/setBundleEnabled', 'pluginManager/readBundleDetail',
  ])
  const serverName = /^[A-Za-z0-9_-]{1,32}$/
  const reserved = /^(?:workthink|dsh|sys)(?:[-_]|$)/i
  const sensitiveHeader = /^(?:(?:proxy-)?authorization|(?:set-)?cookie|(?:x-)?(?:api-?key|auth-?token|access-?token|client-?secret))$/i
  const sensitiveEnv = /(?:^|_)(?:API_KEY|TOKEN|PASSWORD|SECRET)$/i
  const sensitiveQuery = /^(?:(?:xamz|xgoog).+|apikey|key|auth|authorization|authtoken|accesstoken|token|idtoken|refreshtoken|clientsecret|secret|password|signature|sig|credential|code)$/i
  const storedRef = /^(?:Bearer )?\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/

  const isOwner = user => enabled && user?.username === owner && user.isAdmin === false
  const accepts = (endpoint, user) => isOwner(user) && endpoints.has(endpoint)
  const safeName = name => typeof name === 'string' && serverName.test(name) &&
    !reserved.test(name) && !bundles.has(packageName(name.toLowerCase().replaceAll('_', '-')))
  const personalRow = (id, name) => safeName(name) && id === 'mcp-server-' + name
  function isPersonalRow(test) {
    try {
      return readRows().some(({ inserted, entry }) => {
        const { id, name, config } = entry.options
        return inserted && name === '@deepseek-ai/dsh-mcp-manager/server' &&
          personalRow(id, config?.serverName) && test(id, config)
      })
    } catch {
      return false
    }
  }
  const ownsId = id => isPersonalRow(row => row === id)
  const ownsName = name => isPersonalRow((_row, config) => config.serverName === name)
  const ownsOAuth = name => isPersonalRow((_row, config) =>
    config.serverName === name && config.oauth?.credentialKey === 'mcp-client/' + name)

  function accountOperations(key) {
    if (typeof key !== 'string') return
    if (cliOperations.has(key)) return cliOperations.get(key)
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

  function safeUrl(input) {
    if (typeof input !== 'string' || input.includes('${')) return false
    try {
      const url = new URL(input)
      if (urlHasSecret(url)) return false
      if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        return ['http:', 'https:'].includes(url.protocol) && url.port !== String(relayPort) && url.port !== '3080'
      }
      return url.protocol === 'https:'
    } catch {
      return false
    }
  }

  // The native form creates row-owned credential references when a user enters
  // a secret. Free-form templates could resolve unrelated DSH credentials or
  // process variables. Existing saved references remain subject to upstream's
  // check against the previous values of this specific row.
  function safeDraft(draft) {
    if (!safeName(draft?.name) || !['stdio', 'streamable-http'].includes(draft.transport) ||
        !Array.isArray(draft.args) || !Array.isArray(draft.headers) || !Array.isArray(draft.env)) return false
    const literal = value => typeof value === 'string' && !value.includes('${')
    if (![draft.command, draft.cwd, ...draft.args, draft.clientId, draft.scope].every(literal)) return false
    const prefix = ('MCP_' + draft.name + '_').toUpperCase().replaceAll('-', '_')
    const ownedRef = ref => ref === undefined || (typeof ref === 'string' && ref.startsWith(prefix))
    const validFields = (fields, sensitive) => fields.every(row => literal(row?.key) && ownedRef(row?.ref) &&
      (row.secret === true || (literal(row.value) && !sensitive.test(row.key.trim()))))
    if (!ownedRef(draft.tokenRef) || !validFields(draft.headers, sensitiveHeader) ||
        !validFields(draft.env, sensitiveEnv)) return false
    return draft.transport === 'stdio' || safeUrl(draft.url)
  }

  function rpc(endpoint, args) {
    switch (endpoint) {
      case 'connectors/watchServers':
      case 'connectorAccounts/watch':
        return true
      case 'connectors/saveServer':
        return safeDraft(args?.draft) && (args.id === undefined || ownsId(args.id))
      case 'connectors/removeServer':
      case 'connectors/setServerEnabled':
        return ownsId(args?.id)
      case 'mcpManager/probe':
        return ownsName(args?.name)
      case 'connectorAccounts/start':
        return accountOperations(args?.key)?.includes(args?.operation) === true
      case 'connectorAccounts/cancel':
        return accountOperations(args?.key) !== undefined
      case 'pluginManager/listBundles': {
        const names = args?.options?.names
        return Array.isArray(names) && names.length > 0 && names.length <= bundles.size &&
          names.every(name => bundles.has(name))
      }
      case 'pluginManager/readBundleDetail':
      case 'pluginManager/setBundleEnabled':
        return bundles.has(args?.name)
      default:
        return false
    }
  }

  function scopeResult(endpoint, result) {
    if (!result.ok) {
      const code = ['connectors/conflict', 'connectors/refused', 'forbidden'].includes(result.error.code) ?
        result.error.code : 'connectors/refused'
      const message = code === 'connectors/conflict' ? '应用连接已更新，请重新打开后再试。' : '应用连接操作失败，请检查连接配置后重试。'
      return { ok: false, error: { code, message, details: {} } }
    }
    if (endpoint === 'mcpManager/probe') {
      const { cleanupError, ...probe } = result.value
      if (!probe.ok) probe.message = '无法验证 MCP 服务，请检查地址、启动命令或授权。'
      if (cleanupError !== undefined) probe.cleanupError = 'MCP 服务未能完成清理。'
      return { ok: true, value: probe }
    }
    if (endpoint === 'pluginManager/setBundleEnabled' && result.value?.error) {
      const { error, ...value } = result.value
      return { ok: true, value: { ...value, error: { code: error.code } } }
    }
    if (endpoint === 'pluginManager/listBundles' && Array.isArray(result.value)) {
      return { ok: true, value: result.value.map(({ source, error, ...bundle }) =>
        error ? { ...bundle, error: { code: error.code } } : bundle) }
    }
    return result
  }

  function scopeRow({ raw, ...row }) {
    if (row.state === 'failed') row.error = 'MCP 服务无法启动，请检查连接配置。'
    // An older, manually written row may contain inline auth data. Leave
    // management available while withholding its editable form and secrets.
    const hasLiteralSecret = (fields, sensitive) => Object.entries(fields ?? {}).some(([name, value]) =>
      sensitive.test(name.trim()) && value && (typeof value !== 'string' || !storedRef.test(value)))
    if ((raw?.transport === 'streamable-http' && !safeUrl(raw.url)) ||
        hasLiteralSecret(raw?.headers, sensitiveHeader) || hasLiteralSecret(raw?.env, sensitiveEnv)) return row
    return raw === undefined ? row : { ...row, raw }
  }

  async function* scopeStream(endpoint, source, live) {
    for await (const value of source) {
      if (!await live()) return
      if (endpoint === 'connectorAccounts/watch') {
        yield { accounts: value.accounts.filter(visibleAccount) }
      } else {
        yield value.available ? { ...value, servers: value.servers
          .filter(row => !row.inherited && personalRow(row.id, row.name))
          .map(scopeRow) } : value
      }
    }
  }

  async function authorizeRpc(endpoint, run, live, denied) {
    if (!await live()) return denied()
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
