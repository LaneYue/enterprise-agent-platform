// The volume survives container replacements. Keep an existing owner's
// original sandbox and only mark new layouts, without moving any files.
export function loginWorkspace(owner, workspaceRoot, dataDir, sandboxSegment, join, fs) {
  const legacy = name => join(workspaceRoot, sandboxSegment(name))
  if (!owner) return { personalRoot: legacy }
  const marker = join(dataDir, 'default-workspace')
  if (!fs.existsSync(marker)) {
    if (fs.existsSync(legacy(owner))) return { personalRoot: legacy }
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 })
  }
  return {
    title: '默认工作区',
    personalRoot: name => name === owner ? join(workspaceRoot, 'default-workspace') : legacy(name),
  }
}

// Only expose the authenticated user and the directory chosen by the login
// provisioner. Two different names may collapse to the same directory (for
// example, by folding underscores or on case-insensitive filesystems).
export function createOfficeLogin(verify, ownership, personalRoot) {
  return {
    current(headers) {
      const user = verify(headers)
      if (!user) return
      const root = personalRoot(user.username)
      if (!user.isAdmin) {
        for (const name of ownership.knownUsernames()) {
          if (name !== user.username && personalRoot(name).toLowerCase() === root.toLowerCase()) return
        }
      }
      return { ...user, personalRoot: root }
    },
  }
}

// Bundled into the pinned dsh-login build by prepareBrand. Keep this function
// self-contained. The Web bridge must not admit answers until the gateway can
// restrict both question/approval delivery and replies to the session owner.
export function createOfficeInteractions(ownership, peerUser) {
  const types = new Set(['user-questions/request', 'approval/request'])
  let active

  function entitled(frame, peer) {
    if (frame?.type !== 'waterfall' || !types.has(frame.event) ||
        typeof frame.agentId !== 'string' || !frame.agentId) return false
    const owner = ownership.lookup(frame.agentId)
    const user = peerUser(peer)
    // Existing sessions without a login owner are only available to the
    // original local operator. Never assign them to an ordinary account.
    if (!owner) return user === undefined || user.isAdmin === true
    return user?.username === owner
  }

  function install(gateway, registrations = []) {
    if (active) throw new Error('提问和审批服务已经注册。')
    const stack = new DisposableStack()
    try {
      for (const register of registrations) stack.defer(register())
      attach(gateway, stack)
      return () => stack.dispose()
    } catch (error) {
      stack.dispose()
      throw error
    }
  }

  function attach(gateway, stack) {
    const deliver = gateway?.deliverRemoteEvent
    const dispatch = gateway?.dispatchRpc
    if (typeof deliver !== 'function' || typeof dispatch !== 'function' ||
        !(gateway.pendingRemoteEvents instanceof Map) || !(gateway.remoteEventClients instanceof Map)) {
      throw new Error('无法核对提问与审批接口，请检查 DSH 版本。')
    }
    // Cordis creates a new tracing proxy on each service method read.
    // The own descriptors retain the identity needed for checks and teardown.
    const own = key => Object.getOwnPropertyDescriptor(gateway, key)
    function installMethod(key, method) {
      const previous = own(key)
      gateway[key] = method
      stack.defer(() => {
        if (own(key)?.value !== method) return
        if (previous) Object.defineProperty(gateway, key, previous)
        else delete gateway[key]
      })
    }
    function scopedDelivery(pending, client) {
      if (entitled(pending.frame, client.peer)) return deliver.call(this, pending, client)
    }
    async function scopedDispatch(endpoint, payload, signal, peer) {
      if (endpoint === '$events/result') {
        const answer = payload?.args
        const client = this.remoteEventClients.get(answer?.clientId)
        const pending = this.pendingRemoteEvents.get(answer?.eventId)
        // A completed delivery is already an idempotent no-op in DSH.
        if (!client || client.peer !== peer || (pending &&
            (!pending.deliveries.has(client) || !entitled(pending.frame, peer)))) {
          return { ok: false, error: { code: 'forbidden', message: 'No matching interaction', details: {} } }
        }
      }
      return dispatch.apply(this, arguments)
    }
    installMethod('deliverRemoteEvent', scopedDelivery)
    installMethod('dispatchRpc', scopedDispatch)
    active = () => own('deliverRemoteEvent')?.value === scopedDelivery && own('dispatchRpc')?.value === scopedDispatch
    stack.defer(() => { active = undefined })
    if (!active()) throw new Error('提问和审批注册状态异常。')
  }

  return {
    install,
    accepts: request => active?.() === true && request.method === 'POST' &&
      request.url?.split('?')[0] === '/api/$events/result',
  }
}
