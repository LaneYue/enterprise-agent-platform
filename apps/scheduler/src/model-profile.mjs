// Executed inside the verified personal container, with only a workspace
// grant on stdin. This code never receives the provider's API key.
import { Context } from '@deepseek-ai/cordis'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// Validate the expected host publication, not just a reused container ID.
export function verifyIntake(expected,intake) {
  if(!expected||!expected.id||!Number.isSafeInteger(expected.generation)||
    intake?.id!==expected.id||intake.generation!==expected.generation) throw Error('workspace changed')
}

export function managedProfile(managed,port) {
  const providers={}
  for(const {binding,protocol,label,config,models} of managed.routes) {
    const url='http://host.docker.internal:'+port+'/provider/'+binding
    providers['wt-'+binding]={...config,displayName:label,apiKeyEnv:'WORKTHINK_MODEL_ACCESS',
      api:protocol,baseURL:protocol==='openai-completions'?url+'/v1':url,models}
  }
  // JSON is a YAML flow mapping. Never interpolate admin text into YAML.
  const lines=['- id: llm-pi-ai','  config: '+JSON.stringify({providers})]
  // A disabled preference does not pick a different supplier on rollback.
  if(managed.preferred) {
    const [binding,...model]=managed.preferred.split('/')
    lines.push('- id: agent-default-model',
      '  config: '+JSON.stringify({provider:'wt-'+binding,model:model.join('/')}))
  }
  return [...lines,'- id: session-log-deepseek','  config: {enabled: false}',''].join('\n')
}

async function configure() {
  const home = process.env.WORKTHINK_HOME
  if (process.env.WORKTHINK_MANAGED!=='1' || home!=='/home/workthink/.workthink') throw Error('unmanaged')
  const {access,port,managed,restore,live,expected} = JSON.parse(readFileSync(0,'utf8'))
  if(live||expected) {
    // This check runs in the container after docker exec has resolved the ID.
    // Offline rollback and restore operations have no running intake file.
    const intake=JSON.parse(readFileSync('/tmp/workthink-intake.json','utf8'))
    verifyIntake(expected,intake)
  }
  if(live) {
    const target='/tmp/workthink-official.json'
    const tmp=target+'.'+randomUUID()
    writeFileSync(tmp,JSON.stringify({access}),{flag:'wx',mode:0o600})
    renameSync(tmp,target)
    return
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
      next=prefix+managedProfile(managed,port)+end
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
}

if(import.meta.main) {
  await configure()
  console.log('configured')
}
