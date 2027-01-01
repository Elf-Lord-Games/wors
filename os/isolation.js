/*
 * The desktop's end of isolated apps (docs/app-isolation.md), in plain page JavaScript because
 * the window manager runs in QuickJS, which has no MessageChannel. Which app a window is comes
 * from its frame's data-app and data-app-origin, which only the window manager writes.
 */
import { pickDialog, confirmDialog } from './sdk.js';

const base = new URL('../', import.meta.url).href;
const root = new URL(base);

function frameFor(source) {
  for (const f of document.querySelectorAll('iframe.wors-frame[data-app]')) if (f.contentWindow === source) return f;
  return null;
}

function fail(reply, status, message) {
  reply.postMessage({ status, statusText: '', headers: [['Content-Type', 'text/plain; charset=utf-8']], body: new TextEncoder().encode(`${status} ${message}`).buffer });
}

const VERBS = { GET: 'read', HEAD: 'read', PROPFIND: 'list', PUT: 'write', DELETE: 'delete', MOVE: 'move', COPY: 'copy', MKCOL: 'create the folder', POST: 'use', PATCH: 'change' };
let asking = Promise.resolve(); // one sudo prompt at a time

/** sudo from an isolated app: ask the person, naming the app and exactly what it wants. */
function askSudo(app, method, rel) {
  const what = rel.startsWith('fs/') ? decodeURIComponent(rel.slice(2)) : '/' + rel;
  const verb = VERBS[method] || method;
  const ask = asking.then(() => confirmDialog(
    `${app.title} wants to ${verb} ${what} with administrator rights. Only allow this if you asked ${app.title} to do it.`,
    { title: `Allow ${app.title} to ${verb} ${what}?`, ok: 'Allow once', cancel: "Don't allow", danger: true }));
  asking = ask.catch(() => false);
  return ask;
}

async function relay(app, q, reply) {
  let target;
  try { target = new URL(String(q.url || '/').replace(/^\/+/, ''), base); } catch { return fail(reply, 400, 'Bad Request'); }
  const rel = target.origin === root.origin && target.pathname.startsWith(root.pathname) ? target.pathname.slice(root.pathname.length) : null;
  if (rel === null) return fail(reply, 403, 'Forbidden: outside WOrS');
  if (/^(?:vm\/[^/]+\/)?(?:_host|hack)(?:\/|$)/.test(rel)) return fail(reply, 403, `Forbidden: ${app.name} can't reach the host or dev machines`);
  const headers = new Headers();
  const method = String(q.method || 'GET').toUpperCase();
  const sent = Array.isArray(q.headers) ? q.headers : [];
  if (sent.some(([k]) => String(k).toLowerCase() === 'x-wors-sudo')) {
    if (/^(?:vm\/[^/]+\/)?fs\/etc\/grants(?:\/|$)/.test(rel)) return fail(reply, 403, `Forbidden: ${app.name} can't change its own permissions`);
    if (!(await askSudo(app, method, rel))) return fail(reply, 403, 'Forbidden: you said no');
    headers.set('X-WOrS-Sudo', 'allowed by the person, once');
  }
  for (const [k, v] of sent) {
    const key = String(k).toLowerCase();
    if (key.startsWith('x-wors-') && key !== 'x-wors-parents') continue;
    if (key === 'destination') {
      try { const d = new URL(v); if (d.origin === app.origin) headers.set(k, new URL(d.pathname.slice(1) + d.search, base).href); } catch { /* dropped */ }
      continue;
    }
    try { headers.append(k, v); } catch { /* a header fetch won't send */ }
  }
  headers.set('X-WOrS-App', app.name);
  try {
    const res = await fetch(target.href, { method, headers, body: method === 'GET' || method === 'HEAD' ? null : q.body, cache: 'no-store' });
    const body = method === 'HEAD' ? null : await res.arrayBuffer();
    const url = res.url.startsWith(base) ? '/' + res.url.slice(base.length) : null;
    reply.postMessage({ status: res.status, statusText: res.statusText, headers: [...res.headers], body, redirected: res.redirected, url }, body ? [body] : []);
  } catch (e) { fail(reply, 502, `Bad Gateway: ${e.message}`); }
}

/** The person picked path for this app in the desktop's dialog: grant it, read and write. */
async function grantPicked(app, path) {
  const file = `${base}fs/etc/grants/${app.name}.json`;
  let paths = {};
  try { paths = (await (await fetch(file, { cache: 'no-store' })).json()).paths || {}; } catch { /* none yet */ }
  paths[path] = 'rw';
  const r = await fetch(file, { method: 'PUT', body: JSON.stringify({ paths }, null, 2) + '\n', headers: { 'Content-Type': 'application/json', 'X-WOrS-Parents': '1' } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
}

async function pickFor(app, d, reply) {
  const mode = ['open', 'save', 'folder'].includes(d.mode) ? d.mode : 'open';
  const what = mode === 'folder' ? 'a folder' : 'a file';
  const path = await pickDialog({ mode, name: String(d.name || '').slice(0, 255), title: `${app.title} wants ${mode === 'save' ? 'to save' : 'to open'} ${what}` });
  if (path && path !== '/') {
    try { await grantPicked(app, path); } catch (err) { console.error('WOrS: could not grant', path, err); return reply.postMessage({ path: null }); }
  }
  reply.postMessage({ path: path && path !== '/' ? path : null });
}

function onAppMessage(app, e) {
  const d = e.data || {};
  const wm = window.wors || {};
  if (d.wors === 'relay' && e.ports[0]) relay(app, d.req || {}, e.ports[0]);
  else if (d.wors === 'key' && wm.appKey) wm.appKey({ key: String(d.key), code: String(d.code), altKey: !!d.altKey, ctrlKey: !!d.ctrlKey, shiftKey: !!d.shiftKey, metaKey: !!d.metaKey }, app.pid);
  else if (d.wors === 'alt-up' && wm.altUp) wm.altUp();
  else if (d.wors === 'pick' && e.ports[0]) pickFor(app, d, e.ports[0]);
  else if (d.wors === 'toast' && wm.toast) wm.toast(String(d.message || ''), d.error ? 'wors-toast-error' : '', String(d.title || app.name));
}

addEventListener('message', (e) => {
  if (!e.data || e.data.wors !== 'app-port' || !e.source) return;
  const f = frameFor(e.source);
  if (!f || e.origin !== f.dataset.appOrigin) return;
  const app = { name: f.dataset.app, origin: f.dataset.appOrigin, pid: Number(f.dataset.pid) || null, title: f.title || f.dataset.app };
  const ch = new MessageChannel();
  ch.port1.onmessage = (m) => onAppMessage(app, m);
  e.source.postMessage({ wors: 'app-port' }, app.origin, [ch.port2]);
});

/**
 * Clear what an uninstalled app kept on its own origin. False if the page there didn't manage it in time.
 * On document, not window: the window manager's own window is QuickJS's, which has none of this page's globals.
 */
document.worsForget = async (app) => {
  const { suffix } = await (await fetch(base + '.wors/isolation', { cache: 'no-store' })).json();
  const origin = `${location.protocol}//${app}.${suffix}${location.port ? ':' + location.port : ''}`;
  const f = document.createElement('iframe');
  f.hidden = true;
  f.src = `${origin}/.wors/boot.html?forget`;
  return new Promise((resolve) => {
    const end = (ok) => { clearTimeout(timer); removeEventListener('message', hear); f.remove(); resolve(ok); };
    const hear = (e) => {
      if (e.source !== f.contentWindow || e.origin !== origin || !e.data) return;
      if (e.data.wors === 'forget?') e.source.postMessage({ wors: 'forget' }, origin);
      else if (e.data.wors === 'forgotten') end(true);
    };
    const timer = setTimeout(end, 10000, false);
    addEventListener('message', hear);
    document.body.append(f);
  });
};
