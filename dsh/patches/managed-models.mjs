// Pinned DSH 0.3.0-rc.1. Each Web preset owns an isolated compaction
// backend. Keep its immutable defaults and read the catalog's current
// modelPolicies at the same point DSH resolves a target (including switches).
// No request or compaction algorithm is replaced.
function compactionConfig(ctx, defaults) {
  if (process.env.WORKTHINK_MANAGED !== '1') return defaults
  return Object.freeze({
    ...defaults,
    get modelPolicies() {
      return ctx.get('workthinkCatalog')?.policies(defaults) ?? defaults.modelPolicies
    },
  })
}

// A single DSH provider can host models with disjoint effort lists. Attach
// the defaults to its immutable registration snapshot so a refresh cannot
// combine old requests with options from the next generation.
function modelDefaults(provider, profile) {
  if (process.env.WORKTHINK_MANAGED !== '1' || !/^wt-[a-f0-9-]{36}$/.test(provider) ||
      !['WORKTHINK_ROUTE_ACCESS', 'WORKTHINK_MODEL_ACCESS'].includes(profile.apiKeyEnv)) return
  const defaults = new Map()
  for (const model of profile.models ?? []) {
    const levels = model.reasoningEfforts
    const reasoning = levels && [model.reasoning, profile.reasoning, 'medium', 'low', 'minimal', 'high', 'xhigh', 'max']
      .find(level => level && level !== 'off' && Object.hasOwn(levels, level))
    defaults.set(model.id, { reasoning: reasoning || undefined, sampling: model.sampling })
  }
  // The native provider-wide fallback would also affect text-only models.
  return { reasoning: undefined, workthinkDefaults: defaults }
}

// Native temperature serialization still decides when the field is legal.
// pi-ai merges samplingParams last, so never pass an arbitrary dictionary.
function samplingOptions(profile, model, options, reasoning) {
  if (process.env.WORKTHINK_MANAGED !== '1' || options.purpose !== undefined) return
  const sampling = profile.workthinkDefaults?.get(model.id)?.sampling
  if (!sampling) return
  const extra = {}
  if (options.temperature === undefined && Number.isFinite(sampling.temperature)) {
    extra.temperature = sampling.temperature
  }
  if (model.api === 'openai-completions') {
    const params = {}
    for (const field of ['top_p', 'frequency_penalty', 'presence_penalty', 'repetition_penalty']) {
      if (Number.isFinite(sampling[field])) params[field] = sampling[field]
    }
    if (Object.keys(params).length) extra.samplingParams = params
  } else if (model.api === 'anthropic-messages') {
    if (reasoning !== undefined && reasoning !== 'off') return
    if (options.temperature === undefined && extra.temperature === undefined && Number.isFinite(sampling.top_p)) {
      extra.onPayload = body => {
        if (body.temperature !== undefined || body.top_p !== undefined ||
            (body.thinking && body.thinking.type !== 'disabled')) return
        return { ...body, top_p: sampling.top_p }
      }
    }
  }
  return extra
}

const inline = fn => '(' + fn.toString().replaceAll('\r\n', '\n') + ')'

export function managedCompaction(js, replace) {
  return replace(js, 'this.config = resolveConfig(config);',
    'this.config = ' + inline(compactionConfig) + '(ctx, resolveConfig(config));')
}

export function managedPiAi(js, replace) {
  const anchor = 'configuredMaxTokens: catalog?.configuredMaxTokens ?? /* @__PURE__ */ new Map(),'
  js = replace(js, anchor, anchor + '\n\t\t\t...' + inline(modelDefaults) + '(provider, source),')
  // A retained personal profile must not add providers to the managed picker.
  const publish = 'profiles.set(provider, profile);'
  js = replace(js, publish, 'if (process.env.WORKTHINK_MANAGED === "1" && !(profile.workthinkDefaults instanceof Map)) return;\n\t\t' + publish)
  const level = 'const defaultLevel = profile.reasoning === void 0 ? impliedReasoningLevel(resolvedModel) : describableReasoningLevel(resolvedModel, profile.reasoning);'
  js = replace(js, level, 'const defaultLevel = (profile.workthinkDefaults instanceof Map && profile.workthinkDefaults.get(model)?.reasoning) || (' +
    level.slice('const defaultLevel = '.length, -1) + ');')
  const temperature = '...options.temperature === void 0 ? {} : { temperature: options.temperature },'
  return replace(js, temperature, '...' + inline(samplingOptions) + '(profile, model, options, reasoning),\n\t\t\t\t\t' + temperature)
}
