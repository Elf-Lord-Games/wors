// Byte helpers shared by the network stack. Plain JavaScript: no engine or
// Node API, so the same modules run in the kernel's QuickJS and under Node.

export const u16 = (b, o) => (b[o] << 8) | b[o + 1];
export const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

export function put16(b, o, v) {
  b[o] = (v >>> 8) & 0xff;
  b[o + 1] = v & 0xff;
}

export function put32(b, o, v) {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

/** The ones' complement sum of RFC 1071, folded to 16 bits, before inversion. */
export function sum(bytes, start = 0, end = bytes.length, initial = 0) {
  let s = initial;
  let i = start;
  for (; i + 1 < end; i += 2) s += (bytes[i] << 8) | bytes[i + 1];
  if (i < end) s += bytes[i] << 8;
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return s;
}

export const checksum = (bytes, start, end, initial) => ~sum(bytes, start, end, initial) & 0xffff;

/** The ones' complement sum of the TCP and UDP pseudo-header. */
export function pseudoSum(src, dst, protocol, length) {
  return sum(new Uint8Array([
    src >>> 24, (src >>> 16) & 0xff, (src >>> 8) & 0xff, src & 0xff,
    dst >>> 24, (dst >>> 16) & 0xff, (dst >>> 8) & 0xff, dst & 0xff,
    0, protocol, length >>> 8, length & 0xff,
  ]));
}

/** An IPv4 address is a 32-bit unsigned number inside the stack. */
export function parseIp(text) {
  const parts = String(text).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

export const formatIp = (n) => `${n >>> 24}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;

export const formatMac = (mac) => Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join(':');

export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function concat(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** HTTP headers and DHCP names are ASCII. Anything else becomes '?'. */
export function ascii(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out[i] = c < 0x80 ? c : 0x3f;
  }
  return out;
}

export function fromAscii(bytes, start = 0, end = bytes.length) {
  let s = '';
  for (let i = start; i < end; i += 4096) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(end, i + 4096)));
  }
  return s;
}

/** A network error carries an HTTP status, the way every WOrS error does. */
export const netError = (status, message) => Object.assign(new Error(message), { status });
