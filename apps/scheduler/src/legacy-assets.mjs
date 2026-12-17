import { lstatSync,readFileSync,readdirSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { digest } from '../../platform/src/shared.mjs'
import { checkPath } from '../../../skills/package.mjs'
import { InvalidSkill } from '../../../skills/definitions.mjs'

const maxBytes=64*1024*1024
const component=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(value)
class InvalidAsset extends Error {}
function check(ok) {
  if(!ok) throw new InvalidAsset()
}

// Read a stopped, immutable export. lstat each component before descending.
// The legacy product's user_asset_root() creates missing paths, so never call it here.
function directory(root,...parts) {
  for(const part of parts) {
    root=join(root,part)
    check(lstatSync(root).isDirectory())
  }
  return root
}

function readBlob(path,remaining) {
  const info=lstatSync(path)
  check(info.isFile() && info.nlink===1 && info.size<=remaining)
  return readFileSync(path)
}

function file(root,row) {
  check(typeof row.id==='string' && /^[a-f0-9]{32}$/.test(row.id) &&
    typeof row.name==='string' && row.name && row.name.length<=255 &&
    !/[\\/\x00-\x1f\x7f]/.test(row.name) && !['.','..'].includes(row.name))
  const bytes=readBlob(join(root,row.id),maxBytes)
  check(bytes.length===row.size && digest(bytes)===row.sha256)
  return {kind:row.delivery?'result':'original',name:row.name,bytes,source:'legacy:file:'+row.id}
}

// Old FileStore permits a superseded file by ID only for a workspace version.
// Do not include hidden candidates, QA drafts or temporary conversations.
const files=`SELECT f.owner_id AS owner,f.id,f.name,f.size,f.sha256,
    (a.file_id IS NOT NULL OR o.file_id IS NOT NULL) AS delivery,
    (a.file_id IS NULL OR (r.owner_id=f.owner_id AND c.tenant_id=f.tenant_id)) AS owned
  FROM files f LEFT JOIN artifacts a ON a.file_id=f.id
  LEFT JOIN runs r ON r.id=a.run_id
  LEFT JOIN conversations c ON c.id=r.conversation_id
  LEFT JOIN file_origins o ON o.file_id=f.id
  LEFT JOIN artifact_lifecycle l ON l.file_id=f.id
  WHERE f.tenant_id=? AND f.owner_id IN (SELECT value FROM json_each(?))
    AND (l.file_id IS NULL OR l.state='published' OR (l.state='superseded' AND
      EXISTS (SELECT 1 FROM workspace_file_versions w WHERE w.file_id=f.id)))
    AND NOT EXISTS (SELECT 1 FROM temporary_artifacts t WHERE t.file_id=f.id)
    AND NOT EXISTS (SELECT 1 FROM conversation_versions v WHERE v.file_id=f.id)
  ORDER BY f.owner_id,f.created,f.id`

// A revision replaces the seed and every event through its cutoff. Only keep
// employee/assistant text. Tool events, context, sessions and grants stay behind.
const chats=`WITH visible AS (
    SELECT c.owner_id AS owner,c.id,c.title,COALESCE(h.messages_json,s.messages_json,'[]') AS history,
      COALESCE(h.cutoff_seq,0) AS cutoff
    FROM conversations c
    LEFT JOIN conversation_history_revisions h ON h.conversation_id=c.id
    LEFT JOIN conversation_seeds s ON s.conversation_id=c.id
    WHERE c.tenant_id=? AND c.owner_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM conversation_deletions d WHERE d.id=c.id)
      AND NOT EXISTS (SELECT 1 FROM ephemeral_conversations t WHERE t.conversation_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM project_conversations p WHERE p.conversation_id=c.id)
  )
  SELECT owner,id,title,history,0 AS seq,NULL AS type,NULL AS message,owner AS author FROM visible
  UNION ALL
  SELECT c.owner,c.id,NULL,NULL,e.seq,e.type,CASE WHEN json_valid(e.data_json) THEN json_extract(e.data_json,'$.text') END,r.owner_id
    FROM visible c JOIN runs r ON r.conversation_id=c.id JOIN events e ON e.run_id=r.id
    WHERE e.seq>c.cutoff AND e.type IN ('message.user','message.completed')
  ORDER BY owner,id,seq`

function* transcripts(rows) {
  let chat,parts,size
  function append(role,message) {
    if(role!=='user' && role!=='assistant') return
    check(typeof message==='string')
    const line=(role==='user'?'员工':'助手')+'\n'+message+'\n\n'
    size+=Buffer.byteLength(line)
    check(size<=maxBytes)
    parts.push(line)
  }
  function finish() {
    if(chat.error) return chat
    const title=chat.title.replace(/[\\/\x00-\x1f\x7f]/g,' ').trim()
    return {owner:chat.owner,source:'legacy:chat:'+chat.id,kind:'result',
      name:'历史对话-'+Array.from(title).slice(0,60).join('')+'-'+chat.id+'.txt',
      bytes:Buffer.from(parts.join(''))}
  }
  for(const row of rows) {
    if(row.seq===0) {
      if(chat) yield finish()
      chat={owner:row.owner,id:row.id,title:row.title}
      parts=[row.title+'\n\n']
      size=Buffer.byteLength(parts[0])
    }
    if(chat.error) continue
    try {
      if(row.seq===0) {
        check(component(row.id) && typeof row.title==='string' && size<=maxBytes)
        const seed=JSON.parse(row.history)
        check(Array.isArray(seed))
        for(const item of seed) append(item?.role,item?.text)
      } else {
        check(row.owner===row.author)
        append(row.type==='message.user'?'user':'assistant',row.message)
      }
    } catch(error) {
      if(!(error instanceof InvalidAsset || error instanceof SyntaxError)) throw error
      chat={owner:row.owner,error:'旧对话归属不明、格式错误或超过大小限制。'}
    }
  }
  if(chat) yield finish()
}

// SkillRegistry hashes either a binary manifest or Python's sorted JSON text
// with default separators. Verify the complete package before exporting a ZIP.
function skill(root,row) {
  const data=JSON.parse(row.data_json)
  check(data && typeof data==='object' && typeof row.id==='string')
  const scope=data.scope || (row.id.startsWith('builtin-') || data.builtin_source?'master':'personal')
  if(scope!=='personal') return
  check(component(row.id) && typeof data.name==='string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(data.name) &&
    data.name.length<=64 && /^[a-f0-9]{64}$/.test(data.revision))
  const folder=directory(root,'skill-bundles',data.revision)
  const entries=Object.create(null)
  let count=0,remaining=64000000,manifest
  function collect(path,prefix) {
    for(const item of readdirSync(path,{withFileTypes:true})) {
      const name=prefix+item.name
      const child=join(path,item.name)
      if(name==='.workthink-bundle.json') {
        manifest=readBlob(child,1024*1024)
        continue
      }
      checkPath(name)
      check(!item.name.startsWith('.'))
      if(item.isDirectory()) collect(child,name+'/')
      else {
        check(++count<=512)
        entries[name]=readBlob(child,remaining)
        remaining-=entries[name].length
      }
    }
  }
  collect(folder,'')
  check(entries['SKILL.md'])
  const names=Object.keys(entries).sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)))
  if(manifest) {
    const info=JSON.parse(manifest)
    check(digest(manifest)===data.revision && info?.format==='workthink-builtin-skill-v1' &&
      info.files && Object.keys(info.files).length===count && names.every(k=>digest(entries[k])===info.files[k]))
  } else {
    for(const name of names) check(Buffer.from(entries[name].toString('utf8')).equals(entries[name]))
    const serialized=names.map(k=>JSON.stringify(k)+': '+JSON.stringify(entries[k].toString('utf8')))
    check(digest('{'+serialized.join(', ')+'}')===data.revision)
  }
  // Preview and import must produce byte-identical ZIPs, including timestamps.
  const zip=zipSync(Object.fromEntries(names.map(k=>[data.name+'/'+k,entries[k]])),
    {level:1,mtime:new Date(2000,0,1)})
  return {kind:'result',name:'个人技能-'+data.name+'.zip',bytes:Buffer.from(zip),source:'legacy:skill:'+row.id}
}

const skills=`SELECT owner_id AS owner,id,data_json FROM resources
  WHERE tenant_id=? AND owner_id IN (SELECT value FROM json_each(?)) AND kind='skill'
  ORDER BY owner_id,id`

function readAsset(owner,reason,read) {
  try {return read()} catch(error) {
    if(error instanceof InvalidAsset || error instanceof InvalidSkill || error instanceof SyntaxError ||
        ['ENOENT','ENOTDIR','EACCES','ELOOP'].includes(error.code)) return {owner,error:reason}
    throw error
  }
}

// The caller rejects the entire owner's batch on any error, even if an
// earlier item was valid. No foreign application state is mounted into DSH.
export function* legacyAssets(sqlite,stateRoot,tenant,owners) {
  check(component(tenant) && lstatSync(stateRoot).isDirectory())
  const roots=new Map()
  for(const owner of owners) {
    const folder=readAsset(owner,'缺少旧个人工作区或目录不安全。',()=>{
      check(component(owner))
      return directory(stateRoot,'users',tenant,owner,'files')
    })
    if(folder.error) yield folder
    else roots.set(owner,folder)
  }
  if(!roots.size) return
  const args=[tenant,JSON.stringify([...roots.keys()])]
  for(const row of sqlite.prepare(files).iterate(...args)) {
    if(!row.owned) {yield {owner:row.owner,error:'交付记录与文件归属不符。'};continue}
    yield readAsset(row.owner,'旧文件缺失、校验不符或超过大小限制。',()=>({owner:row.owner,...file(roots.get(row.owner),row)}))
  }
  yield* transcripts(sqlite.prepare(chats).iterate(...args))
  for(const row of sqlite.prepare(skills).iterate(...args)) {
    const result=readAsset(row.owner,'个人技能包缺失或校验失败。',()=>skill(stateRoot,row))
    if(result) yield {owner:row.owner,...result}
  }
}
