import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRemoteEventResult } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import { API_REMOTE_FORWARDED_EVENTS } from '@deepseek-ai/dsh-api-remotes'
import { createOfficeInteractions } from '../../dsh/patches/office-interactions.mjs'

test('review new DSH interaction types before upgrading the login integration', () => {
  const forwarded = API_REMOTE_FORWARDED_EVENTS.filter(e => e.mode === 'waterfall').map(e => e.event)
  assert.deepEqual(forwarded.sort(), ['approval/request', 'user-questions/request'])
})

function setup() {
  // All accounts, clients, sessions and choices are synthetic.
  const users = new Map([['session-1', 'first'], ['session-2', 'second']])
  const guard = createOfficeInteractions({ lookup:id => users.get(id) }, peer => peer?.user)
  const gateway = {
    pendingRemoteEvents: new Map(),
    remoteEventClients: new Map(),
    deliverRemoteEvent(pending, client) { pending.deliveries.add(client) },
    async dispatchRpc(endpoint, payload, signal, peer) {
      if (endpoint === '$events/result') {
        const result = parseRemoteEventResult(payload.args)
        assert.equal(this.remoteEventClients.get(result.clientId).peer, peer)
        assert.equal(signal.aborted, false)
      }
      return {ok:true, value:undefined}
    },
  }
  const client = (id, name, admin = false) => {
    const client = { id, peer: { user: {username:name, isAdmin:admin} } }
    gateway.remoteEventClients.set(id, client)
    return client
  }
  const first = client('one', 'first')
  const other = client('two', 'second')
  const admin = client('operator', 'admin', true)
  const ask = (event, agentId = 'session-1') => {
    const pending = { frame:{type:'waterfall', event, agentId}, deliveries:new Set() }
    gateway.pendingRemoteEvents.set('event', pending)
    for (const browser of gateway.remoteEventClients.values()) gateway.deliverRemoteEvent(pending, browser)
    return pending.deliveries
  }
  const reply = async (client, peer = client.peer) => {
    const question = gateway.pendingRemoteEvents.get('event')?.frame.event === 'user-questions/request'
    const value = question ? { answers:[{id:'period', selected:['按月']}] } : 'rejected'
    const payload = {args:{clientId:client.id, eventId:'event', outcome:{kind:'result', value}}}
    const response = await gateway.dispatchRpc('$events/result', payload, new AbortController().signal, peer)
    if (response.ok) assert.deepEqual(response, {ok:true, value:undefined})
    return response.ok
  }
  return { users, guard, gateway, first, other, admin, ask, reply }
}

test('the authenticated bridge only enables the native answer route while both checks are installed', () => {
  const { guard, gateway } = setup()
  const answer = {method:'POST', url:'/api/$events/result'}
  assert.equal(guard.accepts(answer), false)
  assert.throws(() => guard.install({}), /DSH/)
  const original = { ...gateway }
  const dispose = guard.install(gateway)
  assert.throws(() => guard.install(gateway), /已经注册/)
  assert.equal(guard.accepts(answer), true)
  assert.equal(guard.accepts({ ...answer, method:'GET' }), false)
  for (const url of ['/api/other','/api/$events','/api/$events/result/extra']) {
    assert.equal(guard.accepts({ ...answer, url }), false)
  }
  dispose()
  assert.equal(guard.accepts(answer), false)
  assert.deepEqual(gateway, original)
  const close = guard.install(gateway)
  dispose()
  assert(guard.accepts(answer))
  close()
  assert.deepEqual(gateway, original)
})

test('questions and decisions belong only to the owning signed-in session', async () => {
  const { users, guard, gateway, first, other, admin, ask, reply } = setup()
  guard.install(gateway)
  for (const kind of ['user-questions/request', 'approval/request']) {
    assert.deepEqual([...ask(kind)], [first])
    assert(await reply(first))
    assert.equal(await reply(other), false)
    assert.equal(await reply(first, other.peer), false)
    assert.deepEqual([...ask(kind, 'session-2')], [other])
    assert(await reply(other))
    assert.deepEqual([...ask(kind, 'legacy')], [admin])
  }
  assert.deepEqual([...ask('other')], [])
  ask('approval/request')
  users.delete('session-1')
  assert.equal(await reply(first), false)
  gateway.pendingRemoteEvents.delete('event')
  assert(await reply(first))
  assert.equal((await gateway.dispatchRpc('unrelated')).ok, true)
})

test('partial installation unwinds all completed steps and restores inherited methods', () => {
  const { guard, gateway } = setup()
  const released = []
  const setupSteps = ['login','dispatch'].map(name => () => () => released.push(name))
  const locked = Object.create(gateway)
  Object.defineProperty(locked, 'dispatchRpc', {value:gateway.dispatchRpc, writable:false})
  assert.throws(() => guard.install(locked, setupSteps), TypeError)
  assert.deepEqual(released, ['dispatch', 'login'])
  assert(!Object.hasOwn(locked, 'deliverRemoteEvent'))
  const instance = Object.create(gateway)
  const traced = new Proxy(instance, {
    get(target, key) {
      const value = target[key]
      return typeof value === 'function' ? new Proxy(value, {}) : value
    },
  })
  const dispose = guard.install(traced)
  assert(guard.accepts({method:'POST', url:'/api/$events/result'}))
  dispose()
  assert.deepEqual(Object.keys(instance), [])
})
