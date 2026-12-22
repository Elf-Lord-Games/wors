/*
 * The proxy service worker on an isolated app's origin. It answers every
 * request by passing it, through one of the app's windows, to the window
 * manager, which asks the kernel. Syscalls stay HTTP; only the route is longer.
 */
const OWN = '/.wors/';
const CLIENT = '<script src="/.wors/client.js"></script>';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith(OWN)) return;
  e.respondWith(relay(e, url).catch((err) => text(502, `502 Bad Gateway: ${err && err.message ? err.message : err}`)));
});

const text = (status, body) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

function ask(client, req) {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 30000);
    ch.port1.onmessage = (m) => { clearTimeout(timer); resolve(m.data && m.data.wors === 'no-port' ? null : m.data); };
    client.postMessage({ wors: 'relay', req }, [ch.port2]);
  });
}

async function relay(e, url) {
  const r = e.request;
  const req = {
    method: r.method,
    url: url.pathname + url.search,
    headers: [...r.headers],
    body: r.method === 'GET' || r.method === 'HEAD' ? null : await r.arrayBuffer(),
  };
  const all = await self.clients.matchAll({ type: 'window' });
  const own = e.clientId ? all.find((c) => c.id === e.clientId) : null;
  let res = null;
  for (const c of own ? [own, ...all.filter((x) => x !== own)] : all) {
    res = await ask(c, req);
    if (res) break;
  }
  if (!res) return text(503, '503 Service Unavailable: this app has no window that the window manager knows');
  if (res.redirected && res.url && r.mode === 'navigate') return Response.redirect(new URL(res.url, location.origin).href, 302);
  const headers = new Headers(res.headers);
  let body = [101, 204, 205, 304].includes(res.status) ? null : res.body;
  if (body && r.mode === 'navigate' && (headers.get('Content-Type') || '').includes('text/html')) {
    const html = new TextDecoder().decode(body);
    body = /^\s*<!doctype[^>]*>/i.test(html) ? html.replace(/^\s*<!doctype[^>]*>/i, (d) => d + CLIENT) : CLIENT + html;
    headers.delete('Content-Length');
  }
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}
