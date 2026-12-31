import { unzipSync } from 'fflate'
import { randomUUID } from 'node:crypto'
import { SaxesParser } from 'saxes'
import { check, maxBytes, OfficeError } from './files.js'
import { inspectWord, prepareWord } from './revisions.js'

const standard = 'http://schemas.openxmlformats.org/'
const strict = 'http://purl.oclc.org/ooxml/'
const relationships = standard + 'package/2006/relationships'

// Decode in slices so a worksheet never needs a full second copy as a UTF-16 string.
function parsePart(bytes, visit) {
  check(bytes?.length)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const parser = new SaxesParser({ xmlns: true })
  let depth = 0
  parser.on('doctype', () => check(false))
  parser.on('opentag', tag => {
    check(++depth <= 256)
    if (depth <= 3) visit(tag, depth)
  })
  parser.on('closetag', () => depth--)
  for (let i = 0; i < bytes.length; i += 65536) {
    parser.write(decoder.decode(bytes.subarray(i, i + 65536), { stream: true }))
  }
  parser.write(decoder.decode()).close()
}

function validateWorkbook(bytes, workbook, rels) {
  const links = new Map()
  parsePart(rels, ({ local, uri, attributes }, depth) => {
    check(uri === relationships && local === (depth === 1 ? 'Relationships' : 'Relationship'))
    if (depth === 1) return
    const id = attributes.Id?.value
    check(depth === 2 && id && !links.has(id))
    links.set(id, attributes)
  })
  const targets = new Map()
  let ns, rel, sheets = false
  parsePart(workbook, ({ local, uri, attributes }, depth) => {
    if (depth === 1) {
      check(local === 'workbook' && [standard + 'spreadsheetml/2006/main', strict + 'spreadsheetml/main'].includes(uri))
      ns = uri
      rel = ns.startsWith(strict) ? strict + 'officeDocument/relationships' : standard + 'officeDocument/2006/relationships'
    }
    if (depth === 2) sheets = local === 'sheets' && uri === ns
    if (!sheets || depth !== 3) return
    const id = Object.values(attributes).find(a => a.uri === rel && a.local === 'id')?.value
    const link = links.get(id)
    check(local === 'sheet' && uri === ns && link && (!link.TargetMode || link.TargetMode.value === 'Internal'))
    const kind = ['worksheet', 'chartsheet', 'dialogsheet'].find(name => link.Type?.value === rel + '/' + name)
    const target = link.Target?.value
    check(kind && target)
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target
    check(!targets.has(path))
    targets.set(path, kind)
  })
  check(targets.size)
  const parts = unzipSync(bytes, { filter: ({ name }) => targets.has(name) })
  for (const [path, kind] of targets) {
    let data = false
    parsePart(parts[path], ({ local, uri }, depth) => {
      if (depth === 1) check(local === kind && uri === ns)
      if (depth === 2 && local === 'sheetData' && uri === ns) data = true
    })
    check(kind !== 'worksheet' || data)
  }
}

// Reject truncated saves and wrong formats before replacing either a live view or a file.
function validate(bytes, format) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxBytes, 413)
  const main = format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml'
  const seen = new Set()
  let total = 0
  try {
    const parts = unzipSync(bytes, { filter({ name, originalSize, size, compression }) {
      const key = name.toLowerCase()
      check(!seen.has(key) && seen.size < 20000 && !/^\x2f|\\|\0|(?:^|\/)\.\.?(?:\/|$)/.test(key))
      seen.add(key)
      check(Number.isSafeInteger(originalSize) && originalSize >= 0)
      total += originalSize
      check(total <= 128 * 1024 * 1024 && (compression === 8 || (compression === 0 && originalSize === size)))
      if (format === 'xlsx' && (name === main || name === 'xl/_rels/workbook.xml.rels')) {
        check(originalSize <= 2 * 1024 * 1024)
        return true
      }
      return name === main
    } })
    check(seen.has('[content_types].xml') && seen.has('_rels/.rels') && parts[main]?.length)
    if (format === 'xlsx') return validateWorkbook(bytes, parts[main], parts['xl/_rels/workbook.xml.rels'])
    let ns, body = false
    parsePart(parts[main], ({ local, uri }, depth) => {
      if (depth === 1) {
        check(local === 'document' && [standard + 'wordprocessingml/2006/main', strict + 'wordprocessingml/main'].includes(uri))
        ns = uri
      }
      if (depth === 2 && local === 'body' && uri === ns) {
        check(!body)
        body = true
      }
    })
    check(body)
  } catch {
    throw new OfficeError(422, '文件不完整或格式不符，已保留当前内容。')
  }
}

export class BrowserView {
  constructor(file, bytes) {
    this.format = file.format
    validate(bytes, file.format)
    if (file.format === 'docx') this.revisions = inspectWord(bytes)
    this.bytes = bytes
  }

  state() {
    return { format: this.format, revisions: this.revisions }
  }

  static async externalChange(file, bytes) {
    return { reference: randomUUID(), external: true, version: await file.remember(bytes, 'original') }
  }

  async update(record, data, authorize, checkPlatform) {
    const { file } = record
    authorize()
    if (data.action === 'reload') {
      const source = await file.read()
      const next = new BrowserView(file, source.bytes)
      if (file.digest !== source.digest) {
        record.change = source.bytes.equals(record.baseline.bytes) ? null :
          await BrowserView.externalChange(file, record.baseline.bytes)
      }
      authorize()
      record.view = next
      record.epoch++
      file.digest = source.digest
      file.signature = source.version
      file.pending = undefined
    } else {
      let next = new BrowserView(file, data.bytes)
      check(!next.revisions?.readOnly, 403, next.revisions?.readOnly)
      if (next.revisions && typeof data.tracking === 'boolean' && next.revisions.tracking !== data.tracking) {
        next = new BrowserView(file, prepareWord(next.bytes, { tracking: data.tracking, show: true }).bytes)
        check(!next.revisions.readOnly && next.revisions.tracking === data.tracking, 422, '无法保存修订设置。')
      }
      const recover = async () => {
        record.recovery = await file.remember(next.bytes, 'recovery', record.checkpoint)
        record.checkpoint = record.recovery
      }
      if (data.action === 'checkpoint') return recover()
      try {
        check(data.epoch === record.epoch, 409, '文档已发生变化，已保留草稿。')
        await file.save(next.bytes, authorize, checkPlatform)
      } catch (error) {
        if (error.status === 409) await recover()
        throw error
      }
      record.view = next
      delete record.change
      delete record.recovery
    }
    record.baseline.bytes = record.view.bytes
    record.external = false
    delete record.message
  }

  async capture({ before, target }) {
    check(typeof before === 'string' && before.trim() && before.length <= 6000 && target, 422, '请选中 1 至 6000 个字符。')
    const { checkTarget } = await import('./better-engine.js')
    await checkTarget(this.format, this.bytes, target, before)
    return { before, target }
  }

  async rewrite(file, review, text) {
    const { replaceTarget } = await import('./better-engine.js')
    const { bytes, target } = await replaceTarget(this.format, this.bytes, review.target, review.before, text)
    const next = new BrowserView(file, Buffer.from(bytes))
    check(!next.revisions?.readOnly, 403, next.revisions?.readOnly)
    return { next, target }
  }
}
