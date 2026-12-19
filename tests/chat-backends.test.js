// Installing a backend: what's pinned, what's checked, and what Chat does without it.
// npm is faked here. tests/browser/chat.spec.js does it with the real installer.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import catalog from '../os/chat/catalog.js';
import { chatBackends } from '../os/chat/backends.js';
import { check } from '../os/chat/nostr.js';
import nostr, { entry, current, packageFile, sri, code, tools } from './chat/nostr.js';
import { machine, memoryFs, until, cleanUp } from './chat/machine.js';
import { startRelay } from './chat/relay.js';

afterEach(cleanUp);
const DIR = `/node_modules/${entry.package}`;
const status = (n) => (e) => e.status === n && !!e.statusText && e.message.length > 20;

/** A filesystem, and an npm that puts `files` in it. */
function computer({ entries, files = { 'package.json': packageFile('package.json').toString(), [entry.file]: code } } = {}) {
  const fs = memoryFs();
  fs.readBlob = async (p) => new Blob([await fs.read(p)]);
  const npm = {
    ROOT: '/node_modules', calls: [],
    sha512: async (blob) => sri(Buffer.from(await blob.arrayBuffer())),
    registry: async () => 'https://registry.npmjs.org/',
    ls: async () => (await fs.exists(`${DIR}/package.json`) ? [{ name: entry.package, version: JSON.parse(await fs.read(`${DIR}/package.json`)).version }] : []),
    async install(specs, { pins }) {
      npm.calls.push({ specs, pins });
      for (const [name, text] of Object.entries(files)) await fs.write(`${DIR}/${name}`, text);
      await fs.write('/var/lib/npm/world.json', '{}');
    },
  };
  return { fs, npm, backends: chatBackends({ fs, npm, ...(entries ? { entries } : {}) }) };
}

test('the catalog pins one exact copy of each package', () => {
  for (const [name, e] of Object.entries(catalog)) {
    assert.ok(e.package && e.file && e.name && e.license, name);
    for (const v of e.versions) {
      assert.match(v.version, /^\d+\.\d+\.\d+(-[\w.]+)?$/, 'a version, not a range');
      for (const k of ['integrity', 'fileIntegrity']) assert.match(v[k], /^sha512-[A-Za-z0-9+/]{86}==$/, k);
      assert.ok(v.size > 0 && v.unpacked > 0);
    }
  }
});

test('the copy these tests use is the copy WOrS installs', () => {
  // npm ci checks the package against this lock file, so its hash is the real tarball's.
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages[`node_modules/${entry.package}`];
  assert.equal(lock.version, current.version);
  assert.equal(lock.integrity, current.integrity);
  assert.equal(sri(packageFile(entry.file)), current.fileIntegrity);
  assert.equal(JSON.parse(packageFile('package.json')).license, entry.license);
});

test('installing asks npm for the pinned version and hash, and loading needs nothing but files', async () => {
  const { npm, backends } = computer();
  await assert.rejects(backends.load('nostr'), status(424));
  const offer = await backends.offer('nostr');
  assert.deepEqual(offer, { title: 'Nostr', package: 'nostr-tools', version: current.version, size: current.size, unpacked: current.unpacked, host: 'registry.npmjs.org', replaces: null });
  assert.equal(npm.calls.length, 0, 'looking and offering install nothing');
  await backends.install('nostr');
  assert.deepEqual(npm.calls, [{ specs: [`nostr-tools@${current.version}`], pins: { 'nostr-tools': { version: current.version, integrity: current.integrity, complete: true } } }]);
  assert.deepEqual(await backends.look('nostr'), { ok: true, version: current.version, update: false });
  const b = await backends.load('nostr');
  assert.equal(b.name, 'Nostr');
  assert.match(b.address(b.setUp({ relays: ['wss://a.example.org', 'wss://b.example.org'] })), /^nostr:nprofile1/);
});

test('a changed file is 422, an unknown version is 426, and half a package is 424', async () => {
  const { fs, backends } = computer();
  await backends.install('nostr');
  await backends.load('nostr');
  await fs.write(`${DIR}/${entry.file}`, `${code}\n// one more line`);
  await assert.rejects(backends.load('nostr'), status(422));
  await fs.write(`${DIR}/package.json`, '{"version":"99.0.0"}');
  await assert.rejects(backends.load('nostr'), status(426));
  assert.equal((await backends.offer('nostr')).replaces, '99.0.0');
  await fs.write(`${DIR}/package.json`, 'not json');
  await assert.rejects(backends.load('nostr'), status(426));
  await fs.rm(`${DIR}/${entry.file}`);
  await assert.rejects(backends.load('nostr'), status(424));
  await assert.rejects(backends.load('pigeon'), status(404));
});

test('an older version WOrS knows keeps working, and an update is offered, not made', async () => {
  const newer = { ...current, version: '99.0.0' };
  const { npm, backends } = computer({ entries: { nostr: { ...entry, versions: [newer, current] } } });
  await npm.install([], {});
  npm.calls.length = 0;
  assert.deepEqual(await backends.look('nostr'), { ok: true, version: current.version, update: true });
  await backends.load('nostr');
  assert.equal(npm.calls.length, 0);
});

test('a backend can be a whole package, without an adapter here', async () => {
  const script = "module.exports = { name: 'Pigeon', available: () => ({ ok: true }) };";
  const e = { name: 'Pigeon', package: entry.package, file: 'pigeon.js', versions: [{ version: '1.0.0', size: 1, unpacked: 1, integrity: 'sha512-x', fileIntegrity: sri(Buffer.from(script)) }] };
  const { backends } = computer({ entries: { pigeon: e }, files: { 'package.json': '{"version":"1.0.0"}', 'pigeon.js': script } });
  await backends.install('pigeon');
  assert.equal((await backends.load('pigeon')).name, 'Pigeon');
});

test('what someone typed is checked before anything is installed', () => {
  assert.deepEqual(check({ relays: ['a.example.org', 'wss://b.example.org/', 'wss://a.example.org'] }), { relays: ['wss://a.example.org', 'wss://b.example.org'], secret: undefined });
  assert.throws(() => check({ relays: ['wss://a.example.org'] }), status(400));
  assert.throws(() => check({ relays: ['http://a.example.org', 'wss://b.example.org'] }), status(400));
  assert.throws(() => check({ relays: ['wss://a.example.org', 'wss://b.example.org'], secret: 'nope' }), status(400));
});

test('without its package the service waits, and starts when the package is back', { timeout: 30000 }, async () => {
  const relays = [await startRelay(), await startRelay()];
  const { fs, backends } = computer();
  const ada = machine({ nostr: () => backends.load('nostr') }, { fs });
  ada.account = { on: true, ...nostr.setUp({ relays: relays.map((r) => r.url) }) };
  await ada.store.saveAccount('nostr', ada.account);
  const them = nostr.parse(tools.nip19.npubEncode(tools.getPublicKey(tools.generateSecretKey())));
  const grace = await ada.store.add('nostr', them, 'Grace');
  await ada.store.queue(grace, 'Hello');
  await ada.boot();
  await until(async () => (await ada.store.status())?.backends?.nostr?.problem?.status === 424, 'it to say what is missing');
  const item = await until(async () => (await ada.store.outbox()).find((m) => m.status), 'the message to be tried');
  assert.equal(item.state, 'waiting', 'it is not the message that failed');
  assert.equal(item.status, 424);
  assert.deepEqual(ada.sockets, []);
  assert.deepEqual(ada.errors, []);

  await backends.install('nostr');
  await until(async () => (await ada.store.status())?.backends?.nostr?.connected === 2, 'it to connect');
  assert.equal((await ada.store.status()).backends.nostr.problem, undefined);
});
