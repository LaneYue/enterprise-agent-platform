import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { event,digest,token } from '../../platform/src/shared.mjs'
import { docker } from '../../scheduler/src/deployment.mjs'
import { memoryAvailable } from '../../scheduler/src/idle.mjs'
import { grantFile } from '../../scheduler/src/model-relay.mjs'
import { monthStart, unitsPerYuan } from '../../scheduler/src/usage.mjs'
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

async function grantSource(cfg,row) {
  try {
    const grant=JSON.parse(await readFile(grantFile(cfg,row.workspace),'utf8'))
    return grant.owner===row.id && grant.volume===row.volume_id && ['local-dsh','platform'].includes(grant.source)
      ? grant.source:'off'
  } catch { return 'off' }
}

export function metrics(host) {
  let last=0, reading
  return rows=>{
    if (reading && Date.now()-last<12000) return reading
    last=Date.now()
    reading=(async()=>{
      const ids=rows.filter(r=>r.state==='ready' && /^[0-9a-f]{64}$/.test(r.container_id)).map(r=>r.container_id)
      const availableMiB=await memoryAvailable(host.gateway)
      const items={}
      if (ids.length) {
        const info=await docker(['stats','--no-stream','--no-trunc','--format',
          '{{.ID}}|{{.CPUPerc}}|{{.MemUsage}}|{{.PIDs}}',...ids],{timeout:8000}).catch(()=>'')
        for(const line of info.split('\n')) {
          const [id,cpu,mem,pids]=line.split('|')
          if(ids.includes(id)) items[id]={cpu,mem:mem.split('/')[0].trim(),pids}
        }
      }
      return {availableMiB,items}
    })()
    return reading
  }
}

export async function dashboard(cfg,pool,readMetrics) {
  const {rows}=await pool.query(`WITH usage AS (
      SELECT owner_id,count(*) FILTER(WHERE outcome<>'limited')::int AS requests,
        count(*) FILTER(WHERE outcome='limited')::int AS limited,
        sum(input_tokens+cached_tokens+output_tokens) AS tokens,sum(cached_tokens) AS cached,
        sum(estimate) AS amount,sum(reserved) AS held FROM model_usage WHERE started_at>=`+monthStart+` GROUP BY owner_id
    ),versions AS (SELECT owner_id,count(*)::int AS files,sum(size_bytes) AS bytes FROM file_versions GROUP BY owner_id)
    SELECT e.id,e.login,e.enabled,d.department,w.id AS workspace,w.volume_id,w.container_id,w.state,w.failure,w.generation,
      w.last_active_at,w.pending_at,w.runtime_busy,w.archive_error,w.archive_pending,w.pulse_at,w.automation_at,
      u.requests,u.limited,u.tokens,u.cached,u.amount,u.held,v.files,v.bytes,
      p.monthly_fen,coalesce(p.models,'all') AS models
    FROM employees e JOIN workspaces w ON w.owner_id=e.id
    LEFT JOIN employee_departments d ON d.owner_id=e.id
    LEFT JOIN model_policy p ON p.owner_id=e.id LEFT JOIN usage u ON u.owner_id=e.id
    LEFT JOIN versions v ON v.owner_id=e.id ORDER BY e.login`)
  const [{rows:[policy]},{rows:[worker]},{rows:events},{rows:pending},samples,reviews,datasets]=await Promise.all([
    pool.query('SELECT * FROM runtime_policy'),
    pool.query(`SELECT requested AND heartbeat_at>now()-interval '20 seconds' AS online FROM scheduler_state`),
    pool.query(`SELECT kind,login,occurred_at,resource FROM activity a LEFT JOIN employees e ON e.id=a.owner_id
      ORDER BY seq DESC LIMIT 100`),
    pool.query('SELECT login,expires_at FROM invitations WHERE expires_at>now() ORDER BY login'),
    readMetrics(rows),
    publications(pool),
    dataCatalog(pool),
  ])
  const employees=await Promise.all(rows.map(async r=>({
    login:r.login,enabled:r.enabled,department:r.department,state:r.state,generation:r.generation,failure:r.failure,lastActive:r.last_active_at,
    busy:r.runtime_busy,draining:!!r.pending_at,archiveError:r.archive_error,pending:r.archive_pending,nextRun:r.automation_at,
    fresh:!!r.pulse_at && Date.now()-r.pulse_at.getTime()<10000,metrics:samples.items[r.container_id]??null,
    files:r.files??0,bytes:Number(r.bytes),requests:r.requests??0,limited:r.limited??0,tokens:Number(r.tokens),
    cached:Number(r.cached),amount:Number(r.amount)/unitsPerYuan,held:Number(r.held)/unitsPerYuan,
    monthlyFen:r.monthly_fen,models:r.models,source:await grantSource(cfg,r),
  })))
  return {employees,events,policy,pending,reviews,datasets,online:!!worker.online,availableMiB:samples.availableMiB,origin:cfg.origin,stack:cfg.stack}
}
