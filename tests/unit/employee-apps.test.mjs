import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { employeeConnectors } from '../../dsh/patches/employee-apps.mjs'
import { replaceOnce } from '../../dsh/scripts/branding.mjs'

const bundlePath = '@deepseek-ai/dsh-client-ui-connectors/lib/client.js'
const hashes = JSON.parse(readFileSync(new URL('../../dsh/patches/upstream.json', import.meta.url)))
const modules = new URL('../../node_modules/', import.meta.url)
const backup = new URL('.workthink-upstream/' + hashes[bundlePath], modules)
const original = readFileSync(existsSync(backup) ? backup : new URL(bundlePath, modules), 'utf8')
const patched = employeeConnectors(original, replaceOnce)

function render(location, transport, status) {
  const loc = typeof location === 'string' ? { hostname: location, protocol: 'http:', pathname: '/' } : location
  const component = patched.slice(patched.indexOf('function HttpFields('), patched.indexOf('function summary('))
  const jsx = (tag, props) => typeof tag === 'function' ? tag(props) : { tag, props }
  const submitted = []
  const inspect = runInNewContext(
    patched.match(/const employeeApps = [^;]+;/)[0] + component + ';ServerDetail',
    {
      location: loc,
      react: { useState: value => [typeof value === 'function' ? value() : value, () => {}], useCallback: fn => fn },
      react_jsx_runtime: { jsx, jsxs: jsx, Fragment: 'fragment' },
      CustomServers_module_css_default: {},
      _deepseek_ai_dsh_client_ui_primitives_client: new Proxy({}, { get: (_, prop) => prop }),
      Field: props => jsx('Field', props),
      StdioFields: props => jsx('StdioFields', props),
      Rows: props => jsx('Rows', props),
      validateDraft: () => [],
    },
  )
  const initial = { name: 'reports', transport, url: 'https://reports.example/mcp', auth: 'none', command: '', args: [], env: [], cwd: '' }
  const tree = inspect({ initial, status, t: key => key, onSave: draft => submitted.push(draft) })
  function nodes(node) {
    if (!node?.props) return []
    return [node, ...[node.props.children].flat(Infinity).flatMap(nodes)]
  }
  const controls = nodes(tree)
  controls.find(node => node.props.children === 'form.save').props.onClick()
  return { controls, draft: submitted[0] }
}

const managedHost = 'w-00000000-0000-0000-0000-000000000001.localhost'
const managedLan = { hostname: '192.168.10.20', protocol: 'https:', pathname: '/w-00000000-0000-0000-0000-000000000001/' }

test('managed add and edit use native remote fields and save streamable HTTP', () => {
  for (const loc of [managedHost, managedLan]) {
    for (const [transport, status] of [['streamable-http', undefined], ['streamable-http', { state: 'off' }], ['stdio', { state: 'off' }]]) {
      const { controls, draft } = render(loc, transport, status)
      assert.equal(controls.some(node => node.props.id === 'connectors-server-transport'), false)
      assert.equal(controls.some(node => node.tag === 'StdioFields'), false)
      assert.ok(controls.some(node => node.props.label === 'form.url'))
      assert.ok(controls.some(node => node.props.children === 'form.employeeUrlHint'))
      assert.equal(draft.transport, 'streamable-http')
    }
  }
})

test('unmanaged local form keeps its transport selector and stdio submission', () => {
  for (const loc of ['localhost', { hostname: 'localhost', protocol: 'http:', pathname: '/w-00000000-0000-0000-0000-000000000001/' }]) {
    const { controls, draft } = render(loc, 'stdio', { state: 'off' })
    assert.ok(controls.some(node => node.props.id === 'connectors-server-transport'))
    assert.ok(controls.some(node => node.tag === 'StdioFields'))
    assert.equal(controls.some(node => node.props.children === 'form.employeeUrlHint'), false)
    assert.equal(draft.transport, 'stdio')
  }
})
