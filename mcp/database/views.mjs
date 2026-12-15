// Neither raw SQL nor the identity of the caller comes from a tool argument.
// Keep discovery (metadata only) and actual data access independently scoped.
const scope=`FROM data_views v JOIN data_grants g USING(name,revision)
  JOIN employees e ON e.id=g.owner_id JOIN workspaces w ON w.owner_id=e.id
  WHERE w.id=$1 AND w.owner_id=$2 AND w.generation=$3 AND e.enabled AND w.state='ready'`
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
      SELECT v.name,v.revision,v.fields,v.records,v.digest `+scope+` AND v.name=$4 AND v.revision=$5
    ), log AS (
      INSERT INTO activity(owner_id,kind,generation,resource)
        VALUES($2,CASE WHEN EXISTS(SELECT 1 FROM visible) THEN 'data_read' ELSE 'data_denied' END,
          $3,$4::text||'@'||$5::integer::text)
    ) SELECT * FROM visible`,[...actor(row),name,revision])
  return rows[0]??null
}
