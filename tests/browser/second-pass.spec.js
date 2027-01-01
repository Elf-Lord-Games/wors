import { test, expect } from '@playwright/test';

// A second pass of real use: Code says when it has unsaved work, Photos opens
// files that are already in WOrS, importing never writes over a file that is
// there, and Task Manager says its memory figures are invented.

const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
}, [app, args]);
const put = (page, path, body) => page.evaluate(async ([p, b]) => {
  const r = await fetch(`fs${p}`, { method: 'PUT', body: b, headers: { 'X-WOrS-Parents': '1' } });
  if (!r.ok) throw new Error(`PUT ${p}: ${r.status}`);
}, [path, body]);
const get = (page, path) => page.evaluate(async (p) => {
  const r = await fetch(`fs${p}`);
  return r.ok ? r.text() : null;
}, path);

// The button is in the page before the app's script has run: a file picked then goes nowhere.
const canPick = (app) => expect.poll(() => app.locator('#pick').evaluate((i) => !!i.onchange), { timeout: 30000 }).toBe(true);

async function desktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

test.beforeEach(() => test.setTimeout(120000));

test("Code's title says when there are unsaved changes, so closing can ask", async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/hello.js', 'console.log(1);\n');
  await spawn(page, 'code', { path: '/home/user/hello.js' });
  const win = page.locator('.wors-window[data-app="code"]');
  await expect(win.locator('.wors-title-text')).toHaveText('Code: hello.js', { timeout: 30000 });
  const code = page.frameLocator('.wors-window[data-app="code"] iframe');
  await code.locator('#text').click();
  await page.keyboard.press('End');
  await page.keyboard.type('// more');
  await expect(win.locator('.wors-title-text')).toHaveText('Code: hello.js •');
  await page.keyboard.press('Control+s');
  await expect(win.locator('.wors-title-text')).toHaveText('Code: hello.js');
  expect(await get(page, '/home/user/hello.js')).toContain('// more');
});

test('Photos opens an image that is already in WOrS', async ({ page }) => {
  await desktop(page);
  // A 1×1 PNG.
  await page.evaluate(async () => {
    const b = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    await fetch('fs/home/user/Pictures/dot.png', { method: 'PUT', body: b, headers: { 'X-WOrS-Parents': '1' } });
  });
  await spawn(page, 'photos');
  const photos = page.frameLocator('.wors-window[data-app="photos"] iframe');
  await photos.getByRole('button', { name: 'Open…' }).click();
  const dialog = photos.locator('dialog.wors-pick');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Pictures/ }).click();
  await dialog.getByRole('button', { name: /dot\.png/ }).dblclick();
  await expect(photos.locator('#name')).toHaveText('/home/user/Pictures/dot.png');
  await expect(page.locator('.wors-window[data-app="photos"] .wors-title-text')).toHaveText('Photos: dot.png');
});

test('importing into Photos keeps a picture that has the same name', async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/Pictures/cat.png', 'the first cat');
  await spawn(page, 'photos');
  const photos = page.frameLocator('.wors-window[data-app="photos"] iframe');
  await expect(photos.getByRole('button', { name: 'Import…' })).toBeVisible({ timeout: 30000 });
  await canPick(photos);
  await photos.locator('#pick').setInputFiles({ name: 'cat.png', mimeType: 'image/png', buffer: Buffer.from('the second cat') });
  await expect(photos.locator('#name')).toHaveText('/home/user/Pictures/cat (2).png');
  expect(await get(page, '/home/user/Pictures/cat.png')).toBe('the first cat');
  expect(await get(page, '/home/user/Pictures/cat (2).png')).toBe('the second cat');
});

test('adding to Media Player keeps a song that has the same name', async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/Music/song.mp3', 'the first song');
  await spawn(page, 'media');
  const media = page.frameLocator('.wors-window[data-app="media"] iframe');
  await expect(media.locator('#list')).toContainText('song.mp3', { timeout: 30000 });
  await canPick(media);
  await media.locator('#pick').setInputFiles({ name: 'song.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('the second song') });
  await expect.poll(() => get(page, '/home/user/Music/song (2).mp3')).toBe('the second song');
  expect(await get(page, '/home/user/Music/song.mp3')).toBe('the first song');
});

test('Task Manager shows no invented memory figures', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'taskmgr');
  const tm = page.frameLocator('.wors-window[data-app="taskmgr"] iframe');
  await expect(tm.locator('#rows tr').first()).toContainText('End task', { timeout: 30000 });
  await expect(tm.locator('thead').first().locator('th')).toHaveText(['PID', 'Name', 'State', 'Priority', '']);
  await expect(tm.locator('#rows tr').first().locator('td')).toHaveCount(5);
  await expect(tm.locator('.stat')).toHaveText([/processes/, /kernels running/, /disk/]);
});
