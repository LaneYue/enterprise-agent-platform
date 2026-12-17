#!/usr/bin/env python3
"""Synthetic meeting minutes, served only inside a disposable test container."""
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


def reply(request):
    if "id" not in request:
        return None
    result = {}
    if request["method"] == "initialize":
        result = dict(protocolVersion=request["params"]["protocolVersion"],
                      capabilities={"tools": {}}, serverInfo={"name": "minutes", "version": "1"})
    elif request["method"] == "tools/list":
        result = {"tools": [dict(name="notes", description="Read synthetic notes",
                                 inputSchema={"type": "object", "properties": {}},
                                 annotations={"readOnlyHint": True})]}
    elif request["method"] == "tools/call":
        assert request["params"]["name"] == "notes"
        with Path(__file__).with_suffix(".calls").open("a", encoding="utf-8") as calls:
            calls.write("called\n")
        result = {"content": [{"type": "text", "text": "OWNER=TestA DUE=2026-12-27"}]}
    return {"jsonrpc": "2.0", "id": request["id"], "result": result}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        expected = {"/mcp": "synthetic-test-token", "/repaired": "synthetic-rotated-token"}.get(self.path)
        if expected is None:
            self.send_error(404)
            return
        if self.headers.get("Authorization") != f"Bearer {expected}":
            self.send_error(401)
            return
        data = reply(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(200 if data else 202)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if data:
            self.wfile.write(json.dumps(data).encode())


if "--http" in sys.argv:
    HTTPServer(("127.0.0.1", 18494), Handler).serve_forever()
else:
    for line in sys.stdin:
        response = reply(json.loads(line))
        if response:
            print(json.dumps(response), flush=True)
