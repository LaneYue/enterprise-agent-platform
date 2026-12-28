import { HttpError } from './store.mjs'

// The caller has authenticated the private intake capability and container IP.
// Recheck the active workspace and effective sources on every read and call.
const targets=`WITH targets AS (
  SELECT t.app_id,t.target,t.revision,r.digest,
    CASE WHEN s.applied=t.previous THEN t.previous END AS previous
  FROM app_targets t JOIN workspaces w ON w.owner_id=t.owner_id
  JOIN app_releases r USING(app_id,revision)
  LEFT JOIN app_receipts s ON s.workspace_id=w.id AND s.app_id=t.app_id
  WHERE w.id=$1 AND w.generation=$2 AND w.owner_id=$3 AND w.state='ready'
) `
const reject=()=>{ throw new HttpError(403,'该应用分发已失效。') }
const failures=['package','conflict','install','activation','network','integrity','unsupported']

export async function appRequest(db,row,action,body) {
  const actor=[row.id,row.generation,row.owner_id]
  if(action==='app-index') {
    const {rows}=await db.query(targets+`SELECT app_id AS id,revision,digest,target,previous
      FROM targets ORDER BY app_id`,actor)
    return {items:rows,busy:row.runtime_busy===true}
  }
  const {id,revision,target,applied,failure}=body??{}
  if(typeof id!=='string'||!Number.isSafeInteger(revision)||revision<=0||revision>2147483647)reject()
  if(action==='app-report') {
    // No arbitrary descriptions, account names, login timestamps or tokens.
    if(Object.keys(body).some(key=>!['id','revision','target','applied','failure'].includes(key))||
      typeof target!=='string'||!/^[0-9a-f]{64}$/.test(target)||
      !(applied===null||Number.isInteger(applied)&&applied>0&&applied<=revision)||
      !(failure===null?applied===revision:failures.includes(failure)))reject()
    const result=await db.query(targets+`INSERT INTO app_receipts(workspace_id,app_id,generation,target,applied,failure)
      SELECT $1,app_id,$2,target,$7,$8 FROM targets WHERE app_id=$4 AND revision=$5 AND target=$6 AND
        ($7::int IS NULL OR $7=previous OR $7=revision)
      ON CONFLICT(workspace_id,app_id) DO UPDATE SET target=$6,generation=$2,applied=$7,failure=$8,synced_at=now()
      WHERE app_receipts.generation<=$2`,[...actor,id,revision,target,applied,failure])
    if(!result.rowCount)reject()
    return {ok:true}
  }
  if(action!=='app-check' && action!=='app-package')reject()
  const {rows:[release]}=await db.query(targets+`SELECT r.digest`+
    (action==='app-package'?',r.manifest AS app,r.archive':'')+` FROM targets t JOIN app_releases r
      ON t.app_id=r.app_id AND r.revision=$5 WHERE t.app_id=$4 AND ($5=t.revision OR $5=t.previous)`,
    [...actor,id,revision])
  if(!release)reject()
  return action==='app-check'?{digest:release.digest}:{...release,archive:release.archive?.toString('base64')}
}
