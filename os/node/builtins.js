/*
 * Node's built-in modules, as much of them as build scripts use, for the node
 * runner (os/node/worker.js). Not Node: no child processes, no sockets, no
 * native addons. Enough for `node scripts/build.mjs`: fs, path, url, crypto's
 * hashes, process, Buffer, and friends. Files are the WOrS filesystem's.
 *
 * Pure JavaScript and synchronous where Node is, so tests/node-runtime.test.js
 * can check them against the real Node.
 */

/* ------------------------------------------------------------------ path */

function normalizeParts(path, absolute) {
  const out = [];
  for (const s of path.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!absolute) out.push('..'); } else out.push(s);
  }
  return out;
}

export function makePath(cwd) {
  const path = {
    sep: '/', delimiter: ':',
    isAbsolute: (p) => String(p).startsWith('/'),
    normalize(p) {
      p = String(p);
      if (!p) return '.';
      const abs = p.startsWith('/'), trailing = p.endsWith('/');
      let out = normalizeParts(p, abs).join('/');
      if (!out && !abs) out = '.';
      if (out && trailing) out += '/';
      return (abs ? '/' : '') + out;
    },
    join: (...parts) => { const j = parts.filter((x) => String(x) !== '').join('/'); return j ? path.normalize(j) : '.'; },
    resolve(...parts) {
      let r = '';
      for (let i = parts.length - 1; i >= 0 && !r.startsWith('/'); i--) if (parts[i]) r = parts[i] + (r ? '/' + r : '');
      if (!r.startsWith('/')) r = cwd() + (r ? '/' + r : '');
      return '/' + normalizeParts(r, true).join('/');
    },
    relative(from, to) {
      const a = normalizeParts(path.resolve(from), true), b = normalizeParts(path.resolve(to), true);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
    },
    dirname(p) {
      p = String(p).replace(/\/+$/, '') || (String(p).startsWith('/') ? '/' : '');
      if (p === '/') return '/';
      const i = p.lastIndexOf('/');
      return i < 0 ? '.' : i === 0 ? '/' : p.slice(0, i);
    },
    basename(p, ext) {
      let b = String(p).replace(/\/+$/, '');
      b = b.slice(b.lastIndexOf('/') + 1);
      return ext && b.endsWith(ext) && b !== ext ? b.slice(0, -ext.length) : b;
    },
    extname(p) {
      const b = path.basename(p), i = b.lastIndexOf('.');
      return i <= 0 ? '' : b.slice(i);
    },
    parse(p) {
      const root = String(p).startsWith('/') ? '/' : '', base = path.basename(p), ext = path.extname(p);
      return { root, dir: path.dirname(p), base, ext, name: ext ? base.slice(0, -ext.length) : base };
    },
    format: (o) => (o.dir ? o.dir + '/' : o.root || '') + (o.base || (o.name || '') + (o.ext || '')),
    toNamespacedPath: (p) => p,
  };
  path.posix = path;
  return path;
}

/* ------------------------------------------------------------------- url */

export function makeURL(path) {
  return {
    URL, URLSearchParams,
    pathToFileURL: (p) => new URL('file://' + path.resolve(p).split('/').map(encodeURIComponent).join('/')),
    fileURLToPath(u) {
      u = typeof u === 'string' ? new URL(u) : u;
      if (u.protocol !== 'file:') throw Object.assign(new TypeError('The URL must be of scheme file'), { code: 'ERR_INVALID_URL_SCHEME' });
      return decodeURIComponent(u.pathname);
    },
  };
}

/* ---------------------------------------------------------------- Buffer */

const te = new TextEncoder(), td = new TextDecoder();
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export class Buffer extends Uint8Array {
  static from(value, encoding = 'utf8', length) {
    if (typeof value === 'string') {
      if (encoding === 'hex') return new Buffer((value.match(/../g) || []).map((h) => parseInt(h, 16)));
      if (encoding === 'base64' || encoding === 'base64url') {
        const bin = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
        return Buffer.from(Array.from(bin, (c) => c.charCodeAt(0)));
      }
      if (encoding === 'latin1' || encoding === 'binary' || encoding === 'ascii') return Buffer.from(Array.from(value, (c) => c.charCodeAt(0) & 255));
      const b = te.encode(value); return new Buffer(b.buffer, b.byteOffset, b.byteLength);
    }
    if (value instanceof ArrayBuffer) return new Buffer(value, typeof encoding === 'number' ? encoding : 0, length ?? value.byteLength - (typeof encoding === 'number' ? encoding : 0));
    if (ArrayBuffer.isView(value)) { const b = new Buffer(value.byteLength); b.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)); return b; }
    return new Buffer(Array.from(value));
  }
  static alloc(n, fill = 0) { return new Buffer(n).fill(fill); }
  static allocUnsafe(n) { return new Buffer(n); }
  static isBuffer(b) { return b instanceof Buffer; }
  static byteLength(s) { return typeof s === 'string' ? te.encode(s).length : s.byteLength; }
  static concat(list, total = list.reduce((n, b) => n + b.length, 0)) {
    const out = new Buffer(total); let at = 0;
    for (const b of list) { out.set(b.subarray(0, total - at), at); at += b.length; if (at >= total) break; }
    return out;
  }
  toString(encoding = 'utf8', start = 0, end = this.length) {
    const b = this.subarray(start, end);
    if (encoding === 'hex') { let s = ''; for (const x of b) s += HEX[x]; return s; }
    if (encoding === 'base64' || encoding === 'base64url') {
      let bin = ''; for (let i = 0; i < b.length; i += 32768) bin += String.fromCharCode(...b.subarray(i, i + 32768));
      const s = btoa(bin); return encoding === 'base64' ? s : s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    if (encoding === 'latin1' || encoding === 'binary' || encoding === 'ascii') { let s = ''; for (const x of b) s += String.fromCharCode(x); return s; }
    return td.decode(b);
  }
  equals(other) { return this.length === other.length && this.every((x, i) => x === other[i]); }
  slice(start, end) { return this.subarray(start, end); } // Node's slice shares memory
  write(string, offset = 0) { const b = te.encode(string); this.set(b.subarray(0, this.length - offset), offset); return Math.min(b.length, this.length - offset); }
  toJSON() { return { type: 'Buffer', data: Array.from(this) }; }
}

/* ----------------------------------------------------------------- crypto */

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

/** Pad a message the way SHA-1 and SHA-256 both want it, into 32-bit big-endian words. */
function blocks(bytes) {
  const len = bytes.length, total = Math.ceil((len + 9) / 64) * 64, b = new Uint8Array(total);
  b.set(bytes); b[len] = 0x80;
  const v = new DataView(b.buffer);
  v.setUint32(total - 8, Math.floor(len / 0x20000000)); v.setUint32(total - 4, (len * 8) >>> 0);
  return v;
}
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
const rotl = (x, n) => (x << n) | (x >>> (32 - n));

export function sha256(bytes) {
  const v = blocks(bytes), H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), W = new Uint32Array(64);
  for (let off = 0; off < v.byteLength; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = v.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3), s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = W[i - 16] + s0 + W[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + W[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32), o = new DataView(out.buffer);
  H.forEach((x, i) => o.setUint32(i * 4, x));
  return out;
}

export function sha1(bytes) {
  const v = blocks(bytes), H = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]), W = new Uint32Array(80);
  for (let off = 0; off < v.byteLength; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = v.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) W[i] = rotl(W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16], 1);
    let [a, b, c, d, e] = H;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rotl(a, 5) + f + e + k + W[i]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e;
  }
  const out = new Uint8Array(20), o = new DataView(out.buffer);
  H.forEach((x, i) => o.setUint32(i * 4, x));
  return out;
}

const toBytes = (data, encoding) => (typeof data === 'string' ? Buffer.from(data, encoding) : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength ?? data.length));

export function makeCrypto() {
  const HASHES = { sha256, 'sha-256': sha256, sha1, 'sha-1': sha1 };
  return {
    createHash(algorithm) {
      const fn = HASHES[String(algorithm).toLowerCase()];
      if (!fn) throw Object.assign(new Error(`Digest method not supported in WOrS: ${algorithm} (sha1 and sha256 are)`), { code: 'ERR_CRYPTO_INVALID_DIGEST' });
      const parts = [];
      const hash = {
        update(data, encoding) { parts.push(toBytes(data, encoding)); return hash; },
        digest(encoding) { const d = Buffer.from(fn(Buffer.concat(parts))); return encoding ? d.toString(encoding) : d; },
      };
      return hash;
    },
    randomBytes: (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536)); return b; },
    randomUUID: () => crypto.randomUUID(),
    getRandomValues: (a) => crypto.getRandomValues(a),
    webcrypto: globalThis.crypto,
    subtle: globalThis.crypto?.subtle,
  };
}

/* ---------------------------------------------------------------- events */

export class EventEmitter {
  #listeners = new Map();
  on(type, fn) { (this.#listeners.get(type) || this.#listeners.set(type, []).get(type)).push(fn); return this; }
  once(type, fn) { const once = (...a) => { this.off(type, once); fn.apply(this, a); }; return this.on(type, once); }
  off(type, fn) { const l = this.#listeners.get(type); if (l) l.splice(l.indexOf(fn) >>> 0, 1); return this; }
  emit(type, ...args) { const l = this.#listeners.get(type); if (!l || !l.length) return false; for (const fn of [...l]) fn.apply(this, args); return true; }
  addListener(t, f) { return this.on(t, f); }
  removeListener(t, f) { return this.off(t, f); }
  removeAllListeners(t) { if (t) this.#listeners.delete(t); else this.#listeners.clear(); return this; }
  listenerCount(t) { return this.#listeners.get(t)?.length || 0; }
  setMaxListeners() { return this; }
}

/* -------------------------------------------------------------------- fs */

const nodeError = (e, syscall, path) => {
  if (e && e.code && /^E[A-Z]+$/.test(e.code) && !e.status) return e;
  const code = e?.code || 'EIO';
  return Object.assign(new Error(`${code}: ${e?.message?.replace(/^E[A-Z]+: /, '') || 'error'}, ${syscall} '${path}'`), { code, errno: -1, syscall, path, status: e?.status });
};

class Stats {
  constructor(st, path) {
    const ms = st.mtime || 0;
    Object.assign(this, { dev: 1, ino: hash(path), mode: st.type === 'dir' ? 0o40755 : 0o100644, nlink: 1, uid: 1000, gid: 1000, rdev: 0,
      size: st.size || 0, blksize: 4096, blocks: Math.ceil((st.size || 0) / 512), atimeMs: ms, mtimeMs: ms, ctimeMs: ms, birthtimeMs: ms,
      atime: new Date(ms), mtime: new Date(ms), ctime: new Date(ms), birthtime: new Date(ms) });
  }
  isDirectory() { return (this.mode & 0o170000) === 0o40000; }
  isFile() { return (this.mode & 0o170000) === 0o100000; }
  isSymbolicLink() { return false; }
  isFIFO() { return false; }
  isSocket() { return false; }
  isBlockDevice() { return false; }
  isCharacterDevice() { return false; }
}
class Dirent {
  constructor(e, dir) { this.name = e.name; this.parentPath = this.path = dir; this.type = e.type; }
  isDirectory() { return this.type === 'dir'; }
  isFile() { return this.type === 'file'; }
  isSymbolicLink() { return false; }
}
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

/**
 * fs and fs/promises over a sync and an async filesystem (os/sysfs.js's shapes).
 * Paths may be relative (to process.cwd()), file: URLs, or Buffers.
 */
export function makeFS({ sync, async: afs, path: pathMod, url }) {
  const P = (p) => pathMod.resolve(p instanceof URL || /^file:/.test(p) ? url.fileURLToPath(p) : String(p));
  const enc = (o) => (typeof o === 'string' ? o : o?.encoding);
  const bytes = (data, o) => {
    if (typeof data === 'string') { const e = enc(o); return e && !/^utf-?8$/i.test(e) ? Buffer.from(data, e) : te.encode(data); }
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  };
  const out = (b, o) => { const e = enc(o); const buf = Buffer.from(b); return e ? buf.toString(e) : buf; };
  const wrap = (fn, syscall) => (p, ...a) => { const path = P(p); try { return fn(path, ...a); } catch (e) { throw nodeError(e, syscall, path); } };
  const awrap = (fn, syscall) => async (p, ...a) => { const path = P(p); try { return await fn(path, ...a); } catch (e) { throw nodeError(e, syscall, path); } };
  const missing = (syscall, path) => nodeError({ code: 'ENOENT', message: 'no such file or directory' }, syscall, path);
  const readdirOut = (list, dir, o) => (o?.withFileTypes ? list.map((e) => new Dirent(e, dir)) : list.map((e) => e.name));

  const promises = {
    readFile: awrap(async (p, o) => out(await afs.read(p), o), 'open'),
    writeFile: awrap(async (p, data, o) => afs.write(p, bytes(data, o)), 'open'),
    appendFile: awrap(async (p, data, o) => { const old = (await afs.stat(p)) ? await afs.read(p) : new Uint8Array(); await afs.write(p, Buffer.concat([old, bytes(data, o)])); }, 'open'),
    mkdir: awrap(async (p, o) => {
      const recursive = typeof o === 'object' && o?.recursive;
      const st = await afs.stat(p);
      if (st) { if (recursive && st.type === 'dir') return undefined; throw { code: 'EEXIST', message: 'file already exists' }; }
      await afs.mkdir(p, { parents: !!recursive });
      return recursive ? p : undefined;
    }, 'mkdir'),
    readdir: awrap(async (p, o) => readdirOut(await afs.list(p), p, o), 'scandir'),
    stat: awrap(async (p) => { const st = await afs.stat(p); if (!st) throw missing('stat', p); return new Stats(st, p); }, 'stat'),
    access: awrap(async (p) => { if (!(await afs.stat(p))) throw missing('access', p); }, 'access'),
    rm: awrap(async (p, o = {}) => { if (!(await afs.stat(p))) { if (o.force) return; throw missing('rm', p); } await afs.remove(p, { recursive: !!o.recursive }); }, 'rm'),
    rmdir: awrap(async (p, o = {}) => afs.remove(p, { recursive: !!o.recursive }), 'rmdir'),
    unlink: awrap(async (p) => afs.remove(p), 'unlink'),
    rename: async (a, b) => { try { await afs.rename(P(a), P(b)); } catch (e) { throw nodeError(e, 'rename', P(a)); } },
    copyFile: async (a, b) => { try { await afs.copy(P(a), P(b)); } catch (e) { throw nodeError(e, 'copyfile', P(a)); } },
    realpath: awrap(async (p) => { if (!(await afs.stat(p))) throw missing('realpath', p); return p; }, 'realpath'),
    utimes: async () => {}, chmod: async () => {},
  };
  promises.lstat = promises.stat;
  promises.cp = async (a, b, o = {}) => promises.copyFile(a, b, o);

  const fs = {
    promises, constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024 },
    Stats, Dirent,
    existsSync: (p) => { try { return !!sync.stat(P(p)); } catch { return false; } },
    readFileSync: wrap((p, o) => out(sync.read(p), o), 'open'),
    writeFileSync: wrap((p, data, o) => sync.write(p, bytes(data, o)), 'open'),
    appendFileSync: wrap((p, data, o) => sync.write(p, Buffer.concat([sync.stat(p) ? sync.read(p) : new Uint8Array(), bytes(data, o)])), 'open'),
    mkdirSync: wrap((p, o) => {
      const recursive = typeof o === 'object' && o?.recursive, st = sync.stat(p);
      if (st) { if (recursive && st.type === 'dir') return undefined; throw { code: 'EEXIST', message: 'file already exists' }; }
      sync.mkdir(p, { parents: !!recursive });
      return recursive ? p : undefined;
    }, 'mkdir'),
    readdirSync: wrap((p, o) => { if (sync.stat(p)?.type !== 'dir') throw { code: sync.stat(p) ? 'ENOTDIR' : 'ENOENT', message: 'not a directory' }; return readdirOut(sync.list(p), p, o); }, 'scandir'),
    statSync: wrap((p, o) => { const st = sync.stat(p); if (!st) { if (o?.throwIfNoEntry === false) return undefined; throw missing('stat', p); } return new Stats(st, p); }, 'stat'),
    rmSync: wrap((p, o = {}) => { if (!sync.stat(p)) { if (o.force) return; throw missing('rm', p); } sync.remove(p, { recursive: !!o.recursive }); }, 'rm'),
    rmdirSync: wrap((p, o = {}) => sync.remove(p, { recursive: !!o.recursive }), 'rmdir'),
    unlinkSync: wrap((p) => sync.remove(p), 'unlink'),
    renameSync: (a, b) => { try { sync.rename(P(a), P(b)); } catch (e) { throw nodeError(e, 'rename', P(a)); } },
    copyFileSync: (a, b) => { try { sync.copy(P(a), P(b)); } catch (e) { throw nodeError(e, 'copyfile', P(a)); } },
    realpathSync: wrap((p) => { if (!sync.stat(p)) throw missing('realpath', p); return p; }, 'realpath'),
    accessSync: wrap((p) => { if (!sync.stat(p)) throw missing('access', p); }, 'access'),
    chmodSync() {}, utimesSync() {},
  };
  fs.lstatSync = fs.statSync;
  // Callback versions, from the promise ones.
  for (const [name, fn] of Object.entries(promises)) {
    fs[name] = (...args) => {
      const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
      const p = fn(...args);
      if (cb) p.then((v) => cb(null, v), (e) => cb(e)); else p.catch(() => {});
    };
  }
  fs.exists = (p, cb) => promises.access(p).then(() => cb(true), () => cb(false));
  return fs;
}
