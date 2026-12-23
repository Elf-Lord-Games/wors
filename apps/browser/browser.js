/*
 * The WOrS Browser: a web browser that is a web app running in a web OS
 * running in a web browser. Pages are iframes.
 *
 * What it can do depends on where WOrS runs (see docs/browser.md):
 *
 *  - Unchained: the bootable image (WOrS Unchained, extension/), the desktop
 *    app (Electron, desktop/preload.js speaks the same protocol), or any
 *    browser with the extension installed. Every site loads, the address bar
 *    follows you inside pages, new-window links become tabs, downloads land in
 *    ~/Downloads, and find, zoom and print work on every site.
 *  - Chained (WOrS Lite in a normal tab): sites that forbid being framed get a
 *    403 page with a button to open them in a real tab, searches go to an
 *    engine that allows framing, and find, zoom and print only reach pages
 *    from WOrS itself (your files, local pages). The Browser says so, rather
 *    than failing quietly.
 *
 * Bookmarks, history, settings and tabs are plain JSON files in
 * /home/user/.config/browser/, documented in docs/browser.md and in the
 * README.md the Browser writes next to them.
 */

import W, { base, fs, esc, fmtBytes } from '../../os/sdk.js';

W.applyTheme('browser');
const $ = (id) => document.getElementById(id);
const HOME = base + 'os/home.html';
const NEWTAB = 'wors:newtab';
const CONF = '/home/user/.config/browser';
const DOWNLOADS = '/home/user/Downloads';
const FS = fs.url('/');
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock allow-storage-access-by-user-activation';
const ALLOW = 'clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; web-share';
const PRIVATE = !!W.args.private;

let unchained = null; // the extension's version, when it's here
let unchainedHost = ''; // 'electron' for the desktop app
let kernelSearch = null; // --browser-search from /etc/kernel.css, if set

/* --------------------------------------------------------- search engines */

const ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
  marginalia: { name: 'Marginalia', url: 'https://search.marginalia.nu/search?query=%s' },
  wikipedia: { name: 'Wikipedia', url: 'https://en.wikipedia.org/w/index.php?search=%s' },
};

/* ------------------------------------------------------- the chained web */

/* Sites that send X-Frame-Options / frame-ancestors and so can't be embedded
   without the extension. Checked by hand; the web changes, so best effort. */
const BLOCKED = [
  'google.com', 'google.co.uk', 'bing.com', 'duckduckgo.com', 'mojeek.com', 'yahoo.com', 'youtube.com', 'music.youtube.com',
  'github.com', 'gitlab.com', 'reddit.com', 'x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'linkedin.com',
  'tiktok.com', 'threads.net', 'stackoverflow.com', 'stackexchange.com', 'superuser.com', 'serverfault.com',
  'amazon.com', 'netflix.com', 'discord.com', 'twitch.tv', 'spotify.com', 'chatgpt.com', 'openai.com', 'claude.ai',
  'wolframalpha.com', 'neal.fun', 'vscode.dev', 'stackblitz.com', 'codepen.io', 'monkeytype.com', 'hackmd.io',
  'element.io', 'telegram.org', 'shadertoy.com', 'regex101.com', 'bandlab.com', 'tinkercad.com', 'onshape.com',
  'openstreetmap.org', 'play2048.co', 'kleki.com', 'windy.com', 'medium.com', 'notion.so', 'figma.com',
  'news.ycombinator.com', 'apple.com', 'microsoft.com', 'live.com', 'office.com', 'paypal.com', 'ebay.com', 'cnn.com', 'nytimes.com',
  'search.brave.com', 'startpage.com', 'ecosia.org',
];

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const isWeb = (u) => /^https?:\/\//i.test(u);
const isOurs = (u) => u.startsWith(base);
const isBlocked = (u) => {
  const h = host(u);
  if (!h || isOurs(u)) return false;
  if (/(^|\.)google\.[a-z.]+$/.test(h)) return true;
  return BLOCKED.some((d) => h === d || h.endsWith('.' + d));
};

/** The search engine the user picked, before the chained web gets a say. */
function chosenEngine() {
  if (settings.search === 'custom' && (settings.customSearch || '').includes('%s')) return { name: host(settings.customSearch) || 'your engine', url: settings.customSearch };
  if (ENGINES[settings.search]) return ENGINES[settings.search];
  if (kernelSearch) return Object.values(ENGINES).find((e) => e.url === kernelSearch) || { name: host(kernelSearch) || 'your engine', url: kernelSearch };
  return unchained ? ENGINES.duckduckgo : ENGINES.marginalia;
}
/** The engine searches really go to: chained, one that refuses frames gives way to one that doesn't. */
function engine() {
  const e = chosenEngine();
  return !unchained && isBlocked(e.url.replace('%s', 'x')) ? ENGINES.marginalia : e;
}
const searchUrl = (q) => engine().url.replace('%s', encodeURIComponent(q));

/** Chained only: turn things that can't be embedded into equivalents that can. */
function rewrite(u) {
  if (unchained) return u;
  let url;
  try { url = new URL(u); } catch { return u; }
  const h = url.hostname.replace(/^(www|m)\./, '');
  if (h === 'youtube.com' && url.pathname === '/watch' && url.searchParams.get('v')) return `https://www.youtube-nocookie.com/embed/${url.searchParams.get('v')}`;
  if (h === 'youtu.be' && url.pathname.length > 1) return `https://www.youtube-nocookie.com/embed${url.pathname}`;
  if (h === 'youtube.com' && url.pathname.startsWith('/shorts/')) return `https://www.youtube-nocookie.com/embed/${url.pathname.split('/')[2]}`;
  if (/^google\.[a-z.]+$/.test(h) && url.pathname === '/search' && url.searchParams.get('q')) return searchUrl(url.searchParams.get('q'));
  if (['duckduckgo.com', 'bing.com', 'search.brave.com', 'ecosia.org'].includes(h) && url.searchParams.get('q')) return searchUrl(url.searchParams.get('q'));
  if (h === 'en.m.wikipedia.org') return u.replace('en.m.wikipedia.org', 'en.wikipedia.org');
  return u;
}

const looksLikeUrl = (u) => /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('/') || u.startsWith('~')
  || /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(u) || /^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/.test(u);

function normalize(u) {
  u = (u || '').trim();
  if (!u) return NEWTAB;
  if (/^about:(newtab|home)$/i.test(u)) return NEWTAB;
  if (/^wors:/i.test(u)) return u.toLowerCase();
  if (u.startsWith('/') || u.startsWith('~')) return W.fs.url(u);
  if (/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^(localhost|\d+\.\d+\.\d+\.\d+):\d/.test(u)) return u;
  if (looksLikeUrl(u)) return (/^(localhost|\d+\.\d+\.\d+\.\d+)/.test(u) ? 'http://' : 'https://') + u;
  return searchUrl(u);
}

/** What the address bar shows: files as paths, the new-tab page as nothing. */
function displayUrl(u) {
  if (!u || u === NEWTAB) return '';
  if (u.startsWith(FS)) { try { return '/' + decodeURIComponent(u.slice(FS.length).split(/[?#]/)[0]); } catch { return u; } }
  return u;
}

/* ------------------------------------------------------------- the files */

const files = {
  bookmarks: `${CONF}/bookmarks.json`,
  history: `${CONF}/history.json`,
  settings: `${CONF}/settings.json`,
  session: `${CONF}/session.json`,
  readme: `${CONF}/README.md`,
};

async function readJson(p, fallback) { try { return JSON.parse(await fs.read(p)); } catch { return fallback; } }
async function writeJson(p, data) { await fs.write(p, JSON.stringify(data, null, 2), { parents: true }); }

const README = `# The Browser's files

Everything the WOrS Browser remembers is in this folder, as JSON you can read,
edit, back up or delete. The Browser notices edits to bookmarks.json and
settings.json while it runs. Private windows write nothing here.

- bookmarks.json: [{ "title": "Wikipedia", "url": "https://en.wikipedia.org/" }, ...]
  in bar order. No file means the built-in defaults.
- history.json: [{ "url": "...", "title": "...", "t": 1700000000000 }, ...]
  oldest first, t in milliseconds since 1970. Kept to the last 2000 visits.
- settings.json: { "search": "duckduckgo", "customSearch": "https://example.com/?q=%s",
  "home": "wors:newtab", "startup": "newtab" | "restore", "bookmarksBar": true,
  "zoom": { "example.com": 1.25 } }. search is auto, custom, or one of
  ${Object.keys(ENGINES).join(', ')}.
- session.json: the open tabs of the last window used, and recently closed tabs:
  { "tabs": [{ "hist": [{ "url": "...", "title": "..." }], "pos": 0 }], "active": 0, "closed": [...] }

Downloads go to ${DOWNLOADS}. More in docs/browser.md in the WOrS source.
`;

/* --------------------------------------------------------------- settings */

const DEFAULTS = { search: 'auto', customSearch: '', home: NEWTAB, startup: 'newtab', bookmarksBar: true, zoom: {} };
let settings = { ...DEFAULTS, zoom: {} };

async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  applySettings();
  if (PRIVATE && !('search' in patch || 'home' in patch || 'startup' in patch || 'bookmarksBar' in patch || 'customSearch' in patch)) return;
  try { await writeJson(files.settings, settings); } catch (e) { status(`${e.status || 500}: couldn't save settings (${e.message})`); }
}
function applySettings() {
  $('bookmarks').hidden = !settings.bookmarksBar;
  for (const t of tabs) applyZoom(t, false);
  updateChrome();
}

/* -------------------------------------------------------------- bookmarks */

let bookmarks = null; // null: never saved, so show the defaults

function defaultBookmarks() {
  const list = [
    { title: '🏠 WOrS Home', url: HOME },
    { title: '📚 Wikipedia', url: 'https://en.wikipedia.org/wiki/Special:Random' },
  ];
  if (unchained) {
    list.push(
      { title: '🔍 Google', url: 'https://www.google.com/' },
      { title: '🐙 GitHub', url: 'https://github.com/Elf-Lord-Games/wors' },
      { title: '🟧 Hacker News', url: 'https://news.ycombinator.com/' },
    );
  }
  list.push(
    { title: '🔎 Marginalia', url: 'https://search.marginalia.nu/' },
    { title: '🦞 Lobsters', url: 'https://lobste.rs/' },
    { title: '📻 NPR (text)', url: 'https://text.npr.org/' },
    { title: '📖 Gutenberg', url: 'https://www.gutenberg.org/' },
    { title: '🏛️ Archive.org', url: 'https://archive.org/' },
    { title: '🗺️ Map', url: 'https://www.openstreetmap.org/export/embed.html?bbox=-180,-70,180,80&layer=mapnik' },
    { title: '🛍️ App Store', url: 'wors:store' },
  );
  return list;
}
const allBookmarks = () => bookmarks || defaultBookmarks();
const bookmarked = (url) => !!url && allBookmarks().find((b) => b.url === url);

async function saveBookmarks(list) {
  bookmarks = list;
  renderBookmarks();
  for (const t of tabs) if (t.page === 'wors:bookmarks' && t === cur()) renderPage(t);
  try { await writeJson(files.bookmarks, list); } catch (e) { status(`${e.status || 500}: couldn't save bookmarks (${e.message})`); }
}

function toggleBookmark(t = cur()) {
  const url = currentUrl(t);
  if (!url || url === NEWTAB) return;
  const b = bookmarked(url);
  if (b) {
    saveBookmarks(allBookmarks().filter((x) => x !== b));
    status(`Removed the bookmark "${b.title}".`);
  } else {
    const title = t.title || host(url) || url;
    saveBookmarks([...allBookmarks(), { title, url }]);
    status(`Bookmarked "${title}". ★ or Ctrl+D again removes it; the bookmarks page renames it.`);
  }
}

async function editBookmark(b, field) {
  const v = await W.ask(field === 'url' ? 'Bookmark address:' : 'Bookmark name:', b[field]);
  if (v == null) return;
  saveBookmarks(allBookmarks().map((x) => (x === b ? { ...x, [field]: field === 'url' ? normalize(v) : v } : x)));
}

function renderBookmarks() {
  const bar = $('bookmarks');
  bar.textContent = '';
  for (const b of allBookmarks()) {
    const el = document.createElement('button');
    el.textContent = b.title || host(b.url) || b.url;
    el.title = `${displayUrl(b.url) || b.url}\nRight-click for more`;
    el.onclick = (e) => (e.ctrlKey || e.metaKey ? newTab(b.url, { activate: e.shiftKey }) : e.shiftKey ? W.run('browser', { url: b.url }) : go(cur(), b.url));
    el.onauxclick = (e) => { if (e.button === 1) newTab(b.url, { activate: false }); };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      popup([
        ['Open', () => go(cur(), b.url)],
        ['Open in new tab', () => newTab(b.url, { activate: false })],
        ['Open in private window', () => W.run('browser', { url: b.url, private: true })],
        'hr',
        ['Rename…', () => editBookmark(b, 'title')],
        ['Edit address…', () => editBookmark(b, 'url')],
        ['Remove', () => saveBookmarks(allBookmarks().filter((x) => x !== b))],
        'hr',
        ['Bookmark manager', () => openPage('wors:bookmarks')],
      ], { x: e.clientX, y: e.clientY });
    };
    bar.append(el);
  }
  updateStar();
}

/* ---------------------------------------------------------------- history */

let historyCache = [];
let pendingHistory = [];
let historyTimer = 0;

function recordHistory(url, title) {
  if (PRIVATE || !url || url.startsWith('wors:') || url === 'about:blank' || url.includes('/os/blocked.html')) return;
  const last = pendingHistory[pendingHistory.length - 1];
  if (last && last.url === url) { if (title) last.title = title; } else pendingHistory.push({ url, title: title || '', t: Date.now() });
  clearTimeout(historyTimer);
  historyTimer = setTimeout(flushHistory, 1500);
}

async function flushHistory() {
  if (!pendingHistory.length) return;
  const add = pendingHistory;
  pendingHistory = [];
  // Read-merge-write, so two Browser windows don't erase each other's history.
  const list = await readJson(files.history, []);
  for (const h of add) {
    const prev = list[list.length - 1];
    if (prev && prev.url === h.url && h.t - prev.t < 60000) { prev.title = h.title || prev.title; prev.t = h.t; } else list.push(h);
  }
  const trimmed = list.slice(-2000);
  historyCache = trimmed;
  try { await writeJson(files.history, trimmed); } catch { /* the filesystem is full of history already */ }
}
async function loadHistory() { await flushHistory(); historyCache = await readJson(files.history, []); return historyCache; }

/** Every place visited, once, with how often and how lately: for suggestions and the new-tab page. */
function places() {
  const map = new Map();
  for (const h of historyCache.concat(pendingHistory)) {
    const p = map.get(h.url) || { url: h.url, title: '', n: 0, t: 0 };
    p.n++; p.t = Math.max(p.t, h.t); if (h.title) p.title = h.title;
    map.set(h.url, p);
  }
  return [...map.values()];
}

/* -------------------------------------------------------------- downloads */

const downloads = [];
let dlSeq = 0;

const pending = new Map(); // fetch id -> { resolve, reject, progress }
function extFetch(req, progress) {
  const id = `f${Date.now().toString(36)}${++dlSeq}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    window.postMessage({ worsUnchained: 'fetch', id, ...req }, location.origin);
  });
}

class HttpError extends Error {
  constructor(status, statusText) { super(`${status} ${statusText}`); this.status = status; this.statusText = statusText; }
}

const safeName = (n) => (n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 180) || 'download';
function nameFromUrl(u) {
  if (/^(data|blob):/i.test(u)) return 'download';
  try { const p = new URL(u).pathname.split('/').filter(Boolean).pop(); return p ? decodeURIComponent(p) : host(u) || 'download'; } catch { return 'download'; }
}
async function uniquePath(dir, name) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let p = `${dir}/${name}`;
  for (let i = 2; await fs.exists(p); i++) p = `${dir}/${stem} (${i})${ext}`;
  return p;
}

/** Download a URL into ~/Downloads. `jobId` is a ticket from the extension for a download the user clicked. */
async function download(url, { jobId, filename } = {}) {
  const d = { id: ++dlSeq, url, name: filename || nameFromUrl(url), state: 'downloading', got: 0, size: 0, path: null, error: '' };
  downloads.unshift(d);
  refreshDownloads();
  status(`Downloading ${d.name}…`);
  try {
    let blob;
    // Our own origin, blob: and data: URLs need no help; the rest goes through Unchained when it's here.
    if (unchained && isWeb(url) && !isOurs(url)) {
      const r = await extFetch({ url, jobId }, (p) => { d.got = p.got; d.size = p.size || d.size; refreshDownloads(); });
      if (r.status >= 400) throw new HttpError(r.status, r.statusText || '');
      blob = r.blob;
      if (r.filename && !filename) d.name = r.filename;
    } else {
      let res;
      try { res = await fetch(url); } catch {
        throw new HttpError(451, 'Unavailable For Legal Reasons: that server didn\'t send CORS headers, so your browser won\'t hand the bytes to WOrS. WOrS Unchained can.');
      }
      if (!res.ok) throw new HttpError(res.status, res.statusText);
      const cd = (res.headers.get('content-disposition') || '').match(/filename\s*=\s*"?([^";]+)"?/i);
      if (cd && !filename) d.name = cd[1];
      d.size = +(res.headers.get('content-length') || 0);
      refreshDownloads();
      blob = await res.blob();
    }
    d.size = d.got = blob.size;
    d.name = safeName(d.name);
    if (!(await fs.exists(DOWNLOADS))) await fs.mkdir(DOWNLOADS, { parents: true });
    d.path = await uniquePath(DOWNLOADS, d.name);
    await fs.write(d.path, blob);
    d.state = 'done';
    status(`Saved ${d.path} (${fmtBytes(blob.size)}).`);
    W.notify('Download complete', `${d.path.split('/').pop()}, ${fmtBytes(blob.size)}`, '⬇️').catch(() => {});
  } catch (e) {
    d.state = 'failed';
    d.error = e.status ? `${e.status} ${e.statusText}` : `500 Internal Server Error (${e.message})`;
    status(`${d.name}: ${d.error}`);
  }
  refreshDownloads();
}

function refreshDownloads() {
  $('dl').textContent = downloads.some((d) => d.state === 'downloading') ? '⏬' : '⬇';
  for (const t of tabs) if (t.page === 'wors:downloads' && t === cur()) renderPage(t);
}

/* ------------------------------------------------------------------- tabs */

const tabs = [];
let active = null;
let tabSeq = 0;
let closed = []; // recently closed tabs, newest first: { hist, pos, index }
const cur = () => active;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

function newTab(url = NEWTAB, { activate = true, append = false, hist = null, pos = 0, at = null } = {}) {
  const t = {
    id: ++tabSeq, hist: [], pos: -1, title: 'New tab', icon: '', loading: false, expect: false,
    page: null, error: null, token: token(), frame: null, el: null, pageEl: null, caps: [], adopted: false, needZoom: false,
  };
  t.frame = document.createElement('iframe');
  t.frame.setAttribute('sandbox', SANDBOX);
  t.frame.setAttribute('allow', ALLOW);
  t.frame.setAttribute('allowfullscreen', '');
  t.frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  t.frame.title = 'Page';
  t.frame.hidden = true;
  t.frame.addEventListener('load', () => onFrameLoad(t));
  t.pageEl = document.createElement('div');
  t.pageEl.className = 'wors-browser-page';
  t.pageEl.hidden = true;
  $('view').append(t.frame, t.pageEl);

  t.el = document.createElement('div');
  t.el.className = 'wors-browser-tab';
  t.el.setAttribute('role', 'tab');
  t.el.draggable = true;
  t.el.innerHTML = '<span class="wors-browser-tab-icon"></span><span class="wors-browser-tab-title"></span><button class="wors-browser-tab-close" title="Close tab (Ctrl+W)">×</button>';
  t.el.addEventListener('mousedown', (e) => { if (e.button === 0) activateTab(t); });
  t.el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(t); });
  t.el.addEventListener('contextmenu', (e) => { e.preventDefault(); tabMenu(t, e); });
  t.el.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); closeTab(t); });
  dragTab(t);
  // New tabs go at the end; tabs opened in the background from a page go
  // right after it, like every other browser.
  let i = at != null ? Math.min(at, tabs.length) : activate || append || !active ? tabs.length : tabs.indexOf(active) + 1;
  if (at == null && !activate && !append && active) while (tabs[i] && tabs[i].openedBy === active.id) i++;
  if (!activate && active) t.openedBy = active.id;
  $('tabs').insertBefore(t.el, tabs[i] ? tabs[i].el : $('newtab'));
  tabs.splice(i, 0, t);
  if (activate || !active) activateTab(t);
  if (hist && hist.length) {
    t.hist = hist.map((h) => ({ url: String(h.url), title: String(h.title || '') }));
    t.pos = Math.max(0, Math.min(pos, t.hist.length - 1));
    load(t);
  } else go(t, url);
  saveSession();
  return t;
}

function closeTab(t) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  if (t.hist.length && !(t.hist.length === 1 && t.hist[0].url === NEWTAB)) {
    closed.unshift({ hist: t.hist.slice(-50), pos: Math.max(0, t.pos - Math.max(0, t.hist.length - 50)), index: i, title: t.title });
    closed = closed.slice(0, 25);
  }
  tabs.splice(i, 1);
  t.frame.remove();
  t.pageEl.remove();
  t.el.remove();
  saveSession();
  if (!tabs.length) { closeFind(); W.exit().then(() => { if (!W.pid) newTab(); }); return; }
  if (active === t) {
    // Back to the tab that opened it, if it's still next door; else the one that took its place.
    const opener = tabs.find((x) => x.id === t.openedBy);
    activateTab(opener && Math.abs(tabs.indexOf(opener) - i) <= 1 ? opener : tabs[Math.min(i, tabs.length - 1)]);
  }
}

function reopenClosed() {
  const c = closed.shift();
  if (!c) { status('204 No Content: no closed tabs to reopen.'); return; }
  newTab(null, { hist: c.hist, pos: c.pos, at: c.index });
}

function activateTab(t) {
  const was = active;
  active = t;
  for (const x of tabs) {
    x.el.classList.toggle('active', x === t);
    x.el.setAttribute('aria-selected', x === t ? 'true' : 'false');
    x.frame.hidden = x !== t || !!x.page;
    x.pageEl.hidden = x !== t || !x.page;
  }
  t.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (t.page) renderPage(t);
  if (was !== t) { closeFind(); saveSession(); }
  updateChrome();
}

function moveTab(t, to) {
  const from = tabs.indexOf(t);
  to = Math.max(0, Math.min(to, tabs.length - 1));
  if (from < 0 || from === to) return;
  tabs.splice(from, 1);
  tabs.splice(to, 0, t);
  $('tabs').insertBefore(t.el, tabs[to + 1] ? tabs[to + 1].el : $('newtab'));
  t.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  saveSession();
}

let dragged = null;
function dragTab(t) {
  const clear = () => { for (const x of tabs) x.el.classList.remove('drop-before', 'drop-after'); };
  const after = (e) => { const r = t.el.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
  t.el.addEventListener('dragstart', (e) => {
    dragged = t;
    t.el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/uri-list', currentUrl(t));
    e.dataTransfer.setData('text/plain', displayUrl(currentUrl(t)) || t.title);
  });
  t.el.addEventListener('dragend', () => { t.el.classList.remove('dragging'); clear(); dragged = null; });
  t.el.addEventListener('dragover', (e) => {
    if (!dragged || dragged === t) return;
    e.preventDefault();
    clear();
    t.el.classList.add(after(e) ? 'drop-after' : 'drop-before');
  });
  t.el.addEventListener('dragleave', () => t.el.classList.remove('drop-before', 'drop-after'));
  t.el.addEventListener('drop', (e) => {
    if (!dragged || dragged === t) return;
    e.preventDefault();
    const d = dragged;
    const from = tabs.indexOf(d);
    let to = tabs.indexOf(t) + (after(e) ? 1 : 0);
    if (from < to) to--;
    clear();
    moveTab(d, to);
  });
}

function tabMenu(t, e) {
  const i = tabs.indexOf(t);
  popup([
    ['New tab to the right', () => newTab(NEWTAB, { at: i + 1 })],
    'hr',
    ['Reload', () => reload(t)],
    ['Duplicate', () => newTab(null, { hist: t.hist, pos: t.pos, at: i + 1 })],
    [bookmarked(currentUrl(t)) ? 'Remove bookmark' : 'Bookmark', () => toggleBookmark(t)],
    ['Move to a new window', () => { const u = currentUrl(t); W.run('browser', { url: u }); closeTab(t); }, { disabled: tabs.length < 2 }],
    'hr',
    ['Close', () => closeTab(t), { kbd: 'Ctrl+W' }],
    ['Close other tabs', () => { for (const x of tabs.slice()) if (x !== t) closeTab(x); }, { disabled: tabs.length < 2 }],
    ['Close tabs to the right', () => { for (const x of tabs.slice(i + 1)) closeTab(x); }, { disabled: i === tabs.length - 1 }],
    ['Reopen closed tab', reopenClosed, { kbd: 'Ctrl+Shift+T', disabled: !closed.length }],
  ], { x: e.clientX, y: e.clientY });
}

function renderTab(t) {
  const ic = t.el.querySelector('.wors-browser-tab-icon');
  const want = t.page ? pageIcon(t.page) : t.icon;
  if (ic.dataset.src !== want) {
    ic.dataset.src = want;
    ic.textContent = '';
    if (want && /^(https?|data):|^\//.test(want)) {
      const img = document.createElement('img');
      img.src = want;
      img.alt = '';
      img.onerror = () => { img.replaceWith('🌐'); };
      ic.append(img);
    } else ic.textContent = want || '🌐';
  }
  t.el.classList.toggle('loading', t.loading);
  t.el.querySelector('.wors-browser-tab-title').textContent = t.title || 'New tab';
  t.el.title = t.title || '';
  if (t === cur()) {
    $('progress').hidden = !t.loading;
    $('reload').textContent = t.loading ? '✕' : '⟳';
    $('reload').title = t.loading ? 'Stop (Esc)' : 'Reload (Ctrl+R)';
  }
}

function currentUrl(t = cur()) { return t && t.hist[t.pos] ? t.hist[t.pos].url : ''; }

function updateChrome() {
  const t = cur();
  if (!t) return;
  renderTab(t);
  if (document.activeElement !== $('url')) $('url').value = displayUrl(t.page && t.page !== 'wors:error' ? t.page : currentUrl(t));
  $('url').title = t.moved ? MOVED : '';
  $('back').disabled = t.pos <= 0;
  $('fwd').disabled = t.pos >= t.hist.length - 1;
  updateStar();
  updateZoomBadge();
  const name = t.title || host(currentUrl(t)) || 'New tab';
  W.setTitle(`Browser${PRIVATE ? ' (private)' : ''}: ${name.slice(0, 50)}`).catch(() => {});
}

function updateStar() {
  const u = currentUrl();
  const on = !!bookmarked(u);
  $('star').textContent = on ? '★' : '☆';
  $('star').classList.toggle('on', on);
  $('star').title = on ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)';
  $('star').disabled = !u || u === NEWTAB;
}

const MOVED = "This page went somewhere else. WOrS Lite can't see where, so the address bar shows the last address it knows. WOrS Unchained can.";
const status = (s) => { $('status').textContent = s; };

/* ---------------------------------------------------------------- session */

let sessionTimer = 0;
const snap = (t) => {
  const drop = Math.max(0, t.hist.length - 50);
  return { hist: t.hist.slice(drop).map((h) => ({ url: h.url, title: h.title })), pos: Math.max(0, t.pos - drop) };
};
function saveSession() {
  if (PRIVATE || booting) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    writeJson(files.session, { version: 1, saved: Date.now(), tabs: tabs.map(snap), active: Math.max(0, tabs.indexOf(active)), closed }).catch(() => {});
  }, 800);
}

/* ------------------------------------------------------------- navigation */

function go(t, input, push = true) {
  if (!t) return;
  const url = normalize(input);
  if (url === 'wors:store') { W.run('store').catch(() => {}); return; }
  if (url === 'wors:private') { W.run('browser', { private: true }).catch(() => {}); return; }
  if (push) { t.hist.splice(t.pos + 1); t.hist.push({ url, title: '' }); t.pos = t.hist.length - 1; }
  if (!url.startsWith('wors:') && isWeb(url) && engine() !== chosenEngine() && url.startsWith(engine().url.split('%s')[0]) && input !== url) {
    status(`${chosenEngine().name} refuses to load inside frames, so this search went to ${engine().name}. WOrS Unchained fixes that.`);
  }
  load(t);
  saveSession();
}

function load(t) {
  const url = currentUrl(t);
  t.error = null;
  t.caps = [];
  t.adopted = false;
  t.moved = false;
  if (url.startsWith('wors:')) {
    if (t === cur()) status('');
    t.page = url;
    t.title = pageTitle(url);
    t.loading = false;
    t.hist[t.pos].title = t.title;
    if (t === cur()) { activateTab(t); }
    renderTab(t);
    return;
  }
  t.page = null;
  const target = rewrite(url);
  let src = target;
  if (t === cur()) status('');
  if (target !== url && t === cur()) status(`Rewrote to ${target} (the embeddable version).`);
  if (!unchained && isBlocked(target)) {
    src = `${base}os/blocked.html?url=${encodeURIComponent(target)}&m=${W.machine}&unchain=1`;
    if (t === cur()) status(`${host(target)} sends X-Frame-Options, so it can't run inside WOrS Lite. WOrS Unchained fixes that; ☰ > Open in a real tab works too.`);
  }
  if (!unchained) recordHistory(target, ''); // unchained, the page reports in itself
  t.expect = true;
  t.loading = true;
  t.title = host(target) || displayUrl(target).split('/').pop() || target;
  t.icon = '';
  if (t === cur()) activateTab(t);
  // replace(), not src=, so Browser navigation doesn't pile up entries in the
  // real browser's history (which is shared with WOrS itself).
  try {
    if (t.frame.getAttribute('src')) t.frame.contentWindow.location.replace(src);
    else t.frame.setAttribute('src', src);
  } catch { t.frame.setAttribute('src', src); }
  renderTab(t);
}

function back(t = cur()) { if (t && t.pos > 0) { t.pos--; load(t); saveSession(); } }
function forward(t = cur()) { if (t && t.pos < t.hist.length - 1) { t.pos++; load(t); saveSession(); } }
function reload(t = cur()) {
  if (!t) return;
  if (t.adopted && !t.page && !t.error) { t.loading = true; renderTab(t); t.frame.contentWindow.postMessage({ worsUnchained: 'reload', token: t.token }, '*'); } else load(t);
}
function stop(t = cur()) {
  if (!t || !t.loading) return;
  try { t.frame.contentWindow.stop(); } catch { /* cross-origin: the page keeps loading, we just stop waiting */ }
  t.loading = false;
  t.expect = false;
  if (t === cur()) updateChrome(); else renderTab(t);
}

/** The page in a tab told us where it is now (same-origin, or via the extension). */
function onReport(t, { url, title, icon }) {
  if (!url || url === 'about:blank') return;
  const entry = t.hist[t.pos];
  let moved = false;
  if (t.expect || !entry) {
    // The navigation we started arrived, maybe after redirects.
    t.expect = false;
    if (entry) entry.url = url; else { t.hist.push({ url, title: '' }); t.pos = t.hist.length - 1; }
    moved = true;
  } else if (entry.url !== url) {
    // The page navigated by itself: a link, a form, a single-page app.
    t.hist.splice(t.pos + 1);
    t.hist.push({ url, title: '' });
    t.pos = t.hist.length - 1;
    moved = true;
  }
  t.moved = false;
  t.hist[t.pos].title = title || '';
  t.title = title || host(url) || displayUrl(url).split('/').pop() || url;
  if (icon !== undefined) t.icon = icon;
  t.page = null;
  recordHistory(url, title);
  if (moved) saveSession();
  if (t === cur()) updateChrome(); else renderTab(t);
}

function onFrameLoad(t) {
  if (!t.el || !t.frame.getAttribute('src')) return; // the initial about:blank
  t.loading = false;
  let same = false;
  try {
    const w = t.frame.contentWindow;
    const href = w.location.href;
    same = true;
    if (href && href !== 'about:blank' && !href.includes('/os/blocked.html')) {
      const ic = w.document.querySelector('link[rel~="icon" i]');
      onReport(t, { url: href, title: w.document.title, icon: ic ? ic.href : (isOurs(href) ? `${base}os/icon.svg` : '') });
      hookFrame(t, w);
    } else if (href.includes('/os/blocked.html')) {
      t.expect = false;
      t.icon = '⛔';
      t.title = `403: ${host(currentUrl(t))}`;
    }
  } catch { /* cross-origin */ }
  t.adopted = false;
  t.caps = same ? ['find', 'zoom', 'print'] : [];
  if (!same && !unchained) {
    // A second load we didn't ask for: a link, a form or a redirect inside the page.
    if (!t.expect) { t.moved = true; if (t === cur()) status(MOVED); }
    t.expect = false;
  }
  if (!same && unchained) {
    // Ask the extension's script in the page to report in. It swallows this
    // message, so the page never learns the token and can't fake reports.
    t.needZoom = true;
    t.frame.contentWindow.postMessage({ worsUnchained: 'adopt', token: t.token }, '*');
  }
  if (t === cur()) updateChrome(); else renderTab(t);
}

/**
 * Pages from our own origin (your files, os/ pages, local test pages) are
 * same-origin, so the Browser can do for them what the extension does for
 * everyone else: links that want a new window become tabs, download links
 * save to ~/Downloads, shortcuts work with focus in the page, and zoom sticks.
 */
function hookFrame(t, w) {
  const doc = w.document;
  const onClick = (e) => {
    if ((e.type === 'click' && e.button !== 0) || (e.type === 'auxclick' && e.button !== 1) || e.defaultPrevented) return;
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    const href = a.href;
    if (a.hasAttribute('download')) {
      e.preventDefault();
      download(href, { filename: a.getAttribute('download') || '' });
      return;
    }
    if (!/^(https?|blob|data):/i.test(href)) return;
    const target = (a.getAttribute('target') || '').toLowerCase();
    const background = e.button === 1 || e.ctrlKey || e.metaKey;
    if (background || e.shiftKey || target === '_blank' || (target && !['_self', '_top', '_parent'].includes(target))) {
      e.preventDefault();
      if (e.shiftKey && !background) W.run('browser', { url: href, private: PRIVATE || undefined });
      else newTab(href, { activate: !background || e.shiftKey });
    } else if (target === '_top' || target === '_parent') {
      e.preventDefault();
      go(t, href);
    }
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('auxclick', onClick, true);
  // As in frame.js: tab keys are always ours, the rest only if the page didn't use them.
  doc.addEventListener('keydown', (e) => { if (reservedKey(e) && shortcut(e)) { e.preventDefault(); e.stopPropagation(); } }, true);
  w.addEventListener('keydown', (e) => { if (!e.defaultPrevented && !reservedKey(e) && shortcut(e)) { e.preventDefault(); e.stopPropagation(); } });
  applyZoom(t, false);
}

/* Messages: from pages in tabs, and from the extension's bridge. */
window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || typeof m !== 'object') return;

  if (e.source === window && m.from === 'unchained') {
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      if (m.worsUnchained === 'fetch-progress' && p.progress) p.progress(m);
      else if (m.worsUnchained === 'fetch-done') { pending.delete(m.id); p.resolve(m); }
      else if (m.worsUnchained === 'fetch-error') { pending.delete(m.id); p.resolve({ status: m.status || 502, statusText: m.statusText || 'Bad Gateway' }); }
    } else if (m.worsUnchained === 'nav-error') {
      const t = tabs.find((x) => x.loading && !x.page && (x.hist[x.pos] || {}).url && sameish(x.hist[x.pos].url, m.url)) || tabs.find((x) => x.loading && !x.page);
      if (t) showError(t, m.url, m.error);
    }
    return;
  }

  const t = tabs.find((x) => x.frame.contentWindow === e.source);
  if (!t) return;
  if (m.worsBrowser === 'search' && e.origin === location.origin) { go(t, m.q); return; }
  if (m.worsBrowser === 'unchained' && e.origin === location.origin) { go(t, 'wors:unchained'); return; }
  if (!unchained || typeof m.worsUnchained !== 'string' || m.token !== t.token) return;
  switch (m.worsUnchained) {
    case 'page':
      t.adopted = true;
      if (Array.isArray(m.caps)) t.caps = m.caps.map(String);
      onReport(t, { url: String(m.url || ''), title: String(m.title || ''), icon: String(m.icon || '') });
      if (t.needZoom) { t.needZoom = false; applyZoom(t, false); }
      break;
    case 'open-tab':
      if (isWeb(m.url)) newTab(m.url, { activate: !m.background });
      break;
    case 'download':
      if (typeof m.jobId === 'string') download(String(m.url || ''), { jobId: m.jobId, filename: String(m.filename || '') });
      break;
    case 'find-result':
      if (t === cur()) showFindCount(+m.count || 0, +m.index || 0);
      break;
    case 'key':
      onKey(m);
      break;
    default:
  }
});

function sameish(a, b) {
  try { const x = new URL(a); const y = new URL(b); return x.host === y.host; } catch { return a === b; }
}

/* Chromium net::ERR_* and Firefox NS_ERROR_* names, as HTTP status codes. */
function statusFor(error) {
  const e = String(error || '');
  if (/NAME_NOT_RESOLVED|NAME_RESOLUTION|UNKNOWN_HOST|DNS/i.test(e)) return [523, 'Origin Is Unreachable', 'That domain doesn\'t exist, or DNS is having a day.'];
  if (/TIMED_OUT|TIMEOUT/i.test(e)) return [504, 'Gateway Timeout', 'The site took too long to answer.'];
  if (/CERT|SSL|SEC_ERROR|SECURITY/i.test(e)) return [495, 'SSL Certificate Error', 'The site\'s certificate isn\'t valid, so the browser won\'t talk to it.'];
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED|OFFLINE|ADDRESS_UNREACHABLE/i.test(e)) return [503, 'Service Unavailable', 'This computer isn\'t connected to the internet.'];
  if (/CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE/i.test(e)) return [502, 'Bad Gateway', 'The server is there, but it hung up.'];
  if (/BLOCKED/i.test(e)) return [403, 'Forbidden', 'Something refused to let this page load in a frame, even unchained.'];
  if (/TOO_MANY_REDIRECTS|REDIRECT/i.test(e)) return [508, 'Loop Detected', 'The site redirects to itself forever.'];
  return [502, 'Bad Gateway', 'The site couldn\'t be reached.'];
}

function showError(t, url, error) {
  t.loading = false;
  t.expect = false;
  t.error = { url, error };
  const [code] = statusFor(error);
  t.title = `${code}: ${host(url) || url}`;
  t.icon = '⚠️';
  t.page = 'wors:error';
  if (t === cur()) activateTab(t); else renderTab(t);
}

/* ------------------------------------------------------- find in page */

let findIndex = 0;
const findOpen = () => !$('find').hidden;

function openFind() {
  $('find').hidden = false;
  $('findq').focus();
  $('findq').select();
  if ($('findq').value) runFind(false, true);
}
function closeFind() {
  if (!findOpen()) return;
  $('find').hidden = true;
  $('findcount').textContent = '';
  const t = cur();
  if (t && t.adopted && t.caps.includes('find')) t.frame.contentWindow.postMessage({ worsUnchained: 'find', token: t.token, q: '' }, '*');
}
function showFindCount(count, index) {
  findIndex = index;
  $('findcount').textContent = $('findq').value ? (count ? `${index} of ${count}` : '0 of 0') : '';
}

/** Find in a page we can reach: window.find() selects and scrolls to the match. */
function findIn(w, q, backwards, fresh) {
  const text = String(w.document.body ? w.document.body.innerText : '').toLowerCase();
  const needle = q.toLowerCase();
  let count = 0;
  for (let i = text.indexOf(needle); needle && i >= 0; i = text.indexOf(needle, i + needle.length)) count++;
  if (!count) { if (w.getSelection()) w.getSelection().removeAllRanges(); return [0, 0]; }
  if (fresh) { w.getSelection().removeAllRanges(); findIndex = 0; }
  w.find(q, false, backwards, true, false, false, false);
  const index = backwards ? (findIndex <= 1 ? count : findIndex - 1) : (findIndex >= count ? 1 : findIndex + 1);
  return [count, index];
}

function runFind(backwards = false, fresh = false) {
  const t = cur();
  const q = $('findq').value;
  if (!t) return;
  if (!q) { showFindCount(0, 0); return; }
  if (t.page) {
    status('Find works on web pages, not on the Browser\'s own pages. Use the search box on this page.');
    showFindCount(0, 0);
    return;
  }
  let w = null;
  try { w = t.frame.contentWindow; if (!w.document) w = null; } catch { w = null; }
  if (w) { const [n, i] = findIn(w, q, backwards, fresh); showFindCount(n, i); return; }
  if (t.adopted && t.caps.includes('find')) {
    t.frame.contentWindow.postMessage({ worsUnchained: 'find', token: t.token, q, backwards, fresh }, '*');
    return;
  }
  $('findcount').textContent = 'n/a';
  status(unchained
    ? `Find needs a newer WOrS Unchained for ${host(currentUrl(t))}: update the extension and reload WOrS.`
    : `Find can't look inside ${host(currentUrl(t))}: your browser keeps other sites' pages sealed from WOrS Lite. WOrS Unchained, the desktop app and the bootable image can; ☰ > Open in a real tab works too.`);
}

/* ---------------------------------------------------------- zoom, print */

const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const zoomKey = (t) => (t.page ? 'wors:' : host(currentUrl(t)) || 'wors:');
const zoomOf = (t) => (t ? (settings.zoom || {})[zoomKey(t)] || 1 : 1);

function zoom(dir, t = cur()) {
  if (!t) return;
  const z = zoomOf(t);
  let next = 1;
  if (dir > 0) next = ZOOMS.find((x) => x > z + 0.001) || ZOOMS[ZOOMS.length - 1];
  else if (dir < 0) next = [...ZOOMS].reverse().find((x) => x < z - 0.001) || ZOOMS[0];
  const all = { ...(settings.zoom || {}) };
  if (next === 1) delete all[zoomKey(t)]; else all[zoomKey(t)] = next;
  saveSettings({ zoom: all });
  for (const x of tabs) if (zoomKey(x) === zoomKey(t)) applyZoom(x, x === t);
}

/** Zoom is per site, like every browser's: CSS zoom on the page's root element. */
function applyZoom(t, tell = true) {
  const z = zoomOf(t);
  const css = z === 1 ? '' : String(z);
  if (t.page) { t.pageEl.style.zoom = css; return; }
  try {
    const d = t.frame.contentWindow.document;
    if (d && d.documentElement) { d.documentElement.style.zoom = css; return; }
  } catch { /* cross-origin */ }
  if (t.adopted && t.caps.includes('zoom')) {
    t.frame.contentWindow.postMessage({ worsUnchained: 'zoom', token: t.token, zoom: z }, '*');
  } else if (tell && t === cur()) {
    status(`Zoom can't reach inside ${host(currentUrl(t))} in WOrS Lite (other sites' pages are sealed). WOrS Unchained can; your browser's own zoom works on all of WOrS.`);
  }
  if (t === cur()) updateZoomBadge();
}
function updateZoomBadge() {
  const z = zoomOf(cur());
  $('zoom').textContent = `${Math.round(z * 100)}%`;
  $('zoom').classList.toggle('on', z !== 1);
}

function printPage(t = cur()) {
  if (!t) return;
  if (t.page) { status('There\'s nothing to print on the Browser\'s own pages.'); return; }
  try {
    const w = t.frame.contentWindow;
    if (w.document) { w.focus(); w.print(); return; }
  } catch { /* cross-origin */ }
  if (t.adopted && t.caps.includes('print')) { t.frame.contentWindow.postMessage({ worsUnchained: 'print', token: t.token }, '*'); return; }
  status(`WOrS Lite can't print ${host(currentUrl(t))}: only the page itself can ask to be printed, and it's sealed off. ☰ > Open in a real tab, then print there. WOrS Unchained can print it here.`);
}

function toggleFull(on = !document.body.classList.contains('wors-browser-full')) {
  document.body.classList.toggle('wors-browser-full', on);
  try {
    if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* fullscreen isn't allowed here; the Browser still hides its chrome */ }
  if (on) setTimeout(() => status('Full screen: F11 or Esc to leave.'), 0);
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('wors-browser-full'); });

/* --------------------------------------------------------------- shortcuts */

/**
 * Browser shortcuts, from wherever the key was pressed: the Browser's own
 * chrome, a same-origin page, or (Unchained) any page. `e` is a KeyboardEvent
 * or the extension's copy of one. Returns true if it was ours.
 *
 * In WOrS Lite and on the bootable image's Chromium, the host browser keeps
 * Ctrl+T, Ctrl+W, Ctrl+N, Ctrl+Tab and Ctrl+Shift+T for itself and never
 * sends them to any page. Those editions get the menu and middle-click.
 */
function shortcut(e) {
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  const code = e.code || '';
  const t = cur();
  if (mod) {
    const digit = /^Digit([1-9])$/.exec(code);
    if (digit) { const n = +digit[1]; activateTab(n === 9 ? tabs[tabs.length - 1] : tabs[Math.min(n, tabs.length) - 1]); return true; }
    if (code === 'Tab' || code === 'PageDown' || code === 'PageUp') {
      const dir = code === 'PageUp' || (code === 'Tab' && e.shiftKey) ? -1 : 1;
      const i = tabs.indexOf(t);
      if (e.shiftKey && code !== 'Tab') moveTab(t, i + dir);
      else activateTab(tabs[(i + dir + tabs.length) % tabs.length]);
      return true;
    }
    if (e.shiftKey) {
      switch (code) {
        case 'KeyT': reopenClosed(); return true;
        case 'KeyN': W.run('browser', { private: true }).catch(() => {}); return true;
        case 'KeyB': saveSettings({ bookmarksBar: !settings.bookmarksBar }); return true;
        case 'KeyO': openPage('wors:bookmarks'); return true;
        case 'KeyG': if (findOpen()) runFind(true); else openFind(); return true;
        case 'Equal': zoom(1); return true;
        case 'Delete': openPage('wors:settings'); return true;
        default: return false;
      }
    }
    switch (code) {
      case 'KeyT': newTab(); focusUrl(); return true;
      case 'KeyW': closeTab(t); return true;
      case 'KeyN': W.run('browser', PRIVATE ? { private: true } : {}).catch(() => {}); return true;
      case 'KeyL': case 'KeyK': focusUrl(); return true;
      case 'KeyF': openFind(); return true;
      case 'KeyG': if (findOpen()) runFind(false); else openFind(); return true;
      case 'KeyD': toggleBookmark(); return true;
      case 'KeyH': openPage('wors:history'); return true;
      case 'KeyJ': openPage('wors:downloads'); return true;
      case 'KeyR': reload(); return true;
      case 'KeyP': printPage(); return true;
      case 'KeyS': savePage(); return true;
      case 'Equal': case 'NumpadAdd': zoom(1); return true;
      case 'Minus': case 'NumpadSubtract': zoom(-1); return true;
      case 'Digit0': case 'Numpad0': zoom(0); return true;
      default: return false;
    }
  }
  if (e.altKey && e.shiftKey && !e.ctrlKey && code === 'ArrowLeft') { back(); return true; }
  if (e.altKey && e.shiftKey && !e.ctrlKey && code === 'ArrowRight') { forward(); return true; }
  if (e.altKey && !e.ctrlKey && code === 'Home') { go(t, settings.home || NEWTAB); return true; }
  if (e.altKey && !e.ctrlKey && !e.shiftKey && code === 'KeyD') { focusUrl(); return true; }
  if (e.key === 'F5') { reload(); return true; }
  if (e.key === 'F6') { focusUrl(); return true; }
  if (e.key === 'F11') { toggleFull(); return true; }
  if (e.key === 'F3') { if (findOpen()) runFind(!!e.shiftKey); else openFind(); return true; }
  return false;
}

/** Tab keys: a page never gets these, in any browser. */
function reservedKey(e) {
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  return mod && (e.shiftKey ? /^(KeyT|KeyN|Tab|PageUp|PageDown)$/ : /^(KeyT|KeyW|KeyN|KeyL|Tab|PageUp|PageDown|Digit[1-9])$/).test(e.code || '');
}

function focusUrl() { $('url').focus(); $('url').select(); }

function onKey(m) {
  if (shortcut(m)) return;
  if (m.key === 'Escape') { if (findOpen()) closeFind(); else if (cur() && cur().loading) stop(); return; }
  const name = W.hotkeyName(m);
  if (!name) return;
  try { if (window.parent.wors && window.parent.wors.hotkey) window.parent.wors.hotkey(name, W.pid); } catch { /* not under the WOrS window manager */ }
}

/* ------------------------------------------------------- internal pages */

const PAGES = {
  'wors:newtab': ['New tab', '✨'],
  'wors:history': ['History', '🕘'],
  'wors:bookmarks': ['Bookmarks', '⭐'],
  'wors:downloads': ['Downloads', '⬇️'],
  'wors:settings': ['Browser settings', '⚙️'],
  'wors:unchained': ['WOrS Unchained', '⛓️'],
  'wors:error': ['Error', '⚠️'],
};
const pageTitle = (p) => (PAGES[p] || ['404 Not Found'])[0];
const pageIcon = (p) => (PAGES[p] || ['', '❓'])[1];

function row(icon, title, sub, onOpen, buttons = []) {
  const r = document.createElement('div');
  r.className = 'wors-browser-row';
  if (icon && /^(https?:|data:)/.test(icon)) {
    const img = document.createElement('img');
    img.src = icon; img.alt = '';
    img.onerror = () => img.replaceWith(Object.assign(document.createElement('span'), { className: 'ic', textContent: '🌐' }));
    r.append(img);
  } else r.append(Object.assign(document.createElement('span'), { className: 'ic', textContent: icon || '🌐' }));
  const a = document.createElement('a');
  a.textContent = title;
  a.title = sub;
  if (onOpen) { a.onclick = (e) => onOpen(e); a.onauxclick = (e) => { if (e.button === 1) onOpen(e); }; }
  r.append(a);
  if (sub) r.append(Object.assign(document.createElement('small'), { textContent: sub }));
  for (const [label, fn, cls] of buttons) {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = fn;
    r.append(b);
  }
  return r;
}

/** Show an internal page in its own tab, reusing one that already shows it. */
function openPage(p) {
  const t = tabs.find((x) => x.page === p);
  if (t) activateTab(t);
  else if (cur() && currentUrl(cur()) === NEWTAB) go(cur(), p);
  else newTab(p);
}

const openFromPage = (url) => (e) => (e.ctrlKey || e.metaKey || e.button === 1 ? newTab(url, { activate: false }) : go(cur(), url));
const para = (text) => Object.assign(document.createElement('p'), { textContent: text });

async function renderPage(t) {
  const el = t.pageEl;
  const p = t.page;
  el.className = 'wors-browser-page';
  el.style.zoom = zoomOf(t) === 1 ? '' : String(zoomOf(t));
  if (p === NEWTAB) renderNewTab(t, el);
  else if (p === 'wors:history') {
    el.innerHTML = '<h1>History</h1><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="hq" placeholder="Search history" style="flex:1"><button id="hclear" class="danger">Clear history</button></div><div id="hlist"></div>';
    if (PRIVATE) el.querySelector('h1').after(para('This is a private window: nothing you do in it is added here.'));
    const list = (await loadHistory()).slice().reverse();
    const draw = () => {
      const q = el.querySelector('#hq').value.toLowerCase();
      const out = el.querySelector('#hlist');
      out.textContent = '';
      let day = '';
      let n = 0;
      for (const h of list) {
        if (q && !`${h.title} ${h.url}`.toLowerCase().includes(q)) continue;
        if (++n > 400) break;
        const d = new Date(h.t).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        if (d !== day) { day = d; out.append(Object.assign(document.createElement('h2'), { textContent: d })); }
        out.append(row('', h.title || displayUrl(h.url), `${new Date(h.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}  ${host(h.url) || displayUrl(h.url)}`, openFromPage(h.url), [
          ['×', async () => {
            const all = await readJson(files.history, []);
            historyCache = all.filter((x) => !(x.url === h.url && x.t === h.t));
            await writeJson(files.history, historyCache);
            list.splice(list.indexOf(h), 1);
            draw();
          }],
        ]));
      }
      if (!n) out.append(para(q ? '404: nothing in your history matches that.' : '204 No Content. You haven\'t been anywhere yet.'));
    };
    el.querySelector('#hq').oninput = draw;
    el.querySelector('#hclear').onclick = async () => {
      if (!confirm('Clear all browsing history?')) return;
      pendingHistory = [];
      historyCache = [];
      await writeJson(files.history, []);
      renderPage(t);
    };
    draw();
  } else if (p === 'wors:bookmarks') {
    el.innerHTML = `<h1>Bookmarks</h1><p>Saved in <code>${esc(files.bookmarks)}</code>. They're also the bar under the address bar (Ctrl+Shift+B shows or hides it).</p>
      <div class="toolbar" style="border:0;padding:8px 0;background:none"><button id="badd">Add a bookmark…</button><button id="bfile">Open the file</button></div><div id="blist"></div>`;
    const out = el.querySelector('#blist');
    const list = allBookmarks();
    el.querySelector('#badd').onclick = async () => {
      const url = await W.ask('Address to bookmark:', '');
      if (!url) return;
      const title = await W.ask('Name:', host(normalize(url)) || url);
      if (title != null) saveBookmarks([...allBookmarks(), { title, url: normalize(url) }]);
    };
    el.querySelector('#bfile').onclick = async () => { if (!bookmarks) await saveBookmarks(allBookmarks()); W.open(files.bookmarks).catch((e) => status(e.message)); };
    list.forEach((b, i) => {
      out.append(row('', b.title || b.url, displayUrl(b.url) || b.url, openFromPage(b.url), [
        ['↑', () => { if (i > 0) { const l = list.slice(); [l[i - 1], l[i]] = [l[i], l[i - 1]]; saveBookmarks(l); } }],
        ['↓', () => { if (i < list.length - 1) { const l = list.slice(); [l[i + 1], l[i]] = [l[i], l[i + 1]]; saveBookmarks(l); } }],
        ['Rename', () => editBookmark(b, 'title')],
        ['Edit address', () => editBookmark(b, 'url')],
        ['Remove', () => saveBookmarks(list.filter((x) => x !== b)), 'danger'],
      ]));
    });
    if (!list.length) out.append(para('204 No Content. Press ☆ (or Ctrl+D) on a page to bookmark it.'));
  } else if (p === 'wors:downloads') {
    el.innerHTML = `<h1>Downloads</h1><p>Downloads go to <code>${DOWNLOADS}</code>, in the WOrS filesystem, so Files shows them too.${unchained ? '' : ' In WOrS Lite, only your own files and sites that send CORS headers can be downloaded, and a download link on another site goes to your real computer instead.'}</p><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="durl" placeholder="Download a URL…" style="flex:1"><button id="dgo" class="primary">Download</button><button id="dfiles">Open in Files</button></div><div id="dlist"></div>`;
    const out = el.querySelector('#dlist');
    el.querySelector('#dgo').onclick = () => { const u = normalize(el.querySelector('#durl').value); if (isWeb(u) || /^(data|blob):/.test(u)) download(u); };
    el.querySelector('#durl').onkeydown = (e) => { if (e.key === 'Enter') el.querySelector('#dgo').click(); };
    el.querySelector('#dfiles').onclick = () => W.run('files', { path: DOWNLOADS }).catch(() => {});
    for (const d of downloads) {
      const r = row(d.state === 'done' ? '📄' : d.state === 'failed' ? '⚠️' : '⏬', d.path ? d.path.split('/').pop() : d.name,
        d.state === 'failed' ? d.error : d.state === 'done' ? `${fmtBytes(d.size)}  ${host(d.url) || 'this page'}` : `${fmtBytes(d.got)}${d.size ? ' of ' + fmtBytes(d.size) : ''}`,
        d.path ? () => W.open(d.path).catch((e) => status(e.message)) : null,
        d.state === 'failed' ? [['Retry', () => download(d.url)]] : d.state === 'done' ? [['Show in Files', () => W.run('files', { path: DOWNLOADS }).catch(() => {})]] : []);
      r.dataset.state = d.state;
      if (d.state === 'downloading') {
        const bar = document.createElement('div');
        bar.className = d.size ? 'wors-browser-bar' : 'wors-browser-bar busy';
        bar.innerHTML = `<div style="width:${d.size ? Math.min(100, (100 * d.got) / d.size).toFixed(1) : 35}%"></div>`;
        r.insertBefore(bar, r.querySelector('small'));
      }
      out.append(r);
    }
    const listed = await fs.list(DOWNLOADS).catch(() => []);
    const mine = new Set(downloads.map((d) => d.path));
    const older = listed.filter((f) => f.type !== 'dir' && !mine.has(`${DOWNLOADS}/${f.name}`));
    if (older.length) {
      out.append(Object.assign(document.createElement('h2'), { textContent: `Already in ${DOWNLOADS}` }));
      for (const f of older) out.append(row('📄', f.name, fmtBytes(f.size || 0), () => W.open(`${DOWNLOADS}/${f.name}`).catch((e) => status(e.message))));
    }
    if (!downloads.length && !older.length) out.append(para('204 No Content.'));
  } else if (p === 'wors:settings') {
    renderSettings(el);
  } else if (p === 'wors:unchained') {
    renderUnchained(el);
  } else if (p === 'wors:error' && t.error) {
    const [code, text, why] = statusFor(t.error.error);
    el.className = 'wors-browser-page wors-browser-error';
    el.innerHTML = `<div class="code">${code}</div><h1>${esc(text)}</h1><p>${esc(why)}</p><p class="why">${esc(t.error.url)}<br>${esc(t.error.error)}</p><div class="row"><button class="primary" id="eretry">Try again</button></div>`;
    el.querySelector('#eretry').onclick = () => { t.hist[t.pos].url = t.error.url; load(t); };
  } else {
    el.innerHTML = `<div class="wors-browser-error" style="height:100%"><div class="code">404</div><h1>${esc(p)}: no such page</h1><p>Try wors:newtab, wors:history, wors:bookmarks, wors:downloads, wors:settings or wors:unchained.</p></div>`;
  }
}

let EMOJI = null;
try { EMOJI = new RegExp('^\\p{Extended_Pictographic}(\\uFE0F|\\u200D\\p{Extended_Pictographic})*', 'u'); } catch { /* an engine without Unicode properties */ }

function renderNewTab(t, el) {
  el.className = 'wors-browser-page wors-browser-newtab-page';
  el.innerHTML = `<h1>W<span>O</span>r<span>S</span>${PRIVATE ? ' 🕶️' : ''}</h1>
    <form><input name="q" aria-label="Search or type an address" placeholder="Search ${esc(engine().name)} or type an address" autocomplete="off" spellcheck="false"></form>
    ${PRIVATE ? '<p>This is a private window. Its history, tabs and closed tabs are not saved. Sites can still set cookies: they share your browser\'s cookie jar, which WOrS can\'t split.</p>' : ''}
    <div class="wors-browser-tiles"></div><section></section>`;
  el.querySelector('form').onsubmit = (e) => { e.preventDefault(); const v = el.querySelector('input').value; if (v.trim()) go(t, v); };
  const tiles = el.querySelector('.wors-browser-tiles');
  const seen = new Set();
  const visited = places().filter((x) => !x.url.startsWith(FS)).sort((a, b) => b.n - a.n || b.t - a.t);
  const list = [...visited.map((x) => ({ title: x.title || host(x.url), url: x.url })), ...allBookmarks().filter((b) => !b.url.startsWith('wors:'))];
  for (const s of list) {
    if (seen.has(s.url) || seen.size >= 8) continue;
    seen.add(s.url);
    const a = document.createElement('a');
    const label = (s.title || host(s.url) || s.url).trim();
    const emoji = EMOJI ? EMOJI.exec(label) : null;
    a.innerHTML = '<span></span><span></span>';
    a.firstChild.textContent = emoji ? emoji[0] : ((/[^\s\W_]/.exec(label) || ['?'])[0]).toUpperCase();
    a.lastChild.textContent = emoji ? label.slice(emoji[0].length).trim() : label;
    a.title = s.url;
    a.onclick = openFromPage(s.url);
    a.onauxclick = (e) => { if (e.button === 1) newTab(s.url, { activate: false }); };
    tiles.append(a);
  }
  const sec = el.querySelector('section');
  if (closed.length) {
    sec.append(Object.assign(document.createElement('h2'), { textContent: 'Recently closed' }));
    closed.slice(0, 5).forEach((c) => {
      const h = c.hist[c.pos] || {};
      sec.append(row('', h.title || c.title || displayUrl(h.url), host(h.url) || displayUrl(h.url), () => { closed.splice(closed.indexOf(c), 1); newTab(null, { hist: c.hist, pos: c.pos }); }));
    });
  }
}

function edition() {
  if (unchainedHost === 'electron') return 'desktop';
  if (bareMetal()) return 'bare-metal';
  return unchained ? 'unchained' : 'lite';
}

function capabilities() {
  const ed = edition();
  const lite = !unchained;
  const yes = (s = '') => ['✅', s];
  const part = (s) => ['◐', s];
  const keeper = ed === 'bare-metal' ? 'The Chromium that runs WOrS here' : 'Your browser';
  const reservedKeys = ed === 'desktop' ? yes('All of them. Ctrl+= / Ctrl+- / Ctrl+0 zoom all of WOrS in the desktop app; zoom one site from ☰.')
    : part(`${keeper} keeps Ctrl+T, Ctrl+W, Ctrl+N, Ctrl+Tab and Ctrl+Shift+T for itself and never hands them to a page. Use +, middle-click, the tab menu (right-click a tab) and ☰. Everything else works.`);
  return [
    ['Every site loads', lite ? part('Sites that send X-Frame-Options or frame-ancestors get a 403 page instead. Get WOrS Unchained.') : yes()],
    ['Address bar follows links', lite ? part('Only inside WOrS\'s own pages and your files. Other sites are sealed, so the address bar shows where you started.') : yes()],
    ['Links that open new windows', lite ? part('On other sites they open a real tab in your browser, outside WOrS.') : yes('They become tabs here.')],
    ['Downloads into ~/Downloads', lite ? part('Your files, and sites that send CORS headers. Download links on other sites save to your real computer.') : yes('With progress.')],
    ['Find, zoom and print', lite ? part('In WOrS\'s own pages and your files only.') : yes()],
    ['Load errors as status codes', lite ? part('Other sites\' failures show your browser\'s own error page.') : yes()],
    ['Keyboard shortcuts', reservedKeys],
    ['Private windows', part('No history, tabs or closed tabs are saved. Cookies are shared with normal windows: WOrS runs inside one browser profile and can\'t split it.')],
  ];
}

function renderSettings(el) {
  const opts = [['auto', `Automatic (${unchained ? 'DuckDuckGo' : 'Marginalia, since WOrS Lite can\'t frame the big ones'})`],
    ...Object.entries(ENGINES).map(([k, e]) => [k, `${e.name}${!unchained && isBlocked(e.url) ? ' (needs Unchained; Marginalia until then)' : ''}`]),
    ['custom', 'Custom…']];
  const editions = { desktop: 'the WOrS desktop app (Electron)', 'bare-metal': 'bare metal (WOrS Unchained built in)', unchained: `a browser with WOrS Unchained ${unchained}`, lite: 'WOrS Lite, in a normal browser tab' };
  el.innerHTML = `<h1>Browser settings</h1>
    <p>Saved in <code>${esc(files.settings)}</code>${PRIVATE ? '. This is a private window: zoom changes here are not saved' : ''}.</p>
    <h2>Search and start</h2>
    <label><span>Search engine</span><select id="ssearch">${opts.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join('')}</select></label>
    <label id="scustomrow"><span>Custom search address</span><input id="scustom" style="flex:1" placeholder="https://example.com/search?q=%s"></label>
    <label><span>Home page</span><input id="shome" style="flex:1" placeholder="Blank for the new-tab page"></label>
    <label><span>When the Browser starts</span><select id="sstartup"><option value="newtab">Open the new-tab page</option><option value="restore">Reopen the tabs from last time</option></select></label>
    <label><span>Bookmarks bar</span><input type="checkbox" id="sbar"> <span>Show it (Ctrl+Shift+B)</span></label>
    <h2>Your data</h2>
    <p>All of it is in <code>${CONF}</code>: bookmarks.json, history.json, settings.json, session.json and a README.md that explains them.</p>
    <div class="toolbar" style="border:0;padding:0;background:none"><button id="sopen">Open the folder in Files</button><button id="shist" class="danger">Clear history</button><button id="sclosed" class="danger">Forget closed tabs</button><button id="szoom">Reset zoom on all sites</button></div>
    <h2>What works here</h2>
    <p>You're running ${esc(editions[edition()])}.</p>
    <div id="scaps"></div>
    <h2>Shortcuts</h2>
    <p>Ctrl+T new tab · Ctrl+W close · Ctrl+Shift+T reopen closed · Ctrl+Tab / Ctrl+Shift+Tab or Ctrl+PgDn / PgUp switch · Ctrl+Shift+PgDn / PgUp move a tab · Ctrl+1…9 go to a tab ·
    Ctrl+L, Alt+D or F6 address bar · Ctrl+F find (Enter / Shift+Enter, F3) · Ctrl+D bookmark · Ctrl+Shift+B bookmarks bar · Ctrl+H history · Ctrl+J downloads ·
    Ctrl+R or F5 reload · Esc stop · Alt+Shift+← / → back and forward (Alt+← and Alt+→ belong to the window manager) · Ctrl+= / Ctrl+- / Ctrl+0 zoom ·
    Ctrl+P print · Ctrl+S save to ~/Downloads · F11 full screen · Ctrl+N new window · Ctrl+Shift+N private window. Ctrl+click or middle-click a link opens it in a background tab.</p>`;
  const caps = el.querySelector('#scaps');
  for (const [name, [mark, why]] of capabilities()) caps.append(row(mark, name, why));
  const s = el.querySelector('#ssearch');
  s.value = settings.search in ENGINES || settings.search === 'custom' ? settings.search : 'auto';
  const custom = el.querySelector('#scustom');
  custom.value = settings.customSearch || '';
  const showCustom = () => { el.querySelector('#scustomrow').hidden = s.value !== 'custom'; };
  showCustom();
  s.onchange = () => { showCustom(); saveSettings({ search: s.value }); };
  custom.onchange = () => {
    if (custom.value && !custom.value.includes('%s')) { status('400 Bad Request: a search address needs %s where the words go.'); return; }
    saveSettings({ customSearch: custom.value.trim() });
  };
  const home = el.querySelector('#shome');
  home.value = settings.home === NEWTAB ? '' : displayUrl(settings.home);
  home.onchange = () => saveSettings({ home: home.value.trim() ? normalize(home.value) : NEWTAB });
  const st = el.querySelector('#sstartup');
  st.value = settings.startup;
  st.onchange = () => saveSettings({ startup: st.value });
  const bar = el.querySelector('#sbar');
  bar.checked = !!settings.bookmarksBar;
  bar.onchange = () => saveSettings({ bookmarksBar: bar.checked });
  el.querySelector('#sopen').onclick = () => W.run('files', { path: CONF }).catch(() => {});
  el.querySelector('#shist').onclick = async () => { if (!confirm('Clear all browsing history?')) return; pendingHistory = []; historyCache = []; await writeJson(files.history, []); status('History cleared.'); };
  el.querySelector('#sclosed').onclick = () => { closed = []; saveSession(); status('Closed tabs forgotten.'); };
  el.querySelector('#szoom').onclick = () => { saveSettings({ zoom: {} }); status('Zoom reset everywhere.'); };
}

const EXT_FILES = ['manifest.json', 'background.js', 'bridge.js', 'frame.js', 'README.md'];

function renderUnchained(el) {
  const bare = bareMetal();
  el.innerHTML = `
    <h1>${unchained ? `⛓️‍💥 Unchained (v${esc(unchained)})` : '⛓️ This Browser is chained'}</h1>
    <p>Every WOrS process is an iframe. Most big sites (Google, GitHub, Hacker News, …) send <code>X-Frame-Options</code> or
    <code>Content-Security-Policy: frame-ancestors</code>, which tells your browser never to show them inside another page.
    Without help, the WOrS Browser can only open sites that allow it, and shows a 403 for the rest.</p>
    <p><b>WOrS Unchained</b> is a small browser extension that removes those two headers, only for frames inside a tab that is running WOrS.
    With it, every site loads, the address bar follows you around inside pages, links that open new windows open new tabs, find, zoom and
    print work everywhere, and downloads land in <code>${DOWNLOADS}</code>. The bootable WOrS image and the desktop app have it built in. On the web, you install it yourself.</p>
    ${unchained ? '<p>It\'s installed and working. Go and visit <a href="#" data-go="https://news.ycombinator.com/">Hacker News</a>.</p>' : ''}
    ${bare || unchainedHost === 'electron' ? '' : `
    <h2>Install it</h2>
    <div class="toolbar" style="border:0;padding:0;background:none"><button class="primary" id="ugrab">Download wors-unchained.zip</button>
    <button id="usrc">View the source</button></div>
    <ol>
      <li><b>Chrome, Edge, Brave, Vivaldi, Opera:</b> unzip it, open <code>chrome://extensions</code>, turn on <b>Developer mode</b>,
      click <b>Load unpacked</b> and pick the unzipped folder. Then reload WOrS.</li>
      <li><b>Firefox:</b> open <code>about:debugging#/runtime/this-firefox</code>, click <b>Load Temporary Add-on…</b> and pick
      <code>manifest.json</code> from the zip. In <code>about:addons</code>, give it permission for all websites. Firefox removes
      temporary add-ons when it restarts. Then reload WOrS.</li>
    </ol>`}
    <h2>What it can and can't do</h2>
    <p>It removes the whole CSP of a framed page, not just <code>frame-ancestors</code> (extensions can drop a header but not edit one),
    and only inside WOrS tabs. Other tabs, and sites that frame WOrS, are untouched. Some sites still won't let you sign in inside a frame,
    because their login cookies are <code>SameSite</code> and a frame is a third party. That's a 401, not a bug.</p>
    <p>Browser settings list what works in this edition: <a href="#" data-go="wors:settings">wors:settings</a>.</p>`;
  const grab = el.querySelector('#ugrab');
  if (grab) {
    grab.onclick = async () => {
      try {
        const list = [];
        for (const f of EXT_FILES) {
          const r = await fetch(`${base}extension/${f}`, { cache: 'no-cache' });
          if (!r.ok) throw new HttpError(r.status, `${r.statusText} (extension/${f})`);
          list.push({ name: `wors-unchained/${f}`, blob: await r.blob() });
        }
        W.download(await W.zip(list), 'wors-unchained.zip');
        status('Downloaded wors-unchained.zip to your real computer. Unzip it and follow the steps.');
      } catch (e) { status(`Couldn't build the zip: ${e.message}`); }
    };
    el.querySelector('#usrc').onclick = () => newTab('https://github.com/Elf-Lord-Games/wors/tree/main/extension');
  }
  for (const a of el.querySelectorAll('a[data-go]')) a.onclick = (e) => { e.preventDefault(); go(cur(), a.dataset.go); };
}

/* ------------------------------------------------------------------- menus */

function bareMetal() { try { return top.document.body.classList.contains('wors-bare-metal'); } catch { return false; } }

function openReal(url) {
  if (bareMetal() && !confirm('On bare metal this opens a separate full-screen browser window, outside WOrS.\n\nPress Ctrl+W in it to come back.')) return;
  window.open(rewrite(url), '_blank', 'noopener');
}

async function install() {
  const t = cur();
  const url = rewrite(currentUrl(t));
  if (!isWeb(url) && !isOurs(url)) { alert('Only web pages can be installed as apps.'); return; }
  if (!unchained && isBlocked(url)) { alert(`${host(url)} can't be embedded, so it can't be installed as a WOrS app. Install WOrS Unchained and it can.`); return; }
  const name = await W.ask('Install this page as an app. Name:', t.title || host(url) || 'App');
  if (!name) return;
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read('/etc/kernel.css').catch(() => ''));
  const p = await W.installUrl(name, url, { bundled });
  alert(`Installed ${name} (${p}).${bundled ? '\n\nIt bundles its own copy of WOrS (2.4 GB). You are welcome.' : ''}`);
}

function savePage(t = cur()) {
  const u = currentUrl(t);
  if (isWeb(u) || isOurs(u)) download(rewrite(u), { filename: /\.[a-z0-9]{1,5}$/i.test(nameFromUrl(u)) ? '' : `${safeName(t.title || host(u))}.html` });
  else status('Only web pages can be saved.');
}

let menuEl = null;
function closePopup() { if (menuEl) { menuEl.remove(); menuEl = null; } }

/** A menu: items are [label, fn, { kbd, disabled }], 'hr', or an element. */
function popup(items, { x, y, anchor } = {}) {
  closePopup();
  const m = document.createElement('div');
  m.className = 'wors-browser-menu';
  m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === 'hr') { m.append(document.createElement('hr')); continue; }
    if (!Array.isArray(it)) { m.append(it); continue; }
    const [label, fn, o = {}] = it;
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.innerHTML = '<span></span><kbd></kbd>';
    b.firstChild.textContent = label;
    b.lastChild.textContent = o.kbd || '';
    b.disabled = !!o.disabled;
    b.onclick = () => { closePopup(); fn(); };
    m.append(b);
  }
  document.body.append(m);
  menuEl = m;
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    m.style.top = `${r.bottom + 4}px`;
    if (innerWidth > 600) { m.style.right = `${Math.max(6, innerWidth - r.right)}px`; m.style.left = 'auto'; }
  } else {
    m.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
    m.style.right = 'auto';
    m.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
  }
  setTimeout(() => document.addEventListener('mousedown', function off(e) {
    if (menuEl !== m) { document.removeEventListener('mousedown', off); return; }
    if (!m.contains(e.target)) { closePopup(); document.removeEventListener('mousedown', off); }
  }), 0);
  return m;
}

function toggleMenu() {
  if (menuEl) { closePopup(); return; }
  const t = cur();
  const z = document.createElement('div');
  z.className = 'zoomrow';
  z.innerHTML = '<span>Zoom</span><button data-z="-1" title="Zoom out (Ctrl+-)">−</button><button data-z="0" title="Reset (Ctrl+0)"></button><button data-z="1" title="Zoom in (Ctrl+=)">+</button><button data-z="f" title="Full screen (F11)">⛶</button>';
  z.querySelector('[data-z="0"]').textContent = `${Math.round(zoomOf(t) * 100)}%`;
  for (const b of z.querySelectorAll('button')) {
    b.onclick = () => {
      if (b.dataset.z === 'f') { closePopup(); toggleFull(true); return; }
      zoom(+b.dataset.z);
      z.querySelector('[data-z="0"]').textContent = `${Math.round(zoomOf(cur()) * 100)}%`;
    };
  }
  popup([
    ['➕ New tab', () => { newTab(); focusUrl(); }, { kbd: 'Ctrl+T' }],
    ['🪟 New window', () => W.run('browser', {}).catch(() => {}), { kbd: 'Ctrl+N' }],
    ['🕶️ New private window', () => W.run('browser', { private: true }).catch(() => {}), { kbd: 'Ctrl+Shift+N' }],
    ['↩️ Reopen closed tab', reopenClosed, { kbd: 'Ctrl+Shift+T', disabled: !closed.length }],
    'hr',
    ['🕘 History', () => openPage('wors:history'), { kbd: 'Ctrl+H' }],
    ['⭐ Bookmarks', () => openPage('wors:bookmarks'), { kbd: 'Ctrl+Shift+O' }],
    ['⬇️ Downloads', () => openPage('wors:downloads'), { kbd: 'Ctrl+J' }],
    'hr',
    z,
    ['🔍 Find in page', openFind, { kbd: 'Ctrl+F' }],
    ['🖨️ Print', () => printPage(), { kbd: 'Ctrl+P' }],
    ['💾 Save page to ~/Downloads', () => savePage(t), { kbd: 'Ctrl+S' }],
    'hr',
    ['↗ Open in a real tab', () => openReal(currentUrl(t) || $('url').value)],
    ['📦 Install this page as an app', () => install().catch((e) => alert(e.message))],
    'hr',
    ['⚙️ Settings', () => openPage('wors:settings')],
    [unchained ? `⛓️‍💥 Unchained (v${unchained})` : '⛓️ Get WOrS Unchained', () => openPage('wors:unchained')],
  ], { anchor: $('menu') });
}

/* ------------------------------------------------- address bar suggestions */

let sugg = [];
let suggSel = -1;

function suggestions(q) {
  const ql = q.toLowerCase();
  const out = [];
  const first = looksLikeUrl(q) ? { kind: 'go', url: normalize(q), title: displayUrl(normalize(q)) || q, sub: 'Go to' }
    : { kind: 'search', url: searchUrl(q), title: q, sub: `Search ${engine().name}` };
  out.push(first);
  const seen = new Set([first.url]);
  const scored = [];
  const score = (url, title, bonus) => {
    const h = host(url);
    const u = url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
    const tl = (title || '').toLowerCase();
    let s = 0;
    if (h.startsWith(ql) || u.startsWith(ql)) s += 10;
    else if (u.includes(ql)) s += 4;
    if (tl.startsWith(ql)) s += 6; else if (tl.split(/\W+/).some((w) => w.startsWith(ql))) s += 4; else if (tl.includes(ql)) s += 2;
    return s ? s + bonus : 0;
  };
  for (const b of allBookmarks()) {
    if (b.url.startsWith('wors:store')) continue;
    const s = score(b.url, b.title, 3);
    if (s) scored.push({ kind: 'bookmark', url: b.url, title: b.title || displayUrl(b.url), sub: displayUrl(b.url), s });
  }
  for (const p of places()) {
    const s = score(p.url, p.title, Math.min(5, p.n) + (Date.now() - p.t < 864e5 ? 2 : 0));
    if (s) scored.push({ kind: 'history', url: p.url, title: p.title || displayUrl(p.url), sub: displayUrl(p.url), s });
  }
  scored.sort((a, b) => b.s - a.s);
  for (const x of scored) {
    if (seen.has(x.url) || out.length >= 8) continue;
    seen.add(x.url);
    out.push(x);
  }
  return out;
}

function showSuggestions() {
  const q = $('url').value.trim();
  const box = $('suggest');
  sugg = q ? suggestions(q) : [];
  suggSel = -1;
  box.textContent = '';
  box.hidden = !sugg.length;
  $('url').setAttribute('aria-expanded', sugg.length ? 'true' : 'false');
  const icons = { go: '→', search: '🔎', bookmark: '⭐', history: '🕘' };
  sugg.forEach((s, i) => {
    const d = document.createElement('div');
    d.setAttribute('role', 'option');
    d.dataset.kind = s.kind;
    d.innerHTML = '<span></span><b></b><small></small>';
    d.children[0].textContent = icons[s.kind];
    d.children[1].textContent = s.title;
    d.children[2].textContent = s.kind === 'search' || s.kind === 'go' ? `  ${s.sub}` : `  ${s.sub}`;
    d.onmousedown = (e) => { e.preventDefault(); pick(i, e); };
    box.append(d);
  });
}
function hideSuggestions() { $('suggest').hidden = true; sugg = []; suggSel = -1; $('url').setAttribute('aria-expanded', 'false'); }
function markSuggestion() {
  [...$('suggest').children].forEach((d, i) => d.classList.toggle('sel', i === suggSel));
}
function pick(i, e = {}) {
  const s = sugg[i];
  hideSuggestions();
  if (!s) return;
  $('url').blur();
  if (e.ctrlKey || e.metaKey || e.button === 1 || e.altKey) newTab(s.url); else go(cur(), s.url);
}

/* --------------------------------------------------------------- controls */

$('url').addEventListener('input', showSuggestions);
$('url').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sugg.length) return;
    e.preventDefault();
    // -1 is the address bar itself, as typed.
    const n = sugg.length + 1;
    suggSel = ((suggSel + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n) % n) - 1;
    markSuggestion();
  } else if (e.key === 'Enter') {
    if (suggSel >= 0) { pick(suggSel, e); return; }
    const v = $('url').value;
    hideSuggestions();
    if (e.altKey) newTab(v); else go(cur(), v);
    $('url').blur();
  } else if (e.key === 'Escape') {
    if (!$('suggest').hidden) { hideSuggestions(); return; }
    $('url').value = displayUrl(currentUrl());
    $('url').blur();
  }
});
$('url').addEventListener('focus', () => $('url').select());
$('url').addEventListener('blur', () => setTimeout(hideSuggestions, 150));
$('back').onclick = () => back();
$('fwd').onclick = () => forward();
$('reload').onclick = () => (cur() && cur().loading ? stop() : reload());
$('home').onclick = () => go(cur(), settings.home || NEWTAB);
$('newtab').onclick = () => { newTab(); focusUrl(); };
$('dl').onclick = () => openPage('wors:downloads');
$('menu').onclick = () => toggleMenu();
$('star').onclick = () => toggleBookmark();
$('zoom').onclick = () => zoom(0);
$('chain').onclick = () => openPage('wors:unchained');
$('findq').addEventListener('input', () => runFind(false, true));
$('findq').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); runFind(e.shiftKey); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
$('findnext').onclick = () => runFind(false);
$('findprev').onclick = () => runFind(true);
$('findclose').onclick = () => closeFind();
$('tabs').addEventListener('dblclick', (e) => { if (e.target === $('tabs')) newTab(); });
$('tabs').addEventListener('auxclick', (e) => { if (e.target === $('tabs') && e.button === 1) newTab(); });
document.addEventListener('keydown', (e) => {
  if (shortcut(e)) { e.preventDefault(); return; }
  if (e.key === 'Escape') {
    if (menuEl) closePopup();
    else if (findOpen()) closeFind();
    else if (document.body.classList.contains('wors-browser-full')) toggleFull(false);
    else if (cur() && cur().loading && document.activeElement !== $('url')) stop();
  }
});
// The mouse's back and forward buttons.
document.addEventListener('mouseup', (e) => { if (e.button === 3) back(); else if (e.button === 4) forward(); });

W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  if (m.path === files.bookmarks) {
    readJson(files.bookmarks, null).then((b) => { if (Array.isArray(b)) { bookmarks = b; renderBookmarks(); } });
  } else if (m.path === files.settings && !PRIVATE) {
    readJson(files.settings, null).then((s) => { if (s && typeof s === 'object') { settings = { ...DEFAULTS, ...s, zoom: s.zoom || {} }; applySettings(); } });
  }
});

/* ------------------------------------------------------------------- boot */

/** Is WOrS Unchained here? Its bridge script answers a hello in our own window. */
function detectUnchained() {
  return new Promise((resolve) => {
    const done = (v) => { window.removeEventListener('message', h); clearTimeout(timer); resolve(v); };
    const h = (e) => {
      if (e.source === window && e.data && e.data.from === 'unchained' && e.data.worsUnchained === 'hello') {
        unchainedHost = String(e.data.host || '');
        done(e.data.ok ? e.data.version || '?' : null);
      }
    };
    window.addEventListener('message', h);
    const timer = setTimeout(() => done(null), document.documentElement.dataset.worsUnchained ? 3000 : 600);
    window.postMessage({ worsUnchained: 'hello' }, location.origin);
  });
}

let booting = true;
(async () => {
  const [ext, kernel, saved, savedSettings, session] = await Promise.all([
    detectUnchained(),
    fs.read('/etc/kernel.css').catch(() => ''),
    readJson(files.bookmarks, null),
    readJson(files.settings, null),
    readJson(files.session, null),
    loadHistory().catch(() => []),
  ]);
  unchained = ext;
  const m = kernel.match(/--browser-search:\s*["']([^"']+)["']/);
  if (m && m[1].includes('%s')) kernelSearch = m[1];
  if (Array.isArray(saved)) bookmarks = saved;
  if (savedSettings && typeof savedSettings === 'object') settings = { ...DEFAULTS, ...savedSettings, zoom: savedSettings.zoom || {} };
  if (session && Array.isArray(session.closed) && !PRIVATE) closed = session.closed.filter((c) => c && Array.isArray(c.hist) && c.hist.length).slice(0, 25);
  document.body.classList.toggle('wors-browser-unchained', !!unchained);
  document.body.classList.toggle('wors-browser-private', PRIVATE);
  document.body.dataset.edition = edition();
  $('chain').textContent = unchained ? '⛓️‍💥' : '⛓️';
  $('chain').title = unchained ? `WOrS Unchained ${unchained}: every site loads here` : 'Chained: big sites refuse to load in frames. Click to fix that.';
  $('bookmarks').hidden = !settings.bookmarksBar;
  renderBookmarks();
  const urls = Array.isArray(W.args.urls) ? W.args.urls : W.args.url ? [W.args.url] : null;
  if (urls) urls.forEach((u, i) => newTab(u, { activate: i === 0, append: true }));
  else if (!PRIVATE && settings.startup === 'restore' && session && Array.isArray(session.tabs) && session.tabs.length) {
    session.tabs.forEach((s, i) => newTab(null, { hist: s.hist, pos: s.pos, activate: i === (session.active || 0), append: true }));
  } else newTab(NEWTAB);
  booting = false;
  saveSession();
  if (!(await fs.exists(files.readme).catch(() => true))) fs.write(files.readme, README, { parents: true }).catch(() => {});
})();
