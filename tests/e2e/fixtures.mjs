import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'

export const docText = 'Office round trip'
export function fixture() {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' + docText + '</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>'),
  })
}

// Minimal pure-Python wheel containing a module and one CLI. Neither the
// fixture nor its installation needs a public package registry.
export function wheel(version) {
  const info = 'wt_probe-' + version + '.dist-info/'
  const files = {
    'wt_probe.py': strToU8('def total(): return sum([25, 75])\ndef main(): print("WT_TOTAL=" + str(total()))\n'),
    [info+'WHEEL']: strToU8('Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n'),
    [info+'METADATA']: strToU8('Metadata-Version: 2.1\nName: wt-probe\nVersion: ' + version + '\n'),
    [info+'entry_points.txt']: strToU8('[console_scripts]\nwt-sum = wt_probe:main\n'),
  }
  files[info+'RECORD'] = strToU8([...Object.keys(files), info+'RECORD'].map(n => n + ',,\n').join(''))
  return Buffer.from(zipSync(files)).toString('base64')
}

export function pythonFixture({sales=false}={}) {
  const fixture = readFileSync(new URL('./personal-reply.mjs', import.meta.url), 'utf8')
  return [
    "import { initProfile, settings } from './dsh/scripts/runtime.mjs'",
    "import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    'const options = settings()',
    'initProfile(options)',
    "const dir = join(options.home, 'profiles/web')",
    "const mock = join(dir, 'node_modules/workthink-python-test')",
    'mkdirSync(mock, {recursive:true})',
    "writeFileSync(join(mock,'package.json'), JSON.stringify({name:'workthink-python-test',type:'module',exports:'./index.js'}))",
    "writeFileSync(join(mock,'index.js')," + JSON.stringify(fixture) + ')',
    ...(sales ? ["writeFileSync(join(mock,'sales.py')," +
      JSON.stringify(readFileSync(new URL('./sales.py',import.meta.url),'utf8')) + ')'] : []),
    "writeFileSync(join(process.env.HOME,'wt_probe-1.0-py3-none-any.whl'),Buffer.from('" + wheel('1.0') + "','base64'))",
    "appendFileSync(join(dir,'workthink-local.yml')," + JSON.stringify([
      '- id: agent-default-model', '  config:', '    provider: test-personal', '    model: local',
      '- insert:', '    - id: python-test', '      name: workthink-python-test', '',
    ].join('\n')) + ')',
  ].join('\n')
}
