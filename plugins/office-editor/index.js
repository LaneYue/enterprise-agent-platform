export function apply(ctx) {
  if (process.env.WORKTHINK_OFFICE_EDITOR !== 'native') return
  const managed = process.platform === 'linux' && process.env.WORKTHINK_MANAGED === '1'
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
    const { register } = await import('./http.js')
    register(fork)
    fork.logger.info('已启用 workthink Office 原生编辑 · Kit %s', runtime.version)
  })
}
