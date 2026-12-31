export function apply(ctx) {
  if (process.platform !== 'linux' || process.env.WORKTHINK_MANAGED !== '1') return
  ctx.inject(['systemPrompt','workingDirectory','tools','sessionProjections','shellEnv'],async fork=>{
    const { registerDelivery }=await import('./delivery.js')
    registerDelivery(fork)
  })
  ctx.inject(['webServer','workthinkOfficeLogin','dshLoginOwnership','sessions','sessionQuery'],async fork=>{
    const { monitor }=await import('./runtime.js')
    monitor(fork)
  })
}
