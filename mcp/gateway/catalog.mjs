import { openSecret } from '../../apps/platform/src/vault.mjs'
import { invokeRemote } from './remote.mjs'

// Authorization is resolved from the calling workspace, never from an MCP
// argument. The service revision is also part of the opaque tool alias.
const scope=`FROM mcp_tools t JOIN mcp_services s ON s.id=t.service_id
  JOIN effective_grants g ON g.kind=$4 AND g.resource=s.id||'/'||t.name AND g.revision=s.revision
  JOIN employees e ON e.id=g.owner_id JOIN workspaces w ON w.owner_id=e.id
  WHERE w.id=$1 AND w.owner_id=$2 AND w.generation=$3 AND e.enabled AND w.state='ready' AND s.enabled`
const subject=row=>[row.id,row.owner_id,row.generation,'mcp']

// The frequent skill poll needs only versioned names. Neither discovery nor
// bootstrap waits on any remote service or loads credentials.
export async function availableMcp(pool,row,definitions=false) {
  // Poll on the edit version so changed labels also reach open sessions.
  const fields=definitions?'s.revision,s.title,s.id,t.name AS raw,t.input_schema AS "inputSchema",t.description':'s.version AS revision'
  const {rows}=await pool.query('SELECT DISTINCT t.alias AS name,'+fields+' '+scope+' ORDER BY name',subject(row))
  return rows
}

async function grant(pool,row,name) {
  const {rows}=await pool.query(`SELECT s.id,s.version,s.revision,t.name,t.input_schema AS "inputSchema",t.description,
    (SELECT config FROM mcp_connections WHERE id=s.id) AS config,
    string_agg(DISTINCT g.source,'、' ORDER BY g.source) AS source `+scope+` AND t.alias=$5
    GROUP BY s.id,t.service_id,t.name`,[...subject(row),name])
  return rows[0]
}

const failure=text=>({isError:true,content:[{type:'text',text}]})
const denied=()=>failure('工具未获授权或版本已变化，请刷新后重试。')

// Decide whether to release the response and write the audit event in the
// same final database snapshot. A health update can wait behind a service
// edit, so an earlier successful grant check cannot authorize the result.
async function record(pool,row,name,tool,outcome) {
  const resource=tool?tool.id+'/'+tool.name+'@'+tool.revision:null
  const {rows:[event]}=await pool.query(`WITH current_access AS (
      SELECT string_agg(DISTINCT g.source,'、' ORDER BY g.source) AS source `+scope+`
      AND t.alias=$5 AND s.id=$6 AND s.version=$7 AND s.revision=$8
    ), decision AS (
      SELECT e.login,coalesce(a.source,$9) AS source,
        coalesce($10,t.service_id||'/'||t.name||'@'||s.revision,'mcp') AS resource,
        CASE WHEN $11 IN ('denied','cancelled') OR a.source IS NOT NULL THEN $11 ELSE 'denied' END AS outcome
      FROM employees e CROSS JOIN current_access a
      LEFT JOIN mcp_tools t ON t.alias=$5 LEFT JOIN mcp_services s ON s.id=t.service_id
      WHERE e.id=$2
    ), logged AS (
      INSERT INTO activity(owner_id,kind,generation,actor,source,resource,outcome)
      SELECT $2,CASE WHEN outcome='denied' THEN 'mcp_denied' ELSE 'mcp_call' END,$3,
        login,source,resource,outcome FROM decision
    ) SELECT outcome FROM decision`,[...subject(row),name,tool?.id,tool?.version,tool?.revision,
      tool?.source,resource,outcome])
  return event?.outcome
}

export async function callMcp(pool,row,name,args,signal) {
  const tool=await grant(pool,row,name)
  if(!tool) {
    await record(pool,row,name,null,'denied')
    return denied()
  }
  const sameGrant=async()=>(await grant(pool,row,name))?.version===tool.version
  let answer, status='connected'
  try {
    const config=openSecret(process.env.WT_USER_KEY,'mcp:'+tool.id,tool.config)
    answer=await invokeRemote(config,tool,args,sameGrant,signal)
  } catch(err) {
    if(err.code==='revoked' || signal?.aborted) {
      await record(pool,row,name,tool,signal?.aborted?'cancelled':'denied')
      return denied()
    }
    status=err.code==='changed'?'changed':'failed'
    answer=failure(status==='changed'?'工具定义已变化，请联系管理员核对。':'暂时无法连接这项工具，可稍后重试。')
  }
  const updated=await pool.query(`UPDATE mcp_services SET status=$3,checked_at=now()
    WHERE id=$1 AND version=$2 AND revision=$4 AND enabled AND status IN ('connected','failed')`,
    [tool.id,tool.version,status,tool.revision])
  const outcome=!updated.rowCount?'denied':signal?.aborted?'cancelled':answer.isError?'error':'success'
  const recorded=await record(pool,row,name,tool,outcome)
  if(recorded==='success'||recorded==='error') return answer
  // Drift closes this catalog. Only a local explanation may cross the gate.
  return status==='changed' && updated.rowCount ? answer : denied()
}
