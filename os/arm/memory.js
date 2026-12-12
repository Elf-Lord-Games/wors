export const PAGE = 4096;
export const align = n => Math.ceil(n / PAGE) * PAGE;
export class MemoryFault extends Error {
  constructor(address) { super(`ARM memory fault at 0x${(address >>> 0).toString(16)}`); this.errno = 14; }
}

// Sparse 32-bit address space. No guest address is ever a browser pointer.
export class Memory {
  constructor(limit = 128 * 1024 * 1024) { this.pages = new Map(); this.limit = limit; }
  map(address, length, flags = 3, merge = false) {
    if (!Number.isSafeInteger(address) || !Number.isSafeInteger(length) || address < 0 || length < 0 || address + length > 0x100000000) throw new MemoryFault(address);
    const start = Math.floor(address / PAGE) * PAGE, end = align(address + length);
    let needed = 0;
    for (let p = start; p < end; p += PAGE) if (!this.pages.has(p)) needed++;
    if ((this.pages.size + needed) * PAGE > this.limit) throw Object.assign(new Error('ARM memory limit exceeded'), { errno: 12 });
    for (let p = start; p < end; p += PAGE) {
      const old = this.pages.get(p);
      if (!old) this.pages.set(p, { bytes: new Uint8Array(PAGE), arm: [], thumb: [], invalid: false, flags });
      else { old.flags = merge ? old.flags | flags : flags; this.invalidate(old); }
    }
    return address;
  }
  unmap(address, length) {
    for (let p = address; p < align(address + length); p += PAGE) {
      const old = this.pages.get(p); if (old) old.invalid = true;
      this.pages.delete(p);
    }
  }
  page(address, permission = 1) {
    const p = this.pages.get(Math.floor((address >>> 0) / PAGE) * PAGE);
    if (!p || !(p.flags & permission)) throw new MemoryFault(address);
    return p;
  }
  invalidate(page) {
    page.invalid = true;
    // Existing instructions retain the invalidated object; the new page has
    // empty decode caches and the same underlying bytes.
    for (const [key, p] of this.pages) if (p === page) {
      this.pages.set(key, { ...page, arm: [], thumb: [], invalid: false }); break;
    }
  }
  loadU8(a) { return this.page(a).bytes[a & (PAGE - 1)]; }
  load8(a) { return this.loadU8(a) << 24 >> 24; }
  loadU16(a) { return this.loadU8(a) | this.loadU8(a + 1) << 8; }
  load16(a) { return this.loadU16(a) << 16 >> 16; }
  load32(a) {
    const b = a & ~3, shift = (a & 3) * 8;
    const n = this.loadU8(b) | this.loadU8(b + 1) << 8 | this.loadU8(b + 2) << 16 | this.loadU8(b + 3) << 24;
    return n >>> shift | n << (32 - shift);
  }
  store8(a, value) {
    const p = this.page(a, 2);
    p.bytes[a & (PAGE - 1)] = value;
    if (p.arm.length || p.thumb.length) this.invalidate(p);
  }
  store16(a, v) { a &= ~1; this.store8(a, v); this.store8(a + 1, v >>> 8); }
  store32(a, v) { a &= ~3; for (let i = 0; i < 4; i++) this.store8(a + i, v >>> (8 * i)); }
  write(address, bytes, force = false) {
    for (let i = 0; i < bytes.length;) {
      const a = address + i, p = this.pages.get(Math.floor(a / PAGE) * PAGE);
      if (!p || !force && !(p.flags & 2)) throw new MemoryFault(a);
      const n = Math.min(PAGE - a % PAGE, bytes.length - i);
      p.bytes.set(bytes.subarray(i, i + n), a % PAGE);
      if (p.arm.length || p.thumb.length) this.invalidate(p);
      i += n;
    }
  }
  read(address, size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 * 1024 || address + size > 0x100000000) throw new MemoryFault(address);
    const out = new Uint8Array(size);
    for (let i = 0; i < size;) {
      const a = address + i, p = this.page(a), n = Math.min(PAGE - a % PAGE, size - i);
      out.set(p.bytes.subarray(a % PAGE, a % PAGE + n), i); i += n;
    }
    return out;
  }
  string(address) {
    const bytes = [];
    for (let i = 0; i < 4096; i++) { const c = this.loadU8(address + i); if (!c) return new TextDecoder().decode(new Uint8Array(bytes)); bytes.push(c); }
    throw Object.assign(new Error('ARM pathname is too long'), { errno: 36 });
  }
  wait() {} wait32() {} waitMul() {} waitMulti32() {} waitPrefetch() {} waitPrefetch32() {} waitSeq32() {}
}
