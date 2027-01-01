/*
 * libwors: the WOrS userspace library.
 *
 * Every function here ends in fetch(). That's not an implementation detail,
 * that's the whole idea: syscalls are HTTP requests to the kernel (a service
 * worker), and errors are HTTP status codes.
 */

export const VERSION = '0.5.0';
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
  /** { secret: true } for a key or token: encrypted at rest, never served to an installed app, left out of backups. */
  async write(p, data, { parents = false, secret = false } = {}) {
    const headers = {};
    if (parents) headers['X-WOrS-Parents'] = '1';
    if (secret) headers['X-WOrS-Secret'] = '1';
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

export const TEXT_EXT = /\.(txt|md|css|js|mjs|json|wapp|html?|xml|csv|log|svg|sh|ts|py|rs|toml|ya?ml|ini|conf|ics|vcf)$/i;

export async function launch(wappPath, extra = {}) {
  const w = await fs.readJson(wappPath);
  return proc.spawn({ name: w.name, title: w.name, icon: w.icon, entry: w.entry, bundled: !!w.bundled, isolated: !!w.isolated, ...extra });
}

const SYSTEM = {
  terminal: { name: 'Terminal', icon: '🖥️', entry: 'apps/terminal/index.html' },
  files: { name: 'Files', icon: '📁', entry: 'apps/files/index.html' },
  notepad: { name: 'Notepad', icon: '📝', entry: 'apps/notepad/index.html' },
  code: { name: 'Code', icon: '🧑‍💻', entry: 'apps/code/index.html' },
  browser: { name: 'Browser', icon: '🌐', entry: 'apps/browser/index.html' },
  taskmgr: { name: 'Task Manager', icon: '📊', entry: 'apps/taskmgr/index.html' },
  settings: { name: 'Settings', icon: '⚙️', entry: 'apps/settings/index.html' },
  photos: { name: 'Photos', icon: '🖼️', entry: 'apps/photos/index.html' },
  media: { name: 'Media Player', icon: '🎵', entry: 'apps/media/index.html' },
  store: { name: 'App Store', icon: '🛍️', entry: 'apps/store/index.html' },
  assistant: { name: 'Assistant', icon: '🤖', entry: 'apps/assistant/index.html' },
  calendar: { name: 'Calendar', icon: '📅', entry: 'apps/calendar/index.html' },
  clock: { name: 'Clock', icon: '⏰', entry: 'apps/clock/index.html' },
  weather: { name: 'Weather', icon: '🌦️', entry: 'apps/weather/index.html' },
  contacts: { name: 'Contacts', icon: '📇', entry: 'apps/contacts/index.html' },
  chat: { name: 'Chat', icon: '💬', entry: 'apps/chat/index.html' },
  writer: { name: 'Writer', icon: '📘', entry: 'apps/writer/index.html' },
  sheets: { name: 'Sheets', icon: '📗', entry: 'apps/sheets/index.html' },
  slides: { name: 'Slides', icon: '📙', entry: 'apps/slides/index.html' },
};

export function run(app, a = {}) {
  const s = SYSTEM[app];
  if (!s) throw new Error(`no such system app: ${app}`);
  return proc.spawn({ ...s, title: s.name, args: a });
}

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
export const CODE_EXT = /\.(js|mjs|cjs|ts|css|json|wapp|html?|svg|xml|py|sh|ya?ml|toml|diff|patch)$|(^|\/)(Makefile|Dockerfile|\.gitignore|\.gitattributes)$/i;
// The office apps: Writer, Sheets and Slides.
export const DOC_EXT = /\.(docx|odt)$/i;
export const SHEET_EXT = /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i;
export const SLIDE_EXT = /\.(pptx|wslides)$/i;
export const MEDIA_EXT = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|mp4|webm|ogv|mov|mkv)$/i;

/** Which apps can open a path, best first. */
export function handlersFor(p) {
  const list = [];
  if (/\.(elf|arm)$/i.test(p)) list.push(['ARM Linux executable', () => run('terminal', { run: 'arm ' + shellPath(p) })]);
  if (/\.wasm$/i.test(p)) list.push(['WebAssembly program (WASI)', () => run('terminal', { run: 'wasm ' + shellPath(p) })]);
  if (/\.wapp$/i.test(p)) list.push(['Launch', () => launch(p)]);
  if (IMAGE_EXT.test(p)) list.push(['Photos', () => run('photos', { path: p })]);
  if (MEDIA_EXT.test(p)) list.push(['Media Player', () => run('media', { path: p })]);
  if (/\.ics$/i.test(p)) list.push(['Calendar', () => run('calendar', { path: p })]);
  if (/\.vcf$/i.test(p)) list.push(['Contacts', () => run('contacts', { path: p })]);
  if (DOC_EXT.test(p)) list.push(['Writer', () => run('writer', { path: p })]);
  if (SHEET_EXT.test(p)) list.push(['Sheets', () => run('sheets', { path: p })]);
  if (SLIDE_EXT.test(p)) list.push(['Slides', () => run('slides', { path: p })]);
  if (/\.zip$/i.test(p)) list.push(['Files (extract)', () => run('files', { path: p.slice(0, p.lastIndexOf('/')) || '/', extract: p })]);
  if (/\.(html?|pdf)$/i.test(p)) list.push(['Browser', () => run('browser', { url: fs.url(p) })]);
  if (CODE_EXT.test(p)) list.push(['Code', () => run('code', { path: p })]);
  if (TEXT_EXT.test(p) || !list.length) list.push(['Notepad', () => run('notepad', { path: p })]);
  if (!list.some(([n]) => n === 'Browser')) list.push(['Browser', () => run('browser', { url: fs.url(p) })]);
  if (!list.some(([n]) => n === 'Notepad')) list.push(['Notepad', () => run('notepad', { path: p })]);
  if (TEXT_EXT.test(p) && !list.some(([n]) => n === 'Code')) list.push(['Code', () => run('code', { path: p })]);
  if (/\.(html?|md|markdown|txt)$/i.test(p)) list.push(['Writer', () => run('writer', { path: p })]);
  return list;
}

/* ---------------------------------------------------------- default apps */

// /etc/defaults.json: { "md": "Writer", "png": "Browser" }. The extension's
// default app goes first in handlersFor() and is what open() uses.
export const DEFAULTS_FILE = '/etc/defaults.json';
let defaultsCache = null;
let defaultsAt = 0;
export const defaults = {
  async get() {
    if (defaultsCache && Date.now() - defaultsAt < 2000) return defaultsCache;
    try { defaultsCache = await fs.readJson(DEFAULTS_FILE); } catch { defaultsCache = {}; }
    defaultsAt = Date.now();
    return defaultsCache;
  },
  /** Make `app` (a handler name, as handlersFor gives it) the default for this path's type. Pass '' to go back to the built-in choice. */
  async set(p, app) {
    const ext = extOf(p);
    if (!ext) throw new Error('files without an extension have no type to set a default for');
    const d = { ...(await defaults.get()) };
    if (app) d[ext] = app; else delete d[ext];
    await fs.write(DEFAULTS_FILE, JSON.stringify(d, null, 2), { parents: true });
    defaultsCache = d;
    defaultsAt = Date.now();
    return d;
  },
};

/** handlersFor(), with the user's default app for this type first. */
export async function handlersForPreferred(p) {
  return preferHandler(handlersFor(p), await defaults.get(), p);
}

/* ---------------------------------------------------------------- themes */

/**
 * What an fs-change means for how things look: 'theme' (user.css or a theme
 * file changed: reload user.css, which @imports the theme), 'snippets'
 * (something in /etc/user.d), or ''.
 */
export function lookChange(m) {
  const paths = [m.path, m.to].filter(Boolean);
  if (paths.some((p) => p === '/etc/user.css' || p === THEMES_DIR || p.startsWith(THEMES_DIR + '/'))) return 'theme';
  if (paths.some((p) => p === SNIPPETS_DIR || p.startsWith(SNIPPETS_DIR + '/'))) return 'snippets';
  return '';
}

/** Puts one <link> per CSS snippet that is on (/etc/user.d/*.css) after user.css, in name order. */
let snippetLoads = 0;
export async function loadSnippets(doc = document) {
  const mine = ++snippetLoads;
  // /etc is listed first, so a machine with no snippets doesn't log a 404 in every window.
  const has = (await fs.list('/etc').catch(() => [])).some((e) => e.name === 'user.d');
  const files = (has ? await fs.list(SNIPPETS_DIR).catch(() => []) : []).filter((e) => e.type !== 'dir' && /\.css$/.test(e.name)).map((e) => e.name).sort();
  if (mine !== snippetLoads) return;
  const old = [...doc.querySelectorAll('link.wors-snippet')];
  const t = Date.now();
  let after = doc.getElementById('wors-user-css');
  for (const name of files) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.className = 'wors-snippet';
    link.dataset.snippet = name;
    link.href = fs.url(`${SNIPPETS_DIR}/${name}`) + '?t=' + t;
    if (after) after.after(link); else doc.head.append(link);
    after = link;
  }
  // The old links go once the new ones are in, so nothing flashes unstyled.
  setTimeout(() => old.forEach((l) => l.remove()), 300);
}

/**
 * Saved themes, /etc/themes/<slug>.css. The active one is @imported by
 * /etc/user.css. Everything here is a file operation; switching themes is
 * one PUT of /etc/user.css.
 */
export const themes = {
  dir: THEMES_DIR,
  path: themePath,
  async list() {
    const out = [];
    for (const e of await fs.list(THEMES_DIR).catch(() => [])) {
      if (e.type === 'dir' || !e.name.endsWith('.css')) continue;
      const slug = e.name.slice(0, -4);
      out.push({ slug, path: themePath(slug), ...themeMeta(await fs.read(themePath(slug)).catch(() => ''), slug) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
  async active() { return activeTheme(await fs.read('/etc/user.css').catch(() => '')); },
  /** The file the mode and accent live in: the active theme's, or user.css when no theme is active. */
  async lookFile() { const a = await themes.active(); return a && (await fs.exists(themePath(a))) ? themePath(a) : '/etc/user.css'; },
  /** A slug for `name` that isn't taken yet. */
  async freeSlug(name) {
    const base = themeSlug(name);
    let slug = base;
    for (let i = 2; await fs.exists(themePath(slug)); i++) slug = `${base}-${i}`;
    return slug;
  },
  /**
   * Make `slug` the active theme ('' for none). The first switch moves what
   * user.css had before themes (a preset, your own rules, the mode) into a
   * theme called "My look", so nothing is lost. Returns the previous user.css,
   * for Undo.
   */
  async switch(slug) {
    const before = await fs.read('/etc/user.css').catch(() => '');
    if (slug && !(await fs.exists(themePath(slug)))) throw new SysError({ status: 404, statusText: 'Not Found' }, `no theme ${themePath(slug)}`);
    let css = before;
    if (!activeTheme(before)) {
      const legacy = splitLegacy(before);
      if (legacy.css || legacy.mode !== 'dark' || legacy.accent) {
        const mine = await themes.freeSlug('My look');
        await fs.write(themePath(mine), makeTheme('My look', legacy.css, legacy), { parents: true });
      }
      css = legacy.user;
    }
    const next = setActiveTheme(css, slug);
    if (next !== before) await fs.write('/etc/user.css', next);
    return before;
  },
};

/** Open a path or URL with whatever makes sense. */
/** A name with the characters wsh gives a meaning escaped, so it stays one word. */
export const shellPath = path => path.replace(/([\s\\'"|<>;&])/g, '\\$1');
export async function open(target) {
  if (/^https?:\/\//i.test(target)) return run('browser', { url: target });
  const p = norm(target);
  const st = await fs.stat(p);
  if (!st) throw new Error(`404: ${p}: no such file or directory`);
  if (st.type === 'dir') return run('files', { path: p });
  if (!TEXT_EXT.test(p) && !IMAGE_EXT.test(p) && !MEDIA_EXT.test(p)) {
    const signature = new Uint8Array(await (await fs.readBlob(p)).slice(0, 4).arrayBuffer());
    if (signature[0] === 127 && signature[1] === 69 && signature[2] === 76 && signature[3] === 70) return run('terminal', { run: 'arm ' + shellPath(p) });
    if (signature[0] === 0 && signature[1] === 97 && signature[2] === 115 && signature[3] === 109) return run('terminal', { run: 'wasm ' + shellPath(p) });
  }
  return (await handlersForPreferred(p))[0][1]();
}

/* ------------------------------------------------------- notifications */

export async function notify(title, body = '', icon = '🔔') {
  return req('POST', 'sys/notify', { body: { title, body, icon } });
}

/* --------------------------------------------------------------- trash */

const TRASH = '/home/user/.Trash';
const TRASH_INFO = `${TRASH}/.trashinfo.json`;
async function trashInfo() { try { return await fs.readJson(TRASH_INFO); } catch { return {}; } }

/** Delete-but-not-really: MOVE into the Trash, remembering where it came from. */
export async function trash(p) {
  p = norm(p);
  if (p === TRASH || p.startsWith(TRASH + '/')) return fs.rm(p, { recursive: true });
  if (!(await fs.exists(TRASH))) await fs.mkdir(TRASH, { parents: true });
  const base_ = p.split('/').pop();
  let name = base_;
  for (let i = 2; await fs.exists(`${TRASH}/${name}`); i++) name = `${base_} (${i})`;
  await fs.move(p, `${TRASH}/${name}`);
  const info = await trashInfo();
  info[name] = { from: p, deleted: new Date().toISOString() };
  await fs.write(TRASH_INFO, JSON.stringify(info, null, 2));
  return name;
}
/** Put it back where it was, as "name (2).txt" if something else has the name by now. Returns the path. */
export async function restoreFromTrash(name) {
  const info = await trashInfo();
  const from = (info[name] && info[name].from) || `/home/user/${name}`;
  let to = from;
  for (let i = 2; await fs.exists(to); i++) to = from.replace(/([^/])(\.[^./]*)?$/, `$1 (${i})$2`);
  const parent = to.slice(0, to.lastIndexOf('/')) || '/';
  if (!(await fs.exists(parent))) await fs.mkdir(parent, { parents: true });
  await fs.move(`${TRASH}/${name}`, to);
  delete info[name];
  await fs.write(TRASH_INFO, JSON.stringify(info, null, 2));
  return to;
}
export async function emptyTrash() {
  for (const e of await fs.list(TRASH).catch(() => [])) await fs.rm(`${TRASH}/${e.name}`, { recursive: true });
}
export { TRASH };

/* -------------------------------------------------------- walk & search */

/** Every file under a directory, depth-first, as {path, type, size}. */
export async function walk(dir, { maxDepth = Infinity, includeDirs = false, skipHidden = false } = {}) {
  const out = [];
  async function go(d, depth) {
    let list;
    try { list = await fs.list(d); } catch (e) { if (e.status === 404 || e.status === 403) return; throw e; } // gone, or not ours to see
    for (const e of list) {
      if (skipHidden && e.name.startsWith('.')) continue;
      const p = d === '/' ? '/' + e.name : `${d}/${e.name}`;
      if (e.type === 'dir') {
        if (includeDirs) out.push({ path: p, type: 'dir', size: 0 });
        if (depth < maxDepth) await go(p, depth + 1);
      } else out.push({ path: p, type: 'file', size: e.size, mtime: e.mtime, ...(e.secret ? { secret: true } : {}) });
    }
  }
  await go(norm(dir), 0);
  return out;
}

/* ------------------------------------------------------------- download */

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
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
  loadSnippets(document);
  on((m) => {
    if (m.type !== 'fs-change' || m.machine !== machine) return;
    const kind = lookChange(m);
    if (kind === 'theme') reload();
    if (kind === 'snippets') loadSnippets(document);
  });
  on((m) => {
    if (m.type === 'signal' && m.machine === machine && m.pid === pid) window.dispatchEvent(new CustomEvent('wors-signal', { detail: m.signal }));
  });
  forwardHotkeys();
  // An app is not a web page: no "Back / Reload / Save as…" menu on its toolbars and buttons.
  // Text boxes, selected text, links, images and media keep the browser's menu (spelling, copy, save).
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, [contenteditable=""], [contenteditable="true"], a[href], img, video, audio, canvas, iframe')) return;
    const sel = document.getSelection && document.getSelection();
    if (sel && String(sel).trim()) return;
    e.preventDefault();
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

/** "a, b, c and 4 more" */
export const someOf = (names) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');

/**
 * Minimal .zip reader (stored + deflate), so you can install web apps from a zip. A damaged file is
 * an error, unless you pass a `damaged` list: then its name goes there and the rest still come out.
 */
export async function unzip(blob, { dirs = false, damaged = null } = {}) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  let off = dv.getUint32(eocd + 16, true);
  const out = [];
  const td = new TextDecoder();
  if (off === 0xffffffff) throw new Error('zip files over 4 GB are not supported');
  if (dv.getUint16(eocd + 10, true) && dv.getUint32(off, true) !== 0x02014b50) throw new Error('bad zip central directory');
  // Up to the end of the list, not the count: that's 16 bits, so it's wrong past 65,535 files.
  while (off < eocd && dv.getUint32(off, true) === 0x02014b50) {
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const check = new Uint8Array([...buf.subarray(off + 16, off + 20), ...buf.subarray(off + 24, off + 28)]);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = td.decode(buf.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (/^\/|(^|\/)\.\.(\/|$)/.test(name)) throw new Error(`this zip has a file that would land outside its folder: ${name}`);
    if (name.endsWith('/')) { if (dirs) out.push({ name, dir: true }); continue; }
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + csize);
    if (method !== 0 && method !== 8) throw new Error(`unsupported zip compression method ${method} in ${name}`);
    // As a .gz, which has the same CRC and size at its end, so the browser checks them (and much faster than QuickJS could).
    const gz = [new Uint8Array([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]), ...(method ? [data] : storedBlocks(data)), check];
    try { out.push({ name, blob: new Blob([await new Response(new Blob(gz).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()]) }); } catch { if (!damaged) throw new Error(`${name} is damaged in this zip`); damaged.push(name); }
  }
  return out;
}

/** Bytes that aren't compressed, as deflate writes them: blocks of up to 64 KB. */
function storedBlocks(data) {
  const out = [];
  for (let i = 0; i === 0 || i < data.length; i += 65535) {
    const part = data.subarray(i, i + 65535), n = part.length;
    out.push(new Uint8Array([i + 65535 >= data.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255]), part);
  }
  return out;
}

/**
 * Unzip into a folder. `mayReplace(names)` is asked first if files are already there; false leaves those alone.
 * A zip can hold two files of one name: the second comes out as "name (2).txt".
 */
export async function unzipTo(blob, dir, mayReplace) {
  const all = await unzip(blob, { dirs: true });
  let entries = all.filter((e) => !e.dir);
  const names = new Set(entries.map((e) => norm('/' + e.name))), done = new Set();
  for (const e of entries) {
    let to = norm('/' + e.name);
    for (let n = 2; done.has(to); n++) {
      const next = norm('/' + e.name).replace(/(\.[^./]+)?$/, (ext) => ` (${n})${ext}`);
      if (!names.has(next)) to = next;
    }
    done.add(to);
    e.name = to.slice(1);
  }
  const taken = [];
  for (const e of entries) if ((await fs.stat(`${dir}/${e.name}`))?.type === 'file') taken.push(e);
  if (taken.length && !(await mayReplace(taken.map((e) => e.name)))) entries = entries.filter((e) => !taken.includes(e));
  for (const e of entries) await fs.write(`${dir}/${e.name}`, e.blob, { parents: true });
  for (const e of all) if (e.dir && !(await fs.exists(`${dir}/${e.name}`))) await fs.mkdir(`${dir}/${e.name}`, { parents: true });
  return entries.length;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal .zip writer (deflate via CompressionStream). files: [{name, blob}] */
export async function zip(files) {
  const te = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const crc = crc32(data);
    let comp = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    let method = 8;
    if (comp.length >= data.length) { comp = data; method = 0; }
    const name = te.encode(f.name);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
    lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, comp.length, true);
    lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, comp);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, method, true); ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, comp.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  if (offset + cdSize >= 0xffffffff) throw Object.assign(new Error('a zip file made here can hold up to 4 GB'), { status: 413, statusText: 'Content Too Large' });
  const count = Math.min(files.length, 0xffff);
  if (count === 0xffff) { // ZIP64: an end record with room for the count, and where to find it
    const z = new DataView(new ArrayBuffer(76));
    const u64 = (at, n) => z.setBigUint64(at, BigInt(n), true);
    z.setUint32(0, 0x06064b50, true); u64(4, 44); z.setUint16(12, 45, true); z.setUint16(14, 45, true);
    u64(24, files.length); u64(32, files.length); u64(40, cdSize); u64(48, offset);
    z.setUint32(56, 0x07064b50, true); u64(64, offset + cdSize); z.setUint32(72, 1, true);
    central.push(new Uint8Array(z.buffer));
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

/* -------------------------------------------------------------- hotkeys */

/** Global shortcuts. Apps forward these to the window manager. */
// /etc/shortcuts.json, kept fresh: your shortcuts first, then the built-in ones.
let userKeys = {};
const loadKeys = () => fs.list('/etc').then((l) => (l.some((e) => e.name === 'shortcuts.json') ? fs.read(SHORTCUTS_FILE) : '{}'))
  .then((t) => { userKeys = parseShortcuts(t); }, () => { userKeys = {}; });
loadKeys();
on((m) => { if (m.type === 'fs-change' && m.machine === machine && [m.path, m.to].includes(SHORTCUTS_FILE)) loadKeys(); });

/** The action for a key press: from /etc/shortcuts.json, else built in; null if none. "none" turns a built-in one off. */
export function hotkeyName(e) { return keyAction(comboName(e), builtinHotkey(e)); }
/** What a combo does: the user's action, or `builtin`. Apps ask the window manager, which always has the file loaded. */
export function keyAction(combo, builtin) {
  if (combo && userKeys[combo]) return userKeys[combo] === 'none' ? null : userKeys[combo];
  return builtin || null;
}
function builtinHotkey(e) {
  if (e.ctrlKey && e.code === 'Space') return 'launcher';
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.code === 'Backquote') return e.shiftKey ? 'cycle-back' : 'cycle';
  return ({ KeyQ: 'close', ArrowUp: 'maximize', ArrowDown: 'minimize', ArrowLeft: 'snap-left', ArrowRight: 'snap-right', KeyT: 'terminal', KeyE: 'files', KeyA: 'assistant', Slash: 'shortcuts', KeyN: 'notifications', KeyL: 'lock' })[e.code] || null;
}

function forwardHotkeys() {
  if (window.parent === window) return;
  document.addEventListener('keydown', (e) => {
    let name;
    try { name = window.parent.wors && window.parent.wors.keyAction ? window.parent.wors.keyAction(comboName(e), builtinHotkey(e)) : hotkeyName(e); } catch { name = hotkeyName(e); }
    if (!name) return;
    try {
      if (window.parent.wors && window.parent.wors.hotkey && window.parent.wors.hotkey(name, pid)) { e.preventDefault(); e.stopPropagation(); }
    } catch { /* parent isn't a WOrS window manager */ }
  }, true);
  // Letting go of Alt picks the window in the Alt+` switcher, even when the key goes up inside an app.
  document.addEventListener('keyup', (e) => {
    if (e.key !== 'Alt') return;
    try { if (window.parent.wors && window.parent.wors.altUp) window.parent.wors.altUp(); } catch { /* */ }
  }, true);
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
    name: appName, icon, entry: `fs:${root}/${index.path}`, bundled, isolated: true,
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: new Date().toISOString(),
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}

/**
 * Uninstall an app: its windows, its .wapp, its files, what you let it open and, if it has its own
 * origin, everything it kept there. Resolves to false if that last part couldn't be cleared.
 */
export async function uninstall(wappPath) {
  const w = await fs.readJson(wappPath).catch(() => null);
  const app = w && appId(w.entry);
  const dir = (String(w && w.entry).match(/^fs:\/apps\/([^/]+)\//) || [])[1];
  if (app) for (const p of await proc.list()) if (appId(p.entry) === app) await proc.kill(p.pid).catch(() => {});
  const gone = (e) => { if (e.status !== 404) throw e; };
  await fs.rm(wappPath).catch(gone);
  if (dir) await fs.rm(`/apps/${dir}`, { recursive: true }).catch(gone);
  if (!app || !w.isolated) return true;
  await fs.rm(`/etc/grants/${app}.json`).catch(gone);
  if (!(await canIsolate())) return true;
  try { return await window.top.document.worsForget(app); } catch (e) { console.error(`WOrS: could not clear what ${app} saved`, e); return false; }
}

/** Ask before uninstalling an app, saying what goes with it. */
export async function confirmUninstall(name, isolated) {
  const own = isolated && (await canIsolate()) ? ' and everything it saved inside itself' : '';
  return confirmDialog(`Uninstall ${name}? Its files in /apps${own} go too. Your documents stay.`, { title: 'Uninstall', ok: 'Uninstall', danger: true });
}

let isolating = null;
/** Whether this WOrS can run apps on their own origins (not WOrS Lite). See docs/app-isolation.md. */
export function canIsolate() {
  isolating ??= fetch(base + '.wors/isolation', { cache: 'no-store' }).then((r) => r.ok && r.json()).then((j) => !!(j && j.suffix), () => false);
  return isolating;
}

export async function installUrl(appName, url, { icon = '🌍', bundled = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  const wapp = { name: appName, icon, entry: url, bundled, size: bundled ? '2.4 GB' : '0 B (it lives on someone else\'s computer)', installed: new Date().toISOString() };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}

/* ------------------------------------------------------------- updates */

// GET sys/update answers 426 Upgrade Required when there's a newer release.
export const update = {
  async check() {
    const r = await req('GET', 'sys/update');
    const j = await r.json().catch(() => ({}));
    if (r.status === 426 || r.ok) return j;
    throw new SysError(r, j.error || `update check failed: ${r.status} ${r.statusText}`);
  },
  async install(tag) {
    sudo(true);
    try {
      const r = await req('POST', 'sys/update', { body: tag ? { tag } : {} });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new SysError(r, j.error || `update failed: ${r.status} ${r.statusText}`);
      return j;
    } finally { sudo(false); }
  },
};

/**
 * prompt(), as a WOrS dialog. The desktop app (Electron) has no prompt() at all,
 * and this one can be restyled from /etc/user.css (.wors-ask and friends).
 * Resolves to the text, or null on Cancel or Escape.
 */
export function ask(message, value = '') {
  return new Promise((resolve) => {
    if (!document.getElementById('wors-ask-style')) {
      const style = document.createElement('style');
      style.id = 'wors-ask-style';
      // :where() keeps these at zero specificity, so any user.css rule wins.
      style.textContent = `
:where(.wors-ask) { border: 1px solid var(--wors-border, rgba(255,255,255,.15)); border-radius: 14px; padding: 18px; min-width: min(380px, 90vw);
  background: var(--wors-surface, #1e1f33); color: var(--wors-fg, #e8e8f0); font: 14px system-ui, sans-serif; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
:where(.wors-ask)::backdrop { background: rgba(0,0,0,.35); }
:where(.wors-ask-message) { display: block; white-space: pre-line; margin-bottom: 10px; }
:where(.wors-ask-input) { box-sizing: border-box; width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2));
  background: var(--wors-input-bg, #12131f); color: inherit; font: inherit; }
:where(.wors-ask-buttons) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
:where(.wors-ask button) { padding: 6px 16px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2)); background: var(--wors-surface-2, #2b2d48); color: inherit; font: inherit; cursor: pointer; }
:where(.wors-ask .wors-ask-ok) { background: var(--wors-accent, #6c5ce7); border-color: transparent; color: var(--wors-accent-fg, #fff); }`;
      document.head.append(style);
    }
    const dialog = document.createElement('dialog');
    dialog.className = 'wors-ask';
    dialog.innerHTML = '<form method="dialog"><label><span class="wors-ask-message"></span><input class="wors-ask-input" spellcheck="false"></label>'
      + '<div class="wors-ask-buttons"><button type="button" class="wors-ask-cancel">Cancel</button><button value="ok" class="wors-ask-ok">OK</button></div></form>';
    dialog.querySelector('.wors-ask-message').textContent = message;
    const input = dialog.querySelector('.wors-ask-input');
    input.value = value;
    dialog.querySelector('.wors-ask-cancel').addEventListener('click', () => dialog.close('cancel'));
    dialog.addEventListener('close', () => {
      const ok = dialog.returnValue === 'ok';
      dialog.remove();
      resolve(ok ? input.value : null);
    });
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}

/**
 * confirm(), as a WOrS dialog. Resolves true for the OK button, false for
 * Cancel or Escape. { ok: 'Delete', danger: true } for destructive actions.
 */
export function confirmDialog(message, { title = '', ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
  ensureDialogStyle();
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'wors-dialog wors-confirm';
    dialog.innerHTML = '<form method="dialog"><h2 class="wors-dialog-title"></h2><p class="wors-dialog-message"></p>'
      + '<div class="wors-dialog-buttons"><button type="button" class="wors-dialog-cancel"></button><button value="ok" class="wors-dialog-ok"></button></div></form>';
    const t = dialog.querySelector('.wors-dialog-title');
    if (title) t.textContent = title; else t.remove();
    dialog.querySelector('.wors-dialog-message').textContent = message;
    dialog.querySelector('.wors-dialog-cancel').textContent = cancel;
    const okBtn = dialog.querySelector('.wors-dialog-ok');
    okBtn.textContent = ok;
    if (danger) okBtn.classList.add('wors-dialog-danger');
    dialog.querySelector('.wors-dialog-cancel').addEventListener('click', () => dialog.close('cancel'));
    dialog.addEventListener('close', () => { const yes = dialog.returnValue === 'ok'; dialog.remove(); resolve(yes); });
    document.body.append(dialog);
    dialog.showModal();
    (danger ? dialog.querySelector('.wors-dialog-cancel') : okBtn).focus();
  });
}

/* ---------------------------------------------------------------- picker */

/**
 * Ask the person for a file or folder: pick({ mode: 'open' | 'save' | 'folder', name, title }).
 * Resolves to its path, or null for Cancel. An isolated app (docs/app-isolation.md) gets the
 * desktop's dialog, which it can't see into, and is granted what the person picked.
 */
export function pick({ mode = 'open', name = '', title = '' } = {}) {
  if (window.__worsApp) {
    return window.__worsApp.then((port) => new Promise((resolve, reject) => {
      if (!port) return reject(new SysError({ status: 503, statusText: 'Service Unavailable' }, 'no window manager to show the dialog'));
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => resolve(e.data && typeof e.data.path === 'string' ? e.data.path : null);
      port.postMessage({ wors: 'pick', mode, name, title }, [ch.port2]);
    }));
  }
  return pickDialog({ mode, name, title });
}

/** The picker itself, drawn in this window. */
export function pickDialog({ mode = 'open', name = '', title = '', start = '/home/user' } = {}) {
  ensureDialogStyle();
  if (!document.getElementById('wors-pick-style')) {
    const style = document.createElement('style');
    style.id = 'wors-pick-style';
    style.textContent = `
:where(.wors-pick) { width: min(520px, 94vw); }
:where(.wors-pick-bar) { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; font-size: 13px; }
:where(.wors-pick-where) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--wors-muted, #9a9cb8); }
:where(.wors-pick-list) { list-style: none; margin: 0; padding: 4px; height: 260px; overflow: auto; border: 1px solid var(--wors-border, rgba(255,255,255,.15)); border-radius: 8px; background: var(--wors-input-bg, #12131f); }
:where(.wors-pick-list button) { display: block; width: 100%; text-align: left; padding: 5px 8px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; cursor: pointer; }
:where(.wors-pick-list button:hover, .wors-pick-list button:focus-visible) { background: var(--wors-surface-2, #2b2d48); }
:where(.wors-pick-list button[aria-pressed="true"]) { background: var(--wors-accent, #6c5ce7); color: var(--wors-accent-fg, #fff); }
:where(.wors-pick-name) { box-sizing: border-box; width: 100%; margin-top: 8px; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2)); background: var(--wors-input-bg, #12131f); color: inherit; font: inherit; }`;
    document.head.append(style);
  }
  const verb = { open: 'Open', save: 'Save', folder: 'Choose' }[mode] || 'Open';
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'wors-dialog wors-pick';
    dialog.setAttribute('aria-label', title || `${verb} a ${mode === 'folder' ? 'folder' : 'file'}`);
    dialog.innerHTML = '<form method="dialog"><h2 class="wors-dialog-title"></h2><div class="wors-pick-bar"><button type="button" class="wors-pick-up">↑ Up</button>'
      + '<span class="wors-pick-where"></span></div><ul class="wors-pick-list" aria-label="Files"></ul>'
      + '<div class="wors-dialog-buttons"><button type="button" class="wors-dialog-cancel">Cancel</button><button value="ok" class="wors-dialog-ok"></button></div></form>';
    dialog.querySelector('.wors-dialog-title').textContent = dialog.getAttribute('aria-label');
    const list = dialog.querySelector('.wors-pick-list');
    const where = dialog.querySelector('.wors-pick-where');
    const ok = dialog.querySelector('.wors-dialog-ok');
    ok.textContent = verb;
    let input = null;
    if (mode === 'save') {
      input = Object.assign(document.createElement('input'), { className: 'wors-pick-name', value: name, spellcheck: false });
      input.setAttribute('aria-label', 'File name');
      list.after(input);
    }
    let dir = norm(start);
    let chosen = null;
    const refresh = () => { ok.disabled = mode === 'open' ? !chosen : mode === 'save' ? !input.value.trim() || input.value.includes('/') : false; };
    if (input) input.addEventListener('input', refresh);
    const show = async (d) => {
      let entries;
      try { entries = await fs.list(d); } catch { return; }
      dir = d;
      chosen = null;
      where.textContent = dir;
      list.replaceChildren(...entries.filter((e) => !e.name.startsWith('.') && (mode !== 'folder' || e.type === 'dir'))
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
        .map((e) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = (e.type === 'dir' ? '📁 ' : '📄 ') + e.name;
          const path = (dir === '/' ? '' : dir) + '/' + e.name;
          if (e.type === 'dir') b.addEventListener('click', () => show(path));
          else {
            b.addEventListener('click', () => {
              for (const x of list.querySelectorAll('[aria-pressed]')) x.removeAttribute('aria-pressed');
              b.setAttribute('aria-pressed', 'true');
              chosen = path;
              if (input) input.value = e.name;
              refresh();
            });
            b.addEventListener('dblclick', () => { chosen = path; dialog.close('ok'); });
          }
          const li = document.createElement('li');
          li.append(b);
          return li;
        }));
      refresh();
    };
    dialog.querySelector('.wors-pick-up').addEventListener('click', () => dir !== '/' && show(dir.slice(0, dir.lastIndexOf('/')) || '/'));
    dialog.querySelector('.wors-dialog-cancel').addEventListener('click', () => dialog.close('cancel'));
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (dialog.returnValue !== 'ok') return resolve(null);
      if (mode === 'folder') return resolve(dir);
      if (mode === 'save') return resolve((dir === '/' ? '' : dir) + '/' + input.value.trim());
      resolve(chosen);
    });
    document.body.append(dialog);
    dialog.showModal();
    show(dir);
  });
}

/* ---------------------------------------------------------------- toasts */

/**
 * A pop-up message from the window manager, with optional buttons:
 * toast('Moved to the Trash', { title: 'Files', actions: [{ label: 'Undo', action: fn }] }).
 * Outside the WOrS desktop it falls back to a notification (without the buttons).
 */
export function toast(message, { title = '', error = false, actions = [] } = {}) {
  try {
    const wm = window.top.wors;
    if (wm && wm.toast) return wm.toast(message, error ? 'wors-toast-error' : '', title, { actions });
  } catch { /* not under our window manager, or isolated on its own origin */ }
  if (window.__worsApp) {
    return window.__worsApp.then((port) => (port ? port.postMessage({ wors: 'toast', message, error, title }) : notify(title || 'WOrS', message)));
  }
  return notify(title || 'WOrS', message);
}

/* ------------------------------------------------------------ properties */

const KIND = [
  [/\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i, 'Image'], [/\.(mp3|wav|ogg|oga|flac|m4a|aac|opus)$/i, 'Audio'],
  [/\.(mp4|webm|ogv|mov|mkv)$/i, 'Video'], [/\.(docx|odt)$/i, 'Document'], [/\.(xlsx|xlsm|xls|ods|csv|tsv)$/i, 'Spreadsheet'],
  [/\.(pptx|wslides)$/i, 'Presentation'], [/\.(zip)$/i, 'Zip archive'], [/\.wapp$/i, 'WOrS app'], [/\.(md|txt|log)$/i, 'Text'],
  [/\.(js|mjs|ts|css|json|html?|py|sh)$/i, 'Code'], [/\.(elf|arm)$/i, 'ARM executable'], [/\.pdf$/i, 'PDF'],
];
export function kindOf(p, type = 'file') {
  if (type === 'dir') return 'Folder';
  const k = KIND.find(([re]) => re.test(p));
  const ext = extOf(p);
  return k ? `${k[1]} (.${ext})` : ext ? `${ext.toUpperCase()} file` : 'File';
}

/**
 * The Properties dialog for a file or folder: what it is, how big, when it
 * changed, and which app opens it (which you can change, for its whole type).
 * Resolves when it closes.
 */
export async function properties(target) {
  const p = norm(target);
  const st = await fs.stat(p);
  if (!st) throw new Error(`404: ${p}: no such file or directory`);
  ensureDialogStyle();
  const dialog = document.createElement('dialog');
  dialog.className = 'wors-dialog wors-properties';
  dialog.setAttribute('aria-label', `Properties of ${p.split('/').pop() || '/'}`);
  const name = p.split('/').pop() || '/';
  const icon = st.type === 'dir' ? '📁' : IMAGE_EXT.test(p) ? '🖼️' : MEDIA_EXT.test(p) ? '🎵' : '📄';
  dialog.innerHTML = '<form method="dialog"><div class="wors-dialog-head"><span class="wors-dialog-icon" aria-hidden="true"></span><h2 class="wors-dialog-title"></h2></div>'
    + '<dl class="wors-props"></dl><div class="wors-dialog-buttons"><button value="ok" class="wors-dialog-ok">Close</button></div></form>';
  dialog.querySelector('.wors-dialog-icon').textContent = icon;
  dialog.querySelector('.wors-dialog-title').textContent = name;
  const dl = dialog.querySelector('.wors-props');
  const row = (label, value) => {
    const dt = document.createElement('dt'); dt.textContent = label;
    const dd = document.createElement('dd');
    if (typeof value === 'string') dd.textContent = value; else dd.append(value);
    dl.append(dt, dd);
    return dd;
  };
  row('Kind', kindOf(p, st.type));
  row('Location', p.slice(0, p.lastIndexOf('/')) || '/');
  const size = row('Size', st.type === 'dir' ? 'Counting…' : `${fmtBytes(st.size)} (${st.size.toLocaleString()} bytes)`);
  if (st.mtime) { const d = new Date(st.mtime); row('Modified', isNaN(d) ? st.mtime : `${formatDate(d, { long: true })}, ${formatTime(d)}`); }
  row('URL', fs.url(p)).classList.add('wors-props-mono');
  if (st.type === 'file') {
    const ext = extOf(p);
    const handlers = handlersFor(p).map(([n]) => n);
    const select = document.createElement('select');
    select.className = 'wors-props-opens';
    select.setAttribute('aria-label', 'Opens with');
    const current = (await defaults.get())[ext] || '';
    const optAuto = document.createElement('option');
    optAuto.value = '';
    optAuto.textContent = `${handlers[0]} (automatic)`;
    select.append(optAuto);
    for (const n of handlers) {
      const o = document.createElement('option');
      o.value = n; o.textContent = n; o.selected = n === current;
      select.append(o);
    }
    if (!ext) select.disabled = true;
    select.addEventListener('change', () => defaults.set(p, select.value).catch((e) => alert(e.message)));
    const dd = row('Opens with', select);
    if (ext) { const s = document.createElement('small'); s.textContent = `for every .${ext} file`; dd.append(s); }
  }
  document.body.append(dialog);
  dialog.showModal();
  if (st.type === 'dir') {
    walk(p, { includeDirs: true }).then((all) => {
      const files = all.filter((x) => x.type === 'file');
      const bytes = files.reduce((n, x) => n + (x.size || 0), 0);
      size.textContent = `${fmtBytes(bytes)} in ${files.length} file${files.length === 1 ? '' : 's'}, ${all.length - files.length} folder${all.length - files.length === 1 ? '' : 's'}`;
    }, () => { size.textContent = 'Unknown'; });
  }
  return new Promise((resolve) => dialog.addEventListener('close', () => { dialog.remove(); resolve(); }));
}

function ensureDialogStyle() {
  if (document.getElementById('wors-dialog-style')) return;
  const style = document.createElement('style');
  style.id = 'wors-dialog-style';
  // :where() keeps these at zero specificity, so os/theme.css and /etc/user.css win.
  style.textContent = `
:where(.wors-dialog) { border: 1px solid var(--wors-border, rgba(255,255,255,.15)); border-radius: 14px; padding: 18px 20px; width: min(440px, 92vw);
  background: var(--wors-surface, #1e1f33); color: var(--wors-fg, #e8e8f0); font: 14px var(--wors-font, system-ui, sans-serif); box-shadow: var(--wors-shadow, 0 20px 60px rgba(0,0,0,.5)); }
:where(.wors-dialog)::backdrop { background: rgba(0,0,0,.35); }
:where(.wors-dialog-head) { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
:where(.wors-dialog-icon) { font-size: 34px; line-height: 1; }
:where(.wors-dialog-title) { margin: 0; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
:where(.wors-props) { display: grid; grid-template-columns: max-content 1fr; gap: 8px 14px; margin: 0; font-size: 13px; }
:where(.wors-props dt) { color: var(--wors-muted, #9a9cb8); }
:where(.wors-props dd) { margin: 0; min-width: 0; overflow-wrap: anywhere; user-select: text; }
:where(.wors-props dd small) { display: block; color: var(--wors-muted, #9a9cb8); margin-top: 2px; }
:where(.wors-props-mono) { font: 12px var(--wors-mono, monospace); }
:where(.wors-dialog-buttons) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
:where(.wors-dialog-message) { margin: 0; white-space: pre-line; line-height: 1.45; color: var(--wors-fg, #e8e8f0); }
:where(.wors-confirm .wors-dialog-title) { margin-bottom: 8px; }
:where(.wors-dialog-buttons button) { min-height: 32px; padding: 0 16px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2));
  background: var(--wors-surface-2, #2b2d48); color: inherit; font: 600 13px var(--wors-font, system-ui, sans-serif); cursor: pointer; }
:where(.wors-dialog-ok) { background: var(--wors-accent, #6c5ce7) !important; border-color: transparent !important; color: var(--wors-accent-fg, #fff) !important; }
:where(.wors-dialog-ok.wors-dialog-danger) { background: var(--wors-danger, #ff5d6c) !important; color: #fff !important; }
:where(.wors-dialog select) { font: inherit; color: inherit; background: var(--wors-input-bg, #12131f); border: 1px solid var(--wors-border, rgba(255,255,255,.2)); border-radius: 6px; padding: 4px 8px; max-width: 100%; }
:where(.wors-dialog[open]) { animation: wors-dialog-in .16s cubic-bezier(.2,.8,.2,1); }
@keyframes wors-dialog-in { from { opacity: 0; transform: scale(.97); } }
@media (prefers-reduced-motion: reduce) { :where(.wors-dialog[open]) { animation: none; } }`;
  document.head.append(style);
}

/* ------------------------------------------------------------------ npm */

// npm install, into /node_modules. See os/npm.js and docs/npm.md.
export { npm } from './npm.js';
import { npm } from './npm.js';
import { appId } from './appid.js';
import {
  extOf, preferHandler, formatDate, formatTime, THEMES_DIR, SNIPPETS_DIR, SHORTCUTS_FILE, themePath, themeSlug, themeMeta,
  activeTheme, setActiveTheme, splitLegacy, makeTheme, comboName, parseShortcuts,
} from './prefs.js';

const WOrS = {
  VERSION, base, machine, pid, args, prefix, req, fs, proc, norm, run, open, launch, handlersFor, on, onTrace, sudo, setTitle, exit,
  applyTheme, fmtBytes, esc, someOf, unzip, unzipTo, zip, installFiles, installUrl, uninstall, confirmUninstall, SysError, enc, notify, trash, restoreFromTrash, emptyTrash, TRASH,
  walk, download, shellPath, hotkeyName, IMAGE_EXT, MEDIA_EXT, CODE_EXT, DOC_EXT, SHEET_EXT, SLIDE_EXT, update, ask, npm,
  defaults, handlersForPreferred, toast, properties, pick, pickDialog, canIsolate, kindOf, confirm: confirmDialog, themes, loadSnippets, lookChange, keyAction,
};
globalThis.WOrS = WOrS;
export default WOrS;
