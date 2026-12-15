import { derive, digest, event, hashPassword, lockLogin, token, transaction, validLogin, validPassword,
  validToken, verifyPassword } from './shared.mjs'

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const expired = () => new HttpError(401, '登录已过期，请重新登录。')
const invalid = () => new HttpError(401, '账号或密码不正确，或账号已停用。')
const invalidInvite = () => new HttpError(400, '启用链接无效或已过期，请联系管理员。')

async function createSession(db, owner, previous) {
  if (previous && validToken(previous)) {
    await db.query('UPDATE login_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [digest(previous)])
  }
  const value = token()
  await db.query('INSERT INTO login_sessions(owner_id,token_hash) VALUES ($1,$2)', [owner, digest(value)])
  await event(db, owner, 'login')
  return value
}

export async function activate(pool, invitation, password, previous) {
  if (!validToken(invitation)) throw invalidInvite()
  if (!validPassword(password)) throw new HttpError(400, '密码需为 12 至 256 个字符。')
  return transaction(pool, async db => {
    const { rows:[invite] } = await db.query(
      'DELETE FROM invitations WHERE token_hash=$1 AND expires_at>now() RETURNING login', [digest(invitation)])
    if (!invite) throw invalidInvite()
    const hash = await hashPassword(password)
    const { rows:[employee] } = await db.query(
      'INSERT INTO employees(login,password_hash) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id', [invite.login, hash])
    if (!employee) throw invalidInvite()
    await db.query('INSERT INTO workspaces(owner_id) VALUES ($1)', [employee.id])
    await event(db, employee.id, 'activated')
    return createSession(db, employee.id, previous)
  })
}

export async function login(pool, name, password, previous) {
  if (!validLogin(name) || typeof password !== 'string' || !password || password.length > 256) throw invalid()
  const { rows:[user] } = await pool.query('SELECT id,password_hash FROM employees WHERE login=$1 AND enabled', [name])
  if (!await verifyPassword(password, user?.password_hash) || !user) throw invalid()
  return transaction(pool, async db => {
    await lockLogin(db,name)
    const check = await db.query('SELECT id FROM employees WHERE id=$1 AND enabled AND password_hash=$2',
      [user.id, user.password_hash])
    if (!check.rowCount) throw invalid()
    return createSession(db, user.id, previous)
  })
}

const selection = `SELECT s.id AS sid, s.owner_id, s.expires_at, s.generation AS login_generation,
  e.login, w.id, w.state, w.generation, w.operation_id, w.failure, host(w.address) AS address,
  w.archive_pending,w.archive_error,w.pending_at,w.pulse_at
  FROM login_sessions s JOIN employees e ON e.id=s.owner_id JOIN workspaces w ON w.owner_id=e.id
  WHERE e.enabled AND s.expires_at>now() AND s.revoked_at IS NULL`

export async function session(db, value, workspaceId, allowStopped = false) {
  if (!validToken(value)) return null
  const result = workspaceId
    ? await db.query(selection + ' AND s.workspace_hash=$1 AND w.id=$2' +
      (allowStopped ? '' : " AND s.generation=w.generation AND w.state='ready'"), [digest(value), workspaceId])
    : await db.query(selection + ' AND s.token_hash=$1', [digest(value)])
  return result.rows[0] ?? null
}

export async function revoke(pool, current) {
  if (!current) return
  await transaction(pool, async db => {
    await db.query('UPDATE login_sessions SET revoked_at=now() WHERE id=$1', [current.sid])
    await event(db, current.owner_id, 'logout', current.generation)
  })
}

export function status(row) {
  return { state:row.state, generation:row.generation, operationId:row.operation_id, failure:row.failure }
}

// Serialize only state transitions. Docker calls happen outside PostgreSQL locks.
export async function ensure(pool, current) {
  return transaction(pool, async db => {
    const { rows:[row] } = await db.query(selection + ' AND s.id=$1 FOR UPDATE OF w', [current.sid])
    if (!row) throw expired()
    const online = await db.query(`SELECT 1 FROM scheduler_state WHERE requested AND instance IS NOT NULL
      AND heartbeat_at > now()-interval '20 seconds'`)
    if (!online.rowCount) throw new HttpError(503,'工作区启动服务暂时离线，请稍后重试或联系管理员。')
    if (row.state==='ready') await db.query('UPDATE workspaces SET last_active_at=now(),pending_at=NULL WHERE id=$1',[row.id])
    if (['ready', 'queued', 'starting'].includes(row.state)) return status(row)
    if (row.state==='failed' && ['runtime_check','disabled'].includes(row.failure))
      throw new HttpError(409,'正在核对原工作区运行状态，请稍后重试。')
    const { rows:[next] } = await db.query(`UPDATE workspaces SET state='queued', generation=generation+1,
      failure=NULL,operation_id=gen_random_uuid(), updated_at=now() WHERE id=$1 RETURNING *`, [row.id])
    await event(db, row.owner_id, 'wake_requested', next.generation)
    return status(next)
  })
}

// Only a digest lives in the database. The one-use ticket travels in the
// body of a browser form, never in a URL, request log, or workspace cookie.
export async function issueTicket(db, current) {
  const value = token()
  const result = await db.query(`INSERT INTO handoffs(token_hash,session_id,generation)
    SELECT $1,s.id,w.generation FROM login_sessions s JOIN employees e ON e.id=s.owner_id
    JOIN workspaces w ON w.owner_id=e.id WHERE s.id=$2 AND s.revoked_at IS NULL AND e.enabled
    AND s.expires_at>now() AND w.state='ready' AND w.generation=$3`, [digest(value), current.sid, current.generation])
  if (!result.rowCount) throw new HttpError(409, '工作区状态已更新，请重新进入。')
  return value
}

export async function redeem(pool, ticket, workspaceId, key) {
  if (!validToken(ticket)) throw expired()
  return transaction(pool, async db => {
    const { rows:[claim] } = await db.query(
      'DELETE FROM handoffs WHERE token_hash=$1 AND expires_at>now() RETURNING session_id,generation', [digest(ticket)])
    if (!claim) throw expired()
    const { rows:[row] } = await db.query(selection +
      " AND s.id=$1 AND w.id=$2 AND w.generation=$3 AND w.state='ready' FOR UPDATE OF s,w",
    [claim.session_id, workspaceId, claim.generation])
    if (!row) throw expired()
    const value = derive(key, 'workspace-session', row.sid + ':' + row.generation)
    await db.query('UPDATE login_sessions SET workspace_hash=$1,generation=$2 WHERE id=$3',
      [digest(value), row.generation, row.sid])
    return value
  })
}

export async function activeSessions(db, ids) {
  if (!ids.length) return []
  const { rows } = await db.query(selection +
    " AND s.id=ANY($1::uuid[]) AND s.generation=w.generation AND w.state='ready'", [ids])
  return rows
}
