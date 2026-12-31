import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { realpathSync } from 'node:fs'
import { NativeView } from './engine.js'
import { BrowserView } from './browser-view.js'
import { OfficeFile, check, permitted, workspace } from './files.js'
import { validReplacement } from './ai.js'

const expired = '编辑会话已结束，请重新打开文档。'
const interrupted = '编辑进程已退出。请重新打开文件，查看最新内容和可恢复的草稿。'
const stale = '选区或内容已变化，请重新选择文字。'
const busy = '同时打开的文档过多，请先关闭一个编辑标签。'
const idleMs = 15 * 60 * 1000

function invalidate(record) {
  record.grant?.stop.abort()
  delete record.grant
  delete record.review
}

function status(record) {
  return { id: record.id, ...record.view.state(), review: record.review ?? null, external: record.external === true,
    recovery: record.recovery, change: record.change ?? null, message: record.message, epoch: record.epoch ?? 0 }
}

async function current(record, reference) {
  const { view, review } = record
  if (record.browser) {
    check(review && reference === review.reference && review.sequence === record.epoch, 409, stale)
    return review
  }
  check(review && reference === review.reference && review.sequence === view.sequence &&
    review.revision === view.doc.revision && review.before === await view.selected(), 409, stale)
  return review
}

export class EditorService {
  constructor(ctx, home, create = NativeView.create) {
    this.ctx = ctx
    this.home = realpathSync.native(home)
    this.create = create
    this.records = new Map()
    this.writes = new Map()
    this.stopped = new AbortController()
    this.replacing = 0
  }

  // Serialize writes from independent tabs and sessions to the same file.
  async exclusive(file, work) {
    const run = (this.writes.get(file.key) ?? Promise.resolve()).then(work)
    const tail = run.catch(() => {})
    this.writes.set(file.key, tail)
    try {
      return await run
    } finally {
      if (this.writes.get(file.key) === tail) this.writes.delete(file.key)
    }
  }

  async open(user, sessionId, path, authorize, signal, browser) {
    const root = workspace(this.ctx, user, sessionId)
    const file = new OfficeFile(this.home, user.username, root, path)
    check(!this.stopped.signal.aborted, 503, expired)
    // Reserve capacity synchronously before reading a byte or starting a helper.
    check(this.records.size + this.replacing < 8 &&
      [...this.records.values()].filter(item => item.username === user.username).length < 3, 429, busy)
    const id = randomUUID()
    const record = {
      id, username: user.username, isAdmin: user.isAdmin === true, sessionId, root, file, touched: Date.now(), pending: 0,
      tail: Promise.resolve(), closing: false, epoch: 0, browser: browser && file.format !== 'pptx',
    }
    this.records.set(id, record)
    const opening = async () => {
      try {
        if (user.checkPlatform) permitted(await user.checkPlatform(signal))
        const { bytes, digest, version } = await file.read()
        file.digest = digest
        file.signature = version
        signal.throwIfAborted()
        const latest = (await file.history())[0]
        if (latest?.kind === 'recovery') record.recovery = latest.id
        if (record.browser) {
          record.view = new BrowserView(file, bytes)
          // Tabs share the latest committed bytes, never each other's drafts.
          const peer = [...this.records.values()].find(other => other !== record && other.baseline &&
            other.username === record.username && other.file.key === file.key)
          record.baseline = peer?.baseline ?? { bytes }
          const previous = peer?.baseline ?? await file.baseline()
          if (previous && !previous.bytes.equals(bytes) && !record.view.revisions?.readOnly) {
            record.change = await BrowserView.externalChange(file, previous.bytes)
          }
          record.baseline.bytes = bytes
        } else record.view = await this.create(this.ctx.officeKit, file, bytes, this.stopped.signal)
        signal.throwIfAborted()
        permitted(authorize() === root)
        return status(record)
      } catch (error) {
        try { await record.view?.close?.() } finally { this.records.delete(id) }
        throw error
      }
    }
    const run = opening()
    record.tail = run.catch(() => {})
    return run
  }

  async queue(record, work) {
    check(!record.closing && record.view, 410, expired)
    check(record.pending < 16, 429, '操作过于频繁，请稍后重试。')
    record.touched = Date.now()
    record.pending++
    const run = record.tail.then(work)
    record.tail = run.catch(() => {})
    try { return await run } finally { record.pending-- }
  }

  async request(user, data, signal, live = () => user) {
    const { id, sessionId, action } = data
    const authorize = () => {
      const caller = live()
      permitted(caller && caller.username === user.username)
      return workspace(this.ctx, caller, sessionId)
    }
    if (action === 'open') return this.open(user, sessionId, data.path, authorize, signal, data.engine === 'better')
    const record = this.records.get(id)
    check(record, 410, expired)
    permitted(record.username === user.username && record.sessionId === sessionId)
    const entitled = () => permitted(authorize() === record.root)
    entitled()
    if (action === 'close') {
      await this.close(id)
      return { closed: true }
    }
    if (action === 'discard' && record.review?.reference === data.reference) {
      record.grant?.stop.abort()
    }
    return this.queue(record, async () => {
      signal.throwIfAborted()
      entitled()
      // Rendering and saving can race the helper exit just like the status poll.
      check(!record.view.failed, 410, interrupted)
      try {
        return await this.operate(record, data, entitled, user.checkPlatform)
      } catch (error) {
        check(!record.view.failed, 410, interrupted)
        throw error
      }
    })
  }

  // A shared selection is a short-lived, one-turn grant. Stop and normal
  // completion without a successful tool call must both unlock the editor.
  observe(sessionId, event) {
    if (event.type !== 'turn/end' && !(event.type === 'user/message' && event.data.source.kind === 'user')) return
    for (const record of this.records.values()) {
      const { review } = record
      if (record.sessionId !== sessionId || !review?.shared) continue
      if (event.type === 'user/message') {
        if (event.data.content.some(block => block.type === 'text' && block.text.includes('reference=' + review.reference))) {
          review.running = true
        }
      } else if (review.running) {
        record.message = '本轮没有写入改动，请检查对话结果或重新选择文字。'
        invalidate(record)
      }
    }
  }

  async rewrite(sessionId, reference, replacement, reason, signal) {
    const record = [...this.records.values()].find(item => item.sessionId === sessionId &&
      item.review?.shared && item.review.reference === reference)
    check(record, 409, stale)
    const grant = record.grant
    const { file } = record
    const authorize = () => {
      signal.throwIfAborted()
      check(grant && record.grant === grant && !grant.stop.signal.aborted &&
        record.review?.running && Date.now() < grant.expires, 409, stale)
      grant.entitled()
    }
    return this.queue(record, () => this.exclusive(file, async () => {
      const { view } = record
      let backup
      try {
        authorize()
        // A queued tool can outlive the browser's platform login.
        if (grant.checkPlatform) permitted(await grant.checkPlatform(signal))
        const { before } = await current(record, reference)
        const text = validReplacement(replacement, file.format)
        check(typeof reason === 'string' && reason.trim() && reason.length <= 1200, 422, '需要简要说明修改内容。')
        check(text !== before, 422, '改写结果与原文相同，未修改文件。')
        const original = await file.verify()
        if (record.browser) {
          const { next, target } = await view.rewrite(file, record.review, text)
          authorize()
          const previous = await file.save(next.bytes, authorize, grant.checkPlatform)
          check(previous, 409, '文件内容未改变。')
          record.change = { reference, target, version: previous }
          record.view = next
          record.baseline.bytes = next.bytes
          record.epoch++
          delete record.recovery
          delete record.message
          return { reference, title: basename(file.path), before, after: text, reason: reason.trim() }
        }
        const dirty = view.dirty
        const bytes = dirty ? (await view.snapshot()).bytes : original.bytes
        const draft = dirty ? await file.remember(bytes, 'draft') : undefined
        await current(record, reference)
        authorize()
        backup = { bytes, dirty }
        const rects = await view.replaceSelection(text)
        const snapshot = await view.snapshot()
        authorize()
        const previous = await file.save(snapshot.bytes, authorize, grant.checkPlatform)
        check(previous, 409, '文件内容未改变。')
        view.saved = snapshot.revision
        if (view.revisions) view.revisions.sourceTracking = view.revisions.tracking
        record.change = { reference, part: view.info.part, rects, version: draft ?? previous }
        record.external = false
        delete record.recovery
        delete record.message
        return { reference, title: basename(file.path), before, after: text, reason: reason.trim() }
      } catch (error) {
        if (backup) {
          // Reconstruct from the pre-edit bytes. An engine-level Undo need
          // not cover a multi-run replacement, especially in Impress.
          await view.close()
          record.view = await this.create(this.ctx.officeKit, file, backup.bytes, this.stopped.signal, view.revisions)
          if (backup.dirty) record.view.saved = -1
          record.epoch = (record.epoch ?? 0) + 1
        }
        record.message = signal.aborted || grant?.stop.signal.aborted ? '已停止改写，原文件未变动。'
          : error.status ? error.message : '保存失败，已保留改写前的内容。'
        throw error
      } finally {
        if (record.grant === grant) invalidate(record)
      }
    }))
  }

  async undoRewrite(record, reference, authorize, checkPlatform) {
    const { change, file, view } = record
    check(change && change.reference === reference && !view.dirty, 409, '文档已继续编辑，请从历史版本恢复。')
    check(this.records.size + this.replacing < 8, 429, busy)
    this.replacing++
    try {
      await this.exclusive(file, async () => {
        await file.verify()
        const bytes = await file.version(change.version)
        const next = record.browser ? new BrowserView(file, bytes) :
          await this.create(this.ctx.officeKit, file, bytes, this.stopped.signal, view.revisions)
        try {
          if (!record.browser && file.format !== 'docx' && change.part) await next.edit({ op: 'part', part: change.part })
          await file.save(bytes, authorize, checkPlatform)
        } catch (error) {
          await next.close?.()
          throw error
        }
        record.view = next
        if (record.browser) record.baseline.bytes = next.bytes
        record.epoch = (record.epoch ?? 0) + 1
        invalidate(record)
        delete record.change
        record.external = false
        record.message = change.external ? '已撤销外部修改并保存。' : '已撤销改写并保存。'
        await view.close?.()
      })
    } finally {
      this.replacing--
    }
  }

  async operate(record, data, authorize, checkPlatform) {
    const { view, file } = record
    if (record.browser && ['download','version','history','capture'].includes(data.action) && checkPlatform) {
      permitted(await checkPlatform())
      authorize()
    }
    const readOnly = view.revisions?.readOnly
    if (readOnly) {
      check(['status', 'render', 'download', 'history', 'reload', 'acknowledge'].includes(data.action), 403, readOnly)
      if (data.action === 'download') return { bytes: (await file.verify()).bytes, format: file.format }
    }
    if (record.browser) {
      if (data.action === 'download') return { bytes: view.bytes, format: file.format }
      if (data.action === 'version') return { bytes: await file.version(data.version), format: file.format }
      if (data.action === 'status') {
        if (record.grant && Date.now() >= record.grant.expires) {
          record.message = '本次选区已过期，请重新选择。'
          invalidate(record)
        }
        record.external = await file.changed(1200)
        if (record.external) invalidate(record)
        return status(record)
      }
      if (data.action === 'capture') {
        check(data.epoch === record.epoch, 409, stale)
        const selection = await view.capture(data)
        invalidate(record)
        record.review = { reference: randomUUID(), ...selection, sequence: record.epoch }
        return status(record)
      }
      if (['save', 'checkpoint', 'reload'].includes(data.action)) {
        if (checkPlatform) permitted(await checkPlatform())
        await this.exclusive(file, () => view.update(record, data, authorize, checkPlatform))
        if (data.action !== 'checkpoint') invalidate(record)
        return status(record)
      }
      check(['share', 'discard', 'undo-rewrite', 'history', 'acknowledge'].includes(data.action))
    }
    switch (data.action) {
      case 'status':
        if (record.grant && Date.now() >= record.grant.expires) {
          invalidate(record)
          record.message = '本次选区已过期，请重新选择。'
        }
        record.external = await file.changed()
        if (view.dirty && !record.review && view.checkpoint?.frame !== view.frame) {
          if (checkPlatform) permitted(await checkPlatform())
          authorize()
          await this.backup(record)
        }
        break
      case 'render': return view.render(data)
      case 'selection': return { text: await view.selected(), sequence: view.sequence }
      case 'acknowledge': delete record.message; break
      case 'undo-rewrite':
        await this.undoRewrite(record, data.reference, authorize, checkPlatform)
        break
      case 'edit':
        delete record.message
        invalidate(record)
        check(data.event && typeof data.event === 'object')
        await view.edit(data.event)
        if (view.dirty) {
          delete record.recovery
          delete record.change
        }
        break
      case 'capture': {
        delete record.message
        const before = await view.selected()
        check(before.trim() && before.length <= 6000, 422, '请选中 1 至 6000 个字符。')
        if (file.format === 'xlsx') check(!/[\t\r\n]/.test(before) && !view.formula?.startsWith('='), 422, '请选择单个文本单元格。')
        invalidate(record)
        record.review = { reference: randomUUID(), before, sequence: view.sequence, revision: view.doc.revision }
        break
      }
      case 'share': {
        const review = await current(record, data.reference)
        check(!record.grant, 409, stale)
        await file.verify()
        record.grant = { entitled: authorize, checkPlatform, expires: Date.now() + 300000, stop: new AbortController() }
        review.shared = true
        break
      }
      case 'discard':
        if (record.review?.reference === data.reference) invalidate(record)
        break
      case 'save': {
        if (view.revisions && !view.dirty) break
        await this.exclusive(file, async () => {
          const snapshot = await view.snapshot()
          await file.save(snapshot.bytes, authorize, checkPlatform)
          view.saved = snapshot.revision
          if (view.revisions) view.revisions.sourceTracking = view.revisions.tracking
          delete record.recovery
          record.external = false
        })
        break
      }
      case 'download': return { bytes: (await view.snapshot()).bytes, format: file.format }
      case 'history': return { versions: await file.history() }
      case 'revisions':
      case 'restore':
      case 'reload': {
        const switching = data.action === 'revisions'
        const { tracking, show } = data
        if (switching) {
          check(file.format === 'docx' && view.revisions && typeof tracking === 'boolean' && typeof show === 'boolean')
          check(!record.review, 409, '请先完成或取消选区改写。')
          if (tracking === view.revisions.tracking && show === view.revisions.show) break
          if (checkPlatform) permitted(await checkPlatform())
        }
        // Open the new document before releasing the old one. A bad version,
        // failed import or failed backup must leave unsaved input usable.
        check(this.records.size + this.replacing < 8, 429, busy)
        this.replacing++
        try {
          // Writer reads tracking and display settings at open time. Switch on
          // a working copy without writing the original or clearing a draft.
          const source = switching ? (view.dirty ? await view.snapshot() : await file.verify()) :
            data.action === 'reload' ? await file.read() : { bytes: await file.version(data.version) }
          const mode = switching ? { tracking, show } : undefined
          const next = await this.create(this.ctx.officeKit, file, source.bytes, this.stopped.signal, mode)
          try {
            if (data.action !== 'reload') check(!next.revisions?.readOnly, 403, next.revisions?.readOnly)
            if (switching) {
              await next.snapshot()
              next.revisions.sourceTracking = view.revisions.sourceTracking
              if (view.dirty) {
                next.saved = -1
                if (view.checkpoint) next.checkpoint = { id: view.checkpoint.id, frame: -1 }
              }
              if (checkPlatform) permitted(await checkPlatform())
            } else if (view.dirty) await this.backup(record)
            authorize()
          } catch (error) {
            await next.close()
            throw error
          }
          if (data.action === 'restore') next.saved = -1
          invalidate(record)
          record.view = next
          if (switching) {
            record.epoch = (record.epoch ?? 0) + 1
            // Showing deletions can reflow the page. Only the undo version
            // remains valid when the old highlight no longer has a location.
            if (record.change && show !== view.revisions.show) record.change.rects = []
          } else {
            delete record.change
            delete record.message
            delete record.recovery
          }
          if (data.action === 'reload') {
            file.digest = source.digest
            file.signature = source.version
            record.external = false
          }
          await view.close()
        } finally {
          this.replacing--
        }
        break
      }
      default: check(false)
    }
    return status(record)
  }

  async backup(record) {
    const { file, view } = record
    if (view.checkpoint && view.checkpoint.frame === view.frame) return
    const { bytes } = await view.snapshot()
    const id = await this.exclusive(file, () => file.remember(bytes, 'recovery', view.checkpoint?.id))
    view.checkpoint = { id, frame: view.frame }
  }

  async close(id) {
    const record = this.records.get(id)
    if (!record) return
    if (record.closing) return record.closing
    invalidate(record)
    record.closing = record.tail.then(async () => {
      const { view } = record
      try {
        if (record.baseline) {
          await this.exclusive(record.file, async () => {
            const active = [...this.records.values()].some(other => !other.closing && other.baseline === record.baseline)
            if (!active) await record.file.baseline(record.baseline.bytes)
          })
        } else if (view?.dirty && !view.failed) await this.backup(record)
      } finally {
        try { await view?.close?.() } finally { this.records.delete(id) }
      }
    })
    return record.closing
  }

  async reap(now = Date.now()) {
    const idle = [...this.records].filter(([, r]) => r.view && !r.pending && now - r.touched >= idleMs)
    await Promise.allSettled(idle.map(([id]) => this.close(id)))
  }

  async dispose() {
    const closing = [...this.records.keys()].map(id => this.close(id))
    await Promise.allSettled(closing)
    this.stopped.abort()
  }
}
