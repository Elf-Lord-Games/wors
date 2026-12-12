/*
 * WOrS (Electron): the main process. It is kept thin on purpose. Features go
 * in WOrS itself; this file only does what a web page can't:
 *
 *  1. Serve WOrS over http://127.0.0.1:<port> (server.js), with the same
 *     _host/* endpoints wors-host.py has on bare metal.
 *  2. Unchain the Browser: drop X-Frame-Options and CSP frame-ancestors from
 *     framed pages, relax CORS for WOrS, and do the privileged half of the
 *     WOrS Unchained protocol (preload.js does the rest).
 *  3. Developer conveniences: DevTools, reload, and --dev.
 *
 * Usage: electron . [--dev] [--root=<folder>] [--port=<n>] [--profile=<folder>]
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell, webFrameMain } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const server = require('./server');
const { createUpdater, versionOf } = require('./update');

/* ------------------------------------------------------------- settings */

const argv = process.argv.slice(app.isPackaged ? 1 : 2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };

const DEV = flag('dev');
// The port is part of the origin, and the origin owns the disk (IndexedDB), so
// it stays fixed. 9677 is "WORS" on a phone keypad.
const PORT = Number(option('port') || process.env.WORS_PORT || 9677);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(option('root')
  || (app.isPackaged && !DEV ? path.join(process.resourcesPath, 'wors') : null)
  || (app.isPackaged ? process.cwd() : path.join(__dirname, '..')));

const isWors = (u) => { try { return new URL(u).origin === ORIGIN; } catch { return false; } };
const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };

// WOrS has no CSP on purpose (it evaluates apps in QuickJS); Electron's warning about that is noise.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

if (!fs.existsSync(path.join(ROOT, 'sw.js'))) {
  dialog.showErrorBox('WOrS', `There's no WOrS in ${ROOT} (no sw.js). Pass --root=<folder> with a WOrS checkout.`);
  app.exit(1);
}
// A separate profile is a separate disk (and allows a second instance).
if (option('profile')) app.setPath('userData', path.resolve(option('profile')));
if (!app.requestSingleInstanceLock()) app.exit(0);

// WOrS updates (PR #6) go in the user-data folder and are served instead of
// the built-in copy. Not with --dev or --root: then you're serving your own.
const updater = DEV || option('root') ? null : createUpdater({
  builtin: ROOT,
  state: path.join(app.getPath('userData'), 'wors-updates'),
  fetch: (url) => require('electron').net.fetch(url),
});
const servedRoot = () => (updater ? updater.root() : ROOT);

/* ------------------------------------------------------------- the host */

function info() {
  return {
    name: 'WOrS Desktop',
    kind: 'electron', // bare metal says nothing here; wm.js tells them apart by this
    version: versionOf(servedRoot()), // the WOrS being served
    builtin: versionOf(ROOT),
    updated: servedRoot() !== ROOT,
    update: !!updater, // the kernel's sys/update installs through _host/update
    app: app.getVersion(), // the Electron shell; it doesn't update itself
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    dev: DEV,
  };
}

function power(action) {
  if (action === 'reboot') app.relaunch({ args: process.argv.slice(1) });
  app.exit(0);
}

/* ----------------------------------------------------------- Unchained */

/** Pages framed by the Browser, so a download can find the tab it came from. */
const adopted = new Map();
const frameKey = (f) => `${f.processId}:${f.routingId}`;
const inWors = (f) => !!f && !!f.top && isWors(f.top.url);

ipcMain.on('wors:hello', (e) => { e.returnValue = { origin: ORIGIN, version: `${app.getVersion()}-electron` }; });

ipcMain.handle('wors:register', (e) => {
  const f = e.senderFrame;
  if (!f || !isWors(f.url)) return { ok: false };
  return inWors(f) ? { ok: true } : { ok: false, why: 'WOrS is framed by something else' };
});

ipcMain.handle('wors:adopt', (e, url) => remember(e.senderFrame, url));
ipcMain.handle('wors:page', (e, url) => remember(e.senderFrame, url));

function remember(f, url) {
  if (!f || !f.parent || !inWors(f) || typeof url !== 'string') return { ok: false };
  adopted.set(frameKey(f), { frame: f, url, t: Date.now() });
  return { ok: true };
}

const jobs = new Map();
let jobSeq = 0;

/* Fetch past CORS for WOrS. By URL, never with cookies (any app inside WOrS can
   ask); a download the user clicked keeps them. Bytes go back in chunks. */
ipcMain.on('wors:fetch', async (e, { id, url, jobId }) => {
  const f = e.senderFrame;
  const send = (m) => { try { if (!f.detached) f.send('wors:fetch-event', { id, ...m }); } catch { /* frame went away */ } };
  if (!f || !isWors(f.url) || !inWors(f)) return send({ error: true, status: 403, statusText: 'Forbidden (not WOrS)' });
  let credentials = 'omit';
  if (jobId) {
    const job = jobs.get(jobId);
    if (!job) return send({ error: true, status: 410, statusText: 'Gone (that download ticket expired)' });
    jobs.delete(jobId);
    ({ url, credentials } = job);
  }
  if (typeof url !== 'string' || !/^(https?|data):/i.test(url)) return send({ error: true, status: 400, statusText: 'Bad Request (http, https or data URLs only)' });
  let res;
  try {
    res = await session.defaultSession.fetch(url, { credentials, redirect: 'follow', cache: 'no-store' });
  } catch (err) {
    return send({ error: true, status: 502, statusText: `Bad Gateway (${err.message})` });
  }
  send({
    head: {
      status: res.status, statusText: res.statusText, url: res.url,
      type: (res.headers.get('content-type') || '').split(';')[0].trim(),
      filename: filenameFrom(res, res.url || url),
      size: +(res.headers.get('content-length') || 0),
    },
  });
  try {
    for await (const chunk of res.body) send({ chunk });
    send({ done: true });
  } catch (err) {
    send({ error: true, status: 502, statusText: `Bad Gateway (${err.message})` });
  }
});

function filenameFrom(res, url) {
  const cd = res.headers.get('content-disposition') || '';
  let m = cd.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
  if (m) { try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ } }
  m = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (m) return m[1].trim();
  try {
    const p = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (p) return decodeURIComponent(p);
  } catch { /* fall through */ }
  return '';
}

/** Which Browser tab started this download: same origin first, then the latest. */
function frameForDownload(url) {
  const live = [...adopted.entries()].filter(([k, a]) => {
    if (a.frame.detached) { adopted.delete(k); return false; }
    return true;
  }).map(([, a]) => a).sort((a, b) => b.t - a.t);
  return live.find((a) => originOf(a.url) === originOf(url)) || live[0] || null;
}

function unchain(ses) {
  /* Framing: drop X-Frame-Options, and only the frame-ancestors part of CSP
     (unlike the extension, Electron can edit a header, not just drop it).
     CORS: requests WOrS makes to other origins get let through. Electron
     allows one listener per webRequest event, so both live here. */
  const cors = new Map();
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    const origin = h.Origin || h.origin;
    if (origin === ORIGIN && !isWors(d.url)) {
      cors.set(d.id, {
        headers: h['Access-Control-Request-Headers'] || h['access-control-request-headers'] || '',
        method: h['Access-Control-Request-Method'] || h['access-control-request-method'] || '',
      });
    }
    cb({ requestHeaders: h });
  });
  const done = (d) => cors.delete(d.id);
  ses.webRequest.onCompleted(done);
  ses.webRequest.onErrorOccurred(done);

  ses.webRequest.onHeadersReceived((d, cb) => {
    const h = d.responseHeaders || {};
    const del = (name) => { for (const k of Object.keys(h)) if (k.toLowerCase() === name) delete h[k]; };
    let statusLine;
    if (d.resourceType === 'subFrame') {
      del('x-frame-options');
      for (const k of Object.keys(h)) {
        if (k.toLowerCase() !== 'content-security-policy') continue;
        h[k] = h[k].map((v) => v.split(';').filter((x) => !/^\s*frame-ancestors\b/i.test(x)).join(';'));
      }
    }
    const c = cors.get(d.id);
    if (c) {
      const credentials = Object.keys(h).some((k) => k.toLowerCase() === 'access-control-allow-credentials');
      for (const k of ['access-control-allow-origin', 'access-control-allow-headers', 'access-control-allow-methods', 'access-control-expose-headers']) del(k);
      h['Access-Control-Allow-Origin'] = [ORIGIN];
      h['Access-Control-Expose-Headers'] = ['*'];
      if (d.method === 'OPTIONS') {
        h['Access-Control-Allow-Methods'] = [c.method || 'GET, POST, PUT, PATCH, DELETE, HEAD'];
        if (c.headers) h['Access-Control-Allow-Headers'] = [c.headers];
        h['Access-Control-Max-Age'] = ['600'];
        if (d.statusCode >= 300) statusLine = 'HTTP/1.1 204 No Content';
      }
      if (credentials) h['Access-Control-Allow-Credentials'] = ['true'];
    }
    cb(statusLine ? { responseHeaders: h, statusLine } : { responseHeaders: h });
  });

  // A download from a page in the Browser goes into the WOrS filesystem, like
  // the extension does: cancel it here and hand the page a ticket for it.
  ses.on('will-download', (event, item) => {
    const url = item.getURL();
    if (!/^https?:/i.test(url) || isWors(url)) return;
    const a = frameForDownload(url);
    if (!a) return;
    event.preventDefault();
    const jobId = `dl-${Date.now().toString(36)}-${++jobSeq}`;
    jobs.set(jobId, { url, credentials: 'include' });
    setTimeout(() => jobs.delete(jobId), 5 * 60 * 1000);
    a.frame.send('wors:download', { jobId, url, filename: item.getFilename(), mime: item.getMimeType(), size: item.getTotalBytes() });
  });

  // WOrS may use anything. Framed sites get the harmless permissions only.
  // storage-access lets framed sites ask for their cookies, so logins in the Browser can work.
  const SAFE = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'notifications', 'storage-access', 'top-level-storage-access']);
  ses.setPermissionRequestHandler((_wc, permission, cb, d) => cb(isWors(d.requestingUrl) || SAFE.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission, origin) => isWors(origin) || SAFE.has(permission));

  // Sites (Google sign-in, for one) are rude to user agents that say Electron.
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|wors-desktop|WOrS)\/\S+/g, ''));
}

/* ---------------------------------------------------------- the window */

let win = null;

function setupContents(wc) {
  // Load errors in framed pages become status codes in the Browser.
  wc.on('did-fail-provisional-load', (_e, code, desc, url, isMainFrame, pid, rid) => {
    if (isMainFrame || code === -3) return; // -3 is ERR_ABORTED
    let f = null;
    try { f = webFrameMain.fromId(pid, rid); } catch { /* gone */ }
    const parent = f && f.parent;
    if (parent && isWors(parent.url) && inWors(parent)) parent.send('wors:nav-error', { url, error: `net::${desc}` });
  });

  // New windows: WOrS's own (sign-in popups) open here; websites open in the
  // real browser, which is what "open in a new tab" means from inside WOrS.
  wc.setWindowOpenHandler(({ url }) => {
    if (isWors(url)) return { action: 'allow' };
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Nothing framed gets to navigate WOrS itself away.
  wc.on('will-navigate', (e, url) => { if (!isWors(url)) e.preventDefault(); });

  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const mod = process.platform === 'darwin' ? input.meta : input.control;
    const key = input.key.toLowerCase();
    if (input.key === 'F12' || (mod && input.shift && key === 'i')) { e.preventDefault(); wc.toggleDevTools(); }
    else if (mod && input.shift && key === 'r') { e.preventDefault(); wc.reloadIgnoringCache(); }
    else if (input.key === 'F11') { e.preventDefault(); const w = BrowserWindow.fromWebContents(wc); if (w) w.setFullScreen(!w.isFullScreen()); }
    else if (mod && !input.shift && (key === '=' || key === '+')) { e.preventDefault(); wc.setZoomLevel(wc.getZoomLevel() + 0.5); }
    else if (mod && !input.shift && key === '-') { e.preventDefault(); wc.setZoomLevel(wc.getZoomLevel() - 0.5); }
    else if (mod && !input.shift && key === '0') { e.preventDefault(); wc.setZoomLevel(0); }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: DEV ? 'WOrS (dev)' : 'WOrS',
    backgroundColor: '#000000',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true, // runs preload.js in every frame, like a content script
    },
  });
  if (DEV) win.on('page-title-updated', (e, t) => { e.preventDefault(); win.setTitle(`${t} (dev: ${ROOT})`); });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.on('closed', () => { win = null; });
  win.loadURL(`${ORIGIN}/`);
  if (DEV) win.webContents.openDevTools({ mode: 'detach' });
}

/* ------------------------------------------------------------- --dev */

/* With --dev, edits to the source rebuild the bundles (npm run build in the
   repo), so they show up on the next reload (Ctrl+Shift+R). */
function watch() {
  const esbuild = path.join(ROOT, 'node_modules', 'esbuild');
  if (!fs.existsSync(esbuild)) {
    console.log(`[wors] --dev: no ${esbuild}, so edits to bundled source won't rebuild. Run "npm ci" in ${ROOT}.`);
    return;
  }
  let timer = null;
  let quietUntil = 0;
  let building = false;
  const build = () => {
    building = true;
    console.log('[wors] source changed, rebuilding bundles…');
    // Electron's own binary is a perfectly good Node.
    const p = spawn(process.execPath, [path.join('scripts', 'build.mjs')], { cwd: ROOT, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' });
    p.on('exit', (code) => {
      building = false;
      quietUntil = Date.now() + 1500; // the build rewrites watched HTML files
      console.log(code === 0 ? '[wors] rebuilt. Reload WOrS (Ctrl+Shift+R) to see it.' : `[wors] build failed (exit ${code})`);
      if (win && code === 0) win.setTitle(`WOrS (dev: rebuilt, Ctrl+Shift+R to reload)`);
    });
  };
  fs.watch(ROOT, { recursive: true }, (_ev, file) => {
    if (!file || building || Date.now() < quietUntil) return;
    const rel = file.split(path.sep).join('/');
    if (!/^(os|apps|runtime|examples)\//.test(rel) || rel.startsWith('runtime/dist/')) return;
    clearTimeout(timer);
    timer = setTimeout(build, 300);
  });
  console.log(`[wors] --dev: serving ${ROOT} and watching it for changes`);
}

/* ----------------------------------------------------------------- go */

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('web-contents-created', (_e, wc) => setupContents(wc));
app.on('window-all-closed', () => app.quit()); // WOrS is the OS; no window, no OS, on macOS too

app.whenReady().then(async () => {
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }])
    : null);
  try {
    await server.start({ root: servedRoot, port: PORT, info, power, updater });
  } catch (err) {
    dialog.showErrorBox('WOrS', `Couldn't listen on ${ORIGIN} (${err.code || err.message}). Another program has the port; try --port=<n>. A different port is a different disk.`);
    app.exit(1);
    return;
  }
  unchain(session.defaultSession);
  if (DEV) watch();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});
