// wors-host, stage 2: the host API (docs/host-api.md) in JavaScript, on QuickJS.
//
// It does what boot/host/wors-host.py does, for the stage-2 image: there is
// no Python, no NetworkManager and no lsblk there, only the Linux kernel, a
// tiny init, this host and the browser. It runs on `wors-qjs` (main.c), a
// native QuickJS-ng build that adds three things QuickJS lacks: listening on
// a TCP socket, accepting connections, and uname().
//
//   WORS_ROOT   the WOrS to serve (default /opt/wors)
//   WORS_PORT   default 8080, on 127.0.0.1 only
//   WORS_STATE  installed updates (default /var/lib/wors)
//   WORS_HOST_FAKE=1  test mode: the fake machine of docs/host-api.md
//
// One thread, one event loop: every request is read, answered and closed.

import * as std from 'std';
import * as os from 'os';
import * as native from 'wors:native';

const ROOT = std.getenv('WORS_ROOT') || '/opt/wors';
const PORT = Number(std.getenv('WORS_PORT') || '8080');
const STATE = std.getenv('WORS_STATE') || '/var/lib/wors';
const FAKE = std.getenv('WORS_HOST_FAKE') === '1';
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
const TAG_RE = /^v\d+\.\d+\.\d+$/;
const MAX_BODY = 4096;
const GiB = 1024 ** 3;

// ------------------------------------------------------------------ text

function utf8(str) {
  const bin = unescape(encodeURIComponent(str));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function fromUtf8(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  try { return decodeURIComponent(escape(bin)); } catch { return null; }
}

function byteLength(str) {
  return unescape(encodeURIComponent(str)).length;
}

// ----------------------------------------------------------------- files

function readFile(path) {
  const fd = os.open(path, os.O_RDONLY);
  if (fd < 0) return null;
  try {
    const chunks = [];
    let total = 0;
    for (;;) {
      const buf = new ArrayBuffer(65536);
      const n = os.read(fd, buf, 0, buf.byteLength);
      if (n < 0) return null;
      if (n === 0) break;
      chunks.push(new Uint8Array(buf, 0, n));
      total += n;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  } finally {
    os.close(fd);
  }
}

function readText(path) {
  const b = readFile(path);
  return b ? fromUtf8(b) : null;
}

function realpath(path) {
  const [p, err] = os.realpath(path);
  return err ? null : p;
}

function isFile(path) {
  const [st, err] = os.stat(path);
  return !err && (st.mode & os.S_IFMT) === os.S_IFREG;
}

function isDir(path) {
  const [st, err] = os.stat(path);
  return !err && (st.mode & os.S_IFMT) === os.S_IFDIR;
}

/** root/parts, but only if it really is inside root (after symlinks). */
function childPath(root, ...parts) {
  const base = realpath(root);
  if (!base) return null;
  const joined = [base, ...parts].join('/');
  const real = realpath(joined) || joined; // a path that doesn't exist yet can't escape through a symlink
  return real === base || real.startsWith(base + '/') ? real : null;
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
  try { return JSON.parse(readText(`${root}/package.json`)).version ?? null; } catch { return null; }
}

// ---------------------------------------------------------------- errors

class HostError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cleanText(value, name, maxBytes) {
  if (typeof value !== 'string' || !value || byteLength(value) > maxBytes || /[\x00-\x1f\x7f]/.test(value)) {
    throw new HostError(400, `${name} must be 1 to ${maxBytes} bytes of printable text`);
  }
  return value;
}

/** An opaque, stable token: two FNV-1a hashes, 20 hex digits. */
function token(...parts) {
  const s = JSON.stringify(parts);
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x0100019d) >>> 0;
  }
  return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0') + (a ^ b).toString(16).padStart(8, '0')).slice(0, 20);
}

const sleep = (ms) => new Promise((resolve) => os.setTimeout(resolve, ms));

// ------------------------------------------------------- the real machine

// The stage-2 image is a kernel, init, this host and a browser: no
// NetworkManager, no partitioning tools, no TLS to download updates with.
// So this machine answers honestly about what it can't do (docs/stage2.md).
class RealHardware {
  fake = false;
  features = { update: false, storage: false, network: false };
  installing = false;

  versions() {
    const root = servedRoot();
    return [versionOf(root), versionOf(ROOT), root !== ROOT];
  }

  async install() {
    throw new HostError(501, "this image can't download updates yet");
  }

  rollback() {
    os.remove(`${STATE}/current`);
    return versionOf(ROOT);
  }

  power(action) {
    // The stage-2 init shuts down on SIGUSR2 (power off) and SIGTERM (reboot), like busybox init.
    os.setTimeout(() => os.kill(1, action === 'poweroff' ? os.SIGUSR2 ?? 12 : os.SIGTERM), 500);
  }

  storageStatus() {
    // Everything lives in RAM, and nothing here can make a partition.
    return { live: true, persistent: false, medium: null, persistence: null, pending: null, options: [] };
  }

  enablePersistence(mode, device, tok) {
    if (mode !== 'free-space' && mode !== 'erase-disk') throw new HostError(400, 'mode must be "free-space" or "erase-disk"');
    if (typeof device !== 'string' || typeof tok !== 'string' || !tok) {
      throw new HostError(400, "send the option's confirm_token, to show a person agreed to this");
    }
    throw new HostError(404, `${device} isn't offered for ${mode}`);
  }

  networkStatus() {
    // What the kernel says about the network cards; nothing manages them yet.
    const [names] = os.readdir('/sys/class/net');
    let wired = null;
    let wifi = null;
    for (const name of (names || []).sort()) {
      if (name === '.' || name === '..' || name === 'lo') continue;
      const dir = `/sys/class/net/${name}`;
      if (isDir(`${dir}/wireless`) || isDir(`${dir}/phy80211`)) {
        wifi ||= { device: name, connected: false, ssid: null, signal: null };
      } else if (!wired && isDir(`${dir}/device`) && (readText(`${dir}/operstate`) || '').trim() === 'up') {
        wired = { device: name, connection: name };
      }
    }
    return { state: wired ? 'wired' : 'offline', connectivity: 'unknown', internet: false, wired, wifi };
  }

  wifiNetworks() {
    throw new HostError(501, "Wi-Fi isn't supported on this image yet");
  }

  wifiConnect(ssid, password) {
    cleanText(ssid, 'ssid', 32);
    if (password != null && password !== '') cleanText(password, 'password', 64);
    throw new HostError(501, "Wi-Fi isn't supported on this image yet");
  }

  wifiDisconnect() {
    throw new HostError(501, "Wi-Fi isn't supported on this image yet");
  }

  wifiForget() {
    throw new HostError(501, "Wi-Fi isn't supported on this image yet");
  }
}

// ------------------------------------------------------- the fake machine

const FAKE_PASSWORD = 'correct horse';
const FAKE_SCENARIOS = {
  storage: ['live', 'persistent', 'installed'],
  network: ['wifi', 'wired', 'no-wifi', 'no-networkmanager'],
  disks: ['original', 'swapped'],
};

/** docs/host-api.md, "Test mode": the same fake machine as wors-host.py's. */
class FakeHardware {
  fake = true;
  features = { update: true, storage: true, network: true };

  constructor() {
    this.reset({});
  }

  reset(body) {
    const scenario = { storage: 'live', network: 'wifi', disks: 'original' };
    for (const [key, value] of Object.entries(body)) {
      if (!FAKE_SCENARIOS[key] || !FAKE_SCENARIOS[key].includes(value)) {
        throw new HostError(400, `unknown fake scenario ${key}=${JSON.stringify(value)}`);
      }
      scenario[key] = value;
    }
    this.scenario = scenario;
    this.powerLog = [];
    this.installed = null;
    this.pending = null;
    const net = scenario.network;
    this.wifiDevice = net === 'no-wifi' ? null : 'wlan0';
    this.wired = net === 'wired' ? { device: 'eth0', connection: 'Wired connection 1' } : null;
    this.active = net === 'wifi' ? 'Home' : null;
    this.inRange = this.wifiDevice
      ? new Map([['Home', [72, 'WPA2']], ['Office', [55, 'WPA2']], ['Cafe', [40, '']], ['Faraway', [8, '']]])
      : new Map();
    this.saved = this.wifiDevice ? new Map([['Home', FAKE_PASSWORD], ['Old Place', FAKE_PASSWORD]]) : new Map();
    return this.state();
  }

  state() {
    return { ok: true, scenario: { ...this.scenario }, power: [...this.powerLog] };
  }

  versions() {
    const builtin = versionOf(ROOT);
    return [this.installed ?? builtin, builtin, this.installed !== null];
  }

  async install(tag) {
    await sleep(1000); // long enough for the suite to see a second install get 409
    if (tag === 'v0.0.0') throw new HostError(502, "there's no release v0.0.0");
    this.installed = tag.slice(1);
    return this.installed;
  }

  rollback() {
    this.installed = null;
    return versionOf(ROOT);
  }

  power(action) {
    this.powerLog.push(action);
  }

  disks() {
    const stick = { device: '/dev/sdb', model: 'WOrS Fake Stick', size: 32 * GiB, removable: true, transport: 'usb' };
    let ssd = { device: '/dev/sda', model: 'WOrS Fake SSD', size: 512 * GiB, removable: false, transport: 'sata' };
    if (this.scenario.disks === 'swapped') ssd = { ...ssd, model: 'WOrS Fake SSD (another one)', size: 256 * GiB };
    return [stick, ssd];
  }

  storageStatus() {
    const [stick, ssd] = this.disks();
    const kind = this.scenario.storage;
    const status = {
      live: kind !== 'installed', persistent: kind === 'persistent', medium: kind !== 'installed' ? stick : null,
      persistence: null, pending: null, options: [],
    };
    if (kind === 'persistent') {
      status.persistence = { device: '/dev/sdb3', size: 30 * GiB, free: 29 * GiB };
    } else if (this.pending) {
      status.pending = { device: this.pending, reboot: true };
    } else if (kind === 'live') {
      status.options = [
        { ...stick, mode: 'free-space', free: 30 * GiB, erases: false, confirm_token: token('free-space', stick) },
        { ...ssd, mode: 'erase-disk', erases: true, confirm_token: token('erase-disk', ssd) },
      ];
    }
    return status;
  }

  enablePersistence(mode, device, tok) {
    if (mode !== 'free-space' && mode !== 'erase-disk') throw new HostError(400, 'mode must be "free-space" or "erase-disk"');
    if (typeof device !== 'string' || typeof tok !== 'string' || !tok) {
      throw new HostError(400, "send the option's confirm_token, to show a person agreed to this");
    }
    const status = this.storageStatus();
    if (status.persistent || status.pending) {
      throw new HostError(409, status.persistent ? 'files are already kept' : 'reboot to start keeping files');
    }
    const option = status.options.find((o) => o.device === device && o.mode === mode);
    if (!option) throw new HostError(404, `${device} isn't offered for ${mode}`);
    if (option.confirm_token !== tok) {
      throw new HostError(409, `${device} isn't the disk you agreed to any more (was it swapped?). Look again and confirm.`);
    }
    this.pending = device + (mode === 'free-space' ? '3' : '1');
    return this.pending;
  }

  nm() {
    if (this.scenario.network === 'no-networkmanager') throw new HostError(503, 'NetworkManager is not running.');
  }

  noWifi() {
    if (!this.wifiDevice) throw new HostError(404, 'this computer has no Wi-Fi');
  }

  networkStatus() {
    this.nm();
    let wifi = null;
    if (this.wifiDevice) {
      wifi = { device: this.wifiDevice, connected: this.active !== null, ssid: null, signal: null };
      if (this.active) {
        const [signal, security] = this.inRange.get(this.active);
        Object.assign(wifi, { ssid: this.active, signal, security });
      }
    }
    const online = Boolean(this.wired || this.active);
    return {
      state: this.wired ? 'wired' : this.active ? 'wifi' : 'offline',
      connectivity: online ? 'full' : 'none', internet: online, wired: this.wired, wifi,
    };
  }

  wifiNetworks() {
    this.nm();
    this.noWifi();
    const nets = [...this.inRange].map(([ssid, [signal, security]]) => ({
      ssid, signal, security, secure: Boolean(security), active: ssid === this.active, saved: this.saved.has(ssid),
    }));
    const key = (n) => [n.active ? 0 : 1, n.saved ? 0 : 1, -n.signal];
    return nets.sort((x, y) => {
      const a = key(x);
      const b = key(y);
      return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || x.ssid.toLowerCase().localeCompare(y.ssid.toLowerCase());
    });
  }

  wifiConnect(ssid, password) {
    ssid = cleanText(ssid, 'ssid', 32);
    password = password == null || password === '' ? null : cleanText(password, 'password', 64);
    this.nm();
    this.noWifi();
    if (!this.inRange.has(ssid)) throw new HostError(404, `No network with SSID '${ssid}' found.`);
    if (ssid === 'Faraway') throw new HostError(502, "Connection activation failed: the network didn't answer.");
    const secure = Boolean(this.inRange.get(ssid)[1]);
    const key = password ?? this.saved.get(ssid) ?? null;
    if (secure && key === null) throw new HostError(401, 'this network needs a password');
    if (secure && key !== FAKE_PASSWORD) throw new HostError(401, 'wrong password');
    this.saved.set(ssid, key);
    this.active = ssid;
  }

  wifiDisconnect() {
    this.nm();
    this.noWifi();
    this.active = null;
  }

  wifiForget(ssid) {
    this.nm();
    if (!this.saved.has(ssid)) throw new HostError(404, `no saved network called ${ssid}`);
    this.saved.delete(ssid);
    if (this.active === ssid) this.active = null;
    return 1;
  }
}

const hardware = FAKE ? new FakeHardware() : new RealHardware();
let installing = false;

// ---------------------------------------------------------------- routes

function body(req) {
  let b;
  try { b = JSON.parse(req.body.length ? fromUtf8(req.body) ?? '' : '{}'); } catch { b = undefined; }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HostError(400, 'send a JSON object');
  return b;
}

function info() {
  const [version, builtin, updated] = hardware.versions();
  const uname = native.uname();
  const out = {
    name: 'WOrS Live',
    kind: 'bare-metal',
    hostname: uname.nodename || 'wors',
    linux: uname.release,
    arch: uname.machine,
    version,
    builtin,
    updated,
    ...hardware.features,
  };
  if (hardware.fake) out.fake = true;
  return out;
}

async function update(req) {
  let b;
  try { b = body(req); } catch { throw new HostError(400, 'send JSON: {"tag": "v1.2.3"}'); }
  const tag = b.tag;
  if (typeof tag !== 'string' || !TAG_RE.test(tag)) throw new HostError(400, 'tag must look like v1.2.3');
  if (installing) throw new HostError(409, 'an update is already being installed');
  installing = true;
  try {
    const version = await hardware.install(tag);
    return { ok: true, installed: tag, version };
  } catch (e) {
    if (e instanceof HostError && e.status === 501) throw e;
    throw new HostError(502, `couldn't install ${tag}: ${e.message}`);
  } finally {
    installing = false;
  }
}

const GET = {
  '/_host/info': info,
  '/_host/storage': () => hardware.storageStatus(),
  '/_host/network': () => hardware.networkStatus(),
  '/_host/network/wifi': (req) => ({ networks: hardware.wifiNetworks(req.query.split('&').includes('rescan=1')) }),
};

const POST = {
  '/_host/update': update,
  '/_host/rollback': () => ({ ok: true, version: hardware.rollback() }),
  '/_host/storage/enable': (req) => {
    const b = body(req);
    return [202, { ok: true, device: hardware.enablePersistence(b.mode, b.device, b.confirm_token), reboot: true }];
  },
  '/_host/network/connect': (req) => {
    const b = body(req);
    hardware.wifiConnect(b.ssid, b.password);
    return { ok: true, ...hardware.networkStatus() };
  },
  '/_host/network/disconnect': () => {
    hardware.wifiDisconnect();
    return { ok: true, ...hardware.networkStatus() };
  },
  '/_host/network/forget': (req) => ({ ok: true, forgotten: hardware.wifiForget(cleanText(body(req).ssid, 'ssid', 32)) }),
  '/_host/poweroff': () => [202, { ok: true, action: 'poweroff' }, () => hardware.power('poweroff')],
  '/_host/reboot': () => [202, { ok: true, action: 'reboot' }, () => hardware.power('reboot')],
};

if (FAKE) {
  GET['/_host/fake'] = () => hardware.state();
  POST['/_host/fake/reset'] = (req) => hardware.reset(body(req));
}

function trusted(req) {
  if (req.headers['x-wors-host'] !== '1') return false;
  const origin = req.headers.origin;
  return origin === undefined || ALLOWED_ORIGINS.has(origin);
}

async function hostApi(req) {
  const routes = req.method === 'GET' || req.method === 'HEAD' ? GET : req.method === 'POST' ? POST : {};
  const route = Object.hasOwn(routes, req.path) ? routes[req.path] : null;
  if (!route) return [404, { error: 'not found' }];
  if (!trusted(req)) {
    // info pretends not to exist, so a page can't even tell it's on WOrS.
    return req.path === '/_host/info' ? [404, { error: 'not found' }] : [403, { error: 'forbidden' }];
  }
  try {
    const out = await route(req);
    return Array.isArray(out) ? out : [200, out];
  } catch (e) {
    if (e instanceof HostError) return [e.status, { error: e.message }];
    return [500, { error: `${e.name}: ${e.message}` }];
  }
}

// ---------------------------------------------------------- static files

const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript',
  css: 'text/css', json: 'application/json', svg: 'image/svg+xml', wasm: 'application/wasm', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', xml: 'application/xml',
  webmanifest: 'application/manifest+json', map: 'application/json', pdf: 'application/pdf', zip: 'application/zip',
  gba: 'application/octet-stream', wapp: 'application/zip',
};

function staticFile(req) {
  const notFound = [404, 'text/plain; charset=utf-8', utf8('not found\n')];
  let segments;
  try {
    segments = req.path.split('/').map(decodeURIComponent);
  } catch {
    return [400, 'text/plain; charset=utf-8', utf8('bad path\n')];
  }
  if (segments.some((s) => s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0'))) return notFound;
  const root = servedRoot();
  const rel = segments.filter((s) => s && s !== '.');
  let path = childPath(root, ...rel);
  if (!path) return notFound;
  if (isDir(path)) {
    if (!req.path.endsWith('/')) return [301, null, null, { Location: req.path + '/' + (req.query ? '?' + req.query : '') }];
    path = `${path}/index.html`;
  }
  if (!isFile(path)) return notFound;
  const data = readFile(path);
  if (!data) return notFound;
  const ext = path.slice(path.lastIndexOf('/') + 1).split('.').pop().toLowerCase();
  return [200, TYPES[ext] || 'application/octet-stream', data];
}

// ------------------------------------------------------------------ HTTP

const REASONS = {
  200: 'OK', 202: 'Accepted', 301: 'Moved Permanently', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 413: 'Content Too Large', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
};

function writeAll(fd, bytes) {
  let off = 0;
  while (off < bytes.length) {
    const n = os.write(fd, bytes.buffer, bytes.byteOffset + off, bytes.length - off);
    if (n <= 0) return false;
    off += n;
  }
  return true;
}

function send(conn, status, type, data, extra = {}, head = false) {
  const lines = [`HTTP/1.1 ${status} ${REASONS[status] || 'Status'}`, 'Server: wors-host', 'Cache-Control: no-cache', 'Connection: close'];
  if (type) lines.push(`Content-Type: ${type}`);
  lines.push(`Content-Length: ${data ? data.length : 0}`);
  for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${v}`);
  const headBytes = utf8(lines.join('\r\n') + '\r\n\r\n');
  if (!head && data && data.length) {
    const all = new Uint8Array(headBytes.length + data.length);
    all.set(headBytes);
    all.set(data, headBytes.length);
    writeAll(conn.fd, all);
  } else {
    writeAll(conn.fd, headBytes);
  }
  conn.close();
}

function sendJson(conn, status, obj, head) {
  send(conn, status, 'application/json', utf8(JSON.stringify(obj)), {}, head);
}

// The first time WOrS asks what it's running on, it has booted: say when, for
// the boot test (boot/stage2/test-boot.py reads it off the serial console).
let firstInfo = true;

function bootMarker(req) {
  if (!firstInfo || req.path !== '/_host/info' || !trusted(req)) return;
  firstInfo = false;
  const up = (readText('/proc/uptime') || '').split(' ')[0];
  console.log(`wors-host: WOrS asked for /_host/info ${up}s after boot`);
}

async function handle(conn, req) {
  bootMarker(req);
  if (req.method === 'OPTIONS') return send(conn, 403, null, null); // never approve a preflight
  if (req.path.startsWith('/_host/')) {
    const [status, obj, after] = await hostApi(req);
    sendJson(conn, status, obj, req.method === 'HEAD');
    if (after) after();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(conn, 405, 'text/plain', utf8('method not allowed\n'), { Allow: 'GET, HEAD' });
  const [status, type, data, extra] = staticFile(req);
  send(conn, status, type, data, extra, req.method === 'HEAD');
}

function indexOf(bytes, length, pattern) {
  outer: for (let i = 0; i + pattern.length <= length; i++) {
    for (let j = 0; j < pattern.length; j++) if (bytes[i + j] !== pattern[j]) continue outer;
    return i;
  }
  return -1;
}

const CRLF2 = [13, 10, 13, 10];
const MAX_HEAD = 16384;
const MAX_READ = 1 << 20; // a body bigger than this isn't even read

class Connection {
  constructor(fd) {
    this.fd = fd;
    this.buf = new Uint8Array(4096);
    this.len = 0;
    this.req = null;
    this.closed = false;
    this.timer = os.setTimeout(() => this.close(), 30000);
    os.setReadHandler(fd, () => this.onReadable());
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    os.clearTimeout(this.timer);
    os.setReadHandler(this.fd, null);
    os.close(this.fd);
  }

  onReadable() {
    if (this.len === this.buf.length) {
      const bigger = new Uint8Array(this.buf.length * 2);
      bigger.set(this.buf);
      this.buf = bigger;
    }
    const n = os.read(this.fd, this.buf.buffer, this.len, this.buf.length - this.len);
    if (n <= 0) return this.close();
    this.len += n;
    if (!this.req) {
      const end = indexOf(this.buf, this.len, CRLF2);
      if (end < 0) {
        if (this.len > MAX_HEAD) { os.setReadHandler(this.fd, null); sendJson(this, 400, { error: 'request headers too large' }); }
        return;
      }
      const req = this.parseHead(fromUtf8(this.buf.subarray(0, end)) ?? '');
      if (!req) { os.setReadHandler(this.fd, null); return sendJson(this, 400, { error: 'bad request' }); }
      req.bodyStart = end + 4;
      this.req = req;
    }
    const req = this.req;
    const have = this.len - req.bodyStart;
    if (req.length > MAX_READ) { os.setReadHandler(this.fd, null); return sendJson(this, 413, { error: 'the body is too large' }); }
    if (have < req.length) return;
    os.setReadHandler(this.fd, null);
    if (req.length > MAX_BODY) return sendJson(this, 413, { error: `send at most ${MAX_BODY} bytes` });
    req.body = this.buf.slice(req.bodyStart, req.bodyStart + req.length);
    handle(this, req).catch((e) => {
      if (!this.closed) sendJson(this, 500, { error: `${e.name}: ${e.message}` });
    });
  }

  parseHead(text) {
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
}

const listener = native.listen('127.0.0.1', PORT);
os.setReadHandler(listener, () => {
  const fd = native.accept(listener);
  if (fd >= 0) new Connection(fd);
});
console.log(`wors-host (QuickJS) serving ${ROOT} on http://127.0.0.1:${PORT}/${FAKE ? ' in test mode' : ''}`);
