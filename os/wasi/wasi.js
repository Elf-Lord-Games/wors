/*
 * WASI preview 1 (wasi_snapshot_preview1) for WOrS.
 *
 * A WASI program is a WebAssembly module that talks to its OS through about
 * forty imported functions: read this fd, open that path, what time is it.
 * This file is those functions, on top of a filesystem adapter (os/wasi/worker.js
 * gives it the kernel's fs syscalls, over HTTP; tests give it a Map).
 *
 * WASI calls are synchronous, so the adapter is too: in the browser this runs
 * in a Web Worker, where synchronous XMLHttpRequest is allowed. Files are read
 * whole when opened and written back when closed (or synced, or at exit).
 *
 * Calls WOrS can't do (sockets, symlinks, signals, setting file times) return
 * ENOSYS and are remembered in `unsupported`, as the ARM runner does with
 * Linux syscalls.
 */

export const ERRNO = {
  SUCCESS: 0, '2BIG': 1, ACCES: 2, AGAIN: 6, BADF: 8, BUSY: 10, EXIST: 20, FAULT: 21, FBIG: 22, INVAL: 28, IO: 29,
  ISDIR: 31, LOOP: 32, MFILE: 33, NAMETOOLONG: 37, NOENT: 44, NOMEM: 48, NOSPC: 51, NOSYS: 52, NOTDIR: 54,
  NOTEMPTY: 55, NOTSUP: 58, NOTTY: 59, PERM: 63, ROFS: 69, SPIPE: 70, XDEV: 75, NOTCAPABLE: 76,
};
const FILETYPE = { unknown: 0, char: 2, dir: 3, file: 4 };
const OFLAGS = { CREAT: 1, DIRECTORY: 2, EXCL: 4, TRUNC: 8 };
const FDFLAGS = { APPEND: 1 };
const RIGHTS_ALL = 0x1fffffffn;
const RIGHT_FD_WRITE = 1n << 6n;
const MAX_FILE = 256 * 1024 * 1024;

/** proc_exit throws this to unwind the guest. */
export class WASIExit extends Error {
  constructor(code) { super(`exit ${code}`); this.code = code; }
}

class Errno extends Error {
  constructor(errno, message) { super(message || `errno ${errno}`); this.errno = errno; }
}
const fail = (name, message) => { throw new Errno(ERRNO[name], message); };

/** An adapter error (an HTTP status, or a code like "ENOENT") as a WASI errno. */
export function errnoOf(e) {
  if (e instanceof Errno) return e.errno;
  const code = e && (e.code || /^E([A-Z0-9]+)\b/.exec(e.message || '')?.[0]);
  if (code && ERRNO[code.replace(/^E/, '')] !== undefined) return ERRNO[code.replace(/^E/, '')];
  return { 400: ERRNO.INVAL, 403: ERRNO.ACCES, 404: ERRNO.NOENT, 405: ERRNO.EXIST, 409: ERRNO.NOTEMPTY, 412: ERRNO.EXIST, 413: ERRNO.FBIG, 507: ERRNO.NOSPC }[e && e.status] ?? ERRNO.IO;
}

/** "/a/b" + "../c" -> "/a/c". Never above "/". */
export function join(dir, path) {
  const out = [];
  for (const s of (path.startsWith('/') ? path : dir + '/' + path).split('/')) {
    if (s === '..') out.pop(); else if (s && s !== '.') out.push(s);
  }
  return '/' + out.join('/');
}

const td = new TextDecoder(), te = new TextEncoder();

/** The names of every preview1 function, so a module importing one we lack still links. */
export const PREVIEW1 = [
  'args_get', 'args_sizes_get', 'environ_get', 'environ_sizes_get', 'clock_res_get', 'clock_time_get',
  'fd_advise', 'fd_allocate', 'fd_close', 'fd_datasync', 'fd_fdstat_get', 'fd_fdstat_set_flags', 'fd_fdstat_set_rights',
  'fd_filestat_get', 'fd_filestat_set_size', 'fd_filestat_set_times', 'fd_pread', 'fd_prestat_get', 'fd_prestat_dir_name',
  'fd_pwrite', 'fd_read', 'fd_readdir', 'fd_renumber', 'fd_seek', 'fd_sync', 'fd_tell', 'fd_write',
  'path_create_directory', 'path_filestat_get', 'path_filestat_set_times', 'path_link', 'path_open', 'path_readlink',
  'path_remove_directory', 'path_rename', 'path_symlink', 'path_unlink_file', 'poll_oneoff', 'proc_exit', 'proc_raise',
  'sched_yield', 'random_get', 'sock_accept', 'sock_recv', 'sock_send', 'sock_shutdown',
];

export class WASI {
  /**
   * fs: { stat(path) -> {type: 'file'|'dir', size, mtime} | null, read(path) -> Uint8Array,
   *       write(path, bytes), list(path) -> [{name, type}], mkdir(path), remove(path), rename(from, to) }
   * preopens: { guestName: realPath }, e.g. { '.': '/home/user/src', '/home/user': '/home/user' }
   */
  constructor({ args = [], env = {}, preopens = {}, fs, stdin = new Uint8Array(), stdout = () => {}, stderr = () => {},
    sleep = (ms) => { const end = performance.now() + ms; while (performance.now() < end) { /* no Atomics.wait without cross-origin isolation */ } },
    random = (bytes) => crypto.getRandomValues(bytes), maxOutput = 64 * 1024 * 1024 } = {}) {
    this.args = args.map((a) => te.encode(a + '\0'));
    this.env = Object.entries(env).map(([k, v]) => te.encode(`${k}=${v}\0`));
    this.fs = fs; this.sleepMs = sleep; this.random = random; this.maxOutput = maxOutput; this.output = 0;
    this.stdin = typeof stdin === 'string' ? te.encode(stdin) : stdin;
    this.unsupported = new Set();
    this.started = performance.now();
    this.fds = new Map([
      [0, { kind: 'stdin', pos: 0 }],
      [1, { kind: 'stdout', write: stdout }],
      [2, { kind: 'stderr', write: stderr }],
    ]);
    let n = 3;
    for (const [name, path] of Object.entries(preopens)) this.fds.set(n++, { kind: 'dir', path, root: path, preopen: name });
    this.memory = null;
    this.exports = this.#imports();
  }

  /* -------------------------------------------------------------- memory */

  get view() { return new DataView(this.memory.buffer); }
  get bytes() { return new Uint8Array(this.memory.buffer); }
  string(ptr, len) { return td.decode(this.bytes.subarray(ptr, ptr + len)); }
  iovs(ptr, count) {
    const v = this.view, out = [];
    for (let i = 0; i < count; i++) out.push([v.getUint32(ptr + i * 8, true), v.getUint32(ptr + i * 8 + 4, true)]);
    return out;
  }

  /* ----------------------------------------------------------------- fds */

  fd(n) { const fd = this.fds.get(n); if (!fd) fail('BADF'); return fd; }
  allocate(fd) { let n = 3; while (this.fds.has(n)) n++; if (n > 4096) fail('MFILE'); this.fds.set(n, fd); return n; }
  file(n) {
    const fd = this.fd(n);
    if (fd.kind === 'dir') fail('ISDIR');
    if (fd.kind !== 'file') fail('SPIPE');
    if (!fd.data) { fd.data = this.fs.read(fd.path); fd.size = fd.data.length; }
    return fd;
  }
  /** The real path for `path` under directory fd `dirfd`. WASI doesn't let a program climb out of its preopens. */
  resolve(dirfd, path) {
    const dir = this.fd(dirfd);
    if (dir.kind !== 'dir') fail('NOTDIR');
    if (path.includes('\0')) fail('INVAL');
    const full = join(dir.path, path);
    if (full !== dir.root && !full.startsWith(dir.root === '/' ? '/' : dir.root + '/')) fail('NOTCAPABLE', `${path} is outside ${dir.root}`);
    return full;
  }
  stat(path) { const st = this.fs.stat(path); if (!st) fail('NOENT'); return st; }
  flush(fd) {
    if (fd.kind !== 'file' || !fd.dirty) return;
    this.fs.write(fd.path, fd.data.subarray(0, fd.size));
    fd.dirty = false; fd.mtime = Date.now();
  }
  /** Write every file still open. Called at exit. */
  flushAll() { for (const fd of this.fds.values()) { try { this.flush(fd); } catch { /* the program is gone; nothing to tell */ } } }
  grow(fd, size) {
    if (size > MAX_FILE) fail('FBIG');
    if (size > fd.data.length) { const d = new Uint8Array(Math.max(size, fd.data.length * 2, 4096)); d.set(fd.data.subarray(0, fd.size)); fd.data = d; }
    if (size > fd.size) { fd.data.fill(0, fd.size, size); fd.size = size; }
  }
  readFrom(fd, iovs, at) {
    const src = fd.kind === 'stdin' ? this.stdin : fd.data.subarray(0, fd.size);
    let pos = at ?? fd.pos, total = 0;
    for (const [ptr, len] of iovs) {
      const chunk = src.subarray(pos, pos + len);
      this.bytes.set(chunk, ptr); pos += chunk.length; total += chunk.length;
      if (chunk.length < len) break;
    }
    if (at === undefined) fd.pos = pos;
    return total;
  }
  writeTo(fd, iovs, at) {
    if (fd.kind === 'stdout' || fd.kind === 'stderr') {
      let total = 0;
      for (const [ptr, len] of iovs) {
        if (this.output + len > this.maxOutput) fail('FBIG', 'output limit reached');
        this.output += len; total += len;
        if (len) fd.write(this.bytes.slice(ptr, ptr + len));
      }
      return total;
    }
    if (fd.kind === 'stdin') fail('BADF');
    if (!fd.writable) fail('BADF');
    let pos = at ?? (fd.flags & FDFLAGS.APPEND ? fd.size : fd.pos), total = 0;
    for (const [ptr, len] of iovs) {
      this.grow(fd, pos + len);
      fd.data.set(this.bytes.subarray(ptr, ptr + len), pos); pos += len; total += len;
    }
    if (at === undefined) fd.pos = pos;
    if (total) fd.dirty = true;
    return total;
  }
  filestat(ptr, st, size = st.size) {
    const v = this.view, time = BigInt(Math.round(st.mtime || 0)) * 1000000n;
    for (let i = 0; i < 64; i += 8) v.setBigUint64(ptr + i, 0n, true);
    v.setBigUint64(ptr + 8, BigInt(st.ino || 0), true);
    v.setUint8(ptr + 16, FILETYPE[st.type] ?? 0);
    v.setBigUint64(ptr + 24, 1n, true);
    v.setBigUint64(ptr + 32, BigInt(size || 0), true);
    v.setBigUint64(ptr + 40, time, true); v.setBigUint64(ptr + 48, time, true); v.setBigUint64(ptr + 56, time, true);
  }
  now(id) {
    if (id === 0) return BigInt(Math.round((performance.timeOrigin + performance.now()) * 1000)) * 1000n;
    if (id === 1) return BigInt(Math.round(performance.now() * 1000)) * 1000n;
    if (id === 2 || id === 3) return BigInt(Math.round((performance.now() - this.started) * 1000)) * 1000n;
    fail('INVAL');
  }
  list(fd) {
    const entries = [{ name: '.', type: 'dir' }, { name: '..', type: 'dir' }, ...this.fs.list(fd.path)];
    return entries.map((e) => ({ name: te.encode(e.name), type: FILETYPE[e.type] ?? 0 }));
  }

  /* ------------------------------------------------------------- imports */

  #imports() {
    const sizes = (list, countPtr, sizePtr) => {
      this.view.setUint32(countPtr, list.length, true);
      this.view.setUint32(sizePtr, list.reduce((n, b) => n + b.length, 0), true);
    };
    const strings = (list, ptrs, buf) => {
      for (const b of list) { this.view.setUint32(ptrs, buf, true); this.bytes.set(b, buf); ptrs += 4; buf += b.length; }
    };
    const unsupported = (name) => () => { this.unsupported.add(name); return ERRNO.NOSYS; };
    const calls = {
      args_sizes_get: (c, s) => sizes(this.args, c, s),
      args_get: (p, b) => strings(this.args, p, b),
      environ_sizes_get: (c, s) => sizes(this.env, c, s),
      environ_get: (p, b) => strings(this.env, p, b),
      clock_res_get: (id, ptr) => { this.now(id); this.view.setBigUint64(ptr, 1000n, true); },
      clock_time_get: (id, _precision, ptr) => { this.view.setBigUint64(ptr, this.now(id), true); },

      fd_advise: (n) => { this.fd(n); },
      fd_allocate: (n, offset, len) => { const fd = this.file(n); if (!fd.writable) fail('BADF'); const end = Number(offset + len); if (end > fd.size) { this.grow(fd, end); fd.dirty = true; } },
      fd_close: (n) => { const fd = this.fd(n); this.fds.delete(n); this.flush(fd); },
      fd_datasync: (n) => { this.flush(this.fd(n)); },
      fd_sync: (n) => { this.flush(this.fd(n)); },
      fd_fdstat_get: (n, ptr) => {
        const fd = this.fd(n), v = this.view;
        v.setUint8(ptr, fd.kind === 'dir' ? FILETYPE.dir : fd.kind === 'file' ? FILETYPE.file : FILETYPE.char);
        v.setUint16(ptr + 2, fd.flags || 0, true);
        v.setBigUint64(ptr + 8, RIGHTS_ALL, true); v.setBigUint64(ptr + 16, RIGHTS_ALL, true);
      },
      fd_fdstat_set_flags: (n, flags) => { const fd = this.fd(n); fd.flags = flags & FDFLAGS.APPEND; },
      fd_fdstat_set_rights: (n) => { this.fd(n); },
      fd_filestat_get: (n, ptr) => {
        const fd = this.fd(n);
        if (fd.kind === 'file') this.filestat(ptr, fd.data ? { type: 'file', size: fd.size, mtime: fd.mtime, ino: n } : { ...this.stat(fd.path), ino: n });
        else if (fd.kind === 'dir') this.filestat(ptr, { ...this.stat(fd.path), ino: n });
        else this.filestat(ptr, { type: 'char', size: 0, mtime: Date.now(), ino: n });
      },
      fd_filestat_set_size: (n, size) => {
        const fd = this.file(n); if (!fd.writable) fail('BADF');
        size = Number(size); if (size > fd.size) this.grow(fd, size); else fd.size = size;
        fd.dirty = true;
      },
      fd_pread: (n, iovs, count, offset, nread) => {
        const fd = this.file(n); this.view.setUint32(nread, this.readFrom(fd, this.iovs(iovs, count), Number(offset)), true);
      },
      fd_pwrite: (n, iovs, count, offset, nwritten) => {
        const fd = this.file(n); this.view.setUint32(nwritten, this.writeTo(fd, this.iovs(iovs, count), Number(offset)), true);
      },
      fd_read: (n, iovs, count, nread) => {
        const fd = this.fd(n);
        if (fd.kind === 'stdout' || fd.kind === 'stderr') fail('BADF');
        this.view.setUint32(nread, this.readFrom(fd.kind === 'stdin' ? fd : this.file(n), this.iovs(iovs, count)), true);
      },
      fd_write: (n, iovs, count, nwritten) => {
        const fd = this.fd(n);
        this.view.setUint32(nwritten, this.writeTo(fd.kind === 'file' ? this.file(n) : fd, this.iovs(iovs, count)), true);
      },
      fd_prestat_get: (n, ptr) => {
        const fd = this.fd(n); if (!fd.preopen) fail('BADF');
        this.view.setUint8(ptr, 0); this.view.setUint32(ptr + 4, te.encode(fd.preopen).length, true);
      },
      fd_prestat_dir_name: (n, ptr, len) => {
        const fd = this.fd(n); if (!fd.preopen) fail('BADF');
        this.bytes.set(te.encode(fd.preopen).subarray(0, len), ptr);
      },
      fd_readdir: (n, buf, len, cookie, used) => {
        const fd = this.fd(n); if (fd.kind !== 'dir') fail('NOTDIR');
        if (cookie === 0n || !fd.entries) fd.entries = this.list(fd);
        let at = buf;
        for (let i = Number(cookie); i < fd.entries.length && at < buf + len; i++) {
          const e = fd.entries[i], head = new Uint8Array(24), v = new DataView(head.buffer);
          v.setBigUint64(0, BigInt(i + 1), true); v.setBigUint64(8, BigInt(i + 1), true);
          v.setUint32(16, e.name.length, true); v.setUint8(20, e.type);
          const entry = new Uint8Array(24 + e.name.length); entry.set(head); entry.set(e.name, 24);
          const room = buf + len - at;
          this.bytes.set(entry.subarray(0, room), at); at += Math.min(room, entry.length);
        }
        this.view.setUint32(used, at - buf, true);
      },
      fd_renumber: (from, to) => {
        const fd = this.fd(from); this.fd(to);
        this.flush(this.fds.get(to)); this.fds.set(to, fd); this.fds.delete(from);
      },
      fd_seek: (n, offset, whence, ptr) => {
        const fd = this.fd(n); if (fd.kind !== 'file') fail(fd.kind === 'dir' ? 'BADF' : 'SPIPE');
        const size = fd.data ? fd.size : this.stat(fd.path).size;
        const base = whence === 0 ? 0 : whence === 1 ? fd.pos : whence === 2 ? size : fail('INVAL');
        const pos = base + Number(offset); if (pos < 0) fail('INVAL');
        fd.pos = pos; this.view.setBigUint64(ptr, BigInt(pos), true);
      },
      fd_tell: (n, ptr) => { const fd = this.fd(n); if (fd.kind !== 'file') fail('SPIPE'); this.view.setBigUint64(ptr, BigInt(fd.pos), true); },

      path_create_directory: (n, p, l) => {
        const path = this.resolve(n, this.string(p, l));
        if (this.fs.stat(path)) fail('EXIST');
        this.fs.mkdir(path);
      },
      path_filestat_get: (n, _flags, p, l, ptr) => {
        const path = this.resolve(n, this.string(p, l));
        this.filestat(ptr, { ...this.stat(path), ino: hash(path) });
      },
      path_open: (n, _dirflags, p, l, oflags, rightsBase, _rightsInheriting, fdflags, ptr) => {
        const path = this.resolve(n, this.string(p, l));
        let st = this.fs.stat(path);
        if (st && oflags & OFLAGS.CREAT && oflags & OFLAGS.EXCL) fail('EXIST');
        if (!st && !(oflags & OFLAGS.CREAT)) fail('NOENT');
        if (st && st.type === 'dir') {
          if (oflags & (OFLAGS.TRUNC | OFLAGS.CREAT) && !(oflags & OFLAGS.DIRECTORY)) fail('ISDIR');
          this.view.setUint32(ptr, this.allocate({ kind: 'dir', path, root: this.fd(n).root }), true);
          return;
        }
        if (oflags & OFLAGS.DIRECTORY) fail(st ? 'NOTDIR' : 'NOENT');
        const writable = (BigInt(rightsBase) & RIGHT_FD_WRITE) !== 0n || !!(oflags & (OFLAGS.CREAT | OFLAGS.TRUNC));
        const fd = { kind: 'file', path, pos: 0, flags: fdflags & FDFLAGS.APPEND, writable, mtime: st ? st.mtime : Date.now() };
        if (!st || oflags & OFLAGS.TRUNC) {
          fd.data = new Uint8Array(0); fd.size = 0;
          this.fs.write(path, fd.data); // create (or truncate) it now, as open(2) would
        }
        this.view.setUint32(ptr, this.allocate(fd), true);
      },
      path_readlink: (n, p, l) => { this.stat(this.resolve(n, this.string(p, l))); fail('INVAL'); }, // no symlinks here: never a link
      path_remove_directory: (n, p, l) => {
        const path = this.resolve(n, this.string(p, l));
        if (this.stat(path).type !== 'dir') fail('NOTDIR');
        this.fs.remove(path);
      },
      path_rename: (n, p, l, n2, p2, l2) => {
        const from = this.resolve(n, this.string(p, l)), to = this.resolve(n2, this.string(p2, l2));
        const a = this.stat(from), b = this.fs.stat(to);
        if (b && a.type === 'file' && b.type === 'dir') fail('ISDIR');
        if (b && a.type === 'dir' && b.type === 'file') fail('NOTDIR');
        this.fs.rename(from, to);
      },
      path_unlink_file: (n, p, l) => {
        const path = this.resolve(n, this.string(p, l));
        if (this.stat(path).type === 'dir') fail('ISDIR');
        this.fs.remove(path);
      },

      poll_oneoff: (inPtr, outPtr, count, neventsPtr) => {
        const v = this.view, subs = [];
        for (let i = 0; i < count; i++) {
          const at = inPtr + i * 48;
          subs.push({ userdata: v.getBigUint64(at, true), tag: v.getUint8(at + 8), id: v.getUint32(at + 16, true),
            timeout: v.getBigUint64(at + 24, true), flags: v.getUint16(at + 40, true), fd: v.getUint32(at + 16, true) });
        }
        // Files, stdin and stdout are always ready. Clocks: wait for the soonest.
        let ready = subs.filter((s) => s.tag !== 0);
        if (!ready.length && subs.length) {
          const waits = subs.map((s) => {
            const ns = s.flags & 1 ? s.timeout - this.now(s.id) : s.timeout;
            return { s, ms: Math.max(0, Number(ns) / 1e6) };
          });
          const soonest = Math.min(...waits.map((w) => w.ms));
          if (soonest > 0) this.sleepMs(soonest);
          ready = waits.filter((w) => w.ms <= soonest).map((w) => w.s);
        }
        let out = outPtr;
        for (const s of ready) {
          for (let i = 0; i < 32; i += 8) this.view.setBigUint64(out + i, 0n, true);
          this.view.setBigUint64(out, s.userdata, true);
          let error = 0;
          if (s.tag !== 0) { try { this.fd(s.fd); } catch { error = ERRNO.BADF; } }
          this.view.setUint16(out + 8, error, true); this.view.setUint8(out + 10, s.tag);
          if (s.tag === 1) {
            const fd = this.fds.get(s.fd);
            const left = fd?.kind === 'stdin' ? this.stdin.length - fd.pos : fd?.kind === 'file' ? Math.max(0, (fd.data ? fd.size : 0) - fd.pos) : 0;
            this.view.setBigUint64(out + 16, BigInt(left), true);
          }
          out += 32;
        }
        this.view.setUint32(neventsPtr, ready.length, true);
      },
      proc_exit: (code) => { throw new WASIExit(code); },
      sched_yield: () => {},
      random_get: (ptr, len) => {
        const b = new Uint8Array(len);
        for (let i = 0; i < len; i += 65536) this.random(b.subarray(i, Math.min(len, i + 65536)));
        this.bytes.set(b, ptr);
      },
    };
    const imports = {};
    for (const name of PREVIEW1) {
      const fn = calls[name];
      imports[name] = fn ? (...a) => {
        try { return fn(...a) ?? ERRNO.SUCCESS; } catch (e) {
          if (e instanceof WASIExit) throw e;
          return errnoOf(e);
        }
      } : unsupported(name);
    }
    return imports;
  }

  /** Import objects for `module`, or an error naming what it needs that isn't WASI. */
  importsFor(module) {
    const needs = WebAssembly.Module.imports(module);
    const other = needs.filter((i) => i.module !== 'wasi_snapshot_preview1');
    if (other.length) {
      const names = [...new Set(other.map((i) => `${i.module}.${i.name}`))];
      const hint = other.some((i) => i.module === 'wasi_unstable') ? ' (an old WASI snapshot: rebuild it for wasm32-wasip1)'
        : other.some((i) => i.module === 'env') ? ' (it wants a JavaScript host, such as Emscripten\'s, not WASI)' : '';
      throw Object.assign(new Error(`not a WASI preview 1 program: it imports ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', ...' : ''}${hint}`), { status: 501 });
    }
    for (const i of needs) if (i.kind === 'function' && !this.exports[i.name]) this.exports[i.name] = (() => { this.unsupported.add(i.name); return ERRNO.NOSYS; });
    return { wasi_snapshot_preview1: this.exports };
  }

  /** Run a command module's _start. Returns its exit code. */
  start(instance) {
    const { memory, _start } = instance.exports;
    if (!(memory instanceof WebAssembly.Memory)) throw new Error('not a WASI program: it exports no memory');
    if (typeof _start !== 'function') throw new Error('not a WASI command: it has no _start (a reactor or a library?)');
    this.memory = memory;
    try { _start(); return 0; } catch (e) {
      if (e instanceof WASIExit) return e.code;
      throw e;
    } finally { this.flushAll(); }
  }
}

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
