// Install the unextended Phase 3 schema first. Test both in-place migration
// and a new deployment created from a backup taken before the migration.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { withLab } from './platform-lab.mjs'
import { compose,database,migrate } from '../../apps/scheduler/src/deployment.mjs'
import { backup,verifyBackup } from '../../apps/scheduler/src/recovery.mjs'
import { digest,hashPassword,token } from '../../apps/platform/src/shared.mjs'
import { login,session } from '../../apps/platform/src/store.mjs'
import { manageGroups } from '../../apps/admin/src/groups.mjs'
import { dataCatalog,setDataAccess } from '../../apps/admin/src/data.mjs'
import { report } from '../../apps/admin/src/reports.mjs'
import { setModelScope } from '../../apps/scheduler/src/usage.mjs'
import { publications } from '../../apps/admin/src/publications.mjs'

const previous=await readFile(new URL('../../apps/platform/src/schema.sql',import.meta.url),'utf8')
const password=token(),originalSession=token()
let archive,owner
async function beforeUp(cfg){
  assert.match(cfg.stack,/^qa[a-f0-9]{18}$/)
  await compose(cfg,['up','-d','--no-build','--wait','db'])
  const pool=await database(cfg)
  try {
    assert.match(cfg.dbWeb,/^[0-9a-f]{64}$/)
    await pool.query("CREATE ROLE wt_web LOGIN PASSWORD '"+cfg.dbWeb+"'")
    // Reconstruct the pre-upgrade policy and metering columns.
    await pool.query(previous.replace('paused boolean NOT NULL DEFAULT false','monthly_fen integer'))
    await pool.query(`ALTER TABLE model_usage ADD COLUMN peak boolean NOT NULL,
      ADD COLUMN estimate bigint NOT NULL DEFAULT 0, ADD COLUMN reserved bigint NOT NULL DEFAULT 0`)
    assert.equal((await pool.query("SELECT to_regclass('resource_grants') AS grants")).rows[0].grants,null)
    const user=await pool.query(`INSERT INTO employees(login,password_hash)
      VALUES ('previous-user',$1) RETURNING id`,[await hashPassword(password)])
    owner=user.rows[0].id
    await pool.query("INSERT INTO model_policy(owner_id,monthly_fen,models) VALUES($1,500,'flash')",[owner])
    await pool.query(`WITH paused_user AS (
      INSERT INTO employees(login,password_hash) VALUES('prior-pause','disabled-test') RETURNING id
    ) INSERT INTO model_policy(owner_id,monthly_fen) SELECT id,0 FROM paused_user`)
    await pool.query('INSERT INTO workspaces(owner_id) VALUES($1)',[owner])
    await pool.query('INSERT INTO login_sessions(owner_id,token_hash) VALUES($1,$2)',[owner,digest(originalSession)])
    await pool.query(`INSERT INTO employee_departments(owner_id,department) VALUES($1,'既有业务部')`,[owner])
    await pool.query(`INSERT INTO personal_skills(owner_id,name,revision) VALUES($1,'my-old',2)`,[owner])
    await pool.query(`INSERT INTO skill_versions(owner_id,name,revision,title,description,content) VALUES
      ($1,'my-old',1,'原发布','生成月报','已发布的旧版'),($1,'my-old',2,'私有草稿','生成月报','尚未发布')`,[owner])
    await pool.query(`INSERT INTO skill_reviews(owner_id,name,revision,state,shared_name,department,audience)
      VALUES($1,'my-old',1,'approved','team-old','既有业务部',ARRAY[]::uuid[])`,[owner])
    await pool.query(`INSERT INTO data_views(name,title,description,fields,records,digest)
      VALUES('legacy','历史月报','合成数据',ARRAY['金额'],'[[34]]',repeat('a',64))`)
    await pool.query("INSERT INTO data_grants(owner_id,name,revision) VALUES($1,'legacy',1)",[owner])
    await pool.query(`INSERT INTO model_usage(owner_id,workspace_id,generation,model,outcome,peak,estimate,input_tokens,output_tokens)
      SELECT owner_id,id,0,'deepseek-flash','success',false,1900,11,2 FROM workspaces`)
    await pool.query("INSERT INTO activity(kind,owner_id) VALUES('model_granted',$1)",[owner])
    await pool.query("INSERT INTO invitations(login,token_hash,expires_at) VALUES('not-activated',$1,now()+interval '1 hour')",[digest(token())])
  } finally {await pool.end()}
  archive=(await backup(cfg)).id
  await verifyBackup(cfg,archive)
}

async function verify({cfg,pool},restored) {
  await migrate(pool,cfg)
  const initial=await session(pool,originalSession)
  if(restored)assert.equal(initial,null)
  else assert.equal(initial.owner_id,owner)
  assert.equal((await pool.query('SELECT * FROM invitations')).rowCount,restored?0:1)
  const user=await session(pool,await login(pool,'previous-user',password))
  assert.equal(user.owner_id,owner)
  const [review]=await publications(pool)
  assert.equal(review.title,'原发布')
  assert.equal(review.revision,1)
  assert.equal(review.enabledCount,1)
  assert.match(review.scopeLabel,/既有业务部/)
  const usage=await report(pool,{type:'usage',provider:'builtin'})
  assert(!('pricing' in usage.rows[0]||'estimate' in usage.summary))
  const policies=async()=> (await pool.query('SELECT e.login,p.models,p.paused FROM model_policy p JOIN employees e ON e.id=p.owner_id ORDER BY e.login')).rows
  assert.deepEqual(await policies(),[
    {login:'previous-user',models:'flash',paused:false},{login:'prior-pause',models:'all',paused:true}])
  await setModelScope(pool,'prior-pause','all',false)
  await migrate(pool,cfg)
  assert((await policies()).every(r=>!r.paused))
  assert.equal(usage.rows[0].provider,'DeepSeek')
  assert.equal((await pool.query("SELECT estimate FROM model_usage WHERE owner_id=$1",[owner])).rows[0].estimate,'1900')
  await pool.query(`INSERT INTO model_usage(owner_id,workspace_id,generation,model,outcome)
    SELECT owner_id,id,0,'deepseek-flash','pending' FROM workspaces`)
  const fresh=(await pool.query("SELECT estimate,reserved,peak FROM model_usage WHERE outcome='pending'")).rows[0]
  assert.deepEqual(fresh,{estimate:null,reserved:null,peak:null})
  assert.equal(usage.summary.tokens,'13')
  const activity=await report(pool,{type:'audit',kind:'model_granted'})
  assert.equal(activity.rows[0].actor,'admin')
  assert.equal((await pool.query('SELECT enabled FROM backup_schedule')).rows[0].enabled,false)
  const [table]=await dataCatalog(pool)
  assert.deepEqual(table.readers,['previous-user'])
  assert.deepEqual(table.inherited,[])
  const plan={action:'assign',scope:{kind:'department',id:'既有业务部'},enabled:true,
    resources:[{kind:'data',resource:'legacy',revision:1}]}
  const {proof}=await manageGroups(cfg,pool,plan)
  await manageGroups(cfg,pool,{...plan,proof})
  await setDataAccess(pool,{name:'legacy',login:'previous-user',revision:1,enabled:false})
  await migrate(pool,cfg)
  const [current]=await dataCatalog(pool)
  assert.deepEqual(current.readers,[])
  assert.deepEqual(current.inherited,[{login:'previous-user',source:'部门 · 既有业务部'}])
  assert.equal((await pool.query('SELECT * FROM effective_grants')).rowCount,2)
  console.log(restored?'Restored pre-migration backup':'Migrated pre-existing database',
    'with stable login identity, historical tokens, skill revision, group-independent table grant and audit')
}

await withLab(async lab=>{
  await verify(lab,false)
  await withLab(target=>verify(target,true),{recoverFrom:{cfg:lab.cfg,id:archive}})
  assert.equal((await session(lab.pool,originalSession)).owner_id,owner)
},{beforeUp})
