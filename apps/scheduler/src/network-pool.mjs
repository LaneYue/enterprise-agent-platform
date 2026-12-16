import { isIPv4 } from 'node:net'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// A dedicated /24 is optional and local to one deployment. Only creation
// reads it. Waking or rolling back an existing network never renumbers it.
export const poolFile='workspace-network.cidr'
const failure=code=>Object.assign(new Error(code),{code})

export function subnetChoices(cidr,workspace) {
  const base=cidr.trim().split('/')[0]
  const [a,b,c,d]=base.split('.').map(Number)
  if(!isIPv4(base)||cidr.trim()!==base+'/24'||d!==0||
    !(a===10||a===172&&b>=16&&b<=31||a===192&&b===168))
    throw failure('network_config')
  // Keep a separate bridge for each employee. A /29 fits Docker's gateway,
  // the platform gateway and a single workspace with capacity to spare.
  const first=parseInt(workspace.slice(0,2),16)%32
  return Array.from({length:32},(_,n)=>[a,b,c,((first+n)%32)*8].join('.')+'/29')
}

export async function createWorkspaceNetwork(state,spec,create) {
  let cidr
  try {cidr=await readFile(join(state,poolFile),'utf8')}
  catch(error) {
    if(error.code!=='ENOENT')throw failure('network_config')
    try {return await create([])}
    catch(cause) {
      if(cause.code==='network_overlap')throw failure('network_capacity')
      throw cause
    }
  }
  // Concurrent starts can choose the same slot. The daemon commits the
  // allocation atomically. Only an address collision permits another try.
  for(const subnet of subnetChoices(cidr,spec.labels.workspace)) {
    try {return await create(['--subnet',subnet])}
    catch(error) {if(error.code!=='network_overlap')throw error}
  }
  throw failure('network_capacity')
}

export function networkError(args,stderr) {
  if(args[0]!=='network'||args[1]!=='create')return
  if(/pool overlaps with other one on this address space/i.test(stderr))return 'network_overlap'
  if(/all predefined address pools have been fully subnetted|could not find an available,? non-overlapping IPv4 address pool/i.test(stderr))
    return 'network_capacity'
}
