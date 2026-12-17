import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { event,digest,token } from '../../platform/src/shared.mjs'
import { providerList } from '../../scheduler/src/providers.mjs'
import { groupOptions } from './groups.mjs'
export { metrics } from './metrics.mjs'
import { personalState } from '../../scheduler/src/personal-models.mjs'
import { monthStart } from '../../scheduler/src/usage.mjs'
import { publications } from './publications.mjs'
import { dataCatalog } from './data.mjs'

export const adminOrigin=(cfg,port)=>'http://admin-'+cfg.stack+'.localhost:'+port

export async function issueAdminFile(cfg,pool) {
  const port=Number(await readFile(join(cfg.state,'admin-port'),'utf8'))
  if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('管理服务未启动。')
  const ticket=token()
  await pool.query("INSERT INTO admin_tickets(hash) VALUES($1)",[digest(ticket)])
  const file=join(cfg.state,'admin.html')
  const url=adminOrigin(cfg,port)+'/#ticket='+ticket
  await writeFile(file,'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>workthink · 管理登录</title>'+
    '<body style="margin:10%;font:16px/1.7 system-ui;color:#172137"><h1>workthink 管理后台</h1>'+
    '<p>此链接仅供本机管理员使用，15 分钟内有效，仅可使用一次。</p>'+
    '<a style="color:#365ec1" href="'+url+'">进入管理后台</a></body></html>',{mode:0o600})
  return file
}

export async function changePolicy(pool,policy) {
  const keys=['max_running','max_starting','idle_minutes','after_hours_minutes','archive_mib']
  const ranges=[[1,64],[1,10],[1,1440],[1,1440],[1,102400]]
  if (!policy || typeof policy.auto_sleep!=='boolean' || !keys.every((k,i)=>Number.isInteger(policy[k]) &&
    policy[k]>=ranges[i][0] && policy[k]<=ranges[i][1]) || policy.max_starting>policy.max_running)
    throw new Error('请检查实例上限、并行启动数、空闲时间与存档空间。')
  await pool.query(`UPDATE runtime_policy SET max_running=$1,max_starting=$2,idle_minutes=$3,
    after_hours_minutes=$4,archive_mib=$5,auto_sleep=$6`,[...keys.map(k=>policy[k]),policy.auto_sleep])
  await event(pool,null,'policy_changed')
}

function grantInfo(cfg,row,available) {
  return personalState(cfg,{id:row.workspace,owner_id:row.id,volume_id:row.volume_id},row.direct??[],row.preferred,
    (row.direct??[]).filter(id=>available.has(id)))
}

export async function dashboard(cfg,pool,readMetrics) {
  const {rows}=await pool.query(`WITH usage AS (
      SELECT owner_id,count(*) FILTER(WHERE outcome<>'limited')::int AS requests,
        count(*) FILTER(WHERE outcome='limited')::int AS limited,
        sum(input_tokens+cached_tokens+output_tokens) AS tokens,sum(cached_tokens) AS cached,
        sum(input_tokens) AS input,sum(output_tokens) AS output,
        count(*) FILTER(WHERE outcome='incomplete')::int AS incomplete FROM model_usage WHERE started_at>=`+monthStart+` GROUP BY owner_id
    ),versions AS (SELECT owner_id,count(*)::int AS files,sum(size_bytes) AS bytes FROM file_versions GROUP BY owner_id)
    SELECT e.id,e.login,e.display_name,e.enabled,d.department,w.id AS workspace,w.volume_id,w.container_id,w.state,w.failure,w.generation,
      w.last_active_at,w.pending_at,w.runtime_busy,w.archive_error,w.archive_pending,w.pulse_at,w.automation_at,
      u.requests,u.limited,u.tokens,u.cached,u.input,u.output,u.incomplete,v.files,v.bytes,
      p.paused,coalesce(p.models,'all') AS models,
      direct.models AS direct,direct.preferred,resolved.effective
    FROM employees e JOIN workspaces w ON w.owner_id=e.id
    LEFT JOIN employee_departments d ON d.owner_id=e.id
    LEFT JOIN model_policy p ON p.owner_id=e.id LEFT JOIN usage u ON u.owner_id=e.id
    LEFT JOIN (SELECT employee_id,array_agg(resource ORDER BY resource) AS models,
      max(resource) FILTER (WHERE preferred_order IS NOT NULL) AS preferred
      FROM resource_grants WHERE kind='model' AND scope_kind='person' GROUP BY employee_id
    ) direct ON direct.employee_id=e.id
    LEFT JOIN (SELECT owner_id,json_build_object('count',count(DISTINCT resource),
      'preferred',(array_agg(resource ORDER BY priority DESC,preferred_order DESC)
        FILTER (WHERE preferred_order IS NOT NULL))[1],
      'source',(array_agg(source ORDER BY priority DESC,preferred_order DESC)
        FILTER (WHERE preferred_order IS NOT NULL))[1]) AS effective
      FROM effective_models GROUP BY owner_id
    ) resolved ON resolved.owner_id=e.id
    LEFT JOIN versions v ON v.owner_id=e.id ORDER BY e.login`)
  const [{rows:[policy]},{rows:[worker]},{rows:pending},samples,reviews,datasets,userGroups,providers,{rows:departments}]=await Promise.all([
    pool.query('SELECT * FROM runtime_policy'),
    pool.query(`SELECT requested AND heartbeat_at>now()-interval '20 seconds' AS online FROM scheduler_state`),
    pool.query('SELECT login,department,expires_at,groups FROM invitation_presets WHERE expires_at>now() ORDER BY login'),
    readMetrics(rows),
    publications(pool),
    dataCatalog(pool),groupOptions(pool),providerList(pool),pool.query('SELECT name,grant_identity FROM departments ORDER BY name'),
  ])
  const available=new Set(providers.filter(p=>p.enabled&&p.configured)
    .flatMap(p=>p.models.map(model=>p.binding+'/'+model.id)))
  const employees=await Promise.all(rows.map(async r=>({
    login:r.login,displayName:r.display_name,enabled:r.enabled,department:r.department,state:r.state,generation:r.generation,failure:r.failure,lastActive:r.last_active_at,
    busy:r.runtime_busy,draining:!!r.pending_at,archiveError:r.archive_error,pending:r.archive_pending,nextRun:r.automation_at,
    fresh:!!r.pulse_at && Date.now()-r.pulse_at.getTime()<10000,metrics:samples.items[r.container_id]??null,
    files:r.files??0,bytes:Number(r.bytes),requests:r.requests??0,limited:r.limited??0,tokens:Number(r.tokens),
    cached:Number(r.cached),input:Number(r.input),output:Number(r.output),incomplete:r.incomplete??0,
    paused:!!r.paused,models:r.models,effective:r.effective,...await grantInfo(cfg,r,available),
  })))
  return {employees,policy,pending,reviews,datasets,userGroups,providers,departments:departments.map(d=>d.name),
    departmentIds:Object.fromEntries(departments.map(d=>[d.name,d.grant_identity])),
    machine:samples.machine,online:!!worker.online,availableMiB:samples.availableMiB,origin:cfg.origin,stack:cfg.stack}
}
