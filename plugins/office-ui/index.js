// Keep the standard SuperDoc profile, including Linux containers, free of
// native editor routes and model tools. Only an explicit pilot opts in.
export function apply(ctx) {
  if (process.platform === 'linux' && process.env.WORKTHINK_MANAGED === '1') {
    ctx.inject(['webServer','workthinkOfficeLogin','dshLoginOwnership','sessionSkillCatalog'],async fork=>{
      const { registerPackages }=await import('./packages.js')
      registerPackages(fork)
      // The browser caches slash completions independently of the native
      // filesystem catalog. Invalidate after a provider change.
      let timer
      fork.on('skills/change',()=>{
        clearTimeout(timer)
        timer=setTimeout(()=>fork.emit('plugin-manager/changed',{reason:'plugin'}),200)
      })
      fork.effect(()=>()=>clearTimeout(timer))
    })
    ctx.inject(['skills','tools'],async fork=>{
      const { provider }=await import('./skills.js')
      const { requestSkills }=await import('./runtime.js')
      const { registerDataBridge }=await import('./data.js')
      // DSH 0.3 caches slash completions per session. The plugin change
      // event also clears the browser cache for already-open sessions.
      fork.skills.registerProvider(control=>{
        const sync=registerDataBridge(fork,control.signal)
        const registry=provider(control,requestSkills,()=>fork.emit('plugin-manager/changed',{reason:'plugin'}),sync)
        fork.on('agent/pre-step',async({signal},next)=>{
          await registry.beforeStep(signal)
          return next()
        })
        return registry
      })
    })
    ctx.inject(['webServer','workthinkOfficeLogin','dshLoginOwnership','sessions','sessionQuery'],async fork => {
      const { monitor } = await import('./runtime.js')
      monitor(fork)
    })
  }
  if (process.env.WORKTHINK_OFFICE_EDITOR !== 'native') return
  ctx.inject(['webServer', 'workthinkOfficeLogin', 'dshLoginOwnership', 'sessions',
    'officeKit', 'sandboxPolicy', 'agents', 'tools'], async fork => {
    const runtime = await fork.officeKit.discoverRuntime()
    if (!runtime?.nativePreview) {
      fork.logger.warn('当前主机不支持 Office 原生编辑，继续使用原有侧栏。')
      return
    }
    const { register } = await import('./editor/http.js')
    register(fork)
    fork.logger.info('已启用 workthink Office 原生编辑 · Kit %s', runtime.version)
  })
}
