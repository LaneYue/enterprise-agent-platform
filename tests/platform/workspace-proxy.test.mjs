import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installProxyFromEnvironment, proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import { resources, verifyContainer } from '../../apps/scheduler/src/docker.mjs'
import {
  parseWorkspaceProxy,
  proxyArgs,
  proxyFile,
  readWorkspaceProxy,
  workspaceProxyEnv,
} from '../../apps/scheduler/src/workspace-proxy.mjs'

async function makeState(t, content) {
  const dir = await mkdtemp(join(tmpdir(), 'workthink-proxy-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  if (content !== undefined) await writeFile(join(dir, proxyFile), content, 'utf8')
  return dir
}

test('missing proxy config stays direct with no extra container environment', async t => {
  const dir = await makeState(t)
  const config = await readWorkspaceProxy(dir)
  assert.equal(config, null)
  assert.deepEqual(workspaceProxyEnv(config, { project: 'wt-demo', relayBridge: '172.17.0.1' }), {})
  assert.deepEqual(proxyArgs(workspaceProxyEnv(config)), [])
})

test('valid url, scheme-specific proxies and noProxy entries normalize cleanly', () => {
  const unified = parseWorkspaceProxy('\uFEFF{"url":"http://10.200.0.10:8080/","noProxy":["10.200.1.20","*.Corp.Local.",".corp.local","10.200.1.21:8082","fd00:0000::1","[fd00::1]:8080"]}\r\n')
  assert.deepEqual(unified, {
    http: 'http://10.200.0.10:8080',
    https: 'http://10.200.0.10:8080',
    noProxy: ['10.200.1.20', '.corp.local', '10.200.1.21:8082', '[fd00::1]', '[fd00::1]:8080'],
  })

  const emptyBypass = parseWorkspaceProxy(JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: [] }))
  assert.deepEqual(emptyBypass, {
    http: 'http://10.200.0.10:8080',
    https: 'http://10.200.0.10:8080',
    noProxy: [],
  })

  const split = parseWorkspaceProxy(JSON.stringify({
    http: 'http://10.200.0.10:8080',
    https: 'https://proxy.corp.internal:8443',
  }))
  assert.deepEqual(split, {
    http: 'http://10.200.0.10:8080',
    https: 'https://proxy.corp.internal:8443',
    noProxy: [],
  })

  const httpsOnly = parseWorkspaceProxy(JSON.stringify({ https: 'http://10.200.0.10:8080' }))
  const env = workspaceProxyEnv(httpsOnly, { project: 'wt-dev' })
  assert.equal(env.HTTP_PROXY, undefined)
  assert.equal(env.http_proxy, undefined)
  assert.equal(env.HTTPS_PROXY, 'http://10.200.0.10:8080')
  assert.equal(env.https_proxy, 'http://10.200.0.10:8080')
})

test('malformed configs, credentials, loopback proxies and CIDR bypasses are rejected', async t => {
  const invalidPayloads = [
    '',
    '{bad json',
    'null',
    '[]',
    '{}',
    JSON.stringify({ url: null }),
    JSON.stringify({ http: null }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: null }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', http: 'http://10.200.0.10:8080' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', https: 'http://10.200.0.10:8080' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', no_proxy: ['10.200.1.20'] }),
    JSON.stringify({ http_proxy: 'http://10.200.0.10:8080' }),
    JSON.stringify({ url: 'socks5://10.200.0.10:1080' }),
    JSON.stringify({ url: 'ftp://10.200.0.10:21' }),
    JSON.stringify({ url: 'http://user:secret@10.200.0.10:8080' }),
    JSON.stringify({ url: 'http://user@10.200.0.10:8080' }),
    JSON.stringify({ url: 'http://@10.200.0.10:8080' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080/proxy' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080?a=1' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080#frag' }),
    JSON.stringify({ url: 'http://127.0.0.1:8080' }),
    JSON.stringify({ url: 'http://127.0.0.2:8080' }),
    JSON.stringify({ url: 'http://0177.0.0.1:8080' }),
    JSON.stringify({ url: 'http://localhost:8080' }),
    JSON.stringify({ url: 'http://proxy.localhost:8080' }),
    JSON.stringify({ url: 'http://0.0.0.0:8080' }),
    JSON.stringify({ url: 'http://[::1]:8080' }),
    JSON.stringify({ url: 'http://[::ffff:127.0.0.1]:8080' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080\n--privileged' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: '10.200.1.20' }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['192.168.0.0/16'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['172.16.0.0/12'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['10.0.0.0/8'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['*'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['http://10.200.1.20'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['10.200.1.20,10.200.1.21'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['10.200.1.999'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['10.200.1.20:0'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['10.200.1.20:70000'] }),
    JSON.stringify({ url: 'http://10.200.0.10:8080', noProxy: ['.10.200.1.20'] }),
  ]
  for (const payload of invalidPayloads) {
    assert.throws(() => parseWorkspaceProxy(payload), { code: 'network_config' }, 'expected reject: ' + payload)
  }

  const dir = await makeState(t, '{not valid')
  await assert.rejects(() => readWorkspaceProxy(dir), { code: 'network_config' })
})

test('generated proxy env routes external traffic via proxy and keeps every platform & declared LAN target direct in dsh-http-proxy', async t => {
  const dir = await makeState(t, JSON.stringify({
    url: 'http://10.200.0.10:8080',
    noProxy: ['10.200.1.20', '10.200.1.21', '.corp.internal'],
  }))
  const config = await readWorkspaceProxy(dir)
  const env = workspaceProxyEnv(config, {
    project: 'wt-demo',
    relayBridge: '172.17.0.1',
    workspaceBridge: '172.27.0.1',
    lanIP: '10.200.0.5',
  })

  assert.equal(env.HTTP_PROXY, 'http://10.200.0.10:8080')
  assert.equal(env.http_proxy, 'http://10.200.0.10:8080')
  assert.equal(env.HTTPS_PROXY, 'http://10.200.0.10:8080')
  assert.equal(env.https_proxy, 'http://10.200.0.10:8080')
  assert.equal(env.NO_PROXY, env.no_proxy)
  assert.deepEqual(env.NO_PROXY.split(','), [
    'localhost', '127.0.0.1', '::1', '[::1]',
    'host.docker.internal', 'gateway.docker.internal',
    'wt-demo-gateway-1', '172.17.0.1', '172.27.0.1', '10.200.0.5',
    '10.200.1.20', '10.200.1.21', '.corp.internal',
  ])

  const args = proxyArgs(env)
  assert.equal(args.filter(x => x === '-e').length, 6)
  assert(!args.some(x => /ALL_PROXY|PASSWORD|TOKEN/i.test(x)))

  const lookup = { get: name => (Object.hasOwn(env, name) ? { value: env[name] } : undefined) }
  const handle = await installProxyFromEnvironment(lookup)
  t.after(async () => {
    if (typeof handle === 'function') await handle()
    else if (handle?.dispose) await handle.dispose()
  })

  for (const directUrl of [
    'http://localhost:3080/login',
    'http://127.0.0.1:3080/api/auth/me',
    'http://host.docker.internal:45717/anthropic/v1/messages',
    'http://gateway.docker.internal:45717/healthz',
    'http://wt-demo-gateway-1:3091/internal/pulse',
    'http://172.17.0.1:45717/workspace/catalog',
    'http://172.27.0.1:3091/internal',
    'https://10.200.0.5:3090/healthz',
    'http://10.200.1.20:8081/mcp',
    'http://10.200.1.21:8082/mcp',
    'https://api.corp.internal/v1/search',
  ]) {
    assert.deepEqual(proxyRouteFor(new URL(directUrl)).proxied, false, 'must stay direct: ' + directUrl)
  }

  for (const proxiedUrl of [
    'https://www.google.com/generate_204',
    'https://www.pmda.go.jp/PmdaSearch/iyakuSearch/',
    'https://www.accessdata.fda.gov/drugsatfda_docs/nda/2015/208065Orig1s000SumR.pdf',
    'http://example.com/resource',
  ]) {
    const route = proxyRouteFor(new URL(proxiedUrl))
    assert.equal(route.proxied, true, 'must route via proxy: ' + proxiedUrl)
    assert.equal(route.proxy, 'http://10.200.0.10:8080')
  }
})

test('existing containers without proxy env and new containers with proxy env both satisfy verifyContainer', () => {
  const row = { id: randomUUID(), owner_id: randomUUID(), volume_id: randomUUID() }
  const spec = resources('wt-demo', row, '172.17.0.1')
  const labels = Object.fromEntries(Object.entries(spec.labels).map(([k, v]) => ['io.workthink.' + k, v]))
  const base = {
    Config: { Labels: labels, User: 'workthink', Env: ['WORKTHINK_MANAGED=1'] },
    Mounts: [{ Name: spec.volume, Type: 'volume', Destination: '/home/workthink', RW: true }],
    HostConfig: {
      NetworkMode: spec.network,
      ExtraHosts: ['host.docker.internal:172.17.0.1'],
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Privileged: false,
      ReadonlyRootfs: true,
      PortBindings: {},
      Memory: 2147483648,
      NanoCpus: 2000000000,
      PidsLimit: 512,
    },
    NetworkSettings: { Networks: { [spec.network]: {} } },
  }
  verifyContainer(base, spec)
  const withProxy = structuredClone(base)
  withProxy.Config.Env.push('HTTP_PROXY=http://10.200.0.10:8080', 'HTTPS_PROXY=http://10.200.0.10:8080')
  verifyContainer(withProxy, spec)
})
