import { readFile } from 'node:fs/promises'

export const intake=async()=>JSON.parse(await readFile('/tmp/workthink-intake.json','utf8'))

export async function post(config,action,body,extra={},signal) {
  const url='http://'+config.host+':3091/internal/'+config.id+'/'+config.generation+'/'+action
  const timeout=AbortSignal.timeout(action==='snapshot'?45000:3500)
  const result=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+config.key,...extra},body,
    redirect:'error',signal:signal?AbortSignal.any([timeout,signal]):timeout})
  if (!result.ok) throw Object.assign(Error('platform unavailable'),{httpStatus:result.status})
  return result
}

export async function requestSkills(action,name,signal) {
  const config=await intake()
  return (await post(config,action,name,{},signal)).json()
}
