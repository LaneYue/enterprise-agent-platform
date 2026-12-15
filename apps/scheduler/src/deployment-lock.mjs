import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// PostgreSQL locks cannot cover starting a temporary database or stopping
// it afterwards. Key this host lock by Compose project, even across checkouts.
// Upgrade and rollback re-enter it for their own nested backup and startup.
const owner=new AsyncLocalStorage()
export async function withDeploymentLock({project},task) {
  if(!/^wt-[a-z][a-z0-9-]{0,20}$/.test(project)) throw Error('请使用小写字母开头的独立部署标识。')
  const held=owner.getStore()
  if(held?.project===project&&held.server.listening) return task()
  const name='workthink-maintenance-'+project
  const path=process.platform==='win32'?'\\\\.\\pipe\\'+name:
    process.platform==='linux'?'\0'+name:join(tmpdir(),name+'.sock')
  const server=createServer(socket=>socket.destroy())
  try {
    await new Promise((resolve,reject)=>{
      server.once('error',reject)
      server.listen({path,exclusive:true},resolve)
    })
  } catch {
    throw Error('无法独占此部署，请确认没有其他启动、备份或升级操作后重试。')
  }
  try {return await owner.run({project,server},task)}
  finally {await new Promise(resolve=>server.close(resolve))}
}
