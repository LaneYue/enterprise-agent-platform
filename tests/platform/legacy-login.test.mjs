import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { platform } from '../../apps/platform/src/server.mjs'
import { hashPassword, token } from '../../apps/platform/src/shared.mjs'

test('the shared initial password opens only the change prompt and never creates a session', async t => {
  const username = 'employee.migration-test+team@example.invalid'
  const password = token()
  const user = {password_hash:await hashPassword(password),must_change_password:true}
  // Only allow the account lookup. The gateway must never start a write
  // transaction until the employee has supplied a code and a new password.
  const pool = {async query(sql,params) {
    assert.match(sql,/FROM employees WHERE login=/)
    assert.deepEqual(params,[username])
    return {rows:[user]}
  }}
  const probe = createServer().listen(0,'127.0.0.1')
  await once(probe,'listening')
  const {port} = probe.address()
  await new Promise(resolve=>probe.close(resolve))
  const server = platform(pool,{port,key:token()}).listen(port,'127.0.0.1')
  t.after(()=>{server.close(); server.closeAllConnections()})
  await once(server,'listening')
  const origin = 'http://127.0.0.1:'+port
  const post = (path,body) => fetch(origin+'/platform/'+path,{method:'POST',
    headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)})
  const login = async fields => {
    const res = await post('login',{username,password,...fields})
    assert.equal(res.headers.has('set-cookie'),false)
    return res
  }
  assert.equal((await login({password:token()})).status,401)
  assert.deepEqual(await (await login({})).json(),{mustChangePassword:true})
  assert.equal((await login({newPassword:token()})).status,400)
  assert.equal((await login({newPassword:password,activationCode:token()})).status,400)
  assert.equal((await login({newPassword:'🐳'.repeat(7),activationCode:token()})).status,400)
  assert.equal((await post('workspace/ensure',{})).status,401)
  assert.equal((await post('workspace/open',{})).status,401)
})
