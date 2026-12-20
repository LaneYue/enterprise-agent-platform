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

function fixture(failure) {
  const guard={owned:true,busy:false}
  const workspace={...row}
  const workspaces=[workspace]
  const gateway={Id:id,State:{Running:true,Health:{Status:'healthy'}},
    Config:{Labels:{'com.docker.compose.project':cfg.project,'com.docker.compose.service':'gateway'}},
    NetworkSettings:{Networks:{[spec.network]:{NetworkID:networkId}}}}
  const net={Id:networkId,Containers:{[id]:{}},Labels:Object.fromEntries(
    Object.entries(spec.labels).map(([key,value])=>['io.workthink.'+key,value]))}
  const networks={[spec.network]:net}
  const db={query:async sql=>({rows:sql.includes('pg_try_advisory_xact_lock(803105)')?[guard]:workspaces})}
  const lookup=async (kind,name)=>{
    if(failure?.operation===kind+'-inspect') throw failure
    if(kind==='network') return networks[name]
    assert.equal(name,id)
    return gateway
  }
  const writes=[]
  const run=async args=>{
    if(failure?.operation===args[0]) throw failure
    if(args[0]!=='ps') return writes.push(args)
    assert(args.includes('label=io.workthink.project='+cfg.project))
    return guard.active??''
  }
  return {guard,workspace,workspaces,gateway,net,networks,writes,repair:()=>repairColdGateway(cfg,db,id,lookup,run)}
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
    f=>f.gateway.State.Health.Status='starting', f=>f.gateway.NetworkSettings.Networks={},
    f=>f.net.Containers.other={}, f=>f.net.Labels={}, f=>f.net.Id='other',
    f=>f.gateway.Config.Labels['com.docker.compose.project']='wt-other'
  ]){
    const f=fixture()
    change(f)
    assert.equal(await f.repair(),false)
    assert.deepEqual(f.writes,[])
  }
})

test('a second network with foreign labels vetoes even the first disconnect',async()=>{
  const f=fixture()
  const second={...row,id:'00000000-0000-0000-0000-000000000004'}
  const {network}=resources(cfg.project,second)
  f.workspaces.push(second)
  f.gateway.NetworkSettings.Networks[network]={NetworkID:'c'.repeat(64)}
  f.networks[network]={...f.net,Id:'c'.repeat(64)}
  assert.equal(await f.repair(),false)
  assert.deepEqual(f.writes,[])
})

test('Docker inspection and mutation failures are not safety refusals',async()=>{
  for(const [operation,code] of [
    ['container-inspect','docker_timeout'],['network-inspect','docker_failed'],
    ['network','docker_failed'],['restart','not_found']
  ]){
    const failure=Object.assign(new Error('Docker failed'),{operation,code})
    const f=fixture(failure)
    await assert.rejects(f.repair(),error=>error===failure)
    if(operation!=='restart') assert.deepEqual(f.writes,[])
  }
})
