// Executed inside the verified personal container, with only a workspace
// grant on stdin. This code never receives the provider's API key.
import { Context } from '@deepseek-ai/cordis'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const home = process.env.WORKTHINK_HOME
if (process.env.WORKTHINK_MANAGED!=='1' || home!=='/home/workthink/.workthink') throw Error('unmanaged')
const {access,port,managed,restore,live} = JSON.parse(readFileSync(0,'utf8'))
if(live) {
  const target='/tmp/workthink-official.json'
  const tmp=target+'.'+randomUUID()
  writeFileSync(tmp,JSON.stringify({access}),{flag:'wx',mode:0o600})
  renameSync(tmp,target)
  console.log('configured')
  process.exit(0)
}
const path = join(home,'profiles/web/workthink-local.yml')
const begin = '# workthink managed model begin\n'
const end = '# workthink managed model end\n'
if (!lstatSync(path).isFile()) throw Error('unexpected profile')
const existing = readFileSync(path,'utf8')
const at = existing.indexOf(begin)
if ((at>=0 && (!existing.endsWith(end) || at!==existing.lastIndexOf(begin))) ||
    (at<0 && existing.includes(end))) throw Error('profile has conflicting model settings')
const base = at<0 ? existing : existing.slice(0,at)
const store = new LocalCredentialProvider(new Context(),{dshHome:home,watch:false})
let next = base
if (access) {
  if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('invalid port')
  if (/^\s*-\s+id:\s*['"]?(llm-deepseek|session-log-deepseek)\b/m.test(base)) throw Error('model configuration exists')
  const prefix=base+(base.endsWith('\n')?'':'\n')+begin
  if(managed) {
    if (/^\s*-\s+id:\s*['"]?(llm-pi-ai|agent-default-model)\b/m.test(base)) throw Error('model configuration exists')
    const providers={}
    for(const {binding,protocol,label,models} of managed.routes) {
      const url='http://host.docker.internal:'+port+'/provider/'+binding
      providers['wt-'+binding]={displayName:label,apiKeyEnv:'WORKTHINK_MODEL_ACCESS',
        api:protocol,baseURL:protocol==='openai-completions'?url+'/v1':url,models}
    }
    const [binding,...model]=managed.preferred.split('/')
    // JSON is a YAML flow mapping. Never interpolate admin text into YAML.
    next=prefix+[
      '- id: llm-pi-ai',
      '  config: '+JSON.stringify({providers}),
      '- id: agent-default-model',
      '  config: '+JSON.stringify({provider:'wt-'+binding,model:model.join('/')}),
      '- id: session-log-deepseek',
      '  config: {enabled: false}',
      '',
    ].join('\n')+end
  } else next = prefix + [
    '- id: llm-deepseek',
    '  config:',
    '    baseURL: "http://host.docker.internal:' + port + '/anthropic"',
    '    apiKeyEnv: WORKTHINK_MODEL_ACCESS',
    '- id: session-log-deepseek',
    '  config:',
    '    enabled: false',
    '',
  ].join('\n') + end
  await store.set('WORKTHINK_MODEL_ACCESS',access)
} else {
  await store.unset('WORKTHINK_MODEL_ACCESS')
  if(restore){
    await store.unset('WORKTHINK_ROUTE_ACCESS')
    await store.unset('WORKTHINK_OFFICIAL_ACCESS')
  }
}
if (next!==existing) {
  const tmp=path+'.'+randomUUID()+'.tmp'
  writeFileSync(tmp,next,{mode:0o600,flag:'wx'})
  renameSync(tmp,path)
}
console.log('configured')
