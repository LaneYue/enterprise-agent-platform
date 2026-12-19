import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID,timingSafeEqual } from 'node:crypto'
import { createReadStream,createWriteStream,existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { archiveStream,ArchiveTimeout } from './archive-stream.mjs'
import { compose,database,deployment,docker,managedImage,migrate,root } from './deployment.mjs'
import { inspect,resources,RuntimeHost } from './docker.mjs'
import { withDeploymentLock } from './deployment-lock.mjs'
import { event } from '../../platform/src/shared.mjs'
import { rewrapLogin } from '../../platform/src/internal-login.mjs'

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const key=(cfg,label)=>createHmac('sha256',cfg.adminKey).update('backup:'+label).digest()
const sign=(cfg,manifest)=>createHmac('sha256',key(cfg,'manifest')).update(JSON.stringify(manifest)).digest()
const dbArgs=['-U','wt_owner','-d','workthink']
const ephemeral=['scheduler_state','login_sessions','handoffs','invitations','transfers','admin_tickets',
  'maintenance_runs','model_secrets','mcp_connections']

function execute(args,write) {
  const name=args[0]==='run'?'wt-copy-'+randomUUID():null
  if(name) args=['run','--name',name,'--label','io.workthink.copy='+name,...args.slice(1)]
  const child=spawn('docker',args,{cwd:root,windowsHide:true,stdio:write?['pipe','ignore','ignore']:['ignore','pipe','ignore']})
  const exit=new Promise((resolve,reject)=>{
    child.once('error',()=>reject(Error('Docker 无法启动。')))
    child.once('close',code=>code===0?resolve():reject(Error('备份或恢复数据流失败。')))
  })
  const cleanup=async()=>{
    if(!name) return
    const item=await inspect('container',name)
    if(item?.Name==='/'+name&&item.Config.Labels?.['io.workthink.copy']===name&&item.State.Running)
      await docker(['stop','--time','2',item.Id],{timeout:7000})
  }
  return {exit,child,cleanup}
}

function volumeArgs(spec,writable=false) {
  return ['run','--rm',...(writable?['-i']:[]),'--network','none','--user','workthink',
    '--pull=never','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--mount','type=volume,source='+spec.volume+',target=/home/workthink'+(writable?'':',readonly')]
}

async function save(cfg,folder,id,name,args) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key(cfg,id+':'+name),iv)
  const runner=execute(args,false)
  await archiveStream(runner,runner.child.stdout,cipher,createWriteStream(join(folder,name),{flags:'wx',mode:0o600}))
  return {name,iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex')}
}

async function extract(cfg,folder,id,part,args) {
  const decipher=createDecipheriv('aes-256-gcm',key(cfg,id+':'+part.name),Buffer.from(part.iv,'hex'))
  decipher.setAuthTag(Buffer.from(part.tag,'hex'))
  const runner=args?execute(args,true):null
  const out=runner?.child.stdin ?? new Writable({write(chunk,encoding,done){done()}})
  try {
    await archiveStream(runner,createReadStream(join(folder,part.name)),decipher,out)
  } catch(error) {
    if(error instanceof ArchiveTimeout) throw error
    throw Error('备份校验或还原失败，请保留原始数据。')
  }
}

export async function dbOnly(cfg,fn) {
  if(await compose(cfg,['ps','-q','gateway'])) throw Error('请先保存工作并用 platform stop 停止此部署。')
  const wasRunning=await compose(cfg,['ps','-q','db'])
  if (!wasRunning) await compose(cfg,['up','-d','--no-build','--wait','db'],{timeout:120000})
  const db=await compose(cfg,['ps','-q','db'])
  if(!/^[a-f0-9]{64}$/.test(db)) throw Error('无法确认数据库身份。')
  const instance=await inspect('container',db)
  if(instance?.Id!==db||instance.Config.Labels?.['com.docker.compose.project']!==cfg.project||
    instance.Config.Labels['com.docker.compose.service']!=='db') throw Error('无法确认数据库归属。')
  let pool
  try {
    pool=await database(cfg)
    return await fn(pool,db)
  } finally {
    try {await pool?.end()}
    finally {if(!wasRunning) await docker(['stop','--time','10',db])}
  }
}

export function backup(cfg,maintenanceId=null) {
  return withDeploymentLock(cfg,()=>backupLocked(cfg,maintenanceId))
}

async function backupLocked(cfg,maintenanceId) {
  if(maintenanceId!==null && !uuid.test(maintenanceId)) throw Error('维护编号无效。')
  const id=maintenanceId??randomUUID()
  const folder=join(cfg.state,'backups',id)
  const host=new RuntimeHost(cfg)
  const volume=await inspect('volume',cfg.project+'_metadata')
  if (!volume || volume.Labels?.['com.docker.compose.project']!==cfg.project) throw Error('无法核对原数据库，已停止备份。')
  return dbOnly(cfg,async(pool,db)=>{
    const {rows:[state]}=await pool.query('SELECT * FROM scheduler_state')
    if(maintenanceId) {
      const run=await pool.query(`SELECT 1 FROM maintenance_runs WHERE id=$1 AND action='backup' AND phase='copying'`,[maintenanceId])
      if(!run.rowCount||state.maintenance_id!==maintenanceId) throw Error('工作区尚未进入备份维护状态。')
    } else if(state.requested || state.instance || state.maintenance_id) throw Error('请先停止调度器。')
    const {rows}=await pool.query('SELECT * FROM workspaces ORDER BY id')
    const homes=[]
    for (const row of rows) {
      if (['starting','ready','queued'].includes(row.state)) throw Error('备份需要停止所有工作区。')
      if (!row.volume_registered) continue
      const spec=resources(cfg.project,row,cfg.relayBridge)
      await host.volume(row,spec)
      if(await docker(['ps','-q','--filter','volume='+spec.volume])) throw Error('个人卷仍在使用。')
      homes.push(spec)
    }
    await mkdir(folder,{mode:0o700,recursive:true})
    const parts=[await save(cfg,folder,id,'metadata.bin',['exec',db,'pg_dump',...dbArgs,
      '--no-owner','--no-privileges','--lock-wait-timeout=90s','--format=custom',...ephemeral.map(name=>'--exclude-table-data=public.'+name)])]
    for (const spec of homes) {
      parts.push(await save(cfg,folder,id,spec.labels.volume+'.bin',[...volumeArgs(spec),
        '--entrypoint','tar',managedImage,'-czf','-','-C','/home/workthink','.']))
    }
    const manifest={version:1,stack:cfg.stack,id,created:new Date().toISOString(),parts}
    // A partial backup never gets a valid signed manifest.
    await writeFile(join(folder,'manifest.json'),JSON.stringify({manifest,signature:sign(cfg,manifest).toString('hex')}),
      {flag:'wx',mode:0o600})
    return {id,homes:homes.length}
  })
}

export async function backupManifest(cfg,id) {
  if(typeof id!=='string'||!uuid.test(id)) throw Error('备份编号无效。')
  const folder=join(cfg.state,'backups',id)
  const {manifest,signature}=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8'))
  if(typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature,'hex'),sign(cfg,manifest)) ||
      manifest.id!==id || manifest.stack!==cfg.stack || manifest.version!==1 ||
      !Array.isArray(manifest.parts)||manifest.parts[0]?.name!=='metadata.bin') throw Error('备份签名校验失败。')
  for (const [i,part] of manifest.parts.entries()) {
    if (i && (!part.name.endsWith('.bin') || !uuid.test(part.name.slice(0,-4)))) throw Error('备份卷标识无效。')
  }
  return manifest
}

export class InvalidBackup extends Error {}

export async function verifyBackup(cfg,id) {
  try {
    const manifest=await backupManifest(cfg,id)
    const folder=join(cfg.state,'backups',id)
    for (const part of manifest.parts) {
      // Verify authentication before even creating a destination database.
      await extract(cfg,folder,id,part)
    }
    return manifest.parts
  } catch(error) {
    if(error instanceof ArchiveTimeout) throw error
    throw new InvalidBackup('备份校验失败，请保留原始数据。')
  }
}

export async function checkRestoreTarget(cfg,stack,port) {
  if(typeof stack!=='string'||!/^[a-z][a-z0-9-]{0,20}$/.test(stack) || cfg.stack===stack ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/.test(stack)||existsSync(join(root,'.local','platform',stack)) ||
      !Number.isInteger(Number(port))||Number(port)<1024||Number(port)>65535||[cfg.port,3080].includes(Number(port)))
    throw Error('恢复必须使用新部署名和不同的空闲端口。')
  const probe=createServer()
  await new Promise((resolve,reject)=>{
    probe.once('error',()=>reject(Error('目标端口不可用，请选择新的空闲端口。')))
    probe.listen({host:'127.0.0.1',port:Number(port),exclusive:true},()=>probe.close(resolve))
  })
  const project='wt-'+stack
  if (await inspect('volume',project+'_metadata') || await inspect('network',project+'_default') ||
      await docker(['ps','-aq','--filter','label=com.docker.compose.project='+project]) ||
      await docker(['volume','ls','-q','--filter','label=io.workthink.project='+project]))
    throw Error('目标部署已存在，拒绝覆盖。')
  return project
}

export async function restore(cfg,id,stack,port) {
  const project=await checkRestoreTarget(cfg,stack,port)
  return withDeploymentLock({project},()=>restoreLocked(cfg,id,stack,port,project))
}

async function restoreLocked(cfg,id,stack,port,project) {
  const parts=await verifyBackup(cfg,id)
  const folder=join(cfg.state,'backups',id)
  // Reserve the name atomically, even when operators restore different
  // sources to the same target at once. A failed clone stays quarantined.
  const state=join(root,'.local','platform',stack)
  await mkdir(state,{mode:0o700})
  const marker=join(state,'restore-in-progress')
  await writeFile(marker,id,{flag:'wx',mode:0o600})
  const target=deployment({WORKTHINK_STACK:stack,WORKTHINK_PLATFORM_PORT:port,
    ...(cfg.relayBridge ? {WORKTHINK_RELAY_BRIDGE:cfg.relayBridge} : {})},true)
  await dbOnly(target,async(pool,db)=>{
    await extract(cfg,folder,id,parts[0],['exec','-i',db,'pg_restore',...dbArgs,
      '--no-owner','--no-privileges','--single-transaction','--exit-on-error'])
    await migrate(pool,target)
    // Keep local resources and group memberships. Any upstream service
    // requires new credentials before the independent deployment can use it.
    await pool.query('DELETE FROM model_secrets')
    await pool.query('DELETE FROM mcp_connections')
    await pool.query("UPDATE model_providers SET enabled=false,header_names='{}'")
    await pool.query("UPDATE mcp_services SET enabled=false,checked_at=NULL,status='unconfigured'")
    await pool.query('UPDATE backup_schedule SET enabled=false,next_at=NULL')
    const host=new RuntimeHost(target)
    const {rows}=await pool.query('SELECT * FROM workspaces WHERE volume_registered')
    if(rows.length!==parts.length-1) throw Error('工作区数量不符。')
    for (const row of rows) {
      const part=parts.find(p=>p.name===row.volume_id+'.bin')
      const spec=resources(project,row,target.relayBridge)
      if (!part || await inspect('volume',spec.volume)) throw Error('无法核对待恢复数据卷。')
      const {login,setup}=rewrapLogin(cfg,target,row)
      await pool.query('UPDATE workspaces SET dsh_login=$2,dsh_setup=$3 WHERE id=$1',[row.id,login,setup])
      await host.volume({...row,volume_registered:false,provisioned:false},spec,async()=>{})
      await extract(cfg,folder,id,part,[...volumeArgs(spec,true),'--entrypoint','tar',managedImage,
        '-xzf','-','--no-same-owner','-C','/home/workthink'])
      // Copied credential stores may contain a capability to the source
      // relay. Remove it while offline, before exposing the restored home.
      if (row.provisioned) {
        const script=await readFile(new URL('./model-profile.mjs',import.meta.url),'utf8')
        await docker([...volumeArgs(spec,true),'-e','WORKTHINK_MANAGED=1','--entrypoint','/usr/local/bin/node',
          managedImage,'--input-type=module','-e',script],{input:'{"access":null,"port":null,"restore":true}'})
      }
    }
    await pool.query(`UPDATE workspaces SET state=CASE WHEN volume_registered THEN 'stopped' ELSE 'new' END,
      failure=NULL,container_id=NULL,address=NULL,started_at=NULL,lease_until=NULL,pending_at=NULL,
      pulse_at=NULL,sleep_until=NULL,automation_at=NULL,automation_key=NULL,last_wake_key=NULL,
      runtime_busy=true,generation=generation+1`)
    await event(pool,null,'restored')
  })
  const {unlink}=await import('node:fs/promises')
  await unlink(marker)
  return target
}
