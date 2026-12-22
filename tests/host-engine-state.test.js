// host/core/host.js: /_host/state/, the engine's own files (docs/host-api.md, "The engine's files").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startHost } from '../host/core/host.js';

const enc = new TextEncoder();
const tick = () => new Promise((r) => setImmediate(r));

/** platform.files over a Map: path -> Uint8Array for files, 'dir' for folders. */
function memoryFiles() {
  const nodes = new Map([['/', 'dir']]);
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const under = (p) => [...nodes.keys()].filter((k) => k.startsWith(p + '/'));
  const fs = {
    nodes,
    failWrites: false,
    stat: (p) => (nodes.get(p) === 'dir' ? { type: 'dir', size: 0 } : nodes.has(p) ? { type: 'file', size: nodes.get(p).length } : null),
    realpath: (p) => (nodes.has(p) ? p : null),
    readFile: (p) => (nodes.get(p) instanceof Uint8Array ? nodes.get(p).slice() : null),
    writeFile(p, b) {
      if (fs.failWrites) throw Object.assign(new Error('the disk is full'), { status: 507 });
      if (nodes.get(parent(p)) !== 'dir') throw new Error(`no folder for ${p}`);
      nodes.set(p, b.slice());
    },
    mkdir(p) {
      if (nodes.has(p)) return;
      fs.mkdir(parent(p));
      nodes.set(p, 'dir');
    },
    remove(p) {
      for (const k of under(p)) nodes.delete(k);
      nodes.delete(p);
    },
    rename(from, to) {
      if (!nodes.has(from) || nodes.get(parent(to)) !== 'dir') throw new Error('rename failed');
      for (const k of [from, ...under(from)]) {
        const v = nodes.get(k);
        nodes.delete(k);
        nodes.set(to + k.slice(from.length), v);
      }
    },
    list: (p) => (nodes.get(p) === 'dir' ? [...nodes.keys()].filter((k) => k !== p && parent(k) === p).map((k) => k.slice(p.length + 1)) : null),
  };
  return fs;
}

function host() {
  let accept;
  const files = memoryFiles();
  const platform = {
    listen: (h, p, onConnection) => { accept = onConnection; return { close() {} }; },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t),
    log() {},
    files,
    system: () => ({ hostname: 'test', arch: 'x86_64', os: 'WOrS', release: '0' }),
  };
  startHost({ platform, machine: { name: 'test', features: {} }, config: { root: '/wors', state: '/state', port: 8765 } });

  /** One request on a new connection. Resolves to {status, headers, body (Buffer), json()}. */
  async function request(method, path, { body, headers = {}, guest = true } = {}) {
    const out = [];
    let closed = false;
    const conn = { write(b) { out.push(Buffer.from(b)); return !closed; }, close() { closed = true; } };
    if (guest) conn.guest = true;
    accept(conn);
    const data = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    const head = [`${method} ${path} HTTP/1.1`, 'Host: 127.0.0.1', `Content-Length: ${data.length}`];
    for (const [k, v] of Object.entries(headers)) head.push(`${k}: ${v}`);
    conn.onData(Buffer.concat([Buffer.from(head.join('\r\n') + '\r\n\r\n'), data]));
    for (let i = 0; i < 20 && !closed; i++) await tick();
    assert.ok(closed, 'the host must answer and close');
    const all = Buffer.concat(out);
    const split = all.indexOf('\r\n\r\n');
    const lines = all.subarray(0, split).toString('latin1').split('\r\n');
    const headersOut = Object.fromEntries(lines.slice(1).map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    const rest = all.subarray(split + 4);
    return { status: Number(lines[0].split(' ')[1]), headers: headersOut, body: rest, json: () => JSON.parse(rest.toString()) };
  }
  return { request, files, accept: (conn) => accept(conn) };
}

test('a guest writes, reads, stats and lists its files', async () => {
  const { request, files } = host();
  let r = await request('PUT', '/_host/state/WebKit/Cookies.db', { body: 'cookie jar' });
  assert.equal(r.status, 201);
  assert.equal(Buffer.from(files.nodes.get('/state/engine/WebKit/Cookies.db')).toString(), 'cookie jar');
  r = await request('PUT', '/_host/state/WebKit/Cookies.db', { body: 'second' });
  assert.equal(r.status, 200, 'replacing a file is 200');

  r = await request('GET', '/_host/state/WebKit/Cookies.db');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/octet-stream');
  assert.equal(r.body.toString(), 'second');

  r = await request('HEAD', '/_host/state/WebKit/Cookies.db');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-length'], '6');
  assert.equal(r.body.length, 0);

  await request('PUT', '/_host/state/WebKit/IndexedDB/', {});
  r = await request('GET', '/_host/state/WebKit/');
  assert.deepEqual(r.json(), { entries: [{ name: 'Cookies.db', type: 'file', size: 6 }, { name: 'IndexedDB', type: 'dir', size: 0 }] });
  r = await request('GET', '/_host/state');
  assert.deepEqual(r.json(), { entries: [{ name: 'WebKit', type: 'dir', size: 0 }] });
  assert.ok(!files.nodes.has('/state/engine-tmp/1'), 'no temporary file is left behind');
});

test('an empty store lists as empty, and missing things are 404', async () => {
  const { request } = host();
  assert.deepEqual((await request('GET', '/_host/state/')).json(), { entries: [] });
  assert.equal((await request('GET', '/_host/state/nope')).status, 404);
  assert.equal((await request('GET', '/_host/state/nope/')).status, 404);
  assert.equal((await request('HEAD', '/_host/state/nope')).status, 404);
  assert.equal((await request('DELETE', '/_host/state/nope')).status, 404);
});

test('files and folders can be moved and deleted', async () => {
  const { request, files } = host();
  await request('PUT', '/_host/state/a/one', { body: '1' });
  await request('PUT', '/_host/state/a/two', { body: '2' });
  let r = await request('MOVE', '/_host/state/a/one', { headers: { Destination: '/_host/state/b/uno' } });
  assert.equal(r.status, 201);
  assert.equal((await request('GET', '/_host/state/b/uno')).body.toString(), '1');
  r = await request('MOVE', '/_host/state/a/two', { headers: { Destination: 'http://127.0.0.1:8765/_host/state/b/uno' } });
  assert.equal(r.status, 200, 'a move may replace a file, and the Destination may be a full URL');
  assert.equal((await request('GET', '/_host/state/b/uno')).body.toString(), '2');
  assert.equal((await request('MOVE', '/_host/state/b', { headers: { Destination: '/_host/state/b/inside' } })).status, 409);
  assert.equal((await request('MOVE', '/_host/state/b', { headers: { Destination: '/_host/state/' } })).status, 403);
  assert.equal((await request('MOVE', '/_host/state/b', { headers: { Destination: '/elsewhere' } })).status, 400);
  r = await request('DELETE', '/_host/state/b');
  assert.equal(r.status, 200);
  assert.ok(!files.nodes.has('/state/engine/b/uno'));
  assert.equal((await request('DELETE', '/_host/state/')).status, 403, 'the store itself stays');
});

test('a file and a folder can\'t replace each other', async () => {
  const { request } = host();
  await request('PUT', '/_host/state/x', { body: 'file' });
  await request('PUT', '/_host/state/d/', {});
  assert.equal((await request('PUT', '/_host/state/x/', {})).status, 409);
  assert.equal((await request('PUT', '/_host/state/d', { body: 'no' })).status, 409);
  assert.equal((await request('GET', '/_host/state/d')).status, 404);
  assert.equal((await request('MOVE', '/_host/state/x', { headers: { Destination: '/_host/state/d' } })).status, 409);
});

test('paths can\'t leave the store', async () => {
  const { request, files } = host();
  for (const path of ['/_host/state/../current', '/_host/state/a/%2e%2e/b', '/_host/state/a%2Fb', '/_host/state/a//b', '/_host/state/a%5Cb', '/_host/state/%00', '/_host/state/%zz']) {
    assert.equal((await request('PUT', path, { body: 'x' })).status, 400, path);
  }
  assert.equal((await request('PUT', `/_host/state/${'a/'.repeat(40)}f`, { body: 'x' })).status, 400, 'too deep');
  assert.ok([...files.nodes.keys()].every((k) => k === '/' || k.startsWith('/state')), 'nothing written outside /state');
});

test('a network client can\'t see or touch the store', async () => {
  const { request, files } = host();
  await request('PUT', '/_host/state/secret', { body: 'cookies' });
  for (const method of ['GET', 'PUT', 'DELETE', 'MOVE']) {
    const r = await request(method, '/_host/state/secret', { guest: false, body: 'x', headers: { 'X-WOrS-Host': '1', Destination: '/_host/state/y' } });
    assert.ok([404, 405].includes(r.status), `${method} gave ${r.status}`);
  }
  assert.equal((await request('GET', '/_host/state/', { guest: false, headers: { 'X-WOrS-Host': '1' } })).status, 404);
  assert.equal(Buffer.from(files.nodes.get('/state/engine/secret')).toString(), 'cookies');
});

test('a guest may send big files, a network client may not', async () => {
  const { request } = host();
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  let r = await request('PUT', '/_host/state/big.sqlite', { body: big });
  assert.equal(r.status, 201);
  r = await request('GET', '/_host/state/big.sqlite');
  assert.ok(r.body.equals(big));
  r = await request('PUT', '/_host/state/big.sqlite', { body: big, guest: false });
  assert.equal(r.status, 413);
});

test('a failed write leaves the old file, and says why', async () => {
  const { request, files } = host();
  await request('PUT', '/_host/state/db', { body: 'old' });
  files.failWrites = true;
  const r = await request('PUT', '/_host/state/db', { body: 'new' });
  assert.equal(r.status, 507);
  assert.equal(r.json().error, 'the disk is full');
  files.failWrites = false;
  assert.equal((await request('GET', '/_host/state/db')).body.toString(), 'old');
});

test('other methods are 405', async () => {
  const { request } = host();
  const r = await request('POST', '/_host/state/x', { body: '{}' });
  assert.equal(r.status, 405);
  assert.equal(r.headers.allow, 'GET, HEAD, PUT, DELETE, MOVE');
});

test('leftovers from a power cut are cleared at start', () => {
  const files = memoryFiles();
  files.mkdir('/state/engine-tmp');
  files.nodes.set('/state/engine-tmp/3', enc.encode('half'));
  const platform = { listen: () => ({ close() {} }), setTimeout, clearTimeout, log() {}, files, system: () => ({}) };
  startHost({ platform, machine: { name: 'test', features: {} }, config: { root: '/wors', state: '/state', port: 1 } });
  assert.ok(!files.nodes.has('/state/engine-tmp/3'));
});

test('a guest that can\'t keep up gets 4 KiB at a time, and all of the file in the end', async () => {
  const { request, accept } = host();
  const big = Buffer.alloc(50000);
  for (let i = 0; i < big.length; i++) big[i] = i % 251;
  assert.equal((await request('PUT', '/_host/state/slow.bin', { body: big })).status, 201);
  const out = [];
  let room = 1;
  let closed = false;
  const conn = { guest: true, write(b) { out.push(Buffer.from(b)); room--; return room > 0; }, close() { closed = true; } };
  accept(conn);
  conn.onData(Buffer.from('GET /_host/state/slow.bin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(out.length, 1, 'after a write says false, the host waits for onWritable');
  assert.ok(!closed);
  let drains = 0;
  while (!closed && drains < 100) { room = 1; drains++; conn.onWritable(); }
  assert.ok(closed, 'the host closes once everything is out');
  assert.equal(out.length, drains + 1, 'one chunk per onWritable');
  assert.ok(out.every((b) => b.length <= 4096));
  const all = Buffer.concat(out);
  assert.ok(all.subarray(all.indexOf('\r\n\r\n') + 4).equals(big));
});
