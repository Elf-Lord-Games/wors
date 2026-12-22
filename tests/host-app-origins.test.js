// host/core/host.js: isolated apps on their own origin, <app>.app.localhost (docs/app-isolation.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startHost } from '../host/core/host.js';

const enc = new TextEncoder();
const tick = () => new Promise((r) => setImmediate(r));
const PORT = 8765;
const APP_FILES = {
  'boot.html': '<!doctype html><title>boot</title>',
  'client.js': 'export const client = 1;',
  'sw.js': 'self.addEventListener("fetch", () => {});',
};

/** A read-mostly platform.files over a Map: path -> Uint8Array for files, 'dir' for folders. */
function memoryFiles(withAppFiles) {
  const nodes = new Map([['/', 'dir'], ['/wors', 'dir'], ['/wors/os', 'dir'], ['/state', 'dir']]);
  nodes.set('/wors/index.html', enc.encode('<!doctype html><title>WOrS</title>'));
  nodes.set('/wors/os/kernel.js', enc.encode("const KERNEL_VERSION = '9.9.9';"));
  if (withAppFiles) {
    nodes.set('/wors/os/app', 'dir');
    for (const [name, text] of Object.entries(APP_FILES)) nodes.set(`/wors/os/app/${name}`, enc.encode(text));
  }
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const fs = {
    nodes,
    stat: (p) => (nodes.get(p) === 'dir' ? { type: 'dir', size: 0 } : nodes.has(p) ? { type: 'file', size: nodes.get(p).length } : null),
    realpath: (p) => (nodes.has(p) ? p : null),
    readFile: (p) => (nodes.get(p) instanceof Uint8Array ? nodes.get(p).slice() : null),
    writeFile(p, b) { nodes.set(p, b.slice()); },
    mkdir(p) { if (!nodes.has(p)) { fs.mkdir(parent(p)); nodes.set(p, 'dir'); } },
    remove(p) { for (const k of [...nodes.keys()]) if (k === p || k.startsWith(p + '/')) nodes.delete(k); },
    rename(from, to) { nodes.set(to, nodes.get(from)); nodes.delete(from); },
    list: (p) => (nodes.get(p) === 'dir' ? [...nodes.keys()].filter((k) => k !== p && parent(k) === p).map((k) => k.slice(p.length + 1)) : null),
  };
  return fs;
}

function host({ withAppFiles = true } = {}) {
  let accept;
  const files = memoryFiles(withAppFiles);
  const calls = [];
  const platform = {
    listen: (h, p, onConnection) => { accept = onConnection; return { close() {} }; },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t),
    log() {},
    files,
    system: () => ({ hostname: 'test', arch: 'x86_64', os: 'WOrS', release: '0' }),
  };
  const machine = {
    name: 'test',
    features: {},
    power: (action) => calls.push(['power', action]),
    resolve: (name) => { calls.push(['resolve', name]); return ['192.0.2.1']; },
    dial: (h, p) => { calls.push(['dial', h, p]); throw Object.assign(new Error('no'), { status: 502 }); },
  };
  startHost({ platform, machine, config: { root: '/wors', state: '/state', port: PORT } });

  /** One request on a new connection. Resolves to {status, headers, body (Buffer), json()}. */
  async function request(method, path, { host: hostHeader = `127.0.0.1:${PORT}`, body, headers = {}, guest = false } = {}) {
    const out = [];
    let closed = false;
    const conn = { write(b) { out.push(Buffer.from(b)); return !closed; }, close() { closed = true; } };
    if (guest) conn.guest = true;
    accept(conn);
    const data = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    const head = [`${method} ${path} HTTP/1.1`, `Host: ${hostHeader}`];
    if (!('Content-Length' in headers)) head.push(`Content-Length: ${data.length}`);
    for (const [k, v] of Object.entries(headers)) head.push(`${k}: ${v}`);
    conn.onData(Buffer.concat([Buffer.from(head.join('\r\n') + '\r\n\r\n'), data]));
    for (let i = 0; i < 20 && !closed; i++) await tick();
    assert.ok(closed, `the host must answer and close (${method} ${hostHeader}${path})`);
    const all = Buffer.concat(out);
    const split = all.indexOf('\r\n\r\n');
    const lines = all.subarray(0, split).toString('latin1').split('\r\n');
    const headersOut = Object.fromEntries(lines.slice(1).map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    const rest = all.subarray(split + 4);
    return { status: Number(lines[0].split(' ')[1]), headers: headersOut, body: rest, json: () => JSON.parse(rest.toString()) };
  }
  return { request, files, calls };
}

const APP = `notepad.app.localhost:${PORT}`;
// What WOrS itself sends to the host API, so a 404 below can only be the app host's doing.
const TRUSTED = { 'X-WOrS-Host': '1', Origin: `http://localhost:${PORT}` };

test('an app host serves its three files, with Service-Worker-Allowed: /', async () => {
  const { request } = host();
  for (const hostHeader of [APP, 'notepad.app.localhost', 'a.app.localhost', `${'a'.repeat(63)}.app.localhost:${PORT}`, `x-1.app.localhost:${PORT}`]) {
    for (const [name, text] of Object.entries(APP_FILES)) {
      const r = await request('GET', `/.wors/${name}`, { host: hostHeader });
      assert.equal(r.status, 200, `${hostHeader} /.wors/${name}`);
      assert.equal(r.headers['service-worker-allowed'], '/');
      assert.equal(r.headers['content-type'], name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript');
      assert.equal(r.body.toString(), text);
    }
  }
  const r = await request('GET', '/.wors/sw.js?v=2', { host: APP });
  assert.equal(r.status, 200, 'a query string is ignored');
});

test('everything else on an app host is 404, and unlocks nothing', async () => {
  const { request, files, calls } = host();
  const cases = [
    ['GET', '/'],
    ['GET', '/index.html'],
    ['GET', '/os/kernel.js'],
    ['GET', '/os/app/boot.html'],
    ['GET', '/.wors/'],
    ['GET', '/.wors/isolation'],
    ['GET', '/.wors/kernel.js'],
    ['GET', '/.wors/boot.html/'],
    ['GET', '/.wors/%62oot.html'],
    ['GET', '/.wors/toString'],
    ['GET', '/.wors/__proto__'],
    ['HEAD', '/.wors/boot.html'],
    ['POST', '/.wors/boot.html'],
    ['PUT', '/.wors/sw.js'],
    ['OPTIONS', '/.wors/sw.js'],
    ['GET', '/_host/info', { headers: TRUSTED }],
    ['HEAD', '/_host/info', { headers: TRUSTED }],
    ['GET', '/_host/storage', { headers: TRUSTED }],
    ['POST', '/_host/poweroff', { headers: TRUSTED }],
    ['POST', '/_host/rollback', { headers: TRUSTED }],
    ['OPTIONS', '/_host/info'],
    // Guest-only routes: a guest connection with an app Host is still just an app host.
    ['GET', '/_host/dns?name=example.org', { guest: true }],
    ['GET', '/_host/state/', { guest: true }],
    ['PUT', '/_host/state/stolen', { guest: true, body: 'x' }],
    ['MOVE', '/_host/state/a', { guest: true, headers: { Destination: '/_host/state/b' } }],
    ['CONNECT', 'example.org:443', { guest: true }],
  ];
  for (const [method, path, opts = {}] of cases) {
    const r = await request(method, path, { host: APP, ...opts });
    assert.equal(r.status, 404, `${method} ${path}${opts.guest ? ' (guest)' : ''}`);
    assert.equal(r.headers['service-worker-allowed'], undefined);
  }
  await new Promise((r) => setTimeout(r, 600)); // a power-off would have fired by now
  assert.deepEqual(calls, [], 'no machine hook was called');
  assert.ok(![...files.nodes.keys()].some((k) => k.startsWith('/state/engine')), "nothing was written to the engine's files");
});

test("a guest on an app host doesn't get the engine files' 32 MB body allowance", async () => {
  const { request } = host();
  // Only the head is sent: a host that waited for 2 MB here would never answer.
  const r = await request('PUT', '/_host/state/big', { host: APP, guest: true, headers: { 'Content-Length': 2 * 1024 * 1024 } });
  assert.equal(r.status, 413);
});

test('before os/app exists, the app files are 404 too', async () => {
  const { request } = host({ withAppFiles: false });
  for (const name of Object.keys(APP_FILES)) assert.equal((await request('GET', `/.wors/${name}`, { host: APP })).status, 404);
});

test('the main host answers .wors/isolation, and serves no app files', async () => {
  const { request } = host();
  for (const hostHeader of [`127.0.0.1:${PORT}`, `localhost:${PORT}`]) {
    let r = await request('GET', '/.wors/isolation', { host: hostHeader });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/json');
    assert.deepEqual(r.json(), { suffix: 'app.localhost' });
    r = await request('HEAD', '/.wors/isolation', { host: hostHeader });
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 0);
    r = await request('GET', '/.wors/boot.html', { host: hostHeader });
    assert.equal(r.status, 404, 'the app files live only on app hosts');
    assert.equal((await request('GET', '/index.html', { host: hostHeader })).status, 200);
    assert.equal((await request('GET', '/_host/info', { host: hostHeader, headers: TRUSTED })).status, 200);
  }
});

test('a Host that is not one DNS label before .app.localhost is not an app host', async () => {
  const { request } = host();
  const hostile = [
    'evil.com',
    `evil.com:${PORT}`,
    `a.b.app.localhost:${PORT}`,
    'a.b.app.localhost',
    `${'a'.repeat(64)}.app.localhost:${PORT}`,
    `-a.app.localhost:${PORT}`,
    `a-.app.localhost:${PORT}`,
    `a_b.app.localhost:${PORT}`,
    `.app.localhost:${PORT}`,
    `app.localhost:${PORT}`,
    `Notepad.app.localhost:${PORT}`,
    'notepad.app.localhost:9999',
    `notepad.app.localhost:${PORT}0`,
    `notepad.app.localhost.evil.com:${PORT}`,
    `notepad.app.localhost:${PORT}.evil.com`,
    `evil.com/notepad.app.localhost:${PORT}`,
    `notepad.app.localhost:${PORT} evil.com`,
    `notepadXappXlocalhost:${PORT}`,
    '',
  ];
  for (const hostHeader of hostile) {
    // Not an app host: no app files, and the main site, as for any other Host.
    const r = await request('GET', '/.wors/boot.html', { host: hostHeader });
    assert.equal(r.status, 404, `${JSON.stringify(hostHeader)} must not get the app files`);
    assert.equal(r.headers['service-worker-allowed'], undefined);
    assert.equal((await request('GET', '/index.html', { host: hostHeader })).status, 200, JSON.stringify(hostHeader));
  }
});
