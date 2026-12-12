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
  POST /_host/update    install a WOrS release from GitHub {"tag": "v1.2.3"}
  POST /_host/rollback  go back to the WOrS this image shipped with

Updates are downloaded into WORS_STATE (default /var/lib/wors) and served
from there instead of WORS_ROOT. They're plain release tarballs of the repo:
WOrS is a static site, so installing it means unpacking it.

The custom header matters: a web page on another origin can't send it without
a CORS preflight, and this server never approves a preflight, so random
websites open in the WOrS browser can't turn your computer off.
"""

import json
import os
import platform
import re
import shutil
import socket
import subprocess
import tarfile
import tempfile
import threading
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.environ.get("WORS_ROOT", "/opt/wors")
PORT = int(os.environ.get("WORS_PORT", "8080"))
ALLOWED_ORIGINS = {f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"}
STATE = os.environ.get("WORS_STATE", "/var/lib/wors")
REPO = os.environ.get("WORS_UPDATE_REPO", "Elf-Lord-Games/wors")
TAG_RE = re.compile(r"^v\d+\.\d+\.\d+$")
MAX_DOWNLOAD = 300 * 1024 * 1024
update_lock = threading.Lock()


def child_path(root, *parts):
    root = os.path.realpath(root)
    path = os.path.realpath(os.path.join(root, *parts))
    try:
        inside_root = os.path.commonpath((root, path)) == root
    except ValueError:
        inside_root = False
    if not inside_root:
        raise ValueError("path escapes its root")
    return path


def served_root():
    """The installed update if there is a usable one, else the built-in WOrS."""
    try:
        with open(os.path.join(STATE, "current")) as f:
            tag = f.read().strip()
        path = child_path(child_path(STATE, "releases"), tag)
        if TAG_RE.fullmatch(tag) and os.path.isfile(child_path(path, "index.html")):
            return path
    except (OSError, ValueError):
        pass
    return ROOT


def version_of(root):
    try:
        with open(child_path(root, "os", "kernel.js"), encoding="utf-8") as f:
            m = re.search(r"KERNEL_VERSION = '([^']+)'", f.read())
            if m:
                return m.group(1)
    except (OSError, ValueError):
        pass
    try:
        with open(child_path(root, "package.json"), encoding="utf-8") as f:
            return json.load(f).get("version")
    except (OSError, ValueError):
        return None


def install_release(tag):
    """Download a release tarball from GitHub and make it the served WOrS."""
    if not TAG_RE.fullmatch(tag):
        raise ValueError("invalid release tag")
    url = f"https://codeload.github.com/{REPO}/tar.gz/refs/tags/{tag}"
    releases = child_path(STATE, "releases")
    os.makedirs(releases, exist_ok=True)
    work = tempfile.mkdtemp(prefix="update-", dir=STATE)
    try:
        archive = child_path(work, "release.tar.gz")
        with urllib.request.urlopen(url, timeout=60) as r, open(archive, "wb") as out:
            total = 0
            while chunk := r.read(1 << 16):
                total += len(chunk)
                if total > MAX_DOWNLOAD:
                    raise ValueError("release is unreasonably large")
                out.write(chunk)
        unpacked = child_path(work, "wors")
        os.makedirs(unpacked)
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar.getmembers():
                # GitHub tarballs have one top-level folder; drop it, and skip
                # anything that isn't a plain file or folder inside it.
                parts = member.name.split("/", 1)
                if len(parts) < 2 or not parts[1]:
                    continue
                rel = os.path.normpath(parts[1])
                if not (member.isfile() or member.isdir()):
                    continue
                try:
                    dest = child_path(unpacked, rel)
                except ValueError:
                    continue
                if member.isdir():
                    os.makedirs(dest, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with tar.extractfile(member) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
        if not os.path.isfile(child_path(unpacked, "index.html")):
            raise ValueError("that release doesn't look like WOrS")
        final = child_path(releases, tag)
        shutil.rmtree(final, ignore_errors=True)
        os.replace(unpacked, final)
        tmp = child_path(STATE, "current.tmp")
        with open(tmp, "w") as f:
            f.write(tag)
        os.replace(tmp, child_path(STATE, "current"))
        # Keep only the new release: rollback goes to the built-in WOrS.
        for old in os.listdir(releases):
            if old != tag:
                shutil.rmtree(child_path(releases, old), ignore_errors=True)
        return version_of(final)
    finally:
        shutil.rmtree(work, ignore_errors=True)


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
        super().__init__(*args, directory=served_root(), **kwargs)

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
                root = served_root()
                return self._json(200, {
                    "name": "WOrS Live",
                    "hostname": socket.gethostname(),
                    "linux": platform.release(),
                    "arch": platform.machine(),
                    "version": version_of(root),
                    "builtin": version_of(ROOT),
                    "updated": root != ROOT,
                    "update": True,
                })
            return self._json(404, {"error": "not found"})
        return super().do_GET()

    def do_POST(self):
        action = self.path.split("?")[0]
        if action not in ("/_host/poweroff", "/_host/reboot", "/_host/update", "/_host/rollback"):
            return self._json(404, {"error": "not found"})
        if not self._trusted():
            return self._json(403, {"error": "forbidden"})
        if action == "/_host/update":
            return self._update()
        if action == "/_host/rollback":
            try:
                os.remove(os.path.join(STATE, "current"))
            except OSError:
                pass
            return self._json(200, {"ok": True, "version": version_of(ROOT)})
        self._json(202, {"ok": True, "action": action.rsplit("/", 1)[1]})
        cmd = ["systemctl", "poweroff" if action.endswith("poweroff") else "reboot"]
        threading.Timer(0.5, lambda: subprocess.run(cmd, check=False)).start()

    def _update(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(min(length, 4096)) or b"{}")
        except ValueError:
            return self._json(400, {"error": 'send JSON: {"tag": "v1.2.3"}'})
        tag = str(body.get("tag", ""))
        if not TAG_RE.match(tag):
            return self._json(400, {"error": "tag must look like v1.2.3"})
        if not update_lock.acquire(blocking=False):
            return self._json(409, {"error": "an update is already being installed"})
        try:
            version = install_release(tag)
        except Exception as e:  # report it to WOrS rather than crash the host
            return self._json(502, {"error": f"couldn't install {tag}: {e}"})
        finally:
            update_lock.release()
        return self._json(200, {"ok": True, "installed": tag, "version": version})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
