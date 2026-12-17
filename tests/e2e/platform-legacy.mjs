import assert from 'node:assert/strict'
import { randomBytes,pbkdf2Sync } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { chromium } from 'playwright-core'
import { withLab,until } from './platform-lab.mjs'
import { addFile,createAssetTables } from './legacy-fixture.mjs'
import { compose,database,docker,migrate } from '../../apps/scheduler/src/deployment.mjs'
import { migrateLegacy } from '../../apps/scheduler/src/legacy.mjs'
import { digest,token } from '../../apps/platform/src/shared.mjs'
import { post } from './platform-access.mjs'

const a='Sample.Pilot+test-department@example.invalid', b='second@example.invalid'
const password=token().slice(0,8),initial=token(),replacement=token().slice(0,9)
const tenant='synthetic'
const accountsOnly=!process.argv.includes('--with-archives')
let code,backupId

function snapshot(root) {
  mkdirSync(root)
  const db=new DatabaseSync(join(root,'platform.db'))
  try {
    db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,tenant_id TEXT,name TEXT,role TEXT,password TEXT);
      CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY,data_json TEXT);
      CREATE TABLE deleted_accounts(user_id TEXT PRIMARY KEY);
      CREATE TABLE frozen_accounts(user_id TEXT PRIMARY KEY);
      CREATE TABLE external_only_accounts(user_id TEXT PRIMARY KEY);`)
    if(!accountsOnly) createAssetTables(db)
    const salt=randomBytes(16)
    const hash='pbkdf2-sha256$'+salt.toString('hex')+'$'+pbkdf2Sync(password,salt,600000,32,'sha256').toString('hex')
    const add=db.prepare('INSERT INTO users VALUES(?,?,?,?,?)')
    add.run('a',tenant,a,'user',hash)
    add.run('b',tenant,b,'user',null)
    for(const id of ['admin','pending','deleted','frozen','external','missing','dup','DUP'])
      add.run(id,tenant,id,['admin','pending'].includes(id)?id:'user',hash)
    add.run('other','foreign',a,'user',hash)
    db.exec(`INSERT INTO deleted_accounts VALUES('deleted');
      INSERT INTO frozen_accounts VALUES('frozen');
      INSERT INTO external_only_accounts VALUES('external');
      INSERT INTO account_profiles VALUES('a','{"display_name":"测试员工"}');`)
    if(accountsOnly) return
    for(const owner of ['a','b']) {
      addFile(db,root,tenant,owner,'月报.txt',Buffer.from(owner))
      db.prepare("INSERT INTO conversations VALUES(?,'synthetic',?,'月报')").run(owner,owner)
      db.prepare('INSERT INTO conversation_seeds VALUES(?,?)').run(owner,JSON.stringify([{role:'user',text:owner}]))
      const revision=digest('{"SKILL.md": "'+owner+'"}')
      const dir=join(root,'skill-bundles',revision)
      mkdirSync(dir,{recursive:true})
      writeFileSync(join(dir,'SKILL.md'),owner)
      db.prepare("INSERT INTO resources VALUES(?,'synthetic',?,'skill',?)")
        .run(owner,owner,JSON.stringify({name:'monthly',scope:'personal',revision}))
    }
  } finally {db.close()}
}

async function beforeUp(cfg) {
  const root=join(cfg.state,'legacy')
  snapshot(root)
  writeFileSync(join(cfg.state,'legacy-initial'),initial,{flag:'wx',mode:0o600})
  await compose(cfg,['up','-d','--no-build','--wait','db'])
  const pool=await database(cfg)
  try {
    await migrate(pool,cfg)
    const run=proof=>migrateLegacy(cfg,root,tenant,proof,accountsOnly?undefined:{withArchives:true})
    const preview=()=>run()
    const plan=await preview()
    assert.equal(plan.count,accountsOnly?3:2)
    assert.equal(plan.withArchives,!accountsOnly)
    assert.equal(plan.initial,1)
    for(const text of ['已冻结','已删除','管理员','待审批','外部登录','重复'])
      assert(plan.rows.some(row=>row.状态.includes(text)))
    if(accountsOnly) {
      assert(plan.rows.every(r=>!('文件数' in r)))
      assert.equal(plan.rows.find(r=>r.旧编号==='missing').状态,'保留原密码')
    } else {
      assert(plan.rows.some(r=>r.状态.includes('缺少旧个人工作区')))
      const accountPlan=await migrateLegacy(cfg,root,tenant)
      assert.equal(accountPlan.count,3)
      await assert.rejects(run(accountPlan.proof),/预览/)
      await assert.rejects(migrateLegacy(cfg,root,tenant,plan.proof),/预览/)
    }
    assert(!JSON.stringify(plan).includes('pbkdf2'))
    const source=new DatabaseSync(join(root,'platform.db'))
    source.prepare('UPDATE account_profiles SET data_json=?').run(JSON.stringify({display_name:'测试员工甲'}))
    source.close()
    await assert.rejects(run(plan.proof),/预览/)
    const result=await run((await preview()).proof)
    backupId=result.backup
    assert.equal(result.count,plan.count)
    const codes=JSON.parse(readFileSync(result.codes,'utf8'))
    assert.equal(codes.length,1)
    assert.equal(codes[0].login,b)
    code=codes[0].code
    assert.equal((await preview()).count,0)
    await assert.rejects(run(plan.proof),/预览/)
    assert.equal((await pool.query('SELECT 1 FROM login_sessions')).rowCount,0)
    assert.equal((await pool.query('SELECT 1 FROM workspaces WHERE NOT volume_registered')).rowCount,plan.count)
    if(accountsOnly) assert.equal((await pool.query('SELECT 1 FROM file_versions')).rowCount,0)
    console.log('Verified backup, preview freshness, status filtering and duplicate refusal')
  } finally {await pool.end()}
}

await withLab(async({cfg,pool,row})=>{
  await withLab(async target=>{
    assert.equal((await target.pool.query('SELECT 1 FROM employees')).rowCount,0)
    assert.equal((await target.pool.query('SELECT 1 FROM file_versions')).rowCount,0)
  },{recoverFrom:{cfg,id:backupId}})
  console.log('The verified backup restored the pre-import deployment independently')
  const browser=await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  const origin=cfg.origin
  try {
    async function open(username,pass,first=false) {
      const page=await browser.newPage()
      await page.goto(origin)
      await page.fill('#username',username)
      await page.fill('#password',pass)
      await page.click('#submit')
      if(first) {
        await page.waitForSelector('#activationCode')
        assert.equal((await post(page.context(),origin,'/platform/workspace/ensure')).status(),401)
        assert.equal((await post(page.context(),origin,'/platform/login',
          {username,password:pass,newPassword:replacement,activationCode:token()})).status(),401)
        await page.fill('#activationCode',code)
        await page.fill('#newPassword',replacement)
        await page.fill('#confirm',replacement)
        await page.click('#submit')
      }
      await page.waitForURL(url=>/^w-/.test(url.hostname)||/^\/w-[a-f0-9-]+\/$/.test(url.pathname),{timeout:90000})
      await page.locator('[data-workthink-name]').first().waitFor({timeout:45000})
      const session=await page.evaluate(async()=> (await fetch('platform/session')).json())
      assert.equal(session.login,username)
      const files=await page.evaluate(async()=> (await fetch('platform/files')).json())
      if(username===a) assert.equal(session.displayName,'测试员工甲')
      if(accountsOnly) {
        assert.deepEqual(files.files,[])
        return {page}
      }
      assert.equal(files.files.length,3)
      const id=files.files.find(file=>file.name==='月报.txt').id
      const owner=username===a?'a':'b'
      const chat=files.files.find(file=>file.name==='历史对话-月报-'+owner+'.txt')
      assert.equal(await page.evaluate(async id=>(await fetch('platform/files/'+id)).text(),chat.id),'月报\n\n员工\n'+owner+'\n\n')
      const skill=files.files.find(file=>file.name==='个人技能-monthly.zip')
      const zip=await page.evaluate(async id=>Array.from(new Uint8Array(await (await fetch('platform/files/'+id)).arrayBuffer())),skill.id)
      assert.equal(Buffer.from(unzipSync(Uint8Array.from(zip))['monthly/SKILL.md']).toString(),owner)
      const bytes=await page.evaluate(async id=>(await fetch('platform/files/'+id)).text(),id)
      assert.equal(bytes,username===a?'a':'b')
      return {page,id}
    }
    const first=await open(a,password)
    const second=await open(b,initial,true)
    for(const [person,other] of [[first,second],[second,first]]) {
      const {page}=person
      if(!accountsOnly) assert.equal(await page.evaluate(async id=>(await fetch('platform/files/'+id)).status,other.id),404)
      assert.equal(await page.evaluate(async()=>(await fetch('platform/logout',{method:'POST'})).status),200)
      assert.equal(await page.evaluate(async()=>(await fetch('platform/files')).status),401)
    }
    assert.equal((await post(second.page.context(),origin,'/platform/login',{username:b,password:initial})).status(),401)
    const original=await row(a)
    await docker(['stop','--time','10',original.container_id])
    await until(async()=>(await row(a)).state==='stopped','工作区未停止')
    await open(a,password)
    const awake=await row(a)
    assert.equal(awake.volume_id,original.volume_id)
    assert(awake.generation>original.generation)
    await open(b,replacement)
    assert.equal((await pool.query(`SELECT 1 FROM employees WHERE password_hash LIKE 's1:%'
      AND activation_hash IS NULL AND NOT must_change_password`)).rowCount,2)
    assert.equal((await pool.query("SELECT 1 FROM activity WHERE kind IN ('password_upgraded','password_changed')")).rowCount,2)
    console.log('Original password, forced change, wake, logout and re-login passed',accountsOnly?'without archives':'with private downloads')
  } finally {await browser.close()}
},{beforeUp})
