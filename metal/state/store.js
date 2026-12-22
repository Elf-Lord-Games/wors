// The host's state folder on a raw disk, in JavaScript. Native code only moves
// sectors; the kernel's disk link is (README.md has the contract):
//   disk.sectors              how many 512-byte sectors the disk has
//   disk.read(sector, count)  a Uint8Array of count sectors, count at most 128
//   disk.write(sector, bytes) bytes a whole number of sectors, at most 128
//   disk.flush()              returns once every earlier write is durable
// and throws {status, message} when it fails.
//
// openStore(disk) returns the platform.files hooks of docs/host-hooks.md, for
// paths inside the store. Every change is copy-on-write: the new data and a new
// index go to free blocks, a flush, then the header naming them goes to the
// older of two header slots, and another flush. After a power cut the store is
// as it was before the change or after it, never in between.

const SECTOR = 512;
const BLOCK = 4096;
const PER_BLOCK = BLOCK / SECTOR;
const MAX_BLOCKS_PER_CALL = 128 / PER_BLOCK;
const MAGIC = [0x53524f57, 0x45544154]; // 'WORSTATE'
const VERSION = 1;
const HEADER_WORDS = 11;
const FIRST_DATA = 2;

const fail = (status, message) => Object.assign(new Error(message), { status });

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function crc32(bytes, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = 0; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function utf8(text) {
  const raw = unescape(encodeURIComponent(text));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function fromUtf8(bytes) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return decodeURIComponent(escape(raw));
}

/** "/a/./b/../c/" as ['a', 'c']. */
export function splitPath(path) {
  const parts = [];
  for (const part of String(path).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts;
}

// The index, in memory: a folder is {kids: Map}, a file is {size, extents: [[start, count]]}.
const toJson = (node) => (node.kids ? { d: Object.fromEntries([...node.kids].map(([k, v]) => [k, toJson(v)])) } : { s: node.size, e: node.extents });
const fromJson = (j) => (j.d ? { kids: new Map(Object.entries(j.d).map(([k, v]) => [k, fromJson(v)])) } : { size: j.s, extents: j.e });

function extentsOf(node, out = []) {
  if (node.kids) for (const kid of node.kids.values()) extentsOf(kid, out);
  else out.push(...node.extents);
  return out;
}

export function openStore(disk, { log = () => {} } = {}) {
  const total = Math.floor(disk.sectors / PER_BLOCK);
  if (total < FIRST_DATA + 2) throw fail(507, 'the state disk is too small');

  const readBlocks = (start, count) => {
    const out = new Uint8Array(count * BLOCK);
    for (let done = 0; done < count; done += MAX_BLOCKS_PER_CALL) {
      const n = Math.min(MAX_BLOCKS_PER_CALL, count - done);
      out.set(disk.read((start + done) * PER_BLOCK, n * PER_BLOCK), done * BLOCK);
    }
    return out;
  };
  const writeBlocks = (start, bytes) => {
    const count = Math.ceil(bytes.length / BLOCK);
    for (let done = 0; done < count; done += MAX_BLOCKS_PER_CALL) {
      const n = Math.min(MAX_BLOCKS_PER_CALL, count - done);
      const chunk = new Uint8Array(n * BLOCK);
      chunk.set(bytes.subarray(done * BLOCK, (done + n) * BLOCK));
      disk.write((start + done) * PER_BLOCK, chunk);
    }
  };

  // ------------------------------------------------------------ mount
  let root;
  let generation;
  let indexExtent;
  let used;

  function readHeader(slot) {
    const words = new Uint32Array(readBlocks(slot, 1).buffer, 0, HEADER_WORDS);
    if (words[0] !== MAGIC[0] || words[1] !== MAGIC[1] || words[2] !== VERSION) return null;
    if (crc32(new Uint8Array(words.buffer), (HEADER_WORDS - 1) * 4) !== words[HEADER_WORDS - 1]) return null;
    const [, , , lo, hi, start, count, bytes, crc] = words;
    if (start < FIRST_DATA || count < 1 || start + count > total || bytes > count * BLOCK) return null;
    const index = readBlocks(start, count);
    if (crc32(index, bytes) !== crc) return null;
    try {
      return { generation: hi * 2 ** 32 + lo, extent: [start, count], root: fromJson(JSON.parse(fromUtf8(index.subarray(0, bytes)))) };
    } catch {
      return null;
    }
  }

  function markAll() {
    used = new Uint8Array(total);
    used[0] = used[1] = 1;
    for (const [start, count] of [indexExtent, ...extentsOf(root)]) {
      if (start < FIRST_DATA || start + count > total) throw fail(500, 'the state disk is damaged');
      used.fill(1, start, start + count);
    }
  }

  // ------------------------------------------------------- allocation
  let cursor = FIRST_DATA;

  /** Free blocks for count, as few extents as it can; marks them used. */
  function allocate(count, contiguous = false) {
    const got = [];
    let need = count;
    for (let scanned = 0, i = cursor; need > 0 && scanned < total; ) {
      if (i >= total) i = FIRST_DATA;
      if (used[i]) {
        i++;
        scanned++;
        continue;
      }
      let end = i;
      while (end < total && !used[end] && end - i < need) end++;
      if (!contiguous || end - i === need) {
        got.push([i, end - i]);
        need -= end - i;
      }
      scanned += end - i;
      i = end;
    }
    if (need > 0) throw fail(507, 'the state disk is full');
    for (const [start, n] of got) used.fill(1, start, start + n);
    const [lastStart, lastCount] = got.length ? got[got.length - 1] : [cursor, 0];
    cursor = lastStart + lastCount;
    return got;
  }

  // ----------------------------------------------------------- commit
  let pending = []; // extents allocated by the change being made
  let freeing = []; // extents the change makes unused, freed once it is durable

  function writeHeader(slot, gen, extent, bytes, crc) {
    const block = new Uint8Array(BLOCK);
    const words = new Uint32Array(block.buffer, 0, HEADER_WORDS);
    words.set([MAGIC[0], MAGIC[1], VERSION, gen % 2 ** 32, Math.floor(gen / 2 ** 32), extent[0], extent[1], bytes, crc]);
    words[HEADER_WORDS - 1] = crc32(block, (HEADER_WORDS - 1) * 4);
    writeBlocks(slot, block);
  }

  function commit() {
    const index = utf8(JSON.stringify(toJson(root)));
    const count = Math.max(1, Math.ceil(index.length / BLOCK));
    const [extent] = allocate(count, true);
    pending.push(extent);
    writeBlocks(extent[0], index);
    disk.flush();
    try {
      writeHeader((generation + 1) % 2, generation + 1, extent, index.length, crc32(index));
      disk.flush();
    } catch (e) {
      // The header may or may not have landed, so no block is safe to reuse.
      broken = fail(500, `the state disk failed: ${e && e.message}`);
      throw broken;
    }
    generation += 1;
    for (const [start, n] of [indexExtent, ...freeing]) used.fill(0, start, start + n);
    indexExtent = extent;
    pending = [];
    freeing = [];
  }

  let committed;
  let broken = null;
  /** Makes a change to the tree, durably, or undoes it and rethrows. */
  function change(fn) {
    if (broken) throw broken;
    try {
      if (fn() === false) return;
      commit();
      committed = JSON.stringify(toJson(root));
    } catch (e) {
      if (broken) throw broken;
      root = fromJson(JSON.parse(committed));
      for (const [start, n] of pending) used.fill(0, start, start + n);
      pending = [];
      freeing = [];
      throw e;
    }
  }

  const headers = [readHeader(0), readHeader(1)].filter(Boolean).sort((a, b) => b.generation - a.generation);
  if (headers.length) {
    ({ root, generation } = headers[0]);
    indexExtent = headers[0].extent;
    markAll();
  } else {
    // Format only a blank disk or one of our own, so that handing the store
    // the wrong disk (the boot disk, a newer store) can't wipe it.
    for (const slot of [0, 1]) {
      const bytes = readBlocks(slot, 1);
      const words = new Uint32Array(bytes.buffer, 0, 3);
      const ours = words[0] === MAGIC[0] && words[1] === MAGIC[1] && words[2] === VERSION;
      if (!ours && bytes.some((b) => b !== 0)) throw fail(409, 'the state disk holds something else, so it won\'t be formatted');
    }
    log('wors-state: no store on this disk; making an empty one');
    root = { kids: new Map() };
    generation = 0;
    indexExtent = [FIRST_DATA, 1];
    used = new Uint8Array(total);
    used.fill(1, 0, FIRST_DATA + 1);
    writeBlocks(1, new Uint8Array(BLOCK)); // a stale slot from an older store must not win
    const index = utf8(JSON.stringify(toJson(root)));
    writeBlocks(FIRST_DATA, index);
    disk.flush();
    writeHeader(0, 0, indexExtent, index.length, crc32(index));
    disk.flush();
  }
  committed = JSON.stringify(toJson(root));

  // ------------------------------------------------------------ files
  const find = (parts) => {
    let node = root;
    for (const part of parts) {
      node = node.kids?.get(part);
      if (!node) return null;
    }
    return node;
  };
  const parentOf = (parts) => {
    if (!parts.length) throw fail(403, 'the store itself can\'t be replaced');
    const dir = find(parts.slice(0, -1));
    if (!dir) throw fail(404, `no folder /${parts.slice(0, -1).join('/')}`);
    if (!dir.kids) throw fail(409, `/${parts.slice(0, -1).join('/')} is a file`);
    return dir;
  };

  const files = {
    stat(path) {
      const node = find(splitPath(path));
      return node ? { type: node.kids ? 'dir' : 'file', size: node.kids ? 0 : node.size } : null;
    },
    realpath(path) {
      const parts = splitPath(path);
      return find(parts) ? '/' + parts.join('/') : null;
    },
    readFile(path) {
      const node = find(splitPath(path));
      if (!node || node.kids) return null;
      const out = new Uint8Array(node.size);
      let at = 0;
      for (const [start, count] of node.extents) {
        const bytes = readBlocks(start, count);
        out.set(bytes.subarray(0, Math.min(bytes.length, node.size - at)), at);
        at += bytes.length;
      }
      return out;
    },
    list(path) {
      const node = find(splitPath(path));
      return node?.kids ? [...node.kids.keys()] : null;
    },
    writeFile(path, bytes) {
      const parts = splitPath(path);
      change(() => {
        const dir = parentOf(parts);
        const name = parts[parts.length - 1];
        const old = dir.kids.get(name);
        if (old?.kids) throw fail(409, `/${parts.join('/')} is a folder`);
        const extents = bytes.length ? allocate(Math.ceil(bytes.length / BLOCK)) : [];
        pending.push(...extents);
        let at = 0;
        for (const [start, count] of extents) {
          writeBlocks(start, bytes.subarray(at, at + count * BLOCK));
          at += count * BLOCK;
        }
        if (old) freeing.push(...old.extents);
        dir.kids.set(name, { size: bytes.length, extents });
      });
    },
    mkdir(path) {
      const parts = splitPath(path);
      change(() => {
        let node = root;
        let made = false;
        for (const part of parts) {
          let next = node.kids.get(part);
          if (!next) {
            next = { kids: new Map() };
            node.kids.set(part, next);
            made = true;
          }
          if (!next.kids) throw fail(409, `/${parts.join('/')}: a file is in the way`);
          node = next;
        }
        return made;
      });
    },
    remove(path) {
      const parts = splitPath(path);
      change(() => {
        if (!parts.length) {
          if (!root.kids.size) return false;
          freeing.push(...extentsOf(root));
          root = { kids: new Map() };
          return true;
        }
        const dir = find(parts.slice(0, -1));
        const node = dir?.kids?.get(parts[parts.length - 1]);
        if (!node) return false;
        freeing.push(...extentsOf(node));
        dir.kids.delete(parts[parts.length - 1]);
        return true;
      });
    },
    rename(from, to) {
      const a = splitPath(from);
      const b = splitPath(to);
      change(() => {
        const node = find(a);
        if (!node || !a.length) throw fail(404, `no /${a.join('/')}`);
        if (a.join('/') === b.join('/')) return false;
        if (b.length > a.length && a.every((p, i) => p === b[i])) throw fail(400, 'a folder can\'t move into itself');
        const dir = parentOf(b);
        const name = b[b.length - 1];
        const old = dir.kids.get(name);
        if (old && Boolean(old.kids) !== Boolean(node.kids)) throw fail(409, `/${b.join('/')} is a ${old.kids ? 'folder' : 'file'}`);
        if (old?.kids?.size) throw fail(409, `/${b.join('/')} is a folder with things in it`);
        if (old) freeing.push(...extentsOf(old));
        find(a.slice(0, -1)).kids.delete(a[a.length - 1]);
        dir.kids.set(name, node);
      });
    },
  };

  /** Blocks in use and in all, for the curious. */
  const usage = () => ({ blockSize: BLOCK, blocks: total, used: used.reduce((n, u) => n + u, 0), generation });
  return { files, usage };
}
