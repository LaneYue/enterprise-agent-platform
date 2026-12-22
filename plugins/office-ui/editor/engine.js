import sharp from 'sharp'
import { check, maxBytes } from './files.js'
import { inspectWord, prepareWord } from './revisions.js'

const mime = 'text/plain;charset=utf-8'
const moves = new Set(['SelectAll', 'GoToStartOfDoc', 'GoToEndOfDoc'])
const formatting = new Set(['Undo', 'Redo', 'Bold', 'Italic', 'Underline', 'LeftPara', 'CenterPara', 'RightPara',
  'JustifyPara', 'DefaultBullet', 'DefaultNumbering'])
const structural = { xlsx: ['InsertRowsBefore', 'InsertColumnsBefore'], pptx: ['DuplicatePage'] }
const keys = {
  ArrowDown: 1024, ArrowUp: 1025, ArrowLeft: 1026, ArrowRight: 1027,
  Home: 1028, End: 1029, PageUp: 1030, PageDown: 1031,
  Enter: 1280, Escape: 1281, Tab: 1282, Backspace: 1283, Delete: 1286,
}

function integer(value, max, min = 0) {
  check(Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}

function rect(text) {
  const values = text.split('{', 1)[0].replace(/,\s*$/, '').split(',', 6).map(Number)
  if (values.length >= 4 && values.every(Number.isFinite)) return values
}

// Paint-invalidation rectangles are relative to the document. Keep the
// complete width so neighboring partial paints share an identical scale.
// A missing frame, unknown damage or a viewport change gets a full repaint.
export function changedBand(history, since, area, h, step = 1) {
  const full = { area, top: 0, height: h }
  if (!Number.isSafeInteger(since) || !history.length || since < history[0].frame - 1) return full
  const changes = history.filter(item => item.frame > since)
  if (!changes.length || changes.some(item => !item.band)) return full
  const ratio = h / area.height
  const top = Math.max(0, Math.floor(((Math.min(...changes.map(c => c.band[0])) - area.y) * ratio - 3) / step) * step)
  const bottom = Math.min(h, Math.ceil(((Math.max(...changes.map(c => c.band[1])) - area.y) * ratio + 3) / step) * step)
  if (bottom <= top) return full
  const y = Math.round(top / ratio)
  const height = Math.round(bottom / ratio) - y
  if (height < 1) return full
  return { area: { ...area, y: area.y + y, height }, top, height: bottom - top }
}

function headers(json) {
  const { rows, columns } = JSON.parse(json)
  const positions = items => items.slice(0, 256).map(({ size, text }) =>
    [Math.round(size), /^[0-9A-Z]{1,8}$/.test(text) ? String(text) : ''])
  return { rows: positions(rows), columns: positions(columns) }
}

function cellName(x, y) {
  let name = ''
  for (let n = x + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name + (y + 1)
}

// Coordinates are in document twips. Only visible pixels are rasterized;
// the native process, not the canvas, owns pagination and text layout.
export class NativeView {
  static async create(kit, file, bytes, signal, mode) {
    const word = file.format === 'docx' ? prepareWord(bytes, mode) : undefined
    const doc = await kit.openDocument({
      bytes: word?.bytes ?? bytes, format: file.format, writable: !word?.revisions.readOnly, renderBackend: 'raster', signal,
      options: {
        timeoutMs: 60000, maxInputBytes: maxBytes, maxOutputBytes: maxBytes, maxUncompressedBytes: 128 * 1024 * 1024,
        // Kit selects fonts at open time, before an English document may receive its first Chinese edit.
        ...(process.env.WORKTHINK_MANAGED === '1' && { initialFontFamilies: ['Noto Sans CJK SC', 'Noto Serif CJK SC'] }),
      },
    }).catch(error => {
      // Do not offer an editable fallback for a protected document.
      if (word?.revisions.readOnly) check(false, 422, word.revisions.readOnly)
      throw error
    })
    const view = new NativeView(doc, file.format)
    view.revisions = word?.revisions
    return view
  }

  constructor(doc, format) {
    this.doc = doc
    this.format = format
    this.info = doc.initialInfo
    this.saved = doc.revision
    this.sequence = 0
    this.frame = 0
    this.changes = []
    this.reset()
    this.off = doc.onEvent(event => {
      if (event.kind === 'failure') this.failed = true
      if (event.kind !== 'callback') return
      // LibreOfficeKit callback codes: caret, text selection, cursor
      // visibility, selected object, Calc cursor and input line.
      const { type, payload } = event
      if (type === 0 && this.damage) this.damage.push(rect(payload))
      if (type === 1) this.caret = rect(payload)
      if (type === 2) {
        this.highlight = payload.split(';', 512).map(rect).filter(Boolean)
        if (!this.highlight.length) this.selectionStart = undefined
      }
      if (type === 3) this.selectionStart = rect(payload)
      if (type === 5) this.caretVisible = payload !== 'false'
      if (type === 6) this.object = rect(payload)
      if (type === 17) this.cell = rect(payload)
      if (type === 19) this.formula = payload.slice(0, 8192)
    })
  }

  reset() {
    this.highlight = []
    this.selectionStart = undefined
    this.caretVisible = true
    this.object = this.cell = this.caret = this.formula = undefined
    this.viewport = undefined
  }

  get dirty() { return this.saved !== this.doc.revision }

  state() {
    const { part, width, height, parts, rectangles } = this.info
    const pages = this.format === 'docx' ? rectangles?.split(';').map(rect)
      .filter(r => r && r[2] > 0 && r[3] > 0) : undefined
    return {
      format: this.format, part, width, height, parts: parts.map(p => p.name), pages, revisions: this.revisions,
      dirty: this.dirty, sequence: this.sequence, revision: this.doc.revision, frame: this.frame,
      selection: this.highlight, caret: this.caretVisible ? this.caret : undefined,
      object: this.object, cell: this.cell,
      address: this.cell?.length === 6 ? cellName(this.cell[4], this.cell[5]) : undefined,
      formula: this.formula,
    }
  }

  async render(request) {
    const { width, height } = this.info
    const x = integer(request.x, width - 1)
    const y = integer(request.y, height - 1)
    const area = { x, y, width: integer(request.width, width - x, 1), height: integer(request.height, height - y, 1) }
    let w = integer(request.pixelsX, 3072, 1)
    let h = integer(request.pixelsY, 3072, 1)
    check(w * h <= 4000000 && area.width <= w * 160 && area.height <= h * 160)
    // Calc rounds each row and column to whole pixels. A tiny difference
    // between the two scales can accumulate into several rows of drift.
    // Pad the raster to whole blocks, including partial repaints.
    const sheet = this.format === 'xlsx'
    const step = sheet ? 16 : 1
    if (sheet) {
      const twips = Math.max(step, Math.ceil(step * area.width / w))
      w = Math.ceil(area.width / twips) * step
      h = Math.ceil(area.height / twips) * step
      check(w <= 3072 && h <= 3072 && w * h <= 4000000)
      area.width = w / step * twips
      area.height = h / step * twips
    }
    const viewport = [x, y, area.width, area.height, w, h].join()
    const changed = viewport !== this.viewport
    if (changed) {
      await this.doc.setViewport({ ...area, pixelSize: w, twipSize: area.width })
      this.viewport = viewport
    }
    const band = changedBand(this.changes, changed ? undefined : request.since, area, h, step)
    const tile = await this.doc.render(band.area, w, band.height)
    const png = await sharp(tile.pixels, { raw: { width: w, height: band.height, channels: 4 } })
      .png({ compressionLevel: 2 }).toBuffer()
    let grid
    if (sheet && (changed || request.since === undefined)) {
      grid = { ...headers(await this.doc.getValues('ViewRowColumnHeaders', area)), scale: w / area.width, cell: this.cell }
    }
    return { png, top: band.top, frame: this.frame, grid }
  }

  async selected() {
    const text = await this.doc.getSelection(mime)
    check(text.length <= 32768, 413, '选区过大，请缩小范围。')
    return text
  }

  // A replacement may wrap, shrink or span pages. Ask the engine for the
  // new rectangles, verify the selected text, then collapse the native
  // selection. The yellow overlay never enters the exported file.
  async replaceSelection(text) {
    const byPosition = (a, b) => a[1] - b[1] || a[0] - b[0]
    const start = this.selectionStart ?? this.highlight.toSorted(byPosition)[0]
    await this.edit({ op: 'text', text })
    const expected = text.replace(/\r\n?/g, '\n')
    const matches = async () => (await this.selected()).replace(/\r\n?/g, '\n') === expected
    const failed = '无法核对改写后的文字位置，未覆盖原文件。'
    if (this.format === 'xlsx') {
      check(this.cell && await matches(), 409, failed)
      return [this.cell.slice(0, 4)]
    }
    const end = this.caret
    check(end && start, 409, failed)
    const click = async ([x, y, , height], shift) => {
      const point = { op: 'mouse', x, y: Math.round(y + height / 2), count: 1, buttons: 1, modifiers: shift ? 4096 : 0 }
      for (const type of [0, 1]) await this.doc.input({ ...point, type })
    }
    await click(start, true)
    if (!await matches()) {
      // E.g. center-aligned text can move *both* boundaries. Select back
      // from the new caret line by line and refine the first line.
      await click(end, false)
      const extend = key => this.doc.input({ op: 'key', type: 0, character: 0, key: keys[key] | 4096 })
      for (let i = 0; i < 128; i++) {
        const selected = (await this.selected()).replace(/\r\n?/g, '\n')
        if (selected.length >= expected.length || !expected.endsWith(selected)) break
        await extend('Home')
        if ((await this.selected()).length === selected.length) await extend('ArrowLeft')
      }
      for (let i = 0; i < 128; i++) {
        const selected = (await this.selected()).replace(/\r\n?/g, '\n')
        if (selected.length <= expected.length || !selected.endsWith(expected)) break
        await extend('ArrowRight')
      }
    }
    check(this.highlight.length && await matches(), 409, failed)
    const rects = this.highlight.toSorted(byPosition).map(r => r.slice(0, 4))
    await click(end, false)
    check((await this.selected()) === '', 409, failed)
    this.highlight = []
    this.selectionStart = undefined
    return rects
  }

  async edit(action) {
    const { op } = action
    const doc = this.doc
    const start = doc.revision
    this.damage = []
    if (op === 'cut') check(action.sequence === this.sequence, 409, '选区已变化，已复制文字并保留原文。')
    this.sequence++
    if (op === 'text') {
      check(typeof action.text === 'string' && action.text.length > 0 && action.text.length <= 32768 &&
        !action.text.includes('\0'))
      await doc.input({ op: 'paste', mime, text: action.text })
    } else if (op === 'cut') {
      await doc.dispatch('Cut')
    } else if (op === 'key') {
      check(Object.hasOwn(keys, action.key))
      const key = keys[action.key] | (action.shift ? 4096 : 0) | (action.ctrl ? 8192 : 0)
      await doc.input({ op: 'key', type: 0, key, character: 0 })
      await doc.input({ op: 'key', type: 1, key, character: 0 })
    } else if (op === 'pointer') {
      await doc.input({
        op: 'mouse', type: integer(action.type, 2), count: integer(action.count, 3, 1), buttons: 1,
        modifiers: action.shift ? 4096 : 0, x: integer(action.x, this.info.width), y: integer(action.y, this.info.height),
      })
    } else if (op === 'command') {
      const { command } = action
      if (command === 'GoToCell') {
        check(this.format === 'xlsx' && typeof action.address === 'string' && /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(action.address))
        await doc.dispatch(command, { ToPoint: { type: 'string', value: action.address } })
      } else if (command === 'FontHeight') {
        const value = integer(action.size, 96, 6)
        await doc.dispatch(command, { 'FontHeight.Height': { type: 'float', value } })
      } else {
        check(moves.has(command) || formatting.has(command) || structural[this.format]?.includes(command))
        if (structural[this.format]?.includes(command)) this.reset()
        await doc.dispatch(command)
      }
    } else if (op === 'part') {
      check(this.format !== 'docx')
      this.reset()
      this.info = await doc.setPart(integer(action.part, this.info.parts.length - 1))
    } else {
      check(false)
    }
    // Impress may share one revision across multiple keystrokes until text
    // editing ends. Never use its revision as the sole redraw / save signal.
    const mutates = op === 'text' || op === 'cut' || (op === 'command' && !moves.has(action.command) && action.command !== 'GoToCell') ||
      (op === 'key' && ['Enter', 'Backspace', 'Delete'].includes(action.key))
    if (mutates) this.saved = -1
    const previousPages = this.info.rectangles
    if (op !== 'part' && (op !== 'pointer' || action.type === 1)) this.info = await doc.getInfo()
    const repaginated = this.format === 'docx' && previousPages !== this.info.rectangles
    if (repaginated || mutates || start !== doc.revision || this.damage.length || op === 'part') {
      let band
      if (!repaginated && op !== 'part' && this.damage.length && this.damage.every(item => item && item[3] > 0)) {
        band = [Math.min(...this.damage.map(r => r[1])), Math.max(...this.damage.map(r => r[1] + r[3]))]
      }
      this.changes.push({ frame: ++this.frame, band })
      if (this.changes.length > 24) this.changes.shift()
    }
    this.damage = undefined
  }

  async snapshot() {
    const snapshot = await this.doc.exportSnapshot()
    if (this.revisions) {
      const saved = inspectWord(snapshot.bytes)
      check(!saved.readOnly && saved.tracking === this.revisions.tracking && saved.show === this.revisions.show,
        422, '无法核对 Word 修订设置，原文件未覆盖。')
    }
    return snapshot
  }

  async close() {
    this.off()
    await this.doc.close()
  }
}
