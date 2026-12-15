// The platform hooks (docs/host-hooks.md) for QuickJS-ng on a POSIX system:
// the HTTP socket, timers, files and system information, from QuickJS-ng's
// 'std' and 'os' modules and the three calls wors-qjs adds in 'wors:native'.

import * as std from 'std';
import * as os from 'os';
import * as native from 'wors:native';

function stat(path) {
  const [st, err] = os.stat(path);
  if (err) return null;
  const fmt = st.mode & os.S_IFMT;
  return { type: fmt === os.S_IFDIR ? 'dir' : fmt === os.S_IFREG ? 'file' : 'other', size: st.size };
}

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
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  } finally {
    os.close(fd);
  }
}

function writeAll(fd, bytes) {
  let off = 0;
  while (off < bytes.length) {
    const n = os.write(fd, bytes.buffer, bytes.byteOffset + off, bytes.length - off);
    if (n <= 0) return false;
    off += n;
  }
  return true;
}

function writeFile(path, bytes) {
  const fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644);
  if (fd < 0) throw new Error(`can't write ${path}`);
  try {
    if (!writeAll(fd, bytes)) throw new Error(`can't write ${path}`);
  } finally {
    os.close(fd);
  }
}

function list(path) {
  const [names, err] = os.readdir(path);
  return err ? null : names.filter((n) => n !== '.' && n !== '..');
}

function mkdir(path) {
  let cur = '';
  for (const part of path.split('/')) {
    cur = cur ? `${cur}/${part}` : part || '/';
    if (cur !== '/' && !stat(cur)) os.mkdir(cur, 0o755);
  }
}

function remove(path) {
  const [st, err] = os.lstat(path);
  if (err) return;
  if ((st.mode & os.S_IFMT) === os.S_IFDIR) for (const n of list(path) || []) remove(`${path}/${n}`);
  os.remove(path);
}

export const files = {
  stat,
  realpath(path) {
    const [p, err] = os.realpath(path);
    return err ? null : p;
  },
  readFile,
  writeFile,
  mkdir,
  remove,
  rename(from, to) {
    const err = os.rename(from, to);
    if (err) throw new Error(`can't rename ${from} to ${to}: ${std.strerror(-err)}`);
  },
  list,
};

function listen(host, port, onConnection) {
  const fd = native.listen(host, port);
  os.setReadHandler(fd, () => {
    const c = native.accept(fd);
    if (c < 0) return;
    let closed = false;
    const conn = {
      onData: null,
      write: (bytes) => !closed && writeAll(c, bytes),
      close() {
        if (closed) return;
        closed = true;
        os.setReadHandler(c, null);
        os.close(c);
      },
    };
    os.setReadHandler(c, () => {
      const buf = new ArrayBuffer(65536);
      const n = os.read(c, buf, 0, buf.byteLength);
      if (conn.onData) conn.onData(n > 0 ? new Uint8Array(buf, 0, n) : null);
      else if (n <= 0) conn.close();
    });
    onConnection(conn);
  });
  return {
    close() {
      os.setReadHandler(fd, null);
      os.close(fd);
    },
  };
}

export const platform = {
  listen,
  setTimeout: (fn, ms) => os.setTimeout(fn, ms),
  clearTimeout: (t) => os.clearTimeout(t),
  files,
  system() {
    const u = native.uname();
    return { hostname: u.nodename, arch: u.machine, os: u.sysname, release: u.release };
  },
  log: (text) => {
    std.out.puts(text + '\n');
    std.out.flush();
  },
};

export const env = (name) => std.getenv(name);
