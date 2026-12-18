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
  if(['TIMEOUT','STREAM_CLOSED','TRANSPORT'].includes(failure.code)) {
    const reason=failure.code==='TIMEOUT'?'模型响应超时':'模型连接中断'
    throw new Error(reason+'。请在当前对话中继续，让助手先核对已有成果，再完成剩余工作。已交付的文件可在「文件记录」查看。')
  }
}

// Keep the standard SuperDoc profile, including Linux containers, free of
// native editor routes and model tools. Only an explicit pilot opts in.
export function apply(ctx) {
  if (process.platform === 'linux' && process.env.WORKTHINK_MANAGED === '1') {
    ctx.inject(['systemPrompt','workingDirectory','tools'],async fork=>{
      const { registerDelivery }=await import('./delivery.js')
      registerDelivery(fork,process.env.WORKTHINK_HOME)
      fork.systemPrompt.context({
        name:'workthink:personal-skills',interpolate:false,required:true,
        order:fork.systemPrompt.getContextOrder('WORKING_DIRECTORY')+2,
        text:'员工提出保存流程，或发现稳定、可复用的办公方法时，可在普通对话中直接创建个人技能包，无需额外确认或专门口令。使用未占用的命令名，优先 my- 开头，保存在 $DSH_HOME/skills/<命令名>/。SKILL.md 写明 name、description、步骤和校验方法，可带 scripts、assets 空白模板和 references。仅提炼通用方法，不要带入原始业务数据、个人信息或凭据。用合成数据验证并确认 DSH 已发现该技能后，再说明用途和 /命令。只供本人使用。'
      })
    })
    // Conversations remember the model they used. Never implicitly forward
    // the history of a retired workthink route to the new default provider.
    ctx.inject(['piAiProviders','credentials','agentDefaultModel'],async fork=>{
      const { bindModelCatalog }=await import('./models.js')
      bindModelCatalog(fork)
    })
    ctx.inject(['llm'],fork=>{
      fork.on('agent/request-error',explainModelError,{prepend:true})
      fork.on('agent/pre-step',async({modelSelection:{provider,model}},next)=>{
        if(managedRoute(provider)&&!await fork.llm.isModelInCatalog(provider,model))
          throw new Error('原模型已不可用。请重新选择已获授权的模型，或新建会话。')
        return next()
      })
    })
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
    ctx.inject(['skills','tools','workingDirectory'],async fork=>{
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
