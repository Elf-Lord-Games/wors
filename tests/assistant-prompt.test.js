import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the Assistant knows every theme variable WOrS reads', () => {
  const root = read('os/theme.css').match(/^:root \{([\s\S]*?)^\}/m)[1];
  const vars = [...root.matchAll(/^\s*(--wors-[\w-]+)\s*:/gm)].map((m) => m[1]);
  assert.ok(vars.includes('--wors-accent'));
  const prompt = read('apps/assistant/assistant.js').match(/const SYSTEM_PROMPT = `([\s\S]*?)`;/)[1];
  // --wors-safe-top/right/bottom/left is written as one entry.
  const missing = vars.filter((v) => !prompt.includes(v) && !(v.startsWith('--wors-safe-') && prompt.includes('--wors-safe-top/right/bottom/left')));
  assert.deepEqual(missing, [], 'add these to the theming lines of SYSTEM_PROMPT in apps/assistant/assistant.js');
});
