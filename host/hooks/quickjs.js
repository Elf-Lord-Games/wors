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

// How long close() waits for a client to take the queued bytes before it
// gives up on it.
const DRAIN_MS = 30000;

// One accepted connection, as the contract in docs/host-hooks.md has it:
// the socket is non-blocking, write() queues a copy and returns, and close()
// sends everything queued before the FIN. Reading starts only after
// onConnection has returned, so the core's onData is in place for the first
// byte.
function connection(c) {
  const queue = [];
  let closing = false, closed = false, drainTimer = null, writing = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    queue.length = 0;
    if (drainTimer) os.clearTimeout(drainTimer);
    os.setReadHandler(c, null);
    os.setWriteHandler(c, null);
    os.close(c);
  };
  // Write what the socket takes now; wait for it to be writable for the rest.
  const flush = () => {
    while (queue.length) {
      const b = queue[0];
      const n = os.write(c, b.buffer, b.byteOffset, b.length);
      if (n === -native.EINTR) continue;
      if (n === -native.EAGAIN) break;
      if (n <= 0) return finish(); // the client is gone
      if (n < b.length) queue[0] = b.subarray(n); else queue.shift();
    }
    if (queue.length && !writing) { writing = true; os.setWriteHandler(c, flush); }
    else if (!queue.length && writing) { writing = false; os.setWriteHandler(c, null); }
    if (!queue.length && closing) finish();
  };
  const conn = {
    onData: null,
    write(bytes) {
      if (closing || closed) return false;
      queue.push(bytes.slice());
      flush();
      return !closed;
    },
    close() {
      if (closing || closed) return;
      closing = true;
      os.setReadHandler(c, null);
      drainTimer = os.setTimeout(finish, DRAIN_MS);
      flush();
    },
  };
  const read = () => {
    const buf = new ArrayBuffer(65536);
    const n = os.read(c, buf, 0, buf.byteLength);
    if (n === -native.EAGAIN || n === -native.EINTR) return;
    if (conn.onData) conn.onData(n > 0 ? new Uint8Array(buf, 0, n) : null);
    else if (n <= 0) conn.close();
  };
  return { conn, startReading: () => { if (!closing && !closed) os.setReadHandler(c, read); } };
}

function listen(host, port, onConnection) {
  const fd = native.listen(host, port);
  os.setReadHandler(fd, () => {
    const c = native.accept(fd);
    if (c < 0) return;
    const { conn, startReading } = connection(c);
    onConnection(conn);
    startReading();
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
