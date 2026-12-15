// The probe's web server: serves the checkout like scripts/serve.mjs, adds
// tests/engines/drive.js to WOrS's top-level pages while a boot test runs,
// and takes reports at POST /__probe/report. WOrS's own files are otherwise
// served unchanged.
//
// The server, not the page, keeps the boot test's state (which run, which
// phase), so the test doesn't lean on the storage it is testing: probe.js
// starts a run with its boot-start report, drive.js's reports move it on.
//
//   node tests/engines/serve.mjs [port]    then open /tests/engines/probe.html
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.md': 'text/markdown' };
const DRIVEN = new Set(['/', '/index.html', '/os/oauth.html']);
const NEXT = { wrote: 'reload', readback: 'restart' };

/** Start the server. onReport(report) gets every POST /__probe/report body. */
export function startProbeServer({ port, host = '127.0.0.1', onReport = () => {} }) {
  let state = null;
  const track = (r) => {
    if (r.step === 'boot-start' && r.data && r.data.token) state = { id: r.run, phase: 'boot', token: r.data.token };
    else if (state && NEXT[r.step]) state.phase = NEXT[r.step];
    else if (r.step === 'done' || r.step === 'fail') state = null;
    r.phase ||= state ? state.phase : undefined;
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/__probe/report' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 1 << 20) break; }
        let report;
        try { report = JSON.parse(body); } catch { report = { step: 'bad-report', data: { body: body.slice(0, 200) } }; }
        track(report);
        onReport(report);
        res.writeHead(204).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      const pathname = decodeURIComponent(url.pathname);
      let file = path.resolve(ROOT, '.' + pathname);
      if (file !== ROOT && !file.startsWith(ROOT + path.sep)) { res.writeHead(403).end(); return; }
      if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
      let data = await readFile(file);
      if (state && DRIVEN.has(pathname)) {
        const tag = `<script>window.__worsProbe = ${JSON.stringify(state)};</script><script src="/tests/engines/drive.js"></script>`;
        data = Buffer.from(data.toString('utf8').replace('</body>', tag + '\n</body>'));
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 8100);
  await startProbeServer({ port, onReport: (r) => console.log(JSON.stringify(r)) });
  console.log(`Probe: http://127.0.0.1:${port}/tests/engines/probe.html`);
}
