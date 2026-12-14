import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GUIDES, REQUIRES, writtenPaths, guidesRead, guideIndex } from '../apps/assistant/guides.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const wpath = (p) => String(p).replace(/^~(?=\/|$)/, '/home/user').replace(/\/+/g, '/');

test('the theming guide names every theme variable WOrS reads', () => {
  const root = read('os/theme.css').match(/^:root \{([\s\S]*?)^\}/m)[1];
  const vars = [...root.matchAll(/^\s*(--wors-[\w-]+)\s*:/gm)].map((m) => m[1]);
  assert.ok(vars.includes('--wors-accent'));
  const guide = GUIDES.theming.text;
  // --wors-safe-top/right/bottom/left is written as one entry.
  const missing = vars.filter((v) => !guide.includes(v) && !(v.startsWith('--wors-safe-') && guide.includes('--wors-safe-top/right/bottom/left')));
  assert.deepEqual(missing, [], 'add these to GUIDES.theming in apps/assistant/guides.js');
});

test('the system prompt carries the guide index, not the guides', () => {
  const prompt = read('apps/assistant/assistant.js').match(/const PROMPT = `([\s\S]*?)`;/)[1];
  assert.ok(prompt.includes('{{guides}}'));
  assert.ok(!prompt.includes('--wors-surface'));
  const index = guideIndex([{ topic: 'backups', when: 'before backing up' }, { topic: 'theming', when: 'shadowed' }]);
  assert.match(index, /^- theming: before changing how WOrS looks/m);
  assert.match(index, /^- backups: before backing up \(the user's own/m);
  assert.ok(!index.includes('shadowed'), "the user's guides can't replace a built-in one");
});

test('writes to /etc/user.css are spotted however they are made', () => {
  const needsTheming = (name, input) => writtenPaths(name, input, wpath).some((p) => REQUIRES[0].path.test(p));
  assert.ok(needsTheming('write_file', { path: '/etc/user.css', content: '' }));
  assert.ok(needsTheming('syscall', { method: 'PUT', path: 'fs/etc/user.css' }));
  assert.ok(needsTheming('move', { from: '~/green.css', to: '/etc/user.css' }));
  assert.ok(needsTheming('run_command', { command: 'echo ":root{}" >> /etc/user.css' }));
  assert.ok(needsTheming('run_command', { command: 'cat x > user.css', cwd: '/etc' }));
  assert.ok(!needsTheming('syscall', { method: 'GET', path: 'fs/etc/user.css' }));
  assert.ok(!needsTheming('read_file', { path: '/etc/user.css' }));
  assert.ok(!needsTheming('write_file', { path: '~/user.css', content: '' }));
});

test('a guide counts as read once any earlier reply called read_guide for it', () => {
  const history = [
    { role: 'user', content: 'make it green' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'read_guide', input: { topic: 'theming' } }] },
  ];
  assert.deepEqual([...guidesRead(history)], ['theming']);
  assert.deepEqual([...guidesRead(history.slice(0, 1))], []);
});
