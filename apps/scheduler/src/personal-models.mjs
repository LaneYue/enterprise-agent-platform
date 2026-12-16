import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {derive,digest,transaction} from '../../platform/src/shared.mjs'
import {HttpError} from '../../platform/src/store.mjs'
import {selectionFor} from './providers.mjs'

// Only update the personal path. Department, group and organization-wide
// grants are independent and are resolved again at every request.
// An old popup must not restore a grant another operator just withdrew.
export async function personalState(cfg,row,models=[],preferred=null,editable=models) {
  const file=join(cfg.state,'model-'+row.id+'.json')
  const raw=await readFile(file,'utf8').catch(error=>{if(error.code!=='ENOENT')throw error})
  const grant=raw?JSON.parse(raw):null
  const hostSource=grant?.owner===row.owner_id&&grant.volume===row.volume_id&&
    ['local-dsh','platform'].includes(grant.source)?grant.source:null
  const grantRevision=derive(cfg.adminKey,'personal-models',JSON.stringify(
    [row.owner_id,[...models].sort(),preferred,[...editable].sort(),hostSource,hostSource&&grant.hash]))
  return {hostSource,grantRevision,source:models.length?'managed':hostSource??'off',
    selection:models.length?{models,preferred}:null}
}

// A stopped and reawakened workspace can have the same Docker ID. Match
// the actual start and the published generation, including after lock waits.
export async function liveModelWorkspace(db,row,lock=false) {
  const {rows:[current]}=await db.query(`SELECT clock_timestamp() AS observed_at,w.pulse_at,
      w.runtime_busy,w.archive_pending,w.archive_error,w.last_active_at::text AS activity
    FROM employees e JOIN workspaces w ON w.owner_id=e.id
    WHERE w.id=$1 AND e.id=$2 AND e.enabled AND w.volume_id=$3 AND w.generation=$4
      AND w.container_id=$5 AND w.started_at=$6 AND w.state='ready' AND w.provisioned`+
    (lock?' FOR SHARE OF e FOR UPDATE OF w':''),
  [row.id,row.owner_id,row.volume_id,row.generation,row.container_id,row.started_at])
  if(!current)throw new HttpError(409,'个人工作区已变更，请刷新后重新核对。')
  return current
}

export async function replacePersonalModels(cfg,pool,row,selection,{previous,publish,source}) {
  await transaction(pool,async db=>{
    await db.query('LOCK TABLE model_providers,model_secrets IN SHARE MODE')
    await db.query('LOCK TABLE resource_grants IN SHARE ROW EXCLUSIVE MODE')
    const owner=row.owner_id
    const {rows:before}=await db.query(`SELECT g.resource,g.preferred_order,m.enabled
      FROM resource_grants g LEFT JOIN managed_models m USING(resource)
      WHERE g.kind='model' AND g.employee_id=$1 ORDER BY g.resource`,[owner])
    const prior=before.find(r=>r.preferred_order!=null)?.resource??null
    const previousIds=before.map(r=>r.resource)
    const state=await personalState(cfg,row,previousIds,prior,before.filter(r=>r.enabled).map(r=>r.resource))
    if(previous!==undefined&&state.grantRevision!==previous)
      throw new HttpError(409,'个人模型授权已变化，请刷新后重新核对。')
    if(source==='local-dsh'||source==='platform')await liveModelWorkspace(db,row,true)
    let ids=[]
    if(selection){
      const person=await db.query('SELECT 1 FROM employees WHERE id=$1 AND enabled FOR SHARE',[owner])
      if(!person.rowCount)throw new HttpError(409,'请先启用员工账号。')
      await selectionFor(db,selection)
      // The picker offers enabled models only. Preserve disabled assignments
      // until explicitly withdrawn in resource management or by clearing all.
      ids=[...selection.models,...before.filter(r=>!r.enabled).map(r=>r.resource)]
    }
    const removed=previousIds.filter(id=>!ids.includes(id))
    const added=ids.filter(id=>!previousIds.includes(id))
    if(removed.length||added.length||prior!==(selection?.preferred??null)){
      await db.query("DELETE FROM resource_grants WHERE kind='model' AND employee_id=$1",[owner])
      if(ids.length)await db.query(`INSERT INTO resource_grants(kind,scope_kind,employee_id,revision,resource,preferred_order)
        SELECT 'model','person',$1,1,m,CASE WHEN m=$3 THEN nextval('model_choice_order') END
        FROM unnest($2::text[]) AS m`,[owner,ids,selection.preferred])
      for(const [kind,values] of [['resource_revoked',removed],['resource_granted',added]]) {
        if(values.length)await db.query(`INSERT INTO activity(owner_id,kind,actor,source,resource,outcome)
          SELECT $1,$2,'admin','个人直授','model/'||m||'@1','success' FROM unnest($3::text[]) AS m`,[owner,kind,values])
      }
    }
    await db.query(`INSERT INTO activity(owner_id,kind,actor,source,resource,outcome)
      VALUES($1,$2,'admin','个人直授',$3,'success')`,[owner,
      source==='off'?'model_revoked':'model_granted',selection?.preferred??source])
    await publish()
  })
}

// Before this version, explicit managed choices lived in host grant files.
// Import each existing profile once. A later revocation must stay revoked
// after restarting or re-running migrations. Never import credentials.
export async function importPersonalModels(db,cfg) {
  if(!cfg.state)return
  const {rows}=await db.query(`SELECT w.id,w.owner_id,w.volume_id FROM workspaces w
    LEFT JOIN imported_model_grants i ON i.workspace_id=w.id WHERE i.workspace_id IS NULL`)
  for(const w of rows){
    const raw=await readFile(join(cfg.state,'model-'+w.id+'.json'),'utf8').catch(e=>{
      if(e.code!=='ENOENT')throw e
    })
    if(raw==null)continue
    let g
    try{g=JSON.parse(raw)}catch{throw Error('模型授权文件无法读取，请检查原部署。')}
    if(g.source!=='managed'||g.owner!==w.owner_id||g.volume!==w.volume_id)continue
    if(!Array.isArray(g.models)||!g.models.includes(g.preferred))throw Error('个人模型授权不完整。')
    await db.query(`INSERT INTO resource_grants(kind,scope_kind,employee_id,revision,resource,preferred_order)
      SELECT 'model','person',$1,1,resource,CASE WHEN resource=$3 THEN nextval('model_choice_order') END
      FROM managed_models WHERE resource=ANY($2::text[])
      AND NOT EXISTS(SELECT 1 FROM resource_grants WHERE kind='model' AND employee_id=$1)
      ON CONFLICT DO NOTHING`,[w.owner_id,g.models,g.preferred])
    await db.query('INSERT INTO imported_model_grants(workspace_id,fingerprint) VALUES($1,$2)',[w.id,digest(raw)])
  }
}
