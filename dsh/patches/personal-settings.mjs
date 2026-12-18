// Inlined into the pinned login adapter. The same owner, live session and
// workspace-generation checks as personal connectors guard these RPCs.
export function createPersonalSettings(ownsSession) {
  const fields = new Map([
    ['permission', ['defaultPreset']],
    ['agent-preset-registry', ['selectedDefault']],
    ['agent-loop', ['maxParallelToolCalls']],
    ['bash-sandbox', ['timeoutMs', 'maxOutputBytes']],
    ['subagent', ['maxDepth', 'maxActiveSubagents']],
    ['subagent-model-selection-settings', ['enabled', 'allowedModels', 'defaultModel']],
    ['ui-settings', ['enabled']],
  ])
  const endpoints = new Set([
    'settings/describe', 'settings/mutate', 'settings/update',
    'agentPresets/list', 'agentPresets/read', 'agentPresets/composed', 'agentPresets/select',
    // Also intercept the two provider configuration calls allowed in stock
    // shared login. The employee model picker uses models/catalog instead.
    'llm/discoverModels', 'llm/listConfigurableProviders',
  ])
  function rpc(endpoint, args) {
    switch (endpoint) {
      case 'agentPresets/list':
      case 'settings/describe':
        return true
      case 'agentPresets/read':
        return typeof args?.agentPreset === 'string'
      case 'agentPresets/select':
      case 'agentPresets/composed':
        return typeof args?.agentId === 'string' && ownsSession(args.agentId)
      case 'settings/update':
        return args?.ns === 'agent-preset-registry' && typeof args.patch?.selectedDefault === 'string' &&
          Object.keys(args.patch).length === 1
      case 'settings/mutate': {
        const editable = fields.get(args?.ns)
        return !!editable && Array.isArray(args.ops) && args.ops.length > 0 &&
          args.ops.every(op => (op?.op === 'set' || op?.op === 'unset') &&
            Array.isArray(op.path) && op.path.length === 1 && editable.includes(op.path[0]))
      }
      default:
        return false
    }
  }
  function scopeResult(endpoint, result) {
    // The native schemas validate values and revisions. Keep their actionable
    // conflict/validation responses, but don't publish other namespaces.
    if (!result.ok || endpoint !== 'settings/describe') return result
    const { writable, namespaces } = result.value
    return { ok: true, value: { writable, hasDocument: false,
      namespaces: namespaces.filter(row => fields.has(row.ns)) } }
  }
  return { endpoints, rpc, scopeResult }
}
