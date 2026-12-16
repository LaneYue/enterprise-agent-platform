// Offline evidence checks. No provider, account or customer-specific mapping.
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const sha=value=>createHash('sha256').update(value).digest('hex')
function check(ok,message) {
  if(!ok)throw Error(message)
}

async function localFile(folder,name) {
  const path=join(folder,name)
  check((await lstat(path)).isFile(),'需要普通文件')
  return path
}

export async function loadCase(folder,count) {
  check((await lstat(folder)).isDirectory(),'样例目录无效')
  const read=async name=>readFile(await localFile(folder,name))
  const message=new TextDecoder('utf-8',{fatal:true}).decode(await read('message.txt')).trim()
  check(sha(message)===(await read('message.sha256')).toString('utf8').trim(),'消息摘要不符')
  const items=Array.from(message.matchAll(/^(\d+)\./gm),m=>m[1])
  check(Number.isSafeInteger(count)&&count>0&&items.length===count&&
    items.every((v,i)=>v===String(i+1)),'单条消息缺项或顺序有误')
  const entries=Object.entries(JSON.parse(await read('manifest.json')))
  const types={docx:'wordprocessingml.document',xlsx:'spreadsheetml.sheet'}
  check(entries.length===2,'需要两份附件')
  const attachments=[]
  for(const [name,hash] of entries) {
    const type=/^[^\\/:"*?<>|\x00-\x1f\x7f]+\.(docx|xlsx)$/i.exec(name)?.[1].toLowerCase()
    check(type&&types[type],'附件名称或格式无效')
    const buffer=await read(name)
    check(sha(buffer)===hash,'附件摘要不符')
    attachments.push({name,buffer,mimeType:'application/vnd.openxmlformats-officedocument.'+types[type]})
    delete types[type]
  }
  return {message,attachments}
}

// Compare the complete unsent draft, retaining meaningful spaces and newlines.
export function checkDraft(input,text,names) {
  const normalize=s=>s.replaceAll('\r\n','\n').replaceAll('\u00a0',' ')
  check(normalize(text)===normalize(input.message),'消息被截断或修改')
  check(names.length===2&&input.attachments.every(a=>names.includes(a.name)),'草稿附件不符')
}

// The private harness supplies the clicked links, download bytes and metadata
// for its own account. A filename in the global file list is insufficient.
export function checkBatch({ownerId,sessionId,beforeIds,records,downloads}) {
  check(ownerId&&sessionId&&/^[\w-]{1,128}$/.test(sessionId)&&downloads.length>0,'缺少交付记录')
  let batch
  const seen=new Set()
  const ids=new Set()
  for(const {href,name,buffer} of downloads) {
    const {pathname,searchParams:q}=new URL(href,'https://offline.invalid')
    const seq=q.get('seq'),index=q.get('index')
    check(href.startsWith('/workthink/delivery?')&&pathname==='/workthink/delivery'&&q.size===3&&
      q.get('sessionId')===sessionId&&/^\d{1,15}$/.test(seq)&&/^(0|[1-9]\d?)$/.test(index),'交付链接不属于当前会话')
    batch??=sessionId+':'+seq
    check(batch===sessionId+':'+seq&&!seen.has(index)&&Number(index)<downloads.length,'批次或文件序号不符')
    seen.add(index)
    const versions=records.filter(f=>f.owner_id===ownerId&&f.kind==='result'&&f.source===batch+':'+index)
    const [v]=versions
    check(versions.length===1&&v.id&&!ids.has(v.id)&&!beforeIds.has(v.id)&&v.batch===batch&&v.batch_size===downloads.length&&
      v.name===name&&v.sha256===sha(buffer),'下载与本次完整归档不符')
    ids.add(v.id)
  }
  check(records.filter(f=>f.owner_id===ownerId&&f.batch===batch).length===downloads.length,'归档批次数量不符')
  check(downloads.some(f=>/\.docx$/i.test(f.name)),'缺少 Word 成果')
}

export async function reviewWord(folder,input) {
  const template=input.attachments.find(f=>/\.docx$/i.test(f.name))
  const candidate=await localFile(folder,'candidate.docx')
  const expected=await localFile(folder,'expected.json')
  check(template.name.toLowerCase()!=='candidate.docx','候选件必须与模板分开')
  const result=spawnSync(process.platform==='win32'?'python':'python3',[
    '-I','-B',fileURLToPath(new URL('review.py',import.meta.url)),candidate,expected
  ],{input:template.buffer,encoding:'utf8',timeout:30000})
  check(result.status===0,'无法核对 Word，请检查 Python 3、文档包和预期清单')
  return JSON.parse(result.stdout)
}
