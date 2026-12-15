import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { derive } from '../../platform/src/shared.mjs'
import { internalPassword } from '../../platform/src/internal-login.mjs'
import { compose, docker, managedImage } from './deployment.mjs'

const bootstrapSource = readFileSync(new URL('./bootstrap.mjs', import.meta.url), 'utf8')
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const label = 'io.workthink.'
export function problem(code) {
  return Object.assign(new Error(code), {code})
}

export function resources(project, row) {
  if (!/^wt-[a-z][a-z0-9-]{0,20}$/.test(project) ||
      ![row.id, row.owner_id, row.volume_id].every(id => uuid.test(id))) throw problem('invalid_identity')
  return {
    name:project + '-agent-' + row.id,
    network:project + '-net-' + row.id,
    volume:project + '-home-' + row.volume_id,
    labels:{project, owner:row.owner_id, workspace:row.id, volume:row.volume_id},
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
      container.Config.User !== 'workthink') throw problem('container_mismatch')
}

export function createArgs(spec, image) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw problem('invalid_image')
  return ['create', '--pull=never', '--name', spec.name, ...flags(spec), '--network', spec.network,
    '--init', '--user', 'workthink', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--memory', '2g', '--cpus', '2', '--pids-limit', '512',
    '--tmpfs', '/tmp:mode=1777', '--tmpfs', '/var/tmp:mode=1777',
    '-e', 'NARB_DISABLE_NATIVE_CACHE=1', '-e', 'WORKTHINK_MANAGED=1',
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
export async function createPersonal(spec, resolveImage=currentImage, run=docker) {
  const image = await resolveImage()
  try {
    await run(createArgs(spec,image))
    return image
  } catch (error) {
    if (error.code !== 'not_found') throw error
    const next = await resolveImage()
    if (next === image) throw error
    await run(createArgs(spec,next))
    return next
  }
}

export class RuntimeHost {
  constructor(cfg) { this.cfg = cfg }

  async initialize() {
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

  async network(spec) {
    let net = await inspect('network', spec.network)
    if (!net) {
      await docker(['network','create','--driver','bridge', ...flags(spec), spec.network])
      net = await inspect('network', spec.network)
    }
    requireLabels(net.Labels, spec)
    if (net.Driver !== 'bridge' || Object.values(net.Containers ?? {}).some(
      item => item.Name !== spec.name && item.Name !== this.cfg.project + '-gateway-1')) throw problem('network_mismatch')
    if (!net.Containers?.[this.gateway]) {
      // The gateway may have been recreated by Compose during an update.
      const current = await compose(this.cfg, ['ps', '-q', 'gateway'])
      if (!/^[a-f0-9]{12,64}$/.test(current)) throw problem('gateway_missing')
      this.gateway = current
      if (!net.Containers?.[current]) await docker(['network','connect',spec.network,current])
    }
  }

  async wake(row, register) {
    const spec = resources(this.cfg.project, row)
    await this.volume(row, spec, register)
    await this.network(spec)
    let container = await inspect('container', spec.name)
    if (container) {
      verifyContainer(container, spec)
      // A previously provisioned, unchanged Docker ID retains its original
      // image. An unregistered container must match the current build.
      if (container.Id !== row.container_id && container.Image !== await currentImage()) throw problem('image_changed')
    } else {
      const image = await createPersonal(spec)
      container = await inspect('container', spec.name)
      verifyContainer(container, spec)
      if (container.Image !== image) throw problem('image_changed')
      await this.volume(row, spec)
    }
    const starting = !container.State.Running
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
    // Test availability from inside the container, before exposing a route.
    const probe = 'fetch("http://' + address + ':3080/login",{redirect:"error",signal:AbortSignal.timeout(1500)})' +
      '.then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'
    const deadline = Date.now() + 60000
    for (;;) {
      try {
        await docker(['exec', current.Id, '/usr/local/bin/node', '-e', probe], {timeout:4000})
        break
      } catch {
        if (!(await inspect('container', id))?.State.Running) throw problem('start_failed')
        if (Date.now() >= deadline) throw problem('startup_timeout')
        await delay(500)
      }
    }
    const first = !row.provisioned
    const data = {
      intake:{host:this.cfg.project+'-gateway-1',id:row.id,generation:row.generation,
        key:derive(this.cfg.userKey,'ingest',row.id+':'+row.generation)},
      first, employee:{username:row.login, password:internalPassword(this.cfg.userKey,row)},
      ...(first && {admin:{username:'sys_' + row.id.replaceAll('-', '').slice(0,24),
        password:internalPassword(this.cfg.adminKey,row,true)}}),
    }
    try {
      const reply = await docker(['exec','-i',current.Id,'/usr/local/bin/node','--input-type=module','-e',bootstrapSource],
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
    const spec = resources(this.cfg.project, row)
    const container = await inspect('container', spec.name)
    if (container) {
      verifyContainer(container, spec)
      if (container.State.Running) await docker(['stop','--time','15',container.Id])
    }
    // A paused workspace needs no control attachment. Do not carry idle
    // data-plane interfaces across an orderly gateway restart.
    const net = await inspect('network',spec.network)
    if (!net) return
    requireLabels(net.Labels,spec)
    const gateway = await compose(this.cfg,['ps','-q','gateway'])
    if (gateway && net.Containers?.[gateway]) await docker(['network','disconnect',net.Id,gateway])
  }
}
