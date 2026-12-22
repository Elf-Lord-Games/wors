// The WOrS host: docs/host-api.md, in plain JavaScript.
//
// Everything that is the contract lives here: HTTP, the header and origin
// guard, routing, static files, validation, error statuses, which disks are
// offered and the confirm tokens, how Wi-Fi networks are listed, how updates
// are unpacked and served. Everything that touches the machine goes through
// two objects passed in, `platform` and `machine`, described in
// docs/host-hooks.md. This file imports nothing engine-specific, so it runs
// unchanged on QuickJS on Linux (host/hooks/), on the WOrS kernel, or in Node.

import { utf8, fromUtf8, byteLength, sha256, gunzip, untar } from './bytes.js';

export class HostError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const TAG_RE = /^v\d+\.\d+\.\d+$/;
const MAX_BODY = 4096;
const MAX_HEAD = 16384;
const MAX_READ = 1 << 20;
const MAX_STATE_FILE = 32 * 1024 * 1024;
const STATE_PREFIX = '/_host/state/';
const MAX_DOWNLOAD = 300 * 1024 * 1024;
const MIN_FREE = 512 * 1024 * 1024;
const MIN_DISK = 1024 * 1024 * 1024;
const PERSISTENCE_LABEL = 'persistence';
const HOST_NAME_RE = /^(?=.{1,254}$)(?!-)[A-Za-z0-9-]{1,63}(\.(?!-)[A-Za-z0-9-]{1,63})*\.?$/;
const TARGET_RE = /^([A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\]):(\d{1,5})$/;

const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript',
  css: 'text/css', json: 'application/json', svg: 'image/svg+xml', wasm: 'application/wasm', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4',
  webm: 'video/webm', xml: 'application/xml', webmanifest: 'application/manifest+json', map: 'application/json',
  pdf: 'application/pdf', zip: 'application/zip', wapp: 'application/zip',
};

const REASONS = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 301: 'Moved Permanently', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 413: 'Content Too Large', 421: 'Misdirected Request', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 507: 'Insufficient Storage',
};

/** A hook's failure as a HostError: hooks throw {status, message}, or anything else (500). */
function asHostError(e) {
  if (e instanceof HostError) return e;
  if (e && Number.isInteger(e.status) && e.status >= 400 && e.status < 600) return new HostError(e.status, String(e.message));
  return new HostError(500, `${e && e.name ? e.name : 'Error'}: ${e && e.message ? e.message : e}`);
}

function cleanText(value, name, maxBytes) {
  if (typeof value !== 'string' || !value || byteLength(value) > maxBytes || /[\x00-\x1f\x7f]/.test(value)) {
    throw new HostError(400, `${name} must be 1 to ${maxBytes} bytes of printable text`);
  }
  return value;
}

function parseBody(req) {
  let b;
  try {
    b = JSON.parse(req.body.length ? fromUtf8(req.body) ?? '' : '{}');
  } catch {
    b = undefined;
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HostError(400, 'send a JSON object');
  return b;
}

/**
 * Starts the host. config: {root, state, port, fake, repo, name}.
 * Returns {stop()}.
 */
export function startHost({ platform, machine, config }) {
  const { files } = platform;
  const ROOT = config.root;
  const STATE = config.state;
  const PORT = config.port;
  const REPO = config.repo || 'Elf-Lord-Games/wors';
  const FAKE = Boolean(config.fake && machine.fake);
  const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
  // An isolated app's origin, <app>.app.localhost: one DNS label, then this port (docs/app-isolation.md).
  const APP_HOST = new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.app\\.localhost(?::${PORT})?$`);
  // The Host names this host answers to, besides app hosts. Anything else is 421, so a page
  // whose own name was re-pointed at 127.0.0.1 (DNS rebinding) never shares an origin with WOrS.
  const OWN_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'].flatMap((h) => [h, `${h}:${PORT}`]));

  // ------------------------------------------------------------- files
  const readText = (path) => {
    const b = files.readFile(path);
    return b ? fromUtf8(b) : null;
  };
  const isFile = (path) => files.stat(path)?.type === 'file';
  const isDir = (path) => files.stat(path)?.type === 'dir';

  /** root/parts, only if it really is inside root, symlinks followed. */
  function childPath(root, ...parts) {
    const base = files.realpath(root);
    if (!base) return null;
    const joined = [base, ...parts].join('/');
    const real = files.realpath(joined) || joined;
    return real === base || real.startsWith(base.endsWith('/') ? base : base + '/') ? real : null;
  }

  function servedRoot() {
    const tag = (readText(`${STATE}/current`) || '').trim();
    if (TAG_RE.test(tag)) {
      const path = childPath(`${STATE}/releases`, tag);
      if (path && isFile(`${path}/index.html`)) return path;
    }
    return ROOT;
  }

  function versionOf(root) {
    const kernel = readText(`${root}/os/kernel.js`);
    const m = kernel && /KERNEL_VERSION = '([^']+)'/.exec(kernel);
    if (m) return m[1];
    try {
      return JSON.parse(readText(`${root}/package.json`)).version ?? null;
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------- updates
  let installing = false;

  async function installRelease(tag) {
    const url = `https://codeload.github.com/${REPO}/tar.gz/refs/tags/${tag}`;
    const archive = await machine.download(url, MAX_DOWNLOAD);
    const entries = untar(gunzip(archive, 4 * MAX_DOWNLOAD));
    files.mkdir(`${STATE}/releases`);
    const work = `${STATE}/update-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    files.mkdir(work);
    try {
      const unpacked = `${work}/wors`;
      files.mkdir(unpacked);
      for (const e of entries) {
        // GitHub tarballs have one top-level folder: drop it, and anything that would leave it.
        const segs = e.path.split('/').slice(1).filter((s) => s && s !== '.');
        if (!segs.length || segs.some((s) => s === '..' || s.includes('\\') || s.includes('\0'))) continue;
        const dest = `${unpacked}/${segs.join('/')}`;
        if (e.type === 'dir') {
          files.mkdir(dest);
        } else {
          files.mkdir(dest.slice(0, dest.lastIndexOf('/')));
          files.writeFile(dest, e.data);
        }
      }
      if (!isFile(`${unpacked}/index.html`)) throw new Error("that release doesn't look like WOrS");
      const final = `${STATE}/releases/${tag}`;
      files.remove(final);
      files.rename(unpacked, final);
      files.writeFile(`${STATE}/current.tmp`, utf8(tag));
      files.rename(`${STATE}/current.tmp`, `${STATE}/current`);
      // Keep only the new release: rollback goes to the built-in WOrS.
      for (const old of files.list(`${STATE}/releases`) || []) if (old !== tag) files.remove(`${STATE}/releases/${old}`);
      return versionOf(final);
    } finally {
      files.remove(work);
    }
  }

  async function update(req) {
    let b;
    try {
      b = parseBody(req);
    } catch {
      throw new HostError(400, 'send JSON: {"tag": "v1.2.3"}');
    }
    const tag = b.tag;
    if (typeof tag !== 'string' || !TAG_RE.test(tag)) throw new HostError(400, 'tag must look like v1.2.3');
    if (installing) throw new HostError(409, 'an update is already being installed');
    installing = true;
    try {
      return { ok: true, installed: tag, version: await installRelease(tag) };
    } catch (e) {
      const err = asHostError(e);
      if (err.status === 501) throw err; // this machine can't download at all
      throw new HostError(502, `couldn't install ${tag}: ${err.message}`);
    } finally {
      installing = false;
    }
  }

  function rollback() {
    files.remove(`${STATE}/current`);
    return { ok: true, version: versionOf(ROOT) };
  }

  // --------------------------------------------------------- storage
  let settingUp = false;

  function describe(d) {
    return { device: d.device, model: (d.model || '').trim() || null, size: Number(d.size) || 0, removable: Boolean(d.removable), transport: d.transport ?? null };
  }

  /** What a person agreed to: this mode, on this very disk (docs/host-api.md: opaque to WOrS). */
  function confirmToken(mode, d) {
    const ident = String(d.wwn || '').trim() || [d.serial, d.model].map((x) => String(x || '').trim()).join('|');
    return sha256(JSON.stringify([mode, d.device, ident, Number(d.size) || 0])).slice(0, 20);
  }

  async function storageStatus() {
    const st = await machine.storageState();
    const disks = await machine.blockDevices();
    const medium = st.medium ? disks.find((d) => d.device === st.medium) ?? null : null;
    const status = {
      live: Boolean(st.live), persistent: Boolean(st.persistence), medium: medium ? describe(medium) : null,
      persistence: null, pending: null, options: [],
    };
    if (st.persistence) {
      status.persistence = st.persistence;
      return status;
    }
    const labelled = disks.flatMap((d) => d.volumes || []).find((v) => v.label === PERSISTENCE_LABEL);
    if (labelled) {
      // Made, but only used from the next boot.
      status.pending = { device: labelled.device, reboot: true };
      return status;
    }
    if (medium && !medium.readOnly) {
      const free = await machine.freeSpace(medium.device);
      if (free && free.bytes >= MIN_FREE) {
        status.options.push({ ...describe(medium), mode: 'free-space', free: free.bytes, erases: false, confirm_token: confirmToken('free-space', medium) });
      }
    }
    for (const d of disks) {
      if (d.device === medium?.device || d.readOnly || d.inUse || (Number(d.size) || 0) < MIN_DISK) continue;
      // No WWN or serial: two identical disks would look the same, so never erase it.
      if (!String(d.wwn || '').trim() && !String(d.serial || '').trim()) continue;
      status.options.push({ ...describe(d), mode: 'erase-disk', erases: true, confirm_token: confirmToken('erase-disk', d) });
    }
    return status;
  }

  async function enablePersistence(req) {
    const { mode, device, confirm_token: token } = parseBody(req);
    if (mode !== 'free-space' && mode !== 'erase-disk') throw new HostError(400, 'mode must be "free-space" or "erase-disk"');
    if (typeof device !== 'string' || typeof token !== 'string' || !token) {
      throw new HostError(400, "send the option's confirm_token, to show a person agreed to this");
    }
    if (settingUp) throw new HostError(409, 'storage is already being set up');
    settingUp = true;
    try {
      const status = await storageStatus();
      if (status.persistent || status.pending) {
        throw new HostError(409, status.persistent ? 'files are already kept' : 'reboot to start keeping files');
      }
      const option = status.options.find((o) => o.device === device && o.mode === mode);
      if (!option) throw new HostError(404, `${device} isn't offered for ${mode}`);
      if (option.confirm_token !== token) {
        throw new HostError(409, `${device} isn't the disk you agreed to any more (was it swapped?). Look again and confirm.`);
      }
      let part;
      if (mode === 'free-space') {
        const free = await machine.freeSpace(device);
        if (!free) throw new HostError(500, `${device} has no free space any more`);
        part = await machine.addPartition(device, free.start);
        try {
          await machine.formatPersistence(part);
        } catch (e) {
          // Give the space back, so trying again starts from where we were.
          try { await machine.removePartition(device, part); } catch { /* keep the first error */ }
          throw e;
        }
      } else {
        part = await machine.eraseAndPartition(device);
        await machine.formatPersistence(part);
      }
      return [202, { ok: true, device: part, reboot: true }];
    } finally {
      settingUp = false;
    }
  }

  // --------------------------------------------------------- network
  async function networkStatus() {
    const s = await machine.networkStatus();
    const wired = s.wired ? { device: s.wired.device, connection: s.wired.connection ?? '' } : null;
    let wifi = null;
    if (s.wifi) {
      wifi = { device: s.wifi.device, connected: Boolean(s.wifi.connected), ssid: null, signal: null };
      if (wifi.connected && s.wifi.ssid) {
        wifi.ssid = s.wifi.ssid;
        wifi.signal = s.wifi.signal ?? null;
        if (s.wifi.security !== undefined) wifi.security = s.wifi.security;
      }
    }
    const connectivity = ['full', 'limited', 'portal', 'none'].includes(s.connectivity) ? s.connectivity : 'unknown';
    return {
      state: wired ? 'wired' : wifi?.connected ? 'wifi' : 'offline',
      connectivity, internet: connectivity === 'full', wired, wifi,
    };
  }

  async function wifiDevice() {
    const s = await networkStatus();
    if (!s.wifi) throw new HostError(404, 'this computer has no Wi-Fi');
    return s.wifi;
  }

  async function wifiNetworks(rescan) {
    await wifiDevice();
    const raw = await machine.wifiScan(rescan);
    const saved = new Set(await machine.wifiSaved());
    const best = new Map();
    for (const r of raw) {
      if (!r.ssid) continue; // hidden network
      const security = String(r.security || '').trim();
      const n = {
        ssid: r.ssid, signal: Math.max(0, Math.min(100, Number(r.signal) || 0)), security: security === '--' ? '' : security,
        active: Boolean(r.active), saved: saved.has(r.ssid),
      };
      n.secure = Boolean(n.security);
      const old = best.get(n.ssid);
      if (!old || n.active || (!old.active && n.signal > old.signal)) best.set(n.ssid, n);
    }
    const key = (n) => [n.active ? 0 : 1, n.saved ? 0 : 1, -n.signal];
    return [...best.values()].sort((x, y) => {
      const a = key(x);
      const b = key(y);
      return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (x.ssid.toLowerCase() < y.ssid.toLowerCase() ? -1 : 1);
    });
  }

  async function wifiConnect(req) {
    const b = parseBody(req);
    const ssid = cleanText(b.ssid, 'ssid', 32);
    const password = b.password === undefined || b.password === null || b.password === '' ? null : cleanText(b.password, 'password', 64);
    await wifiDevice();
    await machine.wifiConnect(ssid, password);
    return { ok: true, ...(await networkStatus()) };
  }

  async function wifiDisconnect() {
    const wifi = await wifiDevice();
    if (wifi.connected) await machine.wifiDisconnect(wifi.device);
    return { ok: true, ...(await networkStatus()) };
  }

  async function wifiForget(req) {
    const ssid = cleanText(parseBody(req).ssid, 'ssid', 32);
    const n = await machine.wifiForget(ssid);
    if (!n) throw new HostError(404, `no saved network called ${ssid}`);
    return { ok: true, forgotten: n };
  }

  // ------------------------------------------------------------ info
  function info() {
    const root = servedRoot();
    const sys = platform.system();
    const out = {
      name: config.name || 'WOrS Live',
      kind: 'bare-metal',
      hostname: sys.hostname || 'wors',
      ...(sys.os === 'Linux' ? { linux: sys.release } : {}),
      arch: sys.arch,
      version: versionOf(root),
      builtin: versionOf(ROOT),
      updated: root !== ROOT,
      update: Boolean(machine.features?.update),
      storage: Boolean(machine.features?.storage),
      network: Boolean(machine.features?.network),
    };
    if (FAKE) out.fake = true;
    return out;
  }

  // ------------------------------------------- the engine's network
  // For a browser engine that runs as native programs on this machine (the
  // WOrS kernel): it reaches the network through the host. Only connections
  // the platform marks `guest` may use these, never one from the network.

  async function dns(req) {
    let name = null;
    for (const pair of req.query.split('&')) {
      if (!pair.startsWith('name=')) continue;
      try {
        name = decodeURIComponent(pair.slice(5));
      } catch {
        name = '';
      }
    }
    if (typeof name !== 'string' || !HOST_NAME_RE.test(name)) throw new HostError(400, 'send ?name= with a host name');
    if (!machine.resolve) throw new HostError(501, 'this machine has no DNS');
    const addresses = await machine.resolve(name.replace(/\.$/, '').toLowerCase());
    if (!Array.isArray(addresses) || !addresses.length) throw new HostError(404, `${name} has no address`);
    return { name, addresses };
  }

  /** CONNECT host:port: once the machine has connected, bytes pass through unchanged. */
  async function tunnel(conn, req, early) {
    const m = TARGET_RE.exec(req.path);
    const port = m ? Number(m[2]) : 0;
    if (!m || !(port >= 1 && port <= 65535)) return sendJson(conn, 400, { error: 'CONNECT needs host:port' });
    if (!machine.dial) return sendJson(conn, 501, { error: 'this machine has no network' });
    const waiting = [early];
    let gone = false;
    conn.onData = (chunk) => {
      if (chunk === null) gone = true;
      else waiting.push(chunk.slice());
    };
    let remote;
    try {
      remote = await machine.dial(m[1].replace(/^\[|\]$/g, ''), port);
    } catch (e) {
      const err = asHostError(e);
      return gone ? conn.close() : sendJson(conn, err.status, { error: err.message });
    }
    if (gone) return remote.close();
    const box = outbox(conn);
    box.write(utf8('HTTP/1.1 200 Connection Established\r\n\r\n'));
    // While the guest's side is full, stop reading from the remote, if its stack can.
    box.onDrain = () => remote.resume && remote.resume();
    remote.onData = (chunk) => {
      if (chunk === null) box.end();
      else if (!box.write(chunk) && remote.pause) remote.pause();
    };
    conn.onData = (chunk) => {
      if (chunk === null) remote.close();
      else if (remote.write(chunk) === false) conn.close();
    };
    for (const chunk of waiting) if (chunk.length) remote.write(chunk);
  }

  // ------------------------------------------------- the engine's files
  // Under STATE/engine, for the engine's own data (cookies, caches, IndexedDB).
  // Only a guest connection reaches them; see "The engine's files".
  const ENGINE = `${STATE}/engine`;
  const ENGINE_TMP = `${STATE}/engine-tmp`;
  let tmpCount = 0;
  try {
    files.remove(ENGINE_TMP); // half-written files from before a power cut
  } catch { /* nothing to clean */ }

  /** The file a /_host/state/ path names, and whether it names a folder (a final /). */
  function enginePath(path) {
    const rest = path.slice(STATE_PREFIX.length);
    const folder = rest === '' || rest.endsWith('/');
    let parts;
    try {
      parts = (folder ? rest.slice(0, -1) : rest).split('/').map(decodeURIComponent);
    } catch {
      throw new HostError(400, 'bad path');
    }
    if (rest === '') parts = [];
    const bad = (s) => !s || s === '.' || s === '..' || s.length > 255 || /[\\/\x00]/.test(s);
    if (rest.length > 1024 || parts.length > 32 || parts.some(bad)) throw new HostError(400, 'bad path');
    return { path: [ENGINE, ...parts].join('/'), folder, root: parts.length === 0 };
  }

  function engineFiles(conn, req) {
    const { path, folder, root } = enginePath(req.path);
    const st = files.stat(path);
    const ok = (status = 200) => sendJson(conn, status, { ok: true });
    switch (req.method) {
      case 'GET':
      case 'HEAD': {
        if (folder) {
          if (root && !st) return sendJson(conn, 200, { entries: [] }, req.method === 'HEAD');
          if (st?.type !== 'dir') throw new HostError(404, 'no such folder');
          const entries = (files.list(path) || []).sort().map((name) => {
            const s = files.stat(`${path}/${name}`);
            return { name, type: s?.type === 'dir' ? 'dir' : 'file', size: s?.type === 'file' ? s.size : 0 };
          });
          return sendJson(conn, 200, { entries }, req.method === 'HEAD');
        }
        if (st?.type !== 'file') throw new HostError(404, st ? 'that is a folder' : 'no such file');
        if (req.method === 'HEAD') return send(conn, 200, 'application/octet-stream', null, { 'Content-Length': st.size }, true);
        const data = files.readFile(path);
        if (!data) throw new HostError(404, 'no such file');
        return send(conn, 200, 'application/octet-stream', data);
      }
      case 'PUT': {
        if (folder) {
          if (st && st.type !== 'dir') throw new HostError(409, 'a file is in the way');
          files.mkdir(path);
          return ok(st ? 200 : 201);
        }
        if (st && st.type !== 'file') throw new HostError(409, 'that is a folder');
        files.mkdir(path.slice(0, path.lastIndexOf('/')));
        files.mkdir(ENGINE_TMP);
        const tmp = `${ENGINE_TMP}/${++tmpCount}`;
        try {
          files.writeFile(tmp, req.body);
          files.rename(tmp, path); // all of it or none of it, even across a power cut
        } catch (e) {
          try { files.remove(tmp); } catch { /* keep the first error */ }
          throw e;
        }
        return ok(st ? 200 : 201);
      }
      case 'DELETE':
        if (root) throw new HostError(403, 'the whole folder stays');
        if (!st) throw new HostError(404, 'nothing there');
        files.remove(path);
        return ok();
      case 'MOVE': {
        if (root || !st) throw new HostError(root ? 403 : 404, root ? 'the whole folder stays' : 'nothing there');
        const dest = (req.headers.destination || '').replace(/^https?:\/\/[^/]+/, '');
        if (!dest.startsWith(STATE_PREFIX)) throw new HostError(400, `send Destination: ${STATE_PREFIX}<path>`);
        const target = enginePath(dest);
        if (target.root) throw new HostError(403, 'the whole folder stays');
        const to = target.path;
        if (to === path) return ok();
        if (to.startsWith(path + '/')) throw new HostError(409, 'a folder can\'t move into itself');
        const there = files.stat(to);
        if (there && there.type !== st.type) throw new HostError(409, 'something else is in the way');
        if (there?.type === 'dir') files.remove(to);
        files.mkdir(to.slice(0, to.lastIndexOf('/')));
        files.rename(path, to);
        return ok(there ? 200 : 201);
      }
      default:
        return send(conn, 405, 'application/json', utf8(JSON.stringify({ error: 'method not allowed' })), {
          Allow: 'GET, HEAD, PUT, DELETE, MOVE',
        });
    }
  }

  // ---------------------------------------------------------- routes
  const GUEST = { '/_host/dns': dns };
  const GET = {
    '/_host/info': info,
    '/_host/storage': storageStatus,
    '/_host/network': networkStatus,
    '/_host/network/wifi': async (req) => ({ networks: await wifiNetworks(req.query.split('&').includes('rescan=1')) }),
  };
  const POST = {
    '/_host/update': update,
    '/_host/rollback': rollback,
    '/_host/storage/enable': enablePersistence,
    '/_host/network/connect': wifiConnect,
    '/_host/network/disconnect': wifiDisconnect,
    '/_host/network/forget': wifiForget,
    '/_host/poweroff': () => [202, { ok: true, action: 'poweroff' }, () => power('poweroff')],
    '/_host/reboot': () => [202, { ok: true, action: 'reboot' }, () => power('reboot')],
  };
  if (FAKE) {
    GET['/_host/fake'] = () => ({ ok: true, ...machine.fake.state() });
    POST['/_host/fake/reset'] = (req) => {
      const body = parseBody(req);
      machine.fake.reset(body);
      rollback(); // the fake machine starts with the built-in WOrS
      return { ok: true, ...machine.fake.state() };
    };
    rollback();
  }

  function power(action) {
    // Answer first, then act half a second later, so the answer gets out.
    platform.setTimeout(() => {
      Promise.resolve()
        .then(() => machine.power(action))
        .catch((e) => platform.log(`wors-host: ${action} failed: ${e && e.message}`));
    }, 500);
  }

  function trusted(req) {
    if (req.headers['x-wors-host'] !== '1') return false;
    const origin = req.headers.origin;
    return origin === undefined || ALLOWED_ORIGINS.has(origin);
  }

  async function hostApi(req) {
    const own = (routes) => (Object.prototype.hasOwnProperty.call(routes, req.path) ? routes[req.path] : null);
    const guest = req.guest && req.method === 'GET' ? own(GUEST) : null;
    const route = guest || own(req.method === 'GET' || req.method === 'HEAD' ? GET : req.method === 'POST' ? POST : {});
    if (!route) return [404, { error: 'not found' }];
    if (!guest && !trusted(req)) {
      // info pretends not to exist, so a page can't even tell it's on WOrS.
      return req.path === '/_host/info' ? [404, { error: 'not found' }] : [403, { error: 'forbidden' }];
    }
    try {
      const out = await route(req);
      return Array.isArray(out) ? out : [200, out];
    } catch (e) {
      const err = asHostError(e);
      return [err.status, { error: err.message }];
    }
  }

  // ----------------------------------------------------- static files
  function staticFile(req) {
    const notFound = [404, 'text/plain; charset=utf-8', utf8('not found\n')];
    let segments;
    try {
      segments = req.path.split('/').map(decodeURIComponent);
    } catch {
      return [400, 'text/plain; charset=utf-8', utf8('bad path\n')];
    }
    if (segments.some((s) => s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0'))) return notFound;
    let path = childPath(servedRoot(), ...segments.filter((s) => s && s !== '.'));
    if (!path) return notFound;
    if (isDir(path)) {
      if (!req.path.endsWith('/')) return [301, null, null, { Location: req.path + '/' + (req.query ? '?' + req.query : '') }];
      path = `${path}/index.html`;
    }
    if (!isFile(path)) return notFound;
    const data = files.readFile(path);
    if (!data) return notFound;
    const ext = path.slice(path.lastIndexOf('/') + 1).split('.').pop().toLowerCase();
    return [200, TYPES[ext] || 'application/octet-stream', data];
  }

  // ------------------------------------------------ isolated apps
  // An app host serves only these three files, from os/app/. Everything else
  // there is 404: no /_host/, no guest routes, no other method.
  const APP_FILES = { '/.wors/boot.html': 'boot.html', '/.wors/client.js': 'client.js', '/.wors/sw.js': 'sw.js' };

  function appFile(conn, req) {
    const name = req.method === 'GET' && Object.prototype.hasOwnProperty.call(APP_FILES, req.path) ? APP_FILES[req.path] : null;
    const data = name ? files.readFile(`${servedRoot()}/os/app/${name}`) : null;
    if (!data) return sendJson(conn, 404, { error: 'not found' });
    send(conn, 200, name.endsWith('.html') ? TYPES.html : TYPES.js, data, { 'Service-Worker-Allowed': '/' });
  }

  // ------------------------------------------------------------ HTTP
  // Everything written to a connection goes through its outbox: at most CHUNK bytes per write,
  // and after a write returns false, nothing more until conn.onWritable(). So a guest's kernel
  // never holds more than one chunk for us (docs/host-hooks.md).
  const CHUNK = 4096;
  function outbox(conn) {
    if (conn.outbox) return conn.outbox;
    const queue = [];
    let off = 0, paused = false, ending = false;
    const pump = () => {
      paused = false;
      while (queue.length && !paused) {
        const buf = queue[0];
        const end = Math.min(off + CHUNK, buf.length);
        if (conn.write(buf.subarray(off, end)) === false) paused = true;
        if (end >= buf.length) { queue.shift(); off = 0; } else off = end;
      }
      if (queue.length) return;
      if (ending) conn.close(); // close() lets the last chunk go first, even after a false
      else if (!paused && box.onDrain) box.onDrain();
    };
    conn.onWritable = pump;
    const box = conn.outbox = {
      onDrain: null,
      write(bytes) {
        if (bytes.length) queue.push(bytes);
        if (!paused) pump();
        const i = queue.indexOf(bytes);
        if (i >= 0) queue[i] = bytes.slice(); // the caller may reuse its buffer
        return !paused;
      },
      end() {
        ending = true;
        if (!queue.length) conn.close();
      },
    };
    return box;
  }

  function send(conn, status, type, data, extra = {}, head = false) {
    const lines = [`HTTP/1.1 ${status} ${REASONS[status] || 'Status'}`, 'Server: wors-host', 'Cache-Control: no-cache', 'Connection: close'];
    if (type) lines.push(`Content-Type: ${type}`);
    if (!('Content-Length' in extra)) lines.push(`Content-Length: ${data ? data.length : 0}`);
    for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${v}`);
    const box = outbox(conn);
    if (conn.replying) conn.replying();
    box.write(utf8(lines.join('\r\n') + '\r\n\r\n'));
    if (!head && data && data.length) box.write(data);
    box.end();
  }

  const sendJson = (conn, status, obj, head) => send(conn, status, 'application/json', utf8(JSON.stringify(obj)), {}, head);

  async function handle(conn, req) {
    if (req.app) return appFile(conn, req);
    if (req.path === '/.wors/isolation' && (req.method === 'GET' || req.method === 'HEAD')) {
      return sendJson(conn, 200, { suffix: 'app.localhost' }, req.method === 'HEAD');
    }
    if (req.method === 'OPTIONS') return send(conn, 403, null, null); // never approve a preflight
    if (req.guest && (req.path + '/').startsWith(STATE_PREFIX)) {
      try {
        return engineFiles(conn, req.path === '/_host/state' ? { ...req, path: STATE_PREFIX } : req);
      } catch (e) {
        const err = asHostError(e);
        return sendJson(conn, err.status, { error: err.message });
      }
    }
    if (req.path.startsWith('/_host/')) {
      const [status, obj, after] = await hostApi(req);
      sendJson(conn, status, obj, req.method === 'HEAD');
      if (after) after();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(conn, 405, 'text/plain; charset=utf-8', utf8('method not allowed\n'), { Allow: 'GET, HEAD' });
    }
    const [status, type, data, extra] = staticFile(req);
    send(conn, status, type, data, extra, req.method === 'HEAD');
  }

  function parseHead(text) {
    const lines = text.split('\r\n');
    const m = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/.exec(lines[0]);
    if (!m) return null;
    const headers = {};
    for (const line of lines.slice(1)) {
      const i = line.indexOf(':');
      if (i <= 0) return null;
      const name = line.slice(0, i).trim().toLowerCase();
      if (!(name in headers)) headers[name] = line.slice(i + 1).trim();
    }
    const target = m[2];
    const q = target.indexOf('?');
    const length = Number(headers['content-length'] || 0);
    if (!Number.isInteger(length) || length < 0) return null;
    return { method: m[1], path: q < 0 ? target : target.slice(0, q), query: q < 0 ? '' : target.slice(q + 1), headers, length };
  }

  function findHeadEnd(buf, len) {
    for (let i = 3; i < len; i++) if (buf[i] === 10 && buf[i - 1] === 13 && buf[i - 2] === 10 && buf[i - 3] === 13) return i - 3;
    return -1;
  }

  function onConnection(conn) {
    let buf = new Uint8Array(4096);
    let len = 0;
    let req = null;
    let done = false;
    const timer = platform.setTimeout(() => finish(), 30000);
    const finish = () => {
      if (!done) {
        done = true;
        conn.close();
      }
    };
    const closeOnce = conn.close.bind(conn);
    conn.close = () => {
      done = true;
      platform.clearTimeout(timer);
      closeOnce();
    };
    // Once an answer starts, the client sets the pace. If it hangs up first, stop.
    conn.replying = () => {
      platform.clearTimeout(timer);
      conn.onData = (chunk) => { if (chunk === null) conn.close(); };
    };
    const reply = (status, obj) => {
      conn.onData = null;
      sendJson(conn, status, obj);
    };
    conn.onData = (chunk) => {
      if (done) return;
      if (chunk === null) return conn.close(); // the client hung up
      if (len + chunk.length > buf.length) {
        let size = buf.length * 2;
        while (size < len + chunk.length) size *= 2;
        const bigger = new Uint8Array(size);
        bigger.set(buf.subarray(0, len));
        buf = bigger;
      }
      buf.set(chunk, len);
      len += chunk.length;
      if (!req) {
        const end = findHeadEnd(buf, len);
        if (end < 0) {
          if (len > MAX_HEAD) reply(400, { error: 'request headers too large' });
          return;
        }
        req = parseHead(fromUtf8(buf.subarray(0, end)) ?? '');
        if (!req) return reply(400, { error: 'bad request' });
        req.bodyStart = end + 4;
        req.app = APP_HOST.test(req.headers.host || '');
        req.guest = conn.guest === true && !req.app; // an app host never unlocks anything
        // A guest's stream comes from a program on this machine, never over TCP, so no page can
        // rebind a name onto it; guests send Host: wors-host, or a CONNECT's target, or none.
        if (conn.guest !== true && !req.app && !OWN_HOSTS.has(req.headers.host)) {
          return reply(421, { error: 'misdirected request: this host answers only to localhost, 127.0.0.1 and [::1]' });
        }
        if (req.method === 'CONNECT') {
          if (req.app) return reply(404, { error: 'not found' });
          conn.onData = null;
          if (!req.guest) return sendJson(conn, 403, { error: 'forbidden' });
          platform.clearTimeout(timer); // a tunnel may stay open for as long as it's used
          return void tunnel(conn, req, buf.slice(req.bodyStart, len)).catch((e) => {
            if (!done) sendJson(conn, 500, { error: `${e && e.name}: ${e && e.message}` });
          });
        }
      }
      const engineFile = req.guest && req.path.startsWith(STATE_PREFIX);
      if (req.length > (engineFile ? MAX_STATE_FILE : MAX_READ)) return reply(413, { error: 'the body is too large' });
      if (len - req.bodyStart < req.length) return;
      conn.onData = null;
      if (req.length > MAX_BODY && !engineFile) return reply(413, { error: `send at most ${MAX_BODY} bytes` });
      req.body = buf.slice(req.bodyStart, req.bodyStart + req.length);
      handle(conn, req).catch((e) => {
        if (!done) sendJson(conn, 500, { error: `${e && e.name}: ${e && e.message}` });
      });
    };
  }

  const server = platform.listen('127.0.0.1', PORT, onConnection);
  platform.log(`wors-host serving ${ROOT} on http://127.0.0.1:${PORT}/ (${machine.name || 'machine'}${FAKE ? ', test mode' : ''})`);
  return { stop: () => server && server.close && server.close() };
}
