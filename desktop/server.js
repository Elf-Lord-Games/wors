/*
 * The Electron host's web server: the same job as boot/host/wors-host.py does
 * on bare metal, in Node, inside the app.
 *
 *   GET  /*               static files from the WOrS folder
 *   GET  /_host/info      what this host is ({ kind: 'electron', ... })
 *   POST /_host/poweroff  quit the app      (needs X-WOrS-Host: 1)
 *   POST /_host/reboot    relaunch the app  (needs X-WOrS-Host: 1)
 *   POST /_host/update    install a WOrS release {"tag": "v1.2.3"} (update.js)
 *   POST /_host/rollback  go back to the WOrS this app shipped with
 *
 * Same security model as wors-host.py: the custom header can't be sent
 * cross-origin without a CORS preflight, and this server never approves one.
 * It listens on 127.0.0.1 only, and checks Host so DNS rebinding can't reach it.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.elf': 'application/octet-stream',
};

/**
 * @param {object} o
 * @param {() => string} o.root  folder to serve, asked per request (an installed update can change it)
 * @param {number} o.port
 * @param {() => object} o.info   body for GET /_host/info
 * @param {(action: 'poweroff'|'reboot') => void} o.power
 * @param {{ install(tag: string): Promise<string|null>, rollback(): string|null } | null} o.updater
 * @returns {Promise<http.Server>}
 */
function start({ root: rootOf, port, info, power, updater }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  const json = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const trusted = (req) => req.headers['x-wors-host'] === '1' && (!req.headers.origin || origins.has(req.headers.origin));

  // Isolated apps get their own origin, <app>.app.localhost, which serves only these (docs/app-isolation.md).
  const appHost = new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.app\\.localhost:${port}$`);
  const appFile = (res, pathname) => {
    const name = { '/.wors/boot.html': 'boot.html', '/.wors/client.js': 'client.js', '/.wors/sw.js': 'sw.js' }[pathname];
    if (!name) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('404 Not Found'); return; }
    fs.readFile(path.join(path.resolve(rootOf()), 'os', 'app', name), (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('404 Not Found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)], 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
      res.end(data);
    });
  };

  const server = http.createServer((req, res) => {
    res.setHeader('Server', 'wors-electron');
    const pathname = new URL(req.url, 'http://x').pathname;
    if (appHost.test(req.headers.host || '')) return appFile(res, pathname);
    if (!hosts.has(req.headers.host)) return json(res, 421, { error: 'Misdirected Request' });
    if (pathname === '/.wors/isolation') return json(res, 200, { suffix: 'app.localhost' });

    if (pathname.startsWith('/_host/')) {
      if (req.method === 'OPTIONS') { res.writeHead(403).end(); return; } // never approve a preflight
      if (req.method === 'GET' && pathname === '/_host/info') {
        return trusted(req) ? json(res, 200, info()) : json(res, 404, { error: 'not found' });
      }
      const action = pathname.slice('/_host/'.length);
      const updates = updater && (action === 'update' || action === 'rollback');
      if (req.method !== 'POST' || !(updates || action === 'poweroff' || action === 'reboot')) return json(res, 404, { error: 'not found' });
      if (!trusted(req)) return json(res, 403, { error: 'forbidden' });
      if (action === 'rollback') return json(res, 200, { ok: true, version: updater.rollback() });
      if (action === 'update') {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c) => { if (body.length < 4096) body += c; });
        req.on('end', async () => {
          let tag;
          try { tag = String(JSON.parse(body || '{}').tag || ''); } catch { return json(res, 400, { error: 'send JSON: {"tag": "v1.2.3"}' }); }
          try {
            const version = await updater.install(tag);
            json(res, 200, { ok: true, installed: tag, version });
          } catch (err) {
            json(res, err.status || 502, { error: err.status === 502 ? `couldn't install ${tag}: ${err.message}` : err.message });
          }
        });
        return;
      }
      json(res, 202, { ok: true, action });
      setTimeout(() => power(action), 300);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method Not Allowed' });
    const root = path.resolve(rootOf());
    let file;
    try { file = path.join(root, decodeURIComponent(pathname)); } catch { return json(res, 400, { error: 'Bad Request' }); }
    if (file !== root && !file.startsWith(root + path.sep)) return json(res, 403, { error: 'Forbidden' });
    fs.stat(file, (err, st) => {
      if (!err && st.isDirectory()) {
        if (!pathname.endsWith('/')) { res.writeHead(301, { Location: pathname + '/' }).end(); return; }
        file = path.join(file, 'index.html');
      }
      fs.stat(file, (err2, st2) => {
        if (err2 || !st2.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('404 Not Found'); return; }
        res.writeHead(200, {
          'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Content-Length': st2.size,
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(file).pipe(res);
      });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { start };
