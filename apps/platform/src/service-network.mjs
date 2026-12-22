import dns from 'node:dns'
import { BlockList, isIP } from 'node:net'
import { Agent, fetch } from 'undici'

const blocked=new BlockList(),loopback=new BlockList()
for(const [address,bits] of [['0.0.0.0',8],['169.254.0.0',16],['224.0.0.0',3],['100.100.100.200',32],
  ['::',128],['fe80::',10],['ff00::',8],['fd00:ec2::254',128]]) {
  blocked.addSubnet(address,bits,isIP(address)===6?'ipv6':'ipv4')
}
loopback.addSubnet('127.0.0.0',8)
loopback.addAddress('::1','ipv6')
const contains=(list,address)=>list.check(address,isIP(address)===6?'ipv6':'ipv4')

// Literal IPs skip socket lookup. Only explicitly local models may use loopback.
export function validModelTarget(url,cfg={},pool) {
  const host=url.hostname.replace(/^\[|\]$/g,'')
  const port=Number(url.port||(url.protocol==='https:'?443:80))
  if(!port||[2375,2376,3080,3090,3091,5432,cfg.port,cfg.adminPort,cfg.relayPort,pool?.options?.port].includes(port))return false
  if(host==='localhost'||contains(loopback,host))return port>=1024
  return !contains(blocked,host)
}

// Check every answer on the socket's lookup, without resolving the host twice.
export function resolveServer(host,options,done,local=false) {
  dns.lookup(host,{...options,all:true},(err,addresses)=>{
    if(err||!addresses?.length||addresses.some(({address})=>
      contains(blocked,address)||contains(loopback,address)!==local))return done(Error('Service address unavailable'))
    if(options.all)return done(null,addresses)
    done(null,addresses[0].address,addresses[0].family)
  })
}

const modelDispatcher=new Agent({connect:{
  lookup:(host,options,done)=>resolveServer(host,options,done,host==='localhost')
}})

export const fetchModel=(url,options)=>fetch(url,{...options,dispatcher:modelDispatcher,redirect:'error'})
