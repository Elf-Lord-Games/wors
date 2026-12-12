/*
 * The WOrS Browser: a web browser that is a web app running in a web OS
 * running in a web browser. Pages are iframes.
 *
 * Chained (the default): sites that forbid being framed (X-Frame-Options,
 * CSP frame-ancestors) can't load, so they get a 403 page with a button to
 * open them in a real tab, searches go to an engine that allows framing, and
 * YouTube goes through the embeddable player.
 *
 * Unchained (with the WOrS Unchained extension, in extension/, which the
 * bootable image always has): every site loads, the address bar follows you
 * inside the page, new-window links become tabs, and downloads land in
 * ~/Downloads.
 *
 * Tabs, history and bookmarks live in /home/user/.config/browser/, because
 * where else would they live.
 */

import W, { base, fs, esc, fmtBytes } from '../../os/sdk.js';

W.applyTheme('browser');
const $ = (id) => document.getElementById(id);
const HOME = base + 'os/home.html';
const CONF = '/home/user/.config/browser';
const DOWNLOADS = '/home/user/Downloads';
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock allow-storage-access-by-user-activation';
const ALLOW = 'clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; web-share';

let unchained = null; // the extension's version, when it's here
let searchTemplate = null; // from /etc/kernel.css, if set
const SEARCH_CHAINED = 'https://search.marginalia.nu/search?query=%s';
const SEARCH_UNCHAINED = 'https://duckduckgo.com/?q=%s';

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
const search = () => searchTemplate || (unchained ? SEARCH_UNCHAINED : SEARCH_CHAINED);
const searchUrl = (q) => search().replace('%s', encodeURIComponent(q));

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
  if (h === 'duckduckgo.com' && url.searchParams.get('q')) return searchUrl(url.searchParams.get('q'));
  if (h === 'en.m.wikipedia.org') return u.replace('en.m.wikipedia.org', 'en.wikipedia.org');
  return u;
}

function normalize(u) {
  u = (u || '').trim();
  if (!u) return HOME;
  if (/^wors:/i.test(u)) return u.toLowerCase();
  if (u.startsWith('/') || u.startsWith('~')) return W.fs.url(u);
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(u) || /^localhost(:\d+)?(\/|$)/.test(u)) return (u.startsWith('localhost') ? 'http://' : 'https://') + u;
  return searchUrl(u);
}

/* ------------------------------------------------------------- settings */

const files = {
  bookmarks: `${CONF}/bookmarks.json`,
  history: `${CONF}/history.json`,
};

async function readJson(p, fallback) { try { return JSON.parse(await fs.read(p)); } catch { return fallback; } }
async function writeJson(p, data) { await fs.write(p, JSON.stringify(data, null, 2), { parents: true }); }

/* -------------------------------------------------------------- bookmarks */

let bookmarks = null; // null: never saved, so show the defaults

function defaultBookmarks() {
  const list = [
    { title: '🏠 Home', url: HOME },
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
const bookmarked = (url) => allBookmarks().find((b) => b.url === url);

async function saveBookmarks(list) {
  bookmarks = list;
  renderBookmarks();
  try { await writeJson(files.bookmarks, list); } catch (e) { status(`${e.status || 500}: couldn't save bookmarks (${e.message})`); }
}

function renderBookmarks() {
  const bar = $('bookmarks');
  bar.textContent = '';
  for (const b of allBookmarks()) {
    const el = document.createElement('button');
    el.textContent = b.title || host(b.url) || b.url;
    el.title = `${b.url}\nRight-click to remove`;
    el.onclick = (e) => (e.ctrlKey || e.metaKey ? newTab(b.url, { activate: false }) : go(cur(), b.url));
    el.onauxclick = (e) => { if (e.button === 1) newTab(b.url, { activate: false }); };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      if (confirm(`Remove the bookmark "${b.title}"?`)) saveBookmarks(allBookmarks().filter((x) => x !== b));
    };
    bar.append(el);
  }
  updateStar();
}

/* ---------------------------------------------------------------- history */

let historyCache = null;
let pendingHistory = [];
let historyTimer = 0;

function recordHistory(url, title) {
  if (!url || url.startsWith('wors:') || url === 'about:blank' || url.includes('/os/blocked.html')) return;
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
    if (unchained) {
      const r = await extFetch({ url, jobId }, (p) => { d.got = p.got; d.size = p.size || d.size; refreshDownloads(); });
      if (r.status >= 400) throw new HttpError(r.status, r.statusText || '');
      blob = r.blob;
      if (r.filename) d.name = r.filename;
    } else {
      let res;
      try { res = await fetch(url); } catch {
        throw new HttpError(451, 'Unavailable For Legal Reasons: that server didn\'t send CORS headers, so your browser won\'t hand the bytes to WOrS. WOrS Unchained can.');
      }
      if (!res.ok) throw new HttpError(res.status, res.statusText);
      const cd = (res.headers.get('content-disposition') || '').match(/filename\s*=\s*"?([^";]+)"?/i);
      if (cd) d.name = cd[1];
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
const cur = () => active;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

function newTab(url = HOME, { activate = true, append = false } = {}) {
  const t = {
    id: ++tabSeq, hist: [], pos: -1, title: 'New tab', icon: '', loading: false, expect: false,
    page: null, error: null, token: token(), frame: null, el: null, pageEl: null,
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
  t.el.innerHTML = '<span class="wors-browser-tab-icon"></span><span class="wors-browser-tab-title"></span><button class="wors-browser-tab-close" title="Close tab">×</button>';
  t.el.addEventListener('mousedown', (e) => { if (e.button === 0) activateTab(t); });
  t.el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(t); });
  t.el.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); closeTab(t); });
  // New tabs go at the end; tabs opened in the background from a page go
  // right after it, like every other browser.
  const at = activate || append || !active ? tabs.length : tabs.indexOf(active) + 1;
  $('tabs').insertBefore(t.el, tabs[at] ? tabs[at].el : $('newtab'));
  tabs.splice(at, 0, t);
  if (activate || !active) activateTab(t);
  go(t, url);
  return t;
}

function closeTab(t) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  tabs.splice(i, 1);
  t.frame.remove();
  t.pageEl.remove();
  t.el.remove();
  if (!tabs.length) { W.exit().then(() => { if (!W.pid) newTab(); }); return; }
  if (active === t) activateTab(tabs[Math.min(i, tabs.length - 1)]);
}

function activateTab(t) {
  active = t;
  for (const x of tabs) {
    x.el.classList.toggle('active', x === t);
    x.el.setAttribute('aria-selected', x === t ? 'true' : 'false');
    x.frame.hidden = x !== t || !!x.page;
    x.pageEl.hidden = x !== t || !x.page;
  }
  t.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (t.page) renderPage(t);
  updateChrome();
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
}

function currentUrl(t = cur()) { return t && t.hist[t.pos] ? t.hist[t.pos].url : ''; }

function updateChrome() {
  const t = cur();
  if (!t) return;
  renderTab(t);
  if (document.activeElement !== $('url')) $('url').value = t.page ? t.page : currentUrl(t);
  $('back').disabled = t.pos <= 0;
  $('fwd').disabled = t.pos >= t.hist.length - 1;
  updateStar();
  W.setTitle(`Browser: ${(t.title || host(currentUrl(t)) || 'New tab').slice(0, 50)}`).catch(() => {});
}

function updateStar() {
  const on = !!bookmarked(currentUrl());
  $('star').textContent = on ? '★' : '☆';
  $('star').classList.toggle('on', on);
  $('star').title = on ? 'Remove bookmark' : 'Bookmark this page';
}

const status = (s) => { $('status').textContent = s; };

/* ------------------------------------------------------------- navigation */

function go(t, input, push = true) {
  if (!t) return;
  const url = normalize(input);
  if (url === 'wors:store') { W.run('store').catch(() => {}); return; }
  if (push) { t.hist.splice(t.pos + 1); t.hist.push({ url, title: '' }); t.pos = t.hist.length - 1; }
  load(t);
}

function load(t) {
  const url = currentUrl(t);
  t.error = null;
  if (url.startsWith('wors:')) {
    if (t === cur()) status('');
    t.page = url;
    t.title = pageTitle(url);
    t.loading = false;
    if (t === cur()) { activateTab(t); }
    renderTab(t);
    return;
  }
  t.page = null;
  const target = rewrite(url);
  let src = target;
  status('');
  if (target !== url) status(`Rewrote to ${target} (the embeddable version).`);
  if (!unchained && isBlocked(target)) {
    src = `${base}os/blocked.html?url=${encodeURIComponent(target)}&m=${W.machine}&unchain=1`;
    status(`${host(target)} sends X-Frame-Options, so it can't run inside WOrS. WOrS Unchained fixes that; ☰ > Open in a real tab works too.`);
  }
  if (!unchained) recordHistory(target, ''); // unchained, the page reports in itself
  t.expect = true;
  t.loading = true;
  t.title = host(target) || target;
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

function back(t = cur()) { if (t && t.pos > 0) { t.pos--; load(t); } }
function forward(t = cur()) { if (t && t.pos < t.hist.length - 1) { t.pos++; load(t); } }
function reload(t = cur()) {
  if (!t) return;
  if (t.adopted && !t.page && !t.error) { t.loading = true; renderTab(t); t.frame.contentWindow.postMessage({ worsUnchained: 'reload', token: t.token }, '*'); } else load(t);
}

/** The page in a tab told us where it is now (same-origin, or via the extension). */
function onReport(t, { url, title, icon }) {
  if (!url || url === 'about:blank') return;
  const entry = t.hist[t.pos];
  if (t.expect || !entry) {
    // The navigation we started arrived, maybe after redirects.
    t.expect = false;
    if (entry) entry.url = url; else { t.hist.push({ url, title: '' }); t.pos = t.hist.length - 1; }
  } else if (entry.url !== url) {
    // The page navigated by itself: a link, a form, a single-page app.
    t.hist.splice(t.pos + 1);
    t.hist.push({ url, title: '' });
    t.pos = t.hist.length - 1;
  }
  t.hist[t.pos].title = title || '';
  t.title = title || host(url) || url;
  if (icon !== undefined) t.icon = icon;
  t.page = null;
  recordHistory(url, title);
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
    } else if (href.includes('/os/blocked.html')) {
      t.expect = false;
      t.icon = '⛔';
      t.title = `403: ${host(currentUrl(t))}`;
    }
  } catch { /* cross-origin */ }
  t.adopted = false;
  if (!same && unchained) {
    // Ask the extension's script in the page to report in. It swallows this
    // message, so the page never learns the token and can't fake reports.
    t.frame.contentWindow.postMessage({ worsUnchained: 'adopt', token: t.token }, '*');
  }
  if (t === cur()) updateChrome(); else renderTab(t);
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
      onReport(t, { url: String(m.url || ''), title: String(m.title || ''), icon: String(m.icon || '') });
      break;
    case 'open-tab':
      if (isWeb(m.url)) newTab(m.url, { activate: !m.background });
      break;
    case 'download':
      if (typeof m.jobId === 'string') download(String(m.url || ''), { jobId: m.jobId, filename: String(m.filename || '') });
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

function onKey(m) {
  const t = cur();
  if (m.ctrlKey && m.code === 'KeyL') { $('url').focus(); return; }
  if (m.key === 'F5') { reload(t); return; }
  const name = W.hotkeyName(m);
  if (!name) return;
  try { if (window.parent.wors && window.parent.wors.hotkey) window.parent.wors.hotkey(name, W.pid); } catch { /* not under the WOrS window manager */ }
}

/* ------------------------------------------------------- internal pages */

const PAGES = {
  'wors:history': ['History', '🕘'],
  'wors:bookmarks': ['Bookmarks', '⭐'],
  'wors:downloads': ['Downloads', '⬇️'],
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
  if (onOpen) a.onclick = (e) => onOpen(e);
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
  if (t) activateTab(t); else newTab(p);
}

const openFromPage = (url) => (e) => (e.ctrlKey || e.metaKey || e.button === 1 ? newTab(url, { activate: false }) : go(cur(), url));

async function renderPage(t) {
  const el = t.pageEl;
  const p = t.page;
  el.className = 'wors-browser-page';
  if (p === 'wors:history') {
    el.innerHTML = '<h1>History</h1><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="hq" placeholder="Search history" style="flex:1"><button id="hclear" class="danger">Clear history</button></div><div id="hlist"></div>';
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
        out.append(row('', h.title || h.url, `${new Date(h.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}  ${host(h.url) || h.url}`, openFromPage(h.url)));
      }
      if (!n) out.append(Object.assign(document.createElement('p'), { textContent: q ? '404: nothing in your history matches that.' : '204 No Content. You haven\'t been anywhere yet.' }));
    };
    el.querySelector('#hq').oninput = draw;
    el.querySelector('#hclear').onclick = async () => {
      if (!confirm('Clear all browsing history?')) return;
      pendingHistory = [];
      await writeJson(files.history, []);
      renderPage(t);
    };
    draw();
  } else if (p === 'wors:bookmarks') {
    el.innerHTML = `<h1>Bookmarks</h1><p>Saved in <code>${esc(files.bookmarks)}</code>. They're also the bar under the address bar.</p><div id="blist"></div>`;
    const out = el.querySelector('#blist');
    const list = allBookmarks();
    list.forEach((b, i) => {
      out.append(row('', b.title || b.url, b.url, openFromPage(b.url), [
        ['↑', () => { if (i > 0) { const l = list.slice(); [l[i - 1], l[i]] = [l[i], l[i - 1]]; saveBookmarks(l).then(() => renderPage(t)); } }],
        ['Rename', async () => { const n = await W.ask('Bookmark name:', b.title); if (n != null) saveBookmarks(list.map((x) => (x === b ? { ...x, title: n } : x))).then(() => renderPage(t)); }],
        ['Remove', () => saveBookmarks(list.filter((x) => x !== b)).then(() => renderPage(t)), 'danger'],
      ]));
    });
    if (!list.length) out.append(Object.assign(document.createElement('p'), { textContent: '204 No Content. Press ☆ on a page to bookmark it.' }));
  } else if (p === 'wors:downloads') {
    el.innerHTML = `<h1>Downloads</h1><p>Downloads go to <code>${DOWNLOADS}</code>, in the WOrS filesystem.${unchained ? '' : ' Without WOrS Unchained, only sites that send CORS headers can be downloaded.'}</p><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="durl" placeholder="Download a URL…" style="flex:1"><button id="dgo" class="primary">Download</button><button id="dfiles">Open in Files</button></div><div id="dlist"></div>`;
    const out = el.querySelector('#dlist');
    el.querySelector('#dgo').onclick = () => { const u = normalize(el.querySelector('#durl').value); if (isWeb(u) || u.startsWith('data:')) download(u); };
    el.querySelector('#durl').onkeydown = (e) => { if (e.key === 'Enter') el.querySelector('#dgo').click(); };
    el.querySelector('#dfiles').onclick = () => W.run('files', { path: DOWNLOADS }).catch(() => {});
    for (const d of downloads) {
      const r = row(d.state === 'done' ? '📄' : d.state === 'failed' ? '⚠️' : '⏬', d.path ? d.path.split('/').pop() : d.name,
        d.state === 'failed' ? d.error : d.state === 'done' ? `${fmtBytes(d.size)}  ${host(d.url)}` : `${fmtBytes(d.got)}${d.size ? ' of ' + fmtBytes(d.size) : ''}`,
        d.path ? () => W.open(d.path).catch((e) => status(e.message)) : null,
        d.state === 'failed' ? [['Retry', () => download(d.url)]] : []);
      if (d.state === 'downloading' && d.size) {
        const bar = document.createElement('div');
        bar.className = 'wors-browser-bar';
        bar.innerHTML = `<div style="width:${Math.min(100, (100 * d.got) / d.size).toFixed(1)}%"></div>`;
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
    if (!downloads.length && !older.length) out.append(Object.assign(document.createElement('p'), { textContent: '204 No Content.' }));
  } else if (p === 'wors:unchained') {
    renderUnchained(el);
  } else if (p === 'wors:error' && t.error) {
    const [code, text, why] = statusFor(t.error.error);
    el.className = 'wors-browser-page wors-browser-error';
    el.innerHTML = `<div class="code">${code}</div><h1>${esc(text)}</h1><p>${esc(why)}</p><p class="why">${esc(t.error.url)}<br>${esc(t.error.error)}</p><div class="row"><button class="primary" id="eretry">Try again</button></div>`;
    el.querySelector('#eretry').onclick = () => load(t);
  } else {
    el.innerHTML = `<div class="wors-browser-error" style="height:100%"><div class="code" style="font:700 64px/1 var(--wors-mono);color:var(--wors-danger)">404</div><h1>${esc(p)}: no such page</h1><p>Try wors:history, wors:bookmarks, wors:downloads or wors:unchained.</p></div>`;
  }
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
    With it, every site loads, the address bar follows you around inside pages, links that open new windows open new tabs, and downloads
    land in <code>${DOWNLOADS}</code>. The bootable WOrS image ships with it. On the web, you install it yourself.</p>
    ${unchained ? '<p>It\'s installed and working. Go and visit <a href="#" data-go="https://news.ycombinator.com/">Hacker News</a>.</p>' : ''}
    ${bare ? '' : `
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
    because their login cookies are <code>SameSite</code> and a frame is a third party. That's a 401, not a bug.</p>`;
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

/* ------------------------------------------------------------------- menu */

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

function toggleMenu() {
  const old = document.querySelector('.wors-browser-menu');
  if (old) { old.remove(); return; }
  const m = document.createElement('div');
  m.className = 'wors-browser-menu';
  const item = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { m.remove(); fn(); }; m.append(b); };
  const t = cur();
  item('➕ New tab', () => newTab());
  item('🕘 History', () => openPage('wors:history'));
  item('⭐ Bookmarks', () => openPage('wors:bookmarks'));
  item('⬇️ Downloads', () => openPage('wors:downloads'));
  m.append(document.createElement('hr'));
  item('💾 Save this page to ~/Downloads', () => { const u = currentUrl(t); if (isWeb(u) || isOurs(u)) download(u); });
  item('↗ Open in a real tab', () => openReal(currentUrl(t) || $('url').value));
  item('📦 Install this page as an app', () => install().catch((e) => alert(e.message)));
  m.append(document.createElement('hr'));
  item(unchained ? `⛓️‍💥 Unchained (v${unchained})` : '⛓️ Get WOrS Unchained', () => openPage('wors:unchained'));
  document.body.append(m);
  const r = $('menu').getBoundingClientRect();
  m.style.top = `${r.bottom + 4}px`;
  setTimeout(() => document.addEventListener('mousedown', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
}

/* --------------------------------------------------------------- controls */

$('url').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const v = $('url').value;
    if (e.altKey) newTab(v); else go(cur(), v);
    $('url').blur();
  } else if (e.key === 'Escape') { $('url').value = currentUrl(); $('url').blur(); }
});
$('url').addEventListener('focus', () => $('url').select());
$('back').onclick = () => back();
$('fwd').onclick = () => forward();
$('reload').onclick = () => reload();
$('home').onclick = () => go(cur(), HOME);
$('newtab').onclick = () => { newTab(); $('url').focus(); };
$('dl').onclick = () => openPage('wors:downloads');
$('menu').onclick = () => toggleMenu();
$('star').onclick = () => {
  const url = currentUrl();
  if (!url) return;
  const b = bookmarked(url);
  if (b) saveBookmarks(allBookmarks().filter((x) => x !== b));
  else saveBookmarks([...allBookmarks(), { title: cur().title || host(url) || url, url }]);
};
$('chain').onclick = () => openPage('wors:unchained');
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && e.code === 'KeyL') { e.preventDefault(); $('url').focus(); } else if (e.key === 'F5') { e.preventDefault(); reload(); } else if (e.altKey && e.code === 'ArrowLeft' && e.shiftKey) { back(); } else if (e.altKey && e.code === 'ArrowRight' && e.shiftKey) { forward(); }
});

W.on((m) => {
  if (m.type === 'fs-change' && m.machine === W.machine && m.path === files.bookmarks) {
    readJson(files.bookmarks, null).then((b) => { if (Array.isArray(b)) { bookmarks = b; renderBookmarks(); } });
  }
});

/* ------------------------------------------------------------------- boot */

/** Is WOrS Unchained here? Its bridge script answers a hello in our own window. */
function detectUnchained() {
  return new Promise((resolve) => {
    const done = (v) => { window.removeEventListener('message', h); clearTimeout(timer); resolve(v); };
    const h = (e) => {
      if (e.source === window && e.data && e.data.from === 'unchained' && e.data.worsUnchained === 'hello') done(e.data.ok ? e.data.version || '?' : null);
    };
    window.addEventListener('message', h);
    const timer = setTimeout(() => done(null), document.documentElement.dataset.worsUnchained ? 3000 : 600);
    window.postMessage({ worsUnchained: 'hello' }, location.origin);
  });
}

(async () => {
  const [ext, kernel, saved] = await Promise.all([
    detectUnchained(),
    fs.read('/etc/kernel.css').catch(() => ''),
    readJson(files.bookmarks, null),
  ]);
  unchained = ext;
  const m = kernel.match(/--browser-search:\s*["']([^"']+)["']/);
  if (m && m[1].includes('%s')) searchTemplate = m[1];
  if (Array.isArray(saved)) bookmarks = saved;
  document.body.classList.toggle('wors-browser-unchained', !!unchained);
  $('chain').textContent = unchained ? '⛓️‍💥' : '⛓️';
  $('chain').title = unchained ? `WOrS Unchained ${unchained}: every site loads here` : 'Chained: big sites refuse to load in frames. Click to fix that.';
  renderBookmarks();
  const urls = Array.isArray(W.args.urls) ? W.args.urls : [W.args.url || HOME];
  urls.forEach((u, i) => newTab(u, { activate: i === 0, append: true }));
})();
