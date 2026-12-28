// DSH 0.3.0-rc.1 advertises its listening origin in OAuth redirect URIs.
// Managed workthink publishes a different origin at the authenticated gateway.
export function oauthCallback(input, replaceOnce) {
  // Pin the release to the native tool generation, including retries. Never
  // look up a replacement connector by name when an old tool is invoked.
  const sync = 'async function syncTools(client, ctx, opts, previous, eligible = () => true) {'
  input = replaceOnce(input, sync, sync + '\n' + [
    '\tconst distributed = process.env.WORKTHINK_MANAGED === "1" ? ctx.get("workthinkApps")?.binding(opts.serverName) : undefined;',
    '\tif (distributed && !await distributed.allowed(opts.signal)) return previous;',
  ].join('\n'))
  const tool = 'const publicName = publicToolName(opts.serverName, tool.name);'
  input = replaceOnce(input, tool, 'if (distributed && !distributed.permits(tool)) continue;\n\t\t' + tool)
  const send = 'const send = async (args, execution) => {'
  input = replaceOnce(input, send, 'const invoke = async (args, execution) => {')
  const register = 'sends.set(tool.name, send);'
  input = replaceOnce(input, register, [
    'const send = distributed ? (args, execution) => distributed.run(execution.signal,',
    '\t\t\t() => invoke(args, execution),',
    '\t\t\t() => new McpToolError("应用已撤回或版本已变更。", "MCP_SERVER_UNAVAILABLE")) : invoke;',
    '\t\t' + register,
  ].join('\n'))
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
