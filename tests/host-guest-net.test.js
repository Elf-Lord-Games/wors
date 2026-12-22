// host/core/host.js: CONNECT and GET /_host/dns, for a browser engine running as
// native programs on the machine (docs/host-api.md, "The engine's network").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startHost } from '../host/core/host.js';

const enc = new TextEncoder();
const tick = () => new Promise((r) => setImmediate(r));

/** A host over fake hooks. Returns open(guest): one connection to it. */
function host(machine = {}) {
  let accept;
  const timers = { set: new Set(), cleared: new Set() };
  const platform = {
    listen: (h, p, onConnection) => { accept = onConnection; return { close() {} }; },
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); timers.set.add(t); return t; },
    clearTimeout: (t) => { timers.cleared.add(t); clearTimeout(t); },
    log() {},
    files: { stat: () => null, realpath: () => null, readFile: () => null, writeFile() {}, mkdir() {}, remove() {}, rename() {}, list: () => null },
    system: () => ({ hostname: 'test', arch: 'x86_64', os: 'wors', release: '0' }),
  };
  const server = startHost({ platform, machine: { name: 'test', features: {}, ...machine }, config: { root: '/wors', state: '/state', port: 8765 } });
  const open = (guest) => {
    const out = [];
    let closed = false;
    const conn = { write(b) { if (closed) return false; out.push(Buffer.from(b)); return true; }, close() { closed = true; } };
    if (guest !== undefined) conn.guest = guest;
    accept(conn);
    const text = () => Buffer.concat(out).toString('latin1');
    return {
      conn,
      send: (s) => conn.onData(typeof s === 'string' ? enc.encode(s) : s),
      end: () => conn.onData(null),
      text,
      status: () => Number(text().split(' ', 2)[1]),
      json: () => JSON.parse(text().slice(text().indexOf('\r\n\r\n') + 4)),
      closed: () => closed,
    };
  };
  return { open, timers, stop: server.stop };
}

/** A network where dial() hands out fake connections, and records them. */
function network({ fail } = {}) {
  const dialed = [];
  return {
    dialed,
    async dial(hostName, port) {
      if (fail) throw fail;
      const remote = { host: hostName, port, got: [], closed: false, onData: null };
      remote.write = (b) => { if (remote.closed) return false; remote.got.push(Buffer.from(b)); return true; };
      remote.close = () => { remote.closed = true; };
      dialed.push(remote);
      return remote;
    },
  };
}

test('a guest CONNECT tunnels both ways, keeping bytes sent early and while dialling', async () => {
  const net = network();
  const { open, timers } = host({ dial: net.dial });
  const c = open(true);
  c.send('CONNECT 93.184.215.14:443 HTTP/1.1\r\nHost: 93.184.215.14:443\r\n\r\nhello ');
  c.send('world');
  await tick();
  assert.equal(net.dialed.length, 1);
  const remote = net.dialed[0];
  assert.deepEqual([remote.host, remote.port], ['93.184.215.14', 443]);
  assert.match(c.text(), /^HTTP\/1\.1 200 Connection Established\r\n\r\n$/);
  assert.equal(Buffer.concat(remote.got).toString(), 'hello world');
  c.send('more');
  assert.equal(Buffer.concat(remote.got).toString(), 'hello worldmore');
  remote.onData(enc.encode('reply'));
  assert.ok(c.text().endsWith('reply'));
  assert.ok([...timers.set].every((t) => timers.cleared.has(t)), 'the idle timeout must not cut a tunnel');
  remote.onData(null);
  assert.ok(c.closed());
});

test('closing the guest side closes the remote, and a dead guest closes it too', async () => {
  const net = network();
  const { open } = host({ dial: net.dial });
  const a = open(true);
  a.send('CONNECT example.org:80 HTTP/1.1\r\n\r\n');
  await tick();
  a.end();
  assert.ok(net.dialed[0].closed);

  const b = open(true);
  b.send('CONNECT example.org:80 HTTP/1.1\r\n\r\n');
  b.end(); // gone before the dial finished
  await tick();
  assert.ok(net.dialed[1].closed);
  assert.equal(b.text(), '');
});

test('CONNECT from anything but a guest is 403, and nothing is dialled', async () => {
  for (const guest of [undefined, false, 'yes']) {
    const net = network();
    const { open } = host({ dial: net.dial });
    const c = open(guest);
    c.send('CONNECT 10.0.0.1:22 HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nX-WOrS-Host: 1\r\n\r\n');
    await tick();
    assert.equal(c.status(), 403);
    assert.equal(net.dialed.length, 0);
  }
});

test('CONNECT failures are statuses', async () => {
  const cases = [
    [{ dial: network({ fail: Object.assign(new Error('no answer'), { status: 504 }) }).dial }, 'CONNECT 1.2.3.4:80', 504],
    [{ dial: network({ fail: Object.assign(new Error('refused'), { status: 502 }) }).dial }, 'CONNECT 1.2.3.4:80', 502],
    [{ dial: network({ fail: new Error('oops') }).dial }, 'CONNECT 1.2.3.4:80', 500],
    [{}, 'CONNECT 1.2.3.4:80', 501],
    [{ dial: network().dial }, 'CONNECT 1.2.3.4:0', 400],
    [{ dial: network().dial }, 'CONNECT 1.2.3.4:65536', 400],
    [{ dial: network().dial }, 'CONNECT 1.2.3.4', 400],
    [{ dial: network().dial }, 'CONNECT user@host:80', 400],
  ];
  for (const [machine, line, status] of cases) {
    const c = host(machine).open(true);
    c.send(`${line} HTTP/1.1\r\n\r\n`);
    await tick();
    assert.equal(c.status(), status, line);
    assert.ok(c.closed());
  }
});

test('CONNECT to an IPv6 address passes it without brackets', async () => {
  const net = network();
  const c = host({ dial: net.dial }).open(true);
  c.send('CONNECT [2606:2800:21f:cb07::1]:443 HTTP/1.1\r\n\r\n');
  await tick();
  assert.equal(net.dialed[0].host, '2606:2800:21f:cb07::1');
});

test('GET /_host/dns answers a guest, without the header guard', async () => {
  const asked = [];
  const resolve = async (name) => { asked.push(name); return name === 'example.org' ? ['93.184.215.14'] : []; };
  const { open } = host({ resolve });
  const c = open(true);
  c.send('GET /_host/dns?name=Example.ORG. HTTP/1.1\r\n\r\n');
  await tick();
  assert.equal(c.status(), 200);
  assert.deepEqual(c.json(), { name: 'Example.ORG.', addresses: ['93.184.215.14'] });
  assert.deepEqual(asked, ['example.org']);

  const none = open(true);
  none.send('GET /_host/dns?name=nowhere.invalid HTTP/1.1\r\n\r\n');
  await tick();
  assert.equal(none.status(), 404);

  for (const q of ['', '?name=', '?name=a..b', '?name=-x.org', '?name=%zz', `?name=${'a'.repeat(64)}.org`, '?name=a%20b']) {
    const bad = open(true);
    bad.send(`GET /_host/dns${q} HTTP/1.1\r\n\r\n`);
    await tick();
    assert.equal(bad.status(), 400, q);
  }
});

test('GET /_host/dns is 404 for anyone else, header or not, and 501 with no resolver', async () => {
  const resolve = async () => ['1.2.3.4'];
  for (const head of ['', 'X-WOrS-Host: 1\r\n']) {
    const c = host({ resolve }).open();
    c.send(`GET /_host/dns?name=example.org HTTP/1.1\r\nHost: 127.0.0.1:8765\r\n${head}\r\n`);
    await tick();
    assert.equal(c.status(), 404);
  }
  const c = host({}).open(true);
  c.send('GET /_host/dns?name=example.org HTTP/1.1\r\n\r\n');
  await tick();
  assert.equal(c.status(), 501);
});

test('a guest gets nothing more than that: other host routes still need the guard', async () => {
  const c = host({}).open(true);
  c.send('POST /_host/reboot HTTP/1.1\r\nContent-Length: 0\r\n\r\n');
  await tick();
  assert.equal(c.status(), 403);
});

test('a full guest pauses the remote and gets 4 KiB at a time; draining resumes it', async () => {
  const net = network();
  const { open } = host({ dial: net.dial });
  const c = open(true);
  const out = [];
  let room = Infinity;
  c.conn.write = (b) => { out.push(Buffer.from(b)); room--; return room > 0; };
  c.send('CONNECT example.org:443 HTTP/1.1\r\n\r\n');
  await tick();
  const remote = net.dialed[0];
  let pauses = 0;
  let resumes = 0;
  remote.pause = () => { pauses++; };
  remote.resume = () => { resumes++; };
  room = 1;
  remote.onData(Buffer.alloc(10000, 1));
  assert.equal(pauses, 1, 'a write that says false pauses the remote');
  const written = out.length;
  remote.onData(Buffer.alloc(100, 2));
  assert.equal(out.length, written, 'nothing more is written until onWritable');
  for (let i = 0; i < 100 && !resumes; i++) { room = 1; c.conn.onWritable(); }
  assert.equal(resumes, 1);
  assert.ok(out.every((b) => b.length <= 4096));
  const all = Buffer.concat(out);
  assert.equal(all.length - all.indexOf('\r\n\r\n') - 4, 10100);
  remote.onData(null);
  assert.ok(c.closed());
});
