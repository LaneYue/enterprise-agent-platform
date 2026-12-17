import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { internalServer } from '../../apps/platform/src/files.mjs'
import { Gateway } from '../../apps/platform/src/gateway.mjs'
import { derive, digest } from '../../apps/platform/src/shared.mjs'

const owner = {
  id: '81dde885-7791-4d48-8f23-f629c6a06134',
  sid: '50450769-844f-4d94-afd4-4ed59f4e9e56',
  generation: 7, address: '127.0.0.1',
}
const token = 'a'.repeat(64)
const key = 'b'.repeat(64)

test('the internal connector check immediately stops authorizing revoked sessions and cannot cross routes', async t => {
  let authorized = owner
  let checks = 0
  const pool = { async query(sql, [ids]) {
    checks++
    assert.match(sql, /s\.revoked_at IS NULL/)
    assert.match(sql, /e\.enabled/)
    assert.match(sql, /s\.generation=w\.generation/)
    assert.deepEqual(ids, [owner.sid])
    return { rows: authorized ? [authorized] : [] }
  } }
  const gateway = new Gateway(pool, key)
  clearInterval(gateway.timer)
  t.after(() => gateway.close())
  gateway.entries.set(owner.sid, { ...owner, cookie: 'dsh_session=' + token, channels: new Set() })
  const server = internalServer(pool, key, gateway)
  const call = ({ id, generation }, body = digest(token), bearer = derive(key, 'ingest', id + ':' + generation)) =>
    new Promise(resolve => {
      const request = Object.assign(Readable.from([Buffer.from(body)]), {
        url: '/internal/' + id + '/' + generation + '/connector-session',
        method: 'POST', headers: { authorization: 'Bearer ' + bearer },
        socket: { remoteAddress: owner.address },
      })
      server.emit('request', request, { writeHead: code => ({ end: () => resolve(code) }) })
    })
  assert.equal(await call(owner), 204)
  assert.equal(await call(owner, token), 403)
  assert.equal(await call(owner, digest(token), 'invalid'), 403)
  assert.equal(await call({ ...owner, generation: 6 }), 403)
  assert.equal(await call({ ...owner, id: '577b0915-baa1-4f8b-aa69-179889810aad' }), 403)
  assert.equal(await gateway.connectorSession({ ...owner, address: '127.0.0.2' }, digest(token)), false)
  assert.equal(checks, 1)
  authorized = { ...owner, generation: 8 }
  assert.equal(await call(owner), 403)
  authorized = undefined
  assert.equal(await call(owner), 403)
  assert.equal(gateway.entries.has(owner.sid), true)
  assert.equal(checks, 3)
})

test('a replaced gateway entry is refused even if the ongoing platform query observed a live session', async t => {
  let finish
  const query = new Promise(resolve => { finish = resolve })
  const gateway = new Gateway({ query: () => query }, key)
  clearInterval(gateway.timer)
  t.after(() => gateway.close())
  gateway.entries.set(owner.sid, { ...owner, cookie: 'dsh_session=' + token, channels: new Set() })
  const pending = gateway.connectorSession(owner, digest(token))
  gateway.disconnect(owner.sid)
  gateway.entries.set(owner.sid, { ...owner, cookie: 'dsh_session=' + 'c'.repeat(64), channels: new Set() })
  finish({ rows: [owner] })
  assert.equal(await pending, false)
})
