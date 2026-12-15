import { test as base, expect, chromium } from '@playwright/test';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

// The Browser app with WOrS Unchained (extension/) loaded, as on the bootable
// image. The page under test is on the second test server, another origin, so
// WOrS Lite couldn't see inside it at all: here the extension's frame.js
// reports its address, handles find and zoom, turns new-window links into
// tabs, and hands downloads to WOrS. Only Playwright's own Chromium loads
// unpacked extensions from the command line, so this runs there.

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const ext = path.resolve('extension');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wors-unchained-'));
    const context = await chromium.launchPersistentContext(dir, {
      // Windows here won't run Playwright's downloaded Chromium, so locally that's Edge (as in playwright.config.js).
      channel: process.platform === 'win32' ? 'msedge' : 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    // A persistent context doesn't get playwright.config.js's storageState: mark first-run setup done here.
    await context.addInitScript((origin) => { if (location.origin === origin) localStorage.setItem('wors-setup-done', '1'); }, ORIGIN);
    await use(context);
    await context.close();
    fs.rmSync(dir, { recursive: true, force: true });
  },
  page: async ({ context }, use) => { await use(context.pages()[0] || await context.newPage()); },
});

test.beforeEach(() => test.setTimeout(180000));
test.use({ actionTimeout: 30000 });

const PORT = Number(process.env.WORS_TEST_PORT || 8000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const OTHER = `http://127.0.0.1:${PORT + 1}/wors/tests/browser/pages`; // another origin
const CONF = '/fs/home/user/.config/browser';

const pageFrame = (page, name) => page.frames().filter((f) => f.url().includes(`/pages/${name}`)).pop();
const readFile = (page, p) => page.evaluate(async (x) => { const r = await fetch(x, { cache: 'no-store' }); return r.ok ? r.text() : `HTTP ${r.status}`; }, p);

test('Unchained: the address bar follows, find, zoom, new-window links and downloads on another site', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${ORIGIN}/`);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });

  await page.evaluate(async (url) => { const m = await import('./os/sdk.js'); await m.run('browser', { url }); }, `${OTHER}/a.html`);
  await expect.poll(() => page.frames().some((f) => f.url().includes('apps/browser/'))).toBe(true);
  const b = page.frames().find((f) => f.url().includes('apps/browser/'));
  const win = page.locator('.wors-window[data-app="browser"]');
  await win.locator('.wors-title').click();
  await win.locator('.wors-win-max').click();
  await expect(b.locator('body')).toHaveClass(/wors-browser-unchained/, { timeout: 15000 });
  // The extension reports the page's title, though it's another origin.
  await expect(b.locator('.wors-browser-tab.active')).toContainText('Page A', { timeout: 15000 });

  // Find, inside a page WOrS itself can't read.
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+f');
  await page.keyboard.type('needle');
  await expect(b.locator('#findcount')).toHaveText('1 of 3');
  await page.keyboard.press('Enter');
  await expect(b.locator('#findcount')).toHaveText('2 of 3');
  await page.keyboard.press('Escape');

  // Zoom, the same way.
  await b.locator('#menu').focus();
  await page.keyboard.press('Control+Equal');
  await expect(b.locator('#zoom')).toHaveText('110%');
  await expect.poll(() => pageFrame(page, 'a.html').evaluate(() => document.documentElement.style.zoom)).toBe('1.1');

  // Shortcuts work with focus inside the page: frame.js passes them up.
  await pageFrame(page, 'a.html').locator('h1').click();
  await page.keyboard.press('Control+d');
  await expect(b.locator('#star')).toHaveText('★');

  // A target=_blank link becomes a tab; following a link moves the address bar.
  await pageFrame(page, 'a.html').locator('#blank').click();
  await expect(b.locator('.wors-browser-tab')).toHaveCount(2);
  await expect(b.locator('.wors-browser-tab.active')).toContainText('Page B', { timeout: 15000 });
  await pageFrame(page, 'b.html').locator('#to-a').click();
  await expect(b.locator('.wors-browser-tab.active')).toContainText('Page A', { timeout: 15000 });
  await expect(b.locator('#url')).toHaveValue(`${OTHER}/a.html`);

  // A download link lands in ~/Downloads, not on the real computer.
  await expect.poll(() => !!pageFrame(page, 'a.html')).toBe(true);
  await pageFrame(page, 'a.html').locator('#dl').click();
  await expect(b.locator('#status')).toContainText('/home/user/Downloads/', { timeout: 20000 });
  expect(await readFile(page, '/fs/home/user/Downloads/notes.txt')).toBe('Notes from the test page.\n');

  // History came from the extension's reports.
  await expect.poll(async () => { try { return JSON.parse(await readFile(page, `${CONF}/history.json`)).map((h) => h.title); } catch { return []; } }, { timeout: 10000 })
    .toEqual(expect.arrayContaining(['Page A', 'Page B']));
  expect(errors).toEqual([]);
});
