/*
 * Runs in every frame of the WOrS window, in an isolated world, before the
 * page's own scripts. It speaks the WOrS Unchained protocol (see the extension
 * in PR #3: extension/bridge.js and extension/frame.js), so the Browser can't
 * tell Electron from the extension, and needs no Electron-specific code:
 *
 *   In WOrS frames (the OS and its apps), the bridge:
 *     page -> bridge  { worsUnchained: 'hello' }            is it unchained?
 *     page -> bridge  { worsUnchained: 'fetch', id, url }   fetch past CORS, no cookies
 *     page -> bridge  { worsUnchained: 'fetch', id, jobId } fetch a download the user clicked
 *     bridge -> page  the same names, with from: 'unchained'; also 'nav-error'
 *
 *   In every framed page, asleep until the Browser adopts it with a token:
 *     reports url/title/icon ('page'), new-window links ('open-tab'), WOrS
 *     hotkeys ('key') and caught downloads ('download') to its parent.
 *
 * The main process does the privileged half (main.js, "Unchained").
 */
const { ipcRenderer } = require('electron');

const { origin: WORS, version: VERSION } = ipcRenderer.sendSync('wors:hello');
const isTop = window === window.top;

/* ------------------------------------------------------------- the bridge */

if (location.origin === WORS) {
  const registered = ipcRenderer.invoke('wors:register').catch(() => ({ ok: false }));
  const mark = () => { try { document.documentElement.dataset.worsUnchained = VERSION; } catch { /* no document yet */ } };
  if (document.documentElement) mark(); else document.addEventListener('readystatechange', mark, { once: true });

  const reply = (m) => window.postMessage({ ...m, from: 'unchained' }, location.origin);
  const fetches = new Map();

  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || typeof m.worsUnchained !== 'string' || m.from === 'unchained') return;
    if (m.worsUnchained === 'hello') {
      const r = (await registered) || {};
      reply({ worsUnchained: 'hello', ok: !!r.ok, why: r.why || '', version: VERSION, host: 'electron' });
    } else if (m.worsUnchained === 'fetch') {
      fetches.set(m.id, { parts: [], got: 0, head: {} });
      ipcRenderer.send('wors:fetch', { id: m.id, url: m.url, jobId: m.jobId });
    }
  });

  ipcRenderer.on('wors:fetch-event', (_e, r) => {
    const f = fetches.get(r.id);
    if (!f) return;
    const id = r.id;
    if (r.head) {
      f.head = r.head;
      reply({ worsUnchained: 'fetch-head', id, ...r.head });
    } else if (r.chunk) {
      f.parts.push(r.chunk);
      f.got += r.chunk.byteLength;
      reply({ worsUnchained: 'fetch-progress', id, got: f.got, size: f.head.size || 0 });
    } else if (r.done) {
      fetches.delete(id);
      reply({ worsUnchained: 'fetch-done', id, ...f.head, blob: new Blob(f.parts, { type: f.head.type || 'application/octet-stream' }) });
    } else if (r.error) {
      fetches.delete(id);
      reply({ worsUnchained: 'fetch-error', id, status: r.status, statusText: r.statusText });
    }
  });

  ipcRenderer.on('wors:nav-error', (_e, m) => reply({ worsUnchained: 'nav-error', url: m.url, error: m.error }));
}

/* ---------------------------------------------------------- framed pages */

// Not in Chromium's own error pages: the Browser shows a status code for those.
if (!isTop && /^https?:$/.test(location.protocol)) {
  let parentOrigin = null;
  let token = null;
  let last = '';
  let lastUrl = '';

  const send = (m) => { try { window.parent.postMessage({ ...m, token }, parentOrigin); } catch { /* parent went away */ } };

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window.parent || e.origin !== WORS || !m || typeof m !== 'object' || typeof m.worsUnchained !== 'string') return;
    e.stopImmediatePropagation(); // the page never sees the token
    if (m.worsUnchained === 'adopt' && typeof m.token === 'string') adopt(e.origin, m.token);
    else if (parentOrigin === e.origin && m.token === token) command(m);
  }, true);

  async function adopt(origin, t) {
    const r = await ipcRenderer.invoke('wors:adopt', location.href).catch(() => null);
    if (!r || !r.ok) return;
    const first = !parentOrigin;
    parentOrigin = origin;
    token = t;
    last = '';
    report();
    if (first) start();
  }

  function icon() {
    const l = document.querySelector('link[rel~="icon" i], link[rel="shortcut icon" i], link[rel="apple-touch-icon" i]');
    try { return l && l.href ? new URL(l.getAttribute('href'), location.href).href : new URL('/favicon.ico', location.href).href; } catch { return ''; }
  }

  function report() {
    if (!parentOrigin) return;
    const page = { url: location.href, title: document.title || '', icon: icon() };
    const key = JSON.stringify(page);
    if (key === last) return;
    last = key;
    send({ worsUnchained: 'page', ...page, caps: CAPS });
    if (page.url !== lastUrl) {
      lastUrl = page.url;
      ipcRenderer.invoke('wors:page', page.url).catch(() => {});
    }
  }

  /* What the Browser can ask this page to do, besides reload. It checks this
     list, so an older copy of this script degrades to "not available". */
  const CAPS = ['find', 'zoom', 'print'];
  let lastDownload = null; // { url, name, t }: the last download link clicked

  /** Keys that are always the WOrS Browser's or the window manager's: a page never gets them. */
  function isReservedKey(e) {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    return (e.altKey && !e.ctrlKey && !e.metaKey && /^(KeyQ|Backquote|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|KeyT|KeyE|KeyA)$/.test(e.code))
      || (e.ctrlKey && !e.altKey && e.code === 'Space')
      || (mod && !e.shiftKey && /^(KeyT|KeyW|KeyN|KeyL|Tab|PageUp|PageDown|Digit[1-9])$/.test(e.code))
      || (mod && e.shiftKey && /^(KeyT|KeyN|Tab|PageUp|PageDown)$/.test(e.code));
  }
  /** Keys the Browser handles when the page doesn't. */
  function isBrowserKey(e) {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    return (e.altKey && !e.ctrlKey && !e.metaKey && /^(KeyD|Home)$/.test(e.code))
      || (e.altKey && e.shiftKey && !e.ctrlKey && /^Arrow(Left|Right)$/.test(e.code))
      || (mod && !e.shiftKey && /^(KeyF|KeyG|KeyD|KeyH|KeyJ|KeyR|KeyP|KeyS|Digit0|Equal|Minus|NumpadAdd|NumpadSubtract|Numpad0)$/.test(e.code))
      || (mod && e.shiftKey && /^(KeyB|KeyO|KeyG|Equal|Delete)$/.test(e.code))
      || (/^(F3|F5|F6|F11)$/.test(e.key) && !e.altKey && !e.ctrlKey);
  }

  /* Find in page: window.find() selects and scrolls to each match. */
  let findAt = 0;
  function find(q, backwards, fresh) {
    const sel = window.getSelection();
    if (!q) { if (sel) sel.removeAllRanges(); return { count: 0, index: 0 }; }
    const text = String(document.body ? document.body.innerText : '').toLowerCase();
    const needle = String(q).toLowerCase();
    let count = 0;
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) count++;
    if (!count) { if (sel) sel.removeAllRanges(); findAt = 0; return { count: 0, index: 0 }; }
    if (fresh) { if (sel) sel.removeAllRanges(); findAt = 0; }
    window.find(String(q), false, !!backwards, true, false, false, false);
    findAt = backwards ? (findAt <= 1 ? count : findAt - 1) : (findAt >= count ? 1 : findAt + 1);
    return { count, index: findAt };
  }

  function command(m) {
    if (m.worsUnchained === 'reload') location.reload();
    else if (m.worsUnchained === 'find') send({ worsUnchained: 'find-result', ...find(m.q, m.backwards, m.fresh) });
    else if (m.worsUnchained === 'zoom' && typeof m.zoom === 'number' && m.zoom > 0 && m.zoom <= 5) {
      document.documentElement.style.zoom = m.zoom === 1 ? '' : String(m.zoom);
    } else if (m.worsUnchained === 'print') window.print();
  }

  function findFrame(name) {
    try { for (let i = 0; i < window.frames.length; i++) if (window.frames[i].name === name) return true; } catch { /* cross-origin */ }
    return false;
  }

  function start() {
    // Single-page apps change URL and title without an event we can hear.
    setInterval(report, 500);
    for (const ev of ['DOMContentLoaded', 'load', 'popstate', 'hashchange']) window.addEventListener(ev, report);

    const onClick = (e) => {
      const a = e.target && e.target.closest && e.target.closest('a[href]');
      if (a && a.hasAttribute('download')) {
        // The download is caught before the browser settles on a name, so remember the one the link asks for.
        lastDownload = { url: a.href, name: a.getAttribute('download') || '', t: Date.now() };
        return;
      }
      if (!a || !/^https?:/i.test(a.href)) return;
      const target = (a.getAttribute('target') || '').toLowerCase();
      const background = e.button === 1 || e.ctrlKey || e.metaKey;
      if (background || target === '_blank' || (target && !['_self', '_top', '_parent'].includes(target) && !findFrame(target))) {
        e.preventDefault();
        send({ worsUnchained: 'open-tab', url: a.href, background });
      } else if (target === '_top' || target === '_parent') {
        e.preventDefault();
        location.href = a.href;
      }
    };
    document.addEventListener('click', (e) => { if (e.button === 0) onClick(e); }, true);
    document.addEventListener('auxclick', (e) => { if (e.button === 1) onClick(e); }, true);

    // Like a real browser: tab keys and WOrS hotkeys are never the page's;
    // the rest (Ctrl+F, Ctrl+S, ...) are, if it handles them itself.
    const pass = (e) => {
      e.preventDefault();
      e.stopPropagation();
      send({ worsUnchained: 'key', code: e.code, key: e.key, altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey });
    };
    window.addEventListener('keydown', (e) => { if (isReservedKey(e)) pass(e); }, true);
    window.addEventListener('keydown', (e) => { if (!e.defaultPrevented && !isReservedKey(e) && isBrowserKey(e)) pass(e); });
  }

  // The main process caught a download this page started.
  ipcRenderer.on('wors:download', (_e, m) => {
    if (parentOrigin) {
      const asked = lastDownload && lastDownload.url === m.url && Date.now() - lastDownload.t < 15000 ? lastDownload.name : '';
      send({ worsUnchained: 'download', jobId: m.jobId, url: m.url, filename: asked || m.filename, mime: m.mime, size: m.size });
    }
  });
}
