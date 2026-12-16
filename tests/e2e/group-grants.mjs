// Exercise the real schema and both PostgreSQL roles in a new QA database.
// No gateway, personal home, real provider or business endpoint is involved.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { compose,database,docker,migrate } from '../../apps/scheduler/src/deployment.mjs'
import { inspect } from '../../apps/scheduler/src/docker.mjs'
import { groupOptions,manageGroups,renameGrantDepartment } from '../../apps/admin/src/groups.mjs'
import { managePeople } from '../../apps/admin/src/accounts.mjs'
import { modifySkill,library,agentSkills } from '../../apps/platform/src/skills.mjs'
import { setDepartment,publications,review } from '../../apps/admin/src/publications.mjs'
import { setDataAccess } from '../../apps/admin/src/data.mjs'
import { availableData,readData } from '../../mcp/database/views.mjs'
import { availableMcp } from '../../mcp/gateway/catalog.mjs'

const secret=()=>randomBytes(32).toString('hex')
const project='wt-qa'+randomBytes(9).toString('hex')
const cfg={project,port:40319,dbOwner:secret(),dbWeb:secret(),userKey:secret(),adminKey:secret()}
assert.equal(await docker(['ps','-aq','--filter','label=com.docker.compose.project='+project]),'')
assert.equal(await inspect('volume',project+'_metadata'),null)
assert.equal(await inspect('network',project+'_default'),null)
try {
  await compose(cfg,['up','--wait','-d','--no-build','db'])
  const pool=await database(cfg)
  try {
    await migrate(pool,cfg)
    await verify(pool)
  } finally {await pool.end()}
} finally {
  await compose(cfg,['down','--volumes','--timeout','8'])
}

// Hold a real PostgreSQL lock. Only commit the competing change once the
// other transaction is waiting on it; a fixed delay would race the client.
async function expectConflict(pool,lock,attempt,change) {
  const db=await pool.connect()
  let pending,committed=false
  try {
    await db.query('BEGIN')
    await lock(db)
    pending=attempt().then(()=>null,error=>error)
    const deadline=Date.now()+5000
    while(!(await db.query(`SELECT 1 FROM pg_locks WHERE NOT granted
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) LIMIT 1`)).rowCount) {
      assert(Date.now()<deadline,'The competing transaction never waited on the expected lock')
      await delay(20)
    }
    await change(db)
    await db.query('COMMIT')
    committed=true
    assert.equal((await pending)?.status,409,'A stale decision must not commit after waiting')
  } finally {
    if(!committed) await db.query('ROLLBACK')
    db.release()
    await pending
  }
}

async function verify(pool) {
  const {rows:employees}=await pool.query(`WITH users AS (
      INSERT INTO employees(login,password_hash) VALUES ('a','dummy'),('b','dummy'),('c','dummy') RETURNING *
    ), spaces AS (
      INSERT INTO workspaces(owner_id,state,volume_registered,provisioned,container_id,address,generation)
        SELECT id,'ready',true,true,'synthetic','192.0.2.23',1 FROM users RETURNING *
    ) SELECT w.*,e.login FROM spaces w JOIN users e ON e.id=w.owner_id ORDER BY login`)
  const [a,b,c]=employees
  const api=body=>manageGroups(cfg,pool,body)
  const commit=async body=>{
    const {proof}=await api(body)
    return api({...body,proof})
  }
  const access=(scope,resources,enabled=true)=>({action:'assign',scope,resources,enabled})
  const team=id=>({kind:'group',id})
  const personal=id=>({kind:'person',id})
  const all={kind:'all'}
  const department=id=>({kind:'department',id})
  const unit=async department=>{
    const {rows:[row]}=await pool.query('SELECT grant_identity FROM departments WHERE name=$1',[department])
    return {department,departmentIdentity:row.grant_identity}
  }
  const groups=async()=>(await api({action:'list'})).groups
  const active=async owner=>(await api({action:'person',login:owner.login})).grants
  const web=new pg.Pool({host:pool.options.host,port:pool.options.port,database:'workthink',user:'wt_web',password:cfg.dbWeb})
  try {
    await assert.rejects(web.query("INSERT INTO user_groups(name) VALUES('invalid')"),{code:'42501'})
    await assert.rejects(web.query("DELETE FROM resource_grants"),{code:'42501'})
    const names=async user=>(await library(web,user)).skills.filter(s=>s.source==='team').map(s=>s.name).sort()
    const open=async user=>(await agentSkills(web,user)).skills.map(s=>s.name)
    const submit=async(name,revision=0)=>{
      await modifySkill(pool,a,{action:'save',name,revision,title:'测试',description:'验证',content:'只给被授予此版本的员工'})
      await modifySkill(pool,a,{action:'share',name,revision:revision+1})
      return (await publications(pool)).find(entry=>entry.name===name && entry.state==='pending').id
    }
    const data={kind:'data',resource:'sales',revision:1}
    const mcp={kind:'mcp',resource:'sample/read',revision:1}
    const table=user=>readData(web,user,data.resource,data.revision)
    const person=user=>({login:user.login,name:'sales',revision:1})
    await pool.query(`INSERT INTO data_views(name,title,description,fields,records,digest)
      VALUES('sales','销售表','合成数据',ARRAY['金额'],'[[120]]',repeat('a',64));
      INSERT INTO mcp_services(id,title,status) VALUES('sample','测试','connected');
      INSERT INTO mcp_connections(id,config) VALUES('sample','offline');
      INSERT INTO mcp_tools(service_id,name,alias,description,input_schema)
        VALUES('sample','read','x-sample','合成测试','{}')`)
    await setDepartment(pool,{login:a.login,previous:null,department:'部门甲'})
    await setDepartment(pool,{login:b.login,previous:null,department:'部门乙'})
    const first=await unit('部门甲'),original=await unit('部门乙')
    // Someone else created this typed name while the dialog was open.
    await assert.rejects(setDepartment(pool,{login:'c',previous:null,department:'部门乙'}),{status:409})

    // Simulate existing phase-three approvals, migrate twice, then verify
    // that disabling the final source survives a subsequent migration.
    for(const [name,audience,dept] of [['my-old',[a.owner_id],null],['my-every',null,null],['my-unit',[],'部门乙']]) {
      const id=await submit(name)
      await pool.query(`UPDATE skill_reviews SET state='approved',audience=$2::uuid[],department=$3,
        shared_name='team-'||substr(name,4) WHERE id=$1`,[id,audience,dept])
    }
    await setDataAccess(pool,{...person(a),enabled:true})
    await migrate(pool,cfg)
    await migrate(pool,cfg)
    assert.deepEqual(await names(a),['team-every','team-old'])
    assert.deepEqual(await names(b),['team-every','team-unit'])
    assert.deepEqual(await names(c),['team-every'])
    assert(await table(a))
    const migrated=await publications(pool)
    assert.equal(migrated.find(entry=>entry.name==='my-unit').enabledCount,1)
    const one=migrated.find(entry=>entry.name==='my-old')
    await commit(access(personal('a'),[{kind:'skill',resource:one.id,revision:1}],false))
    await migrate(pool,cfg)
    assert.deepEqual(await names(a),['team-every'])
    assert.deepEqual((await pool.query('SELECT audience FROM skill_reviews WHERE id=$1',[one.id])).rows[0].audience,[])
    for(const published of migrated) await review(pool,{id:published.id,decision:'revoke'})
    assert.deepEqual(await names(a),[])
    await setDataAccess(pool,{...person(a),enabled:false})
    console.log('Existing direct, department and all-employee scopes survived migration. Removed grants stayed removed.')

    const delayed=await submit('my-delayed')
    const retiring=await submit('my-retiring')
    await review(pool,{id:retiring,decision:'approve',audience:'all'})
    await expectConflict(pool,
      db=>db.query('SELECT id FROM skill_reviews WHERE id=$1 FOR UPDATE',[delayed]),
      ()=>review(pool,{id:delayed,decision:'approve',audience:'all'}),
      db=>db.query("UPDATE employees SET enabled=false WHERE login='a'"))
    assert.equal((await publications(pool)).find(entry=>entry.id===delayed).state,'pending')
    assert(!(await api({action:'list'})).catalog.some(item=>item.resource===delayed))
    await review(pool,{id:delayed,decision:'reject'})
    await review(pool,{id:retiring,decision:'revoke'})
    assert.deepEqual(await names(b),[])
    await pool.query("UPDATE employees SET enabled=true WHERE login='a'")
    console.log('A submitter disabled during a review lock wait could not publish. Rejection and withdrawal remained available.')

    const create={action:'save',name:'销售组',members:['a']}
    const proposal=await api(create)
    assert.deepEqual(await groups(),[])
    await assert.rejects(api({...create,members:['c'],proof:proposal.proof}),{status:409})
    const {id}=await api({...create,proof:proposal.proof})
    const [option]=await groupOptions(pool)
    assert.equal(option.count,1)
    assert.deepEqual(option.members,['a'])
    const add={...create,id,revision:1,members:['a','b']}
    const beforeApproval=await api(add)
    const competing=await pool.connect()
    try {
      await competing.query('BEGIN')
      await competing.query("UPDATE employee_departments SET department='调整中' WHERE owner_id=$1",[b.owner_id])
      await assert.rejects(api({...add,proof:beforeApproval.proof}),{status:409})
      assert.deepEqual((await groups())[0].members,['a'])
    } finally {
      await competing.query('ROLLBACK')
      competing.release()
    }
    const direct=await submit('my-target')
    await review(pool,{id:direct,decision:'approve',audience:['b']})
    const event=await pool.query(`SELECT source FROM activity WHERE owner_id=$1 AND kind='resource_granted'
      AND resource=$2 AND actor='admin' AND outcome='success'`,[b.owner_id,'skill/'+direct+'@1'])
    assert.equal(event.rows[0]?.source,'个人直授')
    await review(pool,{id:direct,decision:'revoke'})
    const request=await submit('my-sales')
    await assert.rejects(review(pool,{id:request,decision:'approve',audience:{groupId:id,groupRevision:999}}),{status:409})
    const other=await commit({...create,name:'临时组',members:['b']})
    const [oldList]=await groupOptions(pool,other.id)
    await pool.query("UPDATE employees SET enabled=false WHERE login='b'")
    await assert.rejects(review(pool,{id:request,decision:'approve',audience:{groupId:other.id,groupRevision:1,groupProof:oldList.proof}}),{status:409})
    await pool.query("UPDATE employees SET enabled=true WHERE login='b'")
    await commit({action:'dissolve',id:other.id,revision:1})
    await review(pool,{id:request,decision:'approve',audience:{groupId:id,groupRevision:1,groupProof:option.proof}})
    const skill={kind:'skill',resource:request,revision:1}
    assert.deepEqual(await names(a),['team-sales'])
    assert.deepEqual(await names(b),[])
    assert.deepEqual(await availableData(web,a),[])
    assert.deepEqual(await availableMcp(web,a),[])
    await assert.rejects(api({...add,proof:beforeApproval.proof}),{status:409})
    await assert.rejects(api(access(team(id),[data,{...mcp,revision:3}])),{status:409})
    assert.deepEqual(await availableData(web,a),[])
    await commit(access(team(id),[data,mcp]))
    const preview=await api(add)
    assert(preview.impacts.length===3 && preview.impacts.every(item=>item.gain.join()==='b'))
    await api({...add,proof:preview.proof})
    await assert.rejects(api({...add,proof:preview.proof}),{status:409})
    for(const user of [a,b]) {
      assert((await open(user)).includes('team-sales'))
      assert.equal((await table(user)).records[0][0],120)
      assert.deepEqual((await agentSkills(web,user)).data,['sales@1','x-sample@1'])
    }
    assert.deepEqual(await names(c),[])
    assert.deepEqual((await agentSkills(web,c)).data,[])
    assert(!await table(c))
    assert.deepEqual((await agentSkills(web,{...a,generation:0})).data,[])
    assert.deepEqual((await agentSkills(web,{...a,generation:0})).skills,[])
    await assert.rejects(agentSkills(web,{...a,id:b.id},'team-sales'),{status:404})
    assert(!await table({...a,owner_id:b.owner_id}))
    console.log('A group skill does not grant its data. Cross-department membership added three resources to one home.')

    const project=await commit({...create,name:'项目组'})
    await commit(access(team(project.id),[skill,data,mcp]))
    assert.equal((await active(a)).length,6)
    assert.equal((await availableData(web,a)).length,1)
    assert.equal((await availableMcp(web,a)).length,1)
    assert.deepEqual(await names(a),['team-sales'])
    const remove={...add,members:['b'],revision:2}
    const retained=await api(remove)
    assert(retained.impacts.every(row=>row.keep[0].sources.join().includes('项目组')))
    await commit(remove)
    assert((await active(a)).every(row=>row.scope_id===project.id))
    await commit(access(department('部门甲'),[data]))
    await commit(access(personal('a'),[data]))
    await setDepartment(pool,{login:'a',previous:'部门甲',previousIdentity:first.departmentIdentity,...original})
    assert.equal((await active(a)).filter(item=>item.kind==='data').length,2)
    await commit(access(personal('a'),[data],false))
    assert(await table(a))
    await pool.query('UPDATE employees SET enabled=false WHERE login=$1',['a'])
    assert(!await table(a))
    assert.deepEqual(await availableMcp(web,a),[])
    assert.deepEqual(await names(a),[])
    await pool.query("UPDATE employees SET enabled=true WHERE login='a'; UPDATE mcp_services SET enabled=false")
    assert.deepEqual(await availableMcp(web,a),[])
    assert(await table(a))
    await pool.query('UPDATE mcp_services SET enabled=true')
    await commit({...create,id:project.id,revision:1,name:'跨部门项目'})
    assert((await active(a)).every(row=>row.source.includes('跨部门项目')))
    const dissolve={action:'dissolve',id:project.id,revision:2}
    assert((await api(dissolve)).impacts.every(row=>row.lose.join()==='a'))
    await commit(dissolve)
    assert(!await table(a))
    assert(await table(b))
    assert.deepEqual(await names(a),[])
    const replacement=await commit({...create,name:'跨部门项目'})
    assert.notEqual(replacement.id,project.id)
    assert.deepEqual(await active(a),[])
    console.log('Removing a source retained only independent grants. Disabled subjects, disabled tools and same-name replacements were isolated.')

    const departmental=await submit('my-dept')
    await assert.rejects(review(pool,{id:departmental,decision:'approve',audience:{department:'部门乙'}}),{status:409})
    await review(pool,{id:departmental,decision:'approve',audience:original})
    // Verify the compatibility columns used by a rollback to the old gateway.
    const legacy=async(user,publication)=>(await web.query(`SELECT 1 FROM skill_reviews r
      LEFT JOIN employee_departments d ON d.owner_id=$1 WHERE r.id=$2 AND r.state='approved'
      AND (r.audience IS NULL OR $1=ANY(r.audience) OR r.department=d.department)`,
      [user.owner_id,publication])).rowCount
    assert.equal(await legacy(b,request),0)
    assert.equal(await legacy(a,departmental),1)
    await commit(access(department('部门乙'),[data]))
    await expectConflict(pool,
      db=>db.query('LOCK TABLE departments,employee_departments,invitations,resource_grants IN SHARE ROW EXCLUSIVE MODE'),
      ()=>setDepartment(pool,{login:'a',previous:'部门乙',previousIdentity:original.departmentIdentity,...first}),
      async db=>{
        await renameGrantDepartment(db,'部门乙','改名部门')
        await db.query("UPDATE departments SET name='改名部门' WHERE name='部门乙'")
        await db.query("UPDATE employee_departments SET department='改名部门' WHERE department='部门乙'")
      })
    assert.equal((await active(a)).find(row=>row.kind==='data').scope_id,'改名部门')
    assert.equal(await legacy(a,departmental),1)
    assert.deepEqual(await names(a),['team-dept'])
    await assert.rejects(setDepartment(pool,{login:'c',previous:null,...original}),{status:409})
    assert.equal((await pool.query("SELECT 1 FROM departments WHERE name='部门乙'")).rowCount,0)
    await setDepartment(pool,{login:'c',previous:null,department:'部门乙'})
    assert.equal(await legacy(c,departmental),0)
    assert.deepEqual(await names(c),[])
    assert(!await table(c))
    const plan=access(department('改名部门'),[mcp])
    const signed=await api(plan)
    const oldUnit=await unit('改名部门')
    assert.equal(oldUnit.departmentIdentity,original.departmentIdentity)
    const waiting=await submit('my-replacement')
    const drop={action:'department',previous:'改名部门',name:''}
    const decision=await managePeople(cfg,pool,drop)
    await managePeople(cfg,pool,{...drop,proof:decision.proof})
    await setDepartment(pool,{login:'a',previous:null,department:'改名部门'})
    const fresh=await unit('改名部门')
    await setDepartment(pool,{login:'b',previous:null,...fresh})
    await migrate(pool,cfg)
    await assert.rejects(api({...plan,proof:signed.proof}),{status:409})
    assert.notEqual(fresh.departmentIdentity,oldUnit.departmentIdentity)
    await assert.rejects(review(pool,{id:waiting,decision:'approve',audience:oldUnit}),{status:409})
    for(const user of [a,b,c]) {
      assert.equal(await legacy(user,departmental),0)
      assert(!(await names(user)).includes('team-dept'))
      assert(!(await names(user)).includes('team-replacement'))
    }
    await review(pool,{id:waiting,decision:'approve',audience:fresh})
    // A stale source cannot remove a membership in the replacement. A
    // stale target cannot grant that replacement's newly published skill.
    await assert.rejects(setDepartment(pool,{login:'a',previous:oldUnit.department,
      previousIdentity:oldUnit.departmentIdentity,department:''}),{status:409})
    const prior=await unit('部门乙')
    await assert.rejects(setDepartment(pool,{login:'c',previous:prior.department,
      previousIdentity:prior.departmentIdentity,...oldUnit}),{status:409})
    assert((await names(a)).includes('team-replacement'))
    assert(!(await names(c)).includes('team-replacement'))
    await review(pool,{id:waiting,decision:'revoke'})
    await review(pool,{id:departmental,decision:'revoke'})
    assert(!await table(a))
    console.log('Renaming and recreating departments did not transfer grants, stale approval previews or legacy visibility.')
    await commit(access(all,[data]))
    await commit(access(personal('c'),[data]))
    assert(await table(c))
    const old=access(all,[data],false)
    const oldPreview=await api(old)
    await pool.query("UPDATE data_views SET revision=2,records='[[175]]'")
    await assert.rejects(api({...old,proof:oldPreview.proof}),{status:409})
    assert(!await table(c))
    assert(!await readData(web,b,'sales',2))
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM resource_grants WHERE kind='data'")).rows[0].n,0)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM data_grants')).rows[0].n,0)
    await commit(access(team(id),[{...data,revision:2}]))
    assert.equal((await readData(web,b,'sales',2)).records[0][0],175)
    assert(!await table(b))
    assert(!await readData(web,a,'sales',2))
    assert(!await readData(web,b,'private_argument_marker',1))
    const second=await submit('my-sales',1)
    await review(pool,{id:second,decision:'approve',audience:['a']})
    assert.deepEqual(await names(b),[])
    assert.deepEqual(await names(a),['team-sales'])
    await assert.rejects(commit(access(all,[skill])),{status:409})
    await review(pool,{id:second,decision:'revoke'})
    await assert.rejects(review(pool,{id:second,decision:'revoke'}),{status:409})
    assert.deepEqual(await names(a),[])
    const rejected=await submit('my-returned')
    await review(pool,{id:rejected,decision:'reject'})
    assert(!(await api({action:'list'})).catalog.some(item=>item.resource===rejected))
    await assert.rejects(commit(access(all,[{kind:'skill',resource:rejected,revision:1}])),{status:409})
    const {rows:events}=await pool.query("SELECT * FROM activity WHERE kind IN ('data_read','resource_granted','resource_revoked','group_joined','group_dissolved','data_denied')")
    const revoked=events.filter(event=>event.kind==='resource_revoked')
    assert(revoked.some(event=>event.source==='全体员工' && event.resource==='data/sales@1'))
    assert(revoked.some(event=>event.owner_id===c.owner_id && event.resource==='data/sales@1'))
    assert(revoked.some(event=>event.source.includes('销售组') && event.resource==='skill/'+request+'@1'))
    assert(revoked.some(event=>event.owner_id===a.owner_id && event.resource==='skill/'+second+'@2'))
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM resource_grants WHERE kind='skill'")).rows[0].n,0)
    assert(events.some(event=>event.kind==='group_joined' && event.owner_id===a.owner_id))
    assert(events.some(event=>event.kind==='data_read' && event.source.includes('用户组')))
    assert(events.some(event=>event.kind==='data_denied' && event.outcome==='denied'))
    assert(events.some(event=>event.kind==='data_denied' && event.source==='表格或版本已失效'))
    assert(events.some(event=>event.kind==='data_denied' && event.source==='未获得该版本的授权'))
    assert(!JSON.stringify(events).includes('private_argument_marker'))
    assert(events.some(event=>event.kind==='resource_granted' && event.source.includes('用户组')))
    assert(!JSON.stringify(events).includes('只给被授予此版本的员工'))
    console.log('Renamed and deleted departments, version rollover, unpublishing, stale proofs and redacted audit passed.')
  } finally {await web.end()}
}
