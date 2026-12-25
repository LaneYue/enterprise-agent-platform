import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { BlockList } from 'node:net'
import { join } from 'node:path'
import { privateIPv4 } from '../../scheduler/src/deployment.mjs'

export async function startAdminLan(cfg,listener) {
  const config=await readFile(join(cfg.state,'admin-lan.json'),'utf8').catch(error=>{
    if(error.code!=='ENOENT')throw error
  })
  if(config===undefined)return
  const {ip,host=ip,allow}=JSON.parse(config.replace(/^\uFEFF/,''))
  const dns=typeof host==='string' && host.length<=253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) && !host.endsWith('.localhost')
  // Cookies are scoped to hosts, not ports. Never reuse the employee host.
  if(!privateIPv4(ip)||host===cfg.lanIP||(host!==ip&&!dns)||!Array.isArray(allow)||!allow.length)
    throw Error('管理内网配置无效')
  const clients=new BlockList()
  for(const cidr of allow) {
    const [address,bits='32',...rest]=cidr.split('/')
    if(!privateIPv4(address)||rest.length||!/^([1-9]|[12]\d|3[0-2])$/.test(bits)||
      Number(bits)<(address.startsWith('10.')?8:address.startsWith('172.')?12:16))
      throw Error('管理内网来源无效')
    clients.addSubnet(address,Number(bits))
  }
  const cert=await readFile(join(cfg.state,'admin-lan.crt'))
  const key=await readFile(join(cfg.state,'admin-lan.key'))
  const leaf=new X509Certificate(cert)
  if(!(dns?leaf.checkHost(host,{subject:'never'}):leaf.checkIP(ip))||
    Date.now()<leaf.validFromDate.getTime()||Date.now()>=leaf.validToDate.getTime())
    throw Error('管理内网证书无效')
  const origin='https://'+host+':'+cfg.adminPort
  const server=createServer({cert,key,minVersion:'TLSv1.2'},(req,res)=>{
    const peer=req.socket.remoteAddress
    if(!privateIPv4(peer)||!clients.check(peer)){
      res.writeHead(403,{connection:'close'})
      return res.end()
    }
    listener(req,res,origin)
  })
  server.listen(cfg.adminPort,ip)
  await once(server,'listening')
  server.origin=origin
  return server
}
