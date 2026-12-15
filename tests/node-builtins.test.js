// The node runner's built-in modules (os/node/builtins.js), checked against Node's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import nodePath from 'node:path';
import nodeCrypto from 'node:crypto';
import { makePath, makeURL, makeCrypto, Buffer as WBuffer, makeFS } from '../os/node/builtins.js';

const cwd = '/home/user/src';
const path = makePath(() => cwd);
const posix = nodePath.posix;

test('path matches Node\'s path.posix', () => {
  const cases = [['a/b/../c'], ['/a//b/./c/'], [''], ['..'], ['../../x'], ['/..'], ['a/'], ['./'], ['/']];
  for (const [p] of cases) assert.equal(path.normalize(p), posix.normalize(p), `normalize(${p})`);
  for (const args of [['a', 'b'], ['/a', '../b', 'c'], ['a', '', 'b'], [''], ['a', '/b']]) assert.equal(path.join(...args), posix.join(...args), `join(${args})`);
  for (const args of [['a'], ['/x', 'y'], ['/x', '/y', 'z'], ['a', '..', '..', '..']]) assert.equal(path.resolve(...args), posix.resolve(cwd, ...args), `resolve(${args})`);
  for (const [a, b] of [['/a/b/c', '/a/d'], ['/a', '/a/b/c'], ['/a/b', '/a/b'], ['/x', '/y']]) assert.equal(path.relative(a, b), posix.relative(a, b));
  for (const p of ['/a/b/c.txt', 'c.tar.gz', '/a/', '.hidden', 'a/b.', '/']) {
    assert.equal(path.dirname(p), posix.dirname(p), `dirname(${p})`);
    assert.equal(path.basename(p), posix.basename(p), `basename(${p})`);
    assert.equal(path.extname(p), posix.extname(p), `extname(${p})`);
  }
  assert.equal(path.basename('/a/b.js', '.js'), 'b');
  assert.deepEqual(path.parse('/home/u/f.txt'), posix.parse('/home/u/f.txt'));
});

test('url converts file: URLs both ways', () => {
  const url = makeURL(path);
  assert.equal(url.pathToFileURL('x y.js').href, 'file:///home/user/src/x%20y.js');
  assert.equal(url.fileURLToPath('file:///home/user/x%20y.js'), '/home/user/x y.js');
});

test('crypto hashes match Node\'s', () => {
  const crypto = makeCrypto();
  for (const alg of ['sha256', 'sha1']) {
    for (const input of ['', 'abc', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'ü'.repeat(1000)]) {
      assert.equal(crypto.createHash(alg).update(input).digest('hex'), nodeCrypto.createHash(alg).update(input).digest('hex'), `${alg}(${input.length})`);
    }
    const bytes = nodeCrypto.randomBytes(100000);
    assert.equal(crypto.createHash(alg).update(bytes.subarray(0, 7)).update(bytes.subarray(7)).digest('base64'), nodeCrypto.createHash(alg).update(bytes).digest('base64'));
  }
  assert.throws(() => crypto.createHash('md5'), /not supported in WOrS/);
});

test('Buffer encodes and decodes like Node\'s', () => {
  for (const s of ['hello', 'héllo wörld ✓', '']) {
    for (const enc of ['utf8', 'hex', 'base64', 'base64url']) {
      const ours = WBuffer.from(s).toString(enc);
      assert.equal(ours, Buffer.from(s).toString(enc), `${enc}(${s})`);
      assert.equal(WBuffer.from(ours, enc).toString(), s);
    }
  }
  const b = WBuffer.concat([WBuffer.from('ab'), WBuffer.from('cd')]);
  assert.equal(b.toString(), 'abcd');
  assert.ok(b.slice(1) instanceof WBuffer);
  assert.equal(WBuffer.from(new Uint8Array([1, 2, 3]).buffer, 1, 1)[0], 2);
});

test('fs/promises over a filesystem adapter', async () => {
  const files = new Map([['/home/user/src', { type: 'dir' }], ['/home/user/src/a.txt', { type: 'file', data: new TextEncoder().encode('hi') }]]);
  const st = (p) => { const n = files.get(p); return n && { type: n.type, size: n.data?.length || 0, mtime: 5 }; };
  const enoent = () => Object.assign(new Error('ENOENT: no such file or directory'), { status: 404, code: 'ENOENT' });
  const adapter = {
    stat: async (p) => st(p) || null,
    read: async (p) => { if (!files.has(p)) throw enoent(); return files.get(p).data; },
    write: async (p, data) => { files.set(p, { type: 'file', data: new Uint8Array(data) }); },
    list: async (p) => [...files.keys()].filter((k) => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map((k) => ({ name: k.slice(p.length + 1), type: files.get(k).type })),
    mkdir: async (p) => { files.set(p, { type: 'dir' }); },
    remove: async (p) => { if (!files.delete(p)) throw enoent(); },
  };
  const fs = makeFS({ sync: {}, async: adapter, path, url: makeURL(path) });
  assert.equal(await fs.promises.readFile('a.txt', 'utf8'), 'hi');
  assert.ok(Buffer.from(await fs.promises.readFile('a.txt')).equals(Buffer.from('hi')));
  await fs.promises.writeFile(new URL('file:///home/user/src/b.txt'), 'there');
  assert.deepEqual((await fs.promises.readdir('.')).sort(), ['a.txt', 'b.txt']);
  assert.equal((await fs.promises.stat('.')).isDirectory(), true);
  await assert.rejects(fs.promises.readFile('nope'), (e) => e.code === 'ENOENT' && e.path === '/home/user/src/nope' && e.syscall === 'open');
  await assert.rejects(fs.promises.mkdir('a.txt'), { code: 'EEXIST' });
  assert.equal(await fs.promises.mkdir('.', { recursive: true }), undefined);
});

test('gh ignores what .gitignore says, unless the commit has it', async () => {
  globalThis.location = new URL('http://wors.test/');
  const { gitignore } = await import('../os/gh.js');
  const ignored = gitignore('node_modules/\n# comment\n/build/\n*.log\ndocs/**/draft.md\n!keep.log\n');
  const want = { 'node_modules/esbuild-wasm/esbuild.wasm': true, 'apps/x/node_modules/a.js': true, 'node_modules_not/a': false, 'build/out.js': true,
    'src/build/out.js': false, 'debug.log': true, 'docs/a/b/draft.md': true, 'docs/draft.md': true, 'os/wm.js': false, 'keep.log': true };
  for (const [p, expected] of Object.entries(want)) assert.equal(ignored(p), expected, p);
});
