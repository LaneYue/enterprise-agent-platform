import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { docker } from '../../apps/scheduler/src/deployment.mjs'
import { digest } from '../../apps/platform/src/shared.mjs'
import { employee } from './employee.mjs'
import { withLab,until } from './platform-lab.mjs'

const name = 'sample-oauth'
const issuer = 'http://127.0.0.1:18495'
const fixture = '/home/workthink/synthetic-oauth.py'
const callbackPath = '/mcp/oauth/callback/'+digest('mcp-client/'+name)

// Discovery, registration, the PKCE exchange, and MCP all run on the container's loopback.
const provider = String.raw`
import base64
import hashlib
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs

issuer, callback = sys.argv[1:]
client_id = 'synthetic-workthink-client'
token = 'synthetic-access-token'

class Handler(BaseHTTPRequestHandler):
    def reply(self, result, status=200):
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        if result is not None:
            self.wfile.write(json.dumps(result).encode())

    def challenge(self):
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Bearer resource_metadata="'+issuer+'/.well-known/oauth-protected-resource/mcp"')
        self.end_headers()

    def do_GET(self):
        if self.path == '/.well-known/oauth-protected-resource/mcp':
            return self.reply(dict(resource=issuer+'/mcp', authorization_servers=[issuer]))
        if self.path == '/.well-known/oauth-authorization-server':
            return self.reply(dict(issuer=issuer, authorization_endpoint=issuer+'/authorize',
                              token_endpoint=issuer+'/token', registration_endpoint=issuer+'/register',
                              response_types_supported=['code'], code_challenge_methods_supported=['S256'],
                              token_endpoint_auth_methods_supported=['none']))
        if self.path == '/mcp':
            if self.headers.get('Authorization') != 'Bearer '+token:
                return self.challenge()
            return self.reply(None, 405)
        self.reply(None, 404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/register':
            metadata = json.loads(body)
            assert metadata['redirect_uris'] == [callback]
            return self.reply(dict(metadata, client_id=client_id))
        if self.path == '/token':
            args = {key: values[0] for key, values in parse_qs(body.decode()).items()}
            assert args['client_id'] == client_id
            assert args['redirect_uri'] == callback
            assert args['grant_type'] == 'authorization_code'
            verifier = hashlib.sha256(args['code_verifier'].encode()).digest()
            assert args['code'] == base64.urlsafe_b64encode(verifier).decode().rstrip('=')
            with Path(__file__+'.exchanges').open('a') as exchanges:
                exchanges.write('exchange\n')
            return self.reply(dict(access_token=token, token_type='Bearer', expires_in=3600))
        if self.path != '/mcp':
            return self.reply(None, 404)
        if self.headers.get('Authorization') != 'Bearer '+token:
            return self.challenge()
        request = json.loads(body)
        if 'id' not in request:
            return self.reply(None, 202)
        result = {}
        if request['method'] == 'initialize':
            result = dict(protocolVersion=request['params']['protocolVersion'],
                          capabilities=dict(tools={}), serverInfo=dict(name='synthetic', version='1'))
        if request['method'] == 'tools/list':
            result = dict(tools=[dict(name='sample', inputSchema=dict(type='object', properties={}))])
        self.reply(dict(jsonrpc='2.0', id=request['id'], result=result))

HTTPServer(('127.0.0.1', 18495), Handler).serve_forever()
`

await withLab(async lab => {
  const browser = await chromium.launch({channel:process.env.WORKTHINK_BROWSER||'chrome',headless:true})
  try {
    const user = await employee(browser,lab,'oauth-a')
    const page = await user.open()
    const {container_id:container} = await lab.row(user.name)
    const callback = new URL(callbackPath,page.url()).href
    const exec = args => docker(['exec',container,...args])
    await docker(['exec','-i',container,'python','-c',
      'import pathlib,sys; pathlib.Path(sys.argv[1]).write_text(sys.stdin.read())',fixture],{input:provider})
    await docker(['exec','-d',container,'sh','-c',
      'exec python -u "$1" "$2" "$3" > "$1.log" 2>&1','sh',fixture,issuer,callback])
    try {
      await until(() => exec(['node','--input-type=module','-e',
        'const response=await fetch(process.argv[1]); if(response.ok) console.log("ready")',
        issuer+'/.well-known/oauth-authorization-server']).catch(()=>false),
      'Synthetic OAuth provider did not start')
    } catch (error) {
      console.error(await exec(['cat',fixture+'.log']).catch(()=> 'Synthetic OAuth log unavailable'))
      throw error
    }
    const exchanges = () => exec(['python','-c',
      'from pathlib import Path; import sys; p=Path(sys.argv[1]); print(len(p.read_text().splitlines()) if p.exists() else 0)',
      fixture+'.exchanges'])
    const click = (label, scope=page) => scope.getByRole('button',{name:label,exact:true}).click()
    await click('应用')
    await click('添加 MCP 服务器')
    await page.getByLabel('名称',{exact:true}).first().fill(name)
    await page.getByPlaceholder('https://').fill(issuer+'/mcp')
    await page.getByText('OAuth',{exact:true}).click()
    await click('保存')
    await click(name+' 的设置')

    let deny = true
    let returned
    await user.context.route(issuer+'/authorize?*',async route => {
      const params = new URL(route.request().url()).searchParams
      assert.equal(params.get('redirect_uri'),callback)
      assert.equal(params.get('client_id'),'synthetic-workthink-client')
      assert.equal(params.get('code_challenge_method'),'S256')
      const destination = new URL(callback)
      destination.searchParams.set('state',params.get('state'))
      destination.searchParams.set(deny?'error':'code',deny?'access_denied':params.get('code_challenge'))
      returned = destination.href
      await route.fulfill({contentType:'text/html; charset=utf-8',
        body:'<!doctype html><a href="'+returned.replaceAll('&','&amp;')+'">返回 workthink</a>'})
    })

    const account = page.locator('[data-connector-account-key="mcp:'+name+'"]')
    async function authorize(message) {
      const [authorizationPage] = await Promise.all([
        user.context.waitForEvent('page'),
        click('连接',account),
      ])
      const submitted = authorizationPage.waitForResponse(response =>
        response.url() === callback && response.request().method() === 'POST')
      await authorizationPage.getByRole('link',{name:'返回 workthink'}).click()
      assert.equal((await submitted).status(),200)
      await authorizationPage.getByRole('status').filter({hasText:message}).waitFor()
      assert.equal(authorizationPage.url(),callback)
      const reload = await authorizationPage.reload()
      assert.equal(reload.status(),200)
      assert.match(reload.headers()['content-type'],/^text\/html/)
      await authorizationPage.getByText('请回到本人工作区的应用页面查看连接状态。').waitFor()
      assert.equal(await authorizationPage.locator('script').count(),0)
      await authorizationPage.close()
    }

    await authorize('授权未完成。请回到本人工作区的应用页面重试。')
    assert.equal(await exchanges(),'0')
    const deniedURL = returned
    const replay = await user.context.newPage()
    const replayResult = replay.waitForResponse(response =>
      response.url() === callback && response.request().method() === 'POST')
    await replay.goto(deniedURL)
    assert([404,410].includes((await replayResult).status()))
    await replay.close()

    deny = false
    await authorize('已返回 WorkThink。请回到应用页面查看连接状态。')
    await page.locator('[data-connector-account="connected"][data-connector-account-key="mcp:'+name+'"]').waitFor()
    assert.equal(await exchanges(),'1')
    await click('测试连接')
    await page.getByText('连接成功，共 1 个工具',{exact:true}).waitFor()
    console.log('Managed OAuth cancel, retry, refresh, PKCE exchange and MCP connection passed through the real gateway.')
  } finally {
    await browser.close()
  }
})
