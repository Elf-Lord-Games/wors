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

test("only Chat's own bundles have Nostr and its cryptography", () => {
  const having = readdirSync(dist).filter((f) => modules(f).some((m) => m.startsWith('os/chat/vendor/') || m === 'os/chat/nostr.js'));
  assert.deepEqual(having.sort(), ['apps-chat-0.js', 'os-chat.js']);
  // Terminal's `chat` reads and writes files in ~/Chat, so the file format is all it needs.
  assert.deepEqual(modules('apps-terminal-0.js').filter(isChat), ['os/chat/store.js']);
});
