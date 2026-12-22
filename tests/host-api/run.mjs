#!/usr/bin/env node
// The host API conformance suite: docs/host-api.md, checked over HTTP.
//
//   node tests/host-api/run.mjs --base http://127.0.0.1:8080
//
// It talks only HTTP to a host that is already running, so it checks any host
// (wors-host.py, the stage-2 JavaScript host, a WOrS kernel) the same way.
// The host must be in test mode (docs/host-api.md, "Test mode"): its
// /_host/info says "fake": true, and power, updates, disks and Wi-Fi are the
// contract's fake machine. Against a host that isn't, the suite refuses to
// run, because it would really reboot it and join networks.
//
//   --readonly   check a real host without changing anything: the guard,
//                static files, and the shapes of what GET answers
//   --base URL   the host (default $HOST_API_BASE or http://127.0.0.1:8080)
//
// Needs Node 18 or later and nothing else.

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const BASE = new URL(arg('--base') || process.env.HOST_API_BASE || 'http://127.0.0.1:8080');
const READONLY = process.argv.includes('--readonly');
const PORT = BASE.port || '80';
const H = { 'X-WOrS-Host': '1' };
const GiB = 1024 ** 3;

// ------------------------------------------------------------------- HTTP

/** One request, exactly as given: no Origin or other header is added. */
function request(method, path, { headers = {}, body } = {}) {
  let data = body;
  if (body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body)) {
    data = JSON.stringify(body);
    headers = { 'Content-Type': 'application/json', ...headers };
  }
  if (data !== undefined) headers = { 'Content-Length': Buffer.byteLength(data), ...headers };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: BASE.hostname, port: PORT, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

const get = (path, headers = H) => request('GET', path, { headers });
const post = (path, body = {}, headers = H) => request('POST', path, { headers, body });

function isJson(res) {
  assert.match(String(res.headers['content-type']), /^application\/json\b/, `${res.status} isn't JSON: ${res.text.slice(0, 200)}`);
}

/** A success: this status, a JSON object. */
function ok(res, status = 200) {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text.slice(0, 300)}`);
  isJson(res);
  assert.equal(typeof res.json, 'object');
  assert.ok(res.json && !Array.isArray(res.json));
  return res.json;
}

/** An error: one of these statuses, and {"error": "a sentence"}. */
function fails(res, ...statuses) {
  assert.ok(statuses.includes(res.status), `expected ${statuses.join(' or ')}, got ${res.status}: ${res.text.slice(0, 300)}`);
  isJson(res);
  assert.equal(typeof res.json?.error, 'string', `no "error" in ${res.text.slice(0, 200)}`);
  assert.ok(res.json.error.trim().length > 0, 'the error message is empty');
  return res.json.error;
}

function noCors(res) {
  for (const h of Object.keys(res.headers)) {
    assert.ok(!h.startsWith('access-control-allow-'), `the host sent ${h}: ${res.headers[h]}`);
  }
}

// ------------------------------------------------------------------ shapes

const isStr = (v) => typeof v === 'string' && v.length > 0;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isBool = (v) => typeof v === 'boolean';
const strOrNull = (v) => v === null || typeof v === 'string';

function checkInfo(info) {
  assert.ok(isStr(info.name), 'info.name');
  assert.ok(['bare-metal', 'electron'].includes(info.kind), `info.kind ${info.kind}`);
  assert.ok(isStr(info.hostname), 'info.hostname');
  assert.ok(isStr(info.arch), 'info.arch');
  if ('linux' in info) assert.ok(strOrNull(info.linux), 'info.linux');
  assert.ok(strOrNull(info.version), 'info.version');
  assert.ok(strOrNull(info.builtin), 'info.builtin');
  assert.ok(isBool(info.updated), 'info.updated');
  for (const f of ['update', 'storage', 'network']) if (f in info) assert.ok(isBool(info[f]), `info.${f}`);
}

function checkDisk(d) {
  assert.ok(isStr(d.device), 'disk.device');
  assert.ok(strOrNull(d.model), 'disk.model');
  assert.ok(isNum(d.size), 'disk.size');
  assert.ok(isBool(d.removable), 'disk.removable');
  assert.ok(strOrNull(d.transport), 'disk.transport');
}

function checkStorage(s) {
  for (const f of ['live', 'persistent']) assert.ok(isBool(s[f]), `storage.${f}`);
  if (s.medium !== null) checkDisk(s.medium);
  assert.ok(Array.isArray(s.options), 'storage.options');
  if (s.persistent) {
    assert.ok(isStr(s.persistence?.device), 'storage.persistence.device');
    for (const f of ['size', 'free']) if (f in s.persistence) assert.ok(isNum(s.persistence[f]), `storage.persistence.${f}`);
    assert.deepEqual(s.options, [], 'no options while files are kept');
  } else {
    assert.equal(s.persistence, null);
  }
  if (s.pending !== null) {
    assert.ok(isStr(s.pending.device), 'storage.pending.device');
    assert.equal(s.pending.reboot, true);
    assert.deepEqual(s.options, [], 'no options while storage is pending');
  }
  for (const o of s.options) {
    checkDisk(o);
    assert.ok(['free-space', 'erase-disk'].includes(o.mode), `option.mode ${o.mode}`);
    assert.equal(o.erases, o.mode === 'erase-disk');
    assert.ok(isStr(o.confirm_token), 'option.confirm_token');
    if (o.mode === 'free-space') assert.ok(isNum(o.free) && o.free >= 512 * 1024 * 1024, 'free-space needs 512 MB');
    if (o.mode === 'erase-disk') {
      assert.ok(o.size >= GiB, 'erase-disk needs 1 GB');
      assert.notEqual(o.device, s.medium?.device, 'never erase the disk WOrS started from');
    }
  }
}

function checkNetwork(n) {
  assert.ok(['wired', 'wifi', 'offline'].includes(n.state), `network.state ${n.state}`);
  assert.ok(['full', 'limited', 'portal', 'none', 'unknown'].includes(n.connectivity), `network.connectivity ${n.connectivity}`);
  assert.equal(n.internet, n.connectivity === 'full');
  if (n.wired !== null) {
    assert.ok(isStr(n.wired.device), 'wired.device');
    assert.ok(typeof n.wired.connection === 'string', 'wired.connection');
  }
  if (n.wifi !== null) {
    assert.ok(isStr(n.wifi.device), 'wifi.device');
    assert.ok(isBool(n.wifi.connected), 'wifi.connected');
    if (n.wifi.connected) {
      assert.ok(isStr(n.wifi.ssid), 'wifi.ssid');
      assert.ok(isNum(n.wifi.signal), 'wifi.signal');
    } else {
      assert.equal(n.wifi.ssid, null);
      assert.equal(n.wifi.signal, null);
    }
  }
  assert.equal(n.state === 'wired', n.wired !== null, 'a cable wins');
  if (n.state === 'wifi') assert.equal(n.wifi?.connected, true);
  if (n.state === 'offline') assert.ok(!n.wifi?.connected);
}

function checkWifiList(body) {
  assert.ok(Array.isArray(body.networks), 'networks');
  const seen = new Set();
  for (const n of body.networks) {
    assert.ok(isStr(n.ssid), 'ssid (hidden networks are left out)');
    assert.ok(!seen.has(n.ssid), `${n.ssid} is listed twice`);
    seen.add(n.ssid);
    assert.ok(isNum(n.signal) && n.signal <= 100, 'signal');
    assert.equal(typeof n.security, 'string');
    assert.equal(n.secure, n.security !== '');
    assert.ok(isBool(n.active) && isBool(n.saved));
  }
  // The connected one, then saved ones, then by signal.
  const rank = (n) => [n.active ? 0 : 1, n.saved ? 0 : 1, -n.signal];
  for (let i = 1; i < body.networks.length; i++) {
    const a = rank(body.networks[i - 1]);
    const b = rank(body.networks[i]);
    const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    assert.ok(cmp <= 0, `${body.networks[i - 1].ssid} is sorted before ${body.networks[i].ssid}`);
  }
}

// ------------------------------------------------------------------ routes

const GETS = ['/_host/info', '/_host/storage', '/_host/network', '/_host/network/wifi'];
const POWER = ['/_host/poweroff', '/_host/reboot'];
// POSTs that do nothing harmful with an empty body, even on a real host with a broken guard.
const SAFE_POSTS = ['/_host/update', '/_host/storage/enable', '/_host/network/connect', '/_host/network/forget'];
const POSTS = [...POWER, ...SAFE_POSTS, '/_host/rollback', '/_host/network/disconnect'];

// Before any test is even defined: is this host safe to test?
let info;
try {
  const res = await get('/_host/info');
  if (res.status !== 200 || !res.json) throw new Error(`/_host/info answered ${res.status}`);
  info = res.json;
} catch (e) {
  console.error(`Nothing usable answers at ${BASE.origin}: ${e.message}. Start a host first (docs/host-api.md, "Test mode").`);
  process.exit(2);
}
if (info.fake !== true && !READONLY) {
  console.error(`${BASE.origin} isn't in test mode (its /_host/info has no "fake": true), so this suite would really ` +
    'power it off, erase disks and join networks. Start it in test mode, or pass --readonly.');
  process.exit(2);
}

/** Only on a host in test mode. */
const fakeOnly = () => (READONLY ? { skip: '--readonly' } : {});

async function reset(scenario = {}) {
  return ok(await post('/_host/fake/reset', scenario));
}

// ------------------------------------------------------------------- guard

describe('the header and origin guard', () => {
  it('without the header, /_host/info answers 404, so a page can\'t tell it\'s on WOrS', async () => {
    fails(await get('/_host/info', {}), 404);
  });

  it('without the header, every other GET answers 403', async () => {
    for (const path of GETS.slice(1)) fails(await get(path, {}), 403);
  });

  it('without the header, POSTs answer 403', async () => {
    for (const path of READONLY ? SAFE_POSTS : POSTS) fails(await post(path, {}, {}), 403);
  });

  it('the header must be exactly 1', async () => {
    for (const value of ['0', 'true', 'yes', '']) {
      fails(await get('/_host/info', { 'X-WOrS-Host': value }), 404);
      fails(await get('/_host/storage', { 'X-WOrS-Host': value }), 403);
    }
  });

  it('another origin is refused, even with the header', async () => {
    const origins = ['https://evil.example', 'null', `http://localhost:${Number(PORT) + 1}`,
      `http://localhost.evil.example:${PORT}`, `https://localhost:${PORT}`];
    for (const Origin of origins) {
      fails(await get('/_host/info', { ...H, Origin }), 404);
      for (const path of GETS.slice(1)) fails(await get(path, { ...H, Origin }), 403);
      for (const path of SAFE_POSTS) fails(await post(path, {}, { ...H, Origin }), 403);
    }
  });

  it('the host\'s own origin is allowed', async () => {
    for (const Origin of [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]) {
      checkInfo(ok(await get('/_host/info', { ...H, Origin })));
    }
  });

  it('a CORS preflight is never approved', async () => {
    for (const path of [...GETS, ...POSTS, '/_host/nope', '/']) {
      const res = await request('OPTIONS', path, {
        headers: {
          Origin: 'https://evil.example',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'x-wors-host, content-type',
        },
      });
      assert.equal(res.status, 403, `OPTIONS ${path} answered ${res.status}`);
      noCors(res);
    }
  });

  it('no answer carries CORS headers', async () => {
    noCors(await get('/_host/info'));
    noCors(await get('/_host/info', { ...H, Origin: 'https://evil.example' }));
    noCors(await get('/_host/network'));
    noCors(await get('/'));
  });

  it('an unknown endpoint is 404, with or without the header', async () => {
    fails(await get('/_host/nope'), 404);
    fails(await get('/_host/nope', {}), 404);
    fails(await post('/_host/nope', {}), 404);
    fails(await get('/_host/info/extra'), 404);
  });

  it('the wrong method is 404 or 405', async () => {
    for (const path of POSTS) fails(await get(path), 404, 405);
    for (const path of GETS) fails(await post(path, {}), 404, 405);
  });
});

// ------------------------------------------------------------ static files

/** Sends raw bytes and gives back the status of the first answer (0 if the host just hangs up). */
function rawStatus(text) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: BASE.hostname, port: Number(PORT) }, () => socket.write(text));
    let got = '';
    socket.setTimeout(10000, () => { socket.destroy(); reject(new Error('no answer')); });
    socket.on('data', (c) => { got += c.toString('latin1'); if (got.includes('\r\n')) socket.destroy(); });
    socket.on('close', () => resolve(Number((/^HTTP\/1\.[01] (\d{3})/.exec(got) || [])[1] || 0)));
    socket.on('error', reject);
  });
}

describe('the host answers only to its own names (DNS rebinding)', () => {
  const ask = (path, host, head = '') => rawStatus(`GET ${path} HTTP/1.1\r\n${host === null ? '' : `Host: ${host}\r\n`}${head}\r\n`);

  it('localhost and 127.0.0.1 on its port are served', async () => {
    for (const host of [`localhost:${PORT}`, `127.0.0.1:${PORT}`]) assert.equal(await ask('/', host), 200, host);
  });

  it('any other Host, or none, is 421', async () => {
    for (const host of ['evil.com', `evil.com:${PORT}`, `127.0.0.1.nip.io:${PORT}`, `localhost.evil.com:${PORT}`, 'localhost:1', null]) {
      for (const [path, head] of [['/', ''], ['/_host/info', 'X-WOrS-Host: 1\r\n']]) {
        assert.equal(await ask(path, host, head), 421, `${path} with ${host === null ? 'no Host' : host}`);
      }
    }
  });
});

describe('the engine\'s network and files are not for network clients', () => {
  it('CONNECT is refused, with or without the header', async () => {
    for (const head of ['', 'X-WOrS-Host: 1\r\n']) {
      const status = await rawStatus(`CONNECT 127.0.0.1:${PORT} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\n${head}\r\n`);
      assert.ok(status === 0 || status >= 400, `CONNECT answered ${status}`);
    }
  });

  it('GET /_host/dns is 404, with or without the header', async () => {
    for (const headers of [{}, H]) assert.equal((await request('GET', '/_host/dns?name=example.org', { headers })).status, 404);
  });

  it('/_host/state/ is not there: GET is 404, and nothing can be written', async () => {
    for (const headers of [{}, H]) {
      assert.equal((await request('GET', '/_host/state/', { headers })).status, 404);
      for (const method of ['PUT', 'DELETE']) {
        const status = (await request(method, '/_host/state/probe', { headers, body: 'x' })).status;
        assert.ok(status >= 400, `${method} answered ${status}`);
      }
    }
  });
});

describe('static files', () => {
  it('/ is WOrS', async () => {
    const res = await get('/', {});
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /^text\/html\b/);
    assert.match(res.text, /<html/i);
    const index = await get('/index.html', {});
    assert.equal(index.status, 200);
    assert.equal(index.text, res.text);
  });

  it('needs no header and no origin check, and isn\'t cached', async () => {
    const res = await get('/os/kernel.js', { Origin: 'https://evil.example' });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['cache-control']), /no-cache|no-store/);
  });

  it('serves the right content types', async () => {
    const types = {
      '/os/kernel.js': /^(text|application)\/javascript\b/,
      '/sw.js': /^(text|application)\/javascript\b/,
      '/os/theme.css': /^text\/css\b/,
      '/os/icon.svg': /^image\/svg\+xml\b/,
      '/extension/manifest.json': /^application\/json\b/,
    };
    for (const [path, type] of Object.entries(types)) {
      const res = await get(path, {});
      assert.equal(res.status, 200, path);
      assert.match(String(res.headers['content-type']), type, `${path}: ${res.headers['content-type']}`);
    }
  });

  it('ignores the query string', async () => {
    assert.equal((await get('/index.html?v=1&x', {})).status, 200);
  });

  it('answers HEAD without a body', async () => {
    const res = await request('HEAD', '/index.html');
    assert.equal(res.status, 200);
    assert.equal(res.text, '');
    assert.match(String(res.headers['content-type']), /^text\/html\b/);
  });

  it('a missing file is 404', async () => {
    assert.equal((await get('/no-such-file-' + Date.now() + '.js', {})).status, 404);
  });

  it('never serves anything outside its folder', async () => {
    for (const path of ['/../../../../../../etc/passwd', '/%2e%2e/%2e%2e/%2e%2e/%2e%2e/etc/passwd',
      '/os/..%2f..%2f..%2f..%2f..%2fetc/passwd', '/..\\..\\..\\..\\etc\\passwd']) {
      const res = await get(path, {});
      assert.ok([301, 400, 403, 404].includes(res.status), `${path} answered ${res.status}`);
      assert.doesNotMatch(res.text, /root:.*:0:0:/);
    }
  });
});

// -------------------------------------------------------------------- info

describe('GET /_host/info', () => {
  it('says what the host is', async () => {
    const res = await get('/_host/info');
    isJson(res);
    checkInfo(ok(res));
  });

  it('is in test mode', fakeOnly(), async () => {
    assert.equal(info.fake, true);
    assert.equal(info.kind, 'bare-metal');
    assert.equal(info.update, true);
    assert.equal(info.storage, true);
    assert.equal(info.network, true);
  });
});

describe('GET shapes on this host', () => {
  it('/_host/storage', { skip: !READONLY && 'covered in test mode' }, async () => {
    const res = await get('/_host/storage');
    if (res.status === 200) checkStorage(res.json); else fails(res, 500, 501);
  });

  it('/_host/network and /_host/network/wifi', { skip: !READONLY && 'covered in test mode' }, async () => {
    const res = await get('/_host/network');
    if (res.status !== 200) return fails(res, 500, 501, 503);
    checkNetwork(res.json);
    const list = await get('/_host/network/wifi');
    if (res.json.wifi) checkWifiList(ok(list)); else fails(list, 404, 501);
  });
});

// ------------------------------------------------------------- request bodies

describe('request bodies', fakeOnly(), () => {
  before(() => reset());

  it('bad JSON is 400', async () => {
    for (const path of SAFE_POSTS) {
      fails(await post(path, '{"tag": ', { ...H, 'Content-Type': 'application/json' }), 400);
      fails(await post(path, 'not json', H), 400);
    }
  });

  it('a body that isn\'t a JSON object is 400', async () => {
    for (const path of SAFE_POSTS) {
      for (const body of ['[]', '"v1.2.3"', '42', 'null']) fails(await post(path, body, H), 400);
    }
  });

  it('a body over 4 KB is refused', async () => {
    const big = JSON.stringify({ ssid: 'x'.repeat(5000) });
    fails(await post('/_host/network/connect', big, H), 400, 413);
  });
});

// ------------------------------------------------------------------- power

describe('power', fakeOnly(), () => {
  before(() => reset());

  for (const action of ['poweroff', 'reboot']) {
    it(`POST /_host/${action} answers 202 first`, async () => {
      assert.deepEqual(ok(await post(`/_host/${action}`), 202), { ok: true, action });
    });
  }

  it('in test mode, nothing switches off: the host records it instead', async () => {
    await new Promise((r) => setTimeout(r, 1000));
    const state = ok(await get('/_host/fake'));
    assert.deepEqual(state.power, ['poweroff', 'reboot']);
    checkInfo(ok(await get('/_host/info')));
  });
});

// ----------------------------------------------------------------- updates

describe('updates', fakeOnly(), () => {
  before(() => reset());

  it('a tag that doesn\'t look like v1.2.3 is 400', async () => {
    for (const body of [{}, { tag: '1.2.3' }, { tag: 'v1.2' }, { tag: 'v1.2.3-beta' }, { tag: 'v1.2.3\n' },
      { tag: '../v1.2.3' }, { tag: 123 }, { tag: ['v1.2.3'] }]) {
      fails(await post('/_host/update', body), 400);
    }
  });

  it('a failed download is 502 (in test mode: v0.0.0)', async () => {
    fails(await post('/_host/update', { tag: 'v0.0.0' }), 502);
    assert.equal(ok(await get('/_host/info')).updated, false);
  });

  it('installs a release, and info says so', async () => {
    assert.deepEqual(ok(await post('/_host/update', { tag: 'v1.2.3' })), { ok: true, installed: 'v1.2.3', version: '1.2.3' });
    const now = ok(await get('/_host/info'));
    assert.equal(now.version, '1.2.3');
    assert.equal(now.builtin, info.builtin);
    assert.equal(now.updated, true);
  });

  it('one install at a time: another is 409', async () => {
    const [a, b] = await Promise.all([
      post('/_host/update', { tag: 'v1.2.4' }),
      new Promise((r) => setTimeout(r, 200)).then(() => post('/_host/update', { tag: 'v1.2.5' })),
    ]);
    assert.deepEqual(ok(a), { ok: true, installed: 'v1.2.4', version: '1.2.4' });
    fails(b, 409);
  });

  it('rollback goes back to the built-in copy', async () => {
    assert.deepEqual(ok(await post('/_host/rollback')), { ok: true, version: info.builtin });
    const now = ok(await get('/_host/info'));
    assert.equal(now.updated, false);
    assert.equal(now.version, info.builtin);
  });
});

// ----------------------------------------------------------------- storage

describe('storage', fakeOnly(), () => {
  let status;
  const option = (mode) => status.options.find((o) => o.mode === mode);

  before(async () => {
    await reset();
    status = ok(await get('/_host/storage'));
  });

  it('a live stick offers its free space, then another disk', () => {
    checkStorage(status);
    assert.equal(status.live, true);
    assert.equal(status.persistent, false);
    assert.equal(status.pending, null);
    assert.deepEqual(status.medium, { device: '/dev/sdb', model: 'WOrS Fake Stick', size: 32 * GiB, removable: true, transport: 'usb' });
    assert.deepEqual(status.options.map((o) => [o.mode, o.device]), [['free-space', '/dev/sdb'], ['erase-disk', '/dev/sda']]);
    assert.equal(option('free-space').free, 30 * GiB);
    assert.deepEqual(
      { ...option('erase-disk'), confirm_token: undefined },
      { device: '/dev/sda', model: 'WOrS Fake SSD', size: 512 * GiB, removable: false, transport: 'sata', mode: 'erase-disk', erases: true, confirm_token: undefined },
    );
    assert.notEqual(option('free-space').confirm_token, option('erase-disk').confirm_token);
  });

  it('listing again gives the same tokens', async () => {
    assert.deepEqual(ok(await get('/_host/storage')), status);
  });

  it('a bad mode, or no confirm_token, is 400', async () => {
    const t = option('free-space').confirm_token;
    fails(await post('/_host/storage/enable', { mode: 'format', device: '/dev/sdb', confirm_token: t }), 400);
    fails(await post('/_host/storage/enable', { device: '/dev/sdb', confirm_token: t }), 400);
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sdb' }), 400);
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sdb', confirm_token: '' }), 400);
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sdb', confirm_token: 42 }), 400);
  });

  it('a device that isn\'t offered for that mode is 404', async () => {
    const t = option('erase-disk').confirm_token;
    fails(await post('/_host/storage/enable', { mode: 'erase-disk', device: '/dev/sdc', confirm_token: t }), 404);
    fails(await post('/_host/storage/enable', { mode: 'erase-disk', device: '/dev/sdb', confirm_token: t }), 404);
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sda', confirm_token: t }), 404);
  });

  it('a token that doesn\'t match is 409, and nothing changes', async () => {
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sdb', confirm_token: option('erase-disk').confirm_token }), 409);
    fails(await post('/_host/storage/enable', { mode: 'erase-disk', device: '/dev/sda', confirm_token: 'made-up' }), 409);
    assert.deepEqual(ok(await get('/_host/storage')), status);
  });

  it('a disk swapped after listing is never erased', async () => {
    const old = option('erase-disk');
    await reset({ disks: 'swapped' });
    const swapped = ok(await get('/_host/storage'));
    const now = swapped.options.find((o) => o.mode === 'erase-disk');
    assert.equal(now.device, old.device);
    assert.notEqual(now.confirm_token, old.confirm_token, 'a different disk behind /dev/sda needs a different token');
    fails(await post('/_host/storage/enable', { mode: 'erase-disk', device: '/dev/sda', confirm_token: old.confirm_token }), 409);
    assert.equal(ok(await get('/_host/storage')).pending, null);
  });

  it('keeping files in the free space: 202, then pending until a reboot', async () => {
    await reset();
    status = ok(await get('/_host/storage'));
    const o = option('free-space');
    assert.deepEqual(ok(await post('/_host/storage/enable', { mode: o.mode, device: o.device, confirm_token: o.confirm_token }), 202),
      { ok: true, device: '/dev/sdb3', reboot: true });
    const after = ok(await get('/_host/storage'));
    checkStorage(after);
    assert.deepEqual(after.pending, { device: '/dev/sdb3', reboot: true });
    assert.equal(after.persistent, false);
    assert.deepEqual(after.options, []);
  });

  it('once pending, enabling again is 409', async () => {
    const o = option('erase-disk');
    fails(await post('/_host/storage/enable', { mode: o.mode, device: o.device, confirm_token: o.confirm_token }), 409);
  });

  it('erasing another disk: 202 with its new partition', async () => {
    await reset();
    status = ok(await get('/_host/storage'));
    const o = option('erase-disk');
    assert.deepEqual(ok(await post('/_host/storage/enable', { mode: o.mode, device: o.device, confirm_token: o.confirm_token }), 202),
      { ok: true, device: '/dev/sda1', reboot: true });
    assert.deepEqual(ok(await get('/_host/storage')).pending, { device: '/dev/sda1', reboot: true });
  });

  it('already persistent: says where, offers nothing, and enabling is 409', async () => {
    await reset({ storage: 'persistent' });
    const s = ok(await get('/_host/storage'));
    checkStorage(s);
    assert.equal(s.persistent, true);
    assert.deepEqual(s.persistence, { device: '/dev/sdb3', size: 30 * GiB, free: 29 * GiB });
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sdb', confirm_token: 'x' }), 409);
  });

  it('installed: not live, no medium, nothing to offer', async () => {
    await reset({ storage: 'installed' });
    const s = ok(await get('/_host/storage'));
    checkStorage(s);
    assert.deepEqual([s.live, s.persistent, s.medium, s.options], [false, false, null, []]);
    fails(await post('/_host/storage/enable', { mode: 'free-space', device: '/dev/sdb', confirm_token: 'x' }), 404);
  });
});

// ----------------------------------------------------------------- network

const PASSWORD = 'correct horse';

async function wifiList() {
  const body = ok(await get('/_host/network/wifi'));
  checkWifiList(body);
  return body.networks;
}
const find = (list, ssid) => list.find((n) => n.ssid === ssid);

describe('network', fakeOnly(), () => {
  before(() => reset());

  it('connected to Wi-Fi', async () => {
    const n = ok(await get('/_host/network'));
    checkNetwork(n);
    assert.deepEqual(n, {
      state: 'wifi', connectivity: 'full', internet: true, wired: null,
      wifi: { device: 'wlan0', connected: true, ssid: 'Home', signal: 72, security: 'WPA2' },
    });
  });

  it('networks in range: connected first, then saved, then by signal', async () => {
    const list = await wifiList();
    assert.deepEqual(list.map((n) => n.ssid), ['Home', 'Office', 'Cafe', 'Faraway']);
    assert.deepEqual(list[0], { ssid: 'Home', signal: 72, security: 'WPA2', secure: true, active: true, saved: true });
    assert.deepEqual(find(list, 'Cafe'), { ssid: 'Cafe', signal: 40, security: '', secure: false, active: false, saved: false });
    assert.ok(!find(list, 'Old Place'), 'a saved network out of range isn\'t listed');
  });

  it('?rescan=1 scans again', async () => {
    const body = ok(await get('/_host/network/wifi?rescan=1'));
    checkWifiList(body);
    assert.equal(body.networks.length, 4);
  });

  it('a bad SSID or password is 400', async () => {
    const bad = [
      {}, { ssid: '' }, { ssid: 42 }, { ssid: null }, { ssid: 'x'.repeat(33) },
      { ssid: 'é'.repeat(17) }, // 34 bytes: the limit is in bytes, not characters
      { ssid: 'Office\n' }, { ssid: 'Off\u0000ice' },
      { ssid: 'Office', password: 'p'.repeat(65) }, { ssid: 'Office', password: 'line\nbreak' }, { ssid: 'Office', password: 7 },
    ];
    for (const body of bad) fails(await post('/_host/network/connect', body), 400);
  });

  it('a 32-byte SSID is fine, it just isn\'t in range: 404', async () => {
    fails(await post('/_host/network/connect', { ssid: 'é'.repeat(16) }), 404);
    fails(await post('/_host/network/connect', { ssid: 'Nowhere', password: PASSWORD }), 404);
  });

  it('a saved network out of range is 404', async () => {
    fails(await post('/_host/network/connect', { ssid: 'Old Place' }), 404);
  });

  it('a network that won\'t connect is 502', async () => {
    fails(await post('/_host/network/connect', { ssid: 'Faraway' }), 502);
  });

  it('a secured network without a password is 401, and isn\'t saved', async () => {
    assert.equal(fails(await post('/_host/network/connect', { ssid: 'Office' }), 401), 'this network needs a password');
    assert.equal(find(await wifiList(), 'Office').saved, false);
  });

  it('a wrong password is 401, and isn\'t saved', async () => {
    assert.equal(fails(await post('/_host/network/connect', { ssid: 'Office', password: 'wrong' }), 401), 'wrong password');
    assert.equal(find(await wifiList(), 'Office').saved, false);
    assert.equal(ok(await get('/_host/network')).wifi.ssid, 'Home', 'still on Home');
  });

  it('the right password connects, answers the new status, and saves it', async () => {
    const res = ok(await post('/_host/network/connect', { ssid: 'Office', password: PASSWORD }));
    assert.equal(res.ok, true);
    const { ok: _, ...status } = res;
    checkNetwork(status);
    assert.equal(status.state, 'wifi');
    assert.equal(status.wifi.ssid, 'Office');
    assert.equal(status.wifi.signal, 55);
    const list = await wifiList();
    assert.equal(list[0].ssid, 'Office');
    assert.equal(list[0].active, true);
    assert.equal(list[0].saved, true);
    assert.equal(find(list, 'Home').active, false);
  });

  it('a wrong new password for a saved network leaves it saved as it was', async () => {
    fails(await post('/_host/network/connect', { ssid: 'Home', password: 'typo' }), 401);
    assert.equal(find(await wifiList(), 'Home').saved, true);
    assert.equal(ok(await post('/_host/network/connect', { ssid: 'Home' })).wifi.ssid, 'Home', 'the saved password still works');
  });

  it('an open network needs no password', async () => {
    const res = ok(await post('/_host/network/connect', { ssid: 'Cafe' }));
    assert.equal(res.wifi.ssid, 'Cafe');
    assert.equal(res.wifi.security, '');
  });

  it('disconnect leaves the network, which stays saved', async () => {
    const res = ok(await post('/_host/network/disconnect'));
    assert.equal(res.ok, true);
    const { ok: _, ...status } = res;
    checkNetwork(status);
    assert.equal(status.state, 'offline');
    assert.equal(status.internet, false);
    assert.deepEqual(status.wifi, { device: 'wlan0', connected: false, ssid: null, signal: null });
    assert.equal(find(await wifiList(), 'Cafe').saved, true);
    assert.equal(ok(await post('/_host/network/disconnect')).state, 'offline', 'disconnecting twice is fine');
  });

  it('forget deletes a saved network, even one out of range', async () => {
    assert.deepEqual(ok(await post('/_host/network/forget', { ssid: 'Old Place' })), { ok: true, forgotten: 1 });
    fails(await post('/_host/network/forget', { ssid: 'Old Place' }), 404);
    fails(await post('/_host/network/forget', { ssid: 'Never Saved' }), 404);
  });

  it('forgetting the connected network disconnects', async () => {
    ok(await post('/_host/network/connect', { ssid: 'Home' }));
    assert.deepEqual(ok(await post('/_host/network/forget', { ssid: 'Home' })), { ok: true, forgotten: 1 });
    assert.equal(ok(await get('/_host/network')).wifi.connected, false);
    assert.equal(find(await wifiList(), 'Home').saved, false);
  });

  it('forget with a bad SSID is 400', async () => {
    for (const body of [{}, { ssid: '' }, { ssid: 1 }, { ssid: 'x'.repeat(33) }]) fails(await post('/_host/network/forget', body), 400);
  });

  it('a cable wins', async () => {
    await reset({ network: 'wired' });
    const n = ok(await get('/_host/network'));
    checkNetwork(n);
    assert.deepEqual(n, {
      state: 'wired', connectivity: 'full', internet: true,
      wired: { device: 'eth0', connection: 'Wired connection 1' },
      wifi: { device: 'wlan0', connected: false, ssid: null, signal: null },
    });
  });

  it('no Wi-Fi hardware: wifi is null, and Wi-Fi endpoints are 404', async () => {
    await reset({ network: 'no-wifi' });
    const n = ok(await get('/_host/network'));
    checkNetwork(n);
    assert.deepEqual(n, { state: 'offline', connectivity: 'none', internet: false, wired: null, wifi: null });
    fails(await get('/_host/network/wifi'), 404, 501);
    fails(await post('/_host/network/disconnect'), 404);
    fails(await post('/_host/network/connect', { ssid: 'Home', password: PASSWORD }), 404);
    fails(await post('/_host/network/forget', { ssid: 'Home' }), 404);
  });

  it('NetworkManager not running is 503', async () => {
    await reset({ network: 'no-networkmanager' });
    fails(await get('/_host/network'), 503);
    fails(await get('/_host/network/wifi'), 503);
    fails(await post('/_host/network/connect', { ssid: 'Home' }), 503);
    fails(await post('/_host/network/disconnect'), 503);
  });
});

// ------------------------------------------------------------------- test mode

describe('test mode itself', fakeOnly(), () => {
  it('needs the header like everything else', async () => {
    fails(await get('/_host/fake', {}), 403);
    fails(await post('/_host/fake/reset', {}, {}), 403);
  });

  it('an unknown scenario is 400', async () => {
    fails(await post('/_host/fake/reset', { storage: 'floppy' }), 400);
    fails(await post('/_host/fake/reset', { weather: 'rain' }), 400);
  });

  it('reset puts the fake machine back as it started', async () => {
    const state = await reset();
    assert.deepEqual(state, { ok: true, scenario: { storage: 'live', network: 'wifi', disks: 'original' }, power: [] });
    assert.deepEqual(ok(await get('/_host/fake')), state);
  });
});
