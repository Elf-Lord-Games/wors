import { test, expect } from '@playwright/test';
import { openTerminal } from './terminal.js';

// GitHub's release API and the bare-metal host are both faked here. The kernel
// runs in a service worker, so routes go on the context, which also sees
// service worker traffic.
async function fakeLatestRelease(context, tag, status = 200) {
  await context.route('https://api.github.com/repos/Elf-Lord-Games/wors/releases/latest', (route) => route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(status === 200
      ? { tag_name: tag, name: `WOrS ${tag}`, body: 'Now with more HTTP status codes.', html_url: `https://github.com/Elf-Lord-Games/wors/releases/tag/${tag}`, published_at: '2026-12-25T00:00:00Z' }
      : { message: 'Server Error' }),
  }));
}

async function bootToDesktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  // First boot seeds the filesystem, which can take a while on a slow CI machine.
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}

const call = (page, method, headers = {}) => page.evaluate(async ([method, headers]) => {
  const r = await fetch('/sys/update', { method, headers, cache: 'no-store' });
  return { status: r.status, body: await r.json() };
}, [method, headers]);

test('sys/update checks GitHub releases and installs in WOrS Lite', async ({ page, context }) => {
  await fakeLatestRelease(context, 'v9.9.9');
  await bootToDesktop(page);

  const newer = await call(page, 'GET');
  expect(newer.status).toBe(426);
  expect(newer.body).toMatchObject({ available: true, host: 'browser', canInstall: true, latest: { tag: 'v9.9.9', version: '9.9.9' } });

  expect((await call(page, 'POST')).status).toBe(403);
  const installed = await call(page, 'POST', { 'X-WOrS-Sudo': 'please' });
  expect([200, 202]).toContain(installed.status);

  // Settings > Updates shows it, with an install button.
  await page.evaluate(() => fetch('/sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Settings', entry: 'apps/settings/index.html', args: { tab: 'updates' } }) }));
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  // A window started through sys/proc can take more than the default 5 s to appear on a slow runner.
  await expect(settings.locator('#updateInfo')).toContainText('426 Upgrade Required', { timeout: 30000 });
  await expect(settings.getByRole('button', { name: 'Install v9.9.9' })).toBeVisible();

  // The terminal has it too.
  const terminal = await openTerminal(page);
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await input.fill('update'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('426 Upgrade Required. Run `update install` to install v9.9.9.');
});

test('sys/update says 200 when current, and 503 when GitHub is down', async ({ page, context }) => {
  await fakeLatestRelease(context, 'v0.0.1');
  await bootToDesktop(page);
  const current = await call(page, 'GET');
  expect(current.status).toBe(200);
  expect(current.body.available).toBe(false);

  await context.unrouteAll();
  await fakeLatestRelease(context, 'v0.0.1', 500);
  expect((await call(page, 'GET')).status).toBe(503);
});

test('on bare metal, sys/update hands the install to the host', async ({ page, context }) => {
  await fakeLatestRelease(context, 'v9.9.9');
  const hostCalls = [];
  await context.route('**/_host/**', async (route) => {
    const req = route.request();
    if (req.headers()['x-wors-host'] !== '1') return route.fulfill({ status: 403, body: '{}' });
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/_host/info')) {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ name: 'WOrS Live', version: '0.3.1', update: true }) });
    }
    if (path.endsWith('/_host/update')) {
      hostCalls.push(req.postDataJSON());
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, installed: 'v9.9.9', version: '9.9.9' }) });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  await bootToDesktop(page);

  const check = await call(page, 'GET');
  expect(check.status).toBe(426);
  expect(check.body).toMatchObject({ current: '0.3.1', host: 'WOrS Live', canInstall: true });

  const install = await call(page, 'POST', { 'X-WOrS-Sudo': 'please' });
  expect(install.status).toBe(202);
  expect(install.body).toMatchObject({ installed: 'v9.9.9', reboot: true });
  expect(hostCalls).toEqual([{ tag: 'v9.9.9' }]);
});
