import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parsePeople } from '../../apps/admin/src/accounts.mjs'
import { csvRow,publicText,report } from '../../apps/admin/src/reports.mjs'
import { startAdmin } from '../../apps/admin/src/server.mjs'
import { startAdminLan } from '../../apps/admin/src/lan.mjs'
import { token } from '../../apps/platform/src/shared.mjs'

test('admin HTTPS requires an independent private endpoint and explicit client ranges',async t=>{
  const state=mkdtempSync(join(tmpdir(),'workthink-admin-lan-'))
  t.after(()=>rmSync(state,{recursive:true,force:true}))
  const cfg={state,lanIP:'192.168.1.2'}
  assert.equal(await startAdminLan(cfg),undefined)
  const valid={ip:'192.168.1.2',host:'admin.example.test',allow:['192.168.1.0/24']}
  for(const change of [{ip:[valid.ip]},{ip:'0.0.0.0'},{ip:'127.0.0.1'},{ip:'8.8.8.8'},{host:undefined},
    {host:'admin.localhost'},{host:'admin.test/path'},{allow:[]},{allow:['192.168.0.0/8']},
    {allow:['0.0.0.0/0']},{allow:['10.0.0.1/33']}]) {
    writeFileSync(join(state,'admin-lan.json'),JSON.stringify({...valid,...change}))
    await assert.rejects(startAdminLan(cfg),/管理内网/)
  }
  writeFileSync(join(state,'admin-lan.json'),JSON.stringify(valid))
  await assert.rejects(startAdminLan(cfg),{code:'ENOENT'})
})

test('only a host ticket can set the persistent admin login and invalidate sessions',async t=>{
  const state=mkdtempSync(join(tmpdir(),'workthink-admin-login-'))
  const cfg={state,stack:'test'}
  const pool={query:async sql=>({rowCount:sql.startsWith('DELETE FROM admin_tickets WHERE')?1:0})}
  let server=await startAdmin(cfg,pool,{})
  t.after(()=>{server.close();rmSync(state,{recursive:true,force:true})})
  const post=(path,body,cookie='',cross=false)=>new Promise((resolve,reject)=>{
    const host='admin-test.localhost:'+cfg.adminPort
    const origin=cross?'http://localhost:3090':'http://'+host
    const req=request({host:'127.0.0.1',port:cfg.adminPort,path:'/api/'+path,method:'POST',
      headers:{host,origin,cookie,'content-type':'application/json'}},res=>{
      res.resume()
      resolve({status:res.statusCode,cookie:res.headers['set-cookie']?.[0].split(';')[0]})
    })
    req.on('error',reject)
    req.end(JSON.stringify(body))
  })
  const credentials={login:'operator',password:token()}
  assert.equal((await post('session',credentials)).status,401)
  assert.equal((await post('admin-account',credentials,'wt_session='+token())).status,401)
  const {cookie}=await post('session',{ticket:token()})
  assert.equal((await post('admin-account',credentials,cookie,true)).status,403)
  assert.equal((await post('admin-account',credentials,cookie)).status,200)
  assert.equal((await post('logout',{},cookie)).status,401)
  assert(!readFileSync(join(state,'admin-account.json'),'utf8').includes(credentials.password))
  await new Promise(resolve=>server.close(resolve))
  server=await startAdmin(cfg,pool,{})
  assert.equal((await post('session',{...credentials,login:'employee'})).status,401)
  assert.equal((await post('session',{...credentials,password:token()})).status,401)
  const signed=await post('session',credentials)
  assert.equal(signed.status,200)
  assert.equal((await post('admin-account',credentials,signed.cookie)).status,403)
  assert.equal((await post('logout',{},signed.cookie)).status,200)
  assert.equal((await post('logout',{},signed.cookie)).status,401)
  const old=await post('session',credentials)
  const recovery=await post('session',{ticket:token()})
  const replacement={...credentials,password:token()}
  assert.equal((await post('admin-account',replacement,recovery.cookie)).status,200)
  assert.equal((await post('logout',{},old.cookie)).status,401)
  assert.equal((await post('session',credentials)).status,401)
  assert.equal((await post('session',replacement)).status,200)
  for(let i=0;i<5;i++)assert.equal((await post('session',{})).status,401)
  assert.equal((await post('session',replacement)).status,429)
})

test('imports honor CSV quotes and record boundaries before validating names and duplicates',()=>{
  const rows=parsePeople('\uFEFF员工账号,部门\r\namy,"销售,华东"\r\nbob,"综合""一部"\r\n' +
    'jack,"市场部\nforged,财务部"\nAMY,其他部门\n\ncase-02,运营')
  assert.equal(rows.length,5)
  assert.equal(rows[0].department,'销售,华东')
  assert.equal(rows[1].department,'综合"一部')
  assert.match(rows[2].error,/无效字符/)
  assert(!rows.some(r=>r.login==='forged'))
  assert.match(rows[3].error,/重复/)
  assert.equal(rows[4].line,8)
  assert.equal(parsePeople('login\tdepartment\nemployee-2\t"销售,海外"')[0].department,'销售,海外')
  assert.equal(parsePeople('alice,部门,第三列')[0].error,'只接受账号和部门两列')
  assert.equal(parsePeople('bob')[0].department,'')
  for(const text of ['amy,"部门\nuser2,销售','amy,"市场"部','amy,部门"隐含','',Array(502).fill('user').join('\n')])
    assert.throws(()=>parsePeople(text),{status:400})
})

test('email invitations preserve the address while matching ASCII case variants as duplicates',()=>{
  const email='Ada+ops&qa/#.'+'x'.repeat(54)+'@example.test'
  assert.equal(email.length,80)
  const rows=parsePeople([email,email.toLowerCase(),'a'+email,'a@b','a b@c.d','DEMO-1'].join('\n'))
  assert.equal(rows[0].login,email)
  assert.equal(rows[0].error,'')
  assert.match(rows[1].error,/重复/)
  for(const row of rows.slice(2,5))assert.match(row.error,/无效/)
  assert.equal(rows[5].login,'demo-1')
  assert.equal(parsePeople('📨'.repeat(67)+'@example.test')[0].error,'')
})

test('audit text preserves ordinary identifiers and CSV cells cannot become formulas',()=>{
  const login='task-202612151234'
  assert.equal(publicText(login),login)
  for(const sample of ['sk-'+token(),'Bearer '+token(),'#activate='+token(),'api_key='+token(),
    'wt_00000000-0000-0000-0000-000000000000_'+token()]) {
    assert.equal(publicText('样例 '+sample),'样例 [已隐藏]')
  }
  assert.equal(csvRow(['=2+1',' -1','@A','\t+1','a,"b"']),'"\'=2+1","\' -1","\'@A","\'\t+1","a,""b"""\r\n')
})

test('invalid dates and malformed exact filters fail before touching the database',async()=>{
  for(const item of [{from:'2027-02-29'},{to:'12/03/2026'},{to:'2026-12-02',from:'2026-12-03'},
    {page:0},{page:1.01},{type:'raw'},{login:'test\n'},{model:[]},{kind:'x'.repeat(129)}])
    await assert.rejects(report(null,{type:'audit',...item}),{status:400})
})

test('admin console serves the unified brand favicon SVG',async t=>{
  const state=mkdtempSync(join(tmpdir(),'workthink-admin-test-'))
  t.after(()=>rmSync(state,{recursive:true,force:true}))
  const server=await startAdmin({state,stack:'test'},{},{})
  t.after(()=>{ server.close(); server.closeAllConnections() })
  const port=server.address().port
  const get=path=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,headers:{host:'admin-test.localhost:'+port}},res=>{
      const chunks=[]
      res.on('data',c=>chunks.push(c))
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}))
    })
    req.on('error',reject)
    req.end()
  })
  const home=await get('/')
  assert.equal(home.status,200)
  assert.match(home.body,/type="image\/svg\+xml" href="\/favicon\.svg"/)
  const icon=await get('/favicon.svg')
  assert.equal(icon.status,200)
  assert.match(icon.headers['content-type']??'',/^image\/svg\+xml\b/)
  assert.equal(icon.body,readFileSync(new URL('../../dsh/branding/mark.svg',import.meta.url),'utf8'))
})
