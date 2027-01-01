// Chat's rules, on a pretend network: one backend shaped like Nostr, and one
// that behaves like text messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contract } from './chat/contract.js';
import { fakeNetwork } from './chat/fake.js';
import { machine, until, memoryFs } from './chat/machine.js';
import { norm } from './chat/norm.js';
import { cleanText, linkParts, oneLine, slug, OUTBOX, PEOPLE, STATUS } from '../os/chat/store.js';
import { askFor } from '../apps/assistant/guides.js';

contract('fake', () => ({ backend: fakeNetwork().backend, answers: [{ me: 'ada1' }, { me: 'grace1' }], stranger: 'fake:someone' }));
contract('sms', () => ({ backend: fakeNetwork({ sms: true }).backend, answers: [{ me: '+15550100' }, { me: '+15550199' }], stranger: 'sms:+15550123' }));

const T = { timeout: 20000 };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function pair(options) {
  const net = fakeNetwork(options), name = options?.sms ? 'sms' : 'fake';
  const ada = machine({ [name]: net.backend }), grace = machine({ [name]: net.backend });
  await ada.turnOn(name, { me: 'ada1' }); await grace.turnOn(name, { me: 'grace1' });
  await ada.boot(); await grace.boot();
  const g = await ada.add(name, grace.address, 'Grace');
  return { net, ada, grace, g, end: async () => { await ada.quit(); await grace.quit(); } };
}

test('a stranger waits until accepted, and their folder takes the name you give', T, async () => {
  const { ada, grace, g, end } = await pair();
  await ada.store.queue(g, 'Hello, it is Ada');
  const p = await until(async () => (await grace.store.people())[0]);
  assert.equal(p.state, 'request');
  assert.deepEqual(grace.notes.map((n) => [n.kind, n.body]), [['request', 'Someone new wants to chat.']], "the notification doesn't quote a stranger");
  await assert.rejects(grace.store.queue(p, 'hi'), (e) => e.status === 403);
  await ada.store.queue(g, 'Still me');
  await until(async () => (await grace.texts(p.id)).length === 2);
  assert.equal(grace.notes.length, 1, 'one notification for one stranger');
  await grace.store.accept(p, 'Ada');
  assert.deepEqual(await grace.texts('ada'), ['Hello, it is Ada', 'Still me']);
  await ada.store.queue(g, 'Thanks');
  await until(async () => (await grace.texts('ada')).length === 3);
  assert.equal(grace.notes.at(-1).title, 'Ada');
  await end();
});

test('ignoring forgets someone; they can ask again', T, async () => {
  const { ada, grace, g, end } = await pair();
  await ada.store.queue(g, 'one');
  await grace.store.forget(await until(async () => (await grace.store.people())[0]));
  assert.deepEqual(await grace.store.people(), []);
  assert.equal([...grace.fs.files.keys()].filter((f) => f.endsWith('.jsonl')).length, 0);
  await ada.store.queue(g, 'two');
  await until(async () => (await grace.store.people())[0]?.state === 'request');
  await end();
});

test('only so many strangers can wait, and each can only say so much', T, async () => {
  const { net, grace, end } = await pair();
  const from = (who, id) => net.deliver('grace1', { type: 'message', id, from: who, address: `fake:${who}`, short: who, text: id, at: new Date().toISOString(), encrypted: true });
  for (let i = 0; i < 25; i++) await from(`s${i}`, `m${i}`);
  assert.equal((await grace.store.people()).length, 20);
  assert.equal(net.boxes.get('grace1').length, 5, 'the rest stay on the server');
  for (let i = 0; i < 30; i++) await from('s0', `n${i}`);
  assert.equal((await grace.texts('s0')).length, 20);
  await end();
});

test('what a stranger said past the limit arrives once you accept them, and room for another lets them in', T, async () => {
  const { net, ada, grace, g, end } = await pair();
  for (let i = 1; i <= 23; i++) await ada.store.queue(g, `m${i}`);
  await until(() => net.boxes.get('grace1')?.length === 3, 'three to be left on the server');
  await grace.store.accept((await grace.store.people())[0], 'Ada');
  await until(async () => (await grace.texts('ada')).length === 23, 'the other three', 5000);
  const from = (who) => net.deliver('grace1', { type: 'message', id: `id-${who}`, from: who, address: `fake:${who}`, short: who, text: 'hi', at: new Date().toISOString(), encrypted: true });
  for (let i = 0; i < 21; i++) await from(`s${i}`);
  const waiting = async () => (await grace.store.people()).filter((p) => p.state === 'request').map((p) => p.key);
  assert.ok(!(await waiting()).includes('s20'));
  await grace.store.forget((await grace.store.people()).find((p) => p.key === 's0'));
  await until(async () => (await waiting()).includes('s20'), 'the next stranger', 5000);
  await end();
});

test("deleting someone takes back what hadn't gone, so a new person by that name never gets it", T, async () => {
  const { net, ada, g, end } = await pair();
  net.next = { result: { state: 'waiting', status: 503 } };
  await ada.store.queue(g, 'only for the first Grace');
  await until(async () => (await ada.store.outbox())[0]?.retry);
  await ada.store.forget(g);
  await ada.add('fake', 'fake:other', 'Grace');
  await pause(400);
  assert.equal(net.boxes.get('other'), undefined);
  assert.deepEqual(await ada.store.outbox(), []);
  await end();
});

test("a message that can't be saved isn't counted as received", T, async () => {
  const { net, grace, end } = await pair();
  const ev = { type: 'message', id: 'k', from: 'ada1', address: 'fake:ada1', short: 'ada1', text: 'keep me', at: new Date().toISOString(), encrypted: true };
  grace.fs.full = true;
  await assert.rejects(net.deliver('grace1', ev), (e) => e.status === 507);
  grace.fs.full = false;
  await net.deliver('grace1', ev);
  assert.equal((await grace.store.people())[0].waiting, 1);
  await end();
});

test('sending waits, fails and recovers, with a status each time', T, async () => {
  const { net, ada, g, end } = await pair();
  net.next = { result: { state: 'waiting', status: 429, detail: 'slow down' } };
  await ada.store.queue(g, 'first');
  const w = await until(async () => (await ada.store.outbox()).find((x) => x.retry));
  assert.deepEqual([w.state, w.status, w.statusText], ['waiting', 429, 'Too Many Requests']);
  await until(async () => (await ada.texts('grace')).length === 1, 'the retry');
  net.next = { result: { state: 'failed', status: 403, detail: 'no' } };
  await ada.store.queue(g, 'second');
  const f = await until(async () => (await ada.store.outbox()).find((x) => x.state === 'failed'));
  const sends = net.sends;
  await pause(300);
  assert.equal(net.sends, sends, "a refusal isn't retried by itself");
  await ada.store.retry(f.id);
  await until(async () => (await ada.texts('grace')).length === 2, 'trying again by hand');
  await ada.store.queue(g, 'x'.repeat(20000));
  await until(async () => (await ada.store.outbox())[0]?.status === 413);
  await end();
});

test('a message taken back while it waits is gone', T, async () => {
  const { net, ada, g, end } = await pair();
  net.next = { before: () => pause(100), result: { state: 'waiting', status: 503 } };
  const item = await ada.store.queue(g, 'never mind');
  await until(() => net.sends === 1);
  await ada.store.unqueue(item.id);
  await pause(400);
  assert.deepEqual(await ada.store.outbox(), []);
  assert.equal(net.sends, 1);
  await end();
});

test('any app can send by writing a file, and a bad file gets an answer', T, async () => {
  const { ada, grace, end } = await pair();
  await ada.fs.write(`${OUTBOX}/mine.json`, '{"to": "grace", "text": "from another app"}');
  await until(async () => (await grace.store.people()).length === 1);
  await until(async () => !(await ada.store.outbox()).length);
  await ada.fs.write(`${OUTBOX}/who.json`, '{"to": "nobody", "text": "hi"}');
  await until(async () => (await ada.store.outbox())[0]?.status === 404);
  await ada.fs.write(`${OUTBOX}/who.json`, 'not json');
  assert.equal((await ada.store.outbox())[0].status, 400);
  await end();
});

test('text messages: an unknown result is never repeated by itself', T, async () => {
  const { net, ada, g, end } = await pair({ sms: true });
  net.next = { result: { state: 'unknown', status: 504, detail: 'it may have arrived' } };
  await ada.store.queue(g, 'are you coming?');
  const u = await until(async () => (await ada.store.outbox()).find((x) => x.state === 'unknown'));
  await ada.quit(); await ada.boot();
  ada.chat.wake();
  await pause(300);
  assert.equal(net.sends, 1);
  await ada.store.retry(u.id);
  await until(() => net.sends === 2);
  await end();
});

test('text messages: stopping halfway leaves it unknown, not sent twice', T, async () => {
  const { net, ada, g, end } = await pair({ sms: true });
  let go;
  net.next = { before: () => new Promise((r) => { go = r; }), result: { state: 'unknown', status: 504 } };
  await ada.store.queue(g, 'half');
  await until(() => go);
  assert.equal((await ada.store.outbox())[0].state, 'sending');
  const copy = memoryFs(); // what's on disk if the power goes now
  for (const [k, v] of ada.fs.files) copy.files.set(k, v);
  go(); await ada.quit();
  const again = machine({ sms: net.backend }, { fs: copy });
  await again.boot();
  await until(async () => (await again.store.outbox())[0]?.state === 'unknown');
  assert.equal(net.sends, 1);
  await again.quit(); await end();
});

test('text messages: no accept step, and a delivery report changes the earlier message', T, async () => {
  const { net, ada, grace, g, end } = await pair({ sms: true });
  await ada.store.queue(g, 'hello');
  await until(async () => (await grace.store.people())[0]?.state === 'accepted');
  const sent = await until(async () => (await ada.store.messages(g))[0]);
  assert.equal(sent.encrypted, false);
  await net.report('ada1', { to: 'grace1', ref: sent.ref, state: 'delivered', status: 200 });
  assert.deepEqual((await ada.store.messages(g)).map((m) => [m.state, m.status]), [['delivered', 200]]);
  assert.equal(net.backend.measure('x'.repeat(161)).parts, 2);
  await end();
});

test('a locked screen says who, not what', T, async () => {
  const net = fakeNetwork();
  const grace = machine({ fake: net.backend }, { isLocked: () => true });
  await grace.turnOn('fake', { me: 'grace1' }); await grace.boot();
  await grace.add('fake', 'fake:ada1', 'Ada');
  await net.deliver('grace1', { type: 'message', id: '1', from: 'ada1', address: 'fake:ada1', short: 'ada1', text: 'SECRET', at: new Date().toISOString() });
  assert.equal(grace.notes[0].title, 'Ada');
  assert.ok(!grace.notes[0].body.includes('SECRET'));
  await grace.quit();
});

test('nothing runs before Chat is on, and turning it off stops it', T, async () => {
  const net = fakeNetwork(), ada = machine({ fake: net.backend });
  await ada.boot();
  assert.equal(net.listeners.size, 0);
  assert.equal(ada.fs.files.size, 0, 'and it wrote nothing');
  await ada.turnOn('fake', { me: 'ada1' });
  await until(() => net.listeners.has('ada1'));
  await ada.store.saveAccount('fake', { ...ada.account, on: false });
  await until(() => !net.listeners.has('ada1'));
  await until(() => JSON.parse(ada.fs.files.get(STATUS)).on === false);
  await ada.quit();
});

test('a broken people.json is reported, never overwritten', T, async () => {
  const ada = machine({ fake: fakeNetwork().backend });
  ada.fs.files.set(PEOPLE, '[{"id": "grace"');
  await assert.rejects(ada.add('fake', 'fake:x', 'X'), (e) => e.status === 500);
  assert.equal(ada.fs.files.get(PEOPLE), '[{"id": "grace"');
});

test('one name on two backends is 300 Multiple Choices', async () => {
  const ada = machine({ fake: fakeNetwork().backend, sms: fakeNetwork({ sms: true }).backend });
  await ada.add('fake', 'fake:g', 'Grace'); await ada.add('sms', 'sms:+15550199', 'Grace');
  await assert.rejects(ada.store.find('grace'), (e) => e.status === 300 && /fake\/grace, sms\/grace/.test(e.message));
  assert.equal((await ada.store.find('sms/grace')).backend, 'sms');
  await assert.rejects(ada.store.find('nobody'), (e) => e.status === 404);
  await assert.rejects(ada.add('fake', 'fake:g', 'Again'), (e) => e.status === 409);
});

test('text from outside is cleaned, and only web links are links', () => {
  const c = String.fromCharCode;
  assert.equal(cleanText(`a${c(27)}[31mred${c(7)}\r\nb${c(0x202e)}txt.exe${c(0x2066)}`), 'a[31mred\nbtxt.exe');
  assert.equal(cleanText('tab\there, 🦋 日本語'), 'tab\there, 🦋 日本語');
  assert.equal(oneLine('a\n\n  b'), 'a b');
  assert.equal(oneLine('x'.repeat(100), 10).length, 10);
  assert.equal(slug('../../etc/Passwd'), 'etc-passwd');
  assert.equal(slug('日本'), 'someone');
  const links = (t) => linkParts(t).filter((p) => p.url).map((p) => p.url);
  assert.deepEqual(links('see https://example.com/a?b=1. Or (http://x.org)'), ['https://example.com/a?b=1', 'http://x.org/']);
  assert.deepEqual(links('javascript:alert(1) data:text/html,x file:///etc/passwd ftp://x.org'), []);
  assert.equal(linkParts('a https://x.org/<b> c').map((p) => p.text).join(''), 'a https://x.org/<b> c');
});

test('the Assistant always asks before anything that could send a message or touch chat keys', () => {
  const ask = (name, input) => askFor(name, input, norm, { safeCommand: () => true });
  for (const [name, input] of [
    ['write_file', { path: '~/Chat/.outbox/a.json', content: '' }],
    ['write_file', { path: '/home/user/Documents/../Chat/.outbox/a.json', content: '' }],
    ['write_file', { path: '~/.config/chat/people.json', content: '' }],
    ['move', { from: '/a', to: '/home/user/Chat/.outbox/a.json' }],
    ['move', { from: '/a', to: '/home/user/Chat' }],
    ['move', { from: '~/.config/chat/nostr.json', to: '/home/user/a.json' }],
    ['syscall', { method: 'PUT', path: 'fs/home/user/Chat/.outbox/a.json' }],
    ['syscall', { method: 'PUT', path: 'fs/home/user/Chat/%2Eoutbox/a.json' }],
    ['syscall', { method: 'MOVE', path: 'fs/a', headers: { destination: 'http://127.0.0.1/fs/home/user/Chat/.outbox/a.json' } }],
    ['run_command', { command: 'chat ada hello' }],
    ['run_command', { command: 'ls | chat ada' }],
    ['run_command', { command: 'ls && sudo chat ada hi' }],
    ['run_command', { command: 'echo {} > ~/Chat/.outbox/a.json' }],
    ['run_command', { command: 'cat ~/.config/chat/nostr.json' }],
    ['read_file', { path: '~/.config/chat/nostr.json' }],
    ['syscall', { method: 'GET', path: 'fs/home/user/.config/chat/nostr.json' }],
  ]) assert.equal(ask(name, input), 'chat', `${name} ${JSON.stringify(input)}`);
  assert.equal(ask('read_file', { path: '~/Chat/nostr/ada/2026-12-16.jsonl' }), 'none');
  assert.equal(ask('run_command', { command: 'cat ~/Documents/chat.txt' }), 'none');
  assert.equal(ask('write_file', { path: '~/Documents/a.txt', content: '' }), 'reversible');
});
