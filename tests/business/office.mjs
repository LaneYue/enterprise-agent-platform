import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { managedImage } from '../../apps/scheduler/src/deployment.mjs'

// Exercise the exact installed helper. No model, employee home, host path or
// network is needed. The fixture lives entirely in this container's tmpfs.
const input=readFileSync(new URL('test_office.py',import.meta.url))
const result=spawnSync('docker',['run','--rm','-i','--network','none','--read-only','--cap-drop','ALL',
  '--security-opt','no-new-privileges','--tmpfs','/tmp:mode=1777,size=256m','--workdir','/tmp',
  '--entrypoint','/opt/workthink/office-env/bin/python',managedImage,'-I','-B','-'],
  {input,stdio:['pipe','inherit','inherit'],timeout:120000})
if(result.error) throw result.error
process.exitCode=result.status??1
