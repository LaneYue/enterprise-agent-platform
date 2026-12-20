import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resources } from '../../apps/scheduler/src/docker.mjs'
import { repairColdGateway } from '../../apps/scheduler/src/maintenance.mjs'

const cfg={project:'wt-cold'}
const id='a'.repeat(64)
const networkId='b'.repeat(64)
const row={id:'00000000-0000-0000-0000-000000000001',owner_id:'00000000-0000-0000-0000-000000000002',
  volume_id:'00000000-0000-0000-0000-000000000003',state:'ready',runtime_busy:true}
const spec=resources(cfg.project,row)

function fixture() {
  const guard={owned:true,busy:false}
  const workspace={...row}
  const gateway={Id:id,State:{Running:true,Health:{Status:'healthy'}},
    Config:{Labels:{'com.docker.compose.project':cfg.project,'com.docker.compose.service':'gateway'}},
    NetworkSettings:{Networks:{[spec.network]:{NetworkID:networkId}}}}
  const net={Id:networkId,Containers:{[id]:{}},Labels:Object.fromEntries(
    Object.entries(spec.labels).map(([key,value])=>['io.workthink.'+key,value]))}
  const db={query:async sql=>({rows:[sql.includes('pg_try_advisory_xact_lock(803105)')?guard:workspace]})}
  const lookup=async (kind,name)=>{
    assert.equal(name,kind==='container'?id:spec.network)
    return kind==='container'?gateway:net
  }
  const writes=[]
  const run=async args=>{
    if(args[0]!=='ps') return writes.push(args)
    assert(args.includes('label=io.workthink.project='+cfg.project))
    return guard.active??''
  }
  return {guard,workspace,gateway,net,writes,repair:()=>repairColdGateway(cfg,db,id,lookup,run)}
}

test('a cold gateway with only a stale workspace attachment restarts once by ID',async()=>{
  const f=fixture()
  assert.equal(await f.repair(),true)
  assert.deepEqual(f.writes,[['network','disconnect',networkId,id],['restart','--time','10',id]])
})

test('startup never restarts a live, busy, unhealthy or unrelated deployment',async()=>{
  for(const change of [
    f=>f.guard.owned=false, f=>f.guard.busy=true, f=>f.guard.active='running',
    f=>f.workspace.archive_error=true, f=>f.workspace.archive_pending=1,
    f=>f.gateway.State.Health.Status='starting', f=>f.gateway.NetworkSettings.Networks={}
  ]){
    const f=fixture()
    change(f)
    assert.equal(await f.repair(),false)
    assert.deepEqual(f.writes,[])
  }
  for(const change of [
    f=>f.net.Containers.other={}, f=>f.net.Labels={}, f=>f.net.Id='other',
    f=>f.gateway.Config.Labels['com.docker.compose.project']='wt-other'
  ]){
    const f=fixture()
    change(f)
    await assert.rejects(f.repair(),/gateway|identity_mismatch/)
    assert.deepEqual(f.writes,[])
  }
})
