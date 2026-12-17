import { randomBytes,createHash } from 'node:crypto'
import { mkdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Project only the old tables/columns consumed by the offline reader.
export function createAssetTables(db) {
  db.exec(`
    CREATE TABLE files(id TEXT PRIMARY KEY,tenant_id TEXT,owner_id TEXT,name TEXT,size INTEGER,sha256 TEXT,created REAL);
    CREATE TABLE file_origins(file_id TEXT PRIMARY KEY,origin TEXT);
    CREATE TABLE artifacts(file_id TEXT PRIMARY KEY,run_id TEXT);
    CREATE TABLE artifact_lifecycle(file_id TEXT PRIMARY KEY,state TEXT);
    CREATE TABLE temporary_artifacts(file_id TEXT PRIMARY KEY);
    CREATE TABLE conversation_versions(file_id TEXT PRIMARY KEY);
    CREATE TABLE workspace_file_versions(file_id TEXT PRIMARY KEY);
    CREATE TABLE resources(id TEXT,tenant_id TEXT,owner_id TEXT,kind TEXT,data_json TEXT);
    CREATE TABLE conversations(id TEXT PRIMARY KEY,tenant_id TEXT,owner_id TEXT,title TEXT);
    CREATE TABLE conversation_deletions(id TEXT PRIMARY KEY);
    CREATE TABLE project_conversations(conversation_id TEXT PRIMARY KEY);
    CREATE TABLE ephemeral_conversations(conversation_id TEXT PRIMARY KEY);
    CREATE TABLE conversation_history_revisions(conversation_id TEXT PRIMARY KEY,messages_json TEXT,cutoff_seq INTEGER);
    CREATE TABLE conversation_seeds(conversation_id TEXT PRIMARY KEY,messages_json TEXT);
    CREATE TABLE runs(id TEXT PRIMARY KEY,owner_id TEXT,conversation_id TEXT);
    CREATE TABLE events(seq INTEGER PRIMARY KEY,run_id TEXT,type TEXT,data_json TEXT);
  `)
}

export function addFile(db,root,tenant,owner,name,bytes) {
  const id=randomBytes(16).toString('hex')
  const folder=join(root,'users',tenant,owner,'files')
  mkdirSync(folder,{recursive:true})
  writeFileSync(join(folder,id),bytes,{flag:'wx'})
  db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run(id,tenant,owner,name,Buffer.byteLength(bytes),
    createHash('sha256').update(bytes).digest('hex'),Date.now()/1000)
  db.prepare("INSERT INTO file_origins VALUES(?,'generated')").run(id)
  return id
}
