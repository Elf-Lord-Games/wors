// What every chat backend has to get right. Each backend's test file runs this
// with its own way of making two people who can reach each other.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { machine, until, cleanUp } from './machine.js';

afterEach(cleanUp);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** setting() -> {backend, answers: [Ada's, Grace's], stranger: an address} */
export function contract(name, setting, label = name) {
  const it = (title, fn) => test(`${label}: ${title}`, { timeout: 40000 }, async () => {
    const s = await setting();
    const ada = machine({ [name]: s.backend }), grace = machine({ [name]: s.backend });
    await fn(s, ada, grace);
  });
  async function meet({ answers }, ada, grace) {
    await ada.turnOn(name, answers[0]); await grace.turnOn(name, answers[1]);
    await ada.boot(); await grace.boot();
    return [await ada.add(name, grace.address, 'Grace'), await grace.add(name, ada.address, 'Ada')];
  }

  it('has the whole shape', async ({ backend, stranger }) => {
    for (const k of ['available', 'parse', 'setUp', 'address', 'describe', 'measure', 'code', 'send', 'receive']) assert.equal(typeof backend[k], 'function', k);
    assert.ok(backend.schemes.length && backend.schemes.every((x) => x.endsWith(':')));
    assert.equal(typeof backend.retrySafe, 'boolean');
    const d = backend.describe(null, { people: [] });
    for (const k of ['encrypted', 'accepts', 'receipts']) assert.equal(typeof d[k], 'boolean', k);
    assert.ok(d.seenBy.length > 5, 'it says who can see what');
    assert.throws(() => backend.parse('!! not an address'), (e) => e.status === 400);
    const p = backend.parse(stranger);
    assert.ok(p.key && p.short);
    assert.ok(backend.schemes.some((x) => p.address.startsWith(x)));
    assert.deepEqual(backend.parse(p.address), p, 'an address can be read back');
    assert.equal(backend.measure('').fits, false);
    assert.equal(backend.measure('hello').fits, true);
    assert.equal(backend.measure('x'.repeat(1e6)).fits, false);
  });

  it('carries messages both ways, word for word', async (s, ada, grace) => {
    const [g, a] = await meet(s, ada, grace);
    const text = 'Line one\nLine two, "quotes", 日本語, 🦋 <b>not bold</b>';
    await ada.store.queue(g, text);
    await until(async () => (await grace.texts('ada'))[0] === text, 'Grace to get it');
    await grace.store.queue(a, 'Got it');
    await until(async () => (await ada.texts('grace')).includes('Got it'), 'Ada to get the answer');
    await until(async () => !(await ada.store.outbox()).length, 'the outbox to empty');
    const [sent] = await ada.store.messages(g);
    assert.equal(sent.from, 'me'); assert.ok(sent.status >= 200 && sent.status < 300);
    const { encrypted } = s.backend.describe(ada.account, { people: [g.key] });
    assert.equal(sent.encrypted, encrypted);
    assert.equal((await grace.store.messages(a))[0].encrypted, encrypted);
  });

  it('keeps identical messages apart, and all of them in order', async (s, ada, grace) => {
    const [g] = await meet(s, ada, grace);
    for (const t of ['ok', 'ok', 'third']) { await ada.store.queue(g, t); await pause(5); }
    await until(async () => (await grace.texts('ada')).length === 3, 'all three');
    assert.deepEqual(await grace.texts('ada'), ['ok', 'ok', 'third']);
  });

  it('holds a message that arrives while WOrS is closed', async (s, ada, grace) => {
    const [g] = await meet(s, ada, grace);
    await grace.quit();
    await ada.store.queue(g, 'Are you there?');
    await until(async () => (await ada.texts('grace')).length === 1, 'it to be sent');
    assert.deepEqual(await grace.texts('ada'), []);
    await grace.boot();
    await until(async () => (await grace.texts('ada')).includes('Are you there?'), 'it to arrive at the next start');
    await grace.quit(); await grace.boot();
    await pause(300);
    assert.deepEqual(await grace.texts('ada'), ['Are you there?'], 'once');
  });

  it('drops what a blocked person sends', async (s, ada, grace) => {
    const [g, a] = await meet(s, ada, grace);
    await ada.store.queue(g, 'one');
    await until(async () => (await grace.texts('ada')).length === 1);
    const blocked = await grace.store.update(a, { state: 'blocked' });
    const notes = grace.notes.length;
    await ada.store.queue(g, 'two');
    await until(async () => (await ada.texts('grace')).length === 2, 'it to be sent all the same');
    await pause(300);
    assert.deepEqual(await grace.texts('ada'), ['one']);
    assert.equal(grace.notes.length, notes);
    await assert.rejects(grace.store.queue(blocked, 'hm'), (e) => e.status === 403);
  });

  it('gives both people the same code, and nobody else', async ({ backend, answers }) => {
    const [a, b] = answers.map((x) => backend.setUp(x));
    assert.equal(backend.code(a, backend.address(b)), backend.code(b, backend.address(a)));
    assert.notEqual(backend.code(a, backend.address(b)), backend.code(a, backend.address(a)));
  });
}
