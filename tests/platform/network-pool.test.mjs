import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkspaceNetwork,networkError,poolFile,subnetChoices } from '../../apps/scheduler/src/network-pool.mjs'

const spec={labels:{workspace:'ff000000-0000-4000-a000-000000000001'}}
const pool='10.149.21.0/24'
async function state(t,cidr){
  const dir=await mkdtemp(join(tmpdir(),'workthink-network-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  if(cidr!==undefined)await writeFile(join(dir,poolFile),cidr)
  return dir
}
const conflict=()=>Object.assign(Error('collision'),{code:'network_overlap'})

test('a local private /24 produces 32 distinct aligned bridges with a stable first choice',()=>{
  for(const prefix of ['10.149.21','172.16.0','172.31.255','192.168.13']){
    const choices=subnetChoices(' \uFEFF'+prefix+'.0/24\r\n',spec.labels.workspace)
    assert.equal(choices[0],prefix+'.248/29')
    assert.deepEqual(new Set(choices),new Set(Array.from({length:32},(_,i)=>prefix+'.'+i*8+'/29')))
  }
  for(const invalid of ['','10.1.0.0/23','10.1.0.1/24','172.15.0.0/24','172.32.1.0/24',
    '192.169.0.0/24','127.0.0.0/24','169.254.0.0/24','10.01.0.0/24','10.1.0.0/24\n--internal',
    '10.1.256.0/24','10.1.0.0/24/24','::1/24','10.0.0.0/24\n10.1.0.0/24']){
    assert.throws(()=>subnetChoices(invalid,spec.labels.workspace),{code:'network_config'})
  }
})

test('no pool uses the daemon default, malformed pools never fall back to it',async t=>{
  const dir=await state(t)
  let calls=0
  await createWorkspaceNetwork(dir,spec,async args=>{calls++;assert.deepEqual(args,[])})
  await assert.rejects(createWorkspaceNetwork(dir,spec,async()=>{throw conflict()}),{code:'network_capacity'})
  await assert.rejects(createWorkspaceNetwork(dir,spec,async()=>{throw Object.assign(Error(),{code:'docker_timeout'})}),
    {code:'docker_timeout'})
  await writeFile(join(dir,poolFile),'')
  await assert.rejects(createWorkspaceNetwork(dir,spec,async()=>{calls++}),{code:'network_config'})
  assert.equal(calls,1)
})

test('concurrent starts use distinct networks, only a real overlap can retry',async t=>{
  const dir=await state(t,pool)
  const used=new Set()
  const create=async([flag,subnet])=>{
    assert.equal(flag,'--subnet')
    if(used.has(subnet))throw conflict()
    used.add(subnet)
    return subnet
  }
  const pair=await Promise.all([createWorkspaceNetwork(dir,spec,create),createWorkspaceNetwork(dir,
    {labels:{workspace:'ff111111-aaaa-4000-aaaa-000000000002'}},create)])
  assert.deepEqual(pair.sort(),['10.149.21.0/29','10.149.21.248/29'])
  let calls=0
  const unavailable=Object.assign(Error('unavailable'),{code:'docker_timeout'})
  await assert.rejects(createWorkspaceNetwork(dir,spec,async()=>{calls++;throw unavailable}),unavailable)
  assert.equal(calls,1)
  const attempts=new Set()
  await assert.rejects(createWorkspaceNetwork(dir,spec,async([,subnet])=>{
    assert(!attempts.has(subnet))
    attempts.add(subnet)
    throw conflict()
  }),{code:'network_capacity'})
  assert.equal(attempts.size,32)
})

test('only network creation translates capacity errors, without relaying Docker output',()=>{
  const args=['network','create']
  const exhausted='Error response from daemon: all predefined address pools have been fully subnetted'
  assert.equal(networkError(args,exhausted),'network_capacity')
  assert.equal(networkError(args,'could not find an available, non-overlapping IPv4 address pool among the defaults'),'network_capacity')
  assert.equal(networkError(args,'invalid pool request: Pool overlaps with other one on this address space'),'network_overlap')
  assert.equal(networkError(['network','inspect'],exhausted),undefined)
  assert.equal(networkError(args,'permission denied'),undefined)
})
