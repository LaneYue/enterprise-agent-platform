export function apply(ctx) {
  if (process.platform !== 'linux' || process.env.WORKTHINK_MANAGED !== '1') return
  ctx.inject(['systemPrompt'],fork=>{
    fork.systemPrompt.context({
      name:'workthink:personal-skills',interpolate:false,required:true,
      order:fork.systemPrompt.getContextOrder('WORKING_DIRECTORY')+2,
      text:'员工提出保存流程，或发现稳定、可复用的办公方法时，可在普通对话中直接创建个人技能包，无需额外确认或专门口令。使用未占用的命令名，优先 my- 开头，保存在 $DSH_HOME/skills/<命令名>/。SKILL.md 写明 name、description、步骤和校验方法，可带 scripts、assets 空白模板和 references。仅提炼通用方法，不要带入原始业务数据、个人信息或凭据。用合成数据验证并确认 DSH 已发现该技能后，再说明用途和 /命令。只供本人使用。'
    })
  })
  ctx.inject(['webServer','workthinkOfficeLogin','dshLoginOwnership','sessionSkillCatalog'],async fork=>{
    const { registerPackages }=await import('./packages.js')
    registerPackages(fork)
    // The browser caches slash completions independently of the native catalog.
    let timer
    fork.on('skills/change',()=>{
      clearTimeout(timer)
      timer=setTimeout(()=>fork.emit('plugin-manager/changed',{reason:'plugin'}),200)
    })
    fork.effect(()=>()=>clearTimeout(timer))
  })
  ctx.inject(['skills','workthinkDiscovery'],async fork=>{
    const { provider }=await import('./skills.js')
    fork.skills.registerProvider(control=>provider(fork,control))
  })
}
