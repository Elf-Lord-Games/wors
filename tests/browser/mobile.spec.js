import { test, expect, devices } from '@playwright/test';

// WOrS on a phone: a Pixel 7 (412 x 915, touch, coarse pointer) gets phone mode by itself.
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
test.use({ ...pixel });

const shots = process.env.WORS_SHOTS || '.cache';

async function signIn(page, url = '/') {
  await page.goto(url);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}

const noHorizontalOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth);

test('phone mode: home screen, full-screen apps, Recents, Back and Home', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(message.text())) errors.push(message.text());
  });
  await signIn(page);
  await expect(page.locator('body')).toHaveClass(/wors-phone/);
  // First boot opens the README; start from the home screen.
  await page.getByRole('button', { name: 'Home', exact: true }).tap();
  await expect(page.locator('.wors-window.wors-focused')).toHaveCount(0);

  // The home screen: the same apps as the desktop, in a grid, with tap targets a finger can hit.
  const terminalIcon = page.locator('.wors-icon[data-app="terminal"]');
  await expect(terminalIcon).toBeVisible();
  await expect(page.locator('.wors-icon[data-app="files"]')).toBeVisible();
  await expect(page.locator('.wors-taskbar')).toBeHidden();
  for (const el of [terminalIcon, page.getByRole('button', { name: 'Back', exact: true }), page.getByRole('button', { name: 'Recents', exact: true })]) {
    const box = await el.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${shots}/phone-home.png` });

  // Tap an app: it opens full screen, with no window chrome.
  await terminalIcon.tap();
  const term = page.locator('.wors-window[data-app="terminal"]');
  await expect(term).toBeVisible();
  const viewport = page.viewportSize();
  await expect.poll(async () => { const b = await term.boundingBox(); return [b.x, b.width]; }).toEqual([0, viewport.width]); // once the opening animation ends
  expect((await term.boundingBox()).height).toBeGreaterThan(viewport.height * 0.8);
  await expect(term.locator('.wors-titlebar')).toBeHidden();
  await expect(page.locator('.wors-status-title')).toHaveText('Terminal');
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  await expect(terminal.getByRole('textbox', { name: 'Command', exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${shots}/phone-app.png` });

  // A second app replaces it on screen; Back returns to the first, which kept running.
  await page.getByRole('button', { name: 'Home', exact: true }).tap();
  await expect(term).toBeHidden();
  await page.locator('.wors-icon[data-app="files"]').tap();
  const files = page.locator('.wors-window[data-app="files"]');
  await expect(files).toBeVisible();
  await expect(term).toBeHidden();

  // Recents lists both; tapping a card switches to it.
  await page.getByRole('button', { name: 'Recents', exact: true }).tap();
  const recents = page.getByRole('dialog', { name: 'Recent apps' });
  await expect(recents).toBeVisible();
  await expect(recents.locator('.wors-recent')).toHaveCount(await page.locator('.wors-window').count());
  await expect(recents.getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  await expect(recents.getByRole('button', { name: /^Open Files/ })).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${shots}/phone-recents.png` });
  await recents.getByRole('button', { name: 'Open Terminal' }).tap();
  await expect(recents).toBeHidden();
  await expect(term).toBeVisible();
  await expect(files).toBeHidden();

  // Home goes back to the grid; the apps keep running.
  await page.getByRole('button', { name: 'Home', exact: true }).tap();
  await expect(term).toBeHidden();
  await expect(terminalIcon).toBeVisible();
  expect(await page.locator('.wors-window').count()).toBeGreaterThanOrEqual(2);

  // Back from an app opened by another app returns to the one that opened it.
  await terminalIcon.tap();
  await expect(term).toBeVisible();
  const { pid } = await page.evaluate(async () => (await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Notepad', entry: 'apps/notepad/index.html', args: { path: '/home/user/phone.txt' } }) })).json());
  const notepad = page.locator(`.wors-window[data-pid="${pid}"]`);
  await expect(notepad).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(term).toBeVisible();
  await expect(notepad).toBeHidden();
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(term).toBeHidden();
  await expect(terminalIcon).toBeVisible();

  // Closing from Recents kills the process.
  await page.getByRole('button', { name: 'Recents', exact: true }).tap();
  await recents.getByRole('button', { name: 'Close Notepad: phone.txt' }).tap();
  await expect(notepad).toHaveCount(0);
  await expect.poll(() => page.evaluate(async (pid) => (await (await fetch('sys/proc')).json()).some((p) => p.pid === pid), pid)).toBe(false);
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(recents).toBeHidden();

  // Long-press an icon for its context menu, shown as a sheet above the nav bar.
  const icon = await terminalIcon.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const point = { x: icon.x + icon.width / 2, y: icon.y + icon.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForTimeout(800);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const menu = page.locator('.wors-context');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Show .wapp file' })).toBeVisible();
  const sheet = await menu.boundingBox();
  const nav = await page.locator('.wors-navbar').boundingBox();
  expect(sheet.y + sheet.height).toBeLessThanOrEqual(nav.y);
  await expect(page.locator('.wors-window.wors-focused')).toHaveCount(0); // the long press didn't also open it
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await expect(menu).toHaveCount(0);

  // Toasts drop from the top, clear of the nav bar.
  await page.evaluate(() => window.wors.toast('Hello from the test.'));
  const toast = await page.locator('.wors-toast').last().boundingBox();
  expect(toast.y + toast.height).toBeLessThan(nav.y);
  expect(errors).toEqual([]);
});

test('phone mode can be forced off with ?mobile=0, and on with the kernel setting', async ({ page }) => {
  await signIn(page, '/?mobile=0');
  await expect(page.locator('body')).not.toHaveClass(/wors-phone/);
  await expect(page.locator('.wors-taskbar')).toBeVisible();
  await expect(page.locator('.wors-navbar')).toBeHidden();
  // Without the URL override, --phone-mode in /etc/kernel.css decides.
  await page.evaluate(async () => {
    const css = await (await fetch('fs/etc/kernel.css')).text();
    await fetch('fs/etc/kernel.css', { method: 'PUT', body: css.replace(/--phone-mode:\s*[a-z]+;/, '--phone-mode: off;') });
  });
  await page.goto('/');
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('body')).not.toHaveClass(/wors-phone/);
  await page.evaluate(async () => {
    const css = await (await fetch('fs/etc/kernel.css')).text();
    await fetch('fs/etc/kernel.css', { method: 'PUT', body: css.replace(/--phone-mode:\s*[a-z]+;/, '--phone-mode: auto;') });
  });
  // Live: saving kernel.css switches modes without a reboot.
  await expect(page.locator('body')).toHaveClass(/wors-phone/);
  await expect(page.locator('.wors-navbar')).toBeVisible();
});
