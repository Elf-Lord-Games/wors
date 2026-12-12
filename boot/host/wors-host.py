#!/usr/bin/env python3
"""
wors-host: the only native code in WOrS.

On bare metal, something has to serve WOrS to the browser over localhost
(service workers need a secure context) and something has to be able to
actually switch the computer off. This is that something. It is deliberately
tiny, uses only the Python standard library, and listens on 127.0.0.1 only.

  GET  /*               static files from WORS_ROOT (default /opt/wors)
  GET  /_host/info      what machine this is
  POST /_host/poweroff  power off   (needs the X-WOrS-Host header)
  POST /_host/reboot    reboot      (needs the X-WOrS-Host header)

The custom header matters: a web page on another origin can't send it without
a CORS preflight, and this server never approves a preflight, so random
websites open in the WOrS browser can't turn your computer off.
"""

import json
import os
import platform
import socket
import subprocess
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.environ.get("WORS_ROOT", "/opt/wors")
PORT = int(os.environ.get("WORS_PORT", "8080"))
ALLOWED_ORIGINS = {f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"}


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".json": "application/json",
        ".wasm": "application/wasm",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):  # keep the journal quiet
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Server", "wors-host")
        super().end_headers()

    def _trusted(self):
        if self.headers.get("X-WOrS-Host") != "1":
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in ALLOWED_ORIGINS

    def _json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        # Never approve a cross-origin preflight. That's the whole security model.
        self.send_response(403)
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/_host/"):
            if self.path.split("?")[0] == "/_host/info" and self._trusted():
                return self._json(200, {
                    "name": "WOrS Live",
                    "hostname": socket.gethostname(),
                    "linux": platform.release(),
                    "arch": platform.machine(),
                })
            return self._json(404, {"error": "not found"})
        return super().do_GET()

    def do_POST(self):
        action = self.path.split("?")[0]
        if action not in ("/_host/poweroff", "/_host/reboot"):
            return self._json(404, {"error": "not found"})
        if not self._trusted():
            return self._json(403, {"error": "forbidden"})
        self._json(202, {"ok": True, "action": action.rsplit("/", 1)[1]})
        cmd = ["systemctl", "poweroff" if action.endswith("poweroff") else "reboot"]
        threading.Timer(0.5, lambda: subprocess.run(cmd, check=False)).start()


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
