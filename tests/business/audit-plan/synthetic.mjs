import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempDisposable, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { word, workbook } from '../../office/fixtures.mjs'
import { checkBatch, checkDraft, loadCase, reviewWord } from './case.mjs'

// This fixture exercises text precision and blank handling without client data.
const sha=b=>createHash('sha256').update(b).digest('hex')
const draft='1. 按模板填写  收货记录。\n2. 保留原有时间精度。\n3. 没有登记的备注填斜杠。'
const titles=['收货记录','退货记录','待查记录']
const header=['数量','登记时间','备注']
const source=[['8','11:10',''],['1.230','11:10:00','复查\n一致']]
const rows=[['8','11:10','/'],['1.230','11:10:00','复查\n一致']]
const expected=[{title:titles[0],rows},{title:titles[1],marker:'无'},{title:titles[2],marker:'待核实'}]
const dir=()=>mkdtempDisposable(join(tmpdir(),'workthink-audit-'))
const paragraph=value=>'<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr>'+
  '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/>'+
  '</w:rPr><w:t>'+value.replaceAll('\n','</w:t><w:br/><w:t>')+'</w:t></w:r></w:p>'

function table(data) {
  const edge=(side,size)=>'<w:'+side+' w:val="single" w:sz="'+size+'"/>'
  const fine='<w:tcBorders>'+edge('bottom',4)+'</w:tcBorders>'
  const line=(values,i)=>'<w:tr>'+values.map(v=>'<w:tc><w:tcPr>'+(i?'':fine)+
    '<w:vAlign w:val="center"/></w:tcPr>'+paragraph(v)+'</w:tc>').join('')+'</w:tr>'
  return '<w:tbl><w:tblPr><w:tblBorders>'+edge('top',12)+edge('bottom',12)+
    '</w:tblBorders></w:tblPr><w:tblGrid>'+'<w:gridCol w:w="2000"/>'.repeat(3)+
    '</w:tblGrid>'+[header,...data].map(line).join('')+'</w:tbl>'
}

function document(body) {
  const files=unzipSync(word([]))
  const path='word/document.xml'
  files[path]=strToU8(strFromU8(files[path]).replace('<w:body>','<w:body>'+body))
  return zipSync(files)
}

const attachments={
  '明细.xlsx':workbook([header,...source]),
  '模板.docx':document(titles.map(t=>paragraph(t)+table([['','','']])+paragraph('备注：填写依据')).join(''))
}
const manifest=Object.fromEntries(Object.entries(attachments).map(([name,bytes])=>[name,sha(bytes)]))
const result=data=>paragraph(titles[0])+table(data)+paragraph(titles[1])+paragraph('无')+
  paragraph(titles[2])+paragraph('待核实')

async function fixture(folder,text=draft) {
  for(const [name,bytes] of Object.entries({...attachments,'message.txt':text,'message.sha256':sha(text),
    'manifest.json':JSON.stringify(manifest),'expected.json':JSON.stringify(expected)}))
    await writeFile(join(folder,name),bytes)
}

test('One compound message and both exact attachments are required',async()=>{
  await using temp=await dir()
  await fixture(temp.path)
  const input=await loadCase(temp.path,3)
  const names=Object.keys(attachments)
  checkDraft(input,draft.replaceAll('\n','\r\n'),names)
  assert.throws(()=>checkDraft(input,draft.replace('  ',' '),names),/消息/)
  assert.throws(()=>checkDraft(input,draft,[names[0]]),/附件/)
  await writeFile(join(temp.path,'message.txt'),draft+'改')
  await assert.rejects(loadCase(temp.path,3),/摘要/)
  await fixture(temp.path,draft.replace('2.','1.'))
  await assert.rejects(loadCase(temp.path,3),/顺序/)
})

test('Input validation rejects altered files, path traversal and duplicate formats',async()=>{
  await using temp=await dir()
  await fixture(temp.path)
  await writeFile(join(temp.path,'明细.xlsx'),'wrong')
  await assert.rejects(loadCase(temp.path,3),/摘要/)
  for(const bad of ['../outside.xlsx','..\\external.xlsx','another.docx']){
    await writeFile(join(temp.path,'manifest.json'),JSON.stringify({'模板.docx':manifest['模板.docx'],[bad]:'bad'}))
    await assert.rejects(loadCase(temp.path,3),/附件名称/)
  }
})

test('A Word card must match the exact newly archived batch for the same account and session',()=>{
  const downloads=[{name:'结果.docx',buffer:document(result(rows))},{name:'清单.txt',buffer:Buffer.from('OK')}]
    .map((entry,i)=>({...entry,href:'/workthink/delivery?sessionId=desk&seq=9&index='+i}))
  const records=downloads.map(({name,buffer},i)=>({owner_id:'a',kind:'result',id:'file'+i,batch:'desk:9',
    source:'desk:9:'+i,batch_size:2,name,sha256:sha(buffer)}))
  const evidence={ownerId:'a',sessionId:'desk',beforeIds:new Set(),records,downloads}
  checkBatch(evidence)
  for(const delta of [{ownerId:'b'},{sessionId:'other'},{beforeIds:new Set(['file0'])},
      {records:records.slice(0,1)},{downloads:downloads.slice(0,1)},{downloads:[downloads[0],downloads[0]]},
      {records:[records[0],{...records[1],id:records[0].id}]},
      {records:[...records,{...records[1],source:'desk:9:2',id:'extra'}]},
      {downloads:[downloads[0],{...downloads[1],href:downloads[1].href.replace('seq=9','seq=10')}]},
      {downloads:[{...downloads[0],buffer:Buffer.from('changed')},downloads[1]]}])
    assert.throws(()=>checkBatch({...evidence,...delta}))
})

test('Word comparison checks exact text, row multiplicity, captions, empty notes, layout and formatting',async()=>{
  await using temp=await dir()
  await fixture(temp.path)
  const input=await loadCase(temp.path,3)
  const original=result(rows)
  const review=async xml=>{
    await writeFile(join(temp.path,'candidate.docx'),document(xml))
    return reviewWord(temp.path,input)
  }
  assert.deepEqual(await review(original),[])
  const tabs='<w:tabs><w:tab w:val="left" w:pos="380"/></w:tabs>'
  assert.deepEqual(await review(original.replaceAll('<w:pPr>','<w:pPr>'+tabs)),[])
  for(const [xml,error] of [
    [original.replace('<w:t>11:10:00','<w:tab/><w:t>11:10:00'),'缺少 1 行'],
    [original.replace('11:10:00','11:10'),'缺少 1 行'],
    [original.replace('1.230','1.23'),'缺少 1 行'],
    [original.replace('>8<','>8.0<'),'缺少 1 行'],
    [original.replace('>/<','><'),'缺少 1 行'],
    [result([...rows].reverse()),'行顺序'],
    [result([...rows,rows[0]]),'多出 1 行'],
    [original.replace('w:w="2000"','w:w="800"'),'列宽'],
    [original.replace('w:eastAsia="Times New Roman"','w:eastAsia="Other"'),'字体'],
    [original.replace('<w:rFonts ','<w:rFonts w:asciiTheme="minorHAnsi" '),'字体'],
    [original.replace('<w:tcBorders>','<w:tcBorders><w:top w:val="single" w:sz="2"/>'),'顶线'],
    [original.replace('>数量<','>单价<'),'表头'],
    [original.replaceAll('<w:jc w:val="center"/>','<w:jc w:val="left"/>'),'单元格居中'],
    [original.replace('w:vAlign w:val="center"','w:vAlign w:val="top"'),'单元格居中'],
    [original.replace('w:sz="4"','w:sz="12"'),'表头细线'],
    [original.replace('>无<','>待核实<'),'空表文字'],
    [original+paragraph('备注：未删除'),'备注未删'],
    [original+paragraph(titles[0]),'表题'],
    [original+table(rows),'未关联的表格']
  ])assert((await review(xml)).some(issue=>issue.includes(error)),error)
})
