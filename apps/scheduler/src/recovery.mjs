import { spawn } from 'node:child_process'
import { createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID,timingSafeEqual } from 'node:crypto'
import { createReadStream,createWriteStream,existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { compose,database,deployment,docker,managedImage,migrate,root } from './deployment.mjs'
import { inspect,resources,RuntimeHost } from './docker.mjs'
import { event } from '../../platform/src/shared.mjs'

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const key=(cfg,label)=>createHmac('sha256',cfg.adminKey).update('backup:'+label).digest()
const sign=(cfg,manifest)=>createHmac('sha256',key(cfg,'manifest')).update(JSON.stringify(manifest)).digest()
const dbArgs=['-U','wt_owner','-d','workthink']
const ephemeral=['scheduler_state','login_sessions','handoffs','invitations','transfers','admin_tickets']

function execute(args,write) {
  const child=spawn('docker',args,{cwd:root,windowsHide:true,stdio:write?['pipe','ignore','ignore']:['ignore','pipe','ignore']})
  const exit=new Promise((resolve,reject)=>{
    child.once('error',()=>reject(Error('Docker 无法启动。')))
    child.once('close',code=>code===0?resolve():reject(Error('备份或恢复数据流失败。')))
  })
  return {exit,child}
}

function volumeArgs(spec,writable=false) {
  return ['run','--rm',...(writable?['-i']:[]),'--network','none','--user','workthink',
    '--pull=never','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--mount','type=volume,source='+spec.volume+',target=/home/workthink'+(writable?'':',readonly')]
}

async function save(cfg,folder,id,name,args) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key(cfg,id+':'+name),iv)
  const {child,exit}=execute(args,false)
  try {
    await Promise.all([exit,pipeline(child.stdout,cipher,createWriteStream(join(folder,name),{flags:'wx',mode:0o600}))])
    return {name,iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex')}
  } catch(error) {child.kill();throw error}
}

async function extract(cfg,folder,id,part,args) {
  const decipher=createDecipheriv('aes-256-gcm',key(cfg,id+':'+part.name),Buffer.from(part.iv,'hex'))
  decipher.setAuthTag(Buffer.from(part.tag,'hex'))
  const runner=args?execute(args,true):null
  const out=runner?.child.stdin ?? new Writable({write(chunk,encoding,done){done()}})
  try {
    await Promise.all([runner?.exit,pipeline(createReadStream(join(folder,part.name)),decipher,out)])
  } catch {
    runner?.child.kill()
    throw Error('备份校验或还原失败，请保留原始数据。')
  }
}

async function dbOnly(cfg,fn) {
  if(await compose(cfg,['ps','-q','gateway'])) throw Error('请先保存工作并用 platform stop 停止此部署。')
  const wasRunning=await compose(cfg,['ps','-q','db'])
  if (!wasRunning) await compose(cfg,['up','-d','--no-build','--wait','db'],{timeout:120000})
  const pool=await database(cfg)
  try {
    const db=await compose(cfg,['ps','-q','db'])
    if (!/^[a-f0-9]{64}$/.test(db)) throw Error('无法确认数据库身份。')
    return await fn(pool,db)
  } finally {
    await pool.end()
    if (!wasRunning) await compose(cfg,['stop','db'])
  }
}

export async function backup(cfg) {
  const id=randomUUID()
  const folder=join(cfg.state,'backups',id)
  const host=new RuntimeHost(cfg)
  const volume=await inspect('volume',cfg.project+'_metadata')
  if (!volume || volume.Labels?.['com.docker.compose.project']!==cfg.project) throw Error('无法核对原数据库，已停止备份。')
  return dbOnly(cfg,async(pool,db)=>{
    const {rows:[state]}=await pool.query('SELECT requested,instance FROM scheduler_state')
    if(state.requested || state.instance) throw Error('请先停止调度器。')
    const {rows}=await pool.query('SELECT * FROM workspaces ORDER BY id')
    const homes=[]
    for (const row of rows) {
      if (['starting','ready','queued'].includes(row.state)) throw Error('备份需要停止所有工作区。')
      if (!row.volume_registered) continue
      const spec=resources(cfg.project,row)
      await host.volume(row,spec)
      if(await docker(['ps','-q','--filter','volume='+spec.volume])) throw Error('个人卷仍在使用。')
      homes.push(spec)
    }
    await mkdir(folder,{mode:0o700,recursive:true})
    const parts=[await save(cfg,folder,id,'metadata.bin',['exec',db,'pg_dump',...dbArgs,
      '--no-owner','--no-privileges','--format=custom',...ephemeral.map(name=>'--exclude-table-data=public.'+name)])]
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

export async function verifyBackup(cfg,id) {
  if(!uuid.test(id)) throw Error('备份编号无效。')
  const folder=join(cfg.state,'backups',id)
  const {manifest,signature}=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8'))
  if(!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature,'hex'),sign(cfg,manifest)) ||
      manifest.id!==id || manifest.stack!==cfg.stack || manifest.version!==1 ||
      manifest.parts[0]?.name!=='metadata.bin') throw Error('备份签名校验失败。')
  for (const [i,part] of manifest.parts.entries()) {
    if (i && (!part.name.endsWith('.bin') || !uuid.test(part.name.slice(0,-4)))) throw Error('备份卷标识无效。')
    // Verify authentication before even creating a destination database.
    await extract(cfg,folder,id,part)
  }
  return manifest.parts
}

export async function restore(cfg,id,stack,port) {
  if (!/^[a-z][a-z0-9-]{0,20}$/.test(stack??'') || !stack || cfg.stack===stack ||
      existsSync(join(root,'.local','platform',stack)) || Number(port)===cfg.port || !Number(port))
    throw Error('恢复必须使用新部署名和不同的空闲端口。')
  const project='wt-'+stack
  if (await inspect('volume',project+'_metadata') || await inspect('network',project+'_default') ||
      await docker(['ps','-aq','--filter','label=com.docker.compose.project='+project]) ||
      await docker(['volume','ls','-q','--filter','label=io.workthink.project='+project]))
    throw Error('目标部署已存在，拒绝覆盖。')
  const parts=await verifyBackup(cfg,id)
  const folder=join(cfg.state,'backups',id)
  const target=deployment({WORKTHINK_STACK:stack,WORKTHINK_PLATFORM_PORT:port},true)
  const marker=join(target.state,'restore-in-progress')
  await writeFile(marker,id,{flag:'wx',mode:0o600})
  // Existing internal DSH accounts use the original deployment's derivation
  // keys. Database credentials, login sessions and provider grants stay new.
  target.userKey=cfg.userKey
  target.adminKey=cfg.adminKey
  await writeFile(join(target.state,'deployment.json'),JSON.stringify({port:target.port,dbOwner:target.dbOwner,
    dbWeb:target.dbWeb,userKey:target.userKey,adminKey:target.adminKey}),{mode:0o600})
  await dbOnly(target,async(pool,db)=>{
    await extract(cfg,folder,id,parts[0],['exec','-i',db,'pg_restore',...dbArgs,
      '--no-owner','--no-privileges','--single-transaction','--exit-on-error'])
    await migrate(pool,target)
    const host=new RuntimeHost(target)
    const {rows}=await pool.query('SELECT * FROM workspaces WHERE volume_registered')
    if(rows.length!==parts.length-1) throw Error('工作区数量不符。')
    for (const row of rows) {
      const part=parts.find(p=>p.name===row.volume_id+'.bin')
      const spec=resources(project,row)
      if (!part || await inspect('volume',spec.volume)) throw Error('无法核对待恢复数据卷。')
      await host.volume({...row,volume_registered:false,provisioned:false},spec,async()=>{})
      await extract(cfg,folder,id,part,[...volumeArgs(spec,true),'--entrypoint','tar',managedImage,
        '-xzf','-','--no-same-owner','-C','/home/workthink'])
      // Copied credential stores may contain a capability to the source
      // relay. Remove it while offline, before exposing the restored home.
      if (row.provisioned) {
        const script=await readFile(new URL('./model-profile.mjs',import.meta.url),'utf8')
        await docker([...volumeArgs(spec,true),'-e','WORKTHINK_MANAGED=1','--entrypoint','/usr/local/bin/node',
          managedImage,'--input-type=module','-e',script],{input:'{"access":null,"port":null}'})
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
