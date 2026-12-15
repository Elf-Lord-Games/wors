import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getCssVar, setCssVar, getBlock, setBlock, setTheme, readTheme, setA11y, readA11y, a11yCss, generatedBlocks,
  formatTime, formatDate, ago, wav, SOUNDS, SHORTCUTS, snapZone, snapRect, extOf, preferHandler,
} from '../os/prefs.js';

const KERNEL = `/* comment */
:root {
  /* How often the scheduler re-reads this stylesheet. */
  --scheduler-quantum: 500ms;
  --browser-search: "https://example.com/?q=%s";
}
`;

test('custom properties: read, change in place, add to :root, or make a :root', () => {
  assert.equal(getCssVar(KERNEL, 'scheduler-quantum'), '500ms');
  assert.equal(getCssVar(KERNEL, 'browser-search'), 'https://example.com/?q=%s');
  assert.equal(getCssVar(KERNEL, 'volume', '60'), '60');
  const changed = setCssVar(KERNEL, 'scheduler-quantum', '250ms');
  assert.equal(getCssVar(changed, 'scheduler-quantum'), '250ms');
  assert.equal(changed.split('\n').length, KERNEL.split('\n').length);
  const added = setCssVar(KERNEL, 'clock-format', '12h', 'Clock: 24h | 12h');
  assert.match(added, /:root \{\n {2}\/\* Clock: 24h \| 12h \*\/\n {2}--clock-format: 12h;\n/);
  assert.equal(getCssVar(added, 'scheduler-quantum'), '500ms');
  const fresh = setCssVar('', 'volume', '40');
  assert.equal(fresh, ':root {\n  --volume: 40;\n}\n');
  // A prefix of another name is not that name.
  assert.equal(getCssVar(setCssVar(KERNEL, 'clock', 'x'), 'clock-format', 'none'), 'none');
});

test('marked blocks are replaced in place, added before the wallpaper, and removed', () => {
  const wp = '/* wors:wallpaper */\n:root { --wors-bg: url(x); }\n/* /wors:wallpaper */\n';
  const user = `/* mine */\n.wors-window { border-radius: 0; }\n${wp}`;
  const themed = setTheme(user, { mode: 'light', accent: '#e0457b' });
  assert.ok(themed.indexOf('wors:theme') < themed.indexOf('wors:wallpaper'), 'theme goes before the wallpaper, so it never paints over it');
  assert.ok(themed.startsWith('/* mine */\n.wors-window'), 'hand-written CSS is untouched');
  assert.deepEqual(readTheme(themed), { mode: 'light', accent: '#e0457b' });
  const again = setTheme(themed, { mode: 'dark', accent: '' });
  assert.equal(again.match(/\/\* wors:theme \*\//g).length, 1, 'still one block');
  assert.deepEqual(readTheme(again), { mode: 'dark', accent: '' });
  assert.equal(getBlock(setBlock(again, 'theme', ''), 'theme'), null);
  assert.deepEqual(readTheme(''), { mode: 'dark', accent: '' });
  assert.match(setTheme('', { mode: 'auto' }), /@media \(prefers-color-scheme: light\)/);
  assert.equal(generatedBlocks(themed).includes('.wors-window { border-radius'), false);
  assert.ok(generatedBlocks(themed).includes('wors:wallpaper'));
});

test('accessibility: text size, contrast and motion round-trip, and defaults write nothing', () => {
  assert.equal(a11yCss({}), '');
  const css = setA11y('', { scale: 1.3, contrast: true, motion: false });
  assert.deepEqual(readA11y(css), { scale: 1.3, contrast: true, motion: false });
  assert.match(css, /zoom: 1\.3/);
  assert.match(css, /--wors-taskbar-height: 60px/);
  assert.match(css, /--wors-accent: #ffd400/);
  assert.match(css, /animation-duration: \.001ms/);
  assert.equal(getBlock(setA11y(css, { scale: 1, contrast: false, motion: true }), 'a11y'), null, 'back to defaults removes the block');
  assert.equal(readA11y(setA11y('', { scale: 9 })).scale, 2, 'clamped');
});

test('the clock formats its own time, because QuickJS ignores toLocaleTimeString options', () => {
  const d = new Date(2026, 11, 14, 14, 5, 9);
  assert.equal(formatTime(d), '14:05');
  assert.equal(formatTime(d, { seconds: true }), '14:05:09');
  assert.equal(formatTime(d, { hour12: true }), '2:05 PM');
  assert.equal(formatTime(new Date(2026, 0, 1, 0, 7)), '00:07');
  assert.equal(formatTime(new Date(2026, 0, 1, 0, 7), { hour12: true }), '12:07 AM');
  assert.equal(formatTime(new Date(2026, 0, 1, 12, 0), { hour12: true }), '12:00 PM');
  assert.equal(formatDate(d), 'Mon 14 Dec');
  assert.equal(formatDate(d, { long: true }), 'Monday, December 14, 2026');
  const now = Date.now();
  assert.equal(ago(now - 5000, now), 'now');
  assert.equal(ago(now - 5 * 60000, now), '5 min ago');
  assert.equal(ago(now - 3 * 3600000, now), '3 h ago');
  assert.equal(ago(now - 2 * 86400000, now), '2 d ago');
});

test('system sounds are valid 16-bit mono WAV files', () => {
  for (const [name, tones] of Object.entries(SOUNDS)) {
    const b = wav(tones);
    const dv = new DataView(b.buffer);
    const text = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
    assert.equal(text(0, 4), 'RIFF', name);
    assert.equal(text(8, 4), 'WAVE', name);
    assert.equal(dv.getUint16(22, true), 1, 'mono');
    assert.equal(dv.getUint16(34, true), 16, '16-bit');
    assert.equal(dv.getUint32(40, true), b.length - 44, 'data size');
    assert.equal(dv.getUint32(4, true), b.length - 8, 'RIFF size');
    const ms = tones.reduce((n, t) => n + t.ms, 0);
    assert.ok(Math.abs((b.length - 44) / 2 / 22050 * 1000 - ms) < 2, `${name} lasts ${ms} ms`);
    let peak = 0;
    for (let i = 44; i < b.length; i += 2) peak = Math.max(peak, Math.abs(dv.getInt16(i, true)));
    assert.ok(peak > 1000 && peak < 32767, `${name} is audible and doesn't clip`);
  }
});

test('snapping: halves at the edges, quarters in the corners, maximize at the top', () => {
  const W = 1000, H = 600;
  assert.equal(snapZone(500, 300, W, H), null);
  assert.equal(snapZone(0, 300, W, H), 'left');
  assert.equal(snapZone(999, 300, W, H), 'right');
  assert.equal(snapZone(500, 0, W, H), 'top');
  assert.equal(snapZone(0, 10, W, H), 'top-left');
  assert.equal(snapZone(20, 0, W, H), 'top-left');
  assert.equal(snapZone(999, 590, W, H), 'bottom-right');
  assert.equal(snapZone(10, 600, W, H), 'bottom-left');
  assert.equal(snapZone(500, 600, W, H), null, 'the bottom edge alone is the taskbar, not a snap');
  assert.deepEqual(snapRect('left', W, H), { left: 0, top: 0, width: 500, height: 600 });
  assert.deepEqual(snapRect('right', 1001, H), { left: 501, top: 0, width: 500, height: 600 });
  assert.deepEqual(snapRect('bottom-right', W, H), { left: 500, top: 300, width: 500, height: 300 });
  assert.deepEqual(snapRect('top', W, H), { left: 0, top: 0, width: 1000, height: 600 });
});

test('default apps: the user\'s choice for a type goes first', () => {
  const handlers = [['Photos', 1], ['Browser', 2], ['Notepad', 3]];
  assert.equal(extOf('/home/user/Pictures/Cat.JPG'), 'jpg');
  assert.equal(extOf('/home/user/Makefile'), '');
  assert.equal(extOf('/home/user/.config/x'), '');
  assert.deepEqual(preferHandler(handlers, { jpg: 'Browser' }, 'a.jpg').map(([n]) => n), ['Browser', 'Photos', 'Notepad']);
  assert.deepEqual(preferHandler(handlers, { png: 'Browser' }, 'a.jpg'), handlers);
  assert.deepEqual(preferHandler(handlers, { jpg: 'Paint' }, 'a.jpg'), handlers, 'an app that cannot open it is ignored');
  assert.deepEqual(preferHandler(handlers, {}, 'a.jpg'), handlers);
});

test('every keyboard shortcut is listed once', () => {
  const keys = SHORTCUTS.flatMap(([, rows]) => rows.map(([k]) => k));
  assert.equal(new Set(keys).size, keys.length);
  for (const k of ['Alt+/', 'Alt+N', 'Alt+L', 'Alt+`', 'Ctrl+Space']) assert.ok(keys.includes(k), k);
});
