import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WASI, ERRNO, join } from '../os/wasi/wasi.js';

// The WOrS filesystem, as the WASI worker sees it, in a Map.
function memfs(files = {}) {
  const nodes = new Map([['/', { type: 'dir', mtime: 0 }]]);
  const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { status: 404 });
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const mkdirp = (p) => { if (p !== '/' && !nodes.has(p)) { mkdirp(parent(p)); nodes.set(p, { type: 'dir', mtime: 1 }); } };
  const put = (p, data) => { mkdirp(parent(p)); nodes.set(p, { type: 'file', data, mtime: 2 }); };
  for (const [p, data] of Object.entries(files)) put(p, typeof data === 'string' ? new TextEncoder().encode(data) : data);
  const fs = {
    nodes,
    stat: (p) => { const n = nodes.get(p); return n && { type: n.type, size: n.data ? n.data.length : 0, mtime: n.mtime }; },
    read: (p) => { const n = nodes.get(p); if (!n) throw enoent(p); if (n.type === 'dir') throw Object.assign(new Error('EISDIR'), { status: 409 }); return n.data.slice(); },
    write: (p, data) => { if (!nodes.has(parent(p))) throw enoent(parent(p)); nodes.set(p, { type: 'file', data: data.slice(), mtime: 3 }); },
    list: (p) => [...nodes].filter(([k]) => k !== p && parent(k) === p).map(([k, n]) => ({ name: k.slice(p === '/' ? 1 : p.length + 1), type: n.type })),
    mkdir: (p) => { if (!nodes.has(parent(p))) throw enoent(parent(p)); nodes.set(p, { type: 'dir', mtime: 4 }); },
    remove: (p) => {
      if (!nodes.has(p)) throw enoent(p);
      if (fs.list(p).length) throw Object.assign(new Error(`ENOTEMPTY: directory not empty, '${p}'`), { status: 409 });
      nodes.delete(p);
    },
    rename: (a, b) => { for (const [k, n] of [...nodes]) if (k === a || k.startsWith(a + '/')) { nodes.delete(k); nodes.set(b + k.slice(a.length), n); } },
    text: (p) => new TextDecoder().decode(nodes.get(p).data),
  };
  return fs;
}

const wasm = {};
for (const name of ['hello', 'wc', 'cp', 'spin']) wasm[name] = await WebAssembly.compile(await readFile(new URL(`../examples/wasi/${name}.wasm`, import.meta.url)));
wasm.qjs = await WebAssembly.compile(await readFile(new URL('../examples/wasi/quickjs-ng/qjs-wasi.wasm', import.meta.url)));

async function run(module, args = [], { fs = memfs(), cwd = '/home/user', stdin = '', env } = {}) {
  let out = '', err = '';
  const td = new TextDecoder();
  const wasi = new WASI({
    args: ['prog', ...args], env: env || { HOME: '/home/user', PWD: cwd }, fs, stdin,
    preopens: { '.': cwd, '/home/user': '/home/user' },
    stdout: (b) => { out += td.decode(b, { stream: true }); }, stderr: (b) => { err += td.decode(b); },
  });
  const instance = await WebAssembly.instantiate(module, wasi.importsFor(module));
  const code = wasi.start(instance);
  return { code, out, err, fs, unsupported: [...wasi.unsupported] };
}

test('join stays at or below /', () => {
  assert.equal(join('/home/user', '../../../etc'), '/etc');
  assert.equal(join('/home/user', './a//b/../c'), '/home/user/a/c');
});

test('hello: arguments, environment, clock and random numbers', async () => {
  const r = await run(wasm.hello, ['one', 'two words']);
  assert.equal(r.code, 0);
  assert.match(r.out, /^Hello from WASI on WOrS!\nargv\[1\] = one\nargv\[2\] = two words\nHOME=\/home\/user PWD=\/home\/user\n/);
  assert.match(r.out, new RegExp(`today \\(UTC\\) is ${new Date().toISOString().slice(0, 4)}`));
  assert.match(r.out, /a die says [1-6]\n$/);
});

test('hello --stdin reads stdin to the end', async () => {
  const r = await run(wasm.hello, ['--stdin'], { stdin: 'first\nsecond\n' });
  assert.match(r.out, /stdin: first\nstdin: second\n$/);
});

test('wc counts stdin, and files through the cwd and home preopens', async () => {
  assert.equal((await run(wasm.wc, [], { stdin: 'one two\nthree\n' })).out, '      2       3      14\n');
  const fs = memfs({ '/home/user/src/a.txt': 'a b c\n', '/home/user/notes.txt': 'x\ny\n' });
  const r = await run(wasm.wc, ['a.txt', '/home/user/notes.txt'], { fs, cwd: '/home/user/src' });
  assert.equal(r.out, '      1       3       6 a.txt\n      2       2       4 /home/user/notes.txt\n      3       5      10 total\n');
  const missing = await run(wasm.wc, ['nope.txt'], { fs, cwd: '/home/user/src' });
  assert.equal(missing.code, 1);
  assert.equal(missing.err, 'wc: nope.txt: No such file or directory\n');
});

test('cp writes a new file through path_open and fd_write', async () => {
  const fs = memfs({ '/home/user/in.txt': 'make me loud\n' });
  const r = await run(wasm.cp, ['-u', 'in.txt', 'out.txt'], { fs });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'copied 13 bytes from in.txt to out.txt\n');
  assert.equal(fs.text('/home/user/out.txt'), 'MAKE ME LOUD\n');
  // Overwriting truncates.
  fs.write('/home/user/short.txt', new TextEncoder().encode('hi\n'));
  await run(wasm.cp, ['short.txt', 'out.txt'], { fs });
  assert.equal(fs.text('/home/user/out.txt'), 'hi\n');
});

test('a program cannot climb out of its preopens', async () => {
  const fs = memfs({ '/etc/motd': 'secret\n', '/home/user/src/x': '' });
  const r = await run(wasm.wc, ['../../../etc/motd'], { fs, cwd: '/home/user/src' });
  assert.equal(r.code, 1);
  assert.match(r.err, /Capabilities insufficient/);
});

test('QuickJS-ng (a real third-party WASI build) runs JavaScript', async () => {
  const r = await run(wasm.qjs, ['-e', 'console.log([1, 2, 3].map(x => x * 2).join(","), typeof os)']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '2,4,6 undefined\n');
});

test('QuickJS-ng reads, writes, lists and removes files through WASI', async () => {
  const fs = memfs({ '/home/user/data.json': '{"n": 41}' });
  const script = `
    import * as std from 'qjs:std';
    import * as os from 'qjs:os';
    const data = JSON.parse(std.loadFile('data.json'));
    const f = std.open('out/answer.txt', 'w');
    if (!f) throw new Error('open failed');
    f.puts('answer ' + (data.n + 1) + '\\n'); f.close();
    console.log(os.mkdir('out2'), os.readdir('.')[0].sort().join(' '));
    console.log(os.rename('out/answer.txt', 'out2/answer.txt'), os.remove('out'));
    const [st] = os.stat('out2/answer.txt');
    console.log(st.size, (st.mode & os.S_IFMT) === os.S_IFREG);
    std.exit(3);
  `;
  fs.write('/home/user/script.js', new TextEncoder().encode(script));
  fs.mkdir('/home/user/out');
  const r = await run(wasm.qjs, ['--module', 'script.js'], { fs });
  assert.equal(r.err, '');
  assert.equal(r.out, '0 . .. data.json out out2 script.js\n0 0\n10 true\n');
  assert.equal(r.code, 3);
  assert.equal(fs.text('/home/user/out2/answer.txt'), 'answer 42\n');
  assert.equal(fs.nodes.has('/home/user/out'), false);
});

test('exit codes, and calls WOrS does not have are ENOSYS and listed', async () => {
  const fs = memfs({ '/home/user/x': 'x', '/home/user/t.js': `
    import * as std from 'qjs:std';
    import * as os from 'qjs:os';
    console.log(os.utimes('x', 1, 1), typeof os.symlink);
    std.exit(7);
  ` });
  const r = await run(wasm.qjs, ['--module', 't.js'], { fs });
  assert.equal(r.code, 7, r.err);
  assert.equal(r.out, `-${ERRNO.NOSYS} undefined\n`);
  assert.deepEqual(r.unsupported, ['path_filestat_set_times']);
});

test('modules that are not WASI say what they want instead', async () => {
  const emscripten = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 11, 1, 3, 101, 110, 118, 3, 97, 98, 99, 0, 0]));
  assert.throws(() => new WASI({ fs: memfs() }).importsFor(emscripten), /not a WASI preview 1 program: it imports env\.abc .*Emscripten/);
});
