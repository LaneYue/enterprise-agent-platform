// DSH records the original attempt and runs its native recovery policy first.
// The chat UI always labels AUTH as an invalid personal key. In a managed
// route only the operator can change that key, or re-enable the service.
const managedRoute=id=>/^wt-[a-f0-9-]{36}$/.test(id)
export async function explainModelError({provider,failure,signal},next) {
  const action=await next()
  if(action||signal?.aborted||!managedRoute(provider))return action
  if(failure.status===402)throw new Error('上游模型服务余额不足，请联系管理员核对。')
  if(failure.code==='AUTH')
    throw new Error('当前模型不可用或授权已变化。请重新选择已授权的模型，或联系管理员检查连接。')
}

// Keep the standard SuperDoc profile, including Linux containers, free of
// native editor routes and model tools. Only an explicit pilot opts in.
export function apply(ctx) {
  if (process.platform === 'linux' && process.env.WORKTHINK_MANAGED === '1') {
    ctx.inject(['systemPrompt','workingDirectory','tools'],async fork=>{
      const { registerDelivery }=await import('./delivery.js')
      registerDelivery(fork,process.env.WORKTHINK_HOME)
    })
    // Conversations remember the model they used. Never implicitly forward
    // the history of a retired workthink route to the new default provider.
    ctx.inject(['llm'],fork=>{
      fork.on('agent/request-error',explainModelError,{prepend:true})
      fork.on('agent/pre-step',async({modelSelection:{provider,model}},next)=>{
        if(managedRoute(provider)&&!await fork.llm.isModelInCatalog(provider,model))
          throw new Error('原模型已不可用。请重新选择已获授权的模型，或新建会话。')
        return next()
      })
    })
    ctx.inject(['skills','tools'],async fork=>{
      const { provider,bindDiscovery }=await import('./skills.js')
      const { requestSkills }=await import('./runtime.js')
      const { registerDataBridge }=await import('./data.js')
      // DSH 0.3 caches slash completions per session. The plugin change
      // event also clears the browser cache for already-open sessions.
      fork.skills.registerProvider(control=>{
        const sync=registerDataBridge(fork,control.signal)
        const registry=provider(control,requestSkills,()=>fork.emit('plugin-manager/changed',{reason:'plugin'}),sync)
        bindDiscovery(fork,registry)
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
