#!/usr/bin/env python3
"""Stand-in for the webx HTTP API in test-redeploy.sh: answers as whichever image $FAKE/running names.
/healthz is 200 unless $FAKE/unhealthy-<image> exists; /api/<path> is 401 without "Bearer <token in $FAKE/../token>",
then serves $FAKE/api-<path with / as _>-<image>.json or 404"""
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

FAKE = os.environ["FAKE"]


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        try:
            image = open(os.path.join(FAKE, "running")).read().strip()
        except OSError:
            image = ""
        if self.path == "/healthz":
            code = 503 if not image or os.path.exists(os.path.join(FAKE, f"unhealthy-{image}")) else 200
            self.send_response(code)
            self.end_headers()
            return
        try:
            token = open(os.path.join(os.path.dirname(FAKE), "token")).read().strip()
        except OSError:
            token = None
        if self.path.startswith("/api/") and (not token or self.headers.get("authorization") != f"Bearer {token}"):
            self.send_response(401)
            self.end_headers()
            return
        name = "api-" + self.path[len("/api/"):].replace("/", "_") + f"-{image}.json"
        path = os.path.join(FAKE, name)
        if self.path.startswith("/api/") and os.path.exists(path):
            body = open(path, "rb").read()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()


HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
