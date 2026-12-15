// Bytes and text, in plain JavaScript: UTF-8, SHA-256, CRC-32, gunzip, tar.
// Nothing here depends on the engine it runs on (QuickJS, Node, a browser).

export function utf8(str) {
  const bin = unescape(encodeURIComponent(str));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** UTF-8 to a string, or null if it isn't valid UTF-8. */
export function fromUtf8(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  try {
    return decodeURIComponent(escape(bin));
  } catch {
    return null;
  }
}

export function byteLength(str) {
  return unescape(encodeURIComponent(str)).length;
}

export function concat(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// ---------------------------------------------------------------- SHA-256

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of a string (as UTF-8) or bytes, as 64 hex digits. */
export function sha256(input) {
  const msg = typeof input === 'string' ? utf8(input) : input;
  const len = msg.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const bits = len * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15];
      const b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

// ----------------------------------------------------------------- CRC-32

let crcTable;
export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- inflate

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
  4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function huffman(lengths) {
  const counts = new Uint16Array(16);
  for (const l of lengths) counts[l]++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
  const symbols = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
  return { counts, symbols };
}

/** Raw DEFLATE (RFC 1951) from src starting at offset; returns {data, end}. */
export function inflate(src, offset = 0, maxOut = 1 << 30) {
  let pos = offset;
  let bitbuf = 0;
  let bitcnt = 0;
  let out = new Uint8Array(Math.max(1024, (src.length - offset) * 4));
  let n = 0;

  const need = (len) => {
    if (n + len <= out.length) return;
    if (n + len > maxOut) throw new Error('the archive is unreasonably large');
    let size = out.length * 2;
    while (size < n + len) size *= 2;
    const bigger = new Uint8Array(Math.min(size, maxOut));
    bigger.set(out.subarray(0, n));
    out = bigger;
  };
  const bits = (count) => {
    while (bitcnt < count) {
      if (pos >= src.length) throw new Error('the archive ends too soon');
      bitbuf |= src[pos++] << bitcnt;
      bitcnt += 8;
    }
    const v = bitbuf & ((1 << count) - 1);
    bitbuf >>>= count;
    bitcnt -= count;
    return v;
  };
  const decode = (h) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len];
      if (code - first < count) return h.symbols[index + code - first];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('the archive is corrupt (bad Huffman code)');
  };

  let fixed;
  for (;;) {
    const last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitbuf = 0;
      bitcnt = 0;
      if (pos + 4 > src.length) throw new Error('the archive ends too soon');
      const len = src[pos] | (src[pos + 1] << 8);
      const nlen = src[pos + 2] | (src[pos + 3] << 8);
      if ((len ^ 0xffff) !== nlen) throw new Error('the archive is corrupt (stored block)');
      pos += 4;
      if (pos + len > src.length) throw new Error('the archive ends too soon');
      need(len);
      out.set(src.subarray(pos, pos + len), n);
      n += len;
      pos += len;
    } else if (type === 1 || type === 2) {
      let lit;
      let dist;
      if (type === 1) {
        if (!fixed) {
          const l = new Uint8Array(288);
          l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
          fixed = { lit: huffman(l), dist: huffman(new Uint8Array(30).fill(5)) };
        }
        ({ lit, dist } = fixed);
      } else {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[CLORDER[i]] = bits(3);
        const clh = huffman(cl);
        const lengths = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist;) {
          const sym = decode(clh);
          if (sym < 16) {
            lengths[i++] = sym;
          } else {
            let rep;
            let val = 0;
            if (sym === 16) {
              if (i === 0) throw new Error('the archive is corrupt (repeat with nothing before)');
              val = lengths[i - 1];
              rep = 3 + bits(2);
            } else if (sym === 17) {
              rep = 3 + bits(3);
            } else {
              rep = 11 + bits(7);
            }
            if (i + rep > hlit + hdist) throw new Error('the archive is corrupt (too many lengths)');
            while (rep--) lengths[i++] = val;
          }
        }
        lit = huffman(lengths.subarray(0, hlit));
        dist = huffman(lengths.subarray(hlit));
      }
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) {
          need(1);
          out[n++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const li = sym - 257;
          if (li >= 29) throw new Error('the archive is corrupt (bad length)');
          const len = LBASE[li] + bits(LEXT[li]);
          const di = decode(dist);
          if (di >= 30) throw new Error('the archive is corrupt (bad distance)');
          const d = DBASE[di] + bits(DEXT[di]);
          if (d > n) throw new Error('the archive is corrupt (distance too far back)');
          need(len);
          for (let i = 0; i < len; i++, n++) out[n] = out[n - d];
        }
      }
    } else {
      throw new Error('the archive is corrupt (bad block type)');
    }
    if (last) break;
  }
  return { data: out.subarray(0, n), end: pos };
}

/** A .gz file's contents (its first member), with the CRC checked. */
export function gunzip(src, maxOut) {
  if (src.length < 18 || src[0] !== 0x1f || src[1] !== 0x8b || src[2] !== 8) throw new Error("that isn't a gzip file");
  const flags = src[3];
  let pos = 10;
  if (flags & 4) pos += 2 + (src[pos] | (src[pos + 1] << 8));
  if (flags & 8) while (src[pos++] !== 0);
  if (flags & 16) while (src[pos++] !== 0);
  if (flags & 2) pos += 2;
  const { data, end } = inflate(src, pos, maxOut);
  const crc = (src[end] | (src[end + 1] << 8) | (src[end + 2] << 16) | (src[end + 3] << 24)) >>> 0;
  if (crc !== crc32(data)) throw new Error('the archive is corrupt (CRC mismatch)');
  return data;
}

/** A .gz of these bytes, without compression (stored blocks): small code, valid gzip. */
export function gzipStored(data) {
  const blocks = [];
  for (let off = 0; off < data.length || off === 0; off += 65535) {
    const chunk = data.subarray(off, off + 65535);
    const last = off + 65535 >= data.length;
    blocks.push(new Uint8Array([last ? 1 : 0, chunk.length & 0xff, chunk.length >> 8, ~chunk.length & 0xff, (~chunk.length >> 8) & 0xff]), chunk);
    if (last) break;
  }
  const crc = crc32(data);
  const size = data.length >>> 0;
  return concat([
    new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]),
    ...blocks,
    new Uint8Array([crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, crc >>> 24, size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, size >>> 24]),
  ]);
}

// -------------------------------------------------------------------- tar

const field = (b, off, len) => {
  let end = off;
  while (end < off + len && b[end] !== 0) end++;
  return fromUtf8(b.subarray(off, end)) ?? '';
};

/**
 * The entries of a tar archive: [{path, type: 'file' | 'dir', data}]. Links,
 * devices and the rest are left out. Understands ustar, pax (`path=`) and GNU
 * long names, which is what `git archive` and GitHub's tarballs use.
 */
export function untar(b) {
  const out = [];
  let pos = 0;
  let longName = null;
  while (pos + 512 <= b.length) {
    const header = b.subarray(pos, pos + 512);
    if (header.every((x) => x === 0)) break;
    let size = parseInt(field(header, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('the archive is corrupt (bad size)');
    const type = String.fromCharCode(header[156] || 48);
    const data = b.subarray(pos + 512, pos + 512 + size);
    if (data.length < size) throw new Error('the archive ends too soon');
    pos += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const text = fromUtf8(data) ?? '';
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text);
      if (m) longName = m[1];
      continue;
    }
    if (type === 'L') {
      longName = fromUtf8(data)?.replace(/\0+$/, '') ?? null;
      continue;
    }
    if (type === 'g') continue;
    let path = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    if (prefix && fromUtf8(header.subarray(257, 262)) === 'ustar') path = `${prefix}/${path}`;
    if (longName !== null) {
      path = longName;
      longName = null;
    }
    if (type === '0' || type === '7') out.push({ path, type: 'file', data });
    else if (type === '5') out.push({ path, type: 'dir', data: null });
  }
  return out;
}

/** A tar archive of [{path, data}] (files only), for the fake machine's releases. */
export function tar(files) {
  const parts = [];
  for (const { path, data } of files) {
    const h = new Uint8Array(512);
    h.set(utf8(path).subarray(0, 100), 0);
    h.set(utf8('0000644\0'), 100);
    h.set(utf8('0000000\0'), 108);
    h.set(utf8('0000000\0'), 116);
    h.set(utf8(data.length.toString(8).padStart(11, '0') + '\0'), 124);
    h.set(utf8('00000000000\0'), 136);
    h[156] = 48;
    h.set(utf8('ustar\0'), 257);
    h.set(utf8('00'), 263);
    h.fill(32, 148, 156);
    let sum = 0;
    for (const x of h) sum += x;
    h.set(utf8(sum.toString(8).padStart(6, '0') + '\0 '), 148);
    parts.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  return concat(parts);
}
