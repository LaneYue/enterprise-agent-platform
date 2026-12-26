import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { compose, database, deployment, docker, gatewayImage, managedImage, migrate, root } from './deployment.mjs'
import { digest, event, lockLogin, token, transaction, validAccount, validLogin, shortLogin, activationURL } from '../../platform/src/shared.mjs'
import { RuntimeHost } from './docker.mjs'
import { keepBeforeBuild,keepImage } from './image-history.mjs'
import { withDeploymentLock } from './deployment-lock.mjs'
import { reachable, repairColdGateway } from './maintenance.mjs'
import { configureModel, restartConfiguredWorkspace } from './model-access.mjs'
import { relayLive } from './model-relay.mjs'
import { issueAdminFile } from '../../admin/src/operations.mjs'
import { publishTable } from '../../admin/src/data.mjs'
import { setModelScope } from './usage.mjs'

export async function build() {
  for (const [file, image] of [['personal', managedImage], ['platform', gatewayImage]]) {
    await keepBeforeBuild(image)
    await docker(['build','--tag',image,'--file','infra/docker/' + file + '.Dockerfile','.'],
      {timeout:1200000, stream:true})
  }
}

export async function workerLive(pool) {
  return (await pool.query(`SELECT requested AND instance IS NOT NULL AND
    heartbeat_at > now()-interval '15 seconds' AND EXISTS (
      SELECT 1 FROM pg_locks WHERE locktype='advisory' AND granted AND classid=0 AND objid=803105
      AND objsubid=1 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
    ) AS ok FROM scheduler_state`)).rows[0]?.ok
}

async function launchScheduler(cfg, pool) {
  if (await workerLive(pool)) return
  await pool.query('UPDATE scheduler_state SET requested=true')
  const fd = openSync(join(cfg.state, 'scheduler.log'), 'a', 0o600)
  try {
    const script = fileURLToPath(new URL('./worker.mjs', import.meta.url))
    const worker = spawn(process.execPath, [script], {
      windowsHide:true, cwd:root, env:{ ...process.env, WORKTHINK_STACK:cfg.stack, WORKTHINK_PLATFORM_PORT:String(cfg.port) },
      detached:true, stdio:['ignore',fd,fd],
    })
    worker.unref()
  } finally {
    closeSync(fd)
  }
  for (let i=0;i<70;i++) {
    if (await workerLive(pool)) return
    await delay(350)
  }
  throw new Error('调度器启动超时，请检查本机部署目录下的 scheduler.log。')
}

// A model switch or operator startup must not race an independent
// maintenance child. The session's shared lock also drains after a crash.
async function beginChange(pool) {
  const db=await pool.connect()
  try {
    const {rows:[lock]}=await db.query('SELECT pg_try_advisory_lock_shared(803411) AS owned')
    if(!lock.owned) throw Error('维护操作进行中，请稍后重试。')
    return ()=>db.release(true)
  } catch(error) {db.release(true);throw error}
}

export function up(cfg,rebuild) {
  return withDeploymentLock(cfg,()=>startDeployment(cfg,rebuild))
}

async function startDeployment(cfg, rebuild) {
  if (existsSync(join(cfg.state,'restore-in-progress'))) throw Error('此部署尚未完整恢复，已阻止启动。')
  if (rebuild) await build()
  const start = ['up','-d','--no-build','--wait','--wait-timeout','90']
  await compose(cfg, [...start,'db'], {timeout:130000})
  const pool = await database(cfg)
  let release
  try {
    release=await beginChange(pool)
    await migrate(pool,cfg)
    await compose(cfg, [...start,'gateway'], {timeout:130000})
    // A healthy process inside Docker does not by itself prove that the
    // loopback listener still reaches the control interface after a restart.
    if (!await waitForEntry(cfg)) {
      const id = await compose(cfg,['ps','-q','gateway'])
      const repaired = await transaction(pool, db=>repairColdGateway(cfg,db,id))
      if (!repaired || !await waitForEntry(cfg))
        throw new Error('容器已启动，但本机无法连接平台入口。请检查网关网络与端口绑定。')
    }
    await launchScheduler(cfg,pool)
    console.log('workthink 平台入口', cfg.origin)
    if(cfg.port===3090)console.log('WorkThink 管理后台 http://localhost:3080/，首次设置请运行 npm run platform -- admin')
  } finally {release?.();await pool.end()}
}

async function waitForEntry(cfg) {
  const end = Date.now()+15000
  while (Date.now()<end) {
    if (await reachable(cfg)) return true
    await delay(400)
  }
  return false
}

export async function invite(pool, login, previous) {
  if (!validLogin(login)) throw new Error('请使用工作邮箱或 1 至 32 位小写短账号。')
  const value = token()
  await transaction(pool,async db=>{
    await lockLogin(db,login)
    // Only an explicit resend of a still-current invitation can carry
    // organizational access. An expired ticket is always a fresh invite.
    const result=previous
      ? await db.query(`UPDATE invitations SET token_hash=$2,expires_at=clock_timestamp()+interval '24 hours'
          WHERE login=$1 AND date_trunc('milliseconds',expires_at)=$3 AND expires_at>clock_timestamp()
          AND department IS NOT DISTINCT FROM $4
          AND (SELECT groups FROM invitation_presets WHERE login=$1)=$5::jsonb RETURNING department`,
        [login,digest(value),previous.expires_at,previous.department,JSON.stringify(previous.groups??[])])
      : await db.query(`INSERT INTO invitations (login,token_hash,expires_at)
          SELECT $1,$2,clock_timestamp()+interval '24 hours' WHERE NOT EXISTS(SELECT 1 FROM employees WHERE public.login_key(login)=public.login_key($1))
          ON CONFLICT(public.login_key(login)) DO UPDATE SET login=excluded.login,token_hash=excluded.token_hash,expires_at=excluded.expires_at,
            department=NULL,preset_groups='{}'
          WHERE invitations.expires_at<=clock_timestamp()
            OR (invitations.login=excluded.login AND invitations.department IS NULL AND cardinality(invitations.preset_groups)=0) RETURNING department`,
        [login,digest(value)])
    if (!result.rowCount) throw new Error('账号已启用或邀请包含部门、用户组或已失效，请在管理后台刷新后核对。')
    await db.query(`INSERT INTO activity(kind,actor,resource,source,outcome)
      VALUES ('invitation_issued','admin',$1,$2,'success')`,[login,result.rows[0].department])
  })
  return value
}

export async function inviteFile(cfg, pool, login) {
  const value = await invite(pool,login)
  const url = activationURL(cfg.origin,value,login)
  const path = join(cfg.state, 'invite-' + (shortLogin(login)?login:digest(login)) + '.html')
  writeFileSync(path, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>启用 workthink</title>' +
    '<body style="margin:10%;font:16px/1.6 system-ui;color:#172137"><h1>workthink</h1>' +
    '<p>账号 ' + login.replaceAll('&','&amp;').replaceAll('<','&lt;') + ' · 链接 24 小时内有效，仅可使用一次。</p>' +
    '<a style="color:#365ec1" href="' + url.replace('&','&amp;') + '">设置密码并进入个人工作区</a></body></html>',
  {mode:0o600})
  console.log('一次性启用文件，请仅交给账号本人',path)
  return path
}

export async function setEnabled(pool, login, enabled) {
  if (!validAccount(login)) throw new Error('账号格式不正确。')
  await transaction(pool, async db => {
    await lockLogin(db,login)
    const {rows:[user]} = await db.query('UPDATE employees SET enabled=$2 WHERE login=$1 RETURNING id', [login, enabled])
    if (!user) throw new Error('账号不存在。')
    if (!enabled) {
      await db.query('UPDATE login_sessions SET revoked_at=now() WHERE owner_id=$1 AND revoked_at IS NULL', [user.id])
      await db.query('UPDATE workspaces SET automation_at=NULL,automation_key=NULL WHERE owner_id=$1',[user.id])
      await db.query(`UPDATE workspaces SET address=NULL, state='failed', failure='disabled', lease_until=NULL,
        updated_at=now() WHERE owner_id=$1 AND (volume_registered OR state IN ('queued','starting'))`, [user.id])
    }
    await event(db,user.id,enabled ? 'enabled':'disabled')
  })
}

async function stopScheduler(pool,beforeStop) {
  await transaction(pool,async db=>{
    await db.query('SELECT 1 FROM scheduler_state FOR UPDATE')
    // Upgrades may stop a deployment whose schema predates maintenance.
    if((await db.query("SELECT to_regclass('public.maintenance_runs') IS NOT NULL AS journal")).rows[0].journal &&
       (await db.query('SELECT 1 FROM maintenance_runs WHERE finished_at IS NULL')).rowCount)
      throw Error('备份或恢复尚未结束，请在系统设置核对进度后重试。')
    await beforeStop?.(db)
    await db.query('UPDATE scheduler_state SET requested=false')
  })
  const timeout = Date.now() + 130000
  for (;;) {
    // An advisory lock disappears even if the old process crashed and left
    // its UUID behind. Never stop containers while an active wake owns it.
    if ((await pool.query('SELECT pg_try_advisory_xact_lock(803105) AS free')).rows[0].free) break
    if (Date.now() >= timeout) throw new Error('调度器尚未完成退出，请稍后重试停止。')
    await delay(600)
  }
  await pool.query('UPDATE scheduler_state SET instance=NULL, heartbeat_at=NULL WHERE NOT requested')
}

export async function stopStack(cfg, pool, beforeStop) {
  await stopScheduler(pool,beforeStop)
  const host = new RuntimeHost(cfg)
  const {rows} = await pool.query('SELECT * FROM workspaces WHERE volume_registered')
  for (const row of rows) await host.stop(row)
  await pool.query(`UPDATE workspaces SET state='stopped',address=NULL,lease_until=NULL,failure=NULL,updated_at=now()
    WHERE state IN ('queued','starting','ready') OR failure IN ('runtime_check','disabled')`)
}

function main(args) {
  if(['up','stop','restart-scheduler','publish-data','invite','model','model-scope','disable','enable'].includes(args[0])) {
    const project='wt-'+(process.env.WORKTHINK_STACK||'dev')
    return withDeploymentLock({project},()=>run(args))
  }
  return run(args)
}

async function run([action, arg, source, option, ...rest]) {
  if (action==='legacy-preview' || action==='legacy-import') {
    const {migrateLegacy}=await import('./legacy.mjs')
    const preview=action==='legacy-preview'
    const flags=preview && option!==undefined?[option,...rest]:rest
    if(flags.length && (flags.length!==1 || flags[0]!=='--with-archives'))
      throw Error('迁移范围参数无效。默认只迁移账号，同时迁入个人归档需加 --with-archives。')
    const result=await migrateLegacy(deployment(),arg,source,preview?undefined:option??'',{withArchives:flags.length===1})
    if(preview) {
      console.log(result.withArchives?'迁移账号和个人归档':'仅迁移账号')
      console.table(result.rows)
      console.log('可导入',result.count,'需初始密码',result.initial,'全员授权',result.grants)
      if(result.count) console.log('确认码',result.proof)
    } else {
      console.log('导入完成，员工数量',result.count,'已验证备份',result.backup)
      if(result.codes) console.log('请将个人启用码分别交给本人，文件位于',result.codes)
    }
    return
  }
  if (action === 'budget') throw Error('已停止按金额设置预算。请用 model-scope 设置模型范围或暂停调用。')
  if (action === 'build') return build()
  if (action === 'build-plugin-rollback') {
    if(option!==undefined)throw Error('请仅指定插件名和旧版镜像摘要。')
    const {buildPluginRollback}=await import('./plugin-rollback.mjs')
    const candidate=await buildPluginRollback(arg,source)
    await keepImage(managedImage,candidate.base)
    console.log('当前个人镜像已保留',candidate.base)
    console.log('候选镜像',candidate.tag,candidate.id,'尚未切换发布标签',managedImage)
    return
  }
  if (action === 'doctor') {
    try {
      const result=await docker(['run','--rm','--pull=never','--network','none','--read-only','--user','workthink',
        '--cap-drop','ALL','--security-opt','no-new-privileges:true','--tmpfs','/tmp:mode=1777',
        '--tmpfs','/home/workthink:uid=1000,gid=1000,mode=0700','--entrypoint','/usr/local/bin/node',
        managedImage,'dsh/scripts/managed-sandbox.mjs'])
      console.log('托管工作区 Shell 沙箱检查通过',result)
    } catch {
      throw Error('托管工作区 Shell 沙箱检查失败。请确认 Docker 正常、已构建当前个人镜像，并在 Docker 使用的 Linux 内核中启用 Landlock。')
    }
    return
  }
  if (['upgrade','rollback','check-upgrade'].includes(action)) {
    const {upgrade,rollback,preflightUpgrade}=await import('./upgrade.mjs')
    const cfg=deployment()
    if(action==='upgrade') return upgrade(cfg)
    if(action==='rollback') return rollback(cfg,arg)
    const plan=await preflightUpgrade(cfg)
    console.log('升级前检查通过，登记个人卷',plan.registered,'可回退工作区',plan.workspaces.length,
      '原在线工作区',plan.workspaces.filter(row=>row.wasReady).length)
    return
  }
  if (['backup','restore','verify-backup'].includes(action)) {
    const {backup,restore,verifyBackup}=await import('./recovery.mjs')
    const cfg=deployment()
    if (action==='backup') {
      const saved=await backup(cfg)
      console.log('加密备份已完成，个人卷数量',saved.homes,'备份编号',saved.id)
    } else if (action==='verify-backup') {
      const parts=await verifyBackup(cfg,arg)
      console.log('备份完整，个人卷数量',parts.length-1)
    } else {
      const target=await restore(cfg,arg,source,option)
      console.log('已恢复至独立部署',target.stack,'请切换 WORKTHINK_STACK 后启动，按需重新授予模型权限。')
    }
    return
  }
  if (!['up','status','invite','disable','enable','restart-scheduler','model','stop','admin','model-scope','publish-data'].includes(action)) {
    console.log('npm run platform -- legacy-preview <旧快照目录> <租户> [--with-archives] | legacy-import <旧快照目录> <租户> <确认码> [--with-archives]')
    console.log('npm run platform -- publish-data <JSON 文件> [要替换的当前版本号]')
    console.log('npm run platform -- admin | model-scope <账号> <all|flash|pro> <active|paused>')
    console.log('npm run platform -- backup | verify-backup <编号> | restore <编号> <新部署名> <端口>')
    console.log('npm run platform -- build-plugin-rollback <插件名> <旧版个人镜像完整摘要>')
    console.log('npm run platform -- check-upgrade | upgrade | rollback <升级备份编号>')
    console.log('npm run platform -- build | doctor | up [--no-build] | status | invite <账号> | disable <账号> | enable <账号> | model <账号> local-dsh|platform|off [--restart] | restart-scheduler | stop')
    return
  }
  const cfg = deployment(process.env, action === 'up')
  if (action === 'up') return up(cfg, arg !== '--no-build')
  const pool = await database(cfg)
  let release
  try {
    if(['publish-data','invite','model','model-scope','disable','enable'].includes(action)) release=await beginChange(pool)
    if(action==='publish-data') {
      if(!arg||option) throw Error('请指定 JSON 文件。替换时还需提供当前版本号。')
      const saved=await publishTable(pool,arg,source)
      console.log('已登记只读数据表',saved.name,'第',saved.revision,'版，记录数',saved.count,'请在管理后台分配访问权限。')
      return
    }
    if (action==='admin') {
      if (!await workerLive(pool)) throw Error('调度器不在线。')
      console.log('管理入口文件仅供本机管理员使用，15 分钟有效',await issueAdminFile(cfg,pool))
      return
    }
    if (action==='model-scope') {
      if(!['active','paused'].includes(option)) throw Error('请选择 active 或 paused。')
      await setModelScope(pool,arg,source,option==='paused')
      console.log('模型范围已更新。')
      return
    }
    if (action === 'model') {
      if (!['platform','local-dsh','off'].includes(source)) throw new Error('请指定本机模型凭据源或 off。')
      if (option && option!=='--restart') throw new Error('未知参数。重启工作区请使用 --restart。')
      const row = await configureModel(cfg,pool,arg,source)
      if (source!=='off' && !await relayLive(cfg)) {
        await stopScheduler(pool)
        await launchScheduler(cfg,pool)
        if (!await relayLive(cfg)) throw new Error('模型代理未能监听，请检查调度器日志。')
      }
      console.log(source==='off' ? '已撤销个人模型直授，保留其他授权来源。' : '已设置工作区专属的模型授权。')
      if (row && option==='--restart') {
        if (!await workerLive(pool)) throw new Error('调度器不在线，未重启工作区。')
        await restartConfiguredWorkspace(cfg,pool,row)
        console.log('个人工作区已恢复，请从统一入口重新进入。')
      } else if (row) console.log('新版在线工作区将自动同步，旧版静态镜像需保存工作后重启。')
      return
    }
    if (action === 'restart-scheduler') {
      await stopScheduler(pool)
      await launchScheduler(cfg,pool)
      console.log('调度器已重新加载，现有工作区保持运行。')
      return
    }
    if (action === 'invite') return await inviteFile(cfg,pool,arg)
    if (action === 'status') {
      const online=await workerLive(pool)
      console.log('入口', cfg.origin, '调度器', online ? '在线' : '离线')
      if(online) {
        try {console.log('管理端 HTTPS',readFileSync(join(cfg.state,'admin-lan-status'),'utf8'))}
        catch {console.log('管理端 HTTPS 状态不可读')}
      }
      const result = await pool.query(`SELECT login, enabled, state, generation, failure
        FROM employees JOIN workspaces ON employees.id=owner_id ORDER BY login`)
      console.table(result.rows)
      return
    }
    if (action === 'stop') await stopStack(cfg,pool)
    else {
      await setEnabled(pool, arg, action === 'enable')
      console.log('账号状态已更新。')
    }
  } finally {release?.();await pool.end()}
  if (action === 'stop') {
    await compose(cfg, ['stop'])
    console.log('平台已停止，个人卷和数据库已保留。')
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.publicMessage || (error.code ? '平台操作失败 ' + error.code : error.message))
    process.exitCode = 1
  })
}
