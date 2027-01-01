// The Nostr backend, against a relay in this process. Nothing here leaves the computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { relayUrl, theirRelays, refusal, wrap, unwrap } from '../os/chat/nostr.js';
import nostr, { tools } from './chat/nostr.js';
import { contract } from './chat/contract.js';
import { machine, until } from './chat/machine.js';
import { startRelay } from './chat/relay.js';

const { nip44, nip19, generateSecretKey, getPublicKey, finalizeEvent, getEventHash, utils: { bytesToHex, hexToBytes } } = tools;
const T = { timeout: 30000 };
const npub = nip19.npubEncode(getPublicKey(generateSecretKey()));

async function twoRelays(options = {}) {
  const relays = [await startRelay(options), await startRelay(options)];
  const answers = { relays: relays.map((r) => r.url) };
  return { backend: nostr, relays, answers: [answers, answers], stranger: npub };
}
contract('nostr', twoRelays);
contract('nostr', () => twoRelays({ auth: true }), 'nostr, on relays that only show you your own');

async function pair(options) {
  const s = await twoRelays(options);
  const ada = machine({ nostr }), grace = machine({ nostr });
  await ada.turnOn('nostr', s.answers[0]); await grace.turnOn('nostr', s.answers[1]);
  await ada.boot(); await grace.boot();
  const g = await ada.add('nostr', grace.address, 'Grace'), a = await grace.add('nostr', ada.address, 'Ada');
  return { ...s, ada, grace, g, a };
}
const keyOf = (m) => hexToBytes(m.account.secret);
const now = () => Math.floor(Date.now() / 1000);
const quiet = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const refused = async (m) => (await m.store.status())?.refused || 0;

/* --------------------------------------------------------- encryption */

test('NIP-44: every published test vector', async () => {
  const text = await readFile(new URL('./fixtures/nip44.vectors.json', import.meta.url), 'utf8');
  // The checksum printed in NIP-44 itself, so these are the real vectors.
  assert.equal(createHash('sha256').update(text).digest('hex'), '269ed0f69e4c192512cc779e78c555090cebc7c785b609e338a62afc3ce25040');
  const { valid, invalid } = JSON.parse(text).v2;
  const { getConversationKey, calcPaddedLen } = nip44.v2.utils;
  const { encrypt, decrypt } = nip44.v2;
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  let n = 0;
  for (const v of valid.get_conversation_key) { assert.equal(bytesToHex(getConversationKey(hexToBytes(v.sec1), v.pub2)), v.conversation_key); n++; }
  for (const [len, padded] of valid.calc_padded_len) { assert.equal(calcPaddedLen(len), padded); n++; }
  for (const v of valid.encrypt_decrypt) {
    const key = getConversationKey(hexToBytes(v.sec1), getPublicKey(hexToBytes(v.sec2)));
    assert.equal(bytesToHex(key), v.conversation_key);
    assert.equal(encrypt(v.plaintext, key, hexToBytes(v.nonce)), v.payload);
    assert.equal(decrypt(v.payload, key), v.plaintext); n++;
  }
  for (const v of valid.encrypt_decrypt_long_msg) {
    const plain = v.pattern.repeat(v.repeat), payload = encrypt(plain, hexToBytes(v.conversation_key), hexToBytes(v.nonce));
    assert.equal(sha(plain), v.plaintext_sha256); assert.equal(sha(payload), v.payload_sha256);
    assert.equal(decrypt(payload, hexToBytes(v.conversation_key)), plain); n++;
  }
  for (const v of invalid.get_conversation_key) { assert.throws(() => getConversationKey(hexToBytes(v.sec1), v.pub2), () => true, v.note); n++; }
  for (const v of invalid.decrypt) { assert.throws(() => decrypt(v.payload, hexToBytes(v.conversation_key)), () => true, v.note); n++; }
  assert.equal(n, 35 + 24 + 10 + 3 + 8 + 12);
});

test('an envelope shows the relay who it is for, and nothing about who sent it', () => {
  const ada = generateSecretKey(), grace = getPublicKey(generateSecretKey());
  const { event } = wrap(ada, grace, { id: '1', text: 'the moth is taped into the logbook', at: new Date().toISOString() });
  const seen = JSON.stringify(event);
  assert.ok(seen.includes(grace)); assert.ok(!seen.includes(getPublicKey(ada))); assert.ok(!seen.includes('moth'));
  assert.ok(event.created_at <= now() && event.created_at > now() - 2 * 86400 - 5);
  const again = wrap(ada, grace, { id: '1', text: 'x', at: new Date().toISOString() });
  assert.notEqual(again.event.pubkey, event.pubkey, 'each envelope has a key of its own');
});

/* ------------------------------------------------- what can go wrong */

test('request, then accept', T, async () => {
  const s = await twoRelays(), ada = machine({ nostr }), grace = machine({ nostr });
  await ada.turnOn('nostr', s.answers[0]); await grace.turnOn('nostr', s.answers[1]);
  await ada.boot(); await grace.boot();
  const g = await ada.add('nostr', grace.address, 'Grace');
  await ada.store.queue(g, 'Hello from Ada');
  const p = await until(async () => (await grace.store.people())[0]);
  assert.equal(p.state, 'request'); assert.equal(p.key, getPublicKey(keyOf(ada))); assert.match(p.name, /^npub1/);
  const a = await grace.store.accept(p, 'Ada');
  await grace.store.queue(a, 'Hello back'); // Ada's address came with the message and names no relays: they are looked up
  await until(async () => (await ada.texts('grace')).includes('Hello back'));
});

test('a tampered message is refused, and cannot hide the real one', T, async () => {
  const { ada, grace, relays } = await pair();
  const { event } = wrap(keyOf(ada), getPublicKey(keyOf(grace)), { id: 't', text: 'Pay Ada 5', at: new Date().toISOString() });
  const broken = { ...event, content: event.content.slice(0, 60) + (event.content[60] === 'A' ? 'B' : 'A') + event.content.slice(61) };
  relays[0].put(broken);
  await until(async () => (await refused(grace)) === 1, 'the refusal');
  assert.deepEqual(await grace.texts('ada'), []);
  relays[1].put(event); // same id, untouched, from the other relay
  await until(async () => (await grace.texts('ada')).length === 1);
  assert.deepEqual(await grace.texts('ada'), ['Pay Ada 5']);
});

test('broken insides are refused: changed text, forged sender, forged seal', T, async () => {
  const { ada, grace, relays } = await pair();
  const me = getPublicKey(keyOf(grace)), ad = getPublicKey(keyOf(ada)), mallory = generateSecretKey();
  const shut = (value, secret, to) => nip44.v2.encrypt(JSON.stringify(value), nip44.v2.utils.getConversationKey(secret, to));
  const envelope = (content) => { const k = generateSecretKey(); return finalizeEvent({ kind: 1059, created_at: now(), tags: [['p', me]], content: typeof content === 'string' ? content : shut(content, k, me) }, k); };
  const rumor = (pubkey, text) => { const r = { kind: 14, pubkey, created_at: now(), tags: [['p', me]], content: text }; r.id = getEventHash(r); return r; };
  const seal = (inner, secret = mallory) => finalizeEvent({ kind: 13, created_at: now(), tags: [], content: shut(inner, secret, me) }, secret);
  // Mallory signs the seal, but the message inside says it's from Ada.
  relays[0].put(envelope(seal(rumor(ad, 'I am Ada, honest'))));
  // Mallory's seal, relabelled as Ada's.
  relays[0].put(envelope({ ...seal(rumor(ad, 'me again')), pubkey: ad }));
  // The text doesn't match its id.
  relays[0].put(envelope(seal({ ...rumor(getPublicKey(mallory), 'a'), content: 'b' })));
  // Not encrypted at all.
  relays[0].put(envelope('hello'));
  await until(async () => (await refused(grace)) === 4, 'four refusals');
  assert.deepEqual(await grace.texts('ada'), []);
  assert.equal((await grace.store.people()).length, 1, 'and Mallory is not waiting either');
  assert.throws(() => unwrap(keyOf(grace), envelope(seal(rumor(ad, 'x')))), (e) => e.status === 403);
});

test('a duplicate is one message: from two relays, twice on one, and re-wrapped', T, async () => {
  const { ada, grace, g, relays } = await pair();
  await ada.store.queue(g, 'once');
  await until(async () => (await grace.texts('ada')).length === 1);
  await until(() => relays.every((r) => r.events.filter((e) => e.kind === 1059).length === 1), 'both relays to have it');
  for (const r of relays) for (const e of r.events.filter((x) => x.kind === 1059)) r.put(e);
  const m = { id: 'same', text: 'twice wrapped', at: new Date().toISOString() };
  for (const r of relays) r.put(wrap(keyOf(ada), getPublicKey(keyOf(grace)), m).event);
  await until(async () => (await grace.texts('ada')).length === 2);
  await quiet();
  await grace.quit(); await grace.boot(); await quiet();
  assert.deepEqual(await grace.texts('ada'), ['once', 'twice wrapped']);
  // Even if what we remembered is lost, the conversation itself says it's there.
  await grace.quit(); await grace.fs.rm('/home/user/Chat/.state'); await grace.boot(); await quiet(500);
  assert.equal((await grace.texts('ada')).length, 2);
});

test('one relay down: messages still get through, and it is tried again', T, async () => {
  const { ada, grace, g, relays } = await pair();
  await relays[0].stop();
  const st = await until(async () => { const s = await grace.store.status(); return s?.backends.nostr?.connected === 1 && s; }, 'the status to say so');
  assert.equal(st.backends.nostr.servers.find((x) => x.url === relays[0].url).status, 503);
  await ada.store.queue(g, 'through the other one');
  await until(async () => (await grace.texts('ada')).length === 1);
  assert.equal((await ada.store.messages(g))[0].detail, '1 of 2 relays took it');
  await relays[0].start();
  grace.chat.wake();
  await until(async () => (await grace.store.status()).backends.nostr?.connected === 2, 'both again');
});

test('both relays down: messages wait, then go in order', T, async () => {
  const { ada, grace, g, relays } = await pair();
  for (const r of relays) await r.stop();
  for (const t of ['one', 'two']) { await ada.store.queue(g, t); await quiet(10); }
  const w = await until(async () => (await ada.store.outbox()).find((x) => x.status === 503));
  assert.equal(w.state, 'waiting');
  for (const r of relays) await r.start();
  ada.chat.wake(); grace.chat.wake();
  await until(async () => (await grace.texts('ada')).length === 2, 'both messages');
  assert.deepEqual(await grace.texts('ada'), ['one', 'two']);
});

test('a backlog bigger than a relay hands over at once arrives whole', T, async () => {
  const { ada, grace, relays } = await pair({ page: 10 });
  await grace.quit();
  for (let i = 0; i < 35; i++) relays[0].put(wrap(keyOf(ada), getPublicKey(keyOf(grace)), { id: String(i), text: `m${i}`, at: new Date(Date.now() - 60000 + i * 1000).toISOString() }).event);
  await grace.boot();
  await until(async () => (await grace.texts('ada')).length === 35, 'all 35');
  assert.deepEqual(await grace.texts('ada'), [...Array(35).keys()].map((i) => `m${i}`));
});

test('a relay is read again from where a stranger ran out of room, however long you take to answer', T, async () => {
  const s = await twoRelays(), grace = machine({ nostr }), key = generateSecretKey(), file = '/home/user/Chat/.state/nostr.json';
  const url = s.relays[0].url, mark = async () => (await grace.store.readJson(file, {})).synced?.[url];
  await grace.turnOn('nostr', s.answers[1]);
  const before = now() - 100;
  await grace.store.writeJson(file, { synced: { [url]: before }, seen: {} });
  for (let i = 0; i < 23; i++) s.relays[0].put(wrap(key, getPublicKey(keyOf(grace)), { id: String(i), text: `m${i}`, at: new Date(Date.now() - 60000 + i * 1000).toISOString() }).event);
  await grace.boot();
  const p = await until(async () => { const x = (await grace.store.people())[0]; return x?.waiting === 20 && x; }, 'the first 20');
  await quiet(700);
  assert.equal(await mark(), before, 'three are still on the relay, so it is not read to the end');
  await grace.store.accept(p, 'Ada');
  await until(async () => (await grace.texts('ada')).length === 23, 'the other three');
  await until(async () => (await mark()) > before, 'the mark to move on');
});

test('refusals become statuses', T, async () => {
  assert.deepEqual(['pow: 28', 'blocked: no', 'rate-limited: slow', 'invalid: big', 'restricted: x', 'auth-required: x', 'error: x', 'what'].map(refusal), [428, 403, 429, 400, 403, 401, 502, 502]);
  const { ada, g, relays } = await pair();
  let say = 'rate-limited: slow down';
  for (const r of relays) r.options.accept = (e) => (e.kind === 1059 ? say : null);
  await ada.store.queue(g, 'hi');
  await until(async () => (await ada.store.outbox())[0]?.status === 429);
  say = 'blocked: not here';
  await until(async () => { const [x] = await ada.store.outbox(); return x?.state === 'failed' && x.status === 403; });
});

test('sending never shares a connection, or a key, with reading', T, async () => {
  const { ada, grace, g, relays } = await pair({ auth: true });
  await ada.store.queue(g, 'hi');
  await until(async () => (await grace.texts('ada')).length === 1);
  const me = getPublicKey(keyOf(ada));
  for (const r of relays) {
    const reading = new Set(r.log.filter((l) => l.type === 'REQ' && l.rest[1]['#p']?.includes(me)).map((l) => l.socket));
    const sending = r.log.filter((l) => l.type === 'EVENT' && l.rest[0].kind === 1059);
    assert.ok(reading.size && sending.length);
    for (const s of sending) {
      assert.ok(!reading.has(s.socket));
      assert.ok(!r.log.some((l) => l.socket === s.socket && l.type === 'AUTH' && l.rest[0].pubkey === me));
    }
  }
});

/* ---------------------------------------------------------- addresses */

test('addresses: npub, nprofile, and a secret key is turned away', () => {
  const key = getPublicKey(generateSecretKey());
  const long = nip19.nprofileEncode({ pubkey: key, relays: ['wss://relay.example.org'] });
  for (const a of [nip19.npubEncode(key), `nostr:${nip19.npubEncode(key)}`, long, ` nostr:${long}\n`]) assert.equal(nostr.parse(a).key, key);
  assert.throws(() => nostr.parse(nip19.nsecEncode(generateSecretKey())), /secret key/);
  for (const bad of ['', 'hello', 'npub1xyz', nip19.noteEncode(key)]) assert.throws(() => nostr.parse(bad), (e) => e.status === 400);
});

test('other people cannot point WOrS at this computer or network', async () => {
  assert.deepEqual(theirRelays(['ws://127.0.0.1:1', 'wss://127.0.0.1', 'wss://192.168.1.1', 'wss://[::1]', 'wss://localhost', 'wss://nas.local', 'wss://router', 'wss://2130706433', 'http://example.org', 'wss://u:p@example.org', 'wss://ok.example.org']), ['wss://ok.example.org']);
  assert.equal(theirRelays([...Array(9).keys()].map((i) => `wss://r${i}.example.org`)).length, 4);
  assert.deepEqual(theirRelays(['ws://127.0.0.1:1'], ['ws://127.0.0.1:1']), ['ws://127.0.0.1:1'], 'unless you picked it yourself');
  assert.equal(relayUrl('relay.example.org'), 'wss://relay.example.org');
  assert.equal(relayUrl('ws://relay.example.org'), null);
  assert.throws(() => nostr.setUp({ relays: ['wss://one.example.org'] }), /two/);

  const s = await twoRelays(), trap = await startRelay(), ada = machine({ nostr });
  await ada.turnOn('nostr', s.answers[0]); await ada.boot();
  const g = await ada.add('nostr', nip19.nprofileEncode({ pubkey: getPublicKey(generateSecretKey()), relays: [trap.url] }), 'Trap');
  await ada.store.queue(g, 'hi');
  await until(async () => (await ada.store.outbox())[0]?.status === 404);
  assert.ok(!ada.sockets.includes(trap.url));
});

test('a backup brings the same address back', () => {
  const relays = ['wss://a.example.org', 'wss://b.example.org'], one = nostr.setUp({ relays });
  assert.equal(nostr.address(nostr.setUp({ relays, secret: one.secret })), nostr.address(one));
  assert.throws(() => nostr.setUp({ relays, secret: 'nope' }), (e) => e.status === 400);
});
