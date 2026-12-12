/*
 * WOrS Unchained: the bridge. Runs in every WOrS frame (the OS and its apps)
 * and lets them talk to the extension with window.postMessage, since a web
 * page can't call an extension directly. Messages carry `worsUnchained`.
 *
 *   page -> bridge   { worsUnchained: 'hello' }              is the extension here?
 *   page -> bridge   { worsUnchained: 'fetch', id, url }     fetch a URL past CORS (no cookies)
 *   page -> bridge   { worsUnchained: 'fetch', id, jobId }   fetch a download the user clicked
 *   bridge -> page   the same names, with from: 'unchained'
 */
(() => {
  const VERSION = chrome.runtime.getManifest().version;
  // Tell the extension this tab is WOrS, so it unblocks frames in it.
  const registered = chrome.runtime.sendMessage({ type: 'register' }).catch(() => ({ ok: false }));
  try { document.documentElement.dataset.worsUnchained = VERSION; } catch { /* no document yet */ }

  const reply = (m) => window.postMessage({ ...m, from: 'unchained' }, location.origin);

  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || typeof m.worsUnchained !== 'string' || m.from === 'unchained') return;
    if (m.worsUnchained === 'hello') {
      const r = (await registered) || {};
      reply({ worsUnchained: 'hello', ok: !!r.ok, why: r.why || '', version: VERSION });
    } else if (m.worsUnchained === 'fetch') {
      pull(m);
    }
  });

  chrome.runtime.onMessage.addListener((m) => {
    if (m && m.type === 'nav-error') reply({ worsUnchained: 'nav-error', url: m.url, error: m.error });
  });

  function pull(m) {
    const id = m.id;
    let port;
    try { port = chrome.runtime.connect({ name: 'wors-fetch' }); } catch (e) {
      reply({ worsUnchained: 'fetch-error', id, status: 503, statusText: 'Service Unavailable (the extension was reloaded; reload WOrS)' });
      return;
    }
    const parts = [];
    let head = {};
    let got = 0;
    let finished = false;
    port.onMessage.addListener((r) => {
      if (r.head) {
        head = r.head;
        reply({ worsUnchained: 'fetch-head', id, ...head });
      } else if (r.chunk) {
        const bin = atob(r.chunk);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        parts.push(u8);
        got += u8.length;
        reply({ worsUnchained: 'fetch-progress', id, got, size: head.size || 0 });
      } else if (r.done) {
        finished = true;
        reply({ worsUnchained: 'fetch-done', id, ...head, blob: new Blob(parts, { type: head.type || 'application/octet-stream' }) });
        port.disconnect();
      } else if (r.error) {
        finished = true;
        reply({ worsUnchained: 'fetch-error', id, status: r.status, statusText: r.statusText });
        port.disconnect();
      }
    });
    port.onDisconnect.addListener(() => {
      if (!finished) reply({ worsUnchained: 'fetch-error', id, status: 499, statusText: 'Client Closed Request' });
    });
    port.postMessage({ jobId: m.jobId, url: m.url });
  }
})();
