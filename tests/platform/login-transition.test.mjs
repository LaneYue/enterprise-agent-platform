import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

test('late login transition preserves workspace failure and allows retry without another login', async () => {
  const nodes = new Map()
  function el(id) {
    if (id === 'fractalCanvas' || id === 'heroTitleLive') return null
    if (!nodes.has(id)) nodes.set(id, {
      hidden: true, value: '', dataset: {}, classList: { toggle() {} },
      addEventListener(name, handler) { this[name] = handler },
      setAttribute() {}, append() {}, focus() {},
    })
    return nodes.get(id)
  }
  el('auth').hidden = false
  const requests = []
  let change
  const script = readFileSync(new URL('../../apps/platform/web/ui.js', import.meta.url), 'utf8')
  runInNewContext(script, {
    document: { getElementById: el, querySelector: el, createElement: () => ({ setAttribute() {} }) },
    window: { addEventListener() {}, WorkThinkGlass: {
      runOpticalSweep(button, options) { change = options.change; return true },
    } },
    location: { pathname: '/login', hash: '' }, history: { replaceState() {} },
    URLSearchParams, AbortSignal, matchMedia: () => ({ matches: false }),
    setTimeout: callback => callback(),
    async fetch(path) {
      requests.push(path)
      return { ok: true, json: async () => ({ state: 'failed' }) }
    },
  })
  await el('auth').submit({ preventDefault() {} })
  assert.equal(el('retry').hidden, false)
  await change()
  assert.equal(el('title').textContent, '暂时无法进入工作区')
  assert.match(el('progress').textContent, /工作区未能启动/)
  assert.equal(el('retry').hidden, false)
  await el('retry').onclick()
  assert.deepEqual(requests, ['/platform/login', '/platform/workspace/ensure', '/platform/workspace/ensure'])
})
