import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate'

const ns = 'http://schemas.openxmlformats.org'
const rel = ns + '/officeDocument/2006/relationships'

function relationships(targets) {
  return `<Relationships xmlns="${ns}/package/2006/relationships">${targets.map(([type, target], i) =>
    `<Relationship Id="rId${i + 1}" Type="${rel}/${type}" Target="${target}"/>`).join('')}</Relationships>`
}

function pack(main, entries, links = {}) {
  const files = {
    '[Content_Types].xml': `<Types xmlns="${ns}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      ${Object.entries(entries).map(([key, [type]]) =>
        `<Override PartName="/${key}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('')}
    </Types>`,
    '_rels/.rels': relationships([['officeDocument', main]]),
    ...links,
  }
  for (const [path, [, xml]] of Object.entries(entries)) files[path] = xml
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, xml]) => [path, strToU8(xml)])))
}

export function word(lines = ['月度经营简报', '本月营收 200 万元。', '下月继续跟进重点客户。']) {
  const main = 'word/document.xml'
  return pack(main, {
    [main]: ['wordprocessingml.document.main', `<w:document xmlns:w="${ns}/wordprocessingml/2006/main">
      <w:body>${lines.map((line, i) => `<w:p><w:pPr><w:spacing w:after="240"/></w:pPr><w:r>
      <w:rPr>${i ? '<w:sz w:val="28"/>' : '<w:b/><w:sz w:val="42"/>'}</w:rPr>
      <w:t>${line}</w:t></w:r></w:p>`).join('')}
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1200" w:bottom="1440" w:left="1200"/></w:sectPr>
      </w:body></w:document>`],
  })
}

export function revisionWord({ tracking = true, protected: locked = false } = {}) {
  const main = 'word/document.xml'
  const w = ns + '/wordprocessingml/2006/main'
  const review = 'w:author="Reviewer" w:date="2026-01-15T12:00:00Z"'
  const rows = [['Owner', 'Team A'], ['Amount', '120']]
  return Buffer.from(pack(main, {
    [main]: ['wordprocessingml.document.main', `<w:document xmlns:w="${w}"><w:body>
      <w:p><w:r><w:t>Monthly report</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">Status: </w:t></w:r>
        <w:del w:id="1" ${review}><w:r><w:delText>DRAFT</w:delText></w:r></w:del>
        <w:ins w:id="2" ${review}><w:r><w:t>FINAL</w:t></w:r></w:ins></w:p>
      <w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
        ${rows.map(row => `<w:tr>${row.map(cell => `<w:tc><w:p><w:r><w:t>${cell}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`).join('')}
      </w:tbl><w:p><w:r><w:t>Approval pending</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`],
    'word/settings.xml': ['wordprocessingml.settings', `<w:settings xmlns:w="${w}">
      <w:trackRevisions w:val="${tracking ? 1 : 0}"/>
      ${locked ? '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>' : ''}
    </w:settings>`],
  }, { 'word/_rels/document.xml.rels': relationships([['settings', 'settings.xml']]) }))
}

export function pagedTable() {
  const main = 'word/document.xml'
  const w = ns + '/wordprocessingml/2006/main'
  const columns = ['Record', 'Site', 'Sample', 'Day', 'Result', 'Unit', 'Limit', 'Status']
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side =>
    `<w:${side} w:val="single" w:sz="6" w:color="444444"/>`).join('')
  // Roughly 37 landscape pages, including repeated column headings.
  const rows = Array.from({ length: 621 }, (_, i) => {
    const cells = i ? ['ROW-' + String(i).padStart(3, '0'), 'Site ' + Math.ceil(i / 10), 'S' + i, i,
      100 + i, 'mg/L', 150, i > 50 ? 'High' : 'Normal'] : columns
    return `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="480"/>${i ? '' : '<w:tblHeader/>'}</w:trPr>
      ${cells.map(value => `<w:tc><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`
  })
  return Buffer.from(pack(main, {
    [main]: ['wordprocessingml.document.main', `<w:document xmlns:w="${w}" xmlns:r="${rel}"><w:body>
      <w:tbl><w:tblPr><w:tblW w:w="14400" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders>
      <w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(columns.length)}</w:tblGrid>
      ${rows.join('')}</w:tbl><w:p/><w:sectPr>
      <w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/>
      <w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>
      <w:pgMar w:top="1440" w:right="720" w:bottom="1440" w:left="720" w:header="720" w:footer="720" w:gutter="0"/>
      </w:sectPr></w:body></w:document>`],
    'word/header1.xml': ['wordprocessingml.header', `<w:hdr xmlns:w="${w}"><w:p><w:r><w:t>Sample report</w:t></w:r></w:p></w:hdr>`],
    'word/footer1.xml': ['wordprocessingml.footer', `<w:ftr xmlns:w="${w}"><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>
      <w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`],
  }, {
    'word/_rels/document.xml.rels': relationships([['header', 'header1.xml'], ['footer', 'footer1.xml']]),
  }))
}

export function gridWorkbook() {
  const rows = Array.from({ length: 100 }, (_, i) => Array.from('ABCDEFGHIJKLM', col => col + (i + 1)))
  return workbook(rows, 'F47')
}

export function workbook(rows = [['部门', '本月业绩', '达成率'], ['渠道一组', 210, '105%'], ['渠道二组', 182, '91%']], marked) {
  const main = 'xl/workbook.xml'
  const sheet = ns + '/spreadsheetml/2006/main'
  const sheets = ['月度业绩', '任务']
  const files = {
    [main]: ['spreadsheetml.sheet.main', `<workbook xmlns="${sheet}" xmlns:r="${rel}">
      <sheets>${sheets.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
  }
  for (const i of sheets.keys()) {
    files['xl/worksheets/sheet' + (i + 1) + '.xml'] = ['spreadsheetml.worksheet', `<worksheet xmlns="${sheet}">
      <cols><col min="1" max="3" width="18" customWidth="1"/></cols>
      <sheetData>${(i ? [['跟进人']] : rows).map((row, n) => `<row r="${n + 1}">${row.map((v, m) => {
        const id = String.fromCharCode(65+m) + (n + 1)
        const style = !i && id === marked ? ' s="1"' : ''
        return typeof v === 'number' ? `<c r="${id}"${style}><v>${v}</v></c>` : `<c r="${id}"${style} t="inlineStr"><is><t>${v}</t></is></c>`
      }).join('')}</row>`).join('')}</sheetData></worksheet>`]
  }
  const links = sheets.map((_, i) => ['worksheet', 'worksheets/sheet' + (i + 1) + '.xml'])
  if (marked) {
    links.push(['styles', 'styles.xml'])
    files['xl/styles.xml'] = ['spreadsheetml.styles', `<styleSheet xmlns="${sheet}">
      <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFFF3333"/></patternFill></fill></fills>
      <cellXfs count="2"><xf/><xf fillId="2" applyFill="1"/></cellXfs></styleSheet>`]
  }
  return pack(main, files, { 'xl/_rels/workbook.xml.rels': relationships(links) })
}

export function slides(titles = ['月度经营简报', '下月工作安排']) {
  const main = 'ppt/presentation.xml'
  const p = `xmlns:p="${ns}/presentationml/2006/main" xmlns:a="${ns}/drawingml/2006/main" xmlns:r="${rel}"`
  const files = {
    [main]: ['presentationml.presentation.main', `<p:presentation ${p}>
      <p:sldIdLst>${titles.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst>
      <p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
  }
  for (const [i, title] of titles.entries()) {
    files['ppt/slides/slide' + (i + 1) + '.xml'] = ['presentationml.slide', `<p:sld ${p}><p:cSld><p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="标题"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="10000000" cy="1371600"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="3200" b="1"/>
        <a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`]
  }
  return pack(main, files, {
    'ppt/_rels/presentation.xml.rels': relationships(titles.map((_, i) => ['slide', 'slides/slide' + (i + 1) + '.xml'])),
  })
}

export function xml(bytes, path = 'word/document.xml') {
  return strFromU8(unzipSync(bytes)[path])
}
