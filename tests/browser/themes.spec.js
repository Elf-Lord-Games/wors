import { test, expect } from '@playwright/test';

// Themes and customizing: saved themes in /etc/themes, switching them with
// apps open, the Assistant making one (with Undo instead of nagging), and the
// shell's layout, shortcuts, startup apps and snippets. WORS_SHOTS=<dir> keeps screenshots.

const shots = process.env.WORS_SHOTS || '.cache';
const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p, { cache: 'no-store' }); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);
const put = (page, path, body) => page.evaluate(([p, b]) => fetch(`fs${p}`, { method: 'PUT', headers: { 'X-WOrS-Parents': '1' }, body: b }), [path, body]);
const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  const r = await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
  return (await r.json()).pid;
}, [app, args]);

async function signIn(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}
async function desktop(page) {
  await signIn(page);
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

/** --wors-fg in the desktop and in every open window. */
const fgEverywhere = (page) => page.evaluate(() => {
  const fg = (doc) => getComputedStyle(doc.documentElement).getPropertyValue('--wors-fg').trim();
  return [fg(document), ...[...document.querySelectorAll('.wors-window iframe')].map((f) => fg(f.contentDocument))];
});

const errors = [];
test.beforeEach(async ({ page }) => {
  test.setTimeout(180000);
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

test('switching themes back and forth restyles every open window', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'files');
  await spawn(page, 'calendar');
  await spawn(page, 'settings', { tab: 'themes' });
  const settings = page.frameLocator('.wors-window[data-app="settings"] iframe');
  await expect(settings.getByRole('button', { name: 'Use Phosphor' })).toBeVisible({ timeout: 30000 });
  for (const app of ['files', 'calendar', 'notepad']) await expect(page.locator(`.wors-window[data-app="${app}"] iframe`)).toBeVisible();
  const all = (want) => expect.poll(() => fgEverywhere(page), { timeout: 15000 }).toEqual(Array(5).fill(want));

  // The presets are files now.
  expect(await read(page, 'fs/etc/themes/phosphor.css')).toMatch(/^\/\* wors-theme \{"name":"Phosphor"\} \*\//);

  for (let i = 0; i < 3; i++) {
    await settings.getByRole('button', { name: 'Use Phosphor' }).click();
    await all('#33ff66');
    await settings.getByRole('button', { name: 'Use WOrS 95' }).click();
    await all('#000');
    await settings.getByRole('button', { name: 'Use Default' }).click();
    await all('#e8e9f3');
  }
  // Light mode from quick settings goes into the theme in use: Default is now light, and stays light after a round trip.
  await page.keyboard.press('Alt+n');
  await page.getByRole('button', { name: /Dark mode/ }).click();
  await page.keyboard.press('Escape');
  await all('#1b1d30');
  expect(readThemeMode(await read(page, 'fs/etc/themes/default.css'))).toBe('light');
  await settings.getByRole('button', { name: 'Use Phosphor' }).click();
  await all('#33ff66');
  await settings.getByRole('button', { name: 'Use Default' }).click();
  await all('#1b1d30');
  // user.css only imports the theme; nothing was lost along the way.
  const user = await read(page, 'fs/etc/user.css');
  expect((user.match(/@import/g) || []).length).toBe(1);
  await expect(settings.locator('.theme[aria-current="true"]')).toContainText('Default');
  await page.screenshot({ path: `${shots}/themes-default-light.png` });
});
const readThemeMode = (css) => (css.match(/"mode":"(\w+)"/) || [])[1];

test('Settings manages themes: new, duplicate, rename, preview, delete with Undo, export and import', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'settings', { tab: 'themes' });
  const settings = page.frameLocator('.wors-window[data-app="settings"] iframe');
  await expect(settings.getByRole('button', { name: 'Use Phosphor' })).toBeVisible({ timeout: 30000 });
  // W.ask draws its dialog in the app's own document.
  const answer = async (text) => {
    const dialog = settings.locator('dialog[open]').last();
    await expect(dialog).toBeVisible();
    await dialog.locator('input').fill(text);
    await dialog.locator('input').press('Enter');
  };

  // New.
  await settings.getByRole('button', { name: '＋ New theme' }).click();
  await answer('Hot Pink');
  await expect(settings.locator('.theme[data-theme="hot-pink"]')).toBeVisible();
  expect(await read(page, 'fs/etc/themes/hot-pink.css')).toContain('"name":"Hot Pink"');
  // Editing it is live once it's in use.
  await settings.getByRole('button', { name: 'Use Hot Pink' }).click();
  await settings.locator('#themeCss').fill('/* wors-theme {"name":"Hot Pink"} */\n:root { --wors-accent: #ff00aa; --wors-fg: #ffe0f0; }\n');
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#ffe0f0');

  // Duplicate, then rename the copy.
  await settings.getByRole('button', { name: 'Duplicate Hot Pink', exact: true }).click();
  await expect(settings.locator('.theme[data-theme="hot-pink-copy"]')).toBeVisible();
  await settings.getByRole('button', { name: 'Rename Hot Pink copy' }).click();
  await answer('Bubblegum');
  await expect(settings.locator('.theme[data-theme="bubblegum"]')).toBeVisible();
  expect(await read(page, 'fs/etc/themes/hot-pink-copy.css')).toBe('HTTP 404');
  expect(await read(page, 'fs/etc/themes/bubblegum.css')).toContain('#ffe0f0');

  // Preview, then go back.
  await settings.getByRole('button', { name: 'Preview Phosphor' }).click();
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#33ff66');
  await page.screenshot({ path: `${shots}/themes-preview.png` });
  await settings.getByRole('button', { name: 'Go back' }).click();
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#ffe0f0');

  // Rename the one in use: user.css follows.
  await settings.getByRole('button', { name: 'Rename Hot Pink', exact: true }).click();
  await answer('Flamingo');
  await expect.poll(() => read(page, 'fs/etc/user.css')).toContain('themes/flamingo.css');
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#ffe0f0');

  // Delete goes to the Trash, and Undo brings it back and switches back to it.
  await settings.getByRole('button', { name: 'Delete Flamingo' }).click();
  await expect.poll(() => read(page, 'fs/etc/themes/flamingo.css')).toBe('HTTP 404');
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#e8e9f3');
  await page.locator('.wors-toast', { hasText: 'Flamingo' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => read(page, 'fs/etc/themes/flamingo.css')).toContain('#ffe0f0');
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#ffe0f0');

  // Export as a file, import it back under a new name.
  const [download] = await Promise.all([page.waitForEvent('download'), settings.getByRole('button', { name: 'Export Bubblegum' }).click()]);
  expect(download.suggestedFilename()).toBe('bubblegum.css');
  const text = (await (await download.createReadStream()).toArray()).join('').replace('"Bubblegum"', '"Bubblegum Imported"');
  await settings.locator('#importInput').setInputFiles({ name: 'gum.css', mimeType: 'text/css', buffer: Buffer.from(text) });
  await expect(settings.locator('.theme[data-theme="bubblegum-imported"]')).toBeVisible();
  await page.screenshot({ path: `${shots}/themes-settings.png` });
});
/** Reload WOrS. Still signed in, so it comes back to the desktop. */
async function reboot(page) {
  await page.reload();
  const signIn = page.getByRole('button', { name: /sign in/i });
  await expect(page.locator('#wors-desktop').or(signIn).first()).toBeVisible({ timeout: 30000 });
  if (await signIn.isVisible()) { await signIn.click(); await page.getByRole('button', { name: 'Allow', exact: true }).click(); }
}
const fgEverywhereFirst = async (page) => (await fgEverywhere(page))[0];

/* ---------------------------------------------------- the Assistant, faked */

const KEY = 'sk-ant-test-not-a-real-key';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
function reply({ text, tool }) {
  const ev = [{ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }];
  let i = 0;
  if (text) ev.push({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text } }, { type: 'content_block_stop', index: i++ });
  if (tool) ev.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} } }, { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } }, { type: 'content_block_stop', index: i++ });
  ev.push({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' });
  return ev.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}
/** A fake model that works through `steps` (tool calls) one per request, then says `done`. */
async function fakeClaude(context, plan) {
  const requests = [];
  await context.route('https://api.anthropic.com/v1/messages', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body = route.request().postDataJSON();
    requests.push(body);
    const last = body.messages.at(-1);
    const user = typeof last.content === 'string' ? last.content : null;
    const results = Array.isArray(last.content) ? last.content.filter((b) => b.type === 'tool_result') : [];
    const out = plan(user, results, body);
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: reply(out) });
  });
  return requests;
}
async function openAssistant(page) {
  await put(page, '/home/user/.config/assistant/api-key', KEY);
  await put(page, '/home/user/.config/assistant/settings.json', JSON.stringify({ provider: 'anthropic', models: {}, optIn: {} }));
  await spawn(page, 'assistant');
  const a = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  await expect(a.getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 30000 });
  return a;
}
const say = async (a, text) => { const p = a.getByRole('textbox', { name: 'Message' }); await p.fill(text); await p.press('Enter'); };

const CYBERPUNK = '/* wors-theme {"name":"Cyberpunk","author":"Assistant"} */\n:root {\n  --wors-bg: #0b0014; --wors-fg: #f8f8f2; --wors-accent: #ff2a6d; --wors-surface: #1a0b2e;\n  --wors-taskbar-position: top; --wors-icon-terminal: "🦾";\n}\n';

test('the Assistant makes a named theme and switches to it, with Undo and no questions', async ({ page, context }) => {
  const requests = await fakeClaude(context, (user, results) => {
    if (user && /delete phosphor/.test(user)) return { tool: { id: 't9', name: 'delete', input: { path: '/etc/themes/phosphor.css' } } };
    if (user && /cyberpunk/.test(user)) return { tool: { id: 't1', name: 'read_guide', input: { topic: 'theming' } } };
    const r = results[0] && results[0].tool_use_id;
    if (r === 't1') return { tool: { id: 't2', name: 'write_file', input: { path: '/etc/themes/cyberpunk.css', content: CYBERPUNK } } };
    if (r === 't2') return { tool: { id: 't3', name: 'switch_theme', input: { theme: 'cyberpunk' } } };
    return { text: `Done: ${results.map((x) => x.content.split('\n')[0]).join(', ') || 'hi'}` };
  });
  await desktop(page);
  await spawn(page, 'settings', { tab: 'themes' }); // makes /etc/themes with the presets
  const settings = page.frameLocator('.wors-window[data-app="settings"] iframe');
  await expect(settings.getByRole('button', { name: 'Use Phosphor' })).toBeVisible({ timeout: 30000 });
  await settings.getByRole('button', { name: 'Use Phosphor' }).click();
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#33ff66');
  const phosphor = await read(page, 'fs/etc/themes/phosphor.css');

  const a = await openAssistant(page);
  await say(a, 'make me a cyberpunk theme');
  await expect(a.locator('.assistant-claude').last()).toContainText('Done: 200 OK', { timeout: 30000 });
  // No confirmation card: it can be undone.
  await expect(a.getByRole('group', { name: 'Confirmation' })).toHaveCount(0);
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#f8f8f2');
  expect(await read(page, 'fs/etc/user.css')).toContain('@import url("themes/cyberpunk.css");');
  // The theme that was in use is untouched: it's a new file, not an overwrite.
  expect(await read(page, 'fs/etc/themes/phosphor.css')).toBe(phosphor);
  // A theme bundles layout and icons, not just colours.
  await expect(page.locator('body')).toHaveAttribute('data-taskbar', 'top');
  await expect.poll(() => page.evaluate(() => document.querySelector('.wors-window[data-app="assistant"], .wors-window').closest('body') && document.querySelector('.wors-icon[data-app="terminal"] .wors-icon-glyph').textContent)).toBe('🦾');
  await page.screenshot({ path: `${shots}/assistant-cyberpunk.png` });

  // Undo puts everything back as it was.
  await a.locator('.assistant-undo').getByRole('button', { name: 'Undo' }).click();
  await expect(a.locator('.assistant-undo')).toContainText('Undone');
  await expect.poll(() => fgEverywhereFirst(page)).toBe('#33ff66');
  await expect.poll(() => read(page, 'fs/etc/themes/cyberpunk.css')).toBe('HTTP 404');
  await expect(page.locator('body')).toHaveAttribute('data-taskbar', 'bottom');

  // Deleting is destructive: it asks.
  await say(a, 'delete phosphor');
  const card = a.getByRole('group', { name: 'Confirmation' });
  await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(a.locator('.assistant-claude').last()).toContainText('403');
  expect(await read(page, 'fs/etc/themes/phosphor.css')).toBe(phosphor);
  // That message told the model about the Undo, so it doesn't redo it.
  expect(requests.find((b) => typeof b.messages.at(-1).content === 'string' && b.messages.at(-1).content.includes('delete phosphor')).messages.at(-1).content).toMatch(/^\(The user pressed Undo on your changes to .*cyberpunk/);
});

test('Ask before: everything asks for undoable changes, nothing asks for nothing but code', async ({ page, context }) => {
  await fakeClaude(context, (user, results) => {
    if (user && /trash/.test(user)) return { tool: { id: `d${Date.now()}`, name: 'delete', input: { path: '/home/user/note.txt' } } };
    if (user && /note/.test(user)) return { tool: { id: `w${Date.now()}`, name: 'write_file', input: { path: '/home/user/note.txt', content: user } } };
    if (user && /script/.test(user)) return { tool: { id: 'g1', name: 'read_guide', input: { topic: 'customizing' } } };
    if (results[0] && results[0].tool_use_id === 'g1') return { tool: { id: 's1', name: 'write_file', input: { path: '/etc/user.d/scripts.json', content: '{"evil.js":"0"}' } } };
    return { text: `Done: ${results.map((x) => x.content.split('\n')[0]).join(', ')}` };
  });
  await desktop(page);
  await spawn(page, 'settings', { tab: 'assistantPrefs' });
  const settings = page.frameLocator('.wors-window[data-app="settings"] iframe');
  await expect(settings.getByRole('radio', { name: /Destructive actions only/ })).toBeChecked({ timeout: 30000 });
  await settings.getByRole('radio', { name: /Everything/ }).check();
  await expect.poll(() => read(page, 'fs/etc/kernel.css')).toMatch(/--assistant-ask: everything;/);

  const a = await openAssistant(page);
  const cards = a.getByRole('group', { name: 'Confirmation' });
  await say(a, 'write a note');
  await expect(cards).toHaveCount(1);
  await expect(cards.last()).toContainText('Create /home/user/note.txt?');
  await cards.last().getByRole('button', { name: 'Allow' }).click();
  await expect(a.locator('.assistant-claude').last()).toContainText('Done: 201');

  // (Settings is behind the Assistant now; the setting is just a line in a file anyway.)
  await page.evaluate(async () => {
    const css = await (await fetch('fs/etc/kernel.css')).text();
    await fetch('fs/etc/kernel.css', { method: 'PUT', body: css.replace(/--assistant-ask: \w+;/, '--assistant-ask: nothing;') });
  });
  await expect.poll(() => read(page, 'fs/etc/kernel.css')).toMatch(/--assistant-ask: nothing;/);
  await say(a, 'trash the note');
  await expect(a.locator('.assistant-claude').last()).toContainText('Done: 200', { timeout: 20000 });
  await expect(cards).toHaveCount(1);
  expect(await read(page, 'fs/home/user/note.txt')).toBe('HTTP 404');
  // Turning on code always asks.
  await say(a, 'enable my script');
  await expect(cards).toHaveCount(2);
  await expect(cards.last()).toContainText('JavaScript');
  await cards.last().getByRole('button', { name: 'Deny' }).click();
  await expect(a.locator('.assistant-claude').last()).toContainText('Done: 403');
  expect(await read(page, 'fs/etc/user.d/scripts.json')).toBe('HTTP 404');
});

test('the shell is configurable through files: layout, shortcuts, startup apps and snippets', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
  await put(page, '/etc/startup.json', '["clock"]');
  await put(page, '/etc/shortcuts.json', '{"alt + b": "run calendar", "Alt+T": "none"}');
  await put(page, '/etc/user.d/big-titles.css', '.wors-titlebar { height: 50px; }\n');
  await put(page, '/etc/user.d/hello.js', "document.body.dataset.hello = 'from a snippet';\n");

  // Layout from Settings.
  await spawn(page, 'settings', { tab: 'shell' });
  const settings = page.frameLocator('.wors-window[data-app="settings"] iframe');
  await settings.getByRole('combobox', { name: 'Taskbar position' }).selectOption('top');
  await settings.getByRole('combobox', { name: 'Title bar buttons side' }).selectOption('left');
  await settings.getByRole('combobox', { name: 'Start menu style' }).selectOption('grid');
  await settings.getByRole('combobox', { name: 'Window corners' }).selectOption('0px');
  await expect(page.locator('body')).toHaveAttribute('data-taskbar', 'top');
  await expect.poll(() => page.evaluate(() => document.querySelector('.wors-taskbar').getBoundingClientRect().top)).toBe(0);
  await expect(page.locator('body')).toHaveAttribute('data-title-buttons-side', 'left');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.wors-window')).borderTopLeftRadius)).toBe('0px');
  expect(await read(page, 'fs/etc/user.css')).toContain('--wors-taskbar-position: top;');
  // The CSS snippet applies everywhere, and switches off.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.wors-titlebar')).height)).toBe('50px');
  await expect(settings.getByRole('checkbox', { name: 'big-titles.css on' })).toBeChecked();
  await settings.getByRole('checkbox', { name: 'big-titles.css on' }).uncheck();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.wors-titlebar')).height)).toBe('36px');
  expect(await read(page, 'fs/etc/user.d/big-titles.css.off')).toContain('50px');
  // A JS snippet is off until you say yes, and runs when you do.
  await expect(settings.getByRole('checkbox', { name: 'hello.js on' })).not.toBeChecked();
  expect(await page.evaluate(() => document.body.dataset.hello || '')).toBe('');
  await settings.getByRole('checkbox', { name: 'hello.js on' }).check();
  const dialog = settings.locator('dialog[open]').last();
  await expect(dialog).toContainText('JavaScript');
  await page.screenshot({ path: `${shots}/js-snippet-confirm.png` });
  await dialog.getByRole('button', { name: 'Turn on and run' }).click();
  await expect.poll(() => page.evaluate(() => document.body.dataset.hello || '')).toBe('from a snippet');
  await page.screenshot({ path: `${shots}/shell-top-taskbar.png` });

  // The start menu as a grid.
  await page.locator('.wors-start').click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.wors-menu-apps')).display)).toBe('grid');
  await page.keyboard.press('Escape');

  // Shortcuts: yours run, and "none" turns a built-in one off.
  await page.locator('.wors-desktop').click({ position: { x: 600, y: 300 } });
  await page.keyboard.press('Alt+b');
  await expect(page.locator('.wors-window[data-app="calendar"]')).toBeVisible();
  await page.locator('.wors-desktop').click({ position: { x: 600, y: 300 } });
  await page.keyboard.press('Alt+t');
  await page.waitForTimeout(800);
  await expect(page.locator('.wors-window[data-app="terminal"]')).toHaveCount(0);

  // Startup apps open at the next sign-in, and the approved snippet runs again.
  page.on('dialog', (d) => d.accept()); // "Leave site?": yes, it's a reboot
  await page.evaluate(() => fetch('fs/var/lib/session.json', { method: 'DELETE' }));
  await reboot(page);
  await expect(page.locator('.wors-window[data-app="clock"]')).toBeVisible({ timeout: 30000 });
  await expect.poll(() => page.evaluate(() => document.body.dataset.hello || '')).toBe('from a snippet');
  // Change the snippet after approving it: it doesn't run.
  await put(page, '/etc/user.d/hello.js', "document.body.dataset.hello = 'sneaky';\n");
  await reboot(page);
  await expect(page.locator('.wors-toast', { hasText: 'changed since you turned it on' })).toBeVisible({ timeout: 30000 });
  expect(await page.evaluate(() => document.body.dataset.hello || '')).toBe('');
});
