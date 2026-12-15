/*
 * globalThis.fs for Go programs compiled to WebAssembly (GOOS=js), such as
 * esbuild-wasm. Go's syscall/fs_js.go calls Node's callback API: open, fstat,
 * read, write, close, stat, lstat, readdir and friends. Here they're the WOrS
 * filesystem's, over HTTP. With this in place before esbuild-wasm starts,
 * esbuild reads and resolves files itself, exactly as it does under Node.
 *
 * Callbacks get (null, value) on success: Go treats anything but null as an
 * error, and needs error.code to be a name it knows ("ENOENT").
 */

const O = { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024, O_DIRECTORY: -1 };
const KNOWN = new Set(['ENOENT', 'EEXIST', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM', 'ENOTEMPTY', 'EBADF', 'EINVAL', 'ENOSYS', 'EIO', 'ENOSPC']);
const err = (code, message = code) => Object.assign(new Error(message), { code: KNOWN.has(code) ? code : 'EIO' });
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

function stats(st, path) {
  const ms = st.mtime || 0, size = st.size || 0;
  const mode = st.type === 'dir' ? 0o40755 : 0o100644;
  return {
    dev: 1, ino: hash(path), mode, nlink: 1, uid: 1000, gid: 1000, rdev: 0, size, blksize: 4096, blocks: Math.ceil(size / 512),
    atimeMs: ms, mtimeMs: ms, ctimeMs: ms,
    isDirectory: () => st.type === 'dir', isFile: () => st.type !== 'dir', isSymbolicLink: () => false,
  };
}

/** fs: os/sysfs.js asyncFS. cwd: () => the process's working directory. stdio: { write(fd, bytes) } for fds 1 and 2. */
export function makeGoFS(fs, cwd, stdio) {
  const abs = (p) => (p.startsWith('/') ? p : `${cwd()}/${p}`);
  const fds = new Map();
  let next = 100;
  const fd = (n) => { const f = fds.get(n); if (!f) throw err('EBADF'); return f; };
  const load = async (f) => { if (!f.data) { f.data = await fs.read(f.path); f.size = f.data.length; } return f; };
  const flush = async (f) => { if (f.dirty) { await fs.write(f.path, f.data.subarray(0, f.size)); f.dirty = false; } };
  const grow = (f, size) => {
    if (size > f.data.length) { const d = new Uint8Array(Math.max(size, f.data.length * 2)); d.set(f.data.subarray(0, f.size)); f.data = d; }
    if (size > f.size) f.size = size;
  };
  // Every call: run it, then callback(null, result) or callback(error-with-a-code).
  const cb = (fn) => (...args) => {
    const callback = args.pop();
    Promise.resolve().then(() => fn(...args)).then((v) => callback(null, v), (e) => callback(e && KNOWN.has(e.code) ? e : err(e?.code || 'EIO', e?.message)));
  };
  let stdinRead = null, goWriteSync = null;
  const api = {
    constants: O,
    open: cb(async (path, flags, _mode) => {
      path = abs(path);
      let st = await fs.stat(path);
      if (st && flags & O.O_CREAT && flags & O.O_EXCL) throw err('EEXIST');
      if (!st) {
        if (!(flags & O.O_CREAT)) throw err('ENOENT', `ENOENT: no such file or directory, open '${path}'`);
        await fs.write(path, new Uint8Array());
        st = { type: 'file', size: 0, mtime: Date.now() };
      }
      if (st.type === 'dir' && flags & (O.O_WRONLY | O.O_RDWR)) throw err('EISDIR');
      const f = { path, st, pos: 0, append: !!(flags & O.O_APPEND), data: null, size: 0, dirty: false };
      if (st.type !== 'dir' && flags & O.O_TRUNC) { f.data = new Uint8Array(); f.dirty = true; }
      const n = next++; fds.set(n, f); return n;
    }),
    close: cb(async (n) => { const f = fd(n); fds.delete(n); await flush(f); }),
    fsync: cb(async (n) => { if (fds.has(n)) await flush(fd(n)); }),
    fstat: cb(async (n) => { const f = fd(n); return stats(f.data ? { ...f.st, size: f.size } : f.st, f.path); }),
    stat: cb(async (path) => { path = abs(path); const st = await fs.stat(path); if (!st) throw err('ENOENT'); return stats(st, path); }),
    readdir: cb(async (path) => (await fs.list(abs(path))).map((e) => e.name)),
    mkdir: cb(async (path) => { await fs.mkdir(abs(path)); }),
    rmdir: cb(async (path) => { await fs.remove(abs(path)); }),
    unlink: cb(async (path) => { await fs.remove(abs(path)); }),
    rename: cb(async (from, to) => { await fs.rename(abs(from), abs(to)); }),
    ftruncate: cb(async (n, len) => { const f = await load(fd(n)); if (len < f.size) f.size = len; else grow(f, len); f.dirty = true; }),
    truncate: cb(async (path, len) => { path = abs(path); const d = await fs.read(path); const out = new Uint8Array(len); out.set(d.subarray(0, len)); await fs.write(path, out); }),
    readlink: cb(async () => { throw err('EINVAL'); }), // no symlinks in WOrS
    chmod: cb(async () => {}), fchmod: cb(async () => {}), chown: cb(async () => {}), fchown: cb(async () => {}), lchown: cb(async () => {}),
    utimes: cb(async () => {}),
    link: cb(async () => { throw err('ENOSYS'); }), symlink: cb(async () => { throw err('ENOSYS'); }),
    write: cb(async (n, buffer, offset, length, position) => {
      const bytes = buffer.subarray(offset, offset + length);
      if (n === 1 || n === 2) { api.writeSync(n, bytes); return length; }
      const f = fd(n);
      if (!(f.data && f.dirty)) await load(f);
      const at = position ?? (f.append ? f.size : f.pos);
      grow(f, at + length); f.data.set(bytes, at); f.dirty = true;
      if (position === null || position === undefined) f.pos = at + length;
      return length;
    }),
  };
  api.lstat = api.stat;
  const readFile = cb(async (n, buffer, offset, length, position) => {
    const f = await load(fd(n));
    const at = position ?? f.pos;
    const chunk = f.data.subarray(at, Math.min(at + length, f.size));
    buffer.set(chunk, offset);
    if (position === null || position === undefined) f.pos = at + chunk.length;
    return chunk.length;
  });
  // esbuild-wasm replaces fs.read (for its stdin, fd 0) and fs.writeSync (for its
  // stdout, fd 1) with its own. Keep theirs for those fds and ours for the rest.
  Object.defineProperty(api, 'read', {
    get: () => (n, ...a) => (n === 0 && stdinRead ? stdinRead(n, ...a) : readFile(n, ...a)),
    set: (fn) => { stdinRead = fn; },
  });
  Object.defineProperty(api, 'writeSync', {
    get: () => (n, bytes) => (n === 2 || !goWriteSync ? stdio.write(n, bytes) : goWriteSync(n, bytes)),
    set: (fn) => { goWriteSync = fn; },
  });
  return api;
}
