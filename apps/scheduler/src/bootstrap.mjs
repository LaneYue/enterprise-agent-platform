// Executed via docker exec in the newly provisioned private container only.
// The scheduler sends the two per-workspace passwords via stdin, never argv,
// Compose env, browser or log. The user's platform password never enters DSH.
import { networkInterfaces } from 'node:os'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
const job = JSON.parse(readFileSync(0, 'utf8'))
const ip = Object.values(networkInterfaces()).flat().find(n => !n.internal && n.family === 'IPv4').address
const origin = 'http://' + ip + ':3080'
const attempts = []

async function request(path, body, cookie) {
  const response = await fetch(origin + path, {
    method:body ? 'POST' : 'GET', redirect:'error', signal:AbortSignal.timeout(6000),
    headers:{origin, ...(cookie ? {cookie} : {}), 'content-type':'application/json'},
    body:body ? JSON.stringify(body) : undefined,
  })
  const sid = response.headers.getSetCookie().find(x => x.startsWith('dsh_session='))?.split(';')[0]
  const data = await response.json().catch(() => null)
  attempts.push(response.status)
  return { data, sid, status:response.status }
}

async function provision() {
  let user = await request('/api/auth/login', job.employee)
  if (user.status !== 200 && job.first) {
    const path = user.status === 500 ? '/api/auth/setup' : '/api/auth/login'
    const admin = await request(path, job.admin)
    if (!admin.sid || admin.status !== 200) throw new Error('initialization failed')
    try {
      const result = await request('/api/auth/admin/users', { ...job.employee, isAdmin:false }, admin.sid)
      if (result.status !== 201) throw new Error('employee not created')
    } finally {
      await request('/api/auth/logout', {}, admin.sid)
    }
    user = await request('/api/auth/login', job.employee)
  }
  if (!user.sid || user.status !== 200) throw new Error('missing employee')
  try {
    const {data} = await request('/api/auth/me', null, user.sid)
    if (data?.username !== job.employee.username || data.isAdmin !== false) throw new Error('wrong employee')
    const sessions = await request('/api/session/list', {
      type:'client-request', rpcId:'workthink-readiness', method:'session/list', payload:{args:{_request:{}}},
    }, user.sid)
    if (sessions.status !== 200 || sessions.data?.result?.ok !== true) throw new Error('session list unavailable')
  } finally {
    await request('/api/auth/logout', {}, user.sid)
  }
}

try {
  await provision()
  const official='/tmp/workthink-official.json'
  const next=official+'.'+randomUUID()
  writeFileSync(next,JSON.stringify({access:job.official??null}),{flag:'wx',mode:0o600})
  renameSync(next,official)
  const file='/tmp/workthink-intake.json'
  const temp=file+'.'+randomUUID()
  writeFileSync(temp,JSON.stringify(job.intake),{flag:'wx',mode:0o600})
  renameSync(temp,file)
  console.log('ready')
} catch {
  // Only numeric status codes leave the container. Never print a response
  // body, exception, account name, session or secret into the scheduler log.
  console.log('unavailable ' + attempts.join(','))
}
