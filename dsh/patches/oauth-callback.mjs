// DSH can mark the server session expired before it aborts the connection.
async function managedResource(record, caller, isCurrent, invoke, McpToolError) {
  const signal = AbortSignal.any([caller, record.wire.lifetime.signal])
  const denied = () => {
    signal.throwIfAborted()
    return new McpToolError('应用不可用或已撤回。', 'MCP_SERVER_UNAVAILABLE')
  }
  const check = () => {
    signal.throwIfAborted()
    if (!isCurrent(record) || record.expired !== undefined) throw denied()
  }
  check()
  const outcome = await record.distributed.run(signal, async () => {
    check()
    // Provider errors may contain resource data too. Hold them until the second check.
    try { return { value: await invoke() } } catch (error) { return { error } }
  }, denied)
  check()
  if ('error' in outcome) throw outcome.error
  return outcome.value
}

// DSH 0.3.0-rc.1 advertises its listening origin in OAuth redirect URIs.
// Managed workthink publishes a different origin at the authenticated gateway.
export function oauthCallback(input, replaceOnce) {
  // Pin tools and resources to the same native connection generation. Never
  // look up a replacement connector by name when an old request is invoked.
  const opened = 'current = record;\n\t\tstatus.opened();'
  input = replaceOnce(input, opened, opened + '\n' + [
    '\t\tif (process.env.WORKTHINK_MANAGED === "1") {',
    '\t\t\trecord.distributed = ctx.get("workthinkApps")?.binding(config.serverName);',
    '\t\t\tif (record.distributed) record.refreshTools = refreshTools;',
    '\t\t}',
  ].join('\n'))
  // Native list changes and WorkThink retries share syncChain. The earlier
  // sync may have satisfied or cancelled a retry before it reaches the head.
  input = replaceOnce(input, 'async function refreshTools() {', 'async function refreshTools(stillNeeded) {')
  input = replaceOnce(input, 'await enqueueSync(record);', 'await enqueueSync(record, stillNeeded);')
  input = replaceOnce(input, 'function enqueueSync(record) {', 'function enqueueSync(record, stillNeeded) {')
  input = replaceOnce(input, '}, disposers, () => isCurrent(record));',
    '}, disposers, () => isCurrent(record) && (!record.distributed || ' +
    '(record.expired === void 0 && (!stillNeeded || stillNeeded()))));')
  const queued = 'disposers = await syncTools(record.wire.client, ctx, {'
  input = replaceOnce(input, queued, queued + '\n\t\t\t\t\tdistributed: record.distributed, refreshTools: record.refreshTools,')
  const sync = 'async function syncTools(client, ctx, opts, previous, eligible = () => true) {'
  input = replaceOnce(input, sync, sync + '\n' + [
    '\tconst distributed = opts.distributed;',
    '\tif (distributed && (!eligible() || !await distributed.allowed(opts.signal, opts.refreshTools, eligible))) return previous;',
  ].join('\n'))
  const published = 'opts.recovery?.publish(sends);'
  input = replaceOnce(input, published, published + '\n\tdistributed?.toolsReady?.(opts.signal);')
  const send = 'const send = async (args, execution) => {'
  input = replaceOnce(input, send, 'const invoke = async (args, execution) => {')
  const register = 'sends.set(tool.name, send);'
  input = replaceOnce(input, register, [
    'const send = distributed ? (args, execution) => distributed.run(execution.signal,',
    '\t\t\t() => invoke(args, execution),',
    '\t\t\tcompleted => new McpToolError(completed ? "应用访问已变更，操作可能已生效。请先核对结果，勿重复提交。" : "应用不可用或已撤回。", "MCP_SERVER_UNAVAILABLE")) : invoke;',
    '\t\t' + register,
  ].join('\n'))
  // All three resource methods share this provider. Keep the native request,
  // including cancellation, cursor forwarding and error redaction, intact.
  const resource = 'try {\n\t\t\t\treturn await record.wire.run(async (signal) => {'
  input = replaceOnce(input, resource,
    'if (!record.distributed) return invoke();\n\t\t\treturn (' +
    managedResource.toString().replaceAll('\r\n', '\n') + ')(record, exec.signal, isCurrent, invoke, McpToolError);' +
    '\n\t\t\tasync function invoke() {\n\t\t\t\t' + resource)
  const resourceEnd = '\n\t\t} },\n\t\tasync dispose() {'
  input = replaceOnce(input, resourceEnd, '\n\t\t\t}' + resourceEnd)
  const anchor = 'const redirectUri = webServer.getOrigin() + path;\n\t\t\tconst redirect = new URL(redirectUri);'
  return replaceOnce(input, anchor, [
    'const listenerOrigin = webServer.getOrigin();',
    'let publicBase = listenerOrigin;',
    'if (process.env.WORKTHINK_MANAGED === "1") {',
    '  const configured = process.env.WORKTHINK_OAUTH_ORIGIN;',
    '  const loopback = /^http:\\/\\/w-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\\.localhost:[1-9]\\d{3,4}$/;',
    '  const lan = /^https:\\/\\/(?:10\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168)\\.\\d{1,3}\\.\\d{1,3}:[1-9]\\d{3,4}\\/w-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;',
    '  let parsed;',
    '  try { parsed = new URL(configured ?? ""); } catch {}',
    '  const port = Number(parsed?.port);',
    '  const canonical = parsed ? (parsed.origin + parsed.pathname).replace(/\\/$/, "") : "";',
    '  if (!parsed || (!loopback.test(configured) && !lan.test(configured)) ||',
    '      port < 1024 || port > 65535 || port === 3080 || canonical !== configured) {',
    '    throw new McpLocalError("workthink MCP OAuth callback origin is unavailable", "MCP_OAUTH_FAILED");',
    '  }',
    '  publicBase = canonical;',
    '}',
    'const redirectUri = publicBase + path;',
    'const redirect = new URL(listenerOrigin + path);',
  ].join('\n\t\t\t'))
}
