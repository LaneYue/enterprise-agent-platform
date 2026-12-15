// Neither raw SQL nor the identity of the caller comes from a tool argument.
// Keep discovery (metadata only) and actual data access independently scoped.
const scope=`FROM data_views v JOIN workspaces w ON w.owner_id=$2
  JOIN (
    SELECT resource,revision,string_agg(source,'、' ORDER BY source) AS sources
    FROM effective_grants WHERE kind='data' AND owner_id=$2 GROUP BY resource,revision
  ) g ON g.resource=v.name AND g.revision=v.revision
  WHERE w.id=$1 AND w.generation=$3 AND w.state='ready'`
const actor=row=>[row.id,row.owner_id,row.generation]

export async function availableData(pool,row) {
  const {rows}=await pool.query(`SELECT v.name,v.title,v.description,v.revision,
    v.fields,jsonb_array_length(v.records) AS count `+scope+' ORDER BY v.name',actor(row))
  return rows
}

export async function readData(pool,row,name,revision) {
  if (typeof name!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(name)||
      !Number.isSafeInteger(revision)||revision<1||revision>2147483647) return null
  // Evaluate revocation and write the access record in the same statement.
  // Do not record arguments, cell values, credentials or prompts in the log.
  const {rows}=await pool.query(`WITH visible AS (
      SELECT v.name,v.revision,v.fields,v.records,v.digest,g.sources `+scope+` AND v.name=$4 AND v.revision=$5
    ), log AS (
      INSERT INTO activity(owner_id,kind,generation,resource,actor,source,outcome)
        VALUES($2,CASE WHEN EXISTS(SELECT 1 FROM visible) THEN 'data_read' ELSE 'data_denied' END,
          $3,COALESCE((SELECT name||'@'||$5::integer::text FROM data_views WHERE name=$4),'data'),
          (SELECT login FROM employees WHERE id=$2),COALESCE((SELECT sources FROM visible),
            CASE WHEN NOT EXISTS(SELECT 1 FROM employees WHERE id=$2 AND enabled) THEN '账号已停用'
              WHEN NOT EXISTS(SELECT 1 FROM workspaces WHERE id=$1 AND owner_id=$2 AND generation=$3 AND state='ready')
                THEN '工作区已变更'
              WHEN NOT EXISTS(SELECT 1 FROM data_views WHERE name=$4 AND revision=$5) THEN '表格或版本已失效'
              ELSE '未获得该版本的授权' END),
          CASE WHEN EXISTS(SELECT 1 FROM visible) THEN 'success' ELSE 'denied' END)
    ) SELECT name,revision,fields,records,digest FROM visible`,[...actor(row),name,revision])
  return rows[0]??null
}
