import { unzipSync, zipSync } from 'fflate'
import { SaxesParser } from 'saxes'
import { maxBytes } from './files.js'

const packageNS = 'http://schemas.openxmlformats.org/package/2006/'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const strict = 'http://purl.oclc.org/ooxml/officeDocument/relationships/'
const types = '[Content_Types].xml'
const rels = 'word/_rels/document.xml.rels'
const standard = 'word/settings.xml'
const settingsType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml'
const switches = ['trackRevisions', 'revisionView', 'documentProtection', 'writeProtection']
const maxMetadata = 2 * 1024 * 1024
const protectedWord = '此文档已启用保护，仅可查看。请在 Word 中处理修订和编辑权限。'
const unknown = '无法确认此文档的修订和保护设置，仅可查看。请在 Word 中核对。'

function requireValid(ok) {
  if (!ok) throw new Error(unknown)
}

// Inspect only the package metadata. Inflate the other parts only when a
// different in-memory view is needed. Never resolve a relationship on disk.
function archive(bytes) {
  requireValid(bytes.length <= maxBytes)
  const names = new Set()
  let total = 0
  const files = unzipSync(bytes, { filter({ name, size, originalSize, compression }) {
    const key = name.toLowerCase()
    requireValid(names.size < 20000 && !names.has(key) &&
      !/^(?:\/|_xmlsignatures\/)|\\|\0|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(key))
    names.add(key)
    requireValid(Number.isSafeInteger(originalSize) && originalSize >= 0 &&
      (compression === 8 || (compression === 0 && size === originalSize)))
    total += originalSize
    requireValid(total <= 128 * 1024 * 1024)
    if (![types, '_rels/.rels', rels].includes(name)) return false
    requireValid(originalSize <= maxMetadata)
    return true
  } })
  requireValid(names.has('word/document.xml') && (!names.has(rels) || files[rels]))
  return { files, names }
}

// Saxes offsets address the original JS string, so unrelated XML (including
// unknown extensions) can be retained without serializing the whole tree.
function xml(data, name, uri) {
  requireValid(data?.length)
  const encoding = data[0] === 255 && data[1] === 254 ? 'utf-16le' : data[0] === 254 && data[1] === 255 ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(data)
  const parser = new SaxesParser({ xmlns: true })
  const children = []
  let root, depth = 0, count = 0
  parser.on('doctype', () => requireValid(false))
  parser.on('xmldecl', decl => requireValid(!decl.encoding || /^utf-?8$/i.test(decl.encoding) && encoding === 'utf-8' ||
    /^utf-16$/i.test(decl.encoding) && encoding !== 'utf-8' || decl.encoding.toLowerCase() === encoding))
  parser.on('opentag', tag => {
    requireValid(++depth <= 64 && ++count <= 20000)
    if (depth === 1) {
      requireValid(tag.local === name && tag.uri === uri)
      root = { tag, end: parser.position }
    } else if (depth === 2) {
      tag.start = text.lastIndexOf('<', parser.position - 1)
      children.push(tag)
    } else {
      requireValid(name === 'settings' && !switches.includes(children.at(-1).local) && !switches.includes(tag.local))
    }
  })
  parser.on('closetag', tag => {
    if (depth-- === 2) tag.end = parser.position
  })
  parser.write(text).close()
  return { children, insert(content, remove = []) {
    let result = text
    for (const tag of remove.sort((a, b) => b.start - a.start)) result = result.slice(0, tag.start) + result.slice(tag.end)
    const { tag, end } = root
    if (tag.isSelfClosing) result = result.slice(0, end - 2) + '>' + content + '</' + tag.name + '>' + result.slice(end)
    else {
      const at = remove.at(-1)?.start ?? end
      result = result.slice(0, at) + content + result.slice(at)
    }
    return Buffer.from(result.replace(/^<\?xml\s[^?]*\?>/, ''))
  } }
}

function relationships(data, kind) {
  const uri = packageNS + 'relationships'
  const doc = xml(data ?? Buffer.from('<Relationships xmlns="' + uri + '"/>'), 'Relationships', uri)
  const ids = new Set()
  let target, ns
  for (const tag of doc.children) {
    const { Id, Type, Target, TargetMode } = tag.attributes
    requireValid(tag.local === 'Relationship' && tag.uri === uri && Id?.value && !ids.has(Id.value) && Type && Target)
    ids.add(Id.value)
    if (!Type.value.toLowerCase().endsWith('/' + kind.toLowerCase())) continue
    ns = [office, strict].find(prefix => Type.value === prefix + kind)
    requireValid(ns && !target && (!TargetMode || TargetMode.value === 'Internal') && Target.value)
    target = Target.value
  }
  let id = 1
  while (ids.has('rId' + id)) id++
  return { ...doc, ns, target, id, uri }
}

function on(value, fallback) {
  if (value === undefined) return fallback
  requireValid(['1', 'true', 'on', '0', 'false', 'off'].includes(value))
  return ['1', 'true', 'on'].includes(value)
}

function settings(bytes) {
  const { files, names } = archive(bytes)
  const main = relationships(files['_rels/.rels'], 'officeDocument')
  requireValid(['word/document.xml', '/word/document.xml'].includes(main.target))
  const ns = main.ns === office ? 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' :
    'http://purl.oclc.org/ooxml/wordprocessingml/main'
  const links = relationships(files[rels], 'settings')
  const target = links.target
  const path = target?.startsWith('/') ? target.slice(1) : 'word/' + (target ?? 'settings.xml')
  requireValid((!target || links.ns === main.ns) && !/[:\\%?#]|(?:^|\/)\.{0,2}(?:\/|$)/.test(path) &&
    (!names.has(standard) || (target && path === standard)))
  const manifest = xml(files[types], 'Types', packageNS + 'content-types')
  const overrides = manifest.children.filter(tag => tag.attributes.ContentType?.value === settingsType ||
    tag.attributes.PartName?.value.toLowerCase() === '/' + path.toLowerCase())
  requireValid(target ? overrides.length === 1 && overrides[0].local === 'Override' && overrides[0].uri === packageNS + 'content-types' &&
    overrides[0].attributes.ContentType?.value === settingsType && overrides[0].attributes.PartName?.value === '/' + path :
    !overrides.length)
  const data = target ? unzipSync(bytes, { filter: entry => entry.name === path && entry.originalSize <= maxMetadata })[path] :
    Buffer.from('<w:settings xmlns:w="' + ns + '"/>')
  const doc = xml(data, 'settings', ns)
  function one(local) {
    const found = doc.children.filter(tag => tag.local === local)
    requireValid(!found.length || (found.length === 1 && found[0].uri === ns))
    return found[0]
  }
  function attr(tag, local) {
    const fields = Object.values(tag?.attributes ?? {}).filter(a => a.local === local)
    requireValid(!fields.length || (fields.length === 1 && fields[0].uri === ns))
    return fields[0]?.value
  }
  const track = one('trackRevisions'), view = one('revisionView'), protection = one('documentProtection')
  const locked = protection && on(attr(protection, 'enforcement'), true)
  const tracking = locked && attr(protection, 'edit') === 'trackedChanges' || on(attr(track, 'val'), !!track)
  const insertions = on(attr(view, 'insDel'), true), formatting = on(attr(view, 'formatting'), true)
  const state = { tracking, show: insertions || formatting }
  if (locked || one('writeProtection')) state.readOnly = protectedWord
  let extra = ''
  for (const field of Object.values(view?.attributes ?? {})) {
    if (field.prefix === 'xmlns' || field.name === 'xmlns' || ['insDel', 'formatting'].includes(field.local)) continue
    requireValid(field.uri === ns && ['markup', 'comments', 'inkAnnotations'].includes(field.local))
    on(field.value)
    extra += ' w:' + field.local + '="' + field.value + '"'
  }
  return { state, update(enabled, visible) {
    if (enabled === tracking && visible === insertions && visible === formatting) return bytes
    const parts = unzipSync(bytes)
    if (!target) {
      parts[rels] = links.insert('<Relationship xmlns="' + links.uri + '" Id="rId' + links.id +
        '" Type="' + main.ns + 'settings" Target="settings.xml"/>')
      parts[types] = manifest.insert('<Override xmlns="' + packageNS + 'content-types" PartName="/' +
        standard + '" ContentType="' + settingsType + '"/>')
    }
    const prefix = ' xmlns:w="' + ns + '"'
    const flags = visible && !extra ? '' : '<w:revisionView' + prefix + extra + ' w:insDel="' +
      Number(visible) + '" w:formatting="' + Number(visible) + '"/>'
    parts[path] = doc.insert(flags + (enabled ? '<w:trackRevisions' + prefix + '/>' : ''), [track, view].filter(Boolean))
    const result = zipSync(parts)
    requireValid(result.length <= maxBytes)
    return Buffer.from(result.buffer, result.byteOffset, result.byteLength)
  } }
}

const unverified = { tracking: false, show: true, readOnly: unknown }

export function inspectWord(bytes) {
  try { return settings(bytes).state } catch { return { ...unverified } }
}

export function prepareWord(bytes, { tracking = false, show = false } = {}) {
  try {
    requireValid(typeof tracking === 'boolean' && typeof show === 'boolean')
    const { state, update } = settings(bytes)
    const sourceTracking = state.tracking
    if (state.readOnly) return { bytes, revisions: { ...state, sourceTracking } }
    return { bytes: update(tracking, show), revisions: { tracking, show, sourceTracking } }
  } catch {
    return { bytes, revisions: { ...unverified, sourceTracking: false } }
  }
}
