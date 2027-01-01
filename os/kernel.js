/*
 * ██╗    ██╗ ██████╗ ██████╗ ███████╗
 * ██║    ██║██╔═══██╗██╔══██╗██╔════╝
 * ██║ █╗ ██║██║   ██║██████╔╝███████╗
 * ██║███╗██║██║   ██║██╔══██╗╚════██║
 * ╚███╔███╔╝╚██████╔╝██║  ██║███████║
 *  ╚══╝╚══╝  ╚═════╝ ╚═╝  ╚═╝╚══════╝
 *
 * The WOrS kernel.
 *
 * Yes, the entire kernel is a service worker. Every syscall is an HTTP
 * request. Every error is an HTTP status code. The filesystem is IndexedDB
 * spoken to over (mostly) WebDAV. Open DevTools > Network and watch your
 * operating system think.
 *
 * Routes (relative to wherever WOrS is hosted):
 *   fs/<path>            the filesystem       GET HEAD PUT DELETE MKCOL MOVE COPY
 *   sys/<call>           kernel syscalls      boot, proc, time, uname, meminfo, dmesg, ...
 *   dev/<device>         devices              null, zero, random, urandom
 *   node_modules/<pkg>   302 to the file `import 'pkg'` means, from /node_modules (npm install)
 *   vm/<machine>/...     the same, for another machine (every bundled app gets one)
 *   hack/<name>/...      a dev machine: a copy of WOrS's source in the filesystem, booted
 *                        with its own (edited) kernel. See docs/self-hosting.md.
 */

const KERNEL_VERSION = '0.5.0';
const SCOPE_PATH = new URL(self.registration.scope).pathname;
const SERVER = `WOrS-kernel/${KERNEL_VERSION}`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/* ------------------------------------------------------------------ dmesg */

const dmesgBuf = [];
function klog(msg) {
  const t = (performance.now() / 1000).toFixed(6).padStart(12, ' ');
  dmesgBuf.push(`[${t}] ${msg}`);
  if (dmesgBuf.length > 500) dmesgBuf.shift();
}
klog(`WOrS kernel ${KERNEL_VERSION} waking up (service worker, scope ${SCOPE_PATH})`);
klog('dmesg: ring buffer lives in RAM. If the browser puts the kernel to sleep, it forgets. Like you.');

/* -------------------------------------------------------------- IndexedDB */

let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open('wors', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('files');
        d.createObjectStore('proc');
        d.createObjectStore('meta');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}
const P = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error); });

async function idbGet(store, key) { return P((await db()).transaction(store).objectStore(store).get(key)); }
async function idbPut(store, key, val) { const t = (await db()).transaction(store, 'readwrite'); t.objectStore(store).put(val, key); return done(t); }
async function idbDel(store, keyOrRange) { const t = (await db()).transaction(store, 'readwrite'); t.objectStore(store).delete(keyOrRange); return done(t); }
async function idbAll(store, lo, hi) {
  const s = (await db()).transaction(store).objectStore(store);
  const range = IDBKeyRange.bound(lo, hi);
  const [keys, vals] = await Promise.all([P(s.getAllKeys(range)), P(s.getAll(range))]);
  return keys.map((k, i) => [k, vals[i]]);
}
async function idbRangeKeys(store, lo, hi) { return P((await db()).transaction(store).objectStore(store).getAllKeys(IDBKeyRange.bound(lo, hi))); }
async function idbKeys(store) { return P((await db()).transaction(store).objectStore(store).getAllKeys()); }

/* ------------------------------------------------------------------ paths */

const fkey = (m, p) => `${m}:${p}`;
function norm(p) {
  const out = [];
  for (const raw of (p || '/').split('/')) {
    let s = raw;
    try { s = decodeURIComponent(raw); } catch { /* keep raw */ }
    if (!s || s === '.') continue;
    if (s === '..') out.pop(); else out.push(s);
  }
  return '/' + out.join('/');
}
const parentOf = (p) => (p === '/' ? null : (p.lastIndexOf('/') === 0 ? '/' : p.slice(0, p.lastIndexOf('/'))));
const join = (a, b) => (a === '/' ? '/' + b : a + '/' + b);
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

/* -------------------------------------------------------------- responses */

const STATUS_TEXT = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status', 416: 'Range Not Satisfiable',
  301: 'Moved Permanently', 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 409: 'Conflict', 412: 'Precondition Failed', 418: "I'm a teapot",
  423: 'Locked', 424: 'Failed Dependency', 426: 'Upgrade Required', 429: 'Too Many Requests', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 507: 'Insufficient Storage',
};

function respond(status, body, headers = {}, machine = 'main') {
  return new Response(status === 204 || status === 205 ? null : body, {
    status,
    statusText: STATUS_TEXT[status] || '',
    headers: { Server: SERVER, 'X-WOrS-Machine': machine, 'Cache-Control': 'no-store', ...headers },
  });
}
const json = (status, obj, m) => respond(status, JSON.stringify(obj, null, 2), { 'Content-Type': 'application/json; charset=utf-8' }, m);
const err = (status, message, m) => json(status, { error: message, status, statusText: STATUS_TEXT[status] || '' }, m);

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  wapp: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', xml: 'application/xml', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  wasm: 'application/wasm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  pdf: 'application/pdf', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  webmanifest: 'application/manifest+json',
};
function mimeFor(path, stored) {
  const ext = (path.match(/\.([a-z0-9]+)$/i) || [])[1];
  return (ext && MIME[ext.toLowerCase()]) || stored || 'application/octet-stream';
}

/* -------------------------------------------------------------- broadcast */

async function broadcast(msg) {
  const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  // Dev machines (hack/) have their own kernel, and hear only from it.
  const devMachines = new URL('hack/', self.registration.scope).href;
  for (const c of cs) if (!c.url.startsWith(devMachines)) c.postMessage({ wors: true, ...msg });
}

/* ------------------------------------------------------------ filesystem */

async function listDir(m, path) {
  const pre = fkey(m, path === '/' ? '/' : path + '/');
  // Keys first, then only the direct children: a directory holding an installed
  // app has thousands of files below it, and every value read crosses into QuickJS.
  const children = (await idbRangeKeys('files', pre, pre + '￿')).filter((k) => { const rel = k.slice(pre.length); return rel && !rel.includes('/'); });
  const s = (await db()).transaction('files').objectStore('files');
  const nodes = await Promise.all(children.map((k) => P(s.get(k))));
  const out = [];
  for (let i = 0; i < children.length; i++) {
    const rel = children[i].slice(pre.length), n = nodes[i];
    if (!n) continue;
    out.push({ name: rel, type: n.type, size: n.size || 0, mtime: n.mtime, mime: n.type === 'file' ? mimeFor(rel, n.mime) : null, ...(n.secret ? { secret: true } : {}) });
  }
  out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return out;
}

async function subtree(m, path) {
  const self_ = await idbGet('files', fkey(m, path));
  if (!self_) return [];
  const pre = fkey(m, path === '/' ? '/' : path + '/');
  const rows = await idbAll('files', pre, pre + '￿');
  return [[path, self_], ...rows.map(([k, n]) => [k.slice(m.length + 1), n])];
}

async function writeNode(m, path, node) {
  await idbPut('files', fkey(m, path), node);
}

async function mkdirp(m, path) {
  const parts = path.split('/').filter(Boolean);
  let cur = '/';
  for (const part of ['', ...parts]) {
    if (part) cur = join(cur, part);
    const n = await idbGet('files', fkey(m, cur));
    if (!n) await writeNode(m, cur, { type: 'dir', mtime: Date.now() });
    else if (n.type !== 'dir') return false;
  }
  return true;
}

const isProtected = (p) => p === '/boot' || p.startsWith('/boot/');
const hasSudo = (req) => !!req.headers.get('X-WOrS-Sudo');

function dirListingHtml(m, path, children) {
  const rows = children.map((c) => {
    const href = encodeURIComponent(c.name) + (c.type === 'dir' ? '/' : '');
    return `<tr><td><a href="${href}">${escapeHtml(c.name)}${c.type === 'dir' ? '/' : ''}</a></td><td>${new Date(c.mtime || 0).toISOString().slice(0, 16).replace('T', ' ')}</td><td>${c.type === 'dir' ? '-' : c.size}</td></tr>`;
  }).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Index of ${escapeHtml(path)}</title>
<style>body{font-family:serif;margin:1em}td{padding:0 1.5em 0 0}</style></head><body>
<h1>Index of ${escapeHtml(path)}</h1><table><tr><th align=left>Name</th><th align=left>Last modified</th><th align=left>Size</th></tr>
<tr><th colspan=3><hr></th></tr>${path !== '/' ? '<tr><td><a href="../">Parent Directory</a></td><td></td><td>-</td></tr>' : ''}${rows}
<tr><th colspan=3><hr></th></tr></table><address>${SERVER} Server at machine "${escapeHtml(m)}"</address></body></html>`;
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function handleFs(req, url, m, path) {
  const method = req.method.toUpperCase();
  const key = fkey(m, path);

  if (method === 'OPTIONS') {
    return respond(204, null, { Allow: 'GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY, OPTIONS', DAV: '1' }, m);
  }

  if (method === 'GET' || method === 'HEAD') {
    const n = await idbGet('files', key);
    if (!n) return err(404, `ENOENT: no such file or directory, '${path}'`, m);
    if (n.type === 'dir') {
      const children = await listDir(m, path);
      const wantsHtml = req.mode === 'navigate' || (req.headers.get('Accept') || '').startsWith('text/html');
      if (wantsHtml) {
        if (!url.pathname.endsWith('/')) {
          const u = new URL(url); u.pathname += '/';
          return Response.redirect(u.href, 301);
        }
        if (children.some((c) => c.name === 'index.html' && c.type === 'file')) {
          return serveFile(m, join(path, 'index.html'), await idbGet('files', fkey(m, join(path, 'index.html'))), method, req);
        }
        return respond(200, method === 'HEAD' ? null : dirListingHtml(m, path, children), { 'Content-Type': 'text/html; charset=utf-8' }, m);
      }
      return respond(200, method === 'HEAD' ? null : JSON.stringify(children, null, 2), {
        'Content-Type': 'application/json; charset=utf-8', 'X-WOrS-Type': 'dir',
      }, m);
    }
    return serveFile(m, path, n, method, req);
  }

  if (method === 'PUT') {
    if (path === '/') return err(409, 'EISDIR: / is a directory', m);
    if (isProtected(path) && !hasSudo(req)) return err(403, `EACCES: permission denied, '${path}' (try sudo)`, m);
    const parent = parentOf(path);
    const pn = await idbGet('files', fkey(m, parent));
    if (!pn || pn.type !== 'dir') {
      if (req.headers.get('X-WOrS-Parents')) {
        if (!(await mkdirp(m, parent))) return err(409, `ENOTDIR: a parent of '${path}' is a file`, m);
      } else {
        return err(409, `ENOENT: parent directory '${parent}' does not exist`, m);
      }
    }
    const existing = await idbGet('files', key);
    if (existing && existing.type === 'dir') return err(409, `EISDIR: '${path}' is a directory`, m);
    const blob = await req.blob();
    // A secret stays a secret when it's overwritten. See "Secrets" in docs/app-isolation.md.
    const secret = !!(req.headers.get('X-WOrS-Secret') || (existing && existing.secret));
    if (secret && typeof __seal !== 'function') return err(501, 'Not Implemented: this kernel has no way to encrypt a secret', m);
    const data = secret ? await __seal(blob) : blob;
    await writeNode(m, path, { type: 'file', data, mime: req.headers.get('Content-Type') || '', size: blob.size, mtime: Date.now(), ...(secret ? { secret } : {}) });
    broadcast({ type: 'fs-change', machine: m, path, op: existing ? 'write' : 'create' });
    return existing ? respond(204, null, {}, m) : json(201, { created: path, size: blob.size }, m);
  }

  if (method === 'DELETE') {
    if (path === '/') return err(403, 'rm -rf / is not supported. We checked. Twice.', m);
    if (isProtected(path) && !hasSudo(req)) return err(403, `EACCES: permission denied, '${path}' (try sudo)`, m);
    // Keys only: deleting doesn't need to read every file's contents first.
    const nodes = (await idbGet('files', fkey(m, path)))
      ? [[path], ...(await idbRangeKeys('files', fkey(m, path === '/' ? '/' : path + '/'), fkey(m, (path === '/' ? '/' : path + '/') + '￿'))).map((k) => [k.slice(m.length + 1)])]
      : [];
    if (!nodes.length) return err(404, `ENOENT: no such file or directory, '${path}'`, m);
    if (nodes.length > 1 && req.headers.get('Depth') !== 'infinity') {
      return err(409, `ENOTEMPTY: directory not empty, '${path}' (send "Depth: infinity", or use rm -r)`, m);
    }
    const t = (await db()).transaction('files', 'readwrite');
    for (const [p] of nodes) t.objectStore('files').delete(fkey(m, p));
    await done(t);
    broadcast({ type: 'fs-change', machine: m, path, op: 'delete' });
    if (nodes.some(([p]) => p === '/boot/kernel.js')) {
      klog('kernel.js deleted by userspace. Bold move.');
      broadcast({ type: 'panic', machine: m, reason: 'Kernel image /boot/kernel.js was deleted by a user with sudo.' });
      return err(418, 'You deleted the kernel. The kernel is now a teapot.', m);
    }
    return respond(204, null, {}, m);
  }

  if (method === 'MKCOL') {
    if (isProtected(path) && !hasSudo(req)) return err(403, `EACCES: permission denied, '${path}' (try sudo)`, m);
    if (await idbGet('files', key)) return err(405, `EEXIST: file already exists, '${path}'`, m);
    const pn = await idbGet('files', fkey(m, parentOf(path)));
    if (!pn || pn.type !== 'dir') {
      if (!req.headers.get('X-WOrS-Parents')) return err(409, `ENOENT: parent directory '${parentOf(path)}' does not exist`, m);
      if (!(await mkdirp(m, parentOf(path)))) return err(409, 'ENOTDIR: a parent is a file', m);
    }
    await writeNode(m, path, { type: 'dir', mtime: Date.now() });
    broadcast({ type: 'fs-change', machine: m, path, op: 'mkdir' });
    return json(201, { created: path }, m);
  }

  if (method === 'MOVE' || method === 'COPY') {
    const destHeader = req.headers.get('Destination');
    if (!destHeader) return err(400, 'Missing Destination header (this is WebDAV, we have standards)', m);
    const dest = parseFsUrl(new URL(destHeader, url));
    if (!dest || dest.machine !== m) return err(400, 'Destination must be on the same machine. Cross-machine moves are a v2 feature.', m);
    const to = dest.path;
    if (path === '/' && method === 'MOVE') return err(403, 'mv / is not supported either. Everything is in there, including where you were moving it.', m);
    if (to === path || path === '/' || to.startsWith(path + '/')) return err(409, `Cannot ${method.toLowerCase()} a directory into itself`, m);
    // What is at the destination is deleted first, and here that includes the source.
    if (to === '/' || path.startsWith(to + '/')) return err(409, `ENOTEMPTY: '${path}' is inside '${to}', which it would replace`, m);
    if ((isProtected(path) && method === 'MOVE') || isProtected(to)) { if (!hasSudo(req)) return err(403, 'EACCES: permission denied (try sudo)', m); }
    const nodes = await subtree(m, path);
    if (!nodes.length) return err(404, `ENOENT: no such file or directory, '${path}'`, m);
    const exists = await idbGet('files', fkey(m, to));
    if (exists && req.headers.get('Overwrite') === 'F') return err(412, `EEXIST: '${to}' exists and Overwrite: F`, m);
    const pn = await idbGet('files', fkey(m, parentOf(to)));
    if (!pn || pn.type !== 'dir') return err(409, `ENOENT: parent directory '${parentOf(to)}' does not exist`, m);
    const t = (await db()).transaction('files', 'readwrite');
    const s = t.objectStore('files');
    if (exists) { s.delete(fkey(m, to)); s.delete(IDBKeyRange.bound(fkey(m, to + '/'), fkey(m, to + '/￿'))); }
    for (const [p, n] of nodes) {
      s.put({ ...n, mtime: Date.now() }, fkey(m, to + p.slice(path.length)));
      if (method === 'MOVE') s.delete(fkey(m, p));
    }
    await done(t);
    broadcast({ type: 'fs-change', machine: m, path, to, op: method.toLowerCase() });
    return exists ? respond(204, null, {}, m) : json(201, { [method === 'MOVE' ? 'moved' : 'copied']: path, to }, m);
  }

  return err(405, `${method} is not a filesystem operation. Allowed: GET HEAD PUT DELETE MKCOL MOVE COPY`, m);
}

async function serveFile(m, path, n, method, req) {
  // The included plain-web Calculator uses the same inner engine as built-ins.
  // Resolve its engine assets against the host scope, even inside /vm/*/fs/.
  if (path === '/apps/calculator/index.html' && req?.mode === 'navigate') {
    const bundle = new URL('runtime/dist/calculator.js', self.registration.scope).href;
    const loader = new URL('runtime/dist/browser.js', self.registration.scope).href;
    const html = (await n.data.text()).replace(/<script\s+src="app.js"><\/script>/,
      `<script type="application/wors" src="${bundle}"></script><script type="module" src="${loader}"></script>`);
    return respond(200, method === 'HEAD' ? null : html, { 'Content-Type': 'text/html; charset=utf-8', 'X-WOrS-Type': 'file' }, m);
  }
  if (n.secret) {
    if (method === 'HEAD') n = { ...n, data: null };
    else if (typeof __unseal !== 'function') return err(501, 'Not Implemented: this kernel has no way to decrypt a secret', m);
    else {
      try { n = { ...n, data: await __unseal(n.data, n.mime || '') }; } catch { return err(500, `EIO: '${path}' is a secret this browser profile can't decrypt`, m); }
    }
  }
  const size = n.size || 0;
  const headers = {
    'Content-Type': mimeFor(path, n.mime),
    ...(n.secret ? { 'X-WOrS-Secret': '1', 'Cache-Control': 'no-store' } : {}),
    'Last-Modified': new Date(n.mtime || 0).toUTCString(),
    'Accept-Ranges': 'bytes',
    'X-WOrS-Type': 'file',
  };
  const range = req && req.headers.get('Range');
  const mm = range && range.match(/^bytes=(\d*)-(\d*)$/);
  if (mm && (mm[1] || mm[2])) {
    let start = mm[1] ? parseInt(mm[1], 10) : Math.max(0, size - parseInt(mm[2], 10));
    let end = mm[1] && mm[2] ? Math.min(parseInt(mm[2], 10), size - 1) : size - 1;
    if (start >= size || start > end) return respond(416, null, { 'Content-Range': `bytes */${size}` }, m);
    return respond(206, method === 'HEAD' ? null : n.data.slice(start, end + 1), {
      ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1),
    }, m);
  }
  return respond(200, method === 'HEAD' ? null : n.data, { ...headers, 'Content-Length': String(size) }, m);
}

function parseFsUrl(u) {
  if (u.origin !== location.origin || !u.pathname.startsWith(SCOPE_PATH)) return null;
  const mm = u.pathname.slice(SCOPE_PATH.length).match(/^(?:vm\/([a-z0-9-]+)\/)?fs(\/.*)?$/);
  if (!mm) return null;
  return { machine: mm[1] || 'main', path: norm(mm[2] || '/') };
}

/* ---------------------------------------------------------------- rootfs */

const USER_CSS = `/*
 * /etc/user.css
 *
 * Everything you can see in WOrS is a DOM element, and this stylesheet is
 * loaded into all of it: the desktop, every window, every system app, the
 * boot screen, the login screen, even the kernel panic screen.
 *
 * Save this file and the whole OS restyles live. (Settings > Appearance has
 * presets if you'd like a head start.)
 *
 * Some things to try:
 *   :root { --wors-accent: hotpink; }
 *   .wors-window { border-radius: 0; }
 *   .wors-panic { background: #0a0; }          (then run \`panic\` in Terminal)
 *   body[data-app="terminal"] { font-size: 18px; }
 *   * { font-family: "Comic Sans MS" !important; }   (please don't)
 */
`;

const KERNEL_CSS = `/*
 * /etc/kernel.css: WOrS kernel configuration.
 *
 * Yes, the kernel is configured in CSS. The window manager reads these
 * custom properties, and every running process is a DOM element with the
 * class .process (see below), so selectors are your process scheduler.
 */

:root {
  /* How often the scheduler re-reads this stylesheet. */
  --scheduler-quantum: 500ms;

  /* How often the clock polls GET /sys/time. Time is a web API now. */
  --clock-poll-interval: 1000ms;

  /* Most processes allowed at once. */
  --max-processes: 64;

  /* "bundled": every installed app ships its own copy of WOrS, like Electron.
     "shared":  apps share this kernel. Efficient. Sensible. Not the WOrS way. */
  --wapp-mode: bundled;

  /* Reopen the windows you had open when you last shut down. on | off */
  --session-restore: on;

  /* Updates, from GitHub releases. notify: tell me. install: install it and
     tell me to reboot. off: leave me alone. Settings > Updates checks anytime. */
  --auto-update: notify;

  /* Phone mode: a home screen, one full-screen app at a time, and Back, Home
     and Recents buttons. auto: on small touch screens. on | off.
     ?mobile=1 or ?mobile=0 in the address bar overrides this, for that tab. */
  --phone-mode: auto;

  /* The Browser's search engine. It has to allow being embedded in an iframe,
     which rules out most of the famous ones. %s is the query. */
  --browser-search: "https://search.marginalia.nu/search?query=%s";
}

/* Every process is rendered as <div class="process" data-pid=".." data-name="..">.

   Suspend a process by hiding it:
     .process[data-name="Calculator"] { display: none; }

   Process priority is z-index:
     .process[data-name="Terminal"] { z-index: 10; }
*/
`;

const MOTD = `Welcome to WOrS ${KERNEL_VERSION}, the Web Operating System (the r is in OpeRating).

  * Every syscall is an HTTP request. Run \`http on\` to watch them.
  * Every error is an HTTP status code. 404 means file not found. Literally.
  * The whole OS is styleable: edit /etc/user.css.
  * The kernel is configured in CSS: edit /etc/kernel.css.
  * Type \`help\` for commands.
`;

const README = `# Hello from WOrS

You are reading a file stored in IndexedDB, fetched by an iframe, through a
service worker that is pretending to be a kernel. It is ${new Date().getFullYear()}.

Things to try:

- Open Terminal and run: ls -l /
- Run: http on       (now every command shows the HTTP requests it makes)
- Run: cat /boot/kernel.js | head 30     (the kernel is a file. You can read it.)
- Run: sudo rm /boot/kernel.js           (you can also delete it. Don't.)
- Open Settings and pick a theme. Then write your own in /etc/user.css.
- Open Calculator. It's a normal web app, so it ships with its own copy of
  WOrS, like an Electron app does. Check Task Manager to see the damage.
- Install any web app: Files > Install app (folder or .zip), or Browser > Install.
`;

const SYSTEM_APPS = [
  { file: 'terminal', name: 'Terminal', icon: '🖥️', entry: 'apps/terminal/index.html', size: '41 KB' },
  { file: 'files', name: 'Files', icon: '📁', entry: 'apps/files/index.html', size: '18 KB' },
  { file: 'notepad', name: 'Notepad', icon: '📝', entry: 'apps/notepad/index.html', size: '6 KB' },
  { file: 'code', name: 'Code', icon: '🧑‍💻', entry: 'apps/code/index.html', size: '48 KB' },
  { file: 'browser', name: 'Browser', icon: '🌐', entry: 'apps/browser/index.html', size: '9 KB' },
  { file: 'taskmgr', name: 'Task Manager', icon: '📊', entry: 'apps/taskmgr/index.html', size: '8 KB' },
  { file: 'settings', name: 'Settings', icon: '⚙️', entry: 'apps/settings/index.html', size: '14 KB' },
  { file: 'photos', name: 'Photos', icon: '🖼️', entry: 'apps/photos/index.html', size: '7 KB', opens: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'] },
  { file: 'media', name: 'Media Player', icon: '🎵', entry: 'apps/media/index.html', size: '8 KB', opens: ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'mp4', 'webm', 'ogv', 'mov', 'mkv'] },
  { file: 'store', name: 'App Store', icon: '🛍️', entry: 'apps/store/index.html', size: '11 KB' },
  { file: 'assistant', name: 'Assistant', icon: '🤖', entry: 'apps/assistant/index.html', size: '24 KB (plus one datacenter)' },
  { file: 'calendar', name: 'Calendar', icon: '📅', entry: 'apps/calendar/index.html', size: '17 KB', opens: ['ics'] },
  { file: 'clock', name: 'Clock', icon: '⏰', entry: 'apps/clock/index.html', size: '15 KB' },
  { file: 'weather', name: 'Weather', icon: '🌦️', entry: 'apps/weather/index.html', size: '12 KB (the sky not included)' },
  { file: 'contacts', name: 'Contacts', icon: '📇', entry: 'apps/contacts/index.html', size: '13 KB', opens: ['vcf'] },
  { file: 'chat', name: 'Chat', icon: '💬', entry: 'apps/chat/index.html', size: '25 KB (plus the cryptography, 0.1 MB)' },
  { file: 'writer', name: 'Writer', icon: '📘', entry: 'apps/writer/index.html', size: '0.1 MB (plus mammoth and docx, 0.7 MB, loaded the first time you open or save a .docx)', opens: ['docx', 'odt'] },
  { file: 'sheets', name: 'Sheets', icon: '📗', entry: 'apps/sheets/index.html', size: '0.1 MB (plus SheetJS, 0.5 MB, loaded the first time you open or save an .xlsx or .ods)', opens: ['xlsx', 'xls', 'ods', 'csv', 'tsv'] },
  { file: 'slides', name: 'Slides', icon: '📙', entry: 'apps/slides/index.html', size: '0.1 MB (plus PptxGenJS and JSZip, 0.4 MB, loaded the first time you export or import a .pptx)', opens: ['wslides', 'pptx'] },
];

const HOME_DIRS = ['/home/user/Desktop', '/home/user/Documents', '/home/user/Downloads', '/home/user/Pictures', '/home/user/Music', '/home/user/Videos', '/home/user/.Trash', '/var/lib'];

/** Things every machine should have, even ones that booted an older WOrS. */
async function ensureBasics(m) {
  const now = Date.now();
  for (const d of HOME_DIRS) {
    if (!(await idbGet('files', fkey(m, d)))) await mkdirp(m, d);
  }
  for (const app of SYSTEM_APPS) {
    const p = `/apps/${app.file}.wapp`;
    if (await idbGet('files', fkey(m, p))) continue;
    const blob = new Blob([JSON.stringify({ name: app.name, icon: app.icon, entry: app.entry, bundled: false, system: true, size: app.size, ...(app.opens ? { opens: app.opens } : {}) }, null, 2)]);
    await writeNode(m, p, { type: 'file', data: blob, mime: '', size: blob.size, mtime: now });
  }
  await copyFromServer(m, true);
}

const COPIED_FILES = [
  ['/boot/kernel.js', 'os/kernel.js'],
  ['/bin/arm-hello', 'examples/arm/hello.elf'],
  ['/bin/arm-dynamic-hello', 'examples/arm/dynamic-hello.elf'],
  ['/bin/arm-pie-hello', 'examples/arm/pie-hello.elf'],
  ['/bin/arm-thumb-pie', 'examples/arm/thumb-pie.elf'],
  ['/lib/wors/ld-demo.so', 'examples/arm/ld-demo.so'],
  ['/lib/wors/libdemo.so', 'examples/arm/libdemo.so'],
  ['/home/user/ARM-demos.md', 'examples/arm/README.md'],
  ['/bin/wasi-hello', 'examples/wasi/hello.wasm'],
  ['/bin/wasi-wc', 'examples/wasi/wc.wasm'],
  ['/bin/wasi-cp', 'examples/wasi/cp.wasm'],
  ['/bin/wasi-spin', 'examples/wasi/spin.wasm'],
  ['/bin/qjs', 'examples/wasi/quickjs-ng/qjs-wasi.wasm'],
  ['/home/user/WASI-demos.md', 'examples/wasi/README.md'],
  ['/apps/calculator/index.html', 'examples/calculator/index.html'],
  ['/apps/calculator/style.css', 'examples/calculator/style.css'],
  ['/apps/calculator/app.js', 'examples/calculator/app.js'],
];

async function seed(m) {
  klog(`machine ${m}: no root filesystem found, running first-boot setup`);
  const now = Date.now();
  for (const d of ['/', '/boot', '/etc', '/home', '/home/user', '/apps', '/tmp', '/var', '/var/log']) {
    await writeNode(m, d, { type: 'dir', mtime: now });
  }
  const text = (s) => new Blob([s], { type: 'text/plain' });
  const files = {
    '/etc/hostname': text(m === 'main' ? 'wors\n' : `wors-${m}\n`),
    '/etc/motd': text(MOTD),
    '/etc/user.css': text(USER_CSS),
    '/etc/kernel.css': text(KERNEL_CSS),
    '/etc/passwd': text('root:x:0:0:root:/root:/bin/sh\nuser:x:1000:1000:Signed in with WOrS:/home/user:/apps/terminal\n'),
    '/home/user/README.md': text(README),
    '/home/user/todo.txt': text('- finish WOrS\n- make everything a web app\n- make the web apps into an OS\n- ???\n'),
  };
  files['/apps/calculator.wapp'] = new Blob([JSON.stringify({
    name: 'Calculator', icon: '🧮', entry: 'fs:/apps/calculator/index.html', bundled: true, size: '2.4 GB',
    description: 'A perfectly ordinary web app. Ships with its own copy of WOrS, like any modern desktop app.',
  }, null, 2)]);
  for (const [p, blob] of Object.entries(files)) {
    await writeNode(m, p, { type: 'file', data: blob, mime: '', size: blob.size, mtime: now });
  }
  await copyFromServer(m);
  await ensureBasics(m);
}

async function copyFromServer(m, onlyMissing = false) {
  // Fetch them all at once (some are megabytes), then write them one at a time.
  const wanted = [];
  for (const [p, src] of COPIED_FILES) if (!onlyMissing || !(await idbGet('files', fkey(m, p)))) wanted.push([p, src]);
  const fetched = await Promise.all(wanted.map(async ([p, src]) => {
    try {
      const r = await fetch(new URL(src, self.registration.scope), { cache: 'no-cache' });
      if (!r.ok) throw new Error(r.status);
      return [p, src, await r.blob()];
    } catch (e) { return [p, src, null, e]; }
  }));
  for (const [p, src, blob, e] of fetched) {
    try {
      if (!blob) throw e;
      await mkdirp(m, parentOf(p));
      await writeNode(m, p, { type: 'file', data: blob, mime: '', size: blob.size, mtime: Date.now() });
    } catch (err) {
      klog(`could not copy ${src} -> ${p}: ${err.message}`);
    }
  }
}

/* --------------------------------------------------------------- processes */

const pkey = (m, pid) => `${m}:${String(pid).padStart(8, '0')}`;
async function procList(m) { return (await idbAll('proc', `${m}:`, `${m}:￿`)).map(([, v]) => v); }
// Hand out pids one at a time. Two spawns at once used to read the same counter before either
// wrote it back, so both got the same pid and the second replaced the first in the process table.
// The kernel is one instance, so chaining the read and the write is enough.
let pidLock = Promise.resolve();
function nextPid(m) {
  const next = pidLock.then(async () => {
    const n = (await idbGet('meta', `${m}:nextpid`)) || 2;
    await idbPut('meta', `${m}:nextpid`, n + 1);
    return n;
  });
  pidLock = next.catch(() => {});
  return next;
}

async function killTree(m, pid, signal) {
  const all = await procList(m);
  const victims = [];
  const walk = (p) => { victims.push(p); for (const c of all) if (c.ppid === p) walk(c.pid); };
  walk(pid);
  for (const v of victims) {
    await idbDel('proc', pkey(m, v));
    broadcast({ type: 'signal', machine: m, pid: v, signal });
  }
  return victims;
}

const UPDATE_REPO = 'Elf-Lord-Games/wors';

// "0.10.0" > "0.9.3". Tags may have a leading v.
function newerThan(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

// What is hosting WOrS: bare metal (wors-host), Electron, or nothing (a browser).
async function hostInfo() {
  try {
    const r = await fetch(new URL('_host/info', self.registration.scope), { headers: { 'X-WOrS-Host': '1' }, cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) return await r.json();
  } catch { /* no host */ }
  return null;
}

async function latestRelease() {
  const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const j = await r.json();
  return { version: String(j.tag_name).replace(/^v/, ''), tag: j.tag_name, name: j.name || j.tag_name, notes: j.body || '', url: j.html_url, published: j.published_at };
}

async function readJson(req) {
  try { return await req.json(); } catch { return {}; }
}

async function handleSys(req, url, m, path) {
  const method = req.method.toUpperCase();
  const seg = path.split('/').filter(Boolean);
  const call = seg[0] || '';

  switch (call) {
    case '': {
      return json(200, {
        kernel: KERNEL_VERSION,
        machine: m,
        syscalls: ['boot', 'proc', 'time', 'uname', 'whoami', 'meminfo', 'dmesg', 'machines', 'hack', 'notify', 'update', 'panic', 'reset', 'oauth/token'],
        note: 'Every syscall is an HTTP request. You are looking at the syscall table. As JSON.',
      }, m);
    }

    case 'whoami': {
      // Who the kernel thinks is asking: an isolated app's name, which only the window manager can set, or the system.
      const app = req.headers.get('X-WOrS-App');
      return json(200, app ? { app, isolated: true } : { app: null, isolated: false }, m);
    }

    case 'boot': {
      if (method !== 'POST') return err(405, 'POST /sys/boot to boot. GET is for people who are already booted.', m);
      const body = await readJson(req);
      if (!(await idbGet('files', fkey(m, '/etc/hostname')))) await seed(m);
      else await ensureBasics(m);
      await idbDel('proc', IDBKeyRange.bound(`${m}:`, `${m}:￿`));
      await idbPut('meta', `${m}:nextpid`, 2);
      await idbPut('proc', pkey(m, 1), {
        pid: 1, ppid: 0, name: 'init', title: body.kiosk ? 'init (bundled window manager)' : 'init (window manager)',
        entry: '(this browser tab)', icon: '🧠', state: 'R', priority: 0, started: Date.now(), machine: m,
      });
      await idbPut('meta', `${m}:booted`, Date.now());
      klog(`machine ${m}: booted${body.kiosk ? ' (bundled, kiosk mode)' : ''}`);
      return json(200, { kernel: KERNEL_VERSION, machine: m, booted: Date.now(), init: 1 }, m);
    }

    case 'proc': {
      const pid = seg[1] ? parseInt(seg[1], 10) : null;
      if (!pid) {
        if (method === 'GET') return json(200, await procList(m), m);
        if (method === 'POST') {
          const b = await readJson(req);
          if (!b.entry) return err(400, 'POST /sys/proc needs an "entry" (what to run)', m);
          const max = 256;
          const running = await procList(m);
          if (running.length >= max) return err(429, 'Too many processes. Close some tabs. I mean windows. I mean processes.', m);
          const p = {
            pid: await nextPid(m), ppid: b.ppid || 1, name: String(b.name || baseName(b.entry) || 'process'),
            title: String(b.title || b.name || b.entry), entry: String(b.entry), icon: b.icon || '🗔',
            args: b.args || {}, bundled: !!b.bundled, isolated: !!b.isolated, state: 'R', priority: 0, started: Date.now(),
            headless: !!b.headless, architecture: b.architecture || 'javascript',
            machine: m,
          };
          await idbPut('proc', pkey(m, p.pid), p);
          // Opening a file with an isolated app grants it that file (only the system can spawn).
          const opened = p.isolated && p.args && typeof p.args.path === 'string' ? norm(p.args.path) : null;
          if (opened && appId(p.entry) && opened !== '/' && !within(opened, '/etc/grants')) await grant(m, appId(p.entry), opened, 'rw');
          klog(`machine ${m}: spawned pid ${p.pid} (${p.name})`);
          broadcast({ type: 'spawn', machine: m, proc: p });
          return json(201, p, m);
        }
        return err(405, 'GET to list processes, POST to spawn one', m);
      }
      const p = await idbGet('proc', pkey(m, pid));
      if (method === 'GET') return p ? json(200, p, m) : err(404, `ESRCH: no such process ${pid}`, m);
      if (method === 'PATCH') {
        if (!p) return err(404, `ESRCH: no such process ${pid}`, m);
        const b = await readJson(req);
        for (const k of ['title', 'state', 'priority', 'icon']) if (k in b) p[k] = b[k];
        await idbPut('proc', pkey(m, pid), p);
        broadcast({ type: 'proc-update', machine: m, proc: p });
        return json(200, p, m);
      }
      if (method === 'DELETE') {
        const signal = (url.searchParams.get('signal') || 'TERM').toUpperCase().replace(/^SIG/, '');
        if (pid === 1) {
          klog('Kernel panic - not syncing: Attempted to kill init!');
          broadcast({ type: 'panic', machine: m, reason: 'Attempted to kill init! (exitcode=0x00000009)' });
          return err(418, 'Kernel panic - not syncing: Attempted to kill init!', m);
        }
        if (!p) return err(404, `ESRCH: no such process ${pid}`, m);
        const killed = await killTree(m, pid, signal);
        klog(`machine ${m}: SIG${signal} -> ${killed.join(', ')}`);
        return json(200, { killed, signal: 'SIG' + signal }, m);
      }
      return err(405, 'GET, PATCH or DELETE a process', m);
    }

    case 'time': {
      const now = new Date();
      return json(200, { now: now.getTime(), iso: now.toISOString(), note: 'Time is now an API. Please poll responsibly.' }, m);
    }

    case 'uname': {
      return respond(200, `WOrS ${(await hostname(m))} ${KERNEL_VERSION} #1 SMP PREEMPT_SERVICEWORKER ${navigator.userAgent} javascript WOrS/Web\n`, { 'Content-Type': 'text/plain; charset=utf-8' }, m);
    }

    case 'meminfo': {
      const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : {};
      const machines = await knownMachines();
      return json(200, {
        storage: { usedBytes: est.usage || 0, quotaBytes: est.quota || 0, backend: 'IndexedDB' },
        ram: { backend: 'whatever the browser tab is willing to give us' },
        swap: { backend: 'cookies', totalBytes: 4096, note: 'Accept cookies to enable swap.' },
        kernels: { running: machines.length, bundled: machines.filter((x) => x.startsWith('bundle-')).length },
      }, m);
    }

    case 'dmesg': return respond(200, dmesgBuf.join('\n') + '\n', { 'Content-Type': 'text/plain; charset=utf-8' }, m);

    case 'machines': {
      if (method === 'GET') {
        const out = [];
        for (const id of await knownMachines()) {
          out.push({ machine: id, booted: await idbGet('meta', `${id}:booted`), processes: (await procList(id)).length });
        }
        return json(200, out, m);
      }
      return err(405, 'GET /sys/machines', m);
    }

    case 'hack': return handleHackSys(req, method, seg[1], m);

    case 'notify': {
      if (method !== 'POST') return err(405, 'POST /sys/notify {title, body}', m);
      const b = await readJson(req);
      broadcast({ type: 'notify', machine: m, title: String(b.title || 'Notification'), body: String(b.body || ''), icon: b.icon || '🔔' });
      return json(202, { queued: true, note: 'Accepted. Whether a human sees it is out of our hands.' }, m);
    }

    case 'update': {
      // Updates come from GitHub releases. Where they get installed depends on
      // what is hosting WOrS: on bare metal, wors-host downloads the release;
      // in WOrS Lite, the web server already is the update, so we just ask the
      // browser for the newest kernel.
      const host = await hostInfo();
      const current = (host && host.version) || KERNEL_VERSION;
      if (method === 'GET') {
        let latest;
        try { latest = await latestRelease(); } catch (e) { return err(503, `Can't reach the update server: ${e.message}`, m); }
        const available = newerThan(latest.version, current);
        return json(available ? 426 : 200, {
          current, latest, available,
          host: host ? host.name || 'host' : 'browser',
          canInstall: host ? !!host.update : true,
          note: available ? 'Upgrade Required. Well, recommended. 426 is just more fun than 200.' : 'You are running the latest WOrS. For now.',
        }, m);
      }
      if (method === 'POST') {
        if (!hasSudo(req)) return err(403, 'EACCES: updating the operating system requires sudo', m);
        if (host) {
          if (!host.update) return err(501, `This host (${host.name || 'unknown'}) can't install updates. Get a newer build of it.`, m);
          const b = await readJson(req);
          let tag = b.tag;
          if (!tag) { try { tag = (await latestRelease()).tag; } catch (e) { return err(503, `Can't reach the update server: ${e.message}`, m); } }
          const r = await fetch(new URL('_host/update', self.registration.scope), {
            method: 'POST', headers: { 'X-WOrS-Host': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ tag }),
          });
          const out = await r.json().catch(() => ({}));
          if (!r.ok) return err(r.status === 404 ? 502 : r.status, out.error || `The host refused the update (HTTP ${r.status}).`, m);
          klog(`update: host installed ${tag}; it takes effect at the next reboot`);
          broadcast({ type: 'notify', machine: m, title: 'Update installed', body: `WOrS ${tag} is ready. Reboot to start using it.`, icon: '⬆️' });
          return json(202, { installed: tag, reboot: true, note: 'Accepted. Reboot to finish.' }, m);
        }
        let pending = false;
        try { const reg = await self.registration.update(); pending = !!(reg && (reg.installing || reg.waiting)); } catch { /* offline */ }
        if (pending) {
          klog('update: a new kernel is installing; it takes effect at the next reboot');
          broadcast({ type: 'notify', machine: m, title: 'Update installed', body: 'A new kernel is ready. Reboot to start using it.', icon: '⬆️' });
        }
        return json(pending ? 202 : 200, {
          reboot: pending,
          note: pending ? 'A new kernel is installing. Reboot to finish.' : 'The server has nothing newer. WOrS Lite always runs whatever the website serves.',
        }, m);
      }
      return err(405, 'GET /sys/update to check, POST /sys/update (sudo) to install', m);
    }

    case 'panic': {
      const b = await readJson(req);
      klog(`panic requested by userspace: ${b.reason || '(no reason given)'}`);
      broadcast({ type: 'panic', machine: m, reason: b.reason || 'Userspace asked nicely.' });
      return err(418, 'Kernel panic. Short and stout.', m);
    }

    case 'reset': {
      if (method !== 'POST') return err(405, 'POST /sys/reset', m);
      if (!hasSudo(req)) return err(403, 'EACCES: factory reset requires sudo', m);
      const t = (await db()).transaction(['files', 'proc', 'meta'], 'readwrite');
      for (const s of ['files', 'proc', 'meta']) t.objectStore(s).delete(IDBKeyRange.bound(`${m}:`, `${m}:￿`));
      await done(t);
      klog(`machine ${m}: factory reset`);
      broadcast({ type: 'reset', machine: m });
      return respond(205, null, {}, m);
    }

    case 'oauth': {
      if (seg[1] === 'token' && method === 'POST') {
        const b = await readJson(req);
        if (!b.code) return err(400, 'invalid_request: missing code', m);
        const token = 'wors_' + [...crypto.getRandomValues(new Uint8Array(18))].map((x) => x.toString(16).padStart(2, '0')).join('');
        return json(200, { access_token: token, token_type: 'Bearer', expires_in: 31536000, scope: b.scope || 'fs proc soul', user: 'user' }, m);
      }
      return err(404, 'Unknown OAuth endpoint', m);
    }

    default:
      return err(404, `ENOSYS: no such syscall '${call}'`, m);
  }
}

async function hostname(m) {
  const n = await idbGet('files', fkey(m, '/etc/hostname'));
  return n && n.data ? (await n.data.text()).trim() : 'wors';
}

async function knownMachines() {
  const keys = await idbKeys('meta');
  return [...new Set(keys.filter((k) => k.endsWith(':booted')).map((k) => k.slice(0, -':booted'.length)))];
}

/* ----------------------------------------------------------------- devices */

function handleDev(req, m, path) {
  const dev = path.replace(/^\//, '');
  const method = req.method.toUpperCase();
  switch (dev) {
    case '': return json(200, ['null', 'zero', 'random', 'urandom'], m);
    case 'null': return method === 'GET' ? respond(200, '', { 'Content-Type': 'text/plain' }, m) : respond(204, null, {}, m);
    case 'zero': return respond(200, new Uint8Array(1024), { 'Content-Type': 'application/octet-stream' }, m);
    case 'random':
    case 'urandom': return respond(200, crypto.getRandomValues(new Uint8Array(64)), { 'Content-Type': 'application/octet-stream' }, m);
    default: return err(404, `ENODEV: no such device '${dev}'`, m);
  }
}

/* ---------------------------------------------------------- dev machines */

/*
 * A dev machine is WOrS booted from a copy of its own source that lives in the
 * filesystem (say ~/src/wors, from `gh repo clone`). Browsers fetch service
 * worker scripts from the network, never through a service worker, so the
 * copy can't register its own sw.js. Instead this kernel runs the copy's
 * kernel (os/kernel.js, or sw.js in copies from before QuickJS) in here, with
 * a borrowed `self`: its own scope, its own IndexedDB database, and only its
 * own windows as clients. Every request under hack/<name>/ goes to it first,
 * and whatever it doesn't answer is served from the source folder. Edit the
 * kernel and the next request boots the new one. Break it and you get
 * 502 Bad Gateway, which is fair.
 *
 * The copy's pages normally run prebuilt bundles from runtime/dist/, which
 * nobody can rebuild inside WOrS. So in "source" mode (the default) its HTML
 * is rewritten to load the ES module sources directly: edit os/wm.js, reload,
 * and it's live. "bundles" mode serves the copy exactly as it would ship.
 */

const HACK_KERNELS = ['os/kernel.js', 'sw.js'];
async function hackKernelPath(m, src) {
  for (const f of HACK_KERNELS) {
    const n = await idbGet('files', fkey(m, join(src, f)));
    if (n && n.type === 'file') return join(src, f);
  }
  return null;
}

const hackKernels = new Map(); // name -> { stamp, promise }
const HACK_NAME = /^[a-z0-9-]{1,40}$/;
const hackScope = (name) => new URL(`hack/${name}/`, self.registration.scope).href;

async function hackInfo(name) {
  const reg = await idbGet('meta', `hack:${name}`);
  return reg && { ...reg, url: hackScope(name) };
}

async function handleHackSys(req, method, name, m) {
  if (!name) {
    if (method !== 'GET') return err(405, 'GET /sys/hack lists dev machines. POST /sys/hack/<name> {"src": "/home/user/src/wors"} makes one.', m);
    const keys = (await idbKeys('meta')).filter((k) => k.startsWith('hack:'));
    return json(200, await Promise.all(keys.map((k) => hackInfo(k.slice(5)))), m);
  }
  if (!HACK_NAME.test(name)) return err(400, 'Dev machine names are lowercase letters, digits and dashes.', m);
  if (method === 'GET') {
    const info = await hackInfo(name);
    return info ? json(200, info, m) : err(404, `No dev machine called '${name}'.`, m);
  }
  if (method === 'POST' || method === 'PUT') {
    const b = await readJson(req);
    const src = norm(b.src || '/home/user/src/wors');
    const mode = b.mode === 'bundles' ? 'bundles' : 'source';
    const index = await idbGet('files', fkey(m, join(src, 'index.html')));
    const kernel = await hackKernelPath(m, src);
    if (!index || index.type !== 'file' || !kernel) {
      return err(424, `${src} has no ${index ? HACK_KERNELS.join(' or ') : 'index.html'}. A dev machine boots from a copy of WOrS (try \`gh repo clone\`).`, m);
    }
    const existed = await idbGet('meta', `hack:${name}`);
    await idbPut('meta', `hack:${name}`, { name, machine: m, src, mode, created: (existed && existed.created) || Date.now() });
    dropHackKernel(name);
    klog(`dev machine ${name}: mounted ${src} at hack/${name}/`);
    return json(existed ? 200 : 201, await hackInfo(name), m);
  }
  if (method === 'DELETE') {
    if (!(await idbGet('meta', `hack:${name}`))) return err(404, `No dev machine called '${name}'.`, m);
    dropHackKernel(name);
    await idbDel('meta', `hack:${name}`);
    indexedDB.deleteDatabase(`hack-${name}:wors`);
    klog(`dev machine ${name}: deleted`);
    return respond(204, null, {}, m);
  }
  return err(405, 'GET, POST or DELETE /sys/hack/<name>', m);
}

function dropHackKernel(name) {
  const old = hackKernels.get(name);
  hackKernels.delete(name);
  if (old) old.promise.then((k) => k.shutdown(), () => {});
}

async function hackKernel(name, reg) {
  const kpath = await hackKernelPath(reg.machine, reg.src);
  if (!kpath) throw new Error(`${reg.src} has no ${HACK_KERNELS.join(' or ')}. A dev machine needs a kernel.`);
  const node = await idbGet('files', fkey(reg.machine, kpath));
  const stamp = `${reg.machine}|${reg.src}|${node.mtime}|${node.size}`;
  const cur = hackKernels.get(name);
  if (cur && cur.stamp === stamp) return cur.promise;
  if (cur) dropHackKernel(name);
  const promise = node.data.text().then((code) => bootHackKernel(name, reg, code, kpath));
  hackKernels.set(name, { stamp, promise });
  promise.catch(() => {
    const now = hackKernels.get(name);
    if (now && now.promise === promise) hackKernels.delete(name);
  });
  return promise;
}

function bootHackKernel(name, reg, code, kpath) {
  const scope = hackScope(name);
  const k = { name, reg, scope, scopePath: new URL(scope).pathname, listeners: {}, conns: [] };
  const registration = { scope, active: null, update: async () => {}, unregister: async () => false };
  const clients = {
    matchAll: async (o) => (await self.clients.matchAll(o)).filter((c) => c.url.startsWith(scope)),
    get: async (id) => { const c = await self.clients.get(id); return c && c.url.startsWith(scope) ? c : undefined; },
    claim: async () => {},
    openWindow: async () => null,
  };
  const addEventListener = (type, fn) => { (k.listeners[type] = k.listeners[type] || []).push(fn); };
  const idb = {
    open(dbName, version) {
      const full = `hack-${name}:${dbName}`;
      const r = version === undefined ? indexedDB.open(full) : indexedDB.open(full, version);
      r.addEventListener('success', () => k.conns.push(r.result));
      return r;
    },
    deleteDatabase: (dbName) => indexedDB.deleteDatabase(`hack-${name}:${dbName}`),
    cmp: (a, b) => indexedDB.cmp(a, b),
  };
  const kfetch = (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input), scope);
    return u.href.startsWith(scope) ? serveHackFile(k, u, input instanceof Request ? input : null) : fetch(input, init);
  };
  const own = {
    registration, clients, addEventListener, removeEventListener: () => {}, skipWaiting: async () => {}, indexedDB: idb, fetch: kfetch,
  };
  const fakeSelf = new Proxy(self, {
    get(t, key) {
      if (key in own) return own[key];
      const v = Reflect.get(t, key);
      return typeof v === 'function' && !/^[A-Z]/.test(String(key)) ? v.bind(t) : v;
    },
  });
  own.self = fakeSelf;
  own.globalThis = fakeSelf;
  const names = Object.keys(own);
  const bootKernel = new Function(...names, `${code}\n//# sourceURL=${scope}${kpath.slice(reg.src.length + 1)}`);
  bootKernel(...names.map((n) => own[n]));
  k.shutdown = () => { for (const c of k.conns) { try { c.close(); } catch { /* already closed */ } } };
  klog(`dev machine ${name}: booted ${kpath}`);
  return k;
}

async function serveHackFile(k, u, request) {
  let rel = u.pathname.slice(k.scopePath.length);
  try { rel = decodeURIComponent(rel); } catch { /* keep raw */ }
  const src = k.reg.src;
  const m = k.reg.machine;
  const path = norm(src + '/' + rel);
  if (path !== src && !path.startsWith(src + '/')) return err(403, 'Nice try. A dev machine can only see its own source folder.', m);
  let p = path;
  let n = await idbGet('files', fkey(m, p));
  if (n && n.type === 'dir') {
    if (!u.pathname.endsWith('/')) { const r = new URL(u); r.pathname += '/'; return Response.redirect(r.href, 301); }
    p = join(path, 'index.html');
    n = await idbGet('files', fkey(m, p));
  }
  if (!n || n.type !== 'file') return err(404, `ENOENT: '${p}' is not in this dev machine's source`, m);
  if (k.reg.mode !== 'bundles' && /\.html?$/i.test(p)) {
    const method = (request && request.method) || 'GET';
    const html = sourceModeHtml(await n.data.text());
    return respond(200, method === 'HEAD' ? null : html, { 'Content-Type': 'text/html; charset=utf-8', 'X-WOrS-Type': 'file', 'X-WOrS-Dev-Mode': 'source' }, m);
  }
  return serveFile(m, p, n, (request && request.method) || 'GET', request);
}

/** Point a built page back at its ES module sources, so edits run without a rebuild. */
function sourceModeHtml(html) {
  return html
    .replace(/[ \t]*<script\s+type="module"\s+src="[^"]*runtime\/dist\/browser\.js"><\/script>\n?/g, '')
    .replace(/<script\s+type="application\/wors"([^>]*)>([\s\S]*?)<\/script>/g, (all, attrs, body) => {
      const source = (attrs.match(/data-source="([^"]+)"/) || [])[1];
      return source ? `<script type="module" src="${source}"></script>` : `<script type="module">${body}</script>`;
    });
}

async function handleHack(event, url, name, rest) {
  const reg = await idbGet('meta', `hack:${name}`);
  if (!reg) return err(404, `No dev machine called '${name}'. Run \`hack\` in Terminal, or POST sys/hack/${name} {"src": "/home/user/src/wors"}.`);
  if (!rest) { const r = new URL(url); r.pathname += '/'; return Response.redirect(r.href, 301); }
  let k;
  try {
    k = await hackKernel(name, reg);
  } catch (e) {
    klog(`dev machine ${name}: kernel failed to boot: ${e && e.stack ? e.stack : e}`);
    return err(502, `the dev kernel in ${reg.src} failed to boot: ${e && e.message ? e.message : e}`);
  }
  let answer = null;
  const ev = {
    request: event.request,
    clientId: event.clientId,
    resultingClientId: event.resultingClientId,
    respondWith(p) { answer = Promise.resolve(p); },
    waitUntil(p) { event.waitUntil(Promise.resolve(p).catch(() => {})); },
  };
  let res;
  try {
    for (const fn of k.listeners.fetch || []) fn(ev);
    res = answer ? await answer : await serveHackFile(k, url, event.request);
  } catch (e) {
    klog(`dev machine ${name}: kernel oops: ${e && e.stack ? e.stack : e}`);
    return err(502, `the dev kernel crashed: ${e && e.message ? e.message : e}`);
  }
  try { res.headers.set('X-WOrS-Hosted-By', SERVER); } catch { /* redirects have immutable headers */ }
  return res;
}

/* ----------------------------------------------------------- node_modules */

// GET node_modules/<pkg>[/<subpath>] answers what `import x from '<pkg>/<subpath>'`
// means, from /node_modules (npm install puts packages there). WOrS is a
// browser: it reads the "browser" and "import" conditions first.
//   - An ES module: a redirect to its file, so its own relative imports
//     resolve next to it.
//   - CommonJS (most of npm, still): the browser can't run that, so the kernel
//     does what Node does. It wraps each file in a function with require,
//     module and exports, bundles everything the entry requires, and finds the
//     export names by reading the source. The result is an ES module.
//   - JSON: export default the data.
// node_modules/<a>/node_modules/<b> is <b> as <a> sees it (a nested install),
// and node_modules/<pkg>/%23name is the package's own "#name" import.
const IMPORT_CONDITIONS = ['browser', 'import', 'module', 'default'];
const REQUIRE_CONDITIONS = ['browser', 'require', 'default'];
function pickExport(target, conds = IMPORT_CONDITIONS) {
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) { for (const t of target) { const p = pickExport(t, conds); if (p) return p; } return null; }
  if (!target || typeof target !== 'object') return null;
  for (const c of conds) if (c in target) { const p = pickExport(target[c], conds); if (p) return p; }
  return null;
}
function matchMap(map, key, conds) {
  const found = key in map ? pickExport(map[key], conds) : null;
  if (found) return found;
  for (const [k, v] of Object.entries(map)) {
    const star = k.indexOf('*');
    if (star < 0) continue;
    const before = k.slice(0, star), after = k.slice(star + 1);
    if (key.length >= k.length - 1 && key.startsWith(before) && key.endsWith(after)) {
      const t = pickExport(v, conds);
      if (t) return t.split('*').join(key.slice(before.length, key.length - after.length));
    }
  }
  return null;
}
function packageEntry(pkg, sub, conds = IMPORT_CONDITIONS) {
  if (sub && sub.startsWith('#')) {
    const t = pkg.imports ? matchMap(pkg.imports, sub, conds) : null;
    return t && t.startsWith('./') ? t.slice(2) : null; // a bare target (another package) isn't handled
  }
  const key = sub ? './' + sub : '.';
  let exp = pkg.exports;
  if (exp !== undefined && exp !== null) {
    if (typeof exp === 'string' || Array.isArray(exp) || !Object.keys(exp).some((k) => k.startsWith('.'))) exp = { '.': exp };
    const found = matchMap(exp, key, conds);
    if (found) return found.replace(/^\.\//, '');
    if (sub) return null; // not exported: the package said no
  }
  if (sub) return sub;
  const first = conds === REQUIRE_CONDITIONS ? '' : pkg.module;
  return String(first || (typeof pkg.browser === 'string' ? pkg.browser : '') || pkg.main || 'index.js').replace(/^\.\//, '');
}

const nmFile = async (m, p) => { const f = await idbGet('files', fkey(m, p)); return f && f.type === 'file' ? f : null; };
async function nmJson(m, p) { const f = await nmFile(m, p); if (!f) return null; try { return JSON.parse(await f.data.text()); } catch { return null; } }
const NM_GUESSES = ['', '.js', '.mjs', '.cjs', '.json', '/index.js', '/index.mjs', '/index.cjs', '/index.json'];
/** The first of p, p.js, p.json, p/index.js... that is a file, else null. */
async function nmProbe(m, p, guesses = NM_GUESSES) {
  for (const g of guesses) { const f = norm(p + g); if (await nmFile(m, f)) return f; }
  const pkg = await nmJson(m, norm(p + '/package.json'));
  const main = pkg && (typeof pkg.browser === 'string' ? pkg.browser : pkg.main);
  if (main) return nmProbe(m, norm(p + '/' + main), NM_GUESSES.slice(0, 5));
  return null;
}
/** The package a file belongs to: the nearest folder above it with a package.json. */
async function nmPackageOf(m, file) {
  for (let d = parentOf(file); d && d !== '/'; d = parentOf(d)) {
    if (baseName(d) === 'node_modules') break;
    const pkg = await nmJson(m, d + '/package.json');
    if (pkg) return { dir: d, pkg };
  }
  return null;
}
// A package's object "browser" field swaps files or modules: { "./lib/node.js": "./lib/browser.js", "fs": false }.
function browserSwap(owner, key) {
  const b = owner && owner.pkg.browser;
  if (!b || typeof b !== 'object') return undefined;
  const bare = key.replace(/^\.\//, '');
  for (const k of [key, bare, './' + bare, bare + '.js', './' + bare + '.js']) if (k in b) return b[k];
  return undefined;
}
const NODE_BUILTINS = new Set('assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib'.split(' '));
/** What require(spec) means in file `from`: a file path, 'builtin:<name>', or null for nothing. */
async function nmResolveRequire(m, from, spec) {
  if (spec.startsWith('node:')) return 'builtin:' + spec.slice(5).split('/')[0];
  const owner = await nmPackageOf(m, from);
  if (spec.startsWith('.') || spec.startsWith('/')) {
    const target = spec.startsWith('/') ? norm(spec) : norm(parentOf(from) + '/' + spec);
    if (owner && target.startsWith(owner.dir + '/')) {
      const swapped = browserSwap(owner, './' + target.slice(owner.dir.length + 1));
      if (swapped === false) return 'builtin:empty';
      if (typeof swapped === 'string') return nmProbe(m, norm(owner.dir + '/' + swapped));
    }
    return nmProbe(m, target);
  }
  if (owner) {
    const swapped = browserSwap(owner, spec);
    if (swapped === false) return 'builtin:empty';
    if (typeof swapped === 'string') {
      if (swapped.startsWith('.')) return nmProbe(m, norm(owner.dir + '/' + swapped));
      spec = swapped;
    }
    if (spec.startsWith('#')) { const t = packageEntry(owner.pkg, spec, REQUIRE_CONDITIONS); return t ? nmProbe(m, norm(owner.dir + '/' + t)) : null; }
  }
  const parts = spec.split('/');
  const n = parts[0].startsWith('@') ? 2 : 1;
  const name = parts.slice(0, n).join('/'), sub = parts.slice(n).join('/');
  // Node's lookup: the node_modules folders from here up to the root.
  for (let d = parentOf(from); d; d = parentOf(d)) {
    if (baseName(d) !== 'node_modules') {
      const dir = norm(d + '/node_modules/' + name);
      const pkg = await nmJson(m, dir + '/package.json');
      if (pkg) { const entry = packageEntry(pkg, sub, REQUIRE_CONDITIONS); return entry ? nmProbe(m, norm(dir + '/' + entry)) : null; }
    }
    if (d === '/') break;
  }
  // Not installed. A Node built-in becomes an empty stub; anything else fails when it's required.
  return NODE_BUILTINS.has(name) ? 'builtin:' + name : null;
}
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/[^\n]*/g, '$1');
/** CommonJS, as Node decides it: .cjs, or .js outside a "type": "module" package, with no import/export in it. */
async function nmIsCommonJS(m, file, text) {
  if (/\.cjs$/i.test(file)) return true;
  if (/\.(mjs|json)$/i.test(file)) return false;
  const owner = await nmPackageOf(m, file);
  if (owner && owner.pkg.type === 'module') return false;
  return !/(^|[;\n}])\s*(import\s*[{*'"]|import\s+[\w$]|export\s*[{*]|export\s+[\w$])/.test(stripComments(text));
}
// Export names, found the way Node's cjs-module-lexer finds them: exports.x =,
// Object.defineProperty(exports, 'x'), module.exports = { x, y }, and
// re-exports via module.exports = require('...') and __exportStar(require(...)).
function cjsNames(text) {
  const src = stripComments(text);
  const names = new Set(), reexports = [];
  for (const mm of src.matchAll(/\b(?:module\.)?exports\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(['"])([^'"]+)\2\s*\])\s*=(?!=)/g)) names.add(mm[1] || mm[3]);
  for (const mm of src.matchAll(/Object\.defineProperty\(\s*(?:module\.)?exports\s*,\s*(['"])([^'"]+)\1/g)) names.add(mm[2]);
  for (const mm of src.matchAll(/\bmodule\.exports\s*=\s*require\(\s*(['"])([^'"]+)\1\s*\)/g)) reexports.push(mm[2]);
  for (const mm of src.matchAll(/__exportStar\(\s*require\(\s*(['"])([^'"]+)\1\s*\)/g)) reexports.push(mm[2]);
  for (const mm of src.matchAll(/\bmodule\.exports\s*=\s*\{/g)) {
    let depth = 1, i = mm.index + mm[0].length, start = i;
    for (; i < src.length && depth; i++) {
      const c = src[i];
      if (c === '{' || c === '(' || c === '[') depth++;
      else if (c === '}' || c === ')' || c === ']') depth--;
      if ((c === ',' && depth === 1) || depth === 0) {
        const km = /^\s*(?:(['"])([^'"]+)\1|(?:get\s+|set\s+|async\s+)?([A-Za-z_$][\w$]*))/.exec(src.slice(start, i));
        if (km) names.add(km[2] || km[3]);
        start = i + 1;
      }
    }
  }
  names.delete('__esModule');
  return { names, reexports };
}
async function cjsModule(m, entry) {
  const files = new Map();
  const queue = [entry];
  let bytes = 0;
  while (queue.length) {
    const p = queue.shift();
    if (files.has(p)) continue;
    if (files.size >= 3000 || bytes > 40e6) return err(507, `${entry} requires more than WOrS will bundle (3000 files, 40 MB)`, m);
    const text = await (await nmFile(m, p)).data.text();
    bytes += text.length;
    if (/\.json$/i.test(p)) { files.set(p, { json: text }); continue; }
    if (!(await nmIsCommonJS(m, p, text))) { files.set(p, { esm: true }); continue; }
    const deps = {};
    for (const mm of stripComments(text).matchAll(/\brequire\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g)) {
      if (mm[2] in deps) continue;
      const r = await nmResolveRequire(m, p, mm[2]);
      deps[mm[2]] = r;
      if (r && !r.startsWith('builtin:')) queue.push(r);
    }
    files.set(p, { code: text, deps });
  }
  // Named exports: the entry's own, plus whatever it re-exports.
  const names = new Set();
  const seen = new Set();
  const collect = (p, depth) => {
    const f = files.get(p);
    if (seen.has(p) || depth > 8 || !f || !f.code) return;
    seen.add(p);
    const { names: ns, reexports } = cjsNames(f.code);
    for (const n of ns) names.add(n);
    for (const r of reexports) if (f.deps[r] && !f.deps[r].startsWith('builtin:')) collect(f.deps[r], depth + 1);
  };
  collect(entry, 0);
  names.delete('default');
  const out = [
    `// ${entry}: CommonJS, made into an ES module by the WOrS kernel (see the node_modules route).`,
    'const __process = globalThis.process || { env: { NODE_ENV: "production" }, browser: true, platform: "browser", version: "", versions: {}, argv: [], cwd: () => "/", nextTick: (f, ...a) => queueMicrotask(() => f(...a)), on() { return this; }, once() { return this; }, off() { return this; }, emit() { return false; } };',
    'const __files = {',
  ];
  for (const [p, f] of files) {
    if (f.json !== undefined) out.push(`${JSON.stringify(p)}: { json: ${JSON.stringify(f.json)} },`);
    else if (f.esm) out.push(`${JSON.stringify(p)}: { esm: true },`);
    // new Function, not a function written here: CommonJS is sloppy-mode code, and modules are strict.
    else out.push(`${JSON.stringify(p)}: { deps: ${JSON.stringify(f.deps)}, fn: new Function("exports", "require", "module", "__filename", "__dirname", "process", "global", ${JSON.stringify(`${f.code}\n//# sourceURL=wors-cjs://${p}`)}) },`);
  }
  out.push(
    '};',
    'const __cache = {};',
    'function __load(p) {',
    '  if (p.startsWith("builtin:")) return p === "builtin:process" ? __process : {};',
    '  if (__cache[p]) return __cache[p].exports;',
    '  const f = __files[p];',
    '  if (f.esm) throw new Error("WOrS: " + p + " is an ES module, and require() can\'t load one synchronously");',
    '  const module = { exports: {}, id: p, filename: p, loaded: false, children: [] };',
    '  __cache[p] = module;',
    '  if (f.json !== undefined) { module.exports = JSON.parse(f.json); return module.exports; }',
    '  const require = (s) => { const t = f.deps[s]; if (!t) { const e = new Error("Cannot find module \'" + s + "\' (required by " + p + ")"); e.code = "MODULE_NOT_FOUND"; throw e; } return __load(t); };',
    '  require.resolve = (s) => f.deps[s] || s;',
    '  require.cache = __cache;',
    '  f.fn.call(module.exports, module.exports, require, module, p, p.slice(0, p.lastIndexOf("/")), __process, globalThis);',
    '  module.loaded = true;',
    '  return module.exports;',
    '}',
    `const __e = __load(${JSON.stringify(entry)});`,
    'export default (__e && __e.__esModule && "default" in __e) ? __e.default : __e;',
  );
  const valid = [...names].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
  valid.forEach((n, i) => out.push(`const __n${i} = __e == null ? undefined : __e[${JSON.stringify(n)}];`));
  if (valid.length) out.push(`export { ${valid.map((n, i) => `__n${i} as ${n}`).join(', ')} };`);
  return respond(200, out.join('\n'), { 'Content-Type': 'text/javascript; charset=utf-8', 'X-WOrS-CommonJS': `${files.size} files` }, m);
}
async function handleNodeModules(req, m, path) {
  const parts = path.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const fsBase = new URL((m === 'main' ? '' : `vm/${m}/`) + 'fs', self.registration.scope).href;
  if (!parts.length) return Response.redirect(fsBase + '/node_modules/', 302);
  let root = '/node_modules', name, sub;
  for (;;) {
    const n = parts[0].startsWith('@') ? 2 : 1;
    name = parts.splice(0, n).join('/');
    if (parts[0] === 'node_modules' && parts.length > 1) { root = `${root}/${name}/node_modules`; parts.shift(); continue; }
    sub = parts.join('/');
    break;
  }
  const dir = `${root}/${name}`;
  const pkg = await nmJson(m, dir + '/package.json');
  if (!pkg) return err(404, `Cannot find module '${name}'. Try: npm install ${name}`, m);
  const entry = packageEntry(pkg, sub);
  if (!entry) return err(403, sub.startsWith('#') ? `${name} has no "imports" entry for '${sub}'` : `'./${sub}' is not exported by ${name} (see its package.json "exports")`, m);
  const file = await nmProbe(m, norm(`${dir}/${entry}`), NM_GUESSES.slice(0, 8));
  if (!file) {
    const types = /\.d\.[cm]?ts$/.test(entry) || (!pkg.main && !pkg.module && !pkg.exports && (pkg.types || pkg.typings));
    return err(404, types ? `${name} is only TypeScript types: there's no JavaScript in it to import` : `${name} says its entry is '${entry}', and there is no such file in ${dir}`, m);
  }
  const text = await (await nmFile(m, file)).data.text();
  if (/\.json$/i.test(file)) return respond(200, `export default ${text};`, { 'Content-Type': 'text/javascript; charset=utf-8' }, m);
  if (await nmIsCommonJS(m, file, text)) return cjsModule(m, file);
  return Response.redirect(fsBase + enc(file), 302);
}

/* ------------------------------------------------------------------ router */

/* ---------------------------------------------------------- isolated apps */
// A request with X-WOrS-App comes from an isolated app, through the window manager, which
// sets the header and drops any the app sent (docs/app-isolation.md). Such an app reaches
// its own folders, what /etc/grants/<app>.json grants it, and a few harmless syscalls.

const APP_SYSCALLS = new Set(['', 'whoami', 'time', 'uname', 'notify']);
const within = (p, root) => p === root || p.startsWith(root + '/');
// A copy of os/appid.js (tests/appid.test.js compares them): a dev machine runs this file by itself, so it can't import.
const label = (s, max = 63) => s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');

function hash(s) {
  let h = 0xcbf29ce484222325n;
  for (const c of new TextEncoder().encode(s)) h = BigInt.asUintN(64, (h ^ BigInt(c)) * 0x100000001b3n);
  return h.toString(36);
}

/**
 * fs:/apps/<app>/... is <app>. fs:/node_modules/<pkg>/... is npm--<pkg>, with a hash of the name
 * when a DNS label can't hold it exactly, so @a/b and a-b stay two apps. Anything else is null.
 */
function appId(entry) {
  const s = String(entry);
  const dir = (s.match(/^fs:\/apps\/([^/]+)\//) || [])[1];
  if (dir) return label(dir) || null;
  const pkg = (s.match(/^fs:\/node_modules\/((?:@[^/]+\/)?[^/@][^/]*)\//) || [])[1];
  if (!pkg) return null;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pkg) && pkg.length <= 58 ? `npm--${pkg}` : `npm--${label(pkg, 40) || 'x'}--${hash(pkg)}`;
}
async function grantsOf(m, app) {
  const n = await idbGet('files', fkey(m, `/etc/grants/${app}.json`));
  try { return (n && n.data && JSON.parse(await n.data.text()).paths) || {}; } catch { return {}; }
}
async function grant(m, app, path, mode) {
  const g = await grantsOf(m, app);
  if (g[path] === 'rw' || g[path] === mode) return;
  g[path] = mode;
  await mkdirp(m, '/etc/grants');
  const data = new Blob([JSON.stringify({ paths: g }, null, 2) + '\n'], { type: 'application/json' });
  await writeNode(m, `/etc/grants/${app}.json`, { type: 'file', data, mime: 'application/json', size: data.size, mtime: Date.now() });
}
async function appMay(m, app, path, write) {
  if (within(path, '/etc/grants')) return false;
  if (within(path, `/home/user/.local/share/${app}`)) return true;
  if (within(path, `/apps/${app}`)) return !write;
  // Packages are public code, and an app imports its dependencies. The theme is for every app.
  if (within(path, '/node_modules') || path === '/etc/user.css') return !write;
  let best = '', mode = null;
  for (const [p, md] of Object.entries(await grantsOf(m, app))) {
    const root = norm(p);
    if (root === '/' || root === '/home' || root === '/home/user') continue; // never everything at once
    if (within(path, root) && root.length > best.length) { best = root; mode = md; }
  }
  return mode === 'rw' || (mode === 'r' && !write);
}
/** null if an isolated app may make this request, else the 403 to answer with. */
async function appGate(req, url, m, kind, path, app) {
  const method = req.method.toUpperCase();
  const no = (what) => err(403, `EACCES: ${app} can't ${what}`, m);
  if (!/^[a-z0-9-]{1,63}$/.test(app)) return no('be named that');
  // The desktop passes sudo on only after the person allowed this one request (os/isolation.js).
  if (hasSudo(req)) return kind === 'fs' && within(path, '/etc/grants') ? no('change its own permissions') : null;
  if (kind === 'fs') {
    const n = await idbGet('files', fkey(m, path));
    if (n && n.secret) return no(`touch '${path}': it's a secret`); // whatever its grants say
    const reads = ['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'COPY'].includes(method);
    if (!(await appMay(m, app, path, !reads))) return no(`${reads ? 'read' : 'change'} '${path}'`);
    if (method === 'MOVE' || method === 'COPY') {
      let dest = null;
      try { dest = parseFsUrl(new URL(req.headers.get('Destination') || '', url)); } catch { /* the handler says 400 */ }
      if (dest && !(await appMay(m, app, dest.path, true))) return no(`change '${dest.path}'`);
    }
    return null;
  }
  if (kind === 'sys') {
    const [call, id] = path.split('/').filter(Boolean);
    if (APP_SYSCALLS.has(call || '')) return null;
    if (call === 'proc' && id && ['GET', 'PATCH', 'DELETE'].includes(method)) {
      const p = await idbGet('proc', pkey(m, parseInt(id, 10)));
      if (p && p.isolated && appId(p.entry) === app) return null; // its own windows
    }
    return no(`use /sys/${call || ''}`);
  }
  if (kind === 'node_modules' && (method === 'GET' || method === 'HEAD')) return null;
  return no(`use /${kind}`);
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(SCOPE_PATH)) return;
  const hm = url.pathname.slice(SCOPE_PATH.length).match(/^hack\/([a-z0-9-]+)(\/.*)?$/);
  if (hm) {
    event.respondWith(handleHack(event, url, hm[1], hm[2]).catch((e) => err(500, `Kernel oops: ${e && e.message ? e.message : e}`)));
    return;
  }
  const mm = url.pathname.slice(SCOPE_PATH.length).match(/^(?:vm\/([a-z0-9-]+)\/)?(fs|sys|dev|node_modules)(\/.*)?$/);
  if (!mm) {
    // Not a syscall: the OS's own files. Always revalidate them, so an update
    // can't leave you running a new wm.js against a cached old sdk.js.
    if (event.request.method === 'GET' && /\.(js|css|html)$|\/$/.test(url.pathname)) {
      event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(() => fetch(event.request)));
    }
    return;
  }
  const machine = mm[1] || 'main';
  const kind = mm[2];
  const path = norm(mm[3] || '/');
  const t0 = performance.now();
  event.respondWith((async () => {
    let res;
    try {
      const app = event.request.headers.get('X-WOrS-App');
      const denied = app ? await appGate(event.request, url, machine, kind, path, app) : null;
      if (denied) res = denied;
      else if (kind === 'fs') res = await handleFs(event.request, url, machine, path);
      else if (kind === 'sys') res = await handleSys(event.request, url, machine, path);
      else if (kind === 'node_modules') res = await handleNodeModules(event.request, machine, path);
      else res = handleDev(event.request, machine, path);
    } catch (e) {
      klog(`Oops: ${e && e.stack ? e.stack : e}`);
      res = err(500, `Kernel oops: ${e && e.message ? e.message : e}`, machine);
    }
    if (res.type !== 'opaqueredirect' && res.status !== 301 && res.status !== 302) {
      try { res.headers.set('Server-Timing', `kernel;dur=${(performance.now() - t0).toFixed(2)}`); } catch { /* immutable */ }
    }
    return res;
  })());
});
