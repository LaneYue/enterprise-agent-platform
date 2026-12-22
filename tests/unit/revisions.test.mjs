import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { inspectWord, prepareWord } from '../../plugins/office-ui/editor/revisions.js'
import { revisionWord, word } from '../office/fixtures.mjs'

const path = 'word/settings.xml'
const rels = 'word/_rels/document.xml.rels'
const types = '[Content_Types].xml'
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

function sample(contents, change = () => {}) {
  const parts = unzipSync(revisionWord())
  parts[path] = Buffer.from('<w:settings xmlns:w="' + ns + '">' + contents + '</w:settings>')
  change(parts)
  return zipSync(parts)
}

function onlyView(bytes) {
  const result = prepareWord(bytes)
  assert.equal(result.bytes, bytes)
  assert.match(result.revisions.readOnly, /仅可查看/)
  assert.equal(result.revisions.readOnly, inspectWord(bytes).readOnly)
}

test('a minimal Word package gets one settings relationship without overwriting the source', () => {
  const source = word()
  const original = source.slice()
  assert.deepEqual(inspectWord(source), { tracking: false, show: true })
  const { bytes, revisions } = prepareWord(source)
  assert.deepEqual(source, original)
  assert.deepEqual(revisions, { tracking: false, show: false, sourceTracking: false })
  assert.deepEqual(inspectWord(bytes), { tracking: false, show: false })
  const parts = unzipSync(bytes)
  assert.match(strFromU8(parts[rels]), /Target="settings.xml"/)
  assert.match(strFromU8(parts[types]), /PartName="\/word\/settings.xml"/)
  assert.deepEqual(parts['word/document.xml'], unzipSync(source)['word/document.xml'])
  assert.equal(prepareWord(bytes).bytes, bytes)
})

test('changing tracking and visibility independently preserves historical changes and unrelated settings', () => {
  const source = sample('<w:trackRevisions/><w:revisionView w:comments="1"/><w:zoom w:percent="80"/>')
  const body = unzipSync(source)['word/document.xml']
  for (const tracking of [false, true]) for (const show of [false, true]) {
    const { bytes, revisions } = prepareWord(source, { tracking, show })
    assert.deepEqual(revisions, { tracking, show, sourceTracking: true })
    assert.deepEqual(inspectWord(bytes), { tracking, show })
    const parts = unzipSync(bytes)
    assert.deepEqual(parts['word/document.xml'], body)
    assert.match(strFromU8(parts[path]), /w:comments="1"/)
    assert.match(strFromU8(parts[path]), /<w:zoom w:percent="80"\/>/)
  }
})

test('internal settings targets, alternate prefixes, XML character references and UTF-16 are honored', () => {
  const source = sample('', parts => {
    parts[rels] = Buffer.from(strFromU8(parts[rels]).replace('Target="settings.xml"', 'Target="/word/custom.xml"'))
    parts[types] = Buffer.from(strFromU8(parts[types]).replace('/word/settings.xml', '/word/custom.xml'))
    parts['word/custom.xml'] = Buffer.from('\ufeff<?xml version="1.0" encoding="UTF-16"?><d:settings xmlns:d="' + ns +
      '"><!-- <d:documentProtection/> --><d:trackRevisions d:val="&#49;"></d:trackRevisions>' +
      '<d:revisionView d:insDel="false" d:formatting="off"/></d:settings>', 'utf16le')
    delete parts[path]
  })
  assert.deepEqual(inspectWord(source), { tracking: true, show: false })
  const { bytes } = prepareWord(source, { show: true })
  assert.deepEqual(inspectWord(bytes), { tracking: false, show: true })
  assert.equal(unzipSync(bytes)[path], undefined)
})

test('Strict WordprocessingML relationships and generated settings use the same dialect', () => {
  const files = unzipSync(word())
  for (const key of ['_rels/.rels', 'word/document.xml']) {
    files[key] = Buffer.from(strFromU8(files[key]).replace(/schemas\.openxmlformats\.org\/(officeDocument|wordprocessingml)\/2006/g,
      'purl.oclc.org/ooxml/$1'))
  }
  const { bytes } = prepareWord(zipSync(files), { tracking: true })
  assert.deepEqual(inspectWord(bytes), { tracking: true, show: false })
  assert.match(strFromU8(unzipSync(bytes)[path]), /purl.oclc.org\/ooxml\/wordprocessingml\/main/)
})

test('active protection blocks changes even without an explicit trackRevisions switch', () => {
  for (const lock of ['<w:writeProtection/>', '<w:writeProtection w:recommended="0" w:hash="AA=="/>',
    '<w:documentProtection w:edit="readOnly" w:enforcement="on"/>',
    '<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>',
    '<w:documentProtection w:edit="trackedChanges"/>', '<w:documentProtection w:enforcement="unknown"/>']) {
    onlyView(sample(lock))
  }
  const disabled = sample('<w:documentProtection w:enforcement="0"/><w:trackRevisions w:val="off"/>')
  assert.deepEqual(inspectWord(disabled), { tracking: false, show: true })
})

test('ambiguous, invalid and oversized package metadata is never rewritten', () => {
  for (const contents of ['<w:trackRevisions/><w:trackRevisions/>', '<w:trackRevisions w:val="unknown"/>',
    '<w:documentProtection xmlns:w="urn:other"/>', '<w:compat><w:documentProtection/></w:compat>',
    '<w:documentProtection enforcement="0"/>', '<w:trackRevisions>', ' '.repeat(2 * 1024 * 1024)]) {
    onlyView(sample(contents))
  }
  for (const change of [
    parts => { delete parts[rels] },
    parts => { delete parts[path] },
    parts => { parts['word/SETTINGS.xml'] = parts[path] },
    parts => { parts[rels] = Buffer.from(strFromU8(parts[rels]).replace(/<Relationship [^>]+>/,
      link => link + link.replace('rId1', 'rId2'))) },
    parts => { parts[path] = Buffer.from('<!DOCTYPE settings><settings xmlns="' + ns + '"/>') },
    parts => { parts[rels] = Buffer.from(strFromU8(parts[rels]).replace('Target=', 'TargetMode="External" Target=')) },
    parts => { parts[rels] = Buffer.from(strFromU8(parts[rels]).replace('Target="settings.xml"', 'Target="../settings.xml"')) },
    parts => { parts[types] = Buffer.from(strFromU8(parts[types]).replace('settings+xml', 'styles+xml')) },
  ]) onlyView(sample('', change))
  onlyView(Buffer.from('not a document'))
})
