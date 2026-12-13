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

// CI machines are slower than ours: each test boots its own WOrS, so give it room.
test.beforeEach(() => test.setTimeout(120000));

const errors = [];
test.beforeEach(async ({ page }) => {
  // WORS_CPU_THROTTLE=6 makes this machine as slow as a CI runner (that's how the races below were found).
  if (process.env.WORS_CPU_THROTTLE) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: +process.env.WORS_CPU_THROTTLE });
  errors.length = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(message.text())) errors.push(message.text());
  });
});
test.afterEach(() => expect(errors).toEqual([]));

/**
 * Signs in and goes to the home screen. First boot opens the README by itself, a moment after the desktop
 * appears (much more than a moment on a slow machine): wait for it, or it lands on top of the home screen.
 */
async function home(page) {
  await signIn(page);
  await expect(page.locator('body')).toHaveClass(/wors-phone/);
  await expect(page.locator('.wors-window.wors-focused[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Home', exact: true }).tap();
  await expect(page.locator('.wors-window.wors-focused')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveClass(/wors-phone-app-open/);
  await expect(page.locator('.wors-icon[data-app="terminal"]')).toBeVisible();
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
/** Opens an app by tapping its home screen icon and waits for it to fill the screen. */
async function open(page, app) {
  const icon = page.locator(`.wors-icon[data-app="${app}"]`);
  await expect(icon).toBeVisible();
  await icon.tap();
  const win = page.locator(`.wors-window.wors-focused[data-app="${app}"]`);
  await expect(win).toBeVisible({ timeout: 30000 });
  return page.locator(`.wors-window[data-pid="${await win.getAttribute('data-pid')}"]`);
}

test('phone mode: a home screen of apps, with finger-sized targets', async ({ page }) => {
  await home(page);
  const terminalIcon = page.locator('.wors-icon[data-app="terminal"]');
  await expect(terminalIcon).toBeVisible();
  await expect(page.locator('.wors-icon[data-app="files"]')).toBeVisible();
  await expect(page.locator('.wors-taskbar')).toBeHidden();
  for (const el of [terminalIcon, button(page, 'Back'), button(page, 'Home'), button(page, 'Recents')]) {
    await expect(el).toBeVisible();
    const box = await el.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${shots}/phone-home.png` });
});

test('phone mode: apps open full screen, Recents switches between them, Home keeps them running', async ({ page }) => {
  await home(page);
  const term = await open(page, 'terminal');
  const viewport = page.viewportSize();
  await expect.poll(async () => { const b = await term.boundingBox(); return b && [b.x, b.width]; }).toEqual([0, viewport.width]); // once the opening animation ends
  expect((await term.boundingBox()).height).toBeGreaterThan(viewport.height * 0.8);
  await expect(term.locator('.wors-titlebar')).toBeHidden();
  await expect(page.locator('.wors-status-title')).toHaveText('Terminal');
  const terminal = page.frameLocator(`.wors-window[data-pid="${await term.getAttribute('data-pid')}"] iframe`);
  await expect(terminal.getByRole('textbox', { name: 'Command', exact: true })).toBeVisible({ timeout: 30000 });
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${shots}/phone-app.png` });

  // A second app replaces it on screen.
  await button(page, 'Home').tap();
  await expect(term).toBeHidden();
  const files = await open(page, 'files');
  await expect(term).toBeHidden();

  // Recents lists every window; tapping a card switches to it.
  await button(page, 'Recents').tap();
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

  // Home goes back to the grid; the apps keep running, and tapping an icon returns to the running copy.
  await button(page, 'Home').tap();
  await expect(term).toBeHidden();
  await expect(page.locator('.wors-icon[data-app="terminal"]')).toBeVisible();
  await expect(term).toHaveCount(1);
  await expect(files).toHaveCount(1);
  await page.locator('.wors-icon[data-app="terminal"]').tap();
  await expect(term).toBeVisible();
  await expect(page.locator('.wors-window[data-app="terminal"]')).toHaveCount(1);
});

test('phone mode: Back returns to the app you came from, and Recents closes apps', async ({ page }) => {
  await home(page);
  const term = await open(page, 'terminal');
  const { pid } = await page.evaluate(async () => (await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Notepad', entry: 'apps/notepad/index.html', args: { path: '/home/user/phone.txt' } }) })).json());
  const notepad = page.locator(`.wors-window[data-pid="${pid}"]`);
  await expect(notepad).toBeVisible({ timeout: 30000 });
  await button(page, 'Back').tap();
  await expect(term).toBeVisible();
  await expect(notepad).toBeHidden();
  await button(page, 'Back').tap();
  await expect(term).toBeHidden();
  await expect(page.locator('.wors-icon[data-app="terminal"]')).toBeVisible();

  // Closing from Recents kills the process.
  await button(page, 'Recents').tap();
  const recents = page.getByRole('dialog', { name: 'Recent apps' });
  await recents.getByRole('button', { name: 'Close Notepad: phone.txt' }).tap({ timeout: 30000 });
  await expect(notepad).toHaveCount(0);
  await expect.poll(() => page.evaluate(async (pid) => (await (await fetch('sys/proc')).json()).some((p) => p.pid === pid), pid)).toBe(false);
  await button(page, 'Back').tap();
  await expect(recents).toBeHidden();
});

test('phone mode: long-press for a context menu, toasts clear of the nav bar', async ({ page }) => {
  await home(page);
  // Long-press an icon (real touch events): the menu appears while the finger is still down, as a sheet above the nav bar.
  const iconEl = page.locator('.wors-icon[data-app="terminal"]');
  await expect(iconEl).toBeVisible();
  const icon = await iconEl.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const menu = page.locator('.wors-context');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: icon.x + icon.width / 2, y: icon.y + icon.height / 2 }] });
  await expect(menu).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(menu.getByRole('menuitem', { name: 'Show .wapp file' })).toBeVisible();
  await expect(page.locator('.wors-navbar')).toBeVisible();
  const sheet = await menu.boundingBox();
  const nav = await page.locator('.wors-navbar').boundingBox();
  expect(sheet.y + sheet.height).toBeLessThanOrEqual(nav.y);
  await expect(page.locator('.wors-window.wors-focused')).toHaveCount(0); // the long press didn't also open it
  await button(page, 'Back').tap();
  await expect(menu).toHaveCount(0);

  await page.evaluate(() => window.wors.toast('Hello from the test.'));
  const toast = page.locator('.wors-toast', { hasText: 'Hello from the test.' });
  await expect(toast).toBeVisible();
  const box = await toast.boundingBox();
  expect(box.y + box.height).toBeLessThan(nav.y);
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
