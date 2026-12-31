import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createConnectorNetwork, createConnectorSessionCheck, createPersonalConnectors } from '../../dsh/patches/personal-connectors.mjs'

const own = { username: 'employee-a', isAdmin: false }
const official = '@deepseek-ai/dsh-feishu'
const customId = 'mcp-server-reports'
const systemId = 'mcp-server-finance'
const configRow = (id, serverName, inserted) => ({
  inserted,
  entry: { options: {
    name: '@deepseek-ai/dsh-mcp-manager/server',
    id,
    config: { serverName, transport: 'streamable-http', oauth: { credentialKey: 'mcp-client/' + serverName } },
  } },
})
const rows = [configRow(customId, 'reports', true), configRow(systemId, 'finance', false)]
const network = async host => ({
  blocked: ['172.18.0.1', '172.18.0.2'],
  targets: host === 'alias.example' ? ['192.0.2.1', '172.18.0.2'] : [host],
})
const access = () => createPersonalConnectors('1', own.username, () => rows, '4000', network)
const draft = {
  name: 'reports', transport: 'streamable-http', url: 'https://example.com/mcp',
  command: '', args: [], cwd: '', env: [], headers: [], auth: 'none', token: '', clientId: '', scope: '',
}
const endpoint = 'connectors/saveServer'

const gatewayHost = 'wt-test-gateway-1'
const dockerNames = ['host.docker.internal', 'gateway.docker.internal']
const targetHost = 'example.com'

function dnsSave(overrides) {
  const responses = { [gatewayHost]: ['172.18.0.2'], [targetHost]: ['192.0.2.20'], ...overrides }
  const network = createConnectorNetwork(async () => JSON.stringify({ host: gatewayHost, bridge: '172.18.0.1' }),
    async (name, options) => {
      assert.deepEqual(options, { all: true })
      const response = responses[name]
      if (!Array.isArray(response)) throw Object.assign(Error('fixture DNS failure'), { code: response ?? 'ENOTFOUND' })
      return response.map(address => ({ address, family: address.includes(':') ? 6 : 4 }))
    })
  const policy = createPersonalConnectors('1', own.username, () => rows, '4000', network)
  return policy.authorizeRpc(endpoint, () => ({ ok: true }), () => true, assert.fail, { draft })
}

test('Docker Desktop names contribute every resolved address to the blocked aliases', async () => {
  const desktop = ['192.168.65.254', 'fd00::25']
  const router = ['192.168.65.1', 'fd00::26']
  const records = { [dockerNames[0]]: desktop, [dockerNames[1]]: router }
  for (const address of [...desktop, ...router]) {
    const result = await dnsSave({ ...records, [targetHost]: ['192.0.2.20', address] })
    assert.equal(result.error?.code, 'connectors/refused', address)
  }
  assert.deepEqual(await dnsSave(records), { ok: true })
})

test('missing optional Docker DNS records are allowed while required and unexpected failures refuse saves', async () => {
  for (const missing of ['ENOTFOUND', 'EAI_NONAME']) {
    assert.deepEqual(await dnsSave({ [dockerNames[0]]: missing, [dockerNames[1]]: missing }), { ok: true })
    for (const name of [gatewayHost, targetHost]) {
      assert.equal((await dnsSave({ [name]: missing })).error?.code, 'connectors/refused', name)
    }
  }
  for (const name of [...dockerNames, gatewayHost, targetHost]) {
    assert.equal((await dnsSave({ [name]: 'EAI_AGAIN' })).error?.code, 'connectors/refused', name)
  }
  for (const name of [gatewayHost, targetHost]) {
    assert.equal((await dnsSave({ [name]: [] })).error?.code, 'connectors/refused', name)
  }
})

test('DNS answers normalize mapped addresses on both sides and reject link-local and zero targets', async () => {
  for (const mapped of ['::ffff:172.18.0.2', '::ffff:ac12:2']) {
    const targetMapped = await dnsSave({ [targetHost]: [mapped] })
    const blockedMapped = await dnsSave({ [gatewayHost]: [mapped], [targetHost]: ['172.18.0.2'] })
    assert.equal(targetMapped.error?.code, 'connectors/refused', mapped)
    assert.equal(blockedMapped.error?.code, 'connectors/refused', mapped)
  }
  for (const address of ['169.254.0.2', 'fe80:0:0:0:0:0:0:2', '0.0.0.0', '0:0:0:0:0:0:0:0',
    '::ffff:169.254.0.2', '::ffff:a9fe:2', '::ffff:0.0.0.0', '::ffff:0:0']) {
    assert.equal((await dnsSave({ [targetHost]: [address] })).error?.code, 'connectors/refused', address)
  }
})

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

test('only distributed bundles expose metadata and files, and employee switches are never allowed', () => {
  const policy = access()
  assert.equal(policy.rpc('pluginManager/listBundles', { options: { names: [official] } }), true)
  assert.equal(policy.rpc('pluginManager/listBundles', { options: {} }), false)
  assert.equal(policy.rpc('pluginManager/listBundles', { options: { names: [official, '@deepseek-ai/dsh-core'] } }), false)
  for (const endpoint of ['pluginManager/setBundleEnabled', 'pluginManager/readBundleDetail']) {
    assert.equal(policy.rpc(endpoint, { name: official }), false)
    assert.equal(policy.rpc(endpoint, { name: official + '@0.3.0-rc.1' }), false)
  }
  const result = {ok:true,value:[{name:official,source:'private',error:{}},{name:'@deepseek-ai/dsh-linear'}]}
  assert.deepEqual(policy.scopeResult('pluginManager/listBundles',result).value,[])
  assert.equal(policy.refusesBundleFile('/api/plugin-manager/detail-file?bundle=' + official, own), true)
  const active = createPersonalConnectors('1',own.username,()=>[],0,network,null,()=>({owns:name=>name===official}))
  assert.deepEqual(active.scopeResult('pluginManager/listBundles',result).value,[{name:official,workthinkManaged:true}])
  assert(active.rpc('pluginManager/readBundleDetail',{name:official}))
  assert(!active.accepts('pluginManager/setBundleEnabled',own))
  assert.equal(active.refusesBundleFile('/api/plugin-manager/detail-file?bundle=' + official, own), false)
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
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:notion', operation: 'connect' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: official, operation: 'link-app' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: official, operation: 'retry' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:feishu', operation: 'connect' }), false)
  assert.equal(policy.rpc('connectorAccounts/start', { key: 'mcp:reports', operation: 'install' }), false)
  assert.equal(policy.rpc('connectorAccounts/cancel', { key: 'mcp:finance' }), false)
  assert.equal(policy.rpc('connectorAccounts/cancel', { key: 'provider-account' }), false)
})

test('only authorized remote drafts reach native save, including edits', async () => {
  const policy = access()
  const save = (patch, id) => {
    const args = { draft: { ...draft, ...patch }, id }
    assert.equal(policy.rpc(endpoint, args), true)
    return policy.authorizeRpc(endpoint, () => ({ ok: true }), () => true, assert.fail, args)
  }
  assert.equal(policy.rpc(endpoint, { draft, id: systemId }), false)
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.1']) {
    assert.deepEqual(await save({ url: 'http://' + host + ':8000/mcp' }, customId), { ok: true })
  }
  assert.deepEqual(await save({ headers: [{ key: 'Authorization', value: 'synthetic', secret: true }] }), { ok: true })
  for (const [patch, hint] of [
    ...['notion', 'Feishu', 'workthink-enterprise', 'tencent_docs'].map(name => [{ name }, /保留/]),
    ...['http://example.com', 'http://10.external.example', 'http://172.15.255.255', 'http://172.32.0.1', 'ftp://10.0.0.1',
      'https://example.com/${credential:TEST}', 'https://example.com/mcp?access%5ftoken=synthetic',
      'https://example.com/mcp#synthetic', 'https://user:synthetic@example.com'].map(url => [{ url }, /地址/]),
    ...['127.0.0.1:4000', 'example.com:4000', 'localhost:3080', '10.0.0.1:3090', '[::1]:3091',
      'wt-test-gateway-1', 'Host.Docker.Internal.', '169.254.169.254', '0xa9fea9fe', '[fe80::1]',
      '[febf::3]', '[::ffff:169.254.0.2]', '172.18.0.1', '172.18.0.2', '[::ffff:172.18.0.2]', 'alias.example']
      .flatMap(host => ['https://', 'http://'].map(scheme => [{ url: scheme + host }, /地址/])),
    [{ transport: 'stdio', command: 'node', args: ['server.mjs'] }, /远程/],
    [{ command: 'node' }, /远程/], [{ env: [{ key: 'KEY' }] }, /远程/], [{ cwd: '/tmp' }, /远程/],
    [{ headers: [{ key: 'Authorization', value: 'synthetic', secret: false }] }, /作为密钥/],
    [{ headers: [{ key: 'x-api-key', value: 'synthetic', secret: false }] }, /作为密钥/],
    [{ headers: [{ key: 'Authorization', value: '', secret: true, ref: 'MCP_OTHER_TOKEN' }] }, /认证/],
    [{ headers: [{ key: 'Other', value: '${credential:TEST}', secret: false }] }, /认证/],
    [{ headers: [{ key: 'Authorization', value: {}, secret: true }] }, /认证/],
    [{ token: {} }, /认证/],
  ]) {
    for (const id of [undefined, customId]) {
      const result = await save(patch, id)
      assert.equal(result.ok, false, JSON.stringify(patch))
      assert.equal(result.error.code, 'connectors/refused')
      assert.deepEqual(result.error.details, {})
      assert.match(result.error.message, hint)
      assert.doesNotMatch(result.error.message, /synthetic|not permitted/)
    }
  }
})

test('legacy commands stay removable and a saved address is rechecked after restore', async () => {
  const row = configRow(customId, 'reports', true)
  const policy = createPersonalConnectors('1', own.username, () => [row], '4000', network)
  const config = row.entry.options.config
  config.transport = 'stdio'
  const legacy = { id: customId, name: 'reports', state: 'off', raw: { ...config, command: 'synthetic-private' } }
  const stream = policy.scopeStream('connectors/watchServers', [{ available: true, servers: [legacy] }], () => true)
  assert.deepEqual((await stream.next()).value.servers[0].raw, { transport: 'streamable-http', url: '' })
  const enable = 'connectors/setServerEnabled'
  const probe = 'mcpManager/probe'
  const args = { id: customId, name: 'reports', enabled: true }
  assert.equal(policy.rpc(enable, args), false)
  assert.equal(policy.rpc(probe, args), false)
  assert.equal(policy.rpc(enable, { ...args, enabled: false }), true)
  assert.equal(policy.rpc('connectors/removeServer', args), true)
  config.transport = 'streamable-http'
  config.url = 'https://alias.example'
  for (const method of [probe, enable, 'connectorAccounts/start']) {
    const result = await policy.authorizeRpc(method, assert.fail, () => true, assert.fail,
      { ...args, key: 'mcp:reports', operation: 'connect' })
    assert.equal(result.error.code, 'connectors/refused')
    assert.match(result.error.message, /保留范围/)
  }
  config.url = draft.url
  const concurrent = createPersonalConnectors('1', own.username, () => [row], '4000', host => {
    config.url = 'https://alias.example'
    return network(host)
  })
  const conflict = await concurrent.authorizeRpc(probe, assert.fail, () => true, assert.fail, args)
  assert.equal(conflict.error.code, 'connectors/conflict')
})

test('installed login shadows preserve untagged CLI peers and administrators', async () => {
  const source = readFileSync(new URL('../../node_modules/@islibaodong/dsh-login/dist/index.js', import.meta.url), 'utf8')
  const guards = source.slice(source.indexOf('function shadowRpc('), source.indexOf('function readDispatchArgs('))
  const target = { dispatchRpc: method => method, openWireStream: method => method }
  const deps = { connectorAccess: access() }
  runInNewContext(guards + '\nshadowRpc(target, deps); shadowStream(target, deps);', {
    peerUser: peer => peer?.user, target, deps, WORKSPACE_FOLLOW_ENDPOINT: 'workspace/follow',
    deniedRpc: () => 'denied', deniedStreamError: () => Error('denied'),
  })
  for (const peer of [{}, { user: { isAdmin: true } }]) {
    for (const rpc of ['pluginManager/listBundles', 'pluginManager/installBundle']) {
      assert.equal(await target.dispatchRpc(rpc, {}, undefined, peer), rpc)
    }
    assert.equal(await target.openWireStream('connectors/watchServers', {}, undefined, peer), 'connectors/watchServers')
  }
  const stranger = { user: { username: 'other', isAdmin: false } }
  assert.equal(await target.dispatchRpc(endpoint, {}, undefined, stranger), 'denied')
  await assert.rejects(target.openWireStream('connectors/watchServers', {}, undefined, stranger), /denied/)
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
  assert.deepEqual((await watcher.next()).value.accounts.map(row => row.key), ['mcp:reports'])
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
  }, async () => live, denied, { draft })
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
