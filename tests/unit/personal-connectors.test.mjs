import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnectorSessionCheck, createPersonalConnectors } from '../../dsh/patches/personal-connectors.mjs'

const own = { username: 'employee-a', isAdmin: false }
const official = '@deepseek-ai/dsh-feishu'
const customId = 'mcp-server-reports'
const systemId = 'mcp-server-finance'
const configRow = (id, serverName, inserted) => ({
  inserted,
  entry: { options: {
    name: '@deepseek-ai/dsh-mcp-manager/server',
    id,
    config: { serverName, oauth: { credentialKey: 'mcp-client/' + serverName } },
  } },
})
const rows = [configRow(customId, 'reports', true), configRow(systemId, 'finance', false)]
const access = () => createPersonalConnectors('1', own.username, () => rows, '4000')

test('only the designated managed employee can reach the connector RPCs', () => {
  assert.equal(access().accepts('connectors/saveServer', own), true)
  for (const user of [undefined, { ...own, isAdmin: true }, { ...own, username: 'employee-b' }]) {
    assert.equal(access().accepts('connectors/saveServer', user), false)
  }
  assert.equal(createPersonalConnectors(undefined, own.username).handles('connectors/saveServer'), false)
  assert.equal(createPersonalConnectors('1', undefined).handles('connectors/saveServer'), false)
  for (const endpoint of ['connectors/scanImports', 'connectors/importServers', 'pluginManager/installBundle',
    'pluginManager/setPluginEnabled', 'pluginManager/listPlugins', 'settings/update', 'credentials/get', 'account/signOut']) {
    assert.equal(access().accepts(endpoint, own), false)
  }
})

test('plugin listing, details and switches accept the preinstalled official package names', () => {
  const policy = access()
  assert.equal(policy.rpc('pluginManager/listBundles', { options: { names: [official] } }), true)
  assert.equal(policy.rpc('pluginManager/listBundles', { options: {} }), false)
  assert.equal(policy.rpc('pluginManager/listBundles', { options: { names: [official, '@deepseek-ai/dsh-core'] } }), false)
  for (const endpoint of ['pluginManager/setBundleEnabled', 'pluginManager/readBundleDetail']) {
    assert.equal(policy.rpc(endpoint, { name: official }), true)
    assert.equal(policy.rpc(endpoint, { name: official + '@0.3.0-rc.1' }), false)
  }
  assert.equal(policy.refusesBundleFile('/api/plugin-manager/detail-file?bundle=' + official, own), false)
  assert.equal(policy.refusesBundleFile('/api/plugin-manager/detail-file?bundle=@deepseek-ai/dsh-core', own), true)
  assert.equal(policy.refusesBundleFile('/api/plugin-manager/detail-file?bundle=' + official, undefined), true)
})

test('personal rows and OAuth actions exclude inherited settings and unrelated accounts', () => {
  const policy = access()
  for (const endpoint of ['connectors/removeServer', 'connectors/setServerEnabled']) {
    assert.equal(policy.rpc(endpoint, { id: customId }), true)
    assert.equal(policy.rpc(endpoint, { id: systemId }), false)
  }
  assert.equal(policy.rpc('mcpManager/probe', { name: 'reports' }), true)
  assert.equal(policy.rpc('mcpManager/probe', { name: 'finance' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:reports', operation: 'sign-out' }), true)
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:notion', operation: 'connect' }), true)
  assert.equal(policy.rpc('connectorAccounts/start', { key: official, operation: 'link-app' }), true)
  assert.equal(policy.rpc('connectorAccounts/start', { key: official, operation: 'retry' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:feishu', operation: 'connect' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:reports', operation: 'install' }), false)
  assert.equal(policy.rpc('connectorAccounts/cancel', { key: 'mcp:finance' }), false)
  assert.equal(policy.rpc('connectorAccounts/cancel', { key: 'provider-account' }), false)
})

test('custom drafts support stdio and personal HTTP servers while refusing arbitrary credential templates', () => {
  const policy = access()
  const draft = {
    name: 'reports', transport: 'streamable-http', url: 'https://example.com/mcp',
    command: '', args: [], cwd: '', env: [], headers: [], clientId: '', scope: '',
  }
  const save = (patch = {}, id) => policy.rpc('connectors/saveServer', { draft: { ...draft, ...patch }, id })
  assert.equal(save(), true)
  assert.equal(save({ url: 'http://127.0.0.1:9000/mcp' }, customId), true)
  assert.equal(save({ transport: 'stdio', command: 'node', args: ['server.mjs'] }), true)
  assert.equal(save({ headers: [{ key: 'Authorization', value: 'synthetic', secret: true }] }), true)
  assert.equal(save({}, systemId), false)
  for (const patch of [
    { name: 'workthink-enterprise' },
    { name: 'tencent_docs' },
    { url: 'http://127.0.0.1:4000/mcp' },
    { url: 'http://localhost:3080/api' },
    { url: 'http://example.com/mcp' },
    { url: 'https://example.com/${credential:TEST}' },
    { url: 'https://example.com/mcp?access%5ftoken=synthetic' },
    { url: 'https://example.com/mcp#secret' },
    { headers: [{ key: 'Authorization', value: '${credential:TEST}', secret: false }] },
    { headers: [{ key: 'x-api-key', value: 'synthetic', secret: false }] },
    { headers: [{ key: 'Authorization', value: '', secret: true, ref: 'MCP_OTHER_TOKEN' }] },
    { transport: 'stdio', command: 'node', args: ['${credential:TEST}'] },
  ]) assert.equal(save(patch), false)
})

test('managed streams project personal connector rows and end before forwarding a revoked session update', async () => {
  const policy = access()
  async function* accounts() {
    yield { accounts: [
      { key: 'mcp:reports' }, { key: 'mcp:finance' }, { key: official, packageName: official },
      { key: 'platform', packageName: '@deepseek-ai/dsh-core' },
    ] }
    yield { accounts: [{ key: 'mcp:reports' }] }
  }
  let live = true
  const watcher = policy.scopeStream('connectorAccounts/watch', accounts(), () => live)
  assert.deepEqual((await watcher.next()).value.accounts.map(row => row.key), ['mcp:reports', official])
  live = false
  assert.equal((await watcher.next()).done, true)
  const result = { available: true, revision: 'current', servers: [
    { id: customId, name: 'reports', inherited: false },
    { id: systemId, name: 'finance', inherited: true },
  ] }
  const loop = policy.scopeStream('connectors/watchServers', [result], () => true)
  assert.deepEqual((await loop.next()).value, { ...result, servers: [result.servers[0]] })
  result.servers[0].raw = { headers: { 'x-api-key': 'synthetic' } }
  const legacy = policy.scopeStream('connectors/watchServers', [result], () => true)
  assert.equal((await legacy.next()).value.servers[0].raw, undefined)
})

test('managed connector errors preserve stable codes without forwarding raw transport diagnostics', () => {
  const policy = access()
  const conflict = policy.scopeResult('connectors/saveServer', {
    ok: false, error: { code: 'connectors/conflict', message: 'synthetic diagnostic', details: { token: 'synthetic' } },
  })
  assert.equal(conflict.error.code, 'connectors/conflict')
  assert.deepEqual(conflict.error.details, {})
  assert.doesNotMatch(conflict.error.message, /synthetic/)
  const probe = policy.scopeResult('mcpManager/probe', {
    ok: true, value: { ok: false, stage: 'connect', message: 'synthetic diagnostic', cleanupError: 'synthetic cleanup' },
  })
  assert.equal(probe.value.stage, 'connect')
  assert.doesNotMatch(JSON.stringify(probe), /synthetic/)
  const plugin = policy.scopeResult('pluginManager/setBundleEnabled', {
    ok: true, value: { application: 'failed', error: { code: 'operation-error', diagnostic: 'synthetic' } },
  })
  assert.deepEqual(plugin.value.error, { code: 'operation-error' })
})

test('revoked managed requests cannot run and in-flight results are withheld after revocation', async () => {
  const policy = access()
  let live = false
  let called = 0
  const denied = () => ({ ok: false, error: { code: 'forbidden' } })
  const invoke = () => policy.authorizeRpc('connectors/saveServer', async () => {
    called++
    live = false
    return { ok: true, value: 'synthetic result' }
  }, async () => live, denied)
  assert.deepEqual(await invoke(), denied())
  assert.equal(called, 0)
  live = true
  assert.deepEqual(await invoke(), denied())
  assert.equal(called, 1)
})

test('the connector session client sends only a digest and fails closed for old gateways or missing intake', async () => {
  const id = '81dde885-7791-4d48-8f23-f629c6a06134'
  const key = 'K'.repeat(43)
  const hash = 'a'.repeat(64)
  const intake = async () => JSON.stringify({ host: 'wt-test-gateway-1', id, generation: 7, key })
  let status = 204
  let calls = 0
  const check = createConnectorSessionCheck(intake, async (url, options) => {
    calls++
    assert.equal(url, 'http://wt-test-gateway-1:3091/internal/' + id + '/7/connector-session')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.authorization, 'Bearer ' + key)
    assert.equal(options.body, hash)
    assert.equal(options.redirect, 'error')
    return new Response(null, { status })
  })
  assert.equal(await check(hash), true)
  status = 403
  assert.equal(await check(hash), false)
  status = 204
  assert.equal(await check(hash, AbortSignal.abort()), false)
  assert.equal(await check('dsh_session=synthetic'), false)
  assert.equal(calls, 2)
  const missing = createConnectorSessionCheck(async () => { throw Error('synthetic') }, () => assert.fail())
  assert.equal(await missing(hash), false)
})
