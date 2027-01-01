import { test, expect } from '@playwright/test';
import { INSTALLABLE } from '../../apps/store/installable.js';

// The App Store's "Installs on your device" section, with jsDelivr, GitHub and
// raw.githubusercontent.com faked by context.route (on the context, so the
// service worker's requests are faked too).

const app = (name) => INSTALLABLE.find((a) => a.name === name);
const cors = { 'Access-Control-Allow-Origin': '*' };

async function signIn(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}
const status = (page, path) => page.evaluate((p) => fetch(p).then((r) => r.status), path);
const text = (page, path) => page.evaluate((p) => fetch(p).then((r) => r.text()), path);

test('installs apps into the filesystem, runs them from fs/, and uninstalls them', async ({ page, context }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });

  // 2048 comes from jsDelivr.
  const g = app('2048').install;
  const files2048 = {
    'index.html': '<!DOCTYPE html><title>Fake 2048</title><link rel="stylesheet" href="style/main.css"><h1>Fake 2048</h1><p id="js">no script</p><script src="js/app.js"></script>',
    'js/app.js': 'document.getElementById("js").textContent = "script loaded from " + location.pathname;',
    'style/main.css': 'h1 { color: rgb(119, 110, 101); }',
    '.github/workflows/ci.yml': 'on: push',
  };
  await context.route(`https://data.jsdelivr.com/v1/packages/gh/${g.gh}@${g.ref}?structure=flat`, (route) => route.fulfill({
    headers: cors, json: { type: 'gh', name: g.gh, version: g.ref, files: Object.entries(files2048).map(([name, body]) => ({ name: '/' + name, hash: 'x', size: body.length })) },
  }));
  await context.route(`https://cdn.jsdelivr.net/gh/${g.gh}@${g.ref}/**`, (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.split(`@${g.ref}/`)[1]);
    return files2048[path] ? route.fulfill({ headers: cors, contentType: 'text/plain', body: files2048[path] }) : route.fulfill({ status: 404, headers: cors, body: 'nope' });
  });

  // JS Paint is "too big" for jsDelivr, so it comes from GitHub's API and raw.githubusercontent.com.
  const j = app('JS Paint').install;
  const filesPaint = { 'index.html': '<!DOCTYPE html><title>Fake Paint</title><h1>Fake Paint</h1>', 'src/app.js': '// paint', 'cypress/e2e.js': '// tests, not needed', 'help/help.html': '<p>help</p>' };
  await context.route(`https://data.jsdelivr.com/v1/packages/gh/${j.gh}@${j.ref}?structure=flat`, (route) => route.fulfill({
    status: 403, headers: cors, json: { status: 403, message: 'Package size exceeded the configured limit of 50 MB.' },
  }));
  await context.route(`https://api.github.com/repos/${j.gh}/git/trees/${j.ref}?recursive=1`, (route) => route.fulfill({
    headers: cors, json: { sha: j.ref, truncated: false, tree: [{ path: 'src', type: 'tree' }, ...Object.entries(filesPaint).map(([path, body]) => ({ path, type: 'blob', size: body.length }))] },
  }));
  await context.route(`https://raw.githubusercontent.com/${j.gh}/${j.ref}/**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.split(`/${j.ref}/`)[1]);
    if (path === 'help/help.html') await new Promise((r) => setTimeout(r, 1500)); // slow enough to see progress
    return route.fulfill({ headers: cors, contentType: 'text/plain', body: filesPaint[path] });
  });

  // Tetris: jsDelivr has never heard of it.
  const t = app('Tetris').install;
  await context.route(`https://data.jsdelivr.com/v1/packages/gh/${t.gh}@${t.ref}?structure=flat`, (route) => route.fulfill({
    status: 404, headers: cors, json: { status: 404, message: "Couldn't find the requested release." },
  }));

  await signIn(page);
  await page.keyboard.press('Alt+t');
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await expect(input).toBeVisible();
  await input.fill('store');
  await input.press('Enter');
  const store = page.frameLocator('iframe[src*="apps/store/index.html"]');
  await expect(store.locator('#device .card.device')).toHaveCount(INSTALLABLE.length);
  // First boot opens the README in Notepad; put the store on top, full size.
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 20000 });
  await page.locator('.wors-window[data-app="app-store"] .wors-title').click();
  await page.locator('.wors-window[data-app="app-store"] .wors-win-max').click();
  const card2048 = store.locator('.card.device[data-slug="2048"]');
  await expect(card2048).toContainText('💾 Installs on your device');
  await expect(card2048).toContainText('MIT');
  await expect(card2048).toContainText('github.com/gabrielecirulli/2048');
  await expect(store.locator('#grid .card').first()).toContainText('🌐 Opens a website');

  // Install 2048.
  await card2048.getByRole('button', { name: 'Install 2048' }).click();
  await expect(card2048.getByRole('button', { name: 'Open' })).toBeVisible();
  await expect(card2048).toContainText('Installed');
  await expect(store.locator('#status')).toContainText('Installed 2048 to /apps/2048.wapp from gh:gabrielecirulli/2048@');
  expect(await text(page, 'fs/apps/2048/index.html')).toBe(files2048['index.html']);
  expect(await text(page, 'fs/apps/2048/js/app.js')).toBe(files2048['js/app.js']);
  expect(await status(page, 'fs/apps/2048/.github/workflows/ci.yml')).toBe(404);
  const wapp = JSON.parse(await text(page, 'fs/apps/2048.wapp'));
  expect(wapp).toMatchObject({ name: '2048', entry: 'fs:/apps/2048/index.html', bundled: true, store: { id: '2048', source: `gh:${g.gh}@${g.ref}`, license: 'MIT', via: 'jsDelivr', files: 3 } });
  await expect(page.locator('.wors-icon[data-app="2048"]')).toBeVisible();

  // Open it: it runs from the WOrS filesystem (inside its own bundled WOrS, of course).
  await card2048.getByRole('button', { name: 'Open' }).click();
  await expect.poll(() => page.frames().some((f) => f.url().includes('/fs/apps/2048/index.html'))).toBe(true);
  const game = page.frames().find((f) => f.url().includes('/fs/apps/2048/index.html'));
  await expect(game.locator('#js')).toHaveText('script loaded from /fs/apps/2048/index.html');
  await expect(game.locator('h1')).toHaveCSS('color', 'rgb(119, 110, 101)');
  await page.locator('.wors-window[data-app="2048"] .wors-win-close').click();
  await expect(page.locator('.wors-window[data-app="2048"]')).toHaveCount(0);

  // JS Paint: falls back to GitHub, skips what it was told to, shows progress.
  const cardPaint = store.locator('.card.device[data-slug="js-paint"]');
  await cardPaint.getByRole('button', { name: 'Install JS Paint' }).click();
  await expect(cardPaint.locator('.busy')).toHaveText(/^\d+\/3 files · .+ of .+$/);
  await expect(cardPaint.locator('.progress')).toBeVisible();
  await expect(cardPaint.getByRole('button', { name: 'Open' })).toBeVisible({ timeout: 15000 });
  expect(await text(page, 'fs/apps/js-paint/help/help.html')).toBe('<p>help</p>');
  expect(await status(page, 'fs/apps/js-paint/cypress/e2e.js')).toBe(404);
  expect(JSON.parse(await text(page, 'fs/apps/js-paint.wapp')).store).toMatchObject({ via: 'GitHub', files: 3 });

  // Tetris: the error is a status code, and nothing is left behind.
  await store.locator('.card.device[data-slug="tetris"]').getByRole('button', { name: 'Install Tetris' }).click();
  await expect(store.locator('#status')).toContainText("Tetris: 404 Not Found: the file list of jakesgordon/javascript-tetris@");
  expect(await status(page, 'fs/apps/tetris.wapp')).toBe(404);
  expect(await status(page, 'fs/apps/tetris/')).toBe(404);
  await expect(store.locator('.card.device[data-slug="tetris"]').getByRole('button', { name: 'Install Tetris' })).toBeVisible();

  await page.screenshot({ path: '.cache/store.png' });

  // Uninstall 2048: the .wapp and its files go.
  await card2048.getByRole('button', { name: 'Uninstall' }).click();
  await store.locator('dialog.wors-confirm').getByRole('button', { name: 'Uninstall' }).click();
  await expect(card2048.getByRole('button', { name: 'Install 2048' })).toBeVisible();
  expect(await status(page, 'fs/apps/2048.wapp')).toBe(404);
  expect(await status(page, 'fs/apps/2048/index.html')).toBe(404);
  await expect(page.locator('.wors-icon[data-app="2048"]')).toHaveCount(0);

  // The kind filter.
  await store.getByRole('button', { name: '🌐 Opens a website' }).click();
  await expect(store.locator('#deviceSection')).toBeHidden();
  await expect(store.locator('#webSection')).toBeVisible();
  await store.getByRole('button', { name: '💾 Installs on your device' }).click();
  await expect(store.locator('#webSection')).toBeHidden();
  await store.locator('#q').fill('pixel');
  await expect(store.locator('#device .card.device')).toHaveCount(1);
  await expect(store.locator('#device .card.device')).toContainText('Piskel');
  expect(errors).toEqual([]);
});

test('an app can come with a config file from the store: KeeWeb is told that it may run in a frame', async ({ page, context }) => {
  const k = app('KeeWeb').install;
  const index = '<!DOCTYPE html><title>Fake KeeWeb</title><p id="ok">refused</p><script>fetch(new URLSearchParams(location.search).get("config")).then((r) => r.json()).then((c) => { if (c.settings.allowIframes) document.getElementById("ok").textContent = "allowed"; });</script>';
  await context.route(`https://data.jsdelivr.com/v1/packages/gh/${k.gh}@${k.ref}?structure=flat`, (route) => route.fulfill({
    headers: cors, json: { files: [{ name: '/index.html', hash: 'x', size: index.length }] },
  }));
  await context.route(`https://cdn.jsdelivr.net/gh/${k.gh}@${k.ref}/index.html`, (route) => route.fulfill({ headers: cors, contentType: 'text/plain', body: index }));
  await signIn(page);
  await page.evaluate(async () => {
    const { INSTALLABLE } = await import('/apps/store/installable.js');
    const { install } = await import('/apps/store/install.js');
    const W = await import('/os/sdk.js');
    await W.launch(await install(INSTALLABLE.find((a) => a.name === 'KeeWeb')));
  });
  await expect(page.frameLocator('.wors-window[data-app="keeweb"] iframe').locator('#ok')).toHaveText('allowed', { timeout: 30000 });
  expect(await text(page, 'fs/apps/keeweb/index.html')).toBe(index);
});

test('store install works from the Terminal too', async ({ page, context }) => {
  const t = app('Tetris').install;
  const files = { 'index.html': '<!DOCTYPE html><title>Fake Tetris</title><p>Press Space</p>', 'texture.jpg': 'jpeg-ish' };
  await context.route(`https://data.jsdelivr.com/v1/packages/gh/${t.gh}@${t.ref}?structure=flat`, (route) => route.fulfill({
    headers: cors, json: { files: Object.entries(files).map(([name, body]) => ({ name: '/' + name, size: body.length })) },
  }));
  await context.route(`https://cdn.jsdelivr.net/gh/${t.gh}@${t.ref}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.split(`@${t.ref}/`)[1];
    return route.fulfill({ headers: cors, body: files[path] });
  });
  await signIn(page);
  await page.keyboard.press('Alt+t');
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await expect(input).toBeVisible();
  await input.fill('http off');
  await input.press('Enter');
  await input.fill('store ls');
  await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('cyberchef');
  await expect(terminal.locator('#term')).toContainText('Apache-2.0');
  await input.fill('store install tetris');
  await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('Tetris: 2/2 files');
  await expect(terminal.locator('#term')).toContainText('Installed Tetris (MIT) -> /apps/tetris.wapp. Run it with: open tetris');
  expect(await text(page, 'fs/apps/tetris/index.html')).toBe(files['index.html']);
  await input.fill('store install solitaire');
  await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('solitaire: no such app in the store');
  await input.fill('open tetris');
  await input.press('Enter');
  await expect.poll(() => page.frames().some((f) => f.url().includes('/fs/apps/tetris/index.html'))).toBe(true);
  await input.fill('uninstall tetris');
  await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('Uninstalled Tetris.');
  expect(await status(page, 'fs/apps/tetris/index.html')).toBe(404);
});
