/*
 * init (pid 1): the WOrS boot loader, login manager and window manager.
 *
 * Everything this file draws is a plain DOM element with a class name, so
 * /etc/user.css can restyle any of it. Every process is also a DOM element
 * (div.process, in #wors-proctable), so /etc/kernel.css can schedule them.
 */

import W, { fs, proc, req, machine, base, prefix, enc, VERSION, hotkeyName } from './sdk.js';
import { watchNetwork, storageNotice, describeNetwork, networkGlyph } from './host.js';
import {
  getCssVar, setCssVar, readTheme, setTheme, readA11y, setA11y, TEXT_SIZES, ACCENTS, formatTime, formatDate, ago,
  wav, SOUNDS, SHORTCUTS, snapZone, snapRect as zoneRect, MONTHS,
  titleButtons, assetValue, parseStartup, STARTUP_FILE, SCRIPTS_FILE, SNIPPETS_DIR, sha256,
} from './prefs.js';

const qs = new URLSearchParams(location.search);
const KIOSK = qs.get('kiosk');
const KIOSK_TITLE = qs.get('title') || 'App';
const NESTED = window.top !== window;
const SESSION_FILE = '/var/lib/session.json';
const DESKTOP_DIR = '/home/user/Desktop';
let HOST = null; // set when a host answers _host/info: bare metal (the bootable image) or Electron
let APP_SUFFIX = null; // "app.localhost" when the server gives isolated apps their own origins (docs/app-isolation.md)
const ELECTRON = () => !!HOST && HOST.kind === 'electron';
const hostLabel = () => (!HOST ? '' : ELECTRON() ? 'Electron' : 'bare metal');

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
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
const kernelVar = (name, fallback = '') => getComputedStyle(document.documentElement).getPropertyValue(name).trim().replace(/^["']|["']$/g, '') || fallback;
function cssMs(name, fallback) {
  const v = kernelVar(name);
  const m = v.match(/^([\d.]+)\s*(ms|s)?$/);
  if (!m) return fallback;
  const n = parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1);
  return Math.max(50, n || fallback);
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/* ------------------------------------------------------------------- boot */

const bootEl = $('#wors-boot');
let fastBoot = !!qs.get('code') || KIOSK !== null || sessionStorage.getItem('wors-fastboot') === '1';
sessionStorage.removeItem('wors-fastboot');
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
  await line('JavaScript inception: WOrS → QuickJS → WebAssembly → browser', 'wors-boot-title');
  await line(`Detecting hardware: 1 x browser tab, ${navigator.hardwareConcurrency || '?'} x CPU core (borrowed), ${screen.width}x${screen.height} display`);
  if (!KIOSK && !NESTED) {
    try {
      const r = await fetch(base + '_host/info', { headers: { 'X-WOrS-Host': '1' }, cache: 'no-store' });
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) HOST = await r.json();
    } catch { /* no host */ }
    await line(!HOST ? 'Probing for bare metal: none found. Running in a browser tab, as nature intended.'
      : ELECTRON() ? `Probing for bare metal: found ${HOST.name || 'Electron'} (Electron ${HOST.electron || '?'}). WOrS now ships its own copy of Chromium, like every respectable app.`
      : `Probing for bare metal: found ${HOST.name || 'a real computer'}. WOrS is your actual operating system now. Condolences.`);
    if (HOST) document.body.classList.add(ELECTRON() ? 'wors-electron' : 'wors-bare-metal');
  }
  try {
    const r = await fetch(base + '.wors/isolation', { cache: 'no-store' });
    const j = r.ok && (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
    if (j && /^[a-z0-9.-]+$/.test(j.suffix || '')) APP_SUFFIX = j.suffix;
  } catch { /* GitHub Pages and other static hosts can't */ }
  if (APP_SUFFIX) document.head.append(h('script', { type: 'module', src: base + 'os/isolation.js' }));
  if (KIOSK) {
    await step(`Unpacking bundled copy of WOrS ${VERSION} for "${KIOSK_TITLE}" (2.4 GB)`, () => sleep(fastBoot ? 0 : 300));
  }
  if (!('serviceWorker' in navigator)) {
    await line('FATAL: this browser has no service workers, so WOrS has no kernel. Try a newer browser, or a non-private window.', 'wors-boot-error');
    return;
  }
  // A dev machine (hack/<name>/, see docs/self-hosting.md): our kernel lives
  // in IndexedDB, and browsers only fetch service workers from the network,
  // so the kernel that is already running runs it for us.
  const hostedBy = NESTED && navigator.serviceWorker.controller
    ? await fetch(base + 'sys/', { cache: 'no-store' }).then((r) => r.headers.get('X-WOrS-Hosted-By'), () => null)
    : null;
  if (hostedBy) {
    await step(`Loading this machine's kernel from IndexedDB, hosted by ${hostedBy}`, async () => {});
  } else await step('Loading kernel /sw.js (service worker)', async () => {
    const reg = await navigator.serviceWorker.register(base + 'sw.js', { scope: base });
    reg.update().catch(() => {});
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => {
        navigator.serviceWorker.addEventListener('controllerchange', r, { once: true });
        setTimeout(r, 4000);
      });
    }
    if (!navigator.serviceWorker.controller) throw new Error('kernel did not take control of this tab; rebooting');
    // A kernel can be registered and still not start: on a live USB stick, a power cut can
    // leave its cached scripts half-written. It still "controls" the tab, so every syscall
    // falls through to the web server and boot fails with a 404, on every boot from then on.
    // Ask it something only the kernel answers, and if it can't, install it afresh.
    const alive = await fetch(base + 'sys/', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((j) => !!(j && j.kernel), () => false);
    if (!alive) {
      console.warn('WOrS: the kernel service worker is registered but not answering; reinstalling it');
      await reg.unregister();
      throw new Error('kernel is registered but not answering; reinstalling it');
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
  await step('Applying /etc/user.css and its theme', () => loadCss('wors-user-css', '/etc/user.css'));
  await step('Applying /etc/user.d/*.css', () => W.loadSnippets(document));
  await step('Synchronising clock via GET /sys/time', async () => (await req('GET', 'sys/time')).json());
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
  btn.focus();
}

/* ---------------------------------------------------------------- desktop */

let iconsEl, windowsEl, tasksEl, clockEl, menuEl, procTableEl, toastsEl, snapEl, netEl, battEl, trayEl, kernelTrayEl;
let bellEl, volEl, statusBtnEl, panelEl, dimEl, phoneBellEl, startBtnEl;
let hostNetStatus = null; // GET /_host/network, on bare metal (os/host.js)
let battery = null;
let ctxEl = null;
const wins = new Map();
let zTop = 10;
let cascade = 0;
let apps = [];
let deskFiles = [];
let shuttingDown = false;

/**
 * A pop-up message. { actions: [{ label, action }] } adds buttons (Undo, Open…);
 * { notification: true } also files it in the notification center, and Do not
 * disturb keeps it there without popping up.
 */
function toast(msg, cls = '', title = '', { actions = [], notification = false, icon = '' } = {}) {
  if (!toastsEl) return;
  if (notification) addNotification({ title: notification.title || title || 'Notification', body: msg, icon: notification.icon || icon || '🔔' });
  if (notification && (pref('do-not-disturb', 'off') === 'on' || (panelEl && !panelEl.hidden))) return; // quiet, or already in front of you
  if (cls.includes('wors-toast-error')) playSound('error');
  else if (notification) playSound('notify');
  const close = h('button', { class: 'wors-toast-close', type: 'button', 'aria-label': 'Dismiss', title: 'Dismiss' }, '×');
  const buttons = (actions || []).filter((a) => a && a.label).map((a) => {
    const b = h('button', { class: 'wors-toast-action', type: 'button' }, a.label);
    b.addEventListener('click', () => { dismiss(); Promise.resolve().then(() => a.action && a.action()).catch((e) => toast(e.message, 'wors-toast-error')); });
    return b;
  });
  const t = h('div', { class: `wors-toast ${cls}`, role: cls.includes('error') ? 'alert' : 'status' },
    h('div', { class: 'wors-toast-main' },
      title ? h('div', { class: 'wors-toast-title' }, title) : null,
      h('div', { class: 'wors-toast-body' }, msg),
      buttons.length ? h('div', { class: 'wors-toast-actions' }, buttons) : null),
    close);
  let timer = null;
  const dismiss = () => { clearTimeout(timer); t.classList.add('wors-toast-out'); setTimeout(() => t.remove(), 260); };
  const arm = () => { clearTimeout(timer); timer = setTimeout(dismiss, buttons.length ? 8000 : 5000); };
  close.addEventListener('click', dismiss);
  t.addEventListener('pointerenter', () => clearTimeout(timer));
  t.addEventListener('pointerleave', arm);
  toastsEl.append(t);
  while (toastsEl.children.length > 4) toastsEl.firstChild.remove();
  arm();
}

/* ------------------------------------------------- preferences and sounds */

// Settings live in /etc/kernel.css (what the system does) and /etc/user.css
// (what it looks like). A change is shown at once, before the file round-trips.
const prefOverride = {};
function pref(name, fallback) { return prefOverride[name] !== undefined ? prefOverride[name] : kernelVar('--' + name, fallback); }
async function setPref(name, value, comment = '') {
  prefOverride[name] = String(value);
  const css = await fs.read('/etc/kernel.css').catch(() => ':root {\n}\n');
  await fs.write('/etc/kernel.css', setCssVar(css, name, value, comment));
}
async function editUserCss(fn) {
  const css = await fs.read('/etc/user.css').catch(() => '');
  const next = fn(css);
  if (next !== css) await fs.write('/etc/user.css', next);
  return next;
}

const soundUrls = {};
let lastSound = 0;
function playSound(name) {
  if (pref('system-sounds', 'on') === 'off') return;
  const vol = Math.max(0, Math.min(100, parseFloat(pref('volume', '60')) || 0)) / 100;
  // A theme or user.css can swap a sound: --wors-sound-notify: "/home/user/Music/ping.wav", or none.
  const own = assetValue(kernelVar(`--wors-sound-${name}`));
  if (own && own.none) return;
  if (!vol || !SOUNDS[name] || Date.now() - lastSound < 120) return;
  lastSound = Date.now();
  try {
    if (!soundUrls[name]) soundUrls[name] = URL.createObjectURL(new Blob([wav(SOUNDS[name])], { type: 'audio/wav' }));
    const a = document.createElement('audio');
    a.src = own && own.path ? fs.url(own.path) : soundUrls[name];
    a.volume = vol;
    const p = a.play();
    if (p && p.catch) p.catch(() => {}); // no user gesture yet: browsers keep quiet until there is one
  } catch { /* no audio */ }
}

/* --------------------------------------------------------- notifications */

const NOTES_KEY = `wors-notifications-${machine}`;
let notes = [];
try { notes = JSON.parse(localStorage.getItem(NOTES_KEY) || '[]'); } catch { notes = []; }
let unread = 0;
function saveNotes() { try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes.slice(0, 50))); } catch { /* full */ } }
function addNotification(n) {
  notes.unshift({ id: Date.now() + Math.random(), at: Date.now(), ...n });
  notes = notes.slice(0, 50);
  saveNotes();
  if (!panelEl || panelEl.hidden) unread++;
  updateBadge();
  if (panelEl && !panelEl.hidden) renderPanel();
}
function updateBadge() {
  if (!bellEl) return;
  bellEl.dataset.count = unread > 9 ? '9+' : String(unread);
  bellEl.classList.toggle('wors-has-unread', unread > 0);
  bellEl.setAttribute('aria-label', unread ? `Notifications and quick settings, ${unread} new` : 'Notifications and quick settings');
  if (phoneBellEl) phoneBellEl.hidden = !unread;
}

async function desktop() {
  bootEl.remove();
  document.body.classList.add('wors-booted');

  iconsEl = h('div', { class: 'wors-icons', role: 'list' });
  windowsEl = h('div', { class: 'wors-windows' });
  snapEl = h('div', { class: 'wors-snap-preview', hidden: true });
  const desk = h('div', { id: 'wors-desktop', class: 'wors-desktop' }, phoneHomeHeader(), iconsEl, windowsEl, snapEl);
  desk.addEventListener('pointerdown', (e) => {
    if (e.target === desk || e.target === iconsEl) { closeMenu(); document.querySelectorAll('.wors-icon.wors-selected').forEach((x) => x.classList.remove('wors-selected')); }
  });
  desk.addEventListener('contextmenu', (e) => {
    if (e.target !== desk && e.target !== iconsEl && e.target !== windowsEl) return;
    e.preventDefault();
    desktopMenu(e.clientX, e.clientY);
  });
  desk.addEventListener('dragover', (e) => {
    const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
    if (types.includes('Files') || types.includes('application/x-wors-path')) { e.preventDefault(); desk.classList.add('wors-drop'); }
  });
  desk.addEventListener('dragleave', (e) => { if (e.target === desk || e.target === iconsEl) desk.classList.remove('wors-drop'); });
  desk.addEventListener('drop', async (e) => {
    e.preventDefault();
    desk.classList.remove('wors-drop');
    const from = e.dataTransfer && e.dataTransfer.getData('application/x-wors-path');
    if (from) {
      // Dragged from Files (or another folder): move it onto the Desktop. Hold Ctrl to copy.
      const name = from.split('/').pop();
      if (from.slice(0, from.lastIndexOf('/')) === DESKTOP_DIR) return;
      try {
        if (await fs.exists(`${DESKTOP_DIR}/${name}`)) throw new Error(`${name} is already on the Desktop`);
        await (e.ctrlKey ? fs.copy(from, `${DESKTOP_DIR}/${name}`) : fs.move(from, `${DESKTOP_DIR}/${name}`));
      } catch (err) { toast(err.message, 'wors-toast-error'); }
      return;
    }
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
    for (const f of files) {
      try { await fs.write(`${DESKTOP_DIR}/${f.name}`, f, { parents: true }); } catch (err) { toast(`${f.name}: ${err.status || ''} ${err.message}`, 'wors-toast-error'); }
    }
    if (files.length) toast(`Uploaded ${files.length} file${files.length > 1 ? 's' : ''} to the Desktop via PUT.`);
  });

  const startBtn = h('button', { class: 'wors-start', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Start', title: 'Start (Ctrl+Space)' }, h('span', { class: 'wors-start-logo', 'aria-hidden': 'true' }, 'W'), h('span', { class: 'wors-start-label' }, 'WOrS'));
  startBtnEl = startBtn;
  startBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  tasksEl = h('div', { class: 'wors-tasks', role: 'group', 'aria-label': 'Running apps' });
  clockEl = h('button', { class: 'wors-clock', type: 'button', title: 'GET /sys/time', 'aria-label': 'Clock and calendar' }, '--:--');
  clockEl.addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });
  netEl = h('span', { class: 'wors-tray-net', title: '' });
  battEl = h('span', { class: 'wors-tray-battery', hidden: true });
  volEl = h('span', { class: 'wors-tray-volume', 'aria-hidden': 'true' });
  statusBtnEl = h('button', { class: 'wors-tray-status', type: 'button', 'aria-label': 'Quick settings', title: 'Quick settings (Alt+N)' }, netEl, volEl, battEl);
  statusBtnEl.addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });
  bellEl = h('button', { class: 'wors-tray-bell', type: 'button', 'aria-label': 'Notifications and quick settings', title: 'Notifications (Alt+N)', 'data-count': '0' }, h('span', { 'aria-hidden': 'true' }, '🔔'));
  bellEl.addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });
  kernelTrayEl = h('span', { class: 'wors-tray-kernel', title: `Kernel ${VERSION}, machine "${machine}"${HOST ? `, on ${hostLabel()}` : ''}` }, machine === 'main' ? '🧠' : '📦');
  trayEl = h('div', { class: 'wors-tray' }, statusBtnEl, kernelTrayEl, clockEl, bellEl);
  const taskbar = h('div', { class: 'wors-taskbar', role: 'toolbar', 'aria-label': 'Taskbar' }, startBtn, tasksEl, trayEl);
  taskbar.addEventListener('contextmenu', (e) => { if (e.target === taskbar || e.target === tasksEl) { e.preventDefault(); taskbarMenu(e.clientX, e.clientY); } });
  menuEl = h('div', { class: 'wors-menu', role: 'dialog', 'aria-label': 'Start', hidden: true });
  panelEl = h('div', { class: 'wors-panel', role: 'dialog', 'aria-label': 'Notifications and quick settings', hidden: true });
  dimEl = h('div', { class: 'wors-dim', 'aria-hidden': 'true' });
  procTableEl = h('div', { id: 'wors-proctable', class: 'wors-proctable', 'aria-hidden': 'true' },
    h('div', { class: 'process', 'data-pid': '1', 'data-name': 'init' }, 'init'));
  toastsEl = h('div', { class: 'wors-toasts', 'aria-live': 'polite' });
  document.body.append(desk, taskbar, ...phoneChrome(), menuEl, panelEl, procTableEl, toastsEl, dimEl);
  document.addEventListener('pointerdown', (e) => {
    if (!menuEl.contains(e.target) && !startBtn.contains(e.target) && !e.target.closest('.wors-phone-search') && !(ctxEl && ctxEl.contains(e.target))) closeMenu();
    if (ctxEl && !ctxEl.contains(e.target)) closeCtx();
    if (!panelEl.hidden && !panelEl.contains(e.target) && !e.target.closest('.wors-tray, .wors-statusbar') && !(ctxEl && ctxEl.contains(e.target))) closePanel();
    if (switcher && !switcher.el.contains(e.target)) closeSwitcher(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (switcher) closeSwitcher(false);
      else if (ctxEl) closeCtx();
      else { closeMenu(); closePanel(); closeRecents(); closeOverlay(); }
    }
    if (locked) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.closest && e.target.closest('.wors-menu, .wors-context, .wors-panel')) moveFocus(e);
    const name = hotkeyName(e);
    if (name && hotkey(name)) e.preventDefault();
  });
  document.addEventListener('keyup', (e) => { if (e.key === 'Alt') altUp(); });
  // Chrome, not a web page: no browser menu on the taskbar, title bars and the like (text boxes keep theirs).
  document.addEventListener('contextmenu', (e) => {
    if (!e.defaultPrevented && !(e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]'))) e.preventDefault();
  });
  applyBrightness();

  W.on(onKernelMessage);
  window.addEventListener('blur', () => setTimeout(() => {
    const a = document.activeElement;
    if (a && a.tagName === 'IFRAME') { const w = a.closest('.wors-window'); if (w) focusWin(+w.dataset.pid); }
  }));
  window.addEventListener('beforeunload', (e) => {
    if (!shuttingDown && !NESTED && !HOST && wins.size > 0) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('resize', debounce(() => { if (!phone) for (const [, w] of wins) clampToScreen(w.el); }, 150));
  watchPhoneMode();

  applyShell();
  tick();
  schedule();
  trayStatus();
  updateBadge();
  loadThemeState();
  if (!KIOSK && sessionStorage.getItem('wors-locked') === '1') lock(true);

  if (KIOSK) {
    await proc.spawn({ name: KIOSK_TITLE, title: KIOSK_TITLE, entry: KIOSK, icon: '📦' });
    return;
  }

  await refreshApps();
  await refreshDesktopFiles();
  if (!NESTED && machine === 'main' && !localStorage.getItem('wors-setup-done') && !localStorage.getItem('wors-welcomed')) await firstRunSetup();
  else if (!locked) playSound('startup');
  const restored = await restoreSession();
  if (HOST) storageNotice(toast); // a live USB with nowhere to keep files says so
  if (!locked) { await startupItems(); runScripts(); }
  if (kernelVar('--wapp-mode') === 'shared') {
    toast('Shared kernel mode is on. Apps will share one copy of WOrS. This is efficient, sensible, and not the WOrS way.');
  }
  if (!localStorage.getItem('wors-welcomed')) {
    localStorage.setItem('wors-welcomed', '1');
    if (!restored) W.open('/home/user/README.md').catch(() => {});
  }
  if (!NESTED && machine === 'main') {
    setTimeout(autoUpdate, 20000);
    setInterval(autoUpdate, 24 * 3600 * 1000);
    startChat();
  }
}

/* ------------------------------------------------------------------ chat */

const CHAT_ENTRY = 'apps/chat/index.html';
let chat = null; // the chat service (os/chat.js), once Chat has been set up
let chatStarting = null;

/** Starts the chat service if Chat has ever been turned on. Before that its code isn't even downloaded. */
function startChat() {
  if (KIOSK || NESTED || machine !== 'main') return null;
  return (chatStarting ||= (async () => {
    // Listed from the top, so a machine without Chat doesn't log a 404.
    for (const [dir, name] of [['/home/user', '.config'], ['/home/user/.config', 'chat']]) {
      if (!(await fs.list(dir)).some((e) => e.name === name)) { chatStarting = null; return; }
    }
    const { createChat, chatBackends } = await import('./chat.js'); // a bundle of its own: see scripts/build.mjs
    const installed = chatBackends({ fs, npm: W.npm });
    chat = createChat({
      fs, backends: Object.fromEntries(installed.names.map((name) => [name, () => installed.load(name)])), WebSocket, fetch, log: (e) => console.error('chat:', e),
      isLocked: () => locked,
      isWatching: (person) => !document.hidden && !locked && [...wins.values()].some((w) => w.proc.entry === CHAT_ENTRY && w.el.classList.contains('wors-focused') && w.titleText.textContent === `Chat: ${person.name}`),
      notify: ({ title, body, person }) => toast(body, 'wors-toast-chat', title, { notification: { title, icon: '💬' }, icon: '💬', actions: locked ? [] : [{ label: 'Open', action: () => openChat(person) }] }),
    });
    await chat.start();
  })().catch((e) => { chatStarting = null; console.error('chat:', e); }));
}

// Offline when the service was needed? Its code may not have downloaded, so this tries again.
addEventListener('online', () => { if (chat) chat.wake(); else startChat(); });

/** Brings up a conversation, in the Chat window that's already open if there is one. */
async function openChat(person) {
  const open = [...wins].find(([, w]) => w.proc.entry === CHAT_ENTRY);
  if (!open) { await W.run('chat', { person: person.key }); return; }
  restore(open[0]);
  focusWin(open[0]);
  open[1].el.querySelector('iframe').contentWindow.postMessage({ wors: 'chat-open', person: person.key }, location.origin);
}

/* -------------------------------------------------------------- updates */

// --auto-update in /etc/kernel.css: notify | install | off.
async function autoUpdate() {
  const policy = kernelVar('--auto-update', 'notify');
  if (policy === 'off') return;
  let u;
  try { u = await W.update.check(); } catch { return; } // offline, or GitHub is having a day
  if (!u.available) return;
  const tag = u.latest.tag;
  if (policy === 'install' && u.canInstall) {
    if (localStorage.getItem('wors-update-installed') === tag) return;
    try {
      await W.update.install(tag); // the kernel announces it with a notification
      localStorage.setItem('wors-update-installed', tag);
    } catch (e) { toast(`Couldn't install WOrS ${tag}: ${e.message}`, 'wors-toast-error', 'Update failed'); }
    return;
  }
  if (localStorage.getItem('wors-update-notified') === tag) return;
  localStorage.setItem('wors-update-notified', tag);
  toast(`WOrS ${tag} is out (you have ${u.current}). Open Settings > Updates to install it.`, '', '426 Upgrade Required');
}

/* ------------------------------------------------------- tray: net, power */

async function trayStatus() {
  // On bare metal the host knows better than navigator.onLine: wired, Wi-Fi or offline.
  // The icon lives in the Quick settings button, whose network tile opens Settings > Network.
  let hostNet = false;
  if (HOST) watchNetwork(netEl, { onUpdate: (s) => { hostNetStatus = s; } }).then((ok) => { hostNet = ok; });
  const net = () => {
    if (hostNet) return;
    netEl.textContent = navigator.onLine ? '📶' : '🚫';
    netEl.title = navigator.onLine ? 'Online. The OS works offline too, apart from the internet.' : 'Offline. Your OS still works; the internet doesn\'t.';
    if (panelEl && !panelEl.hidden) renderPanel();
  };
  net();
  volumeIcon();
  addEventListener('online', () => { net(); toast('Back online.'); });
  addEventListener('offline', () => { net(); toast('You are offline. WOrS keeps running: the kernel is local.'); });
  if (navigator.getBattery) {
    try {
      const b = await navigator.getBattery();
      battery = b;
      const upd = () => {
        const pct = Math.round(b.level * 100);
        battEl.hidden = b.charging && pct === 100 && !HOST;
        battEl.textContent = `${b.charging ? '⚡' : pct <= 15 ? '🪫' : '🔋'}${pct}%`;
        battEl.title = `Battery ${pct}%${b.charging ? ', charging' : ''} (navigator.getBattery())`;
        if (panelEl && !panelEl.hidden) renderPanel();
      };
      upd();
      b.addEventListener('levelchange', upd);
      b.addEventListener('chargingchange', upd);
    } catch { /* no battery API */ }
  }
}

function volumeIcon() {
  if (!volEl) return;
  const v = parseFloat(pref('volume', '60')) || 0;
  volEl.textContent = pref('system-sounds', 'on') === 'off' || !v ? '🔇' : v < 40 ? '🔈' : v < 75 ? '🔉' : '🔊';
}

/* ------------------------------------------------------------- brightness */

// Brightness belongs to this screen, not to the machine, so it lives in localStorage.
function brightness() { return Math.max(20, Math.min(100, parseFloat(localStorage.getItem('wors-brightness') || '100') || 100)); }
function applyBrightness() {
  if (!dimEl) return;
  dimEl.style.opacity = String((100 - brightness()) / 100 * 0.85);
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
  const order = ['Files', 'Terminal', 'Browser', 'App Store', 'Notepad', 'Code', 'Photos', 'Media Player', 'Task Manager', 'Settings', 'Assistant'];
  loaded.sort((a, b) => {
    const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name);
  });
  apps = loaded;
  renderIcons();
}

async function refreshDesktopFiles() {
  try { deskFiles = (await fs.list(DESKTOP_DIR)).filter((e) => !e.name.startsWith('.')); } catch { deskFiles = []; }
  renderIcons();
}

const FILE_ICONS = { dir: '📁', wapp: '🚀', txt: '📄', md: '📄', css: '🎨', js: '📜', json: '🧾', html: '🌐', png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', svg: '🖼️', webp: '🖼️', mp3: '🎵', wav: '🎵', ogg: '🎵', flac: '🎵', m4a: '🎵', mp4: '🎬', webm: '🎬', mov: '🎬', zip: '🗜️', pdf: '📕' };

/**
 * An app's icon: its own, unless a theme or user.css says otherwise with
 * --wors-icon-<app>: "🐚" (any text) or "/home/user/Pictures/shell.png" (an image).
 */
function appGlyph(name, fallback = '🗔') {
  const v = assetValue(kernelVar(`--wors-icon-${slug(name)}`));
  if (!v || v.none) return fallback;
  if (v.path) return h('img', { class: 'wors-icon-img', src: fs.url(v.path), alt: '' });
  return v.text;
}

/* ------------------------------------------------------------- the shell */

/**
 * Reads the layout variables (os/theme.css lists them) after a theme or
 * user.css loads, and turns them into attributes CSS can select on, plus the
 * order of the title-bar buttons.
 */
function applyShell() {
  const b = document.body.dataset;
  b.taskbar = kernelVar('--wors-taskbar-position', 'bottom') === 'top' ? 'top' : 'bottom';
  b.start = kernelVar('--wors-start-style', 'list') === 'grid' ? 'grid' : 'list';
  b.titleButtonsSide = kernelVar('--wors-title-buttons-side', 'right') === 'left' ? 'left' : 'right';
  b.desktopIcons = kernelVar('--wors-desktop-icons', 'show') === 'hide' ? 'hide' : 'show';
  for (const [, w] of wins) orderButtons(w.el);
  renderIcons();
  for (const [, w] of wins) {
    w.el.querySelector('.wors-title-icon').replaceChildren(appGlyph(w.proc.name, w.proc.icon || '🗔'));
    w.task.querySelector('.wors-task-icon').replaceChildren(appGlyph(w.proc.name, w.proc.icon || '🗔'));
  }
}
function orderButtons(el) {
  const list = titleButtons(kernelVar('--wors-title-buttons'));
  for (const name of ['minimize', 'maximize', 'close']) {
    const btn = el.querySelector(`.wors-win-${name === 'minimize' ? 'min' : name === 'maximize' ? 'max' : 'close'}`);
    if (!btn) continue;
    const i = list.indexOf(name);
    btn.hidden = i < 0;
    btn.style.order = String(i);
  }
}

/** /etc/startup.json: apps and files to open when you sign in. */
async function startupItems() {
  const items = parseStartup(await fs.read(STARTUP_FILE).catch(() => ''));
  for (const it of items) {
    const a = apps.find((x) => x.name.toLowerCase() === it.toLowerCase() || slug(x.name) === slug(it));
    try { if (a) launchApp(a); else await W.open(it); } catch (e) { toast(`${STARTUP_FILE}: ${it}: ${e.message}`, 'wors-toast-error'); }
  }
}

/**
 * JS snippets: /etc/user.d/*.js. Off unless /etc/user.d/scripts.json lists
 * the file with the SHA-256 of the text you approved (Settings asks first),
 * so a file that changes after you said yes doesn't run. They are code: they
 * run in the shell with all of its power.
 */
const ranScripts = new Set();
async function runScripts() {
  let approved = {};
  try { approved = await fs.readJson(SCRIPTS_FILE); } catch { return; }
  for (const [file, hash] of Object.entries(approved || {})) {
    if (!/^[\w.-]+\.js$/.test(file) || ranScripts.has(`${file}:${hash}`)) continue;
    const text = await fs.read(`${SNIPPETS_DIR}/${file}`).catch(() => null);
    if (text === null) continue;
    if ((await sha256(text)) !== hash) { toast(`${SNIPPETS_DIR}/${file} changed since you turned it on, so it didn't run. Turn it on again in Settings.`, 'wors-toast-error'); continue; }
    ranScripts.add(`${file}:${hash}`);
    try { (0, eval)(`(async () => {\n${text}\n})().catch((e) => console.error('${file}:', e));\n//# sourceURL=${file}`); } catch (e) { toast(`${file}: ${e.message}`, 'wors-toast-error'); }
  }
}

function iconButton({ glyph, label, title, dataApp, open, menu }) {
  const b = h('button', { class: 'wors-icon', type: 'button', role: 'listitem', 'data-app': dataApp, title },
    h('span', { class: 'wors-icon-glyph' }, glyph), h('span', { class: 'wors-icon-label' }, label));
  let menuAt = 0; // when the long-press menu opened, so the tap that ends it doesn't also open the app
  const showMenu = (x, y) => {
    if (Date.now() - menuAt < 700) return;
    menuAt = Date.now();
    select();
    contextMenu(x, y, menu());
  };
  const select = () => { document.querySelectorAll('.wors-icon.wors-selected').forEach((x) => x.classList.remove('wors-selected')); b.classList.add('wors-selected'); };
  b.addEventListener('click', () => {
    if (!phone) return select();
    if (Date.now() - menuAt < 700) return;
    open();
  });
  b.addEventListener('dblclick', () => { if (!phone) open(); });
  b.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); open(); } });
  b.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); showMenu(e.clientX, e.clientY); });
  longPress(b, (x, y) => showMenu(x, y));
  return b;
}

/** Lets an icon be dragged into Files (or anywhere else that takes a WOrS path). */
function draggablePath(p, el) {
  if (phone) return el;
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/x-wors-path', p);
    e.dataTransfer.setData('text/plain', p);
    e.dataTransfer.effectAllowed = 'copyMove';
  });
  return el;
}

/** Calls fn(x, y) when a finger (or a patient mouse, in phone mode) stays put on el for half a second. */
function longPress(el, fn) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.pointerType === 'mouse' && !phone)) return;
    const sx = e.clientX, sy = e.clientY;
    const done = () => {
      clearTimeout(timer);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', done);
      el.removeEventListener('pointercancel', done);
      el.removeEventListener('pointerleave', done);
    };
    const move = (ev) => { if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 10) done(); };
    const timer = setTimeout(() => { done(); fn(sx, sy); }, 500);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', done);
    el.addEventListener('pointercancel', done);
    el.addEventListener('pointerleave', done);
  });
}

function renderIcons() {
  if (!iconsEl) return;
  const appIcons = apps.map((a) => iconButton({
    glyph: appGlyph(a.name, a.icon || '🗔'), label: a.name, dataApp: slug(a.name),
    title: `${a.name}${a.bundled ? ' (bundles its own WOrS, ' + (a.size || '2.4 GB') + ')' : ''}`,
    open: () => launchApp(a),
    menu: () => [
      { label: 'Open', icon: '▶️', action: () => launchApp(a) },
      { label: a.bundled ? 'Open with the shared kernel' : 'Open', icon: '🧠', action: () => W.launch(a.path, { bundled: false }), hidden: !a.bundled },
      '-',
      { label: 'Show .wapp file', icon: '🧾', action: () => W.run('notepad', { path: a.path }) },
      { label: a.system ? 'Uninstall (system app)' : 'Uninstall', icon: '🗑️', disabled: !!a.system, action: () => uninstall(a) },
    ],
  }));
  const fileIcons = deskFiles.map((e) => {
    const p = `${DESKTOP_DIR}/${e.name}`;
    const ext = (e.name.split('.').pop() || '').toLowerCase();
    return draggablePath(p, iconButton({
      glyph: e.type === 'dir' ? FILE_ICONS.dir : FILE_ICONS[ext] || '📄', label: e.name, dataApp: 'file',
      title: e.type === 'dir' ? e.name : `${e.name}\n${W.fmtBytes(e.size)}`,
      open: () => W.open(p).catch((err) => toast(err.message, 'wors-toast-error')),
      menu: () => [
        { label: 'Open', icon: '▶️', action: () => W.open(p) },
        ...(e.type === 'file' ? W.handlersFor(p).map(([n, fn]) => ({ label: `Open with ${n}`, icon: '↪️', action: fn })) : []),
        ...(e.type === 'file' && W.IMAGE_EXT.test(p) ? [{ label: 'Set as wallpaper', icon: '🖼️', action: () => setWallpaper(p) }] : []),
        '-',
        { label: 'Rename…', icon: '✏️', action: async () => { const n = await W.ask('New name:', e.name); if (n && n !== e.name) await fs.move(p, `${DESKTOP_DIR}/${n}`).catch((err) => toast(err.message, 'wors-toast-error')); } },
        { label: 'Move to Trash', icon: '🗑️', action: () => trashWithUndo(p) },
        '-',
        { label: 'Properties', icon: 'ℹ️', action: () => W.properties(p) },
      ],
    }));
  });
  const trashIcon = iconButton({
    glyph: '🗑️', label: 'Trash', dataApp: 'trash', title: 'Trash (a folder: /home/user/.Trash)',
    open: () => W.run('files', { path: W.TRASH }),
    menu: () => [
      { label: 'Open', icon: '▶️', action: () => W.run('files', { path: W.TRASH }) },
      { label: 'Empty Trash', icon: '🔥', action: async () => { if (await W.confirm('Permanently delete everything in the Trash? This cannot be undone.', { title: 'Empty Trash', ok: 'Empty Trash', danger: true })) { await W.emptyTrash(); toast('Trash emptied with a series of DELETE requests.'); } } },
    ],
  });
  iconsEl.replaceChildren(...appIcons, trashIcon, ...fileIcons);
}

function launchApp(a, extra = {}) {
  closeMenu();
  if (phone && !Object.keys(extra).length) {
    // Phones don't open a second copy when you tap an icon; they take you back to the first.
    const running = [...wins.values()].filter((w) => w.proc.name === a.name).sort((x, y) => (+y.el.style.zIndex || 0) - (+x.el.style.zIndex || 0))[0];
    if (running) { phoneStack = [...phoneStack.filter((x) => x !== running.proc.pid), running.proc.pid]; return showApp(running.proc.pid); }
  }
  if (wins.size >= cssMs('--max-processes', 64)) {
    toast('429 Too Many Requests: --max-processes reached. Edit /etc/kernel.css if you disagree.', 'wors-toast-error');
    return;
  }
  W.launch(a.path, extra).catch((e) => toast(`${e.status || ''} ${e.message}`, 'wors-toast-error'));
}

/** Move to the Trash, with an Undo button on the toast. */
async function trashWithUndo(p) {
  const name = p.split('/').pop();
  const inTrash = await W.trash(p);
  toast(`Moved "${name}" to the Trash.`, '', '', { actions: [{ label: 'Undo', action: async () => { await W.restoreFromTrash(inTrash); } }] });
}

async function uninstall(a) {
  if (a.system) return;
  if (!(await W.confirm(`Uninstall ${a.name}? Its files in /apps go too. Your documents stay.`, { title: 'Uninstall', ok: 'Uninstall', danger: true }))) return;
  try {
    await fs.rm(a.path);
    if (a.entry && a.entry.startsWith('fs:/apps/')) await fs.rm('/apps/' + a.entry.slice(9).split('/')[0], { recursive: true }).catch(() => {});
    toast(`${a.name} uninstalled. ${a.bundled ? '2.4 GB freed. (Not really.)' : ''}`);
  } catch (e) { toast(e.message, 'wors-toast-error'); }
}

async function setWallpaper(p) {
  let css = await fs.read('/etc/user.css').catch(() => '');
  css = css.replace(/\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/, '');
  css += `/* wors:wallpaper */\n:root { --wors-bg: url("${fs.url(p)}") center / cover no-repeat, #111; }\n/* /wors:wallpaper */\n`;
  await fs.write('/etc/user.css', css);
  toast('Wallpaper set. It\'s a line in /etc/user.css.');
}

/* --------------------------------------------------------- context menus */

function closeCtx() { if (ctxEl) { ctxEl.remove(); ctxEl = null; } }
/**
 * A menu at (x, y): items are { label, icon, action, hint, disabled, hidden, danger } or '-'.
 * { above: true } opens it upwards from y (for buttons along the bottom), { alignRight: true } leftwards from x.
 */
function contextMenu(x, y, items, { above = false, alignRight = false } = {}) {
  closeCtx();
  if (!above) closeMenu();
  const m = h('div', { class: 'wors-context', role: 'menu' });
  for (const it of items) {
    if (it === '-') { m.append(h('div', { class: 'wors-menu-sep', role: 'separator' })); continue; }
    if (!it || it.hidden) continue;
    const b = h('button', { class: 'wors-menu-item' + (it.danger ? ' wors-menu-danger' : ''), type: 'button', role: 'menuitem', disabled: !!it.disabled },
      h('span', { class: 'wors-menu-icon', 'aria-hidden': 'true' }, it.icon || ''), h('span', { class: 'wors-menu-label' }, it.label),
      it.hint ? h('span', { class: 'wors-menu-hint' }, it.hint) : null);
    b.addEventListener('click', () => { closeCtx(); Promise.resolve(it.action()).catch((e) => toast(e.message, 'wors-toast-error')); });
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  const left = alignRight ? x - r.width : x;
  const top = above ? y - r.height : y;
  m.style.left = Math.max(6, Math.min(left, innerWidth - r.width - 6)) + 'px';
  m.style.top = Math.max(6, Math.min(top, innerHeight - r.height - 6)) + 'px';
  ctxEl = m;
  const first = m.querySelector('.wors-menu-item:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
}

function desktopMenu(x, y) {
  contextMenu(x, y, [
    { label: 'Open Terminal', icon: '🖥️', action: () => W.run('terminal', { cwd: DESKTOP_DIR }) },
    { label: 'Open Files', icon: '📁', action: () => W.run('files', { path: DESKTOP_DIR }) },
    '-',
    { label: 'New folder', icon: '📁', action: async () => { const n = await W.ask('Folder name:', 'New folder'); if (n) await fs.mkdir(`${DESKTOP_DIR}/${n}`, { parents: true }); } },
    { label: 'New text file', icon: '📝', action: async () => { const n = await W.ask('File name:', 'note.txt'); if (n) { await fs.write(`${DESKTOP_DIR}/${n}`, '', { parents: true }); W.run('notepad', { path: `${DESKTOP_DIR}/${n}` }); } } },
    '-',
    { label: 'Get more apps', icon: '🛍️', action: () => W.run('store') },
    { label: 'Change wallpaper…', icon: '🖼️', action: () => W.run('settings', { tab: 'appearance' }) },
    { label: 'Edit /etc/user.css', icon: '🎨', action: () => W.run('notepad', { path: '/etc/user.css' }) },
    { label: 'Settings', icon: '⚙️', action: () => W.run('settings') },
  ]);
}

function taskbarMenu(x, y) {
  contextMenu(x, y, [
    { label: 'Task Manager', icon: '📊', action: () => W.run('taskmgr') },
    { label: 'Notifications and quick settings', icon: '🔔', hint: 'Alt+N', action: openPanel },
    { label: 'Keyboard shortcuts', icon: '⌨️', hint: 'Alt+/', action: showShortcuts },
    '-',
    { label: 'Show desktop', icon: '🖥️', action: () => { for (const pid of wins.keys()) minimize(pid); } },
    { label: 'Close all windows', icon: '✖️', action: async () => { for (const pid of [...wins.keys()]) await closeWin(pid); } },
  ]);
}

/* -------------------------------------------------------- start / launcher */

let fileIndex = null;
let fileIndexAt = 0;
async function getFileIndex() {
  if (fileIndex && Date.now() - fileIndexAt < 15000) return fileIndex;
  fileIndex = await W.walk('/home/user', { maxDepth: 6, includeDirs: true, skipHidden: true });
  fileIndexAt = Date.now();
  return fileIndex;
}

function closeMenu() {
  if (!menuEl || menuEl.hidden) return;
  menuEl.hidden = true;
  if (startBtnEl) startBtnEl.setAttribute('aria-expanded', 'false');
}

// What the start menu finds besides apps and files: Settings pages and things to do.
const SETTINGS_PAGES = [
  ['Appearance', 'appearance', '🎨', 'theme dark light mode accent colour color wallpaper background presets user.css'],
  ['Accessibility', 'accessibility', '♿', 'text size font scale zoom bigger high contrast reduced motion animation screen reader'],
  ['Date & time', 'datetime', '🕒', 'clock 24-hour 12-hour seconds date format time'],
  ['Sound & notifications', 'sound', '🔔', 'volume sounds mute audio do not disturb dnd notifications'],
  ['Default apps', 'defaults', '↪️', 'open with default apps file types associations'],
  ['Kernel', 'kernel', '🧠', 'kernel.css phone mode bundled shared processes'],
  ['Storage', 'storage', '💾', 'disk space backup restore factory reset'],
  ['Updates', 'updates', '⬆️', 'update upgrade version release'],
  ['About this system', 'about', 'ℹ️', 'about version system information hardware browser'],
];
function systemActions() {
  return [
    ['Lock', '🔒', () => lock(), 'lock screen away'],
    ['Sleep', '🌙', sleepNow, 'sleep suspend standby'],
    ['Restart', '🔄', reboot, 'restart reboot'],
    ['Shut down', '⏻', shutdown, 'shut down shutdown power off turn off'],
    ['Sign out', '🚪', signOut, 'sign out log out logout log off'],
    ['Keyboard shortcuts', '⌨️', showShortcuts, 'keyboard shortcuts hotkeys keys help'],
    [isDark() ? 'Switch to light mode' : 'Switch to dark mode', '🌓', toggleDark, 'dark mode light mode theme night'],
    [pref('do-not-disturb', 'off') === 'on' ? 'Turn off Do not disturb' : 'Turn on Do not disturb', '🔕', toggleDnd, 'do not disturb dnd quiet focus notifications'],
    ['Notifications and quick settings', '🔔', openPanel, 'notifications quick settings volume brightness wifi battery calendar'],
  ];
}
const matches = (q, text) => q.split(/\s+/).every((w) => text.includes(w));

function toggleMenu() {
  if (!menuEl.hidden) return closeMenu();
  closeCtx();
  closePanel();
  const item = (label, icon, fn, cls = '', sub = '') => {
    const b = h('button', { class: `wors-menu-item ${cls}`, type: 'button' }, h('span', { class: 'wors-menu-icon', 'aria-hidden': 'true' }, icon),
      h('span', { class: 'wors-menu-label' }, label, sub ? h('small', { class: 'wors-menu-sub' }, sub) : null));
    b.addEventListener('click', () => { closeMenu(); Promise.resolve(fn()).catch((e) => toast(e.message, 'wors-toast-error')); });
    return b;
  };
  const search = h('input', { class: 'wors-menu-search', type: 'search', placeholder: 'Search apps, files, settings, the web…', 'aria-label': 'Search', spellcheck: 'false', autocomplete: 'off' });
  const results = h('div', { class: 'wors-menu-apps', role: 'group', 'aria-label': 'Apps' });
  const extras = h('div', { class: 'wors-menu-extras' },
    item('Run…', '▶️', async () => {
      const t = await W.ask('Open a path, an app name, or a URL:', '/home/user');
      if (!t) return;
      const a = apps.find((x) => x.name.toLowerCase() === t.toLowerCase());
      if (a) return launchApp(a);
      return W.open(t);
    }),
    item('Kernel panic', '🫖', () => req('POST', 'sys/panic', { body: { reason: 'User clicked "Kernel panic" in the start menu. On purpose.' } })));
  const account = h('button', { class: 'wors-menu-account', type: 'button', 'aria-haspopup': 'menu', title: 'Account' },
    h('span', { class: 'wors-avatar', 'aria-hidden': 'true' }, '👤'), h('span', {}, 'user'));
  account.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = account.getBoundingClientRect();
    contextMenu(r.left, r.top - 4, [
      { label: 'Lock', icon: '🔒', hint: 'Alt+L', action: () => { closeMenu(); lock(); } },
      { label: 'Sign out', icon: '🚪', action: () => { closeMenu(); signOut(); } },
      '-',
      { label: 'Settings', icon: '⚙️', action: () => { closeMenu(); W.run('settings'); } },
      { label: 'Keyboard shortcuts', icon: '⌨️', hint: 'Alt+/', action: () => { closeMenu(); showShortcuts(); } },
      { label: 'About this system', icon: 'ℹ️', action: () => { closeMenu(); W.run('settings', { tab: 'about' }); } },
    ], { above: true });
  });
  const settingsBtn = h('button', { class: 'wors-menu-round', type: 'button', 'aria-label': 'Settings', title: 'Settings' }, '⚙️');
  settingsBtn.addEventListener('click', () => { closeMenu(); W.run('settings'); });
  const power = h('button', { class: 'wors-menu-round wors-menu-power-btn', type: 'button', 'aria-label': 'Power', 'aria-haspopup': 'menu', title: 'Power' }, '⏻');
  power.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = power.getBoundingClientRect();
    powerMenu(r.right, r.top - 4);
  });
  const footer = h('div', { class: 'wors-menu-footer' }, account, h('span', { class: 'wors-grow' }), settingsBtn, power);

  const renderApps = () => results.replaceChildren(...apps.map((a) => item(a.name, appGlyph(a.name, a.icon || '🗔'), () => launchApp(a))));
  const runSearch = async () => {
    const raw = search.value.trim();
    const q = raw.toLowerCase();
    if (!q) return renderApps();
    const hits = [];
    const named = apps.filter((a) => matches(q, a.name.toLowerCase()));
    named.sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name));
    for (const a of named) hits.push(item(a.name, appGlyph(a.name, a.icon || '🗔'), () => launchApp(a), '', 'App'));
    for (const [label, tab, icon, words] of SETTINGS_PAGES) {
      if (matches(q, `${label} ${words} settings`.toLowerCase())) hits.push(item(label, icon, () => W.run('settings', { tab }), '', 'Settings'));
    }
    for (const [label, icon, fn, words] of systemActions()) {
      if (matches(q, `${label} ${words}`.toLowerCase())) hits.push(item(label, icon, fn, '', 'System'));
    }
    const idx = await getFileIndex().catch(() => []);
    for (const f of idx.filter((x) => matches(q, x.path.split('/').pop().toLowerCase())).slice(0, 8)) {
      hits.push(item(f.path.split('/').pop(), f.type === 'dir' ? '📁' : '📄', () => W.open(f.path), '', f.path));
    }
    hits.push(item(`Search the web for "${raw}"`, '🔎', () => W.run('browser', { url: raw })));
    hits.push(item(`Run "${raw}" in Terminal`, '🖥️', () => W.run('terminal', { run: raw })));
    if (search.value.trim() !== raw) return;
    hits[0].classList.add('wors-menu-first');
    results.replaceChildren(...hits);
  };
  const doSearch = debounce(runSearch, 120);
  search.addEventListener('input', doSearch);
  search.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    // Search for what is typed now, not what was typed 120 ms ago: a quick "writer" + Enter opens Writer, not Files.
    e.preventDefault();
    await runSearch();
    const first = results.querySelector('.wors-menu-item');
    if (first && !menuEl.hidden) first.click();
  });
  menuEl.replaceChildren(
    h('div', { class: 'wors-menu-header' }, h('span', { class: 'wors-menu-title' }, 'Start'), h('span', { class: 'wors-menu-version' }, `WOrS ${VERSION}${HOST ? ` · ${hostLabel()}` : ''}`)),
    search, results, h('div', { class: 'wors-menu-sep' }), extras, h('div', { class: 'wors-menu-sep' }), footer);
  renderApps();
  menuEl.hidden = false;
  if (startBtnEl) startBtnEl.setAttribute('aria-expanded', 'true');
  search.focus();
  getFileIndex().catch(() => {});
}

/** Up and down arrows walk the items of a menu, wrapping around. */
function moveFocus(e) {
  if (e.target.matches && e.target.matches('input[type=range], select, textarea')) return;
  const root = e.target.closest('.wors-menu, .wors-context');
  if (!root) return;
  const items = [...root.querySelectorAll('.wors-menu-search, .wors-menu-item:not(:disabled), .wors-menu-account, .wors-menu-round')].filter((x) => x.offsetParent !== null);
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
  items[next].focus();
}

function powerMenu(x, y) {
  contextMenu(x, y, [
    { label: 'Lock', icon: '🔒', hint: 'Alt+L', action: () => { closeMenu(); lock(); } },
    { label: 'Sleep', icon: '🌙', action: () => { closeMenu(); sleepNow(); } },
    { label: 'Sign out', icon: '🚪', action: () => { closeMenu(); signOut(); } },
    '-',
    { label: 'Restart', icon: '🔄', action: () => { closeMenu(); reboot(); } },
    { label: 'Shut down', icon: '⏻', danger: true, action: () => { closeMenu(); shutdown(); } },
  ], { above: true, alignRight: true });
}

/**
 * Restart, Shut down and Sign out close every window. If any of them holds
 * unsaved work (a title ending in " •", as for closing one window), ask once,
 * naming them.
 */
async function okToEndSession(verb) {
  const dirty = [...wins.values()].map((w) => w.proc.title || '').filter((t) => t.endsWith(' •')).map((t) => t.slice(0, -2));
  if (!dirty.length) return true;
  return W.confirm(`${dirty.length === 1 ? 'This window has' : 'These windows have'} unsaved changes:\n${dirty.map((t) => `• ${t}`).join('\n')}\n\n${verb} anyway, and lose them?`,
    { title: 'Unsaved changes', ok: `${verb} anyway`, danger: true });
}

async function reboot(ask = true) {
  if (ask !== false && !(await okToEndSession('Restart'))) return;
  shuttingDown = true;
  await saveSessionNow();
  if (HOST) { hostPower('reboot'); return; }
  sessionStorage.setItem('wors-fastboot', '1');
  location.reload();
}

async function signOut() {
  if (!(await okToEndSession('Sign out'))) return;
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem('wors-locked');
  reboot(false);
}

async function hostPower(action) {
  try { await fetch(base + `_host/${action}`, { method: 'POST', headers: { 'X-WOrS-Host': '1' } }); } catch { /* the machine is probably already off */ }
}

async function shutdown() {
  if (!(await okToEndSession('Shut down'))) return;
  shuttingDown = true;
  sessionStorage.removeItem('wors-locked');
  await saveSessionNow();
  await Promise.all([...wins.keys()].map((pid) => proc.kill(pid).catch(() => {})));
  document.body.replaceChildren(h('div', { class: 'wors-shutdown' },
    h('div', { class: 'wors-shutdown-text' }, HOST ? 'Shutting down…' : 'It is now safe to close your tab.'),
    HOST ? null : h('button', { class: 'wors-shutdown-button', type: 'button', onclick: () => location.reload() }, 'Turn on')));
  if (HOST) { await sleep(800); hostPower('poweroff'); }
}

/* --------------------------------------------- lock screen, sleep, overlays */

let locked = false;
let lockEl = null;
let lockTimer = null;
let inerted = [];

/**
 * Lock the screen. WOrS has no passwords (you sign in with OAuth, to
 * yourself), so this is a privacy screen: it hides your windows until you
 * come back. It survives a reload of the tab.
 */
function lock(silent = false) {
  if (locked || KIOSK || !trayEl) return;
  locked = true;
  sessionStorage.setItem('wors-locked', '1');
  if (!sessionStorage.getItem('wors-locked-at')) sessionStorage.setItem('wors-locked-at', String(Date.now()));
  closeMenu(); closeCtx(); closePanel(); closeRecents(); closeSwitcher(false); closeOverlay();
  inerted = [...document.body.children].filter((x) => !x.inert && x !== dimEl);
  inerted.forEach((x) => { x.inert = true; });
  const time = h('div', { class: 'wors-lock-time' });
  const date = h('div', { class: 'wors-lock-date' });
  const since = +sessionStorage.getItem('wors-locked-at') || Date.now();
  const waiting = h('div', { class: 'wors-lock-hint' });
  const update = () => {
    const d = new Date();
    time.textContent = formatTime(d, { hour12: pref('clock-format', '24h') === '12h' });
    date.textContent = formatDate(d, { long: true });
    const n = notes.filter((x) => x.at >= since).length;
    waiting.textContent = n ? `${n} new notification${n > 1 ? 's' : ''}` : '';
  };
  update();
  lockTimer = setInterval(update, 1000);
  const unlockBtn = h('button', { class: 'wors-lock-unlock', type: 'button' }, 'Unlock');
  unlockBtn.addEventListener('click', unlock);
  lockEl = h('div', { class: 'wors-lock', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Locked' },
    h('div', { class: 'wors-lock-clock' }, time, date),
    h('div', { class: 'wors-lock-user' },
      h('div', { class: 'wors-lock-avatar', 'aria-hidden': 'true' }, '👤'),
      h('div', { class: 'wors-lock-name' }, 'user'),
      unlockBtn,
      h('div', { class: 'wors-lock-hint' }, phone ? 'Swipe up or tap Unlock' : 'Press Enter or click Unlock'),
      waiting));
  let sy = null;
  lockEl.addEventListener('pointerdown', (e) => { sy = e.clientY; });
  lockEl.addEventListener('pointerup', (e) => { if (sy !== null && e.clientY - sy < -60) unlock(); sy = null; });
  document.body.append(lockEl);
  if (dimEl) document.body.append(dimEl);
  unlockBtn.focus();
  if (!silent) playSound('lock');
}

function unlock() {
  if (!locked) return;
  locked = false;
  sessionStorage.removeItem('wors-locked');
  sessionStorage.removeItem('wors-locked-at');
  clearInterval(lockTimer);
  inerted.forEach((x) => { x.inert = false; });
  inerted = [];
  const el = lockEl;
  lockEl = null;
  el.classList.add('wors-lock-out');
  setTimeout(() => el.remove(), 260);
  playSound('unlock');
}

/** Sleep: the screen goes dark, and waking it takes you to the lock screen. */
function sleepNow() {
  if (KIOSK) return;
  lock(true);
  const z = h('div', { class: 'wors-sleep', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Asleep. Press a key to wake.' });
  document.body.append(z);
  let armed = false;
  setTimeout(() => { armed = true; }, 600);
  const wake = (e) => {
    if (!armed) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    document.removeEventListener('keydown', wake, true);
    document.removeEventListener('pointerdown', wake, true);
    z.classList.add('wors-sleep-out');
    setTimeout(() => z.remove(), 300);
    if (lockEl) lockEl.querySelector('.wors-lock-unlock').focus();
  };
  document.addEventListener('keydown', wake, true);
  document.addEventListener('pointerdown', wake, true);
}

let overlayEl = null;
function closeOverlay() { if (overlayEl) { overlayEl.remove(); overlayEl = null; } }
/** A centred card over a dimmed desktop. Esc, the × or a click outside closes it. */
function overlay(cls, label, ...content) {
  closeOverlay(); closeMenu(); closeCtx(); closePanel();
  const close = h('button', { class: 'wors-overlay-close', type: 'button', 'aria-label': 'Close' }, '×');
  close.addEventListener('click', closeOverlay);
  const card = h('div', { class: `wors-overlay-card ${cls}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, close, ...content);
  overlayEl = h('div', { class: 'wors-overlay' }, card);
  overlayEl.addEventListener('pointerdown', (e) => { if (e.target === overlayEl) closeOverlay(); });
  document.body.append(overlayEl);
  return { card, close };
}

const keyCaps = (keys) => keys.split(' / ').map((alt, i) => [i ? ' / ' : null, alt.split(/\+(?=.)/).map((k, j) => [j ? '+' : null, h('kbd', {}, k)])]);
function showShortcuts() {
  const { close } = overlay('wors-shortcuts', 'Keyboard shortcuts',
    h('h2', { class: 'wors-overlay-title' }, 'Keyboard shortcuts'),
    h('div', { class: 'wors-shortcuts-cols' }, SHORTCUTS.map(([group, rows]) => h('section', { class: 'wors-shortcuts-group' },
      h('h3', {}, group),
      h('dl', {}, rows.map(([keys, what]) => [h('dt', {}, /^[A-Z][a-z-]+ /.test(keys) && !keys.includes('+') ? keys : keyCaps(keys)), h('dd', {}, what)]))))),
    h('p', { class: 'wors-overlay-note' }, 'Alt+Tab belongs to your real operating system, so WOrS switches windows with Alt+` instead.'));
  close.focus();
}

/* ------------------------------------------------ the Alt+` window switcher */

let switcher = null;
function zOrder() { return [...wins.values()].sort((a, b) => (+b.el.style.zIndex || 0) - (+a.el.style.zIndex || 0)); }
function cycleWindows(dir) {
  if (phone) { if (recentsEl.hidden) openRecents(); else closeRecents(); return; }
  if (!switcher) {
    const order = zOrder();
    if (!order.length) return;
    if (order.length === 1) { pickWindow(order[0]); return; }
    closeMenu(); closeCtx(); closePanel();
    const el = h('div', { class: 'wors-switcher', role: 'listbox', 'aria-label': 'Switch windows', tabindex: '-1' });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); closeSwitcher(true); } });
    switcher = { el, order, i: 0 };
    document.body.append(el);
    el.focus(); // so letting go of Alt lands here, wherever focus was
  }
  const n = switcher.order.length;
  switcher.i = (switcher.i + dir + n) % n;
  renderSwitcher();
}
function renderSwitcher() {
  const { el, order, i } = switcher;
  el.replaceChildren(h('div', { class: 'wors-switcher-list' }, order.map((w, k) => {
    const b = h('div', { class: 'wors-switcher-item' + (k === i ? ' wors-switcher-current' : '') + (w.minimized ? ' wors-switcher-min' : ''), role: 'option', 'aria-selected': String(k === i), 'data-pid': w.proc.pid },
      h('span', { class: 'wors-switcher-glyph', 'aria-hidden': 'true' }, w.proc.icon || '🗔'),
      h('span', { class: 'wors-switcher-title' }, w.proc.title || w.proc.name));
    b.addEventListener('click', () => { switcher.i = k; closeSwitcher(true); });
    return b;
  })));
}
function closeSwitcher(commit) {
  if (!switcher) return;
  const w = switcher.order[switcher.i];
  switcher.el.remove();
  switcher = null;
  if (commit && w && wins.has(w.proc.pid)) pickWindow(w);
}
function pickWindow(w) {
  restore(w.proc.pid);
  focusWin(w.proc.pid);
  try { w.frame.focus(); } catch { /* */ }
}
function altUp() { if (switcher) closeSwitcher(true); }

/* ------------------------------------ notification center and quick settings */

let themeMode = 'dark';
async function loadThemeState() {
  themeMode = readTheme(await fs.read(await W.themes.lookFile()).catch(() => '')).mode;
  if (panelEl && !panelEl.hidden) renderPanel();
}
const isDark = () => (themeMode === 'auto' ? !matchMedia('(prefers-color-scheme: light)').matches : themeMode !== 'light');
async function toggleDark() {
  themeMode = isDark() ? 'light' : 'dark';
  // The mode lives in the active theme's file, or in user.css when there is no theme.
  const file = await W.themes.lookFile();
  const css = await fs.read(file).catch(() => '');
  const next = setTheme(css, { mode: themeMode, accent: readTheme(css).accent });
  if (next !== css) await fs.write(file, next);
  if (panelEl && !panelEl.hidden) renderPanel();
}
async function toggleDnd() {
  const on = pref('do-not-disturb', 'off') !== 'on';
  await setPref('do-not-disturb', on ? 'on' : 'off', 'Do not disturb: notifications wait in the notification center. on | off');
  if (panelEl && !panelEl.hidden) renderPanel();
  else toast(on ? 'Do not disturb is on. Notifications wait quietly in the notification center.' : 'Do not disturb is off.');
}
async function toggleSounds() {
  const on = pref('system-sounds', 'on') === 'off';
  await setPref('system-sounds', on ? 'on' : 'off', 'System sounds: on | off');
  volumeIcon();
  if (on) playSound('tap');
  if (panelEl && !panelEl.hidden) renderPanel();
}

function togglePanel() { if (panelEl.hidden) openPanel(); else closePanel(); }
let panelMonth = null;
function openPanel() {
  if (locked) return;
  closeMenu(); closeCtx(); closeRecents(); closeSwitcher(false);
  panelMonth = null;
  unread = 0;
  updateBadge();
  panelEl.hidden = false;
  renderPanel();
  const first = panelEl.querySelector('.wors-qs-tile:not(.wors-qs-static)');
  if (first) first.focus({ preventScroll: true });
}
function closePanel() { if (panelEl && !panelEl.hidden) panelEl.hidden = true; }

const saveVolume = debounce((v) => setPref('volume', String(v), 'System sound volume, 0-100').catch(() => {}), 400);
function renderPanel() {
  const tile = (icon, label, sub, on, fn) => {
    const b = h('button', { class: 'wors-qs-tile' + (on ? ' wors-qs-on' : ''), type: 'button', 'aria-pressed': on === null ? null : String(!!on) },
      h('span', { class: 'wors-qs-icon', 'aria-hidden': 'true' }, icon), h('span', { class: 'wors-qs-label' }, label), sub ? h('span', { class: 'wors-qs-sub' }, sub) : null);
    b.addEventListener('click', () => Promise.resolve(fn()).catch((e) => toast(e.message, 'wors-toast-error')));
    return b;
  };
  const online = navigator.onLine;
  const dnd = pref('do-not-disturb', 'off') === 'on';
  const sounds = pref('system-sounds', 'on') !== 'off';
  const hs = hostNetStatus;
  const net = hs
    // Bare metal: the host's view, and a way to change it.
    ? tile(networkGlyph(hs), hs.state === 'wired' ? 'Wired' : hs.state === 'wifi' ? (hs.wifi.ssid || 'Wi-Fi') : 'Offline',
      hs.state === 'offline' ? (hs.wifi ? 'Pick a network' : 'No Wi-Fi') : hs.internet ? 'Connected' : 'No internet', hs.state !== 'offline',
      () => { closePanel(); W.run('settings', { tab: 'network' }); })
    : h('div', { class: 'wors-qs-tile wors-qs-static' + (online ? ' wors-qs-on' : ''), role: 'status', 'aria-label': online ? 'Network: online' : 'Network: offline' },
      h('span', { class: 'wors-qs-icon', 'aria-hidden': 'true' }, online ? '📶' : '🚫'), h('span', { class: 'wors-qs-label' }, online ? 'Online' : 'Offline'),
      h('span', { class: 'wors-qs-sub' }, online ? 'Connected' : 'No internet'));
  if (hs) net.title = describeNetwork(hs);
  const tiles = h('div', { class: 'wors-qs-tiles' },
    net,
    tile(isDark() ? '🌙' : '☀️', 'Dark mode', themeMode === 'auto' ? 'Automatic' : isDark() ? 'On' : 'Off', isDark(), toggleDark),
    tile('🔕', 'Do not disturb', dnd ? 'On' : 'Off', dnd, toggleDnd),
    tile(sounds ? '🔊' : '🔇', 'Sounds', sounds ? 'On' : 'Muted', sounds, toggleSounds),
    tile('🔒', 'Lock', 'Alt+L', null, () => { closePanel(); lock(); }),
    tile('⚙️', 'Settings', 'All settings', null, () => { closePanel(); W.run('settings'); }));
  const slider = (icon, label, min, value, oninput, onchange) => {
    const r = h('input', { class: 'wors-qs-range', type: 'range', min: String(min), max: '100', step: '1', value: String(value), 'aria-label': label });
    r.addEventListener('input', () => oninput(+r.value));
    if (onchange) r.addEventListener('change', () => onchange(+r.value));
    return h('label', { class: 'wors-qs-slider', title: label }, h('span', { class: 'wors-qs-slider-icon', 'aria-hidden': 'true' }, icon), r);
  };
  const sliders = h('div', { class: 'wors-qs-sliders' },
    slider('🔊', 'Volume', 0, parseFloat(pref('volume', '60')) || 0,
      (v) => { prefOverride.volume = String(v); volumeIcon(); saveVolume(v); }, () => playSound('tap')),
    slider('☀️', 'Brightness', 20, brightness(),
      (v) => { localStorage.setItem('wors-brightness', String(v)); applyBrightness(); }));
  let batt = null;
  if (battery) {
    const pct = Math.round(battery.level * 100);
    batt = h('div', { class: 'wors-qs-battery' }, `${battery.charging ? '⚡' : '🔋'} Battery ${pct}%${battery.charging ? ', charging' : ''}`);
  }
  const head = h('div', { class: 'wors-notes-head' }, h('span', { class: 'wors-notes-title' }, 'Notifications'));
  if (notes.length) {
    const clear = h('button', { class: 'wors-link-btn', type: 'button' }, 'Clear all');
    clear.addEventListener('click', () => { notes = []; saveNotes(); renderPanel(); });
    head.append(clear);
  }
  const list = notes.length
    ? h('div', { class: 'wors-notes', role: 'list' }, notes.map((n) => {
      const x = h('button', { class: 'wors-note-close', type: 'button', 'aria-label': `Dismiss ${n.title}`, title: 'Dismiss' }, '×');
      x.addEventListener('click', () => { notes = notes.filter((m) => m.id !== n.id); saveNotes(); renderPanel(); });
      return h('div', { class: 'wors-note', role: 'listitem' },
        h('span', { class: 'wors-note-icon', 'aria-hidden': 'true' }, n.icon || '🔔'),
        h('div', { class: 'wors-note-main' },
          h('div', { class: 'wors-note-top' }, h('span', { class: 'wors-note-title' }, n.title), h('span', { class: 'wors-note-time' }, ago(n.at))),
          n.body ? h('div', { class: 'wors-note-body' }, n.body) : null),
        x);
    }))
    : h('div', { class: 'wors-empty' }, h('div', { class: 'wors-empty-icon', 'aria-hidden': 'true' }, dnd ? '🔕' : '🔔'),
      h('div', { class: 'wors-empty-title' }, 'No notifications'),
      h('div', { class: 'wors-empty-text' }, dnd ? 'Do not disturb is on. Anything new waits here.' : 'When an app has something to tell you, it shows up here.'));
  panelEl.replaceChildren(tiles, sliders, batt || '', h('div', { class: 'wors-panel-sep' }), calendar(), h('div', { class: 'wors-panel-sep' }), head, list);
}

/** A month at a glance. Its title opens Calendar. */
function calendar() {
  const now = new Date();
  const m = panelMonth || { y: now.getFullYear(), m: now.getMonth() };
  const start = (new Date(m.y, m.m, 1).getDay() + 6) % 7; // weeks start on Monday
  const days = new Date(m.y, m.m + 1, 0).getDate();
  const go = (d) => { const t = new Date(m.y, m.m + d, 1); panelMonth = { y: t.getFullYear(), m: t.getMonth() }; renderPanel(); };
  const prev = h('button', { class: 'wors-cal-nav', type: 'button', 'aria-label': 'Previous month' }, '‹');
  const next = h('button', { class: 'wors-cal-nav', type: 'button', 'aria-label': 'Next month' }, '›');
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));
  const title = h('button', { class: 'wors-cal-title', type: 'button', title: 'Open Calendar' }, `${MONTHS[m.m]} ${m.y}`);
  title.addEventListener('click', () => { closePanel(); W.run('calendar'); });
  const cells = [];
  for (const d of ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']) cells.push(h('span', { class: 'wors-cal-dow', 'aria-hidden': 'true' }, d));
  for (let i = 0; i < start; i++) cells.push(h('span', {}));
  for (let d = 1; d <= days; d++) {
    const today = d === now.getDate() && m.m === now.getMonth() && m.y === now.getFullYear();
    cells.push(h('span', { class: 'wors-cal-day' + (today ? ' wors-cal-today' : ''), 'aria-current': today ? 'date' : null }, String(d)));
  }
  return h('div', { class: 'wors-cal' },
    h('div', { class: 'wors-cal-head' }, h('div', { class: 'wors-cal-date' }, formatDate(now, { long: true }))),
    h('div', { class: 'wors-cal-month' }, prev, title, next),
    h('div', { class: 'wors-cal-grid' }, cells));
}

/* --------------------------------------------------------- first-run setup */

/** A few choices on first boot, all of which Settings can change later. Resolves when you're done. */
function firstRunSetup() {
  return new Promise((resolve) => {
    let mode = 'dark', accent = '', scale = 1, sounds = true;
    const apply = () => editUserCss((css) => setA11y(setTheme(css, { mode, accent }), { ...readA11y(css), scale }));
    const preview = debounce(() => apply().catch(() => {}), 150);
    const looks = h('div', { class: 'wors-setup-choices', role: 'group', 'aria-label': 'Appearance' });
    for (const [value, label, icon] of [['dark', 'Dark', '🌙'], ['light', 'Light', '☀️'], ['auto', 'Automatic', '🌓']]) {
      const b = h('button', { class: 'wors-setup-choice', type: 'button', 'aria-pressed': String(value === mode) }, h('span', { class: 'wors-setup-choice-icon', 'aria-hidden': 'true' }, icon), label);
      b.addEventListener('click', () => {
        looks.querySelectorAll('[aria-pressed]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        mode = value;
        preview();
      });
      looks.append(b);
    }
    const swatches = h('div', { class: 'wors-setup-swatches', role: 'group', 'aria-label': 'Accent colour' });
    ACCENTS.forEach(([name, color], i) => {
      const s = h('button', { class: 'wors-swatch', type: 'button', 'aria-label': name, title: name, 'aria-pressed': String(i === 0) });
      s.style.background = color;
      s.addEventListener('click', () => {
        swatches.querySelectorAll('.wors-swatch').forEach((x) => x.setAttribute('aria-pressed', String(x === s)));
        accent = i === 0 ? '' : color;
        preview();
      });
      swatches.append(s);
    });
    const size = h('select', { class: 'wors-setup-select', 'aria-label': 'Text size' }, TEXT_SIZES.map(([v, l]) => h('option', { value: String(v), selected: v === 1 }, l)));
    size.addEventListener('change', () => { scale = +size.value; preview(); });
    const snd = h('input', { type: 'checkbox', checked: true });
    snd.addEventListener('change', () => { sounds = snd.checked; });
    const skip = h('button', { class: 'wors-btn', type: 'button' }, 'Skip');
    const go = h('button', { class: 'wors-btn wors-btn-primary', type: 'button' }, 'Get started');
    const card = h('div', { class: 'wors-setup', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wors-setup-title' },
      h('div', { class: 'wors-setup-logo', 'aria-hidden': 'true' }, 'W'),
      h('h2', { id: 'wors-setup-title', class: 'wors-setup-title' }, 'Welcome to WOrS'),
      h('p', { class: 'wors-setup-sub' }, 'A few choices to make it yours. Settings can change any of them later.'),
      h('div', { class: 'wors-setup-label' }, 'Appearance'), looks,
      h('div', { class: 'wors-setup-label' }, 'Accent colour'), swatches,
      h('div', { class: 'wors-setup-row' },
        h('label', { class: 'wors-setup-field' }, h('span', { class: 'wors-setup-label' }, 'Text size'), size),
        h('label', { class: 'wors-setup-check' }, snd, h('span', {}, 'Play system sounds'))),
      h('div', { class: 'wors-setup-buttons' }, skip, go));
    const wrap = h('div', { class: 'wors-overlay wors-setup-overlay' }, card);
    const finish = async (keep) => {
      wrap.classList.add('wors-overlay-out');
      localStorage.setItem('wors-setup-done', '1');
      if (!keep) { mode = 'dark'; accent = ''; scale = 1; }
      try {
        await apply();
        if (keep && !sounds) await setPref('system-sounds', 'off', 'System sounds: on | off');
      } catch { /* the defaults are fine too */ }
      themeMode = mode;
      setTimeout(() => wrap.remove(), 220);
      if (keep && sounds) playSound('startup');
      resolve();
    };
    skip.addEventListener('click', () => finish(false));
    go.addEventListener('click', () => finish(true));
    document.body.append(wrap);
    go.focus();
  });
}

/* ------------------------------------------------------------- phone mode */
/*
 * The same window manager, for a screen you hold in one hand: a status bar on
 * top, a home screen of icons, one app at a time full screen, and Back, Home
 * and Recents at the bottom. Windows are still windows (CSS makes them fill
 * the screen and hides the ones you aren't looking at), so turning phone mode
 * off gives you your desktop back exactly as it was.
 *
 * --phone-mode in /etc/kernel.css: auto | on | off. ?mobile=1 or ?mobile=0
 * in the URL beats it, for this tab.
 */

const PHONE_QUERY = '(pointer: coarse) and (max-width: 700px), (pointer: coarse) and (max-height: 500px)';
let phone = false;
let phoneMq = null;
let phoneStack = []; // pids, in the order you went into them: Back walks it
let statusTitleEl, statusLeftEl, statusRightEl, recentsEl, homeClockEl, homeDateEl;

const phoneTime = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
const phoneDate = (d) => `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]}, ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()]} ${d.getDate()}`;

function phoneWanted() {
  if (KIOSK) return false; // a bundled app's private WOrS is a window, not a phone
  const p = (qs.get('mobile') || '').toLowerCase();
  if (['1', 'on', 'true', 'yes'].includes(p)) return true;
  if (['0', 'off', 'false', 'no'].includes(p)) return false;
  const v = kernelVar('--phone-mode', 'auto').toLowerCase();
  if (v === 'on') return true;
  if (v === 'off') return false;
  return !!(phoneMq && phoneMq.matches);
}

function watchPhoneMode() {
  try {
    phoneMq = matchMedia(PHONE_QUERY);
    phoneMq.addEventListener('change', () => applyPhoneMode());
  } catch { phoneMq = null; }
  applyPhoneMode();
}

function applyPhoneMode() {
  if (!trayEl) return;
  const on = phoneWanted();
  if (on === phone) return;
  phone = on;
  closeMenu(); closeCtx(); closeRecents(); closePanel(); closeSwitcher(false);
  document.body.classList.toggle('wors-phone', on);
  if (on) {
    statusLeftEl.append(clockEl);
    statusRightEl.prepend(netEl, battEl);
    const pid = focusedPid();
    phoneStack = pid ? [pid] : [];
    if (pid) restore(pid);
  } else {
    statusBtnEl.append(netEl, volEl, battEl);
    trayEl.append(statusBtnEl, kernelTrayEl, clockEl, bellEl);
    phoneStack = [];
  }
  phoneState();
}

function phoneHomeHeader() {
  homeClockEl = h('div', { class: 'wors-phone-clock', 'aria-hidden': 'true' }, '--:--');
  homeDateEl = h('div', { class: 'wors-phone-date' }, '');
  const search = h('button', { class: 'wors-phone-search', type: 'button', 'aria-haspopup': 'menu' }, h('span', { 'aria-hidden': 'true' }, '🔎'), 'Search apps, files, the web…');
  search.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  return h('div', { class: 'wors-phone-home' }, h('div', {}, homeClockEl, homeDateEl), search);
}

function phoneChrome() {
  statusLeftEl = h('div', { class: 'wors-status-left' });
  statusTitleEl = h('div', { class: 'wors-status-title' });
  statusRightEl = h('div', { class: 'wors-status-right' });
  phoneBellEl = h('span', { class: 'wors-status-dot', hidden: true, title: 'New notifications' });
  statusRightEl.append(phoneBellEl);
  const status = h('div', { class: 'wors-statusbar', title: 'Notifications and quick settings' }, statusLeftEl, statusTitleEl, statusRightEl);
  status.addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });
  const nav = (cls, label, fn) => {
    const b = h('button', { class: `wors-nav-btn ${cls}`, type: 'button', 'aria-label': label, title: label }, h('span', { class: 'wors-nav-glyph', 'aria-hidden': 'true' }));
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return b;
  };
  const navbar = h('nav', { class: 'wors-navbar', 'aria-label': 'Navigation' },
    nav('wors-nav-back', 'Back', phoneBack),
    nav('wors-nav-home', 'Home', phoneHome),
    nav('wors-nav-recents', 'Recents', () => (recentsEl.hidden ? openRecents() : closeRecents())));
  recentsEl = h('div', { class: 'wors-recents', role: 'dialog', 'aria-label': 'Recent apps', hidden: true });
  return [status, navbar, recentsEl];
}

/** The status bar names the app you're in; the home screen hides behind it. */
function phoneState() {
  if (!statusTitleEl) return;
  const pid = phone ? focusedPid() : null;
  const w = pid && wins.get(pid);
  document.body.classList.toggle('wors-phone-app-open', !!w);
  statusTitleEl.textContent = w ? (w.proc.title || w.proc.name) : '';
}

function showApp(pid) {
  if (!wins.has(pid)) return;
  closeRecents(); closeMenu(); closeCtx();
  restore(pid);
  focusWin(pid);
}

function phoneHome() {
  closeRecents(); closeMenu(); closeCtx(); closePanel();
  for (const [, o] of wins) { o.el.classList.remove('wors-focused'); o.task.classList.remove('wors-task-active'); }
  phoneStack = [];
  phoneState();
}

/** Back: shut whatever sheet is open, or leave this app for the one you came from. Leaving isn't quitting: it stays in Recents. */
function phoneBack() {
  if (ctxEl) return closeCtx();
  if (overlayEl) return closeOverlay();
  if (!panelEl.hidden) return closePanel();
  if (!menuEl.hidden) return closeMenu();
  if (!recentsEl.hidden) return closeRecents();
  const pid = focusedPid();
  if (!pid) return;
  phoneStack = phoneStack.filter((x) => x !== pid);
  phoneBackTo();
}

function phoneBackTo() {
  while (phoneStack.length && !wins.has(phoneStack[phoneStack.length - 1])) phoneStack.pop();
  if (phoneStack.length) showApp(phoneStack[phoneStack.length - 1]);
  else phoneHome();
}

function closeRecents() {
  if (!recentsEl || recentsEl.hidden) return;
  recentsEl.hidden = true;
  recentsEl.replaceChildren();
}

function openRecents() {
  closeMenu(); closeCtx();
  recentsEl.hidden = false;
  renderRecents();
}

function renderRecents() {
  const current = focusedPid();
  const order = [...wins.values()].sort((a, b) => (+b.el.style.zIndex || 0) - (+a.el.style.zIndex || 0));
  const list = h('div', { class: 'wors-recents-list', role: 'list' });
  for (const w of order) list.append(recentCard(w, w.proc.pid === current));
  const clear = h('button', { class: 'wors-recents-clear', type: 'button' }, 'Close all');
  clear.addEventListener('click', async () => { for (const pid of [...wins.keys()]) await closeWin(pid); phoneHome(); });
  recentsEl.replaceChildren(
    h('div', { class: 'wors-recents-head' },
      h('div', { class: 'wors-recents-heading' }, 'Recent apps'),
      h('div', { class: 'wors-recents-hint' }, order.length ? `${order.length} running · swipe up to close` : '')),
    order.length ? list : h('div', { class: 'wors-recents-empty' }, 'Nothing is running. This is the most efficient your phone will ever be.'),
    order.length ? h('div', { class: 'wors-recents-foot' }, clear) : null);
  const cur = list.querySelector('.wors-recent-current');
  if (cur) cur.scrollIntoView({ inline: 'center', block: 'nearest' });
}

function recentCard(w, isCurrent) {
  const pid = w.proc.pid;
  const title = w.proc.title || w.proc.name;
  const close = h('button', { class: 'wors-recent-close', type: 'button', 'aria-label': `Close ${title}`, title: `Close (SIGTERM to pid ${pid})` }, '×');
  const open = h('button', { class: 'wors-recent-open', type: 'button', 'aria-label': `Open ${title}` },
    h('span', { class: 'wors-recent-glyph', 'aria-hidden': 'true' }, w.proc.icon || '🗔'),
    h('span', { class: 'wors-recent-meta' }, `pid ${pid}${w.proc.bundled ? ' · bundled WOrS, 2.4 GB' : ''}`));
  const card = h('div', { class: 'wors-recent' + (isCurrent ? ' wors-recent-current' : ''), role: 'listitem', 'data-pid': pid },
    h('div', { class: 'wors-recent-bar' }, h('span', { 'aria-hidden': 'true' }, w.proc.icon || '🗔'), h('span', { class: 'wors-recent-title' }, title), close), open);
  const dismiss = () => {
    card.classList.add('wors-recent-gone');
    setTimeout(() => closeWin(pid), 180);
  };
  close.addEventListener('click', (e) => { e.stopPropagation(); dismiss(); });
  let swiped = 0;
  open.addEventListener('click', () => { if (Date.now() - swiped > 400) { phoneStack = [pid]; showApp(pid); } });
  // Swipe a card up to close it, the way phones have taught everyone to.
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target === close) return;
    const sx = e.clientX, sy = e.clientY;
    let dragging = false, dy = 0;
    const move = (ev) => {
      dy = Math.min(0, ev.clientY - sy);
      if (!dragging) {
        if (Math.abs(ev.clientY - sy) < 10 || Math.abs(ev.clientY - sy) < Math.abs(ev.clientX - sx)) return;
        dragging = true;
        card.classList.add('wors-recent-dragging');
        try { card.setPointerCapture(ev.pointerId); } catch { /* */ }
      }
      card.style.transform = `translateY(${dy}px)`;
      card.style.opacity = String(Math.max(0.2, 1 + dy / 300));
    };
    const up = () => {
      card.removeEventListener('pointermove', move);
      card.removeEventListener('pointerup', up);
      card.removeEventListener('pointercancel', up);
      if (!dragging) return;
      swiped = Date.now();
      card.classList.remove('wors-recent-dragging');
      if (dy < -90) dismiss();
      else { card.style.transform = ''; card.style.opacity = ''; }
    };
    card.addEventListener('pointermove', move);
    card.addEventListener('pointerup', up);
    card.addEventListener('pointercancel', up);
  });
  return card;
}

/* ----------------------------------------------------------------- hotkeys */

function focusedPid() {
  let best = null;
  for (const [pid, w] of wins) if (w.el.classList.contains('wors-focused')) best = pid;
  return best;
}

/** Alt+A: bring the Assistant to the front, or start one. There is only one Assistant. */
function summonAssistant() {
  const open = [...wins.values()].find((w) => /apps\/assistant\/index\.html/.test(w.proc.entry || ''));
  if (!open) return W.run('assistant');
  restore(open.proc.pid); focusWin(open.proc.pid);
  try { open.frame.focus(); open.frame.contentWindow.postMessage({ wors: 'assistant-focus' }, '*'); } catch { /* */ }
}

/** Returns true if the hotkey was handled. Apps call this via parent.wors.hotkey. */
function hotkey(name, fromPid) {
  if (locked) return true;
  const pid = fromPid || focusedPid();
  switch (name) {
    case 'launcher': toggleMenu(); return true;
    case 'close': if (pid) closeWin(pid); return true;
    case 'minimize': if (pid) minimize(pid); return true;
    case 'maximize': if (pid) toggleMax(pid); return true;
    case 'snap-left': if (pid) snapTo(pid, 'left'); return true;
    case 'snap-right': if (pid) snapTo(pid, 'right'); return true;
    case 'terminal': W.run('terminal'); return true;
    case 'files': W.run('files'); return true;
    case 'assistant': summonAssistant(); return true;
    case 'cycle': cycleWindows(1); return true;
    case 'cycle-back': cycleWindows(-1); return true;
    case 'shortcuts': if (overlayEl) closeOverlay(); else showShortcuts(); return true;
    case 'notifications': togglePanel(); return true;
    case 'lock': lock(); return true;
    default: {
      // From /etc/shortcuts.json: "run <app>" or "open <path or URL>".
      const m = String(name).match(/^(run|open)\s+(.+)$/);
      if (!m) return false;
      const a = m[1] === 'run' && apps.find((x) => x.name.toLowerCase() === m[2].toLowerCase() || slug(x.name) === slug(m[2]));
      const go = a ? launchApp(a) : m[1] === 'run' ? W.run(m[2]) : W.open(m[2]);
      Promise.resolve(go).catch((e) => toast(`${name}: ${e.message}`, 'wors-toast-error'));
      return true;
    }
  }
}

/* ---------------------------------------------------------------- windows */

/* ------------------------------------------------------- isolated apps */

// An app installed with "isolated": true gets its own origin, <app>.app.localhost,
// and reaches WOrS only through a MessagePort that os/isolation.js gives each of its
// windows. That module runs as plain page JavaScript, because this one runs in QuickJS.
function isolation(p) {
  if (!p.isolated || !APP_SUFFIX || !p.entry.startsWith('fs:')) return null;
  const dir = (p.entry.match(/^fs:\/apps\/([^/]+)\//) || [])[1] || p.name;
  const app = String(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '') || 'app';
  return { app, origin: `${location.protocol}//${app}.${APP_SUFFIX}${location.port ? ':' + location.port : ''}` };
}

function frameSrc(p) {
  const iso = isolation(p);
  if (iso) {
    const to = new URL(prefix + 'fs' + enc(p.entry.slice(3)));
    to.searchParams.set('m', machine);
    to.searchParams.set('pid', p.pid);
    if (p.args && Object.keys(p.args).length) to.searchParams.set('args', JSON.stringify(p.args));
    const path = '/' + to.href.slice(base.length);
    return `${iso.origin}/.wors/boot.html?to=${encodeURIComponent(path)}`;
  }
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

const geomKey = (name) => `wors-geom-${machine}-${slug(name)}`;
function deskSize() { return { w: windowsEl.clientWidth || innerWidth, h: windowsEl.clientHeight || innerHeight - 46 }; }
function clampToScreen(el) {
  if (el.classList.contains('wors-maximized') || el.dataset.snap) return;
  const { w, h: H } = deskSize();
  el.style.width = Math.min(el.offsetWidth, w) + 'px';
  el.style.height = Math.min(el.offsetHeight, H) + 'px';
  el.style.left = Math.max(-el.offsetWidth + 80, Math.min(el.offsetLeft, w - 80)) + 'px';
  el.style.top = Math.max(0, Math.min(el.offsetTop, H - 36)) + 'px';
}
function saveGeom(w) {
  const el = w.el;
  if (el.classList.contains('wors-maximized') || el.dataset.snap) return;
  localStorage.setItem(geomKey(w.proc.name), JSON.stringify({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }));
  saveSession();
}

function openWindow(p) {
  if (p.headless) return;
  if (p.pid === 1 || wins.has(p.pid)) return;
  if (wins.size >= cssMs('--max-processes', 64)) {
    proc.kill(p.pid).catch(() => {});
    toast('429 Too Many Requests: --max-processes reached.', 'wors-toast-error');
    return;
  }
  const bundled = p.bundled && !isolation(p) && kernelVar('--wapp-mode', 'bundled') !== 'shared';
  const titleText = h('span', { class: 'wors-title-text' }, p.title || p.name);
  const titleMeta = bundled ? h('span', { class: 'wors-title-meta' }, ` (bundled WOrS ${VERSION}, 2.4 GB)`) : null;
  const btn = (cls, label, sym, fn) => {
    const b = h('button', { class: `wors-win-btn ${cls}`, type: 'button', 'aria-label': label, title: label }, sym);
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    return b;
  };
  const titlebar = h('div', { class: 'wors-titlebar' },
    h('span', { class: 'wors-title-icon' }, appGlyph(p.name, p.icon || '🗔')),
    h('span', { class: 'wors-title' }, titleText, titleMeta),
    h('div', { class: 'wors-win-controls' },
      btn('wors-win-min', 'Minimize (Alt+↓)', '–', () => minimize(p.pid)),
      btn('wors-win-max', 'Maximize (Alt+↑)', '□', () => toggleMax(p.pid)),
      btn('wors-win-close', 'Close (Alt+Q)', '×', () => closeWin(p.pid))));
  const frame = h('iframe', {
    class: 'wors-frame', src: frameSrc(p), title: p.title || p.name,
    ...(isolation(p) ? { 'data-app': isolation(p).app, 'data-app-origin': isolation(p).origin, 'data-pid': p.pid } : {}),
    allow: 'clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; display-capture; web-share',
    allowfullscreen: true,
  });
  const resize = h('div', { class: 'wors-resize', 'aria-hidden': 'true' });
  const el = h('div', { class: 'wors-window' + (bundled ? ' wors-bundled' : ''), 'data-pid': p.pid, 'data-app': slug(p.name), role: 'dialog', 'aria-label': p.title || p.name },
    titlebar, h('div', { class: 'wors-body' }, frame), resize);

  const { w: DW, h: DH } = deskSize();
  let g = null;
  try { g = p.args && p.args.geom ? p.args.geom : JSON.parse(localStorage.getItem(geomKey(p.name)) || 'null'); } catch { g = null; }
  if (g && wins.size && [...wins.values()].some((o) => o.proc.name === p.name)) g = { ...g, left: g.left + 28, top: g.top + 28 };
  if (!g) {
    const W_ = Math.min(p.args && p.args.width ? p.args.width : 820, DW - 24);
    const H_ = Math.min(p.args && p.args.height ? p.args.height : 540, DH - 24);
    const off = (cascade++ % 8) * 28;
    g = { left: Math.max(8, (DW - W_) / 2 - 100 + off), top: Math.max(8, (DH - H_) / 2 - 60 + off), width: W_, height: H_ };
  }
  Object.assign(el.style, { left: g.left + 'px', top: g.top + 'px', width: Math.min(g.width, DW) + 'px', height: Math.min(g.height, DH) + 'px' });

  const task = h('button', { class: 'wors-task', type: 'button', 'data-pid': p.pid, title: p.title || p.name },
    h('span', { class: 'wors-task-icon' }, appGlyph(p.name, p.icon || '🗔')), h('span', { class: 'wors-task-label' }, p.title || p.name));
  task.addEventListener('click', () => {
    const w = wins.get(p.pid);
    if (!w) return;
    if (w.minimized) { restore(p.pid); focusWin(p.pid); } else if (w.el.classList.contains('wors-focused')) minimize(p.pid); else focusWin(p.pid);
  });
  task.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    contextMenu(e.clientX, e.clientY, [
      { label: wins.get(p.pid)?.minimized ? 'Restore' : 'Minimize', icon: '–', action: () => (wins.get(p.pid).minimized ? (restore(p.pid), focusWin(p.pid)) : minimize(p.pid)) },
      { label: 'Maximize', icon: '□', action: () => toggleMax(p.pid) },
      { label: 'Snap left', icon: '◧', action: () => snapTo(p.pid, 'left') },
      { label: 'Snap right', icon: '◨', action: () => snapTo(p.pid, 'right') },
      '-',
      { label: `Kill (pid ${p.pid})`, icon: '💀', action: () => proc.kill(p.pid, 'KILL') },
      { label: 'Close', icon: '×', action: () => closeWin(p.pid) },
    ]);
  });

  const procEl = h('div', { class: 'process', 'data-pid': p.pid, 'data-name': p.name, 'data-entry': p.entry }, p.title || p.name);
  procTableEl.append(procEl);
  windowsEl.append(el);
  tasksEl.append(task);

  const w = { proc: p, el, frame, task, procEl, titleText, minimized: false, suspended: false, prio: 0 };
  wins.set(p.pid, w);

  el.addEventListener('pointerdown', () => focusWin(p.pid));
  titlebar.addEventListener('dblclick', () => toggleMax(p.pid));
  titlebar.addEventListener('contextmenu', (e) => { e.preventDefault(); task.dispatchEvent(new MouseEvent('contextmenu', { clientX: e.clientX, clientY: e.clientY, bubbles: true })); });
  orderButtons(el);
  makeDraggable(w, titlebar);
  makeResizable(w, resize);
  if (KIOSK || (p.args && p.args.maximized)) el.classList.add('wors-maximized');
  if (phone) { closeRecents(); closeMenu(); closeCtx(); phoneStack = [...phoneStack.filter((x) => x !== p.pid), p.pid]; }
  focusWin(p.pid);
  saveSession();
}

function focusWin(pid) {
  const w = wins.get(pid);
  if (!w) return;
  for (const [, o] of wins) { o.el.classList.remove('wors-focused'); o.task.classList.remove('wors-task-active'); }
  w.el.classList.add('wors-focused');
  w.task.classList.add('wors-task-active');
  w.el.style.zIndex = ++zTop;
  if (phone) { if (w.minimized) restore(pid); phoneState(); }
}
function minimize(pid) {
  const w = wins.get(pid);
  if (!w) return;
  const wasFront = w.el.classList.contains('wors-focused');
  w.minimized = true; w.el.classList.add('wors-minimized'); w.el.classList.remove('wors-focused'); w.task.classList.remove('wors-task-active');
  if (wasFront && !phone) focusTop();
}
function restore(pid) { const w = wins.get(pid); if (!w) return; w.minimized = false; w.el.classList.remove('wors-minimized'); }
function toggleMax(pid) {
  const w = wins.get(pid);
  if (!w) return;
  if (w.el.dataset.snap) unsnap(w);
  w.el.classList.toggle('wors-maximized');
  saveSession();
}
/**
 * Close a window with SIGTERM. Apps mark unsaved work by ending their title
 * with " •" (Writer, Sheets, Slides, Notepad), and closing one of those asks
 * first. `kill` and Task Manager don't ask: a signal is a signal.
 */
async function closeWin(pid) {
  const w = wins.get(pid);
  const title = w && (w.proc.title || '');
  if (title.endsWith(' •')) {
    focusWin(pid);
    const ok = await W.confirm(`${title.slice(0, -2)} has unsaved changes. Close it anyway, and lose them?`,
      { title: 'Unsaved changes', ok: 'Close without saving', danger: true });
    if (!ok || !wins.has(pid)) return;
  }
  return proc.kill(pid).catch(() => removeWindow(pid));
}

/** The window under the one that closed or minimized gets the focus, as on every desktop. */
function focusTop() {
  const next = zOrder().find((x) => !x.minimized);
  if (!next) return;
  focusWin(next.proc.pid);
  try { next.frame.focus(); } catch { /* */ }
}

function removeWindow(pid) {
  const w = wins.get(pid);
  if (!w) return;
  const wasFront = w.el.classList.contains('wors-focused');
  w.el.classList.add('wors-closing');
  w.task.remove();
  w.procEl.remove();
  wins.delete(pid);
  setTimeout(() => w.el.remove(), 160);
  if (wasFront && !phone) focusTop();
  phoneStack = phoneStack.filter((x) => x !== pid);
  if (phone) {
    if (wasFront) phoneBackTo();
    if (recentsEl && !recentsEl.hidden) renderRecents();
    phoneState();
  }
  saveSession();
}

/* ------------------------------------------------------------- snapping */

function snapRect(zone) {
  const { w, h: H } = deskSize();
  return zoneRect(zone, w, H);
}
function snapTo(pid, zone) {
  const w = wins.get(pid);
  if (!w) return;
  if (!w.el.dataset.snap) w.el.dataset.prev = JSON.stringify({ width: w.el.offsetWidth, height: w.el.offsetHeight, left: w.el.offsetLeft, top: w.el.offsetTop });
  w.el.classList.remove('wors-maximized');
  if (zone === 'top') { delete w.el.dataset.snap; w.el.classList.add('wors-maximized'); saveSession(); return; }
  const r = snapRect(zone);
  w.el.dataset.snap = zone;
  Object.assign(w.el.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  saveSession();
}
function unsnap(w, cursorX) {
  const prev = w.el.dataset.prev ? JSON.parse(w.el.dataset.prev) : null;
  delete w.el.dataset.snap;
  if (prev) {
    w.el.style.width = prev.width + 'px';
    w.el.style.height = prev.height + 'px';
    if (cursorX !== undefined) w.el.style.left = Math.max(0, cursorX - prev.width / 2) + 'px';
  }
}

function makeDraggable(w, handle) {
  const el = w.el;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    focusWin(w.proc.pid);
    const sx = e.clientX, sy = e.clientY;
    let ox = el.offsetLeft, oy = el.offsetTop;
    let started = false;
    let zone = null;
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (!started) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
        started = true;
        document.body.classList.add('wors-dragging');
        if (el.classList.contains('wors-maximized') || el.dataset.snap) {
          const prev = el.dataset.prev ? JSON.parse(el.dataset.prev) : { width: Math.min(820, el.offsetWidth), height: Math.min(540, el.offsetHeight) };
          if (!el.dataset.prev) el.dataset.prev = JSON.stringify(prev);
          el.classList.remove('wors-maximized');
          unsnap(w, ev.clientX);
          ox = Math.max(0, ev.clientX - prev.width / 2); oy = 0;
          el.style.left = ox + 'px'; el.style.top = '0px';
        }
      }
      el.style.left = ox + ev.clientX - sx + 'px';
      el.style.top = Math.max(0, oy + ev.clientY - sy) + 'px';
      const { w: DW, h: DH } = deskSize();
      zone = snapZone(ev.clientX, ev.clientY, DW, DH);
      if (zone && kernelVar('--window-snapping', 'on') !== 'off') {
        const r = snapRect(zone);
        Object.assign(snapEl.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
        snapEl.hidden = false;
      } else snapEl.hidden = true;
    };
    const up = () => {
      document.body.classList.remove('wors-dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      snapEl.hidden = true;
      if (!started) return;
      if (zone && kernelVar('--window-snapping', 'on') !== 'off') {
        el.dataset.prev = JSON.stringify({ width: el.offsetWidth, height: el.offsetHeight });
        snapTo(w.proc.pid, zone);
      } else saveGeom(w);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

function makeResizable(w, handle) {
  const el = w.el;
  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (el.dataset.snap) delete el.dataset.snap;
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
      saveGeom(w);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

/* --------------------------------------------------------------- session */

function sessionData() {
  // In phone mode every window measures as the whole screen, so save the desktop geometry it will go back to.
  const geom = (el) => (phone
    ? { left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0, width: parseFloat(el.style.width) || 820, height: parseFloat(el.style.height) || 540 }
    : { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
  return [...wins.values()].sort((a, b) => (+a.el.style.zIndex || 0) - (+b.el.style.zIndex || 0)).map((w) => ({
    name: w.proc.name, title: w.proc.title, icon: w.proc.icon, entry: w.proc.entry, bundled: !!w.proc.bundled,
    args: { ...(w.proc.args || {}), geom: geom(w.el), maximized: w.el.classList.contains('wors-maximized') },
  })).filter((s) => s.name !== 'Notepad' || (s.args && s.args.path));
}
async function saveSessionNow() {
  if (KIOSK) return;
  try { await fs.write(SESSION_FILE, JSON.stringify({ saved: new Date().toISOString(), windows: sessionData() }, null, 2), { parents: true }); } catch { /* the session is lost, like tears in rain */ }
}
const saveSession = debounce(() => { if (!shuttingDown) saveSessionNow(); }, 1200);

async function restoreSession() {
  if (kernelVar('--session-restore', 'on') === 'off') return false;
  let s;
  try { s = await fs.readJson(SESSION_FILE); } catch { return false; }
  if (!s || !Array.isArray(s.windows) || !s.windows.length) return false;
  for (const win of s.windows) {
    await proc.spawn({ name: win.name, title: win.title, icon: win.icon, entry: win.entry, bundled: win.bundled, args: win.args || {} }).catch(() => {});
  }
  toast(`Restored ${s.windows.length} window${s.windows.length > 1 ? 's' : ''} from ${SESSION_FILE}.`);
  return true;
}

/* --------------------------------------------------------- kernel events */

function onKernelMessage(msg) {
  if (msg.machine !== machine) return;
  switch (msg.type) {
    case 'spawn': openWindow(msg.proc); break;
    case 'signal': removeWindow(msg.pid); break;
    case 'proc-update': {
      const w = wins.get(msg.proc.pid);
      if (w) {
        w.proc.args = msg.proc.args || w.proc.args;
        if (msg.proc.title && w.titleText.textContent !== msg.proc.title) {
          w.proc.title = msg.proc.title;
          w.titleText.textContent = msg.proc.title;
          w.task.querySelector('.wors-task-label').textContent = msg.proc.title;
          w.task.title = msg.proc.title;
          if (phone) phoneState();
        }
      }
      break;
    }
    case 'fs-change': {
      const paths = [msg.path, msg.to].filter(Boolean);
      if (chat) chat.changed(...paths); else if (paths.some((p) => p.startsWith('/home/user/.config/chat/'))) startChat();
      // .wapp files only: installing an app writes hundreds of files into /apps/<name>/.
      if (paths.some((p) => p === '/apps' || /^\/apps\/[^/]+\.wapp$/.test(p) || p === '/')) refreshApps();
      if (paths.some((p) => p === DESKTOP_DIR || p.startsWith(DESKTOP_DIR + '/') || DESKTOP_DIR.startsWith(p + '/'))) refreshDesktopFiles();
      const look = W.lookChange(msg);
      if (look === 'theme') { loadCss('wors-user-css', '/etc/user.css').then(applyShell); loadThemeState(); }
      if (look === 'snippets') W.loadSnippets(document).then(() => setTimeout(applyShell, 350));
      if (paths.includes(SCRIPTS_FILE)) runScripts();
      if (paths.includes('/etc/kernel.css')) {
        loadCss('wors-kernel-css', '/etc/kernel.css').then(() => {
          applyShell();
          for (const k of Object.keys(prefOverride)) delete prefOverride[k];
          applyPhoneMode(); volumeIcon();
          if (panelEl && !panelEl.hidden) renderPanel();
        });
      }
      if (paths.some((p) => p.startsWith('/home/user'))) fileIndex = null;
      break;
    }
    case 'notify': toast(msg.body, '', `${msg.icon || '🔔'} ${msg.title}`, { notification: { title: msg.title, icon: msg.icon || '🔔' } }); break;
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
    const now = new Date(j.now);
    // A phone status bar has room for hours and minutes, not for seconds and AM/PM (QuickJS ignores toLocaleTimeString's options).
    const hour12 = pref('clock-format', '24h') === '12h';
    const t = phone ? (hour12 ? formatTime(now, { hour12 }) : phoneTime(now)) : formatTime(now, { hour12, seconds: pref('clock-seconds', 'off') === 'on' });
    const d = !phone && pref('clock-date', 'on') !== 'off' ? formatDate(now) : '';
    if (clockEl.dataset.shown !== t + d) {
      clockEl.dataset.shown = t + d;
      clockEl.replaceChildren(h('span', { class: 'wors-clock-time' }, t), d ? h('span', { class: 'wors-clock-date' }, d) : '');
      clockEl.setAttribute('aria-label', `${t}, ${formatDate(now, { long: true })}. Calendar and notifications`);
    }
    clockEl.title = `GET /sys/time -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`;
    if (phone && homeClockEl) {
      if (homeClockEl.textContent !== t) homeClockEl.textContent = t;
      const d = phoneDate(now);
      if (homeDateEl.textContent !== d) homeDateEl.textContent = d;
    }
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
  const go = () => { sessionStorage.setItem('wors-fastboot', '1'); location.reload(); };
  setTimeout(() => {
    addEventListener('keydown', go, { once: true });
    el.addEventListener('click', go, { once: true });
  }, 600);
}

// A key pressed inside an isolated app, sent on by os/isolation.js: run WOrS's shortcut for it, if it has one.
function appKey(e, pid) { const name = hotkeyName(e); if (name) hotkey(name, pid); }

window.wors = {
  appKey, wins, apps: () => apps, openWindow, focusWin, panic, toast, shutdown, reboot, hotkey, keyAction: W.keyAction, snapTo, contextMenu, phone: () => phone, home: () => phoneHome(), recents: () => openRecents(),
  altUp, lock, unlock, sleep: sleepNow, signOut, openPanel, closePanel, shortcuts: showShortcuts, locked: () => locked, notifications: () => notes,
};
if (typeof __publish === 'function') __publish(window.wors);

boot().catch((e) => {
  if (e && e.message === 'halt') return;
  console.error(e);
  line(`Boot failed: ${e && e.message ? e.message : e}`, 'wors-boot-error');
});
