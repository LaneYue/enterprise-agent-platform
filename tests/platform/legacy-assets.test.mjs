import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { unzipSync } from 'fflate'
import { legacyAssets } from '../../apps/scheduler/src/legacy-assets.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { addFile,createAssetTables } from '../e2e/legacy-fixture.mjs'

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'legacy-'))
  const db=new DatabaseSync(':memory:')
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})})
  createAssetTables(db)
  const file=(owner,text,tenant='team')=>addFile(db,root,tenant,owner,'交付.txt',text)
  const read=(...owners)=>Array.from(legacyAssets(db,root,'team',owners))
  return {root,db,file,read}
}

test('keeps personal uploads and historical deliveries isolated, skips drafts and temporary files',t=>{
  const {db,file,read}=fixture(t)
  const original=file('a','first')
  db.prepare('DELETE FROM file_origins WHERE file_id=?').run(original)
  file('b','second')
  file('a','private','other-team')
  for(const state of ['draft','discarded','internal_qa','superseded'])
    db.prepare('INSERT INTO artifact_lifecycle VALUES(?,?)').run(file('a',state),state)
  db.prepare('INSERT INTO temporary_artifacts VALUES(?)').run(file('a','temporary'))
  db.prepare('INSERT INTO conversation_versions VALUES(?)').run(file('a','internal'))
  const historical=file('a','prior')
  db.prepare("INSERT INTO artifact_lifecycle VALUES(?,'superseded')").run(historical)
  db.prepare('INSERT INTO workspace_file_versions VALUES(?)').run(historical)
  db.prepare('UPDATE files SET created=0 WHERE id=?').run(original)
  assert.deepEqual(read('b','a').map(r=>[r.owner,r.kind,r.bytes.toString()]),[
    ['a','original','first'],['a','result','prior'],['b','result','second']])
  assert.equal(read('b').length,1)
})

test('blocks missing homes, corrupt blobs and links to another home',t=>{
  const {root,file,read}=fixture(t)
  const id=file('a','first')
  writeFileSync(join(root,'users','team','a','files',id),'wrong')
  symlinkSync('a',join(root,'users','team','b'),'dir')
  const rows=read('a','b','missing')
  assert.equal(rows.length,3)
  assert(rows.every(r=>r.error&&!r.bytes&&!r.error.includes(root)))
})

test('history respects revisions, ownership and deletion and includes only human-facing messages',t=>{
  const {db,file,read}=fixture(t)
  file('a','first')
  for(const id of ['chat','temporary','gone','mismatch','project']) {
    db.prepare("INSERT INTO conversations VALUES(?,'team','a','客户/进度')").run(id)
    db.prepare("INSERT INTO conversation_seeds VALUES(?,?)").run(id,JSON.stringify([{role:'user',text:'old'}]))
  }
  db.exec(`INSERT INTO ephemeral_conversations VALUES('temporary');
    INSERT INTO conversation_deletions VALUES('gone');
    INSERT INTO project_conversations VALUES('project');
    INSERT INTO runs VALUES('run1','a','chat'),('run2','b','mismatch');
    INSERT INTO events VALUES(1,'run1','message.user','{"text":"old"}'),
      (2,'run1','tool.result','{"text":"private"}'),
      (3,'run1','message.completed','{"text":"done","metadata":"private"}'),
      (4,'run2','message.user','{"text":"forbidden"}');`)
  db.prepare("INSERT INTO conversation_history_revisions VALUES('chat',?,1)")
    .run(JSON.stringify([{role:'system',text:'private'},{role:'user',text:'revised'}]))
  const [,chat,blocked]=read('a')
  assert.equal(chat.name,'历史对话-客户 进度-chat.txt')
  assert.equal(chat.bytes.toString(),'客户/进度\n\n员工\nrevised\n\n助手\ndone\n\n')
  assert(blocked.error&&!blocked.bytes)
  assert.equal(read('a').length,3)
})

test('personal skills produce stable, verifiable ZIP downloads, omitting shared grants and credentials',t=>{
  const {db,root,file,read}=fixture(t)
  file('a','first')
  const entry='个人操作说明'
  const revision=digest('{"SKILL.md": "个人操作说明", "scripts/a.py": "exit(99)"}')
  const dir=join(root,'skill-bundles',revision)
  mkdirSync(join(dir,'scripts'),{recursive:true})
  writeFileSync(join(dir,'SKILL.md'),entry)
  writeFileSync(join(dir,'scripts','a.py'),'exit(99)')
  const put=db.prepare("INSERT INTO resources VALUES(?,'team','a','skill',?)")
  put.run('one',JSON.stringify({name:'test',scope:'personal',revision,credentials:'excluded'}))
  put.run('two',JSON.stringify({name:'shared',scope:'master',revision}))
  const result=read('a')
  assert.equal(result.length,2)
  assert.deepEqual(result,read('a'))
  const archived=unzipSync(result[1].bytes)
  assert.deepEqual(Object.keys(archived),['test/SKILL.md','test/scripts/a.py'])
  assert.equal(Buffer.from(archived['test/SKILL.md']).toString(),entry)
  writeFileSync(join(dir,'SKILL.md'),'altered')
  assert(read('a')[1].error)
})

test('checks every file in a personal skill with a binary template',t=>{
  const {db,root,file,read}=fixture(t)
  file('a','example')
  const bytes=Buffer.from([0,255,0,77])
  const descriptor=JSON.stringify({format:'workthink-builtin-skill-v1',
    files:{'SKILL.md':digest('guide'),'assets/template.xlsx':digest(bytes)}})
  const revision=digest(descriptor)
  const folder=join(root,'skill-bundles',revision)
  mkdirSync(join(folder,'assets'),{recursive:true})
  writeFileSync(join(folder,'.workthink-bundle.json'),descriptor)
  writeFileSync(join(folder,'SKILL.md'),'guide')
  writeFileSync(join(folder,'assets','template.xlsx'),bytes)
  db.prepare("INSERT INTO resources VALUES('personal','team','a','skill',?)")
    .run(JSON.stringify({scope:'personal',revision,name:'report'}))
  const contents=unzipSync(read('a')[1].bytes)
  assert.deepEqual(Buffer.from(contents['report/assets/template.xlsx']),bytes)
  assert.equal(Object.keys(contents).length,2)
  writeFileSync(join(folder,'assets','template.xlsx'),'unexpected')
  assert(read('a')[1].error)
})

test('invalid history stops just the affected owner and exposes no private text',t=>{
  const {db,file,read}=fixture(t)
  for(const owner of ['a','b']) {
    file(owner,'sample')
    db.prepare("INSERT INTO conversations VALUES(?,'team',?,'Title')").run(owner,owner)
    db.prepare('INSERT INTO runs VALUES(?,?,?)').run(owner,owner,owner)
  }
  db.exec(`INSERT INTO events VALUES(1,'a','message.user','invalid private input'),
    (2,'b','message.user','{"text":"visible"}')`)
  const [first,second]=read('a','b').slice(2)
  assert(first.owner==='a' && first.error && !first.error.includes('private') && !first.bytes)
  assert(second.owner==='b' && second.bytes.toString().includes('visible'))
})

test('rejects a delivery linked to a different account’s run even when the bytes match',t=>{
  const {db,file,read}=fixture(t)
  const id=file('a','content')
  db.exec(`INSERT INTO conversations VALUES('chat','team','b','Other');
    INSERT INTO runs VALUES('run','b','chat')`)
  db.prepare("INSERT INTO artifacts VALUES(?,'run')").run(id)
  const [item]=read('a')
  assert(item.error && !item.bytes && item.owner==='a')
})
