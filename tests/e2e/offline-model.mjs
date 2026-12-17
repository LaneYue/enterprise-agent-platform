import { readFile } from 'node:fs/promises'
import { docker } from '../../apps/scheduler/src/deployment.mjs'

// Offline test plugin for one disposable QA workspace, never a live home.
export async function installAdapter(lab,row,kind) {
  if(!/^qa[a-f0-9]{18}$/.test(lab.cfg.stack) || !['automation','data','mcp','delivery','packages','apps'].includes(kind)) throw Error('Invalid test lab')
  const fake=await readFile(new URL(kind+'-adapter.mjs',import.meta.url),'utf8')
  const setup=[
    "import {mkdirSync,writeFileSync,appendFileSync} from 'node:fs'",
    "const dir=process.env.WORKTHINK_HOME+'/profiles/web'",
    "const mock=dir+'/node_modules/workthink-qa-model'",
    "mkdirSync(mock,{recursive:true})",
    "writeFileSync(mock+'/package.json',JSON.stringify({name:'workthink-qa-model',type:'module',exports:'./index.js'}))",
    "writeFileSync(mock+'/index.js',"+JSON.stringify(fake)+")",
    "appendFileSync(dir+'/workthink-local.yml',"+JSON.stringify([
      '- id: agent-default-model','  config:','    provider: test-plan','    model: local',
      '- insert:','    - id: qa-model','      name: workthink-qa-model','',
    ].join('\n'))+')',
  ].join('\n')
  await docker(['exec','-i',row.container_id,'node','--input-type=module'],{input:setup})
}
