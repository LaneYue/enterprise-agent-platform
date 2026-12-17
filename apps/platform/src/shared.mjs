import { createHash, createHmac, randomBytes, pbkdf2, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

export const token = () => randomBytes(32).toString('base64url')
export const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
export const digest = value => createHash('sha256').update(value).digest('hex')
export const derive = (key, purpose, id) => createHmac('sha256', key).update(purpose + ':' + id).digest('base64url')
// Legacy /admin/users accepted a free-form name. Only the offline importer
// may create those identities. Normal invitations accept short IDs or email.
export const validAccount = name => typeof name==='string' && name.isWellFormed() &&
  name.trim()!=='' && [...name].length<=80 && !/[\x00-\x1f\x7f]/.test(name)
export const shortLogin = name => typeof name==='string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)
export const validLogin = name => validAccount(name) && (shortLogin(name) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name))
// Match SQLite NOCASE for duplicate checks. Login itself uses the stored spelling.
export const loginKey = name => name.replace(/[A-Z]/g,c=>c.toLowerCase())
export const activationURL = (origin,activate,user) => origin+'/#'+new URLSearchParams({activate,user})
export const validPassword = value => typeof value==='string' && value.isWellFormed() &&
  [...value].length>=8 && [...value].length<=256
const legacyKdf = promisify(pbkdf2)
export const isLegacyHash = value => typeof value==='string' && /^pbkdf2-sha256\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(value)
const kdf = promisify(scrypt)
const stretch = (value, salt) => kdf(value, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })

export async function hashPassword(value) {
  if (!validPassword(value)) throw new Error('密码需为 8 至 256 个字符。')
  const salt = randomBytes(16).toString('hex')
  return 's1:' + salt + ':' + (await stretch(value, salt)).toString('hex')
}

export async function verifyPassword(value, encoded) {
  // Only imported workthink accounts use PBKDF2, until their first login.
  if (isLegacyHash(encoded)) {
    const [,salt,expected] = encoded.split('$')
    const actual = await legacyKdf(value,Buffer.from(salt,'hex'),600000,32,'sha256')
    return timingSafeEqual(Buffer.from(expected,'hex'),actual)
  }
  // Use the same KDF for an unknown or inactive login.
  const [version, salt, expected] = (encoded ?? '').split(':')
  const actual = await stretch(value, salt || '0'.repeat(32))
  return version === 's1' && /^[a-f0-9]{64}$/.test(expected) && timingSafeEqual(Buffer.from(expected, 'hex'), actual)
}

export async function transaction(pool, fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export function event(db, owner, kind, generation = null) {
  return db.query('INSERT INTO activity(owner_id, kind, generation) VALUES($1,$2,$3)', [owner, kind, generation])
}

// Prevent a password check that just finished from creating a fresh session
// between an account disable and its revocation of all prior sessions.
export function lockLogin(db, name) {
  return db.query('SELECT pg_advisory_xact_lock(803106,hashtext($1))',[loginKey(name)])
}

export function lockLogins(db, names) {
  return db.query(`SELECT pg_advisory_xact_lock(803106,hashtext(name))
    FROM (SELECT DISTINCT unnest($1::text[]) AS name ORDER BY name) keys`, [names.map(loginKey)])
}
