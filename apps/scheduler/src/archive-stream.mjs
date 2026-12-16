import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'

export class ArchiveTimeout extends Error {
  constructor() {super('备份或恢复数据流长时间无进展，已停止操作。')}
}

async function stop(runner) {
  const closed=runner.exit.then(()=>true,()=>true)
  for(const signal of ['SIGTERM','SIGKILL']) {
    if(runner.child.exitCode==null) runner.child.kill(signal)
    if(await Promise.race([closed,delay(3000,false,{ref:false})])) break
  }
  // A losing Docker client may leave the one-off helper running.
  await runner.cleanup?.().catch(()=>{})
}

// A large healthy transfer can run as long as necessary. Measure progress
// after encryption/decryption and separately bound the wait for child exit.
export async function archiveStream(runner,source,cipher,sink,{idleMs=60000,exitMs=120000}={}) {
  const abort=new AbortController()
  let alarm,expired,settled=false
  const timeout=new Promise((_,reject)=>{expired=()=>reject(new ArchiveTimeout())})
  alarm=setTimeout(expired,idleMs)
  const watch=new Transform({transform(chunk,encoding,done){
    alarm.refresh()
    done(null,chunk)
  }})
  const pipe=pipeline(source,cipher,watch,sink,{signal:abort.signal}).then(()=>{
    if(settled) return
    clearTimeout(alarm)
    alarm=setTimeout(expired,exitMs)
  })
  try {
    await Promise.race([Promise.all([runner?.exit,pipe]),timeout])
  } catch(error) {
    abort.abort()
    if(runner) await stop(runner)
    throw error
  } finally {settled=true;clearTimeout(alarm)}
}
