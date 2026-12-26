import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { derive } from '../../platform/src/shared.mjs'
import { internalPassword, internalUsername } from '../../platform/src/internal-login.mjs'
import { availableModels } from '../../platform/src/model-grants.mjs'
import { officialAccess, relayPort, workspaceModelAccess } from './model-relay.mjs'
import { createWorkspaceNetwork } from './network-pool.mjs'
import { proxyArgs, readWorkspaceProxy, workspaceProxyEnv } from './workspace-proxy.mjs'
import { compose, docker, managedImage } from './deployment.mjs'

const bootstrapSource = readFileSync(new URL('./bootstrap.mjs', import.meta.url), 'utf8')
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const label = 'io.workthink.'
export function problem(code) {
  return Object.assign(new Error(code), {code})
}

export function resources(project, row, relayBridge) {
  if (!/^wt-[a-z][a-z0-9-]{0,20}$/.test(project) ||
      ![row.id, row.owner_id, row.volume_id].every(id => uuid.test(id))) throw problem('invalid_identity')
  return {
    name:project + '-agent-' + row.id,
    network:project + '-net-' + row.id,
    volume:project + '-home-' + row.volume_id,
    labels:{project, owner:row.owner_id, workspace:row.id, volume:row.volume_id}, relayBridge,
  }
}

export function requireLabels(labels, spec) {
  for (const [key, value] of Object.entries(spec.labels)) {
    if (!labels || labels[label + key] !== value) throw problem('identity_mismatch')
  }
}

const flags = spec => Object.entries(spec.labels).flatMap(([key,value]) => ['--label', label + key + '=' + value])

export async function inspect(kind, name) {
  try {
    return JSON.parse(await docker([kind, 'inspect', name]))[0]
  } catch (error) {
    if (error.code === 'not_found') return null
    throw error
  }
}

export function verifyContainer(container, spec) {
  requireLabels(container.Config.Labels, spec)
  const mounts = container.Mounts.filter(m => m.Type !== 'tmpfs')
  const host = container.HostConfig
  if (mounts.length !== 1 || mounts[0].Name !== spec.volume || mounts[0].Type !== 'volume' ||
      mounts[0].Destination !== '/home/workthink' || !mounts[0].RW || host.Privileged ||
      !host.ReadonlyRootfs || !host.CapDrop?.includes('ALL') || host.CapAdd?.length ||
      host.Devices?.length || host.PidMode || host.IpcMode === 'host' ||
      host.Memory !== 2 * 1024 ** 3 || host.NanoCpus !== 2e9 || host.PidsLimit !== 512 ||
      !host.SecurityOpt?.some(value => ['no-new-privileges:true','no-new-privileges'].includes(value)) ||
      Object.keys(host.PortBindings ?? {}).length || host.NetworkMode !== spec.network ||
      Object.keys(container.NetworkSettings.Networks).some(n => n !== spec.network) ||
      (spec.relayBridge && !(host.ExtraHosts ?? []).includes('host.docker.internal:' + spec.relayBridge)) ||
      container.Config.User !== 'workthink') throw problem('container_mismatch')
}

export function createArgs(spec, image, relayBridge) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw problem('invalid_image')
  return ['create', '--pull=never', '--name', spec.name, ...flags(spec), '--network', spec.network,
    ...(relayBridge?['--add-host','host.docker.internal:'+relayBridge]:[]),
    '--init', '--user', 'workthink', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--memory', '2g', '--cpus', '2', '--pids-limit', '512',
    '--tmpfs', '/tmp:mode=1777', '--tmpfs', '/var/tmp:mode=1777',
    '-e', 'NARB_DISABLE_NATIVE_CACHE=1', '-e', 'WORKTHINK_MANAGED=1',
    '-e', 'WORKTHINK_OFFICE_EDITOR=' + (process.env.WORKTHINK_OFFICE_EDITOR === 'superdoc' ? 'superdoc' : 'native'),
    '--mount', 'type=volume,source=' + spec.volume + ',target=/home/workthink',
    image]
}

async function currentImage() {
  const image = await inspect('image', managedImage)
  if (!image) throw problem('image_missing')
  return image.Id
}

// The local tag can move during a build. Pin each create, not the lifetime
// of the scheduler. Retry only if Docker no longer has that exact image.
export async function createPersonal(spec, resolveImage=currentImage, run=docker, relayBridge) {
  const image = await resolveImage()
  try {
    await run(createArgs(spec,image,relayBridge))
    return image
  } catch (error) {
    if (error.code !== 'not_found') throw error
    const next = await resolveImage()
    if (next === image) throw error
    await run(createArgs(spec,next,relayBridge))
    return next
  }
}

// Rollback may revive an image that predates live provider registration.
// Render *today's* effective grants into that image's static format before
// starting it. Never revive the bearer or the permissions from an old file.
async function prepareLegacyProfile(cfg,pool,row,spec) {
  if(!row.provisioned)return
  const managed=await availableModels(pool,row.owner_id)
  const official=await officialAccess(cfg,row)
  const options=managed.routes.length?
    {access:workspaceModelAccess(cfg,row),managed:{preferred:managed.preferred,routes:managed.routes}}:
    {access:official}
  const script=readFileSync(new URL('./model-profile.mjs',import.meta.url),'utf8')
  const reply=await docker(['run','--rm','-i','--network','none','--user','workthink','--pull=never',
    '--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--mount','type=volume,source='+spec.volume+',target=/home/workthink',
    '-e','WORKTHINK_MANAGED=1','--entrypoint','/usr/local/bin/node',managedImage,
    '--input-type=module','-e',script],{input:JSON.stringify({...options,port:await relayPort(cfg)})})
  if(reply!=='configured')throw problem('account_check')
}

export class RuntimeHost {
  constructor(cfg,pool) { this.cfg = cfg; this.pool=pool }

  async initialize() {
    if (this.cfg.relayBridge) {
      // A LAN interface must never be used as the managed container endpoint.
      const bridge=await inspect('network','bridge')
      if (bridge?.Driver!=='bridge' || !bridge.IPAM.Config.some(net=>net.Gateway===this.cfg.relayBridge))
        throw problem('network_config')
    }
    this.gateway = await compose(this.cfg, ['ps', '-q', 'gateway'])
    if (!/^[a-f0-9]{12,64}$/.test(this.gateway)) throw problem('gateway_missing')
  }

  async volume(row, spec, register) {
    let volume = await inspect('volume', spec.volume)
    if (!volume) {
      if (row.volume_registered || row.provisioned || !register) throw problem('volume_missing')
      await docker(['volume', 'create', ...flags(spec), spec.volume])
      volume = await inspect('volume', spec.volume)
    }
    requireLabels(volume?.Labels, spec)
    if (volume.Driver !== 'local' || Object.keys(volume.Options ?? {}).length) throw problem('volume_mismatch')
    if (!row.volume_registered) {
      await register()
      row.volume_registered = true
    }
  }

  async network(spec, {attach=true}={}) {
    let net = await inspect('network', spec.network)
    if (!net) {
      await createWorkspaceNetwork(this.cfg.state,spec,options=>
        docker(['network','create','--driver','bridge',...options,...flags(spec),spec.network]))
      net = await inspect('network', spec.network)
    }
    requireLabels(net.Labels, spec)
    if (net.Driver !== 'bridge' || Object.values(net.Containers ?? {}).some(
      item => item.Name !== spec.name && item.Name !== this.cfg.project + '-gateway-1')) throw problem('network_mismatch')
    if (attach && !net.Containers?.[this.gateway]) {
      // The gateway may have been recreated by Compose during an update.
      const current = await compose(this.cfg, ['ps', '-q', 'gateway'])
      if (!/^[a-f0-9]{12,64}$/.test(current)) throw problem('gateway_missing')
      this.gateway = current
      if (!net.Containers?.[current]) {
        await docker(['network','connect',spec.network,current])
        net = await inspect('network', spec.network)
      }
    }
    return net
  }

  // Upgrades must pin the same image and runtime settings for sleeping homes
  // as for live ones, without a login, a gateway attachment or a task wake.
  async createStopped(row, spec, net, resolveImage=currentImage) {
    const port=await relayPort(this.cfg)
    if(!port)throw problem('account_check')
    const proxyConfig = await readWorkspaceProxy(this.cfg.state)
    const workspaceBridge = (net.IPAM?.Config ?? []).map(item => item?.Gateway).filter(Boolean)
    const proxy = proxyArgs(workspaceProxyEnv(proxyConfig, {
      project: this.cfg.project,
      relayBridge: this.cfg.relayBridge,
      workspaceBridge,
      lanIP: this.cfg.lanIP,
    }))
    const oauthOrigin = this.cfg.lanIP
      ? this.cfg.origin + '/w-' + row.id
      : 'http://w-' + row.id + '.localhost:' + this.cfg.port
    const image = await createPersonal(spec,resolveImage,args=>docker([
      ...args.slice(0,-1),'-e','WORKTHINK_RELAY_PORT='+port,
      ...(this.cfg.project===process.env.WORKTHINK_OFFLINE_LAB && /^wt-qa[a-f0-9]{18}$/.test(this.cfg.project)
        ? ['-e','WORKTHINK_OFFLINE_LAB=1'] : []),
      '-e','WORKTHINK_CONNECTOR_OWNER='+internalUsername(row),
      '-e','WORKTHINK_OAUTH_ORIGIN='+oauthOrigin,...proxy,args.at(-1)]),this.cfg.relayBridge)
    const container = await inspect('container', spec.name)
    verifyContainer(container, spec)
    if (container.Image !== image) throw problem('image_changed')
    await this.volume(row, spec)
    return container
  }

  async wake(row, register) {
    const spec = resources(this.cfg.project, row, this.cfg.relayBridge)
    await this.volume(row, spec, register)
    const net = await this.network(spec)
    let container = await inspect('container', spec.name)
    if (container) {
      verifyContainer(container, spec)
      // A previously provisioned, unchanged Docker ID retains its original
      // image. An unregistered container must match the current build.
      if (container.Id !== row.container_id && container.Image !== await currentImage()) throw problem('image_changed')
    } else {
      container = await this.createStopped(row, spec, net)
    }
    const starting = !container.State.Running
    if(starting&&container.Config.Labels?.['io.workthink.live-models']!=='1')
      await prepareLegacyProfile(this.cfg,this.pool,row,spec)
    if (starting) await docker(['start', container.Id])
    try {
      return await this.ready(row,spec,container.Id)
    } catch (error) {
      // If this attempt started an instance but failed to initialize its
      // account, keep the volume and take that unpublished instance offline.
      if (starting) await docker(['stop','--time','10',container.Id]).catch(()=>{})
      throw error
    }
  }

  async ready(row,spec,id) {
    const current = await inspect('container', spec.name)
    verifyContainer(current, spec)
    if (current.Id !== id) throw problem('identity_mismatch')
    const address = current.NetworkSettings.Networks[spec.network]?.IPAddress
    if (!address || !current.State.Running) throw problem('start_failed')
    const directProbeEnv = ['-e', 'HTTP_PROXY=', '-e', 'http_proxy=', '-e', 'HTTPS_PROXY=', '-e', 'https_proxy=']
    // Test availability from inside the container, before exposing a route.
    const probe = 'fetch("http://' + address + ':3080/login",{redirect:"error",signal:AbortSignal.timeout(1500)})' +
      '.then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'
    const deadline = Date.now() + 60000
    for (;;) {
      try {
        await docker(['exec', ...directProbeEnv, current.Id, '/usr/local/bin/node', '-e', probe], {timeout:4000})
        break
      } catch {
        if (!(await inspect('container', id))?.State.Running) throw problem('start_failed')
        if (Date.now() >= deadline) throw problem('startup_timeout')
        await delay(500)
      }
    }
    const first = !row.provisioned
    const data = {
      official:await officialAccess(this.cfg,row),
      intake:{host:this.cfg.project+'-gateway-1',id:row.id,generation:row.generation,
        bridge:current.NetworkSettings.Networks[spec.network].Gateway,
        models:{access:workspaceModelAccess(this.cfg,row),port:await relayPort(this.cfg)},
        key:derive(this.cfg.userKey,'ingest',row.id+':'+row.generation)},
      first, employee:{username:internalUsername(row), password:internalPassword(this.cfg.userKey,row)},
      ...(first && {admin:{username:'sys_' + row.id.replaceAll('-', '').slice(0,24),
        password:internalPassword(this.cfg.adminKey,row,true)}}),
    }
    try {
      const reply = await docker(['exec','-i',...directProbeEnv,current.Id,'/usr/local/bin/node','--input-type=module','-e',bootstrapSource],
        {input:JSON.stringify(data), timeout:30000})
      if (reply !== 'ready') {
        if (/^unavailable \d{3}(,\d{3}){0,9}$/.test(reply)) console.error('DSH bootstrap',reply)
        throw problem('account_check')
      }
    } catch { throw problem('account_check') }
    const checked = await inspect('container',id)
    if (!checked?.State.Running || checked.State.StartedAt !== current.State.StartedAt ||
        checked.NetworkSettings.Networks[spec.network]?.IPAddress !== address) throw problem('start_failed')
    verifyContainer(checked,spec)
    return {container:id, address, started:checked.State.StartedAt}
  }

  async stop(row) {
    const spec = resources(this.cfg.project, row, this.cfg.relayBridge)
    const container = await inspect('container', spec.name)
    if (container) {
      verifyContainer(container, spec)
      if (container.State.Running) await docker(['stop','--time','15',container.Id])
    }
    await this.detachIdle(spec)
  }

  // An unexpected exit can also leave a stale interface on the gateway.
  // Wake reconnects this workspace before starting the employee container.
  async detachIdle(spec) {
    const net = await inspect('network',spec.network)
    if (!net) return
    requireLabels(net.Labels,spec)
    const gateway = await compose(this.cfg,['ps','-q','gateway'])
    if (!gateway || !net.Containers?.[gateway]) return
    if (Object.keys(net.Containers).length !== 1) throw problem('network_mismatch')
    await docker(['network','disconnect',net.Id,gateway])
  }
}
