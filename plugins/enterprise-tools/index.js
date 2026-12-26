export function apply(ctx) {
  if (process.platform !== 'linux' || process.env.WORKTHINK_MANAGED !== '1') return
  ctx.inject(['tools','workingDirectory','workthinkDiscovery'],async fork=>{
    const { registerDataBridge }=await import('./data.js')
    registerDataBridge(fork)
  })
}
