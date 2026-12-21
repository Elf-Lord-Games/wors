// node --test metal/state/test/
//
// The state store over a fake disk that can lose power at any write or flush.
// What a flush made durable survives; writes since the last flush survive in
// any subset, in any order, and torn at any sector.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, crc32, splitPath } from '../store.js';
import { createFiles } from '../files.js';

const SECTOR = 512;
const SMALL = 40 * 8; // 40 blocks, so the allocator wraps around and reuses freed blocks
const enc = new TextEncoder();
const dec = new TextDecoder();

/** A small deterministic random source. */
function random(seed) {
  let s = seed >>> 0 || 1;
  return (n) => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s % n;
  };
}

class PowerCut extends Error {}

class FakeDisk {
  constructor(sectors, durable = new Uint8Array(sectors * SECTOR)) {
    this.sectors = sectors;
    this.durable = durable;
    this.current = durable.slice();
    this.pending = [];
    this.budget = Infinity; // writes and flushes left before the power goes
    this.flushes = 0;
    this.failFlush = null;
  }
  spend() {
    if (this.budget-- <= 0) throw new PowerCut('the power went');
  }
  read(sector, count) {
    assert.ok(Number.isInteger(sector) && count >= 1 && count <= 128 && sector + count <= this.sectors, `read ${sector}+${count}`);
    return this.current.slice(sector * SECTOR, (sector + count) * SECTOR);
  }
  write(sector, bytes) {
    assert.ok(bytes instanceof Uint8Array && bytes.length % SECTOR === 0 && bytes.length / SECTOR <= 128, `write of ${bytes.length}`);
    assert.ok(sector + bytes.length / SECTOR <= this.sectors, 'write past the end');
    this.spend();
    this.current.set(bytes, sector * SECTOR);
    this.pending.push([sector, bytes.slice()]);
  }
  flush() {
    this.spend();
    if (this.failFlush && this.failFlush(this.flushes)) throw Object.assign(new Error('the disk stopped answering'), { status: 500 });
    this.flushes++;
    for (const [sector, bytes] of this.pending) this.durable.set(bytes, sector * SECTOR);
    this.pending = [];
  }
  /** The disk as found after the power comes back. */
  afterPowerCut(rand) {
    const disk = this.durable.slice();
    const order = this.pending.map((w, i) => [rand(1000), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => this.pending[i]);
    for (const [sector, bytes] of order) {
      for (let s = 0; s < bytes.length / SECTOR; s++) {
        if (rand(3)) disk.set(bytes.subarray(s * SECTOR, (s + 1) * SECTOR), (sector + s) * SECTOR);
      }
    }
    return new FakeDisk(this.sectors, disk);
  }
}

/** Everything in a store, as {path: text | '/'}. */
function snapshot(files, path = '/', out = {}) {
  for (const name of (files.list(path) || []).sort()) {
    const p = (path === '/' ? '' : path) + '/' + name;
    if (files.stat(p).type === 'dir') {
      out[p] = '/';
      snapshot(files, p, out);
    } else {
      out[p] = dec.decode(files.readFile(p));
    }
  }
  return out;
}

const statusOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.status;
  }
  return 0;
};

describe('the store', () => {
  it('makes an empty store on a blank disk, and finds it again', () => {
    const disk = new FakeDisk(2048);
    const { files } = openStore(disk);
    assert.deepEqual(files.list('/'), []);
    assert.deepEqual(files.stat('/'), { type: 'dir', size: 0 });
    assert.equal(files.realpath('/'), '/');
    assert.deepEqual(openStore(new FakeDisk(2048, disk.durable)).files.list('/'), []);
  });

  it('keeps files and folders across a restart', () => {
    const disk = new FakeDisk(4096);
    const { files } = openStore(disk);
    files.mkdir('/engine/WebKit');
    files.writeFile('/engine/WebKit/Cookies.db', enc.encode('jar'));
    files.writeFile('/current', enc.encode('v1.2.3'));
    files.writeFile('/empty', new Uint8Array(0));
    const again = openStore(new FakeDisk(4096, disk.durable)).files;
    assert.deepEqual(snapshot(again), { '/current': 'v1.2.3', '/empty': '', '/engine': '/', '/engine/WebKit': '/', '/engine/WebKit/Cookies.db': 'jar' });
    assert.deepEqual(again.stat('/engine/WebKit/Cookies.db'), { type: 'file', size: 3 });
    assert.equal(again.realpath('/engine/./WebKit/../WebKit/Cookies.db'), '/engine/WebKit/Cookies.db');
    assert.equal(again.realpath('/nope'), null);
    assert.equal(again.readFile('/engine'), null);
    assert.equal(again.list('/current'), null);
    assert.equal(again.stat('/current/x'), null);
  });

  it('reads and writes files bigger than one disk call, of any length', () => {
    const disk = new FakeDisk(16384);
    const { files } = openStore(disk);
    for (const size of [1, 4095, 4096, 4097, 65536, 65537, 300001]) {
      const data = new Uint8Array(size).map((_, i) => (i * 31 + size) & 255);
      files.writeFile(`/f${size}`, data);
      assert.deepEqual(openStore(new FakeDisk(16384, disk.durable)).files.readFile(`/f${size}`), data, `size ${size}`);
    }
  });

  it('renames and removes, as the hooks describe', () => {
    const { files } = openStore(new FakeDisk(4096));
    files.mkdir('/a/b');
    files.writeFile('/a/b/one', enc.encode('1'));
    files.writeFile('/two', enc.encode('2'));
    files.rename('/a/b/one', '/a/uno');
    files.rename('/two', '/a/uno'); // replaces a file
    files.rename('/a/b', '/c'); // a folder
    files.mkdir('/empty');
    files.rename('/c', '/empty'); // over an empty folder
    assert.deepEqual(snapshot(files), { '/a': '/', '/a/uno': '2', '/empty': '/' });
    files.remove('/a');
    files.remove('/nothing');
    files.mkdir('/empty'); // already there
    assert.deepEqual(snapshot(files), { '/empty': '/' });
    files.remove('/');
    assert.deepEqual(files.list('/'), []);
  });

  it('refuses what it should, with statuses, and changes nothing', () => {
    const { files } = openStore(new FakeDisk(4096));
    files.mkdir('/d/inner');
    files.writeFile('/d/inner/x', enc.encode('x'));
    files.writeFile('/f', enc.encode('f'));
    const before = snapshot(files);
    assert.equal(statusOf(() => files.writeFile('/missing/x', enc.encode('x'))), 404);
    assert.equal(statusOf(() => files.writeFile('/d', enc.encode('x'))), 409);
    assert.equal(statusOf(() => files.writeFile('/f/x', enc.encode('x'))), 409);
    assert.equal(statusOf(() => files.mkdir('/f/x')), 409);
    assert.equal(statusOf(() => files.mkdir('/new/f2/../../f/x')), 409);
    assert.equal(statusOf(() => files.rename('/missing', '/x')), 404);
    assert.equal(statusOf(() => files.rename('/d', '/d/inner/deeper')), 400);
    assert.equal(statusOf(() => files.rename('/f', '/d')), 409);
    assert.equal(statusOf(() => files.rename('/d/inner', '/f')), 409);
    files.mkdir('/full');
    files.writeFile('/full/x', enc.encode('x'));
    assert.equal(statusOf(() => files.rename('/d/inner', '/full')), 409, 'a folder with things in it stays');
    assert.equal(statusOf(() => files.writeFile('/', enc.encode('x'))), 403);
    files.remove('/full');
    assert.deepEqual(snapshot(files), before);
  });

  it('says 507 when full, changes nothing, and reuses what was freed', () => {
    const disk = new FakeDisk(64 * 8); // 64 blocks: 2 headers, the rest for data and the index
    const { files, usage } = openStore(disk);
    const big = new Uint8Array(40 * 4096).fill(1);
    files.writeFile('/a', big);
    const used = usage().used;
    assert.equal(statusOf(() => files.writeFile('/b', big)), 507);
    assert.equal(statusOf(() => files.writeFile('/a', big)), 507, 'replacing needs room for both copies until the switch');
    assert.deepEqual(files.list('/'), ['a']);
    assert.equal(usage().used, used, 'a refused write gives its blocks back');
    files.remove('/a');
    files.writeFile('/b', big);
    assert.equal(usage().used, used);
    const small = new Uint8Array(5 * 4096).fill(2);
    files.writeFile('/c', small);
    files.writeFile('/c', small); // the old copy is freed once the new one is safe
    files.writeFile('/c', small);
    assert.equal(usage().used, used + 5);
    assert.deepEqual(openStore(new FakeDisk(64 * 8, disk.durable)).files.readFile('/b'), big);
  });

  it('never reuses a block the last safe state needs, even if that means 507', () => {
    const disk = new FakeDisk(64 * 8);
    const { files, usage } = openStore(disk);
    files.writeFile('/a', new Uint8Array(29 * 4096).fill(1));
    const free = usage().blocks - usage().used;
    // The new copy fits only if the new index could go where the old copy is.
    assert.equal(statusOf(() => files.writeFile('/a', new Uint8Array(free * 4096).fill(2))), 507);
    files.writeFile('/a', new Uint8Array((free - 1) * 4096).fill(3));
    assert.equal(usage().used, 2 + (free - 1) + 1, 'two headers, the new copy and its index: the old copy is free again');
    assert.deepEqual(openStore(new FakeDisk(64 * 8, disk.durable)).files.readFile('/a'), new Uint8Array((free - 1) * 4096).fill(3));
  });

  it('writes the index and header in that order, with a flush between and after', () => {
    const disk = new FakeDisk(4096);
    const { files, usage } = openStore(disk);
    const flushes = disk.flushes;
    files.writeFile('/x', enc.encode('x'));
    assert.equal(disk.flushes - flushes, 2);
    assert.equal(usage().generation, 1);
    assert.equal(disk.pending.length, 0, 'nothing is left unflushed after a change');
  });

  it('survives losing power at every step of every change', () => {
    const ops = [
      (f) => f.mkdir('/engine/IndexedDB'),
      (f) => f.writeFile('/engine/Cookies', enc.encode('a'.repeat(5000))),
      (f) => f.writeFile('/engine/Cookies', enc.encode('b'.repeat(9000))),
      (f) => f.writeFile('/engine/IndexedDB/db.sqlite', enc.encode('c'.repeat(70000))),
      (f) => f.rename('/engine/Cookies', '/engine/IndexedDB/Cookies'),
      (f) => f.writeFile('/current.tmp', enc.encode('v2')),
      (f) => f.rename('/current.tmp', '/current'),
      (f) => f.remove('/engine/IndexedDB'),
      (f) => f.writeFile('/engine/Cookies', enc.encode('d')),
    ];
    let cases = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const rand = random(seed);
      for (let step = 0; step < ops.length; step++) {
        for (let budget = 0; budget < 12; budget++) {
          // Replay the earlier changes on a fresh disk, then cut the power during this one.
          const disk = new FakeDisk(SMALL);
          const { files } = openStore(disk);
          for (const op of ops.slice(0, step)) op(files);
          const before = snapshot(files);
          disk.budget = budget;
          let finished = true;
          try {
            ops[step](files);
          } catch (e) {
            if (!(e instanceof PowerCut) && !String(e.message).includes('the power went')) throw e;
            finished = false;
          }
          const after = finished ? snapshot(files) : null;
          const found = snapshot(openStore(disk.afterPowerCut(rand)).files);
          if (finished) assert.deepEqual(found, after, `seed ${seed}, step ${step}: a finished change must survive`);
          else {
            const ok = JSON.stringify(found) === JSON.stringify(before) || (() => {
              const done = new FakeDisk(SMALL);
              const f = openStore(done).files;
              for (const op of ops.slice(0, step + 1)) op(f);
              return JSON.stringify(found) === JSON.stringify(snapshot(f));
            })();
            assert.ok(ok, `seed ${seed}, step ${step}, budget ${budget}: found ${Object.keys(found).join(', ')}`);
          }
          cases++;
        }
      }
    }
    assert.ok(cases > 1000);
  });

  it('stops changing anything once the disk fails after the header was sent', () => {
    const disk = new FakeDisk(4096);
    const { files } = openStore(disk);
    files.writeFile('/a', enc.encode('a'));
    const f = disk.flushes;
    disk.failFlush = (n) => n === f + 1; // the second flush: after the header
    assert.equal(statusOf(() => files.writeFile('/a', enc.encode('b'))), 500);
    disk.failFlush = null;
    const flushes = disk.flushes;
    assert.equal(statusOf(() => files.writeFile('/c', enc.encode('c'))), 500, 'still refused after the disk recovers');
    assert.equal(disk.flushes, flushes, 'and nothing was written');
  });

  it('rolls back a change that fails before the switch', () => {
    const disk = new FakeDisk(4096);
    const { files } = openStore(disk);
    files.writeFile('/a', enc.encode('a'));
    disk.failFlush = (n) => n === disk.flushes; // the first flush of the next change: the index
    assert.equal(statusOf(() => files.writeFile('/b', enc.encode('b'))), 500);
    disk.failFlush = null;
    assert.deepEqual(snapshot(files), { '/a': 'a' });
    files.writeFile('/c', enc.encode('c'));
    assert.deepEqual(snapshot(openStore(new FakeDisk(4096, disk.durable)).files), { '/a': 'a', '/c': 'c' });
  });

  it('ignores a damaged header and uses the other one', () => {
    const disk = new FakeDisk(4096);
    const { files } = openStore(disk);
    files.writeFile('/a', enc.encode('1'));
    files.writeFile('/a', enc.encode('2'));
    // Generation 2 sits in slot 0; spoil it, and generation 1 in slot 1 is used.
    disk.durable[20] ^= 0xff;
    assert.deepEqual(snapshot(openStore(new FakeDisk(4096, disk.durable)).files), { '/a': '1' });
  });

  it('won\'t format a disk that holds something else, and doesn\'t touch it', () => {
    const fat = new FakeDisk(4096);
    fat.durable.set([0xeb, 0x58, 0x90, ...enc.encode('MSDOS5.0')], 0);
    const newer = new FakeDisk(4096);
    openStore(newer);
    newer.durable[8] = 2; // a store from a later version, in slot 0
    for (const before of [fat, newer]) {
      const disk = new FakeDisk(4096, before.durable.slice());
      assert.equal(statusOf(() => openStore(disk)), 409);
      assert.deepEqual(disk.current, before.durable);
      assert.equal(disk.pending.length + disk.flushes, 0);
    }
  });

  it('refuses a disk too small to hold anything', () => {
    assert.equal(statusOf(() => openStore(new FakeDisk(24))), 507);
  });
});

describe('the helpers', () => {
  it('crc32 is the usual one', () => {
    assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  });
  it('splitPath resolves . and ..', () => {
    assert.deepEqual(splitPath('/a/./b/../c//'), ['a', 'c']);
    assert.deepEqual(splitPath('/../..'), []);
  });
});

describe('the host\'s files', () => {
  const boot = {
    stat: (p) => ({ '/': { type: 'dir', size: 0 }, '/wors': { type: 'dir', size: 0 }, '/wors/index.html': { type: 'file', size: 4 } })[p] || null,
    readFile: (p) => (p === '/wors/index.html' ? enc.encode('page') : null),
    list: (p) => ({ '/': ['wors'], '/wors': ['index.html'] })[p] || null,
    realpath: (p) => { const n = '/' + splitPath(p).join('/'); return boot.stat(n) ? n : null; },
  };

  it('reads the boot disk, and keeps state under /state', () => {
    const { files: store } = openStore(new FakeDisk(4096));
    const files = createFiles({ boot, store });
    assert.equal(dec.decode(files.readFile('/wors/index.html')), 'page');
    assert.deepEqual(files.list('/'), ['wors', 'state']);
    assert.deepEqual(files.stat('/state'), { type: 'dir', size: 0 });
    assert.equal(files.realpath('/state'), '/state');
    files.mkdir('/state/releases');
    files.writeFile('/state/current.tmp', enc.encode('v1.0.0'));
    files.rename('/state/current.tmp', '/state/current');
    assert.equal(dec.decode(files.readFile('/state/current')), 'v1.0.0');
    assert.equal(files.realpath('/state/releases/../current'), '/state/current');
    assert.deepEqual(files.list('/state').sort(), ['current', 'releases']);
    assert.deepEqual(store.list('/').sort(), ['current', 'releases']);
  });

  it('won\'t write to the boot disk', () => {
    const { files: store } = openStore(new FakeDisk(4096));
    const files = createFiles({ boot, store });
    assert.equal(statusOf(() => files.writeFile('/wors/x', enc.encode('x'))), 403);
    assert.equal(statusOf(() => files.remove('/wors')), 403);
    assert.equal(statusOf(() => files.rename('/state/a', '/wors/a')), 403);
    assert.equal(statusOf(() => files.writeFile('/state/../wors/x', enc.encode('x'))), 403);
  });

  it('without a state disk, /state is missing and writing there is 503', () => {
    const files = createFiles({ boot });
    assert.deepEqual(files.list('/'), ['wors']);
    assert.equal(files.stat('/state'), null);
    assert.equal(files.realpath('/state/current'), null);
    assert.equal(statusOf(() => files.mkdir('/state/releases')), 503);
  });
});
