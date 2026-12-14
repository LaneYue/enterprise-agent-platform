import { checkAvailablePort, installAnchor, preflight, runtimeDirectory, settings, startupPatches, webArgs } from './runtime.mjs'

if (process.argv.includes('--native-office')) process.env.WORKTHINK_OFFICE_EDITOR = 'native'
const config = settings()
process.env.DSH_HOME = config.home
await checkAvailablePort(config)
const { profile, plan } = await preflight(config)
runtimeDirectory(config, true)
process.chdir(config.home)
const { loadLayeredEnv } = await import('@deepseek-ai/dsh-app-boot')
const { runProfile } = await import('@deepseek-ai/dsh/profile-boot')
// Resolve overlay-only plugins from this distribution, never from the
// user's home directory or a coincidentally reachable checkout.
const environment = loadLayeredEnv('dsh')
const patchFiles = startupPatches(profile, plan)
console.log('workthink · 仅在本机监听 ·', config.mode)
await runProfile({
  profile: profile.name,
  resolvedProfile: { profile, installAnchor },
  environment,
  patchFiles,
  args: webArgs(config),
})
