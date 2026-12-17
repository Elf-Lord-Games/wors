// What's in each bundle. Everyone downloads the desktop's, so code most people never use stays out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dist = new URL('../runtime/dist/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dist), 'utf8');
// esbuild puts each module's path above it.
const modules = (name) => [...read(name).matchAll(/^\s*\/\/ ((?:os|apps|node_modules)\/\S+\.js)$/gm)].map((m) => m[1]);
const isChat = (m) => m === 'os/chat.js' || m.startsWith('os/chat/');

test('the desktop bundle has no chat code in it', () => {
  assert.ok(modules('index-0.js').includes('os/wm.js'), 'module names can be read from the bundle');
  assert.deepEqual(modules('index-0.js').filter(isChat), []);
  assert.ok(read('index-0.js').includes('runtime/dist/os-chat.js'), 'it fetches the chat bundle when needed');
  // Grown on purpose? Raise this. Grown by surprise? import() it instead.
  const size = read('index-0.js').length;
  assert.ok(size < 200_000, `index-0.js is ${size} bytes`);
});

test('no bundle has nostr-tools or its cryptography: they come from npm', () => {
  const files = readdirSync(dist).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    assert.ok(!/secp256k1|chacha20|nprofileEncode\s*[:=(]\s*(function|\()|node_modules\/(@noble|@scure|nostr-tools)\//.test(read(f)), f);
  }
  // Our part is a bundle of its own, which the two that use it fetch.
  assert.deepEqual(files.filter((f) => modules(f).includes('os/chat/nostr.js')), ['os-chat-nostr.js']);
  // Terminal's `chat` reads and writes files in ~/Chat, so the file format is all it needs.
  assert.deepEqual(modules('apps-terminal-0.js').filter(isChat), ['os/chat/store.js']);
});
