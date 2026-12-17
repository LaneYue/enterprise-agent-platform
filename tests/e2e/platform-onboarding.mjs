import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { compose,database,docker,migrate } from '../../apps/scheduler/src/deployment.mjs'
import { inspect } from '../../apps/scheduler/src/docker.mjs'
import { invite } from '../../apps/scheduler/src/cli.mjs'
import { managePeople,parsePeople } from '../../apps/admin/src/accounts.mjs'
import { setDepartment } from '../../apps/admin/src/publications.mjs'
import { report } from '../../apps/admin/src/reports.mjs'
import { digest,lockLogin,token } from '../../apps/platform/src/shared.mjs'
import { activate,login,session } from '../../apps/platform/src/store.mjs'

const code=url=>new URLSearchParams(new URL(url).hash.slice(1)).get('activate')
const secret=()=>randomBytes(32).toString('hex')

// The default suite needs only a disposable PostgreSQL service. The optional
// browser test uses a freshly built workthink gateway and workspace.
if(process.argv.includes('--web'))await webTest()
else await databaseTest()

async function databaseTest(){
  const project='wt-qa'+randomBytes(9).toString('hex')
  const cfg={project,port:40319,origin:'http://127.0.0.1:40319',dbOwner:secret(),dbWeb:secret(),userKey:secret(),adminKey:secret()}
  assert.equal(await docker(['ps','-aq','--filter','label=com.docker.compose.project='+project]),'')
  assert.equal(await inspect('volume',project+'_metadata'),null)
  assert.equal(await inspect('network',project+'_default'),null)
  try{
    await compose(cfg,['up','--wait','-d','--no-build','db'])
    const pool=await database(cfg)
    const web=new pg.Pool({host:pool.options.host,port:pool.options.port,database:'workthink',user:'wt_web',password:cfg.dbWeb})
    try{
      await migrate(pool,cfg)
      await checkOnboarding(cfg,pool,web)
    }finally{await web.end();await pool.end()}
  }finally{await compose(cfg,['down','--volumes','--timeout','8'])}
}

// Release a real database lock only after the competing request has reached
// that lock. No timing assumption about password hashing or network latency.
async function waitAcrossExpiry(pool,hold,run,expire,status){
  const db=await pool.connect()
  let pending,committed=false
  try {
    await db.query('BEGIN')
    await hold(db)
    pending=run().then(()=>null,error=>error)
    const deadline=Date.now()+8000
    while(!(await db.query(`SELECT 1 FROM pg_locks WHERE NOT granted
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) LIMIT 1`)).rowCount) {
      assert(Date.now()<deadline,'Request did not reach the intended lock')
      await delay(20)
    }
    await expire(db)
    await db.query('COMMIT')
    committed=true
    assert.equal((await pending)?.status,status,'An expired invitation or stale preview was accepted')
  } finally {
    if(!committed)await db.query('ROLLBACK')
    db.release()
    await pending
  }
}

async function checkOnboarding(cfg,pool,web){
  const query=async(sql,values)=>(await pool.query(sql,values)).rows
  const people=body=>managePeople(cfg,pool,body)
  const preview=(text,groupIds=[])=>people({action:'import',text,groupIds})
  const issue=async(text,groupIds=[])=>{
    const {proof}=await preview(text,groupIds)
    const {links}=await people({action:'import',text,groupIds,proof})
    return Object.fromEntries(links.map(link=>[link.login,code(link.url)]))
  }
  const addGroup=async name=>(await query('INSERT INTO user_groups(name) VALUES($1) RETURNING id',[name]))[0].id
  const pending=async login=>(await query('SELECT * FROM invitation_presets WHERE login=$1',[login]))[0]
  const groups=async login=>(await query(`SELECT g.name FROM user_groups g JOIN user_group_members m ON m.group_id=g.id
    JOIN employees e ON e.id=m.owner_id WHERE e.login=$1 ORDER BY g.name`,[login])).map(row=>row.name).sort()
  const grants=async login=>(await web.query(`SELECT kind FROM effective_grants g JOIN employees e ON e.id=g.owner_id
    WHERE e.login=$1 ORDER BY kind`,[login])).rows.map(r=>r.kind)
  const signup=value=>activate(web,value,token())
  const header='账号,部门,用户组\n'
  assert.equal(parsePeople('staff1,部门,密码')[0].error,'只接受账号和部门两列')
  assert.throws(()=>parsePeople('login,department,password\nfoo,sales,secret'),{status:400})
  assert.deepEqual(parsePeople('login\tdepartment\tgroups\na\t\tA；B')[0].groups,['A','B'])
  assert.match(parsePeople(header+'staff1,,项目;项目')[0].error,/重复/)
  assert.match(parsePeople(header+'staff2,,项目;')[0].error,/分隔符/)
  assert.equal((await preview(header+'staff3,,未知')).count,0)
  await assert.rejects(web.query("UPDATE invitations SET preset_groups='{}'"),{code:'42501'})
  await assert.rejects(web.query('DELETE FROM user_group_members'),{code:'42501'})

  const base=await addGroup('通用组'),extra=await addGroup('项目组')
  await query(`INSERT INTO departments(name) VALUES('财务部');
    INSERT INTO data_views(name,title,description,fields,records,digest)
      VALUES('report','月报','合成数据',ARRAY['金额'],'[[42]]',repeat('a',64));
    INSERT INTO mcp_services(id,title,status) VALUES('sample','回款','connected');
    INSERT INTO mcp_connections(id,config) VALUES('sample','offline');
    INSERT INTO mcp_tools(service_id,name,alias,description,input_schema)
      VALUES('sample','query','x-sample','合成测试','{}');
    INSERT INTO model_providers(label,protocol,endpoint,models,default_model)
      VALUES('模拟','openai-completions','http://127.0.0.1:40320','[{"id":"demo","name":"合成模型"}]','demo');
    INSERT INTO model_secrets SELECT id,'offline' FROM model_providers;
    INSERT INTO resource_grants(kind,resource,revision,scope_kind,group_id,preferred_order)
      SELECT 'model',m.resource,1,'group',g.id,nextval('model_choice_order')
      FROM managed_models m,user_groups g WHERE g.name='通用组';
    INSERT INTO resource_grants(kind,resource,revision,scope_kind,department)
      VALUES('data','report',1,'department','财务部');
    INSERT INTO resource_grants(kind,resource,revision,scope_kind,group_id)
      SELECT 'mcp','sample/query',1,'group',id FROM user_groups WHERE name='项目组'`)
  const text=header+'alpha,财务部,通用组;项目组\nbeta,,\nmissing,,未知\nold,,项目组\nexpire,,\nlate,,项目组'
  const {rows,count,grants:scopes}=await preview(text,[base])
  assert.equal(count,5)
  assert.deepEqual(rows[0].groups,['通用组','项目组'])
  assert.match(rows[2].error,/不存在/)
  assert.equal(scopes.length,3)
  assert(scopes.find(r=>r.kind==='model').preferred_order)
  await assert.rejects(preview(text,[base,base]),{status:400})
  const rejectStale=async update=>{
    const {proof}=await preview(text,[base])
    await query(update)
    await assert.rejects(people({action:'import',text,groupIds:[base],proof}),{status:409})
    assert.equal((await query('SELECT login FROM invitations')).length,0)
  }
  await rejectStale("UPDATE model_providers SET enabled=false")
  await query('UPDATE model_providers SET enabled=true')
  await rejectStale("UPDATE resource_grants SET preferred_order=nextval('model_choice_order') WHERE kind='model'")
  await rejectStale("UPDATE departments SET grant_identity=gen_random_uuid() WHERE name='财务部'")
  await rejectStale("UPDATE user_groups SET revision=revision+1 WHERE name='项目组'")
  await rejectStale("DELETE FROM resource_grants WHERE kind='mcp'")
  await query(`INSERT INTO resource_grants(kind,resource,revision,scope_kind,group_id)
      VALUES('mcp','sample/query',1,'group',$1)`,[extra])
  const issued=await issue(text,[base])
  await migrate(pool,cfg)
  assert.equal((await pending('alpha')).groups.length,2)
  assert.equal(await pending('missing'),undefined)
  await assert.rejects(invite(pool,'beta'))
  const beta=await pending('beta')
  await assert.rejects(invite(pool,'beta',{...beta,groups:[]}))
  const replacement=await invite(pool,'beta',beta)
  await assert.rejects(signup(issued.beta),{status:400})
  await signup(replacement)
  assert.deepEqual(await groups('beta'),['通用组'])
  assert.deepEqual(await grants('beta'),['model'])
  await signup(issued.alpha)
  await assert.rejects(signup(issued.alpha),{status:400})
  assert.deepEqual(await grants('alpha'),['data','mcp','model'])
  assert.equal((await query("SELECT source FROM activity WHERE kind='group_joined'")).length,3)
  assert.equal((await query("SELECT * FROM resource_grants WHERE scope_kind='person'")).length,0)
  const tab=await issue('employee,财务部')
  await signup(tab.employee)
  assert.deepEqual(await groups('employee'),[])
  assert.deepEqual(await grants('employee'),['data'])
  const previousIdentity=(await query("SELECT grant_identity FROM departments WHERE name='财务部'"))[0].grant_identity
  await setDepartment(pool,{login:'alpha',previous:'财务部',previousIdentity,department:'市场部'})
  assert.deepEqual(await grants('alpha'),['mcp','model'])
  console.log('Old formats, explicit groups, preview conflicts, activation and transfers passed.')

  await query("UPDATE invitations SET expires_at=now()-interval '1 second' WHERE login IN ('expire','old')")
  await signup(await invite(pool,'expire'))
  assert.deepEqual(await groups('expire'),[])
  await signup((await issue('old')).old)
  assert.deepEqual(await groups('old'),[])
  const late=await pending('late')
  const change=header+'changed,,项目组'
  const plan=await preview(change)
  await query("DELETE FROM user_groups WHERE id=$1",[extra])
  const other=await addGroup('项目组')
  assert.notEqual(other,extra)
  await assert.rejects(people({action:'import',text:change,proof:plan.proof}),{status:409})
  await assert.rejects(preview('unknown',[extra]),{status:409})
  await assert.rejects(invite(pool,'late',late))
  await query("DELETE FROM resource_grants WHERE kind='model'")
  await query("UPDATE user_groups SET name='新名称',revision=revision+1 WHERE id=$1",[base])
  await signup(issued.late)
  assert.deepEqual(await groups('late'),['新名称'])
  assert.deepEqual(await grants('late'),[])
  assert.deepEqual(await grants('alpha'),[])
  await migrate(pool,cfg)
  assert.deepEqual(await grants('beta'),[])
  console.log('Renaming, expiry, explicit resend, group replacement and revocation without copied grants passed.')

  const edge=await issue('edge,财务部\nroll,财务部',[base])
  const before=await query('SELECT revision FROM user_groups WHERE id=$1',[base])
  const timeout=(db,login)=>db.query('UPDATE invitations SET expires_at=clock_timestamp() WHERE login=$1',[login])
  await waitAcrossExpiry(pool,db=>lockLogin(db,'edge'),()=>signup(edge.edge),db=>timeout(db,'edge'),400)
  assert.deepEqual(await query('SELECT revision FROM user_groups WHERE id=$1',[base]),before)
  assert.deepEqual(await groups('edge'),[])
  assert.equal((await query("SELECT 1 FROM employees WHERE login='edge'")).length,0)

  const mixed='roll,财务部\nunused,财务部'
  const prior=await preview(mixed)
  assert.equal(prior.count,1)
  await waitAcrossExpiry(pool,db=>lockLogin(db,'roll'),
    ()=>people({action:'import',text:mixed,proof:prior.proof}),db=>timeout(db,'roll'),409)
  assert.equal(await pending('unused'),undefined)
  assert.equal((await preview(mixed)).count,2)
  console.log('Activation and batch confirmation rechecked expired invitations after waiting for login locks.')

  // DELETE can also wait for a row lock after the INSERT and its assignment
  // triggers. Hold an unchanged row through expiration to test that boundary.
  const final=await issue('consume,财务部',[base])
  const counts=async()=>query(`SELECT (SELECT count(*) FROM employees) AS staff,
    (SELECT count(*) FROM user_group_members) AS members,(SELECT count(*) FROM workspaces) AS workspaces,
    (SELECT count(*) FROM login_sessions) AS sessions,(SELECT count(*) FROM activity) AS events`)
  await query("UPDATE invitations SET expires_at=clock_timestamp()+interval '3 seconds' WHERE login='consume'")
  const start=await counts()
  await waitAcrossExpiry(pool,db=>db.query("SELECT login FROM invitations WHERE login='consume' FOR UPDATE"),
    ()=>signup(final.consume),db=>db.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))::float8)
      FROM invitations WHERE login='consume'`),400)
  assert.deepEqual(await counts(),start)
  assert.deepEqual(await query('SELECT revision FROM user_groups WHERE id=$1',[base]),before)
  assert(await pending('consume'),'Failed activation must not consume the ticket')
  assert.equal((await query("SELECT 1 FROM employees WHERE login='consume'")).length,0)

  const moved=await issue('transfer,财务部',[base])
  const priorInvite=await pending('transfer')
  const changeDepartment=async(previous,name)=>{
    const body={action:'department',previous,name}
    const {proof}=await people(body)
    await people({...body,proof})
  }
  await changeDepartment('财务部','')
  await changeDepartment(null,'财务部')
  await query(`INSERT INTO resource_grants(kind,resource,revision,scope_kind,department)
    VALUES('data','report',1,'department','财务部')`)
  await assert.rejects(invite(pool,'transfer',priorInvite))
  assert.equal((await pending('transfer')).department,null)
  await signup(moved.transfer)
  assert.deepEqual(await grants('transfer'),[])
  assert.deepEqual(await groups('transfer'),['新名称'])
  console.log('Final ticket consumption rollback and same-name department replacement passed.')

  const email='A&d+a/#.'+'x'.repeat(59)+'@example.test'
  const address=email.toLowerCase()
  const original=await issue(address)
  assert.equal((await preview(email)).count,0)
  await timeout(pool,address)
  const {proof}=await preview(email)
  const {links:[link]}=await people({action:'import',text:email,proof})
  assert.equal(new URLSearchParams(new URL(link.url).hash.slice(1)).get('user'),email)
  assert.equal((await preview(address)).count,0)
  await assert.rejects(signup(original[address]),{status:400})
  const sid=await activate(web,code(link.url),token())
  assert.equal((await session(web,sid)).login,email)
  assert.equal((await preview(address)).count,0)
  await assert.rejects(invite(pool,address))
  const audit=await report(pool,{type:'audit',login:email,kind:'invitation_issued'})
  assert(audit.accounts.includes(email))
  assert.equal(audit.rows.length,1)
  assert.equal(audit.rows[0].login,email)

  await query('UPDATE employees SET must_change_password=true,activation_hash=$2 WHERE login=$1',[email,digest(token())])
  const reset=password=>people({action:'password',login:email,password})
  await assert.rejects(reset('📨'.repeat(7)),{status:400})
  const password='📨'.repeat(8)
  await reset(password)
  assert.equal(await session(web,sid),null)
  assert.deepEqual(await query('SELECT must_change_password,activation_hash FROM employees WHERE login=$1',[email]),
    [{must_change_password:false,activation_hash:null}])
  assert.equal((await session(web,await login(web,email,password))).login,email)
  console.log('Case conflicts, expired email replacement, URL encoding, audit and Unicode password reset passed.')

  const roster=Array.from({length:500},(_,i)=>'QA+'+i+'@example.test,测试部'+i%2).join('\n')
  const batch=await preview(roster,[base])
  assert.equal(batch.count,500)
  const request={action:'import',text:roster,proof:batch.proof,groupIds:[base]}
  const {links}=await people(request)
  assert.equal(links.length,500)
  assert.equal(new Set(links.map(link=>code(link.url))).size,500)
  await assert.rejects(people(request),{status:409})
  assert.equal((await preview(roster.toLowerCase())).count,0)
  await signup(code(links[499].url))
  assert.deepEqual(await groups('QA+499@example.test'),['新名称'])
  console.log('The 500-person batch preserved its group assignments and original invitations after a duplicate submission.')
}

async function webTest(){
  const {mkdir}=await import('node:fs/promises')
  const {pathToFileURL}=await import('node:url')
  const {chromium}=await import('playwright-core')
  const {withLab,until}=await import('./platform-lab.mjs')
  const {post}=await import('./platform-access.mjs')
  const {mock}=await import('./model-service.mjs')
  const {manageProvider,providerList}=await import('../../apps/scheduler/src/providers.mjs')
  const {issueAdminFile}=await import('../../apps/admin/src/operations.mjs')
  const output='output/playwright/onboarding'
  await mkdir(output,{recursive:true})
  await withLab(async({cfg,pool,row})=>{
    const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
    const service=await mock('入职验证',true)
    try{
      await manageProvider(cfg,pool,{action:'save',...service.profile})
      const [provider]=await providerList(pool)
      const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}})
      const errors=[]
      page.on('pageerror',error=>errors.push(error.name))
      page.setDefaultTimeout(15000)
      const click=(name,root=page)=>root.getByRole('button',{name,exact:true}).first().click()
      await page.goto(pathToFileURL(await issueAdminFile(cfg,pool)).href)
      await page.getByRole('link',{name:'进入管理后台'}).click()
      await page.locator('#bulk:visible').waitFor()
      const group=async input=>page.evaluate(async body=>{
        const submit=async action=>{
          const response=await fetch('/api/groups',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(action)})
          if(!response.ok)throw Error('group status '+response.status)
          return response.json()
        }
        const {proof}=await submit(body)
        return submit({...body,proof})
      },input)
      const {id}=await group({action:'save',name:'新员工组',members:[]})
      await group({action:'save',name:'数据组',members:[]})
      const model={kind:'model',resource:provider.binding+'/'+provider.defaultModel,revision:1}
      await group({action:'assign',enabled:true,scope:{kind:'group',id},resources:[model]})
      await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/overview')),click('刷新')])
      await click('批量导入')
      const dialog=page.getByRole('dialog')
      const list=dialog.getByLabel('员工账号和部门',{exact:true})
      const roster='账号,部门,用户组\nnew-staff,财务部,数据组\ninvalid-staff,,未知组'
      // Pause just this file read so changing a preset happens mid-import.
      await page.evaluate(()=>{
        const read=File.prototype.arrayBuffer
        File.prototype.arrayBuffer=function(){
          if(this.name!=='onboarding.csv')return read.call(this)
          File.prototype.arrayBuffer=read
          return new Promise(resolve=>{window.finishRoster=()=>resolve(read.call(this))})
        }
      })
      await dialog.getByLabel('从文件读取').setInputFiles({name:'onboarding.csv',mimeType:'text/csv',buffer:Buffer.from(roster)})
      await dialog.getByLabel('新员工组',{exact:true}).check()
      await page.evaluate(()=>window.finishRoster())
      await until(async()=>await list.inputValue()===roster,'Group selection discarded the pending CSV',5000)
      await click('预览名单',dialog)
      await dialog.getByText(/用户组不存在/).waitFor()
      await dialog.getByText(/财务部.*新员工组.*数据组/).waitFor()
      await dialog.getByText(/核对授权来源/).click()
      await dialog.getByText(/月报助手.*默认模型/).waitFor()
      await page.screenshot({path:output+'/preview.png',animations:'disabled'})
      // The operator's confirmation is bound to the exact preview.
      await group({action:'save',id,revision:1,name:'入职组',members:[]})
      await click('确认邀请 1 人',dialog)
      await dialog.getByText(/已变化，请重新预览/).waitFor()
      assert.equal(await list.inputValue(),roster)
      assert.equal((await pool.query('SELECT login FROM invitations')).rowCount,0)
      await page.setViewportSize({width:390,height:844})
      await page.emulateMedia({colorScheme:'dark'})
      await click('预览名单',dialog)
      await dialog.getByText(/财务部.*入职组.*数据组/).waitFor()
      assert(await dialog.getByLabel('入职组',{exact:true}).isChecked())
      assert(await dialog.evaluate(item=>item.scrollWidth<=item.clientWidth))
      await page.screenshot({path:output+'/mobile-preview.png',animations:'disabled'})
      await click('确认邀请 1 人',dialog)
      const link=dialog.getByLabel('new-staff · 财务部 · 入职组 · 数据组',{exact:true})
      await link.waitFor()
      await click('完成',dialog)
      await dialog.waitFor({state:'hidden'})
      await page.setViewportSize({width:1440,height:900})
      await click('重新邀请',page.locator('#rows tr').filter({hasText:'new-staff'}))
      await dialog.getByText(/新链接将保留用户组/).waitFor()
      await click('生成启用链接',dialog)
      const invitation=code(await dialog.getByLabel('启用链接',{exact:true}).inputValue())
      await click('关闭',dialog)
      await click('部门管理')
      await dialog.getByLabel('选择部门').selectOption({label:'财务部'})
      const departmentName=dialog.getByLabel('部门名称',{exact:true})
      await departmentName.fill('财务一部')
      await click('预览影响',dialog)
      await dialog.getByText(/涉及 1 个账号或邀请/).waitFor()
      const later={action:'import',text:'late-review,财务部'}
      const {proof}=await managePeople(cfg,pool,later)
      await managePeople(cfg,pool,{...later,proof})
      await click('确认保存',dialog)
      await dialog.getByText(/已变化，请重新预览/).waitFor()
      assert.equal(await departmentName.inputValue(),'财务一部')
      await click('预览影响',dialog)
      await dialog.getByText(/涉及 2 个账号或邀请/).waitFor()
      await click('取消',dialog)
      const employee=await browser.newContext({locale:'zh-CN',baseURL:cfg.origin})
      assert.equal((await post(employee,cfg.origin,'/platform/activate',{invitation,password:token()})).status(),200)
      assert.equal((await post(employee,cfg.origin,'/platform/workspace/ensure')).status(),202)
      await until(async()=> (await row('new-staff')).state==='ready','First workspace was not started',90000)
      const workspace=await employee.newPage()
      await workspace.goto('/')
      await workspace.locator('[data-workthink-name]').first().waitFor({timeout:60000})
      for(const title of ['预览版说明','开始使用']){
        const ok=workspace.getByRole('dialog',{name:title}).getByRole('button',{name:title==='开始使用'?'关闭':'继续',exact:true})
        if(await ok.waitFor({timeout:1500}).then(()=>true,()=>false))await ok.click()
      }
      await workspace.locator('[data-composer-input]:visible').click()
      await workspace.keyboard.insertText('使用入职预设模型完成合成验收。')
      await click('发送消息',workspace)
      await workspace.getByText('入职验证 已核实 34。',{exact:true}).first().waitFor({timeout:32000})
      assert(service.state.completed>0)
      assert.equal(service.state.invalid,0)
      assert.deepEqual(errors,[])
      console.log('Batch preview, stale confirmation, narrow dark layout, invitation resend and first-session model call passed.')
    }finally{await browser.close();service.server.close();service.server.closeAllConnections()}
  })
}
