import { createHash } from 'node:crypto'

// DSH retains the title, instructions, timezone, recurrence and delivery
// target. Only the earliest pending occurrence is needed outside the home.
export async function automationStatus(schedule) {
  const items=await schedule.catalog()
  const running=items.some(item=>item.executionActive)
  const item=items.find(entry=>entry.status==='active')
  if (!item) return {running,occurrence:null}
  if (!item.id||!Number.isFinite(Date.parse(item.scheduledAt)))
    throw Error('Incomplete schedule observation')
  const at=new Date(item.scheduledAt).toISOString()
  const key=createHash('sha256').update(item.id+'\0'+at).digest('hex')
  return {running,occurrence:{at,key}}
}

export function activeWork(activity,occurrence) {
  // DSH marks even a future timer as an archive blocker. A cold home is
  // not an archived session. Ignore only a timer observed in a valid
  // catalog. Turns, queued work, child agents and jobs still veto sleep.
  return activity.some(entry=>entry.kind!=='schedule'||!occurrence)
}
