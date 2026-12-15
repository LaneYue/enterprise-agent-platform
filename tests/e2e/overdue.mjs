import assert from 'node:assert/strict'
import { claim } from '../../apps/scheduler/src/worker.mjs'
import { stopStack,up } from '../../apps/scheduler/src/cli.mjs'
import { wakeScheduled } from '../../apps/scheduler/src/automation.mjs'
import { until } from './platform-lab.mjs'

async function rpc(page,method,args) {
  return page.evaluate(async({method,args})=>{
    const request=await fetch('/api/'+method,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId:'test-'+Date.now(),method,payload:{args}})})
    const info=await request.json()
    if(!info.result?.ok) throw Error(method)
    return info.result.value
  },{method,args})
}

// Leave an actual native occurrence pending across a queued stop, a
// transient startup failure and a deliberately slow ready transaction.
export async function overdue({cfg,pool,row,name,page,user,observed}) {
  const sessionId=(await rpc(page,'session/list',{_request:{}})).items[0].sessionId
  const plan=await rpc(page,'schedule/create',{request:{title:'合成核对',prompt:'CHECK-LATE-WAKE',
    timing:{kind:'after',after_seconds:22},target:{kind:'session',sessionId}}})
  const ready=await until(async()=>{
    const r=await row(name)
    return r.automation_key && !r.runtime_busy && r
  },'Missing native schedule',15000)
  await page.close()
  await stopStack(cfg,pool)
  await pool.query('UPDATE scheduler_state SET requested=true')
  assert.equal(await wakeScheduled(pool),1)
  assert.equal(await claim(pool,false),undefined)
  assert.equal(await wakeScheduled(pool),0)
  await stopStack(cfg,pool)
  await pool.query('UPDATE scheduler_state SET requested=true')
  assert.equal(await wakeScheduled(pool),1)
  assert.equal((await row(name)).generation,ready.generation+2)
  assert(await claim(pool,true))
  const fail=async(code,age)=>pool.query(`UPDATE workspaces SET state='failed',lease_until=NULL,
    failure=$1,updated_at=now()-$2::int*interval '1 second' WHERE id=$3`,[code,age,ready.id])
  await fail('identity_mismatch',35)
  assert.equal(await wakeScheduled(pool),0)
  await fail('docker_timeout',0)
  assert.equal(await wakeScheduled(pool),0)
  await fail('docker_timeout',35)
  await pool.query(`UPDATE workspaces SET sleep_until=automation_at+interval '2 seconds' WHERE id=$1`,[ready.id])
  await pool.query(`CREATE FUNCTION slow_publish() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_sleep(2); RETURN NEW; END $$;
    CREATE TRIGGER lab_slow_publish BEFORE UPDATE OF state ON workspaces
      FOR EACH ROW WHEN (NEW.state='ready') EXECUTE FUNCTION slow_publish()`)
  observed.length=0
  await up(cfg,false)
  await until(async()=>{
    const r=await row(name)
    return r.state==='ready' && !r.automation_key && !r.runtime_busy && r.pulse_at && observed.length
  },'No completed overdue task',100000)
  assert.equal((await row(name)).generation,ready.generation+3)
  assert(observed.every(o=>o.allowed && o.state==='ready'))
  const reopened=await user.newPage()
  await reopened.goto('/')
  await reopened.locator('[data-workthink-name]').first().waitFor({timeout:45000})
  const schedule=(await rpc(reopened,'schedule/catalog',{})).find(item=>item.id===plan.id)
  assert.equal(schedule.status,'ended')
  assert.equal(schedule.lastDelivery?.targetSessionId,sessionId)
  assert(Date.parse(schedule.lastDelivery.deliveredAt)>=ready.automation_at.getTime())
  assert(!schedule.executionActive)
  const answer=reopened.getByText('逾期核对结果为 34.19 元。',{exact:true})
  await answer.first().waitFor({timeout:20000})
  assert.equal(await answer.count(),1)
  await reopened.close()
  console.log('An interrupted queue and startup failure recovered. The overdue native task received one verified response after ready.')
}
