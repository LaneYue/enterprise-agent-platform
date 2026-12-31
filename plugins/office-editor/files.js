import { createHash, randomUUID } from 'node:crypto'
import { constants, realpathSync } from 'node:fs'
import { access, lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isAllowedSessionDirectory, visibleHomePath } from '../shared/session-directory.js'

export const maxBytes = 20 * 1024 * 1024
const hash = value => createHash('sha256').update(value).digest('hex')
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value

export class OfficeError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function check(ok, status = 400, message = '请求不符合编辑器要求。') {
  if (!ok) throw new OfficeError(status, message)
}

export const permitted = ok => check(ok, 403, '当前账号无权编辑这个工作区的文件。')
const unchanged = ok => check(ok, 409, '原文件已经变化。请下载草稿，或重新打开最新版本。')

function contains(parent, file) {
  const rel = relative(parent, file)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

// A view can never supply its own cwd. An unassigned legacy session is
// accessible only to the local administrator, as in the login integration.
export function workspace(ctx, user, sessionId) {
  permitted(user && typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 256)
  const owner = ctx.dshLoginOwnership.lookup(sessionId)
  permitted(owner ? owner === user.username : user.isAdmin === true)
  const session = ctx.sessions.get(sessionId)
  permitted(session?.header.cwd)
  const policy = ctx.sandboxPolicy.resolve({ session })
  check(['workspace-write', 'danger-full-access'].includes(policy.mode), 403, '当前会话没有文件写入权限。')
  const root = policy.workspaceRoot
  permitted(root && isAbsolute(root))
  if (process.env.WORKTHINK_MANAGED === '1') {
    permitted(user.isAdmin === false && user.username === process.env.WORKTHINK_CONNECTOR_OWNER &&
      typeof user.checkPlatform === 'function')
    // The policy follows workspace switches. The session header keeps the initial directory.
    permitted(isAllowedSessionDirectory(process.env, root))
    if (contains(process.env.WORKTHINK_HOME, root)) permitted(contains(user.personalRoot, root))
    return resolve(root)
  }
  permitted(contains(session.header.cwd, root))
  if (!user.isAdmin) {
    // Windows env paths can use 8.3 names while DSH stores long paths.
    // Canonicalize the provisioner's parent, never follow an employee link.
    const parent = realpathSync.native(dirname(user.personalRoot))
    permitted(contains(join(parent, basename(user.personalRoot)), root))
  }
  return resolve(root)
}

export const officeFormats = Object.freeze(['docx', 'xlsx', 'pptx'])

export function officePath(root, supplied) {
  permitted(typeof supplied === 'string' && supplied.length > 0 && supplied.length <= 4096 && !supplied.includes('\0'))
  const path = resolve(root, supplied)
  permitted(contains(root, path) && path !== root)
  if (process.platform === 'win32') permitted(!path.slice(2).includes(':'))
  const format = extname(path).slice(1).toLowerCase()
  if (process.env.WORKTHINK_MANAGED === '1') {
    permitted(root !== process.env.HOME || visibleHomePath(root, path))
  }
  check(officeFormats.includes(format), 415, '当前工作区不支持原生编辑此文件格式。')
  return { path, format }
}

async function inspect(path) {
  const stat = await lstat(path)
  permitted(stat.isFile() && stat.nlink === 1 && relative(path, await realpath(path)) === '')
  check(stat.size > 0 && stat.size <= maxBytes, 413, '文档为空或超过 20 MB 编辑上限。')
  return stat
}

const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join()

async function readFileVersion(path) {
  const stat = await inspect(path)
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await file.stat()
    unchanged(opened.dev === stat.dev && opened.ino === stat.ino && opened.size === stat.size && opened.nlink === 1)
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      unchanged(bytesRead > 0)
      offset += bytesRead
    }
    const end = await file.stat()
    unchanged(end.size === bytes.length && end.mtimeMs === opened.mtimeMs)
    return { bytes, digest: hash(bytes), version: stamp(end), mode: stat.mode & 0o777 }
  } finally {
    await file.close()
  }
}

async function writeNew(path, bytes, mode = 0o600) {
  const handle = await open(path, 'wx', mode)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function stage(target, bytes, mode) {
  const tmp = join(dirname(target), '.workthink-' + randomUUID() + '.tmp')
  try {
    await writeNew(tmp, bytes, mode)
    return tmp
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(tmp).catch(() => {})
    throw error
  }
}

// Persistent originals and recovered drafts are outside the workspace and
// addressed only by server-generated names. One directory per owner + file.
export class OfficeFile {
  constructor(home, username, root, supplied) {
    const { path, format } = officePath(root, supplied)
    this.path = path
    this.format = format
    this.key = pathKey(path)
    this.versions = join(home, 'office-history', hash(username), hash(this.key))
    permitted(!contains(join(home, 'office-history'), path))
  }

  read() {
    return readFileVersion(this.path)
  }

  async changed(settle = 0) {
    // A cheap hint on focus / idle. Save always verifies the full digest.
    const versionHint = stamp(await inspect(this.path))
    if (versionHint === this.signature) {
      this.pending = undefined
      return false
    }
    if (settle) {
      if (this.pending?.version !== versionHint) this.pending = { version: versionHint, since: Date.now() }
      if (Date.now() - this.pending.since < settle) return false
    }
    const { digest, version } = await this.read()
    if (digest !== this.digest) return !settle || version === versionHint
    this.signature = version
    return false
  }

  async verify() {
    const current = await readFileVersion(this.path)
    unchanged(current.digest === this.digest)
    return current
  }

  async history() {
    const names = await readdir(this.versions).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (names === null) return []
    permitted(relative(this.versions, await realpath(this.versions)) === '')
    return names.filter(name => /^\d{13}-(original|draft|recovery)-[a-f0-9-]{36}\.(docx|xlsx|pptx)$/.test(name)
      && name.endsWith('.' + this.format)).sort().reverse().map(id => {
      const [timestamp, kind] = id.split('-')
      return { id, kind, time: Number(timestamp) }
    })
  }

  async version(id) {
    check((await this.history()).some(entry => entry.id === id), 404, '找不到该历史版本。')
    return (await readFileVersion(join(this.versions, id))).bytes
  }

  async ensureHistory() {
    for (const path of [dirname(dirname(this.versions)), dirname(this.versions), this.versions]) {
      try { await mkdir(path, { mode: 0o700 }) } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      permitted((await lstat(path)).isDirectory() && relative(path, await realpath(path)) === '')
    }
  }

  // Keep one baseline across tab closures so a subsequent script edit can be undone.
  async baseline(bytes) {
    const path = join(this.versions, 'last.' + this.format)
    if (!bytes) {
      try { return await readFileVersion(path) } catch (e) { if (e.code !== 'ENOENT') throw e }
      return
    }
    await this.ensureHistory()
    const tmp = await stage(path, bytes)
    try { await rename(tmp, path) } finally { await unlink(tmp).catch(() => {}) }
  }

  async remember(bytes, kind, previousRecovery) {
    check(bytes.length && bytes.length <= maxBytes, 413, '文档超出编辑大小限制。')
    await this.ensureHistory()
    const versions = await this.history()
    const id = [Math.max(Date.now(), (versions[0]?.time ?? 0) + 1), kind, randomUUID()].join('-') + '.' + this.format
    const target = join(this.versions, id)
    const tmp = await stage(target, bytes)
    try {
      await rename(tmp, target)
    } finally {
      await unlink(tmp).catch(() => {})
    }
    // Coalesce only this view's recovery copies. Other tabs keep their own drafts.
    let kept = 0
    for (const old of versions) {
      if ((old.kind === 'recovery' && old.id === previousRecovery) || ++kept > 4) {
        await unlink(join(this.versions, old.id)).catch(() => {})
      }
    }
    return id
  }

  // Serialized per file in this server. Recheck content after preparing the
  // replacement, including when an external writer kept the same file size.
  async save(bytes, authorize, checkPlatform) {
    check(bytes.length > 0 && bytes.length <= maxBytes, 413, '文档超出编辑大小限制。')
    const original = await this.verify()
    await access(this.path, constants.W_OK)
    check(original.mode & 0o222, 403, '原文件只读，请下载草稿。')
    const digest = hash(bytes)
    if (digest === original.digest) {
      authorize()
      return
    }
    const tmp = await stage(this.path, bytes, original.mode)
    try {
      const previous = await this.remember(original.bytes, 'original')
      if (checkPlatform) permitted(await checkPlatform())
      await this.verify()
      authorize()
      await rename(tmp, this.path)
      this.digest = digest
      this.signature = undefined
      this.pending = undefined
      return previous
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
}
