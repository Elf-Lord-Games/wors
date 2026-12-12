import { align, PAGE } from './memory.js';

const error = (errno, message) => Object.assign(new Error(message || `errno ${errno}`), { errno });
const normalize = (path, cwd) => {
  const out = [];
  for (const s of (path.startsWith('/') ? path : cwd + '/' + path).split('/')) {
    if (s === '..') out.pop(); else if (s && s !== '.') out.push(s);
  }
  return '/' + out.join('/');
};

// A deliberately bounded Linux user ABI, rather than a second Linux kernel.
// Unsupported services return -ENOSYS so applications can detect them.
export class Linux {
  constructor(image, { fs, cwd = '/home/user', stdin = '', stdout = () => {}, stderr = () => {}, pid = 42, path = '/bin/program', signal } = {}) {
    this.memory = image.memory; this.fs = fs; this.cwd = cwd; this.pid = pid; this.path = path; this.signal = signal;
    this.initialBrk = this.brk = image.brk; this.mapTop = 0x40000000; this.tls = 0;
    this.exited = false; this.exitCode = 0; this.unsupported = new Set();
    this.outputBytes = 0; this.stdout = stdout; this.stderr = stderr;
    this.fds = new Map([[0, { kind: 'stdin', bytes: typeof stdin === 'string' ? new TextEncoder().encode(stdin) : stdin, pos: 0, flags: 0 }],
      [1, { kind: 'stdout', flags: 1 }], [2, { kind: 'stderr', flags: 1 }]]);
  }
  fd(n) { if (!this.fds.has(n)) throw error(9); return this.fds.get(n); }
  allocate(fd, min = 3) { let n = min; while (this.fds.has(n)) n++; if (n >= 1024) throw error(24); this.fds.set(n, fd); return n; }
  pathname(ptr, dir = -100) {
    const s = this.memory.string(ptr);
    if (!s) throw error(2);
    const cwd = s.startsWith('/') || dir === -100 ? this.cwd : this.fd(dir).path;
    return normalize(s, cwd);
  }
  async stat(path) {
    if (path === '/dev/null') return { type: 'device', size: 0 };
    const st = await this.fs.stat(path); if (!st) throw error(2); return st;
  }
  async open(path, flags) {
    if (path === '/dev/null') return this.allocate({ kind: 'null', flags, path, pos: 0 });
    let st = await this.fs.stat(path);
    if (!st && !(flags & 64)) throw error(2);
    if (st && flags & 64 && flags & 128) throw error(17);
    if (!st) { await this.fs.write(path, new Uint8Array()); st = { type: 'file', size: 0 }; }
    if (st.type === 'dir') { if (flags & 3) throw error(21); return this.allocate({ kind: 'dir', path, flags, pos: 0 }); }
    if (flags & 65536) throw error(20);
    const bytes = flags & 512 && flags & 3 ? new Uint8Array() : new Uint8Array(await (await this.fs.readBlob(path)).arrayBuffer());
    if (flags & 512 && flags & 3) await this.fs.write(path, bytes);
    return this.allocate({ kind: 'file', path, bytes, flags, pos: flags & 1024 ? bytes.length : 0 });
  }
  async read(fdno, address, count) {
    const fd = this.fd(fdno);
    if (count > 16 * 1024 * 1024) throw error(22);
    if (fd.kind === 'null') return 0;
    if (!fd.bytes || (fd.flags & 3) === 1) throw error(fd.kind === 'dir' ? 21 : 9);
    const bytes = fd.bytes.subarray(fd.pos, fd.pos + count);
    this.memory.write(address, bytes); fd.pos += bytes.length; return bytes.length;
  }
  async write(fdno, address, count) {
    const fd = this.fd(fdno), bytes = this.memory.read(address, count);
    if (fd.kind === 'null') return count;
    if (fd.kind === 'stdout' || fd.kind === 'stderr') {
      this.outputBytes += count; if (this.outputBytes > 4 * 1024 * 1024) throw error(27, 'ARM output exceeds 4 MiB');
      (fd.kind === 'stdout' ? this.stdout : this.stderr)(bytes); return count;
    }
    if (fd.kind !== 'file' || !(fd.flags & 3)) throw error(9);
    if (fd.flags & 1024) fd.pos = fd.bytes.length;
    if (fd.pos + count > 16 * 1024 * 1024) throw error(27);
    const data = new Uint8Array(Math.max(fd.pos + count, fd.bytes.length)); data.set(fd.bytes); data.set(bytes, fd.pos);
    await this.fs.write(fd.path, data); fd.bytes = data; fd.pos += count; return count;
  }
  async writeStat(address, st, wide = true) {
    const b = new Uint8Array(wide ? 104 : 64), d = new DataView(b.buffer);
    const mode = st.type === 'dir' ? 0o40755 : st.type === 'device' ? 0o20666 : 0o100755;
    const size = st.size || 0, time = Math.floor((Date.parse(st.mtime) || Date.now()) / 1000);
    const u32 = (o, n) => d.setUint32(o, n, true);
    if (wide) {
      u32(0, 1); u32(12, 1); u32(16, mode); u32(20, 1); u32(24, 1000); u32(28, 1000);
      u32(48, size); u32(56, PAGE); u32(64, Math.ceil(size / 512));
      u32(72, time); u32(80, time); u32(88, time); u32(96, 1);
    } else {
      u32(0, 1); u32(4, 1); d.setUint16(8, mode, true); d.setUint16(10, 1, true);
      d.setUint16(12, 1000, true); d.setUint16(14, 1000, true); u32(20, size); u32(24, PAGE); u32(28, Math.ceil(size / 512));
      u32(32, time); u32(40, time); u32(48, time);
    }
    this.memory.write(address, b); return 0;
  }
  async fstat(fdno, address, wide) {
    const fd = this.fd(fdno);
    const st = fd.kind === 'file' || fd.kind === 'dir' ? await this.stat(fd.path) : { type: 'device', size: 0 };
    return this.writeStat(address, st, wide);
  }
  async syscall(number, registers) {
    const a = Array.from(registers.slice(0, 7), x => x >>> 0), m = this.memory;
    const signed = n => n | 0;
    try {
      switch (number) {
        case 1: case 248: this.exited = true; this.exitCode = a[0] & 255; return 0;
        case 3: return await this.read(a[0], a[1], a[2]);
        case 4: return await this.write(a[0], a[1], a[2]);
        case 5: return await this.open(this.pathname(a[0]), a[1]);
        case 8: return await this.open(this.pathname(a[0]), 64 | 512 | 1);
        case 6: this.fd(a[0]); this.fds.delete(a[0]); return 0;
        case 10: case 40: {
          const path = this.pathname(a[0]), st = await this.stat(path);
          if (number === 10 && st.type === 'dir') throw error(21);
          if (number === 40 && st.type !== 'dir') throw error(20);
          await this.fs.rm(path); return 0;
        }
        case 12: { const path = this.pathname(a[0]); if ((await this.stat(path)).type !== 'dir') throw error(20); this.cwd = path; return 0; }
        case 19: {
          const fd = this.fd(a[0]); if (fd.kind !== 'file') throw error(29);
          const base = a[2] === 0 ? 0 : a[2] === 1 ? fd.pos : a[2] === 2 ? fd.bytes.length : -1;
          if (base < 0 || base + signed(a[1]) < 0) throw error(22);
          return fd.pos = base + signed(a[1]);
        }
        case 20: case 224: case 256: return this.pid;
        case 24: case 47: case 49: case 50: case 199: case 200: case 201: case 202: return 1000;
        case 33: case 334: await this.stat(this.pathname(a[number === 33 ? 0 : 1], number === 33 ? -100 : signed(a[0]))); return 0;
        case 38: await this.fs.move(this.pathname(a[0]), this.pathname(a[1])); return 0;
        case 39: await this.fs.mkdir(this.pathname(a[0])); return 0;
        case 41: return this.allocate(this.fd(a[0]));
        case 45: {
          if (!a[0]) return this.brk;
          if (a[0] < this.initialBrk || a[0] > 0x30000000) return this.brk;
          try { if (a[0] > this.brk) m.map(align(this.brk), align(a[0]) - align(this.brk), 3); }
          catch { return this.brk; }
          return this.brk = a[0];
        }
        case 54: this.fd(a[0]); throw error(25); // No host terminal ioctls.
        case 55: case 221:
          if (a[1] === 0 || a[1] === 1030) return this.allocate(this.fd(a[0]), a[2]);
          if (a[1] === 3) return this.fd(a[0]).flags;
          if (a[1] === 1 || a[1] === 2) { this.fd(a[0]); return 0; }
          if (a[1] === 4) { this.fd(a[0]).flags = (this.fd(a[0]).flags & 3) | (a[2] & ~3); return 0; }
          throw error(22);
        case 60: { const old = this.umask ?? 0o22; this.umask = a[0] & 0o777; return old; }
        case 63: { const fd = this.fd(a[0]); if (a[1] >= 1024) throw error(9); this.fds.set(a[1], fd); return a[1]; }
        case 64: return 1;
        case 78: { const now = Date.now(); if (a[0]) { m.store32(a[0], Math.floor(now / 1000)); m.store32(a[0] + 4, now % 1000 * 1000); } if (a[1]) m.write(a[1], new Uint8Array(8)); return 0; }
        case 85: case 332: {
          const offset = number === 85 ? 0 : 1, path = this.pathname(a[offset]);
          if (path !== '/proc/self/exe') throw error(22);
          const bytes = new TextEncoder().encode(this.path).subarray(0, a[offset + 2]); m.write(a[offset + 1], bytes); return bytes.length;
        }
        case 91: if (a[0] % PAGE || !a[1]) throw error(22); m.unmap(a[0], a[1]); return 0;
        case 106: case 107: case 195: case 196: return await this.writeStat(a[1], await this.stat(this.pathname(a[0])), number >= 195);
        case 108: case 197: return await this.fstat(a[0], a[1], number === 197);
        case 118: case 148: this.fd(a[0]); return 0;
        case 122: {
          const fields = ['Linux', 'wors', '6.1.0-wors', '#1 QuickJS/WASM ARMv4T user emulator', 'armv4tl', '(none)'];
          const data = new Uint8Array(65 * fields.length);
          fields.forEach((s, i) => data.set(new TextEncoder().encode(s).subarray(0, 64), i * 65)); m.write(a[0], data); return 0;
        }
        case 125: {
          if (a[0] % PAGE) throw error(22);
          for (let p = a[0]; p < align(a[0] + a[1]); p += PAGE) if (!m.pages.has(p)) throw error(12);
          for (let p = a[0]; p < align(a[0] + a[1]); p += PAGE) m.pages.get(p).flags = a[2] & 7;
          return 0;
        }
        case 140: {
          const fd = this.fd(a[0]); if (fd.kind !== 'file') throw error(29);
          if (signed(a[1]) !== (signed(a[2]) < 0 ? -1 : 0)) throw error(75);
          const base = a[4] === 0 ? 0 : a[4] === 1 ? fd.pos : a[4] === 2 ? fd.bytes.length : -1;
          const pos = base + signed(a[2]); if (base < 0 || pos < 0) throw error(22);
          m.store32(a[3], pos); m.store32(a[3] + 4, 0); fd.pos = pos; return 0;
        }
        case 145: case 146: {
          if (a[2] > 1024) throw error(22);
          let count = 0;
          for (let i = 0; i < a[2]; i++) { const addr = m.load32(a[1] + i * 8) >>> 0, len = m.load32(a[1] + i * 8 + 4) >>> 0;
            const n = await (number === 145 ? this.read(a[0], addr, len) : this.write(a[0], addr, len)); count += n; if (n < len) break; }
          return count;
        }
        case 162: {
          const ms = m.load32(a[0]) * 1000 + m.load32(a[0] + 4) / 1e6;
          if (ms < 0 || ms > 1000) throw error(22);
          await new Promise(resolve => setTimeout(resolve, ms)); return 0;
        }
        case 180: { // ARM EABI aligns the 64-bit pread64 offset to r4/r5.
          const fd = this.fd(a[0]);
          if (fd.kind !== 'file') throw error(29);
          if ((fd.flags & 3) === 1) throw error(9);
          if (a[2] > 16 * 1024 * 1024 || signed(a[5]) < 0) throw error(22);
          const offset = a[4] + a[5] * 0x100000000;
          const bytes = fd.bytes.subarray(offset, offset + a[2]);
          m.write(a[1], bytes); return bytes.length;
        }
        case 183: { const bytes = new TextEncoder().encode(this.cwd + '\0'); if (bytes.length > a[1]) throw error(34); m.write(a[0], bytes); return bytes.length; }
        case 191: if (a[0] > 15) throw error(22); m.store32(a[1], a[0] === 3 ? 1024 * 1024 : 0x7fffffff); m.store32(a[1] + 4, 0x7fffffff); return 0;
        case 192: {
          if (!a[1] || a[1] > 64 * 1024 * 1024) throw error(12);
          const size = align(a[1]), fixed = !!(a[3] & 16);
          const addr = fixed ? a[0] : align(this.mapTop);
          if (addr % PAGE || addr < PAGE || addr + size > 0x70000000) throw error(22);
          let bytes;
          if (!(a[3] & 32)) { const fd = this.fd(a[4]); if (!fd.bytes) throw error(19); bytes = fd.bytes.subarray(a[5] * PAGE, a[5] * PAGE + size); }
          if (fixed) m.unmap(addr, size);
          m.map(addr, size, a[2] & 7);
          if (bytes) m.write(addr, bytes, true);
          if (!fixed) this.mapTop = addr + size;
          return addr;
        }
        case 263: { const ms = a[0] === 0 ? Date.now() : performance.now(); m.store32(a[1], Math.floor(ms / 1000)); m.store32(a[1] + 4, Math.floor(ms % 1000 * 1e6)); return 0; }
        case 322: return await this.open(this.pathname(a[1], signed(a[0])), a[2]);
        case 327: if (a[3] & ~0x100) throw error(22); return await this.writeStat(a[2], await this.stat(this.pathname(a[1], signed(a[0]))), true);
        case 384: { if (a[1] > 16 * 1024 * 1024) throw error(22); const b = new Uint8Array(a[1]); for (let i = 0; i < b.length; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536)); m.write(a[0], b); return b.length; }
        case 0x0f0002: return 0; // cacheflush: stores already invalidate the instruction cache.
        case 0x0f0005: this.tls = a[0]; return 0;
        default: this.unsupported.add(number); return -38;
      }
    } catch (e) {
      const errno = e.errno || ({ 400: 22, 403: 13, 404: 2, 409: 39, 507: 28 }[e.status]) || 5;
      return -errno;
    }
  }
}
