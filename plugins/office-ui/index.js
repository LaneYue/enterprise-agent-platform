// Keep the standard SuperDoc profile, including Linux containers, free of
// native editor routes and model tools. Only an explicit pilot opts in.
export function apply(ctx) {
  if (process.platform === 'linux' && process.env.WORKTHINK_MANAGED === '1') {
    ctx.inject(['skills','tools'],async fork=>{
      const { provider }=await import('./skills.js')
      const { requestSkills }=await import('./runtime.js')
      const { registerDataBridge }=await import('./data.js')
      // DSH 0.3 caches slash completions per session. The plugin change
      // event also clears the browser cache for already-open sessions.
      fork.skills.registerProvider(control=>{
        const sync=registerDataBridge(fork,control.signal)
        const registry=provider(control,requestSkills,()=>fork.emit('plugin-manager/changed',{reason:'plugin'}),sync)
        fork.on('agent/pre-step',async(_,next)=>{
          await registry.list()
          return next()
        })
        return registry
      })
    })
    ctx.inject(['webServer','workthinkOfficeLogin','dshLoginOwnership','sessions','sessionQuery'],async fork => {
      const { registerDownloads } = await import('./delivery.js')
      const { monitor } = await import('./runtime.js')
      registerDownloads(fork)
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
