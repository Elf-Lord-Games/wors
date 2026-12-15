// host/core/bytes.js: the JavaScript host's SHA-256, gunzip and tar, checked against Node's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { sha256, gunzip, gzipStored, tar, untar, utf8, fromUtf8, crc32 } from '../host/core/bytes.js';

test('sha256 matches node:crypto', () => {
  for (const s of ['', 'abc', 'x'.repeat(1000), 'héllo wörld 🦀']) {
    assert.equal(sha256(s), crypto.createHash('sha256').update(s).digest('hex'));
  }
});

test('crc32 matches zlib', () => {
  const b = crypto.randomBytes(10000);
  assert.equal(crc32(new Uint8Array(b)), zlib.crc32(b));
});

test('gunzip reads what zlib writes, at every level', () => {
  const text = crypto.randomBytes(20000).toString('base64').repeat(4);
  for (const level of [0, 1, 6, 9]) {
    assert.equal(fromUtf8(gunzip(new Uint8Array(zlib.gzipSync(text, { level })))), text);
  }
  assert.throws(() => gunzip(new Uint8Array(zlib.gzipSync(text)).subarray(0, 500)), /ends too soon|corrupt/);
});

test('gzipStored is valid gzip, and tar round-trips through untar', () => {
  const files = [{ path: 'w/index.html', data: utf8('<html>') }, { path: 'w/os/' + 'k'.repeat(80) + '.js', data: new Uint8Array(70000) }];
  const gz = gzipStored(tar(files));
  assert.equal(zlib.gunzipSync(gz).length, tar(files).length);
  assert.deepEqual(untar(gunzip(gz)).map((e) => [e.path, e.data.length]), files.map((f) => [f.path, f.data.length]));
});
