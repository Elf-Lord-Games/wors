import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
const root = process.cwd();
const prefix = (process.env.WORS_BASE_PATH || '').replace(/\/$/, '');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
// Isolated apps get their own origin, <app>.app.localhost, which serves only these (docs/app-isolation.md).
const APP_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.app\.localhost(?::\d+)?$/;
const APP_FILES = { '/.wors/boot.html': 'boot.html', '/.wors/client.js': 'client.js', '/.wors/sw.js': 'sw.js' };
http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (APP_HOST.test(req.headers.host || '')) {
      if (!APP_FILES[pathname]) { res.writeHead(404).end('Not found'); return; }
      const file = path.join(root, 'os', 'app', APP_FILES[pathname]);
      res.writeHead(200, { 'Content-Type': types[path.extname(file)], 'Cache-Control': 'no-store', 'Service-Worker-Allowed': '/' });
      res.end(await readFile(file));
      return;
    }
    if (pathname === prefix + '/.wors/isolation') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end('{"suffix":"app.localhost"}');
      return;
    }
    if (prefix && !pathname.startsWith(prefix + '/')) { res.writeHead(404).end(); return; }
    let file = path.resolve(root, '.' + pathname.slice(prefix.length));
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(await readFile(file));
  } catch { res.writeHead(404).end('Not found'); }
}).listen(Number(process.env.PORT || 8000), '127.0.0.1', () => console.log('WOrS: http://127.0.0.1:' + (process.env.PORT || 8000) + prefix + '/'));
