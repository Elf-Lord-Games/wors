/*
 * WOrS Unchained: the framed-page half. Runs in every frame, does nothing at
 * all unless the WOrS Browser adopts it. Then it tells the Browser where the
 * page really is (URL, title, icon) so the address bar follows you around,
 * opens new-tab links as WOrS tabs, and passes WOrS hotkeys up.
 *
 * The Browser adopts a frame with { worsUnchained: 'adopt', token }. The page
 * never sees that message (this script hears it first and swallows it), so
 * the page can't learn the token and can't forge a report: no fake URLs in
 * the address bar.
 */
(() => {
  if (window === window.top) return;

  const WORS_ORIGIN = /^(https:\/\/elf-lord-games\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
  let parentOrigin = null;
  let token = null;

  const send = (m) => { try { window.parent.postMessage({ ...m, token }, parentOrigin); } catch { /* parent went away */ } };

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window.parent || !m || typeof m !== 'object' || typeof m.worsUnchained !== 'string') return;
    if (!WORS_ORIGIN.test(e.origin)) return;
    e.stopImmediatePropagation();
    if (m.worsUnchained === 'adopt' && typeof m.token === 'string') adopt(e.origin, m.token);
    else if (parentOrigin === e.origin && m.token === token) command(m);
  }, true);

  async function adopt(origin, t) {
    const r = await chrome.runtime.sendMessage({ type: 'adopt', url: location.href }).catch(() => null);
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

  let last = '';
  let lastUrl = '';
  function report() {
    if (!parentOrigin) return;
    const page = { url: location.href, title: document.title || '', icon: icon() };
    const key = JSON.stringify(page);
    if (key === last) return;
    last = key;
    send({ worsUnchained: 'page', ...page, caps: CAPS });
    if (page.url !== lastUrl) {
      lastUrl = page.url;
      chrome.runtime.sendMessage({ type: 'page', url: page.url }).catch(() => {});
    }
  }

  function start() {
    // Single-page apps change URL and title without loading anything, and
    // there's no event for that in here, so look twice a second. It's cheap.
    setInterval(report, 500);
    for (const ev of ['DOMContentLoaded', 'load', 'popstate', 'hashchange']) window.addEventListener(ev, report);

    const link = (e) => e.target && e.target.closest && e.target.closest('a[href]');
    const onClick = (e) => {
      const a = link(e);
      if (a && a.hasAttribute('download')) {
        // The download is caught before the browser settles on a name, so remember the one the link asks for.
        lastDownload = { url: a.href, name: a.getAttribute('download') || '', t: Date.now() };
        return;
      }
      if (!a || !/^https?:/i.test(a.href)) return;
      const target = (a.getAttribute('target') || '').toLowerCase();
      const background = e.button === 1 || e.ctrlKey || e.metaKey;
      if (background || target === '_blank' || (target && !['_self', '_top', '_parent'].includes(target) && !findFrame(target))) {
        // A new window would be a real window, outside WOrS. Make it a tab.
        e.preventDefault();
        send({ worsUnchained: 'open-tab', url: a.href, background });
      } else if (target === '_top' || target === '_parent') {
        // "Leave the frame" means "replace the Browser" here. Stay in the tab.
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

  chrome.runtime.onMessage.addListener((m) => {
    // The extension caught a download this page started.
    if (m && m.type === 'download' && parentOrigin) {
      const asked = lastDownload && lastDownload.url === m.url && Date.now() - lastDownload.t < 15000 ? lastDownload.name : '';
      send({ worsUnchained: 'download', jobId: m.jobId, url: m.url, filename: asked || m.filename, mime: m.mime, size: m.size });
    }
  });
})();
