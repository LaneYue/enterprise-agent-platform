// DSH records the original attempt and runs its native recovery policy first.
// The chat UI always labels AUTH as an invalid personal key. In a managed
// route only the operator can change that key, or re-enable the service.
const managedRoute=id=>/^wt-[a-f0-9-]{36}$/.test(id)
const unavailable='原模型已不可用。请重新选择已获授权的模型，或新建会话。'

// The relay checks live grants and generation again. The local gate also
// covers adapters that would otherwise dispatch directly, and auxiliary
// calls (titles, summaries, etc.) that never enter agent/pre-step.
export function protectManagedModels(ctx) {
  const allowed=({provider,model})=>ctx.get('workthinkCatalog')?.allows(provider,model)||
    (process.env.WORKTHINK_OFFLINE_LAB==='1' && model==='local' &&
      (provider==='test-plan'||provider==='test-load'))
  ctx.on('agent/pre-step',async({modelSelection,agent},next)=>{
    if(!allowed(modelSelection))throw new Error(unavailable)
    const {provider,model,reasoningEffort}=modelSelection
    if(managedRoute(provider)&&reasoningEffort!==undefined) {
      const info=await ctx.llm.resolveModelInfo(provider,model)
      if(!info.reasoning?.efforts.some(e=>e.id===reasoningEffort)) {
        // When every level was withdrawn there is no effort menu to clear
        // the obsolete choice. Clear only that choice, never change routes.
        const current=agent.model.current()
        if(!info.reasoning&&current?.provider===provider&&current.model===model&&current.reasoningEffort===reasoningEffort) {
          agent.model.select({provider,model})
          throw new Error('该模型已不再支持思考，已清除原思考档位。请重试。')
        }
        throw new Error('原思考档位已停用，请在输入框中重新选择推理等级。')
      }
    }
    return next()
  },{prepend:true})
  ctx.on('llm/stream',(options,next)=>allowed(options)?next():denied(),{prepend:true})
  async function* denied(){
    yield {type:'finish',reason:{kind:'error',failure:{code:'AUTH',status:403,message:unavailable}}}
  }
  ctx.on('llm-pi-ai/request-headers',(request,_headers,next)=>{
    if(!managedRoute(request.provider)||!allowed(request)||
       request.baseURL!==ctx.get('workthinkCatalog')?.endpoint(request.provider))
      throw new Error(unavailable)
    return next()
  },{prepend:true})
}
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

export function apply(ctx) {
  const managed = process.platform === 'linux' && process.env.WORKTHINK_MANAGED === '1'
  if (managed) {
    ctx.inject(['systemPrompt','workingDirectory','tools','sessionProjections'],async fork=>{
      const { registerDelivery }=await import('./delivery.js')
      registerDelivery(fork)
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
      protectManagedModels(fork)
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
    const runtime = await fork.officeKit.discoverRuntime().catch(() => undefined)
    // The pinned Linux patch enables CPU editing only for managed DOCX, XLSX and PPTX.
    const supported = managed
      ? process.arch === 'x64' && runtime?.version === '0.2.5' && runtime.backend === 'native'
      : runtime?.nativePreview
    if (!supported) {
      fork.logger.warn('当前主机不支持 Office 原生编辑，继续使用原有侧栏。')
      return
    }
    const { register } = await import('./editor/http.js')
    register(fork)
    fork.logger.info('已启用 workthink Office 原生编辑 · Kit %s', runtime.version)
  })
}
