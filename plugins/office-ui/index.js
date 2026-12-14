// Keep the standard SuperDoc profile, including Linux containers, free of
// native editor routes and model tools. Only an explicit pilot opts in.
export function apply(ctx) {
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
