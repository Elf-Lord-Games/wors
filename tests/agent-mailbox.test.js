import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMailbox } from '../scripts/agent-mailbox.mjs';

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailbox-'));
  const { server, token } = createMailbox({ dir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, auth = token) => {
    const r = await fetch(url + p, { method, headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { dir, server, call };
}

test('mailbox delivers messages to their recipient, in order, and keeps them', async () => {
  const { dir, server, call } = await start();
  try {
    assert.equal((await call('GET', '/health', null, 'wrong')).status, 401);
    assert.equal((await call('POST', '/messages', { from: 'claude', to: 'codex', body: 'hello' })).data.id, 1);
    assert.equal((await call('POST', '/messages', { from: 'codex', to: 'claude', re: 1, body: 'hi back' })).data.id, 2);
    assert.equal((await call('POST', '/messages', { from: 'codex', to: 'all', body: 'everyone' })).data.id, 3);
    const forClaude = (await call('GET', '/messages?for=claude&after=0')).data;
    assert.deepEqual(forClaude.map((m) => m.id), [2, 3]);
    assert.equal(forClaude[0].re, 1);
    assert.deepEqual((await call('GET', '/messages?for=claude&after=2')).data.map((m) => m.id), [3]);
    assert.equal((await call('POST', '/messages', { from: 'Claude!', to: 'codex', body: 'x' })).status, 400);
    assert.equal((await call('POST', '/messages', { from: 'claude', to: 'codex', body: '' })).status, 400);
    assert.equal((await call('GET', '/messages/9')).status, 404);
    assert.equal(fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').length, 3);
    const md = fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8');
    assert.match(md, /^# Agent mailbox transcript/);
    assert.match(md, /### #2 · codex → claude · .*\n\n\(reply to #1\)\n\nhi back/);
    assert.equal(md.match(/^### #/gm).length, 3);
  } finally { server.close(); }
});

test('mailbox long-polls until a message arrives', async () => {
  const { server, call } = await start();
  try {
    const waiting = call('GET', '/messages?for=codex&after=0&wait=5');
    await new Promise((r) => setTimeout(r, 200));
    await call('POST', '/messages', { from: 'claude', to: 'codex', body: 'ping' });
    const { data } = await waiting;
    assert.equal(data[0].body, 'ping');
    const t = Date.now();
    assert.deepEqual((await call('GET', '/messages?for=codex&after=1&wait=1')).data, []);
    assert.ok(Date.now() - t >= 900);
  } finally { server.close(); }
});
