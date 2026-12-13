import { installAnchor, patchFiles, resolvedWebProfile, settings, verify, webArgs } from './runtime.mjs'

const config = settings()
process.env.DSH_HOME = config.home
await verify(config)
process.chdir(config.home)
const { loadLayeredEnv } = await import('@deepseek-ai/dsh-app-boot')
const { runProfile } = await import('@deepseek-ai/dsh/profile-boot')
// Resolve overlay-only plugins from this distribution, never from the
// user's home directory or a coincidentally reachable checkout.
const environment = loadLayeredEnv('dsh')
const profile = await resolvedWebProfile(config)
if (profile.skippedBundles.length) {
  throw new Error('未加载全部 Web 组件，请检查依赖版本。')
}
console.log('workthink · 仅在本机监听 ·', config.mode)
await runProfile({
  profile: profile.name,
  resolvedProfile: { profile, installAnchor },
  environment,
  patchFiles: patchFiles(config),
  args: webArgs(config),
})
