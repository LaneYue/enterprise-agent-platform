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
  if (process.platform !== 'linux' || process.env.WORKTHINK_MANAGED !== '1') return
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
}
