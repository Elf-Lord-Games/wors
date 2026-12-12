/*
 * init (pid 1): the WOrS boot loader, login manager and window manager.
 *
 * Everything this file draws is a plain DOM element with a class name, so
 * /etc/user.css can restyle any of it. Every process is also a DOM element
 * (div.process, in #wors-proctable), so /etc/kernel.css can schedule them.
 */

import W, { fs, proc, req, machine, base, prefix, enc, VERSION } from './sdk.js';

const qs = new URLSearchParams(location.search);
const KIOSK = qs.get('kiosk');
const KIOSK_TITLE = qs.get('title') || 'App';
const NESTED = window.top !== window;

/* ---------------------------------------------------------------- helpers */

const $ = (sel, root = document) => root.querySelector(sel);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
const kernelVar = (name, fallback = '') => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
function cssMs(name, fallback) {
  const v = kernelVar(name);
  const m = v.match(/^([\d.]+)\s*(ms|s)?$/);
  if (!m) return fallback;
  const n = parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1);
  return Math.max(50, n || fallback);
}

/* ------------------------------------------------------------------- boot */

const bootEl = $('#wors-boot');
let fastBoot = !!qs.get('code') || KIOSK !== null;
const skipBoot = () => { fastBoot = true; };
addEventListener('keydown', skipBoot, { once: true });
addEventListener('pointerdown', skipBoot, { once: true });

async function line(text, cls = '') {
  const d = h('div', { class: `wors-boot-line ${cls}` }, text);
  bootEl.append(d);
  bootEl.scrollTop = bootEl.scrollHeight;
  if (!fastBoot) await sleep(90 + Math.random() * 120);
  return d;
}
async function step(text, fn) {
  const d = await line(text + ' ... ');
  try {
    const r = await fn();
    d.append(h('span', { class: 'wors-boot-ok' }, '[  OK  ]'));
    return r;
  } catch (e) {
    d.append(h('span', { class: 'wors-boot-fail' }, '[FAILED]'));
    await line(String(e && e.message ? e.message : e), 'wors-boot-error');
    throw e;
  }
}

function loadCss(id, path) {
  return new Promise((resolve) => {
    let link = document.getElementById(id);
    if (!link) {
      link = h('link', { rel: 'stylesheet', id });
      document.head.append(link);
    }
    link.onload = () => resolve(true);
    link.onerror = () => resolve(false);
    link.href = fs.url(path) + '?t=' + Date.now();
  });
}

async function boot() {
  document.body.dataset.machine = machine;
  if (KIOSK) document.body.classList.add('wors-kiosk');
  await line(`WOrS BIOS v${VERSION}  (c) ${new Date().getFullYear()} Elf Lord Studios`, 'wors-boot-title');
  await line(`Detecting hardware: 1 x browser tab, ${navigator.hardwareConcurrency || '?'} x CPU core (borrowed), ${screen.width}x${screen.height} display`);
  if (KIOSK) {
    await step(`Unpacking bundled copy of WOrS ${VERSION} for "${KIOSK_TITLE}" (2.4 GB)`, () => sleep(fastBoot ? 0 : 300));
  }
  if (!('serviceWorker' in navigator)) {
    await line('FATAL: this browser has no service workers, so WOrS has no kernel. Try a newer browser, or a non-private window.', 'wors-boot-error');
    return;
  }
  await step('Loading kernel /sw.js (service worker)', async () => {
    await navigator.serviceWorker.register(base + 'sw.js', { scope: base });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => {
        navigator.serviceWorker.addEventListener('controllerchange', r, { once: true });
        setTimeout(r, 4000);
      });
    }
    if (!navigator.serviceWorker.controller) {
      sessionStorage.setItem('wors-reloaded', '1');
      throw new Error('kernel did not take control of this tab; rebooting');
    }
  }).catch(async () => {
    if (!sessionStorage.getItem('wors-reloaded-twice')) {
      sessionStorage.setItem('wors-reloaded-twice', '1');
      await sleep(600);
      location.reload();
    }
    throw new Error('halt');
  });
  sessionStorage.removeItem('wors-reloaded-twice');

  await step(`Mounting / (IndexedDB) on machine "${machine}"`, async () => {
    const r = await req('POST', 'sys/boot', { body: { kiosk: !!KIOSK } });
    if (!r.ok) throw new Error(`POST /sys/boot -> ${r.status} ${r.statusText}`);
  });
  await step('Applying /etc/kernel.css', () => loadCss('wors-kernel-css', '/etc/kernel.css'));
  await step('Applying /etc/user.css', () => loadCss('wors-user-css', '/etc/user.css'));
  await step('Synchronising clock via GET /sys/time', async () => {
    const r = await req('GET', 'sys/time');
    return r.json();
  });
  await step('Starting init (pid 1)', () => sleep(fastBoot ? 0 : 150));
  if (!fastBoot) await sleep(400);

  if (KIOSK) return desktop();
  return login();
}

/* ------------------------------------------------------------------ login */

const TOKEN_KEY = 'wors-oauth-token';

async function login() {
  const code = qs.get('code');
  if (code) {
    const state = qs.get('state');
    const expected = sessionStorage.getItem('wors-oauth-state');
    const clean = new URL(location.href);
    ['code', 'state'].forEach((k) => clean.searchParams.delete(k));
    history.replaceState(null, '', clean.href);
    if (state && state === expected) {
      await step('Exchanging OAuth authorization code via POST /sys/oauth/token', async () => {
        const r = await req('POST', 'sys/oauth/token', { body: { code, scope: 'fs proc soul' } });
        const j = await r.json();
        localStorage.setItem(TOKEN_KEY, j.access_token);
      });
    }
  }
  if (localStorage.getItem(TOKEN_KEY)) return desktop();

  bootEl.remove();
  const btn = h('button', { class: 'wors-login-button', type: 'button' }, h('span', { class: 'wors-login-button-logo' }, 'W'), 'Sign in with WOrS');
  btn.addEventListener('click', () => {
    const state = Math.random().toString(36).slice(2);
    sessionStorage.setItem('wors-oauth-state', state);
    const u = new URL('os/oauth.html', base);
    u.searchParams.set('client_id', 'wors-desktop');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'fs proc soul');
    u.searchParams.set('state', state);
    u.searchParams.set('redirect_uri', location.href);
    location.href = u.href;
  });
  document.body.append(h('div', { class: 'wors-login' },
    h('div', { class: 'wors-login-card' },
      h('div', { class: 'wors-login-avatar' }, '👤'),
      h('div', { class: 'wors-login-user' }, 'user'),
      btn,
      h('div', { class: 'wors-login-fineprint' }, 'Single sign-on for your own computer, powered by OAuth 2.0.'),
    )));
}

/* ---------------------------------------------------------------- desktop */

let iconsEl, windowsEl, tasksEl, clockEl, menuEl, procTableEl, toastsEl;
const wins = new Map();
let zTop = 10;
let cascade = 0;
let apps = [];
let shuttingDown = false;

function toast(msg, cls = '') {
  if (!toastsEl) return;
  const t = h('div', { class: `wors-toast ${cls}` }, msg);
  toastsEl.append(t);
  setTimeout(() => t.classList.add('wors-toast-out'), 4200);
  setTimeout(() => t.remove(), 4800);
}

async function desktop() {
  bootEl.remove();
  document.body.classList.add('wors-booted');

  iconsEl = h('div', { class: 'wors-icons', role: 'list' });
  windowsEl = h('div', { class: 'wors-windows' });
  const desk = h('div', { id: 'wors-desktop', class: 'wors-desktop' }, iconsEl, windowsEl);
  desk.addEventListener('pointerdown', (e) => { if (e.target === desk || e.target === iconsEl) closeMenu(); });

  const startBtn = h('button', { class: 'wors-start', type: 'button', 'aria-haspopup': 'menu' }, h('span', { class: 'wors-start-logo' }, 'W'), h('span', { class: 'wors-start-label' }, 'WOrS'));
  startBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  tasksEl = h('div', { class: 'wors-tasks' });
  clockEl = h('span', { class: 'wors-clock', title: 'GET /sys/time' }, '--:--');
  const taskbar = h('div', { class: 'wors-taskbar', role: 'toolbar' }, startBtn, tasksEl,
    h('div', { class: 'wors-tray' }, h('span', { class: 'wors-tray-kernel', title: `Kernel ${VERSION}, machine "${machine}"` }, machine === 'main' ? '🧠' : '📦'), clockEl));
  menuEl = h('div', { class: 'wors-menu', role: 'menu', hidden: true });
  procTableEl = h('div', { id: 'wors-proctable', class: 'wors-proctable', 'aria-hidden': 'true' },
    h('div', { class: 'process', 'data-pid': '1', 'data-name': 'init' }, 'init'));
  toastsEl = h('div', { class: 'wors-toasts', 'aria-live': 'polite' });
  document.body.append(desk, taskbar, menuEl, procTableEl, toastsEl);
  document.addEventListener('pointerdown', (e) => { if (!menuEl.contains(e.target) && !startBtn.contains(e.target)) closeMenu(); });

  W.on(onKernelMessage);
  window.addEventListener('blur', () => setTimeout(() => {
    const a = document.activeElement;
    if (a && a.tagName === 'IFRAME') { const w = a.closest('.wors-window'); if (w) focusWin(+w.dataset.pid); }
  }));
  window.addEventListener('beforeunload', (e) => {
    if (!shuttingDown && !NESTED && wins.size > 0) { e.preventDefault(); e.returnValue = ''; }
  });

  tick();
  schedule();

  if (KIOSK) {
    await proc.spawn({ name: KIOSK_TITLE, title: KIOSK_TITLE, entry: KIOSK, icon: '📦' });
    return;
  }

  await refreshApps();
  // Re-open nothing: processes don't survive a reboot. That's what rebooting is.
  if (kernelVar('--wapp-mode') === 'shared') {
    toast('Shared kernel mode is on. Apps will share one copy of WOrS. This is efficient, sensible, and not the WOrS way.');
  }
  if (!localStorage.getItem('wors-welcomed')) {
    localStorage.setItem('wors-welcomed', '1');
    W.open('/home/user/README.md').catch(() => {});
  }
}

/* ----------------------------------------------------------- app registry */

async function refreshApps() {
  let entries = [];
  try { entries = await fs.list('/apps'); } catch { entries = []; }
  const loaded = [];
  for (const e of entries) {
    if (e.type !== 'file' || !e.name.endsWith('.wapp')) continue;
    try { loaded.push({ path: `/apps/${e.name}`, ...(await fs.readJson(`/apps/${e.name}`)) }); } catch { /* broken wapp, skip */ }
  }
  const order = ['Files', 'Terminal', 'Browser', 'Notepad', 'Task Manager', 'Settings'];
  loaded.sort((a, b) => {
    const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name);
  });
  apps = loaded;
  renderIcons();
}

function renderIcons() {
  iconsEl.replaceChildren(...apps.map((a) => {
    const b = h('button', { class: 'wors-icon', type: 'button', role: 'listitem', 'data-app': slug(a.name), title: `${a.name}${a.bundled ? ' (bundles its own WOrS, ' + (a.size || '2.4 GB') + ')' : ''}` },
      h('span', { class: 'wors-icon-glyph' }, a.icon || '🗔'),
      h('span', { class: 'wors-icon-label' }, a.name));
    b.addEventListener('dblclick', () => launchApp(a));
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter') launchApp(a); });
    return b;
  }));
}

function launchApp(a) {
  closeMenu();
  if (wins.size >= cssMs('--max-processes', 64)) {
    toast('429 Too Many Requests: --max-processes reached. Edit /etc/kernel.css if you disagree.', 'wors-toast-error');
    return;
  }
  W.launch(a.path).catch((e) => toast(`${e.status || ''} ${e.message}`, 'wors-toast-error'));
}

/* ------------------------------------------------------------------- menu */

function closeMenu() { if (menuEl) menuEl.hidden = true; }
function toggleMenu() {
  if (!menuEl.hidden) return closeMenu();
  const item = (label, icon, fn, cls = '') => {
    const b = h('button', { class: `wors-menu-item ${cls}`, type: 'button', role: 'menuitem' }, h('span', { class: 'wors-menu-icon' }, icon), h('span', { class: 'wors-menu-label' }, label));
    b.addEventListener('click', () => { closeMenu(); fn(); });
    return b;
  };
  menuEl.replaceChildren(
    h('div', { class: 'wors-menu-header' }, h('span', { class: 'wors-menu-user' }, '👤 user'), h('span', { class: 'wors-menu-version' }, `WOrS ${VERSION}`)),
    h('div', { class: 'wors-menu-apps' }, ...apps.map((a) => item(a.name, a.icon || '🗔', () => launchApp(a)))),
    h('div', { class: 'wors-menu-sep' }),
    item('Run…', '▶️', () => {
      const t = prompt('Open a path, an app name, or a URL:', '/home/user');
      if (!t) return;
      const a = apps.find((x) => x.name.toLowerCase() === t.toLowerCase());
      if (a) return launchApp(a);
      W.open(t).catch((e) => toast(e.message, 'wors-toast-error'));
    }),
    item('About WOrS', 'ℹ️', () => W.run('browser', { url: base + 'os/home.html' })),
    item('Kernel panic', '🫖', () => req('POST', 'sys/panic', { body: { reason: 'User clicked "Kernel panic" in the start menu. On purpose.' } })),
    item('Sign out', '🚪', () => { localStorage.removeItem(TOKEN_KEY); reboot(); }),
    item('Reboot', '🔄', reboot),
    item('Shut down', '⏻', shutdown, 'wors-menu-danger'),
  );
  menuEl.hidden = false;
}

function reboot() { shuttingDown = true; location.reload(); }

async function shutdown() {
  shuttingDown = true;
  await Promise.all([...wins.keys()].map((pid) => proc.kill(pid).catch(() => {})));
  document.body.replaceChildren(h('div', { class: 'wors-shutdown' },
    h('div', { class: 'wors-shutdown-text' }, 'It is now safe to close your tab.'),
    h('button', { class: 'wors-shutdown-button', type: 'button', onclick: () => location.reload() }, 'Turn on')));
}

/* ---------------------------------------------------------------- windows */

function frameSrc(p) {
  let url;
  if (/^https?:\/\//i.test(p.entry)) url = p.entry;
  else if (p.entry.startsWith('fs:')) url = prefix + 'fs' + enc(p.entry.slice(3));
  else {
    const u = new URL(p.entry, base);
    u.searchParams.set('m', machine);
    u.searchParams.set('pid', p.pid);
    if (p.args && Object.keys(p.args).length) u.searchParams.set('args', JSON.stringify(p.args));
    url = u.href;
  }
  if (p.bundled && kernelVar('--wapp-mode', 'bundled') !== 'shared') {
    const n = new URL('index.html', base);
    n.searchParams.set('m', 'bundle-' + slug(p.name));
    n.searchParams.set('kiosk', url);
    n.searchParams.set('title', p.name);
    return n.href;
  }
  return url;
}

function openWindow(p) {
  if (p.pid === 1 || wins.has(p.pid)) return;
  if (wins.size >= cssMs('--max-processes', 64)) {
    proc.kill(p.pid).catch(() => {});
    toast('429 Too Many Requests: --max-processes reached.', 'wors-toast-error');
    return;
  }
  const bundled = p.bundled && kernelVar('--wapp-mode', 'bundled') !== 'shared';
  const titleText = h('span', { class: 'wors-title-text' }, p.title || p.name);
  const titleMeta = bundled ? h('span', { class: 'wors-title-meta' }, ` (bundled WOrS ${VERSION}, 2.4 GB)`) : null;
  const btn = (cls, label, sym, fn) => {
    const b = h('button', { class: `wors-win-btn ${cls}`, type: 'button', 'aria-label': label, title: label }, sym);
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    return b;
  };
  const titlebar = h('div', { class: 'wors-titlebar' },
    h('span', { class: 'wors-title-icon' }, p.icon || '🗔'),
    h('span', { class: 'wors-title' }, titleText, titleMeta),
    h('div', { class: 'wors-win-controls' },
      btn('wors-win-min', 'Minimize', '–', () => minimize(p.pid)),
      btn('wors-win-max', 'Maximize', '□', () => toggleMax(p.pid)),
      btn('wors-win-close', 'Close', '×', () => closeWin(p.pid))));
  const frame = h('iframe', {
    class: 'wors-frame', src: frameSrc(p), title: p.title || p.name,
    allow: 'clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation',
    referrerpolicy: 'no-referrer',
  });
  const resize = h('div', { class: 'wors-resize', 'aria-hidden': 'true' });
  const el = h('div', { class: 'wors-window' + (bundled ? ' wors-bundled' : ''), 'data-pid': p.pid, 'data-app': slug(p.name), role: 'dialog', 'aria-label': p.title || p.name },
    titlebar, h('div', { class: 'wors-body' }, frame), resize);

  const W_ = Math.min(p.args && p.args.width ? p.args.width : 780, innerWidth - 40);
  const H_ = Math.min(p.args && p.args.height ? p.args.height : 520, innerHeight - 90);
  const off = (cascade++ % 8) * 28;
  Object.assign(el.style, {
    left: Math.max(10, (innerWidth - W_) / 2 - 120 + off) + 'px',
    top: Math.max(10, (innerHeight - H_) / 2 - 80 + off) + 'px',
    width: W_ + 'px', height: H_ + 'px',
  });

  const task = h('button', { class: 'wors-task', type: 'button', 'data-pid': p.pid, title: p.title || p.name },
    h('span', { class: 'wors-task-icon' }, p.icon || '🗔'), h('span', { class: 'wors-task-label' }, p.title || p.name));
  task.addEventListener('click', () => {
    const w = wins.get(p.pid);
    if (!w) return;
    if (w.minimized) { restore(p.pid); focusWin(p.pid); } else if (w.el.classList.contains('wors-focused')) minimize(p.pid); else focusWin(p.pid);
  });

  const procEl = h('div', { class: 'process', 'data-pid': p.pid, 'data-name': p.name, 'data-entry': p.entry }, p.title || p.name);
  procTableEl.append(procEl);
  windowsEl.append(el);
  tasksEl.append(task);

  const w = { proc: p, el, frame, task, procEl, titleText, minimized: false, suspended: false, prio: 0 };
  wins.set(p.pid, w);

  el.addEventListener('pointerdown', () => focusWin(p.pid));
  titlebar.addEventListener('dblclick', () => toggleMax(p.pid));
  makeDraggable(el, titlebar, p.pid);
  makeResizable(el, resize);
  if (KIOSK) el.classList.add('wors-maximized');
  focusWin(p.pid);
}

function focusWin(pid) {
  const w = wins.get(pid);
  if (!w) return;
  for (const [, o] of wins) { o.el.classList.remove('wors-focused'); o.task.classList.remove('wors-task-active'); }
  w.el.classList.add('wors-focused');
  w.task.classList.add('wors-task-active');
  w.el.style.zIndex = ++zTop;
}
function minimize(pid) { const w = wins.get(pid); if (!w) return; w.minimized = true; w.el.classList.add('wors-minimized'); w.el.classList.remove('wors-focused'); w.task.classList.remove('wors-task-active'); }
function restore(pid) { const w = wins.get(pid); if (!w) return; w.minimized = false; w.el.classList.remove('wors-minimized'); }
function toggleMax(pid) { const w = wins.get(pid); if (w) w.el.classList.toggle('wors-maximized'); }
function closeWin(pid) { proc.kill(pid).catch(() => removeWindow(pid)); }

function removeWindow(pid) {
  const w = wins.get(pid);
  if (!w) return;
  w.el.classList.add('wors-closing');
  w.task.remove();
  w.procEl.remove();
  wins.delete(pid);
  setTimeout(() => w.el.remove(), 160);
}

function makeDraggable(el, handle, pid) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || el.classList.contains('wors-maximized')) return;
    focusWin(pid);
    const sx = e.clientX, sy = e.clientY, ox = el.offsetLeft, oy = el.offsetTop;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('wors-dragging');
    const move = (ev) => {
      el.style.left = ox + ev.clientX - sx + 'px';
      el.style.top = Math.max(0, oy + ev.clientY - sy) + 'px';
    };
    const up = () => {
      document.body.classList.remove('wors-dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

function makeResizable(el, handle) {
  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = el.offsetWidth, oh = el.offsetHeight;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('wors-dragging');
    const move = (ev) => {
      el.style.width = Math.max(260, ow + ev.clientX - sx) + 'px';
      el.style.height = Math.max(160, oh + ev.clientY - sy) + 'px';
    };
    const up = () => {
      document.body.classList.remove('wors-dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

/* --------------------------------------------------------- kernel events */

function onKernelMessage(msg) {
  if (msg.machine !== machine) return;
  switch (msg.type) {
    case 'spawn': openWindow(msg.proc); break;
    case 'signal': removeWindow(msg.pid); break;
    case 'proc-update': {
      const w = wins.get(msg.proc.pid);
      if (w && msg.proc.title && w.titleText.textContent !== msg.proc.title) {
        w.titleText.textContent = msg.proc.title;
        w.task.querySelector('.wors-task-label').textContent = msg.proc.title;
        w.task.title = msg.proc.title;
      }
      break;
    }
    case 'fs-change': {
      const paths = [msg.path, msg.to].filter(Boolean);
      if (paths.some((p) => p === '/apps' || p.startsWith('/apps/') || p === '/')) refreshApps();
      if (paths.includes('/etc/user.css')) loadCss('wors-user-css', '/etc/user.css');
      if (paths.includes('/etc/kernel.css')) loadCss('wors-kernel-css', '/etc/kernel.css');
      break;
    }
    case 'panic': panic(msg.reason); break;
    case 'reset': shuttingDown = true; location.reload(); break;
    default: break;
  }
}

/* --------------------------------------------- the scheduler, such as it is */

function schedule() {
  for (const [pid, w] of wins) {
    const cs = getComputedStyle(w.procEl);
    const hidden = cs.display === 'none';
    const prio = parseInt(cs.zIndex, 10) || 0;
    if (hidden !== w.suspended) {
      w.suspended = hidden;
      w.el.classList.toggle('wors-suspended', hidden);
      w.el.inert = hidden;
      w.task.classList.toggle('wors-task-suspended', hidden);
      proc.update(pid, { state: hidden ? 'T' : 'R' }).catch(() => {});
      toast(`${w.proc.name} (pid ${pid}) ${hidden ? 'suspended' : 'resumed'} by a CSS selector`);
    }
    if (prio !== w.prio) {
      w.prio = prio;
      proc.update(pid, { priority: prio }).catch(() => {});
    }
  }
  setTimeout(schedule, cssMs('--scheduler-quantum', 500));
}

async function tick() {
  try {
    const r = await req('GET', 'sys/time');
    const j = await r.json();
    clockEl.textContent = new Date(j.now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    clockEl.title = `GET /sys/time -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`;
  } catch {
    clockEl.textContent = '--:--';
    clockEl.title = 'The time API is down, so time has stopped.';
  }
  setTimeout(tick, cssMs('--clock-poll-interval', 1000));
}

/* ------------------------------------------------------------------ panic */

function panic(reason) {
  if ($('.wors-panic')) return;
  shuttingDown = true;
  const text = `Kernel panic - not syncing: ${reason}
CPU: 0 PID: 1 Comm: init Tainted: G        W  JS     ${VERSION} #1
Hardware name: ${navigator.userAgent}
Call Trace:
 <TASK>
 dump_stack+0x64/0x88
 panic+0x101/0x2e3
 onfetch+0x42/0x42 [sw.js]
 respondWith+0x88/0x100
 Promise.prototype.then+0x0/0x0
 microtask_checkpoint+0x1f/0x2a
 </TASK>
---[ end Kernel panic - not syncing: ${reason} ]---

Press any key to reboot.`;
  const el = h('div', { class: 'wors-panic', role: 'alert' }, h('pre', { class: 'wors-panic-text' }, text));
  document.body.append(el);
  const go = () => location.reload();
  setTimeout(() => {
    addEventListener('keydown', go, { once: true });
    el.addEventListener('click', go, { once: true });
  }, 600);
}

window.wors = { wins, apps: () => apps, openWindow, focusWin, panic, toast, shutdown, reboot };

boot().catch((e) => {
  if (e && e.message === 'halt') return;
  console.error(e);
  line(`Boot failed: ${e && e.message ? e.message : e}`, 'wors-boot-error');
});
