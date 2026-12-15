import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeWork,automationStatus } from '../../plugins/office-ui/automation.js'

const plan={id:'schedule-1',title:'private',prompt:'do not forward',scheduledAt:'2027-01-01T00:00:00Z',status:'active'}
const state=(...items)=>automationStatus({catalog:async()=>items})
test('only the next occurrence digest and UTC timestamp leave the schedule catalog',async()=>{
  const {occurrence,running}=await state(plan,{...plan,status:'paused'})
  assert.equal(running,false)
  assert.deepEqual(Object.keys(occurrence).sort(),['at','key'])
  assert.match(occurrence.key,/^[0-9a-f]{64}$/)
  assert.equal(occurrence.at,'2027-01-01T00:00:00.000Z')
  assert.equal((await state({...plan,title:'new title'})).occurrence.key,occurrence.key)
  assert.notEqual((await state({...plan,id:'another'})).occurrence.key,occurrence.key)
  assert.notEqual((await state({...plan,scheduledAt:'2027-01-02T00:00:00Z'})).occurrence.key,occurrence.key)
  assert.equal((await state({...plan,status:'paused'})).occurrence,null)
  await assert.rejects(state({...plan,scheduledAt:'invalid'}))
})

test('only a passive timer may sleep, never active work or an unobserved schedule',async()=>{
  const {occurrence}=await state(plan)
  const timer={kind:'schedule'}
  assert.equal(activeWork([timer],occurrence),false)
  assert.equal(activeWork([timer],null),true)
  for(const kind of ['turn','job','subagent','unrecognized']) assert.equal(activeWork([timer,{kind}],occurrence),true)
  assert.equal((await state({...plan,status:'ended',executionActive:true})).running,true)
})
