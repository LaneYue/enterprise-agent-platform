import { probeRemote,remoteName,signature,validateEndpoint } from '../../../mcp/gateway/remote.mjs'
import { derive,transaction } from '../../platform/src/shared.mjs'
import { HttpError } from '../../platform/src/store.mjs'
import { openSecret,seal } from '../../platform/src/vault.mjs'

const stale='MCP 配置或工具目录已变化，请刷新后再试。'
const check=(ok,message=stale,status=409)=>{if(!ok) throw new HttpError(status,message)}
const context=id=>'mcp:'+id
const log=(db,kind,id,revision,outcome='success')=>db.query(`INSERT INTO activity(kind,resource,actor,outcome)
  VALUES($1,$2,'admin',$3)`,[kind,id+'@'+revision,outcome])
const toolNames=tools=>tools.map(({name,description})=>({name,description}))

async function inventory(pool) {
  const {rows}=await pool.query(`SELECT s.id,s.title,s.revision,s.version,s.enabled,s.checked_at AS "checkedAt",
    c.id IS NOT NULL AS configured,CASE WHEN c.id IS NULL THEN 'unconfigured' ELSE s.status END AS status,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('name',name,'description',description) ORDER BY name)
      FROM mcp_tools WHERE service_id=s.id),'[]'::jsonb) AS tools
    FROM mcp_services s LEFT JOIN mcp_connections c ON c.id=s.id ORDER BY s.title,s.id`)
  return {services:rows}
}

function candidate(cfg,body,prior) {
  const {title,token='',endpoint='',auth}=body
  check(typeof title==='string' && title.trim()===title && title.length>0 && title.length<=48 &&
    title.isWellFormed() && !/[\x00-\x1f\x7f]/.test(title),'请填写 1 至 48 字的服务名称。',400)
  const target=validateEndpoint(cfg,endpoint===''?prior?.endpoint:endpoint)
  check(['keep','bearer','none'].includes(auth),'请选择服务的身份验证方式。',400)
  if(auth==='keep') {
    // Never forward an old credential to a new destination.
    check(prior && prior.endpoint===target.endpoint,'更换地址后请重新选择身份验证方式。',400)
    return prior
  }
  if(auth==='bearer') check(typeof token==='string' && /^[\x21-\x7e]{1,4096}$/.test(token),
    '请填写有效的访问令牌。',400)
  return {...target,token:auth==='bearer'?token:''}
}

async function verifySaved(pool,item,config) {
  check(config,'此部署需重新配置服务地址和凭据。',409)
  let state
  try {
    state=signature(await probeRemote(config))===signature(item.tools)?'connected':'changed'
  } catch (err) {
    state=err.status===422?'changed':'failed'
  }
  await transaction(pool,async db=>{
    // A later network error cannot reopen a catalog closed for drift.
    const updated=await db.query(`UPDATE mcp_services SET checked_at=now(),
      status=CASE WHEN status='changed' AND $3='failed' THEN status ELSE $3 END
      WHERE id=$1 AND version=$2 RETURNING status`,[item.id,item.version,state])
    check(updated.rowCount)
    await log(db,'mcp_checked',item.id,item.revision,state==='connected'?'success':state)
    state=updated.rows[0].status
  })
  return state
}

export async function manageMcp(cfg,pool,body) {
  const {action,id,version}=body??{}
  if(action==='list') return inventory(pool)
  check(['test','save','check','enable','disable'].includes(action),'不支持该 MCP 操作。',400)
  check(typeof id==='string'&&/^[a-z][a-z0-9_]{0,23}$/.test(id),'服务标识限 1 至 24 位小写字母、数字和下划线，首位为字母。',400)
  check(Number.isSafeInteger(version)&&version>=0)
  const {rows:[item]}=await pool.query(`SELECT s.*,c.config,
    (SELECT jsonb_agg(jsonb_build_object('name',name,'description',description,'inputSchema',input_schema)
      ORDER BY name COLLATE "C") FROM mcp_tools WHERE service_id=s.id) AS tools
    FROM mcp_services s LEFT JOIN mcp_connections c ON c.id=s.id WHERE s.id=$1`,[id])
  check((item?.version??0)===version)
  const toggle=action==='enable'||action==='disable'
  const enabled=action==='enable'
  if(toggle||action==='check') check(item)
  if(toggle) check(item.enabled!==enabled)
  let prior=null
  if(item?.config!=null && action!=='disable') {
    try { prior=openSecret(cfg.userKey,context(id),item.config) }
    catch {
      // A damaged record cannot prove endpoint continuity or supply a
      // credential. Require a complete new connection and reset grants.
      check(['test','save'].includes(action) && body.endpoint && ['bearer','none'].includes(body.auth),
        '原连接配置无法读取。请编辑服务，重新填写完整地址并选择新的身份验证方式。',409)
    }
  }
  let config,tools,replace=false
  if(action==='check'||enabled) {
    const status=await verifySaved(pool,item,prior)
    if(action==='check') return {ok:true,status}
    check(status==='connected','服务连接失败或工具目录有变，请先更新配置。',409)
  } else if(!toggle) {
    config=candidate(cfg,body,prior)
    try { tools=await probeRemote(config) }
    catch(error) {
      if(error instanceof HttpError) throw error
      throw new HttpError(502,'测试失败，请核对地址、网络、接口类型和凭据。原配置保持不变。')
    }
    // A restored deployment never inherits grants merely by entering a
    // different endpoint with similar tool names. Token rotation alone is safe.
    replace=!!item && (prior?.endpoint!==config.endpoint || signature(item.tools)!==signature(tools))
    const proof=derive(cfg.adminKey,'mcp-preview',signature([id,version,body.title,config,tools,replace]))
    if(action==='test') return {tools:toolNames(tools),replace,proof}
    check(body.proof===proof)
  }
  try {
    return await transaction(pool,async db=>{
      if(item) {
        const locked=await db.query('SELECT 1 FROM mcp_services WHERE id=$1 AND version=$2 FOR UPDATE',[id,version])
        check(locked.rowCount)
      }
      if(toggle) {
        await db.query('UPDATE mcp_services SET enabled=$2,version=version+1 WHERE id=$1',[id,enabled])
        await log(db,enabled?'mcp_enabled':'mcp_disabled',id,item.revision)
        return {ok:true}
      }
      const revision=item?item.revision+Number(replace):1
      if(replace) {
        // Record the old scopes before the catalog view moves to a new revision.
        await db.query(`INSERT INTO activity(owner_id,actor,kind,resource,source,outcome)
          SELECT e.id,'admin','resource_revoked','mcp/'||s.resource||'@'||s.revision,
            s.source||CASE WHEN s.scope_kind='group' THEN ' · '||s.scope_id ELSE '' END,'success'
          FROM resource_scopes s LEFT JOIN employees e ON s.scope_kind='person' AND s.scope_id=e.login
          WHERE s.kind='mcp' AND split_part(s.resource,'/',1)=$1`,[id])
        await db.query("DELETE FROM resource_grants WHERE kind='mcp' AND split_part(resource,'/',1)=$1",[id])
        await db.query('DELETE FROM mcp_tools WHERE service_id=$1',[id])
      }
      if(item) {
        await db.query(`UPDATE mcp_services SET title=$2,revision=$3,version=version+1,
          status='connected',checked_at=now() WHERE id=$1`,[id,body.title,revision])
      } else {
        await db.query(`INSERT INTO mcp_services(id,title,status,checked_at) VALUES($1,$2,'connected',now())`,[id,body.title])
      }
      await db.query(`INSERT INTO mcp_connections(id,config) VALUES($1,$2)
        ON CONFLICT(id) DO UPDATE SET config=excluded.config`,[id,seal(cfg.userKey,context(id),config)])
      if(replace||!item) {
        for(const tool of tools) await db.query(`INSERT INTO mcp_tools(service_id,name,alias,description,input_schema)
          VALUES($1,$2,$3,$4,$5)`,[id,tool.name,remoteName(id,tool.name,revision),tool.description,tool.inputSchema])
      }
      await log(db,item?'mcp_updated':'mcp_registered',id,revision)
      return {ok:true,revision}
    })
  } catch(error) {
    if(['23505','40001','40P01'].includes(error.code)) throw new HttpError(409,stale)
    throw error
  }
}
