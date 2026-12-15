// The machine hooks (docs/host-hooks.md) for Linux, the way boot/host/wors-host.py
// does it on the Debian live image: lsblk, sfdisk, partx, mkfs.ext4 and
// live-boot for storage, NetworkManager's nmcli for the network, systemctl for
// power, curl for downloads. Programs are run with an argument list, never
// through a shell, and asynchronously, so a slow nmcli doesn't hold up the
// rest of the host.

import * as std from 'std';
import * as os from 'os';
import { fromUtf8, utf8, concat } from '../core/bytes.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

const LIVE_MEDIUM = '/run/live/medium';
const LIVE_PERSISTENCE = '/run/live/persistence/';
// What survives a reboot: your files and settings (Chromium's profile, where
// IndexedDB lives), WOrS updates, and saved Wi-Fi networks. Not the whole root
// filesystem, so a newer WOrS image on the same stick still boots cleanly.
const PERSISTENCE_CONF = '/home union\n/var/lib/wors union\n/etc/NetworkManager/system-connections union\n';

// ---------------------------------------------------------------- programs

function readAll(fd, chunks, done) {
  os.setReadHandler(fd, () => {
    const buf = new ArrayBuffer(65536);
    const n = os.read(fd, buf, 0, buf.byteLength);
    if (n > 0) {
      chunks.push(new Uint8Array(buf.slice(0, n)));
    } else {
      os.setReadHandler(fd, null);
      os.close(fd);
      done();
    }
  });
}

const text = (chunks) => fromUtf8(concat(chunks)) ?? '';

/** Runs a program; resolves {code, out, err}. 501 if it isn't installed, 504 if it takes too long. */
export function run(args, { input = null, timeout = 60 } = {}) {
  return new Promise((resolve, reject) => {
    const [outR, outW] = os.pipe();
    const [errR, errW] = os.pipe();
    let inR = -1;
    let inW = -1;
    if (input !== null) [inR, inW] = os.pipe();
    const devnull = input === null ? os.open('/dev/null', os.O_RDONLY) : -1;
    const pid = os.exec(args, {
      block: false, usePath: true, stdin: input === null ? devnull : inR, stdout: outW, stderr: errW,
      env: { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C' },
    });
    os.close(outW);
    os.close(errW);
    if (devnull >= 0) os.close(devnull);
    if (input !== null) {
      os.close(inR);
      const b = utf8(input);
      os.write(inW, b.buffer, 0, b.length);
      os.close(inW);
    }
    const out = [];
    const err = [];
    let open = 2;
    let timedOut = false;
    const timer = os.setTimeout(() => {
      timedOut = true;
      os.kill(pid, os.SIGKILL);
    }, timeout * 1000);
    const finished = () => {
      if (--open) return;
      // Both pipes are closed; reap the child.
      const reap = () => {
        const [ret, status] = os.waitpid(pid, os.WNOHANG);
        if (ret === 0) return os.setTimeout(reap, 10);
        os.clearTimeout(timer);
        const code = (status & 0x7f) === 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f);
        if (timedOut) return reject(fail(504, `${args[0]} took too long`));
        const o = text(out);
        const e = text(err);
        if (code === 127 && !o) return reject(fail(501, `${args[0]} isn't installed on this machine`));
        resolve({ code, out: o, err: e });
      };
      reap();
    };
    readAll(outR, out, finished);
    readAll(errR, err, finished);
  });
}

async function runOk(args, opts) {
  const { code, out, err } = await run(args, opts);
  if (code !== 0) throw fail(500, `${args[0]} failed: ${(err || out).trim().slice(0, 300)}`);
  return out;
}

const readText = (path) => {
  const f = std.open(path, 'r');
  if (!f) return null;
  try { return f.readAsString(); } finally { f.close(); }
};

const sleep = (ms) => new Promise((r) => os.setTimeout(r, ms));

// ----------------------------------------------------------------- storage

function readMounts() {
  const unesc = (s) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  return (readText('/proc/mounts') || '').split('\n').map((l) => l.split(' ')).filter((p) => p.length >= 2)
    .map((p) => [unesc(p[0]), unesc(p[1])]);
}

function activeSwaps() {
  return new Set((readText('/proc/swaps') || '').split('\n').slice(1).map((l) => l.split(/\s+/)[0]).filter(Boolean));
}

const flag = (v) => v === true || v === 1 || v === '1' || v === 'true';

/** Every block device lsblk knows, flattened by path, each with _disks: the top-level disks it sits on. */
async function lsblk() {
  const out = await runOk(['lsblk', '-J', '-b', '-o',
    'NAME,PATH,PKNAME,TYPE,SIZE,RM,RO,MODEL,SERIAL,WWN,TRAN,LABEL,FSTYPE,MOUNTPOINT,MOUNTPOINTS,LOG-SEC']);
  const devices = new Map();
  const walk = (nodes, top) => {
    for (const n of nodes || []) {
      const d = devices.get(n.path) || n;
      devices.set(n.path, d);
      d._disks = d._disks || new Set();
      const disk = top || d.path;
      d._disks.add(disk);
      walk(n.children, disk);
    }
  };
  walk(JSON.parse(out).blockdevices, null);
  return devices;
}

function busy(d, swaps) {
  const points = [d.mountpoint, ...(d.mountpoints || [])];
  if (points.some(Boolean) || swaps.has(d.path)) return true;
  return ['crypt', 'lvm', 'dm', 'md', 'mpath'].includes(d.type) || String(d.type || '').startsWith('raid');
}

async function blockDevices() {
  const devices = await lsblk();
  const swaps = activeSwaps();
  const all = [...devices.values()];
  const disks = [];
  for (const d of all) {
    if (d.type !== 'disk' || /^(loop|zram|ram|sr|fd)/.test(d.name || '')) continue;
    const on = all.filter((x) => x._disks.has(d.path));
    disks.push({
      device: d.path, name: d.name, model: d.model, serial: d.serial, wwn: d.wwn, size: Number(d.size) || 0,
      removable: flag(d.rm), transport: d.tran ?? null, readOnly: flag(d.ro),
      // Anything anywhere on it in use, at any depth (a volume spanning several disks counts for all of them).
      inUse: on.some((x) => busy(x, swaps)),
      volumes: on.filter((x) => x.type === 'part' || x.type === 'disk').map((x) => ({ device: x.path, label: x.label ?? null })),
      logSec: Number(d['log-sec']) || 512,
    });
  }
  return disks;
}

async function storageState() {
  const mounts = readMounts();
  const mediumSrc = mounts.find(([, m]) => m === LIVE_MEDIUM)?.[0] ?? null;
  const inUse = mounts.find(([, m]) => m.startsWith(LIVE_PERSISTENCE));
  let medium = null;
  if (mediumSrc) {
    const devices = await lsblk();
    const d = devices.get(mediumSrc);
    const tops = d ? [...d._disks].sort() : [];
    medium = tops.length === 1 ? tops[0] : d ? d.path : null;
  }
  let persistence = null;
  if (inUse) {
    persistence = { device: inUse[0] };
    try {
      const out = await runOk(['df', '-B1', '--output=size,avail', inUse[1]]);
      const [size, free] = out.trim().split('\n').pop().trim().split(/\s+/).map(Number);
      Object.assign(persistence, { size, free });
    } catch { /* size unknown */ }
  }
  const [, err] = os.stat(LIVE_MEDIUM);
  return { live: Boolean(mediumSrc) || !err, medium, persistence };
}

async function sfdiskTable(device) {
  const { code, out } = await run(['sfdisk', '--json', device]);
  return code === 0 ? JSON.parse(out).partitiontable || {} : null;
}

async function freeSpace(device) {
  const disk = (await blockDevices()).find((d) => d.device === device);
  const table = await sfdiskTable(device);
  if (!disk || !table) return null; // no partition table we understand: leave the disk alone
  const sector = Number(table.sectorsize) || disk.logSec;
  const end = Math.max(0, ...(table.partitions || []).map((p) => Number(p.start) + Number(p.size)));
  const align = Math.max(1, Math.floor((1024 * 1024) / sector));
  const start = Math.ceil(end / align) * align;
  let total = Math.floor(disk.size / sector);
  if (table.label === 'gpt') total -= 34; // the backup GPT lives at the end
  return { start, bytes: Math.max(0, total - start) * sector };
}

async function partitionNode(device, start) {
  const table = await sfdiskTable(device);
  const p = (table?.partitions || []).find((x) => Number(x.start) === start);
  if (!p) throw fail(500, "the new partition didn't show up");
  return p.node;
}

async function waitFor(path, seconds = 10) {
  await run(['udevadm', 'settle', '--timeout', String(seconds)]).catch(() => {});
  for (let i = 0; i < seconds * 10; i++) {
    const [, err] = os.stat(path);
    if (!err) return;
    await sleep(100);
  }
  throw fail(500, `${path} didn't appear`);
}

const partNumber = (part) => /(\d+)$/.exec(part)[1];

async function addPartition(device, start) {
  // The disk is in use (WOrS is running from it): add one partition, and tell
  // the kernel about only that one.
  await runOk(['sfdisk', '--append', '--force', '--no-reread', '--no-tell-kernel', '--wipe', 'never',
    '--wipe-partitions', 'never', device], { input: `start=${start}, type=L\n` });
  const part = await partitionNode(device, start);
  await runOk(['partx', '--add', '--nr', partNumber(part), device]);
  await waitFor(part);
  return part;
}

async function removePartition(device, part) {
  const nr = partNumber(part);
  await run(['partx', '--delete', '--nr', nr, device]);
  await run(['sfdisk', '--delete', '--force', '--no-reread', '--no-tell-kernel', device, nr]);
}

async function eraseAndPartition(device) {
  await run(['wipefs', '--all', device]);
  await runOk(['sfdisk', '--wipe', 'always', device], { input: 'label: dos\nstart=2048, type=L\n' });
  await run(['partx', '--update', device]);
  const part = await partitionNode(device, 2048);
  await waitFor(part);
  return part;
}

/** ext4, persistence.conf, unmount, sync, and only then the label live-boot looks for. */
async function formatPersistence(part) {
  await runOk(['mkfs.ext4', '-F', '-q', part], { timeout: 600 });
  const mnt = `/tmp/wors-persistence-${Date.now().toString(36)}`;
  os.mkdir(mnt, 0o700);
  try {
    await runOk(['mount', part, mnt]);
    try {
      const f = std.open(`${mnt}/persistence.conf`, 'w');
      if (!f) throw fail(500, "can't write persistence.conf");
      f.puts(PERSISTENCE_CONF);
      f.close();
    } catch (e) {
      await run(['umount', mnt]);
      throw e;
    }
    await runOk(['umount', mnt]); // a failed unmount or sync stops us before the label
  } finally {
    os.remove(mnt);
  }
  await runOk(['sync']);
  await runOk(['e2label', part, 'persistence']);
  await run(['sync']);
}

// ----------------------------------------------------------------- network

// nmcli's exit codes, as HTTP statuses.
const NMCLI_STATUS = { 2: 400, 3: 504, 4: 502, 5: 502, 6: 409, 7: 500, 8: 503, 10: 404 };

function nmSplit(line) {
  const fields = [];
  let cur = '';
  let esc = false;
  for (const ch of line) {
    if (esc) {
      cur += ch;
      esc = false;
    } else if (ch === '\\') {
      esc = true;
    } else if (ch === ':') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

async function nmcli(args, timeout = 60) {
  const { code, out, err } = await run(['nmcli', ...args], { timeout });
  if (code !== 0) {
    const msg = (err || out).trim().replace(/^Error: /, '') || `nmcli exited with ${code}`;
    let status = NMCLI_STATUS[code] || 500;
    if (code === 4 && /secrets|password|psk/i.test(msg)) status = 401;
    throw fail(status, msg.slice(0, 300));
  }
  return out;
}

const nmRows = async (...args) => (await nmcli(['-t', ...args])).split('\n').filter(Boolean).map(nmSplit);

async function savedConnections() {
  const saved = new Map();
  for (const [name, uuid, kind] of await nmRows('-f', 'NAME,UUID,TYPE', 'connection', 'show')) {
    if (kind === '802-11-wireless') saved.set(name, [...(saved.get(name) || []), uuid]);
  }
  return saved;
}

async function wifiScan(rescan) {
  let rows;
  try {
    rows = await nmRows('-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', rescan ? 'yes' : 'auto');
  } catch (e) {
    if (!rescan) throw e;
    // "Scanning not allowed immediately following previous scan": use the last one.
    rows = await nmRows('-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'no');
  }
  return rows.map(([inUse, ssid, signal, security]) => ({ ssid, signal: Number(signal) || 0, security, active: inUse.trim() === '*' }));
}

async function networkStatus() {
  const devices = await nmRows('-f', 'DEVICE,TYPE,STATE,CONNECTION', 'device', 'status');
  let connectivity = 'unknown';
  try { connectivity = (await nmcli(['-t', '-f', 'CONNECTIVITY', 'general'])).trim() || 'unknown'; } catch { /* unknown */ }
  const w = devices.find(([, t, s]) => t === 'ethernet' && s.startsWith('connected'));
  const wd = devices.find(([, t]) => t === 'wifi');
  let wifi = null;
  if (wd) {
    wifi = { device: wd[0], connected: wd[2].startsWith('connected') };
    if (wifi.connected) {
      const active = (await wifiScan(false).catch(() => [])).find((n) => n.active);
      if (active) Object.assign(wifi, { ssid: active.ssid, signal: active.signal, security: active.security.trim() === '--' ? '' : active.security.trim() });
    }
  }
  return { connectivity, wired: w ? { device: w[0], connection: w[3] } : null, wifi };
}

async function wifiForget(ssid) {
  const uuids = (await savedConnections()).get(ssid) || [];
  for (const uuid of uuids) await nmcli(['connection', 'delete', 'uuid', uuid]);
  return uuids.length;
}

async function wifiConnect(ssid, password) {
  const saved = (await savedConnections()).get(ssid) || [];
  if (saved.length && password === null) {
    await nmcli(['--wait', '45', 'connection', 'up', 'id', ssid], 60);
    return;
  }
  if (saved.length) {
    // A new password for a saved network: try it on a copy, and only replace
    // the saved profile once the copy has connected. A typo leaves the old one
    // exactly as it was.
    const trial = `wors-trial-${Math.random().toString(16).slice(2, 10)}`;
    await nmcli(['connection', 'clone', 'uuid', saved[0], trial]);
    try {
      await nmcli(['connection', 'modify', 'id', trial, 'wifi-sec.psk', password]);
      await nmcli(['--wait', '45', 'connection', 'up', 'id', trial], 60);
    } catch (e) {
      await nmcli(['connection', 'delete', 'id', trial]).catch(() => {});
      if (e.status === 401) throw fail(401, 'wrong password');
      throw e;
    }
    // Promote the copy first, so there's always a saved profile by this name, then delete the old ones.
    await nmcli(['connection', 'modify', 'id', trial, 'connection.id', ssid]);
    for (const uuid of saved) await nmcli(['connection', 'delete', 'uuid', uuid]);
    return;
  }
  try {
    await nmcli(['--wait', '45', 'device', 'wifi', 'connect', ssid, ...(password !== null ? ['password', password] : [])], 60);
  } catch (e) {
    // Nothing was saved before, and a failed attempt isn't kept: nmcli saves it anyway.
    await wifiForget(ssid).catch(() => {});
    if (e.status === 401 || (e.status === 502 && password === null)) {
      throw fail(401, password !== null ? 'wrong password' : 'this network needs a password');
    }
    throw e;
  }
}

// ---------------------------------------------------------------- machine

export function createLinuxMachine() {
  return {
    name: 'linux',
    features: { update: true, storage: true, network: true },
    power: (action) => run(['systemctl', action === 'poweroff' ? 'poweroff' : 'reboot']),
    async download(url, maxBytes) {
      const tmp = `/tmp/wors-download-${Date.now().toString(36)}`;
      try {
        await runOk(['curl', '-fsSL', '--max-time', '120', '--max-filesize', String(maxBytes), '-o', tmp, url], { timeout: 130 });
        const f = std.open(tmp, 'rb');
        if (!f) throw fail(502, 'the download vanished');
        const size = (f.seek(0, std.SEEK_END), f.tell());
        f.seek(0, std.SEEK_SET);
        const buf = new ArrayBuffer(size);
        f.read(buf, 0, size);
        f.close();
        return new Uint8Array(buf);
      } finally {
        os.remove(tmp);
      }
    },
    storageState,
    blockDevices,
    freeSpace,
    addPartition,
    removePartition,
    eraseAndPartition,
    formatPersistence,
    networkStatus,
    wifiScan,
    wifiSaved: async () => [...(await savedConnections()).keys()],
    wifiConnect,
    wifiDisconnect: (device) => nmcli(['device', 'disconnect', device]),
    wifiForget,
  };
}
