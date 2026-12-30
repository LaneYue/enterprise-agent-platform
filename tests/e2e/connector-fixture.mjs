// Discovery, registration, the PKCE exchange, and MCP all run on the container's loopback.
export const provider = String.raw`
import base64
import hashlib
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs

issuer, callback = sys.argv[1:3]
owner = sys.argv[3] if len(sys.argv)>3 else None
client_id = 'synthetic-workthink-client'
token = 'synthetic-access-token-'+(owner or 'test')

def hold(operation):
    limit = time.monotonic()+30
    while Path(__file__+'.hold-'+operation).exists() and time.monotonic()<limit:
        time.sleep(0.02)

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
            # One real notification for the discovery race. The first proof
            # fails before the client can request a list from this server.
            marker = Path(__file__+'.notify')
            if marker.exists():
                marker.unlink()
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                limit = time.monotonic()+8
                while not Path(__file__+'.missed').exists() and time.monotonic()<limit:
                    time.sleep(0.02)
                self.wfile.write(b'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n')
                self.wfile.flush()
                return
            return self.reply(None, 405)
        self.reply(None, 404)

    def do_POST(self):
        global token
        body = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/register':
            metadata = json.loads(body)
            assert metadata['redirect_uris'] == [callback]
            return self.reply(dict(metadata, client_id=client_id))
        if self.path == '/token':
            args = {key: values[0] for key, values in parse_qs(body.decode()).items()}
            assert args['client_id'] == client_id
            if args['grant_type'] == 'refresh_token':
                assert args['refresh_token'] == 'synthetic-refresh'
                with Path(__file__+'.refreshes').open('a') as f: f.write('refresh\n')
                hold('refresh')
                token = 'synthetic-renewed-'+owner
                return self.reply(dict(access_token=token, token_type='Bearer', expires_in=3600))
            assert args['redirect_uri'] == callback
            assert args['grant_type'] == 'authorization_code'
            verifier = hashlib.sha256(args['code_verifier'].encode()).digest()
            assert args['code'] == base64.urlsafe_b64encode(verifier).decode().rstrip('=')
            with Path(__file__+'.exchanges').open('a') as exchanges:
                exchanges.write('exchange\n')
            grant = dict(access_token=token, token_type='Bearer', expires_in=3600)
            if Path(__file__+'.refreshable').exists(): grant['refresh_token'] = 'synthetic-refresh'
            return self.reply(grant)
        if self.path != '/mcp':
            return self.reply(None, 404)
        if self.headers.get('Authorization') != 'Bearer '+token:
            return self.challenge()
        request = json.loads(body)
        if 'id' not in request:
            return self.reply(None, 202)
        result = {}
        if request['method'] == 'initialize':
            with Path(__file__+'.connections').open('a') as f: f.write('init\n')
            result = dict(protocolVersion=request['params']['protocolVersion'],
                          capabilities=dict(tools=dict(listChanged=Path(__file__+'.notify').exists())),
                          serverInfo=dict(name='synthetic', version='1'))
            if owner: result['capabilities']['resources'] = {}
        if owner and request['method'].startswith('resources/'):
            if request['method'] == 'resources/list' and Path(__file__+'.hold-refresh').exists():
                return self.challenge()
            with Path(__file__+'.resources').open('a') as f: f.write(request['method']+'\n')
            marker = 'RESOURCE-'+owner
            if request['method'] == 'resources/list':
                result = dict(resources=[dict(uri='test://minutes/one', name=marker)])
                if Path(__file__+'.pages').exists():
                    assert token == 'synthetic-renewed-'+owner
                    cursor = request.get('params',{}).get('cursor')
                    assert cursor in (None,'second')
                    result = dict(resources=[dict(uri='test://minutes/'+str(cursor), name='PAGE-2' if cursor else 'PAGE-1')])
                    if not cursor: result['nextCursor'] = 'second'
            if request['method'] == 'resources/templates/list':
                result = dict(resourceTemplates=[dict(uriTemplate='test://minutes/{id}', name=marker)])
            if request['method'] == 'resources/read':
                assert request['params']['uri'] == 'test://minutes/one'
                result = dict(contents=[dict(uri='test://minutes/one', text=marker)])
                hold('read')
        if request['method'] == 'tools/list':
            with Path(__file__+'.lists').open('a') as f: f.write('list\n')
            if Path(__file__+'.pause').exists():
                Path(__file__+'.listing').write_text(str(time.time_ns()//1000000))
                limit = time.monotonic()+20
                while Path(__file__+'.pause').exists() and time.monotonic()<limit:
                    time.sleep(0.05)
            schema = dict(type='object', properties={})
            result = dict(tools=[dict(name='sample', inputSchema=schema)])
            if owner:
                result = dict(tools=[dict(name='notes', inputSchema=schema, annotations=dict(readOnlyHint=True)),
                                     dict(name='update', inputSchema=schema),
                                     dict(name='send', inputSchema=schema, annotations=dict(readOnlyHint=False)),
                                     dict(name='delete', inputSchema=schema, annotations=dict(destructiveHint=True))])
        if request['method'] == 'tools/call':
            name = request['params']['name']
            with Path(__file__+'.calls').open('a') as calls:
                calls.write(name+'\n')
            if name == 'update': hold('write')
            due = '2026-12-27' if owner == 'TestA' else '2026-12-28'
            if name in ('update','send','delete'):
                # Same advertised tools, different provider-side grants. No external actions.
                allowed = owner == 'TestA'
                result = dict(isError=not allowed, content=[dict(type='text', text=('APPLIED ' if allowed else 'DENIED ')+name+' '+owner)])
            else:
                result = dict(content=[dict(type='text', text='OWNER='+owner+' DUE='+due)])
        self.reply(dict(jsonrpc='2.0', id=request['id'], result=result))

server = HTTPServer(('127.0.0.1', int(issuer.split(':')[-1])), Handler)
server.timeout = 0.5
while not Path(__file__+'.stop').exists():
    server.handle_request()
`
