/*
 * libwors: the WOrS userspace library.
 *
 * Every function here ends in fetch(). That's not an implementation detail,
 * that's the whole idea: syscalls are HTTP requests to the kernel (a service
 * worker), and errors are HTTP status codes.
 */

export const VERSION = '0.1.0';
export const base = new URL('../', import.meta.url).href;
const qs = new URLSearchParams(location.search);
export const machine = ((qs.get('m') || 'main').toLowerCase().replace(/[^a-z0-9-]/g, '')) || 'main';
export const pid = parseInt(qs.get('pid') || '0', 10) || null;
export let args = {};
try { args = JSON.parse(qs.get('args') || '{}'); } catch { args = {}; }
export const prefix = base + (machine === 'main' ? '' : `vm/${machine}/`);

export const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

/* --------------------------------------------------------------- tracing */

const traceListeners = new Set();
export function onTrace(fn) { traceListeners.add(fn); return () => traceListeners.delete(fn); }

let sudoNext = false;
export function sudo(on = true) { sudoNext = on; }

/* -------------------------------------------------------------- requests */

export class SysError extends Error {
  constructor(r, message) {
    super(message);
    this.status = r.status;
    this.statusText = r.statusText;
    this.response = r;
  }
}

/**
 * Make a syscall. `path` is relative to this machine's root, e.g. "fs/etc/motd"
 * or "sys/proc". Absolute http(s) URLs are fetched as-is (that's `curl`).
 */
export async function req(method, path, { body, headers = {} } = {}) {
  const h = { ...headers };
  let b = body;
  if (b !== undefined && b !== null && typeof b === 'object' && !(b instanceof Blob) && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b) && !(b instanceof FormData)) {
    b = JSON.stringify(b);
    h['Content-Type'] = h['Content-Type'] || 'application/json';
  }
  if (sudoNext) h['X-WOrS-Sudo'] = 'please';
  const url = /^[a-z]+:/i.test(path) ? path : prefix + path.replace(/^\//, '');
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(url, { method, body: b, headers: h, cache: 'no-store' });
  } catch (e) {
    const r = { status: 0, statusText: 'Network Error', ok: false, method, url, ms: performance.now() - t0, error: e };
    traceListeners.forEach((fn) => fn(r));
    throw new SysError(r, `${method} ${url}: ${e.message}`);
  }
  const blob = await res.blob();
  const r = {
    status: res.status,
    statusText: res.statusText,
    ok: res.ok,
    method,
    url,
    path: url.startsWith(prefix) ? '/' + url.slice(prefix.length) : url,
    ms: performance.now() - t0,
    headers: res.headers,
    blob,
    text: () => blob.text(),
    json: async () => JSON.parse(await blob.text()),
  };
  traceListeners.forEach((fn) => fn(r));
  return r;
}

async function errorMessage(r) {
  try { const j = await r.json(); if (j && j.error) return j.error; } catch { /* not json */ }
  return `${r.status} ${r.statusText}`;
}

async function must(promise) {
  const r = await promise;
  if (!r.ok) throw new SysError(r, await errorMessage(r));
  return r;
}

/* ------------------------------------------------------------ filesystem */

export const fs = {
  url: (p) => prefix + 'fs' + enc(norm(p)),
  async stat(p) {
    const r = await req('HEAD', 'fs' + enc(norm(p)));
    if (!r.ok) return null;
    return { type: r.headers.get('X-WOrS-Type') || 'file', size: +(r.headers.get('Content-Length') || 0), mtime: r.headers.get('Last-Modified') };
  },
  async list(p) { return (await must(req('GET', 'fs' + enc(norm(p)), { headers: { Accept: 'application/json' } }))).json(); },
  async read(p) { return (await must(req('GET', 'fs' + enc(norm(p))))).text(); },
  async readBlob(p) { return (await must(req('GET', 'fs' + enc(norm(p))))).blob; },
  async readJson(p) { return JSON.parse(await fs.read(p)); },
  async write(p, data, { parents = false } = {}) {
    const headers = {};
    if (parents) headers['X-WOrS-Parents'] = '1';
    if (typeof data === 'string') headers['Content-Type'] = 'text/plain; charset=utf-8';
    return must(req('PUT', 'fs' + enc(norm(p)), { body: data instanceof Blob || typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : JSON.stringify(data, null, 2), headers }));
  },
  async mkdir(p, { parents = false } = {}) { return must(req('MKCOL', 'fs' + enc(norm(p)), { headers: parents ? { 'X-WOrS-Parents': '1' } : {} })); },
  async rm(p, { recursive = false } = {}) { return must(req('DELETE', 'fs' + enc(norm(p)), { headers: recursive ? { Depth: 'infinity' } : {} })); },
  async move(from, to) { return must(req('MOVE', 'fs' + enc(norm(from)), { headers: { Destination: fs.url(to) } })); },
  async copy(from, to) { return must(req('COPY', 'fs' + enc(norm(from)), { headers: { Destination: fs.url(to) } })); },
  async exists(p) { return !!(await fs.stat(p)); },
};

export function norm(p, cwd = '/') {
  const parts = [];
  const full = (p || '').startsWith('/') ? p : cwd + '/' + (p || '');
  for (const s of full.replace(/^~(?=\/|$)/, '/home/user').split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') parts.pop(); else parts.push(s);
  }
  return '/' + parts.join('/');
}

/* ------------------------------------------------------------- processes */

export const proc = {
  async list() { return (await must(req('GET', 'sys/proc'))).json(); },
  async get(p) { return (await must(req('GET', `sys/proc/${p}`))).json(); },
  async spawn(spec) { return (await must(req('POST', 'sys/proc', { body: { ppid: pid || 1, ...spec } }))).json(); },
  async kill(p, signal = 'TERM') { return (await must(req('DELETE', `sys/proc/${p}?signal=${encodeURIComponent(signal)}`))).json(); },
  async update(p, patch) { return (await must(req('PATCH', `sys/proc/${p}`, { body: patch }))).json(); },
};

export async function setTitle(title) { if (pid) await proc.update(pid, { title }); document.title = title; }
export async function exit() { if (pid) await proc.kill(pid, 'TERM').catch(() => {}); }

/* ----------------------------------------------------------------- apps */

export const TEXT_EXT = /\.(txt|md|css|js|mjs|json|wapp|html?|xml|csv|log|svg|sh|ts|py|rs|toml|ya?ml|ini|conf)$/i;

export async function launch(wappPath, extra = {}) {
  const w = await fs.readJson(wappPath);
  return proc.spawn({ name: w.name, title: w.name, icon: w.icon, entry: w.entry, bundled: !!w.bundled, ...extra });
}

const SYSTEM = {
  terminal: { name: 'Terminal', icon: '🖥️', entry: 'apps/terminal/index.html' },
  files: { name: 'Files', icon: '📁', entry: 'apps/files/index.html' },
  notepad: { name: 'Notepad', icon: '📝', entry: 'apps/notepad/index.html' },
  browser: { name: 'Browser', icon: '🌐', entry: 'apps/browser/index.html' },
  taskmgr: { name: 'Task Manager', icon: '📊', entry: 'apps/taskmgr/index.html' },
  settings: { name: 'Settings', icon: '⚙️', entry: 'apps/settings/index.html' },
};

export function run(app, a = {}) {
  const s = SYSTEM[app];
  if (!s) throw new Error(`no such system app: ${app}`);
  return proc.spawn({ ...s, title: s.name, args: a });
}

/** Open a path or URL with whatever makes sense. */
export async function open(target) {
  if (/^https?:\/\//i.test(target)) return run('browser', { url: target });
  const p = norm(target);
  const st = await fs.stat(p);
  if (!st) throw new Error(`404: ${p}: no such file or directory`);
  if (st.type === 'dir') return run('files', { path: p });
  if (/\.wapp$/i.test(p)) return launch(p);
  if (/\.html?$/i.test(p)) return run('browser', { url: fs.url(p) });
  if (TEXT_EXT.test(p)) return run('notepad', { path: p });
  return run('browser', { url: fs.url(p) });
}

/* --------------------------------------------------------------- events */

const handlers = new Set();
export function on(fn) { handlers.add(fn); return () => handlers.delete(fn); }

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || !msg.wors) return;
    handlers.forEach((fn) => fn(msg));
  });
  navigator.serviceWorker.startMessages();
}

/* ---------------------------------------------------------------- theme */

/** Load the base theme + /etc/user.css into this document and keep it live. */
export function applyTheme(appName) {
  if (appName) document.body.dataset.app = appName;
  document.body.classList.add('wors-app');
  let link = document.getElementById('wors-user-css');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'stylesheet';
    link.id = 'wors-user-css';
    document.head.appendChild(link);
  }
  const reload = () => { link.href = fs.url('/etc/user.css') + '?t=' + Date.now(); };
  reload();
  on((m) => { if (m.type === 'fs-change' && m.machine === machine && m.path === '/etc/user.css') reload(); });
  on((m) => {
    if (m.type === 'signal' && m.machine === machine && m.pid === pid) window.dispatchEvent(new CustomEvent('wors-signal', { detail: m.signal }));
  });
}

/* -------------------------------------------------------------- helpers */

export function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i];
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Minimal .zip reader (stored + deflate), so you can install web apps from a zip. */
export async function unzip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const out = [];
  const td = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('bad zip central directory');
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = td.decode(buf.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + csize);
    let bytes;
    if (method === 0) bytes = data;
    else if (method === 8) bytes = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error(`unsupported zip compression method ${method} in ${name}`);
    out.push({ name, blob: new Blob([bytes]) });
  }
  return out;
}

/**
 * Install a static web app (a list of {name, blob} files that includes an
 * index.html) into /apps/<slug>/ and write /apps/<slug>.wapp.
 */
export async function installFiles(appName, files, { icon = '📦', bundled = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  // If everything is inside one top-level folder, strip it.
  const names = files.map((f) => f.name.replace(/^\/+/, ''));
  const tops = new Set(names.map((n) => n.split('/')[0]));
  let strip = '';
  if (tops.size === 1 && names.every((n) => n.includes('/'))) strip = [...tops][0] + '/';
  const rel = files.map((f, i) => ({ path: names[i].slice(strip.length), blob: f.blob }));
  const index = rel.find((f) => f.path.toLowerCase() === 'index.html') || rel.find((f) => /(^|\/)index\.html$/i.test(f.path));
  if (!index) throw new Error('no index.html found: a web app needs one');
  const root = `/apps/${slug}`;
  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  for (const f of rel) await fs.write(`${root}/${f.path}`, f.blob, { parents: true });
  const totalBytes = rel.reduce((a, f) => a + f.blob.size, 0);
  const wapp = {
    name: appName, icon, entry: `fs:${root}/${index.path}`, bundled,
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: new Date().toISOString(),
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}

export async function installUrl(appName, url, { icon = '🌍', bundled = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  const wapp = { name: appName, icon, entry: url, bundled, size: bundled ? '2.4 GB' : '0 B (it lives on someone else\'s computer)', installed: new Date().toISOString() };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}

const WOrS = { VERSION, base, machine, pid, args, prefix, req, fs, proc, norm, run, open, launch, on, onTrace, sudo, setTitle, exit, applyTheme, fmtBytes, esc, unzip, installFiles, installUrl, SysError, enc };
globalThis.WOrS = WOrS;
export default WOrS;
