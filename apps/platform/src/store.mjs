import { derive, digest, event, hashPassword, isLegacyHash, lockLogin, token, transaction, validAccount, validPassword,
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
const paused=()=>new HttpError(503,'平台正在备份。请稍后再试，原有账号和文件会保留。')

// Serialize the start of a maintenance window with the last login,
// activation or wake. Keep the scheduler table read-only to the gateway.
async function checkAdmission(db) {
  // Read the gate in a fresh statement after taking the shared lock.
  if(!(await db.query('SELECT pg_try_advisory_xact_lock_shared(803412) AS ok')).rows[0].ok||
     !(await db.query('SELECT 1 FROM scheduler_state WHERE maintenance_id IS NULL')).rowCount) throw paused()
}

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
  if (!validPassword(password)) throw new HttpError(400, '密码需为 8 至 256 个字符。')
  return transaction(pool, async db => {
    await checkAdmission(db)
    const { rows:[invite] } = await db.query(
      'SELECT login FROM invitations WHERE token_hash=$1 AND expires_at>clock_timestamp()', [digest(invitation)])
    if (!invite) throw invalidInvite()
    const hash = await hashPassword(password)
    await lockLogin(db,invite.login)
    // Hashing and the login lock can outlast the ticket. now() would still
    // report the transaction start even after the invitation has expired.
    const { rows:[employee] } = await db.query(`INSERT INTO employees(login,password_hash)
      SELECT login,$2 FROM invitations WHERE login=$1 AND token_hash=$3 AND expires_at>clock_timestamp()
      ON CONFLICT DO NOTHING RETURNING id`,[invite.login,hash,digest(invitation)])
    if (!employee) throw invalidInvite()
    // Keep the invitation visible to the department assignment trigger.
    // The same transaction must consume exactly the ticket we verified.
    // RETURNING evaluates after any row-lock wait. Failure rolls back the
    // employee, the invitation consumption and both assignment triggers.
    const consumed=await db.query(`DELETE FROM invitations WHERE token_hash=$1 AND login=$2
      RETURNING expires_at>clock_timestamp() AS valid`,[digest(invitation),invite.login])
    if(!consumed.rows[0]?.valid) throw invalidInvite()
    await db.query('INSERT INTO workspaces(owner_id) VALUES ($1)', [employee.id])
    await db.query(`INSERT INTO activity(owner_id,kind,actor,source,outcome)
      VALUES($1,'activated',$2,(SELECT department FROM employee_departments WHERE owner_id=$1),'success')`,
    [employee.id,invite.login])
    return createSession(db, employee.id, previous)
  })
}

// A shared initial password only reveals the change prompt. No ticket or
// session exists until the personal code and the new password commit together.
export async function login(pool, name, password, previous, {newPassword,activationCode} = {}) {
  // Existing scrypt accounts were created using UTF-16 length, so only
  // enforce the new minimum when setting a password.
  if (!validAccount(name) || typeof password !== 'string' || !password || !password.isWellFormed() || [...password].length > 256) throw invalid()
  const { rows:[user] } = await pool.query(
    'SELECT id,password_hash,must_change_password FROM employees WHERE login=$1 AND enabled', [name])
  if (!await verifyPassword(password, user?.password_hash) || !user) throw invalid()

  const changing = newPassword !== undefined || activationCode !== undefined
  if (user.must_change_password && !changing) return null
  if (changing) {
    if (!user.must_change_password) throw invalid()
    if (!validToken(activationCode)) throw new HttpError(400,'请填写管理员单独发给你的个人启用码。')
    if (!validPassword(newPassword)) throw new HttpError(400,'新密码需为 8 至 256 个字符。')
    if (newPassword === password) throw new HttpError(400,'新密码不能与初始密码相同。')
  }
  // Avoid holding a connection or login lock during either expensive hash.
  const upgrading = isLegacyHash(user.password_hash)
  if (upgrading && !validPassword(password)) throw invalid()
  const replacement = changing || upgrading
    ? await hashPassword(changing ? newPassword : password) : null
  return transaction(pool, async db => {
    await checkAdmission(db)
    await lockLogin(db,name)
    if (replacement) {
      const {rows:[result]} = await db.query('SELECT public.replace_password($1,$2,$3,$4) AS ok',
        [user.id,user.password_hash,replacement,changing ? digest(activationCode) : null])
      if (!result.ok) {
        if (changing) throw new HttpError(401,'个人启用码无效或登录信息已变化，请核对后重试。')
        throw invalid()
      }
    } else {
      const check = await db.query('SELECT id FROM employees WHERE id=$1 AND enabled AND NOT must_change_password AND password_hash=$2',
        [user.id, user.password_hash])
      if (!check.rowCount) throw invalid()
    }
    return createSession(db, user.id, previous)
  })
}

const selection = `SELECT s.id AS sid, s.owner_id, s.expires_at, s.generation AS login_generation,
  e.login, e.display_name, w.id, w.state, w.generation, w.operation_id, w.failure, host(w.address) AS address,
  w.archive_pending,w.archive_error,w.pending_at,w.pulse_at,w.dsh_login,
  (SELECT maintenance_id IS NOT NULL FROM scheduler_state) AS maintenance
  FROM login_sessions s JOIN employees e ON e.id=s.owner_id JOIN workspaces w ON w.owner_id=e.id
  WHERE e.enabled AND NOT e.must_change_password AND s.expires_at>now() AND s.revoked_at IS NULL`

export async function session(db, value, workspaceId, allowStopped = false) {
  if (!validToken(value)) return null
  const result = workspaceId
    ? await db.query(selection + ' AND s.workspace_hash=$1 AND w.id=$2' +
      (allowStopped ? '' : " AND s.generation=w.generation AND w.state='ready'"), [digest(value), workspaceId])
    : await db.query(selection + ' AND s.token_hash=$1', [digest(value)])
  if(result.rows[0]?.maintenance) throw paused()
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
    await checkAdmission(db)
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
    JOIN workspaces w ON w.owner_id=e.id WHERE s.id=$2 AND s.revoked_at IS NULL AND e.enabled AND NOT e.must_change_password
    AND s.expires_at>now() AND w.state='ready' AND w.generation=$3
    AND (SELECT maintenance_id IS NULL FROM scheduler_state)`, [digest(value), current.sid, current.generation])
  if (!result.rowCount) throw new HttpError(409, '工作区状态已更新，请重新进入。')
  return value
}

export async function redeem(pool, ticket, workspaceId, key) {
  if (!validToken(ticket)) throw expired()
  return transaction(pool, async db => {
    await checkAdmission(db)
    const { rows:[claim] } = await db.query(
      'SELECT session_id,generation FROM handoffs WHERE token_hash=$1 AND expires_at>now()', [digest(ticket)])
    if (!claim) throw expired()
    const { rows:[row] } = await db.query(selection +
      " AND s.id=$1 AND w.id=$2 AND w.generation=$3 AND w.state='ready' FOR UPDATE OF s,w",
    [claim.session_id, workspaceId, claim.generation])
    if (!row) throw expired()
    // Lock the login session before consuming the one-use handoff, in
    // the same order as a simultaneous password reset. Only one caller wins.
    const consumed=await db.query(`DELETE FROM handoffs WHERE token_hash=$1 AND session_id=$2 AND generation=$3
      AND expires_at>clock_timestamp()`,[digest(ticket),row.sid,row.generation])
    if(!consumed.rowCount)throw expired()
    const value = derive(key, 'workspace-session', row.sid + ':' + row.generation)
    await db.query('UPDATE login_sessions SET workspace_hash=$1,generation=$2 WHERE id=$3',
      [digest(value), row.generation, row.sid])
    return value
  })
}

export async function activeSessions(db, ids) {
  if (!ids.length) return []
  const { rows } = await db.query(selection +
    " AND s.id=ANY($1::uuid[]) AND s.generation=w.generation AND w.state='ready'"+
    " AND (SELECT maintenance_id IS NULL FROM scheduler_state)", [ids])
  return rows
}
