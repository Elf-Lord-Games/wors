/*
 * In every page of an isolated app. It gets this window's private port from
 * the window manager, carries the proxy service worker's requests over it,
 * and passes on WOrS's keyboard shortcuts, which can't cross origins by themselves.
 */
(() => {
  if (window.__worsApp) return;
  const framed = window.parent !== window;
  const port = !framed ? Promise.resolve(null) : new Promise((resolve) => {
    addEventListener('message', function take(e) {
      if (e.source !== window.parent || !e.data || e.data.wors !== 'app-port' || !e.ports[0]) return;
      removeEventListener('message', take);
      resolve(e.ports[0]);
    });
    setTimeout(() => resolve(null), 5000);
    window.parent.postMessage({ wors: 'app-port' }, '*');
  });
  window.__worsApp = port;

  const sw = navigator.serviceWorker;
  if (sw) {
    sw.addEventListener('message', async (e) => {
      if (!e.data || e.data.wors !== 'relay' || !e.ports[0]) return;
      const p = await port;
      if (p) p.postMessage({ wors: 'relay', req: e.data.req }, [e.ports[0]]);
      else e.ports[0].postMessage({ wors: 'no-port' });
    });
    sw.startMessages();
  }

  if (!framed) return;
  const send = (msg) => port.then((p) => p && p.postMessage(msg));
  const ours = (e) => (e.altKey && !e.ctrlKey && !e.metaKey) || (e.ctrlKey && e.code === 'Space');
  document.addEventListener('keydown', (e) => {
    if (!e.altKey && !e.ctrlKey && !e.metaKey) return;
    send({ wors: 'key', key: e.key, code: e.code, altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey });
    if (ours(e)) e.preventDefault();
  }, true);
  document.addEventListener('keyup', (e) => { if (e.key === 'Alt') send({ wors: 'alt-up' }); }, true);
})();
