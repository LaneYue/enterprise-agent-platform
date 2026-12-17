// DSH 0.3.0-rc.1 advertises its listening origin in OAuth redirect URIs.
// Managed workthink publishes a different origin at the authenticated gateway.
export function oauthCallback(input, replaceOnce) {
  const anchor = 'const redirectUri = webServer.getOrigin() + path;\n\t\t\tconst redirect = new URL(redirectUri);'
  return replaceOnce(input, anchor, [
    'const listenerOrigin = webServer.getOrigin();',
    'let publicOrigin = listenerOrigin;',
    'if (process.env.WORKTHINK_MANAGED === "1") {',
    '  const configured = process.env.WORKTHINK_OAUTH_ORIGIN;',
    '  if (!/^http:\\/\\/w-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\\.localhost:[1-9]\\d{3,4}$/.test(configured ?? "")) {',
    '    throw new McpLocalError("workthink MCP OAuth callback origin is unavailable", "MCP_OAUTH_FAILED");',
    '  }',
    '  const parsed = new URL(configured);',
    '  publicOrigin = parsed.origin;',
    '}',
    'const redirectUri = publicOrigin + path;',
    'const redirect = new URL(listenerOrigin + path);',
  ].join('\n\t\t\t'))
}
