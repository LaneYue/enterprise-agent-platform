import { openAsBlob, readFileSync } from 'node:fs'
import { OfficeError, check, maxBytes, officeFormats, permitted } from './files.js'
import { EditorService } from './service.js'
import { editSelectionTool } from './ai.js'

const prefix = '/workthink/office'
const assetTypes = { js: 'text/javascript', css: 'text/css', wasm: 'application/wasm',
  json: 'application/json', zst: 'application/octet-stream', txt: 'text/plain; charset=utf-8' }

// Stream the worker engines and font packs only when an editor needs them.
async function betterAsset(request) {
  const name = new URL(request.url).pathname.slice((prefix + '/better/').length)
  if (!/^(?:index\.(?:js|css)|licenses\.txt|assets\/[\w-]{8}\.(?:js|json|wasm|zst))$/.test(name)) {
    return new Response(null, { status: 404 })
  }
  try {
    const file = await openAsBlob(new URL('./dist/' + name, import.meta.url))
    return new Response(file, { headers: {
      'Content-Type': assetTypes[name.split('.').at(-1)], 'Content-Length': String(file.size),
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    } })
  } catch (error) {
    if (error.code === 'ENOENT') return new Response(null, { status: 404 })
    throw error
  }
}

export async function parseRequest(req) {
  check(req.method === 'POST', 405)
  const { origin, host } = req.headers
  permitted(host && (origin === 'http://' + host || origin === 'https://' + host) &&
    (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin') &&
    req.headers['x-workthink-office'] === '1')
  const binary = req.headers['content-type'] === 'application/octet-stream'
  check(binary || req.headers['content-type'] === 'application/json', 415)
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    check(size <= 160 * 1024 + (binary ? maxBytes : 0), 413, '提交内容过长。')
    chunks.push(chunk)
  }
  let data
  const body = Buffer.concat(chunks)
  const end = binary ? body.indexOf(10) : size
  check(end > 0 && end <= 160 * 1024)
  try { data = JSON.parse(body.toString('utf8', 0, end)) } catch { check(false) }
  check(data && typeof data === 'object' && !Array.isArray(data))
  check(!Object.hasOwn(data, 'bytes'))
  if (binary) {
    check(['save', 'checkpoint'].includes(data.action) && size > end + 1 && size - end - 1 <= maxBytes)
    data.bytes = body.subarray(end + 1)
  }
  return data
}

function send(res, status, type, content) {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(content)
}

function endpoint(ctx, service) {
  return async (req, res) => {
    const controller = new AbortController()
    // A pending, single-use edit can revalidate the login after the model
    // responds. Do not retain the HTTP request, response or socket.
    const headers = { cookie: req.headers.cookie }
    const live = () => ctx.workthinkOfficeLogin.current(headers)
    res.once('close', () => { if (!res.writableFinished) controller.abort() })
    try {
      const user = live()
      permitted(user)
      const data = await parseRequest(req)
      const result = await service.request(user, data, controller.signal, live)
      if (result.png) {
        res.setHeader('X-Office-Frame', String(result.frame))
        res.setHeader('X-Office-Top', String(result.top))
        if (result.grid) res.setHeader('X-Office-Grid', JSON.stringify(result.grid))
        return send(res, 200, 'image/png', result.png)
      }
      if (result.bytes) {
        res.setHeader('Content-Disposition', 'attachment; filename="draft.' + result.format + '"')
        return send(res, 200, 'application/octet-stream', result.bytes)
      }
      send(res, 200, 'application/json', JSON.stringify(result))
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      // Never forward native diagnostics, filesystem paths or model responses.
      const known = error instanceof OfficeError
      const missing = error.code === 'ENOENT'
      const status = known ? error.status : missing ? 404 : 500
      if (status === 500) ctx.logger.warn('Office operation failed (%s)', error.code ?? error.name)
      const message = known ? error.message : missing ? '文件已移动或被删除。' :
        '操作失败。请检查文档和写入权限，保留草稿后重试。'
      send(res, status, 'application/json', JSON.stringify({ message }))
    }
  }
}

export function register(ctx) {
  const service = new EditorService(ctx, process.env.DSH_HOME)
  ctx.effect(() => {
    const timer = setInterval(() => void service.reap(), 60000)
    timer.unref()
    return async () => {
      clearInterval(timer)
      await service.dispose()
    }
  }, 'workthink: release Office documents')
  const route = (suffix, handler) => ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: prefix + suffix, handler,
  }), 'workthink: Office ' + suffix)
  route('/edit', endpoint(ctx, service))
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: prefix + '/better', resource: betterAsset,
  }), 'workthink: BetterOffice assets')
  for (const name of ['view.js', 'surface.js', 'office.css']) {
    const asset = readFileSync(new URL('./web/' + name, import.meta.url))
    const type = name.endsWith('.css') ? 'text/css' : 'text/javascript'
    route('/' + name, (req, res) => send(res, 200, type + '; charset=utf-8', asset))
  }
  ctx.on('session/event', (session, event) => service.observe(session.id, event))
  ctx.tools.register(editSelectionTool(ctx, service))
  const formats = officeFormats.join(',')
  ctx.effect(() => ctx.webServer.tapIndex(html => html.replace('</head>',
    '<link rel="stylesheet" href=".' + prefix + '/better/index.css">' +
    '<link rel="stylesheet" data-workthink-office="' + formats + '" href=".' + prefix + '/office.css"></head>')),
  'workthink: enable the Office viewer')
}
