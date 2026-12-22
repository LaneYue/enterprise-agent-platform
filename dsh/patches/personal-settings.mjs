// Shared by the login adapter and startup repair of previously saved settings.
export function validPersonalValue(ns, field, value, entries) {
  if (ns === 'permission' && field === 'defaultPreset')
    return ['personal', 'read-only', 'workspace-write', 'danger-full-access'].includes(value)
  if (ns === 'agent-preset-registry' && field === 'selectedDefault')
    return typeof value === 'string' && entries().some(entry => {
      // Only live Cordis entries resolve disabled conditions and parent groups.
      const { name, config } = entry.options ?? entry
      return name === '@deepseek-ai/dsh-agent-preset' && config?.id === value && entry.disabled !== true
    })
  if (ns === 'bash-sandbox' && (field === 'timeoutMs' || field === 'maxOutputBytes')) {
    // Use the bundled Bash executor's command timeout and spill budget as upper bounds.
    const max = field === 'timeoutMs' ? 600000 : 64 * 1024 * 1024
    return Number.isSafeInteger(value) && value > 0 && value <= max
  }
  if (ns === 'ui-chat') {
    if (field === 'transcriptView') return ['compact', 'standard', 'detailed', 'verbose'].includes(value)
    if (field === 'collapseTiming') return ['completion', 'next-input'].includes(value)
    if (field === 'foldedReplies') return ['all', 'final'].includes(value)
    if (field === 'performanceUsage') return ['compact', 'detailed'].includes(value)
    return false
  }
  return true
}

// Inlined into the pinned login adapter. The same owner, live session and
// workspace-generation checks as personal connectors guard these RPCs.
export function createPersonalSettings(ownsSession, entries) {
  const fields = new Map([
    ['permission', ['defaultPreset']],
    ['agent-preset-registry', ['selectedDefault']],
    ['agent-loop', ['maxParallelToolCalls']],
    ['bash-sandbox', ['timeoutMs', 'maxOutputBytes']],
    ['subagent', ['maxDepth', 'maxActiveSubagents']],
    ['subagent-model-selection-settings', ['enabled', 'allowedModels', 'defaultModel']],
    ['ui-settings', ['enabled']],
    ['ui-chat', ['transcriptView', 'collapseTiming', 'foldedReplies', 'performanceUsage']],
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
        return args?.ns === 'agent-preset-registry' && !!args.patch && Object.keys(args.patch).length === 1 &&
          validPersonalValue(args.ns, 'selectedDefault', args.patch.selectedDefault, entries)
      case 'settings/mutate': {
        const editable = fields.get(args?.ns)
        return !!editable && Array.isArray(args.ops) && args.ops.length > 0 &&
          args.ops.every(op => (op?.op === 'set' || op?.op === 'unset') &&
            Array.isArray(op.path) && op.path.length === 1 && editable.includes(op.path[0]) &&
            (op.op === 'unset' || validPersonalValue(args.ns, op.path[0], op.value, entries)))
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
