/*
 * The desktop's end of isolated apps (docs/app-isolation.md). The window manager
 * runs in QuickJS, which has no MessageChannel, so this part runs as plain page
 * JavaScript. It gives each isolated app window a private port, and passes what
 * comes in on it to the kernel with X-WOrS-App set to that window's app.
 *
 * Which app a window belongs to comes from the frame's data-app and
 * data-app-origin, which only the window manager writes. Apps on another origin
 * can't touch this page's DOM.
 */
const base = new URL('../', import.meta.url).href;
const root = new URL(base);

function frameFor(source) {
  for (const f of document.querySelectorAll('iframe.wors-frame[data-app]')) if (f.contentWindow === source) return f;
  return null;
}

function fail(reply, status, message) {
  reply.postMessage({ status, statusText: '', headers: [['Content-Type', 'text/plain; charset=utf-8']], body: new TextEncoder().encode(`${status} ${message}`).buffer });
}

async function relay(app, q, reply) {
  let target;
  try { target = new URL(String(q.url || '/').replace(/^\/+/, ''), base); } catch { return fail(reply, 400, 'Bad Request'); }
  const rel = target.origin === root.origin && target.pathname.startsWith(root.pathname) ? target.pathname.slice(root.pathname.length) : null;
  if (rel === null) return fail(reply, 403, 'Forbidden: outside WOrS');
  if (/^(?:vm\/[^/]+\/)?(?:_host|hack)(?:\/|$)/.test(rel)) return fail(reply, 403, `Forbidden: ${app.name} can't reach the host or dev machines`);
  const headers = new Headers();
  for (const [k, v] of Array.isArray(q.headers) ? q.headers : []) {
    const key = String(k).toLowerCase();
    if (key.startsWith('x-wors-') && key !== 'x-wors-parents') continue;
    if (key === 'destination') {
      try { const d = new URL(v); if (d.origin === app.origin) headers.set(k, new URL(d.pathname.slice(1) + d.search, base).href); } catch { /* dropped */ }
      continue;
    }
    try { headers.append(k, v); } catch { /* a header fetch won't send */ }
  }
  headers.set('X-WOrS-App', app.name);
  const method = String(q.method || 'GET').toUpperCase();
  try {
    const res = await fetch(target.href, { method, headers, body: method === 'GET' || method === 'HEAD' ? null : q.body, cache: 'no-store' });
    const body = method === 'HEAD' ? null : await res.arrayBuffer();
    const url = res.url.startsWith(base) ? '/' + res.url.slice(base.length) : null;
    reply.postMessage({ status: res.status, statusText: res.statusText, headers: [...res.headers], body, redirected: res.redirected, url }, body ? [body] : []);
  } catch (e) { fail(reply, 502, `Bad Gateway: ${e.message}`); }
}

function onAppMessage(app, e) {
  const d = e.data || {};
  const wm = window.wors || {};
  if (d.wors === 'relay' && e.ports[0]) relay(app, d.req || {}, e.ports[0]);
  else if (d.wors === 'key' && wm.appKey) wm.appKey({ key: String(d.key), code: String(d.code), altKey: !!d.altKey, ctrlKey: !!d.ctrlKey, shiftKey: !!d.shiftKey, metaKey: !!d.metaKey }, app.pid);
  else if (d.wors === 'alt-up' && wm.altUp) wm.altUp();
  else if (d.wors === 'toast' && wm.toast) wm.toast(String(d.message || ''), d.error ? 'wors-toast-error' : '', String(d.title || app.name));
}

addEventListener('message', (e) => {
  if (!e.data || e.data.wors !== 'app-port' || !e.source) return;
  const f = frameFor(e.source);
  if (!f || e.origin !== f.dataset.appOrigin) return;
  const app = { name: f.dataset.app, origin: f.dataset.appOrigin, pid: Number(f.dataset.pid) || null };
  const ch = new MessageChannel();
  ch.port1.onmessage = (m) => onAppMessage(app, m);
  e.source.postMessage({ wors: 'app-port' }, app.origin, [ch.port2]);
});
