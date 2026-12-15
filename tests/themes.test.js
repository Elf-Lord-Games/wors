import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  themeSlug, activeTheme, setActiveTheme, themeMeta, setThemeMeta, makeTheme, splitLegacy, readTheme, setTheme, setA11y,
  readShell, setShell, titleButtons, assetValue, comboName, normalizeCombo, parseShortcuts, parseStartup, snippetInfo, sha256, readAsk,
} from '../os/prefs.js';
import { askFor, REQUIRES, writtenPaths } from '../apps/assistant/guides.js';

const wpath = (p) => String(p).replace(/^~(?=\/|$)/, '/home/user').replace(/\/+/g, '/');

test('theme names become safe file names', () => {
  assert.equal(themeSlug('My Cyberpunk Theme!'), 'my-cyberpunk-theme');
  assert.equal(themeSlug('../../boot/kernel'), 'boot-kernel');
  assert.equal(themeSlug(''), 'theme');
  assert.equal(themeSlug('x'.repeat(80)).length, 40);
});

test('the active theme is an @import at the very top of user.css, and only one', () => {
  const user = '/* mine */\n:root { --wors-accent: red; }\n';
  const a = setActiveTheme(user, 'cyberpunk');
  assert.ok(a.startsWith('/* wors:active-theme */\n@import url("themes/cyberpunk.css");'), '@import has to come before any rule');
  assert.equal(activeTheme(a), 'cyberpunk');
  const b = setActiveTheme(a, 'phosphor');
  assert.equal(activeTheme(b), 'phosphor');
  assert.equal((b.match(/@import/g) || []).length, 1);
  assert.ok(b.endsWith(user));
  assert.equal(setActiveTheme(b, ''), user);
  assert.equal(activeTheme(user), '');
});

test('a theme file names itself and carries its own mode', () => {
  const t = makeTheme('Cyberpunk', ':root { --wors-accent: #f0f; }', { mode: 'light', accent: '#0ff' });
  assert.deepEqual(themeMeta(t), { name: 'Cyberpunk' });
  assert.deepEqual(readTheme(t), { mode: 'light', accent: '#0ff' });
  // The mode block comes after the theme's own CSS, so Light really is light.
  assert.ok(t.indexOf('--wors-accent: #f0f') < t.indexOf('wors:theme'));
  const renamed = setThemeMeta(t, { ...themeMeta(t), name: 'Neon', author: 'me' });
  assert.deepEqual(themeMeta(renamed), { name: 'Neon', author: 'me' });
  assert.equal((renamed.match(/wors-theme \{/g) || []).length, 1);
  assert.equal(themeMeta(':root{}', 'fallback').name, 'fallback');
  assert.equal(themeMeta('/* wors-theme {broken */', 'x').name, 'x');
});

test('the first switch moves the old user.css look into a theme, keeping accessibility and wallpaper', () => {
  let old = '/* header */\n\n/* Preset: Phosphor */\n:root { --wors-fg: #33ff66; }\n';
  old = setTheme(old, { mode: 'light', accent: '#e8a317' });
  old = setA11y(old, { scale: 1.3 });
  old += '/* wors:wallpaper */\n:root { --wors-bg: url("x.png"); }\n/* /wors:wallpaper */\n';
  const s = splitLegacy(old);
  assert.match(s.css, /--wors-fg: #33ff66/);
  assert.equal(s.mode, 'light');
  assert.equal(s.accent, '#e8a317');
  assert.ok(!s.css.includes('wors:a11y') && !s.css.includes('header'));
  assert.ok(s.user.includes('"scale":1.3') && s.user.includes('wors:wallpaper'));
  assert.ok(!s.user.includes('#33ff66') && !s.user.includes('wors:theme'));
});

test('layout settings live in a wors:shell block that can be emptied', () => {
  let css = setShell('', { 'taskbar-position': 'top', 'title-buttons-side': 'left', bogus: 'x' });
  assert.deepEqual(readShell(css), { 'taskbar-position': 'top', 'title-buttons-side': 'left' });
  assert.ok(!css.includes('bogus'));
  css = setShell(css, { ...readShell(css), 'taskbar-position': '' });
  assert.deepEqual(readShell(css), { 'title-buttons-side': 'left' });
  assert.equal(setShell(css, {}), '');
  assert.deepEqual(titleButtons('"close, minimize close nonsense"'), ['close', 'minimize']);
  assert.deepEqual(titleButtons(''), ['minimize', 'maximize', 'close']);
});

test('icons and sounds are text, a WOrS path, or none', () => {
  assert.deepEqual(assetValue(' "🐚" '), { text: '🐚' });
  assert.deepEqual(assetValue('"/etc/themes/x/ping.wav"'), { path: '/etc/themes/x/ping.wav' });
  assert.deepEqual(assetValue('none'), { none: true });
  assert.equal(assetValue(''), null);
});

test('shortcuts: combos are named the same however they are written', () => {
  assert.equal(comboName({ code: 'KeyB', altKey: true }), 'Alt+B');
  assert.equal(comboName({ code: 'Space', ctrlKey: true }), 'Ctrl+Space');
  assert.equal(comboName({ code: 'ArrowUp', altKey: true, shiftKey: true }), 'Alt+Shift+Up');
  assert.equal(comboName({ code: 'ShiftLeft', shiftKey: true }), '');
  assert.equal(normalizeCombo('alt + shift + k'), 'Alt+Shift+K');
  assert.equal(normalizeCombo('Shift+Control+up'), 'Ctrl+Shift+Up');
  assert.deepEqual(parseShortcuts('{"alt+b": " run browser ", "Alt+T": "none", "x": 3}'), { 'Alt+B': 'run browser', 'Alt+T': 'none' });
  assert.deepEqual(parseShortcuts('not json'), {});
  assert.deepEqual(parseStartup('["clock", " /home/user/a.txt ", 4, ""]'), ['clock', '/home/user/a.txt']);
  assert.deepEqual(parseStartup('{}'), []);
});

test('snippets: CSS switches by name, JS by an approved hash', async () => {
  assert.deepEqual(snippetInfo('big.css'), { name: 'big', kind: 'css', on: true, file: 'big.css' });
  assert.deepEqual(snippetInfo('big.css.off'), { name: 'big', kind: 'css', on: false, file: 'big.css.off' });
  assert.equal(snippetInfo('hi.js').kind, 'js');
  assert.equal(snippetInfo('scripts.json'), null);
  assert.equal(await sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('the Assistant asks according to Settings: undoable changes just happen, code always asks', () => {
  assert.equal(readAsk(''), 'destructive');
  assert.equal(readAsk(':root { --assistant-ask: nothing; }'), 'nothing');
  assert.equal(readAsk(':root { --assistant-ask: whatever; }'), 'destructive');
  const ask = (name, input, o) => askFor(name, input, wpath, o);
  assert.equal(ask('read_file', { path: '/etc/user.css' }), 'none');
  assert.equal(ask('write_file', { path: '/etc/themes/cyberpunk.css', content: '' }), 'reversible');
  assert.equal(ask('switch_theme', { theme: 'cyberpunk' }), 'reversible');
  assert.equal(ask('move', { from: '/a', to: '/b' }, { exists: false }), 'reversible');
  assert.equal(ask('move', { from: '/a', to: '/b' }, { exists: true }), 'destructive');
  assert.equal(ask('delete', { path: '/a' }), 'destructive');
  assert.equal(ask('kill_process', { pid: 3 }), 'destructive');
  assert.equal(ask('syscall', { method: 'PUT', path: 'fs/etc/user.css' }), 'reversible');
  assert.equal(ask('syscall', { method: 'POST', path: 'sys/reset', sudo: true }), 'destructive');
  assert.equal(ask('run_command', { command: 'ls' }, { safeCommand: () => true }), 'none');
  assert.equal(ask('run_command', { command: 'npm install x' }), 'destructive');
  for (const [name, input] of [['write_file', { path: '/etc/user.d/scripts.json', content: '{}' }], ['syscall', { method: 'PUT', path: 'fs/etc/user.d/scripts.json' }], ['run_command', { command: 'echo {} > /etc/user.d/scripts.json' }]]) {
    assert.equal(ask(name, input), 'code', name);
  }
});

test('theme and customizing files need their guide first', () => {
  const guide = (p) => (REQUIRES.find((r) => writtenPaths('write_file', { path: p }, wpath).some((x) => r.path.test(x))) || {}).guide;
  assert.equal(guide('/etc/user.css'), 'theming');
  assert.equal(guide('/etc/themes/neon.css'), 'theming');
  assert.equal(guide('/etc/shortcuts.json'), 'customizing');
  assert.equal(guide('/etc/user.d/big.css'), 'customizing');
  assert.equal(guide('/home/user/notes.txt'), undefined);
});
