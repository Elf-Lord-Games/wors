import { test, expect, devices } from '@playwright/test';

// The parts of WOrS that make it an operating system rather than a page:
// notifications, quick settings, lock and power, the window switcher,
// snapping, search, Properties, default apps, Undo, and the Settings pages
// behind them. WORS_SHOTS=<dir> keeps screenshots of each.

const shots = process.env.WORS_SHOTS || '.cache';
const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);
const notify = (page, title, body) => page.evaluate(async ([t, b]) => { await fetch('sys/notify', { method: 'POST', body: JSON.stringify({ title: t, body: b, icon: '🧪' }) }); }, [title, body]);
const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  const r = await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
  return (await r.json()).pid;
}, [app, args]);

async function signIn(page, url = '/') {
  await page.goto(url);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}
/** Signs in and waits for the first-boot README, so it doesn't open on top of what the test does next. */
async function desktop(page) {
  await signIn(page);
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

test.beforeEach(() => test.setTimeout(120000));
const errors = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

test.describe('first run', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('a new machine asks for a look, an accent and a text size, then opens the README', async ({ page }) => {
    await signIn(page);
    const setup = page.getByRole('dialog', { name: 'Welcome to WOrS' });
    await expect(setup).toBeVisible();
    await expect(page.locator('.wors-window')).toHaveCount(0); // the README waits for setup
    await setup.getByRole('button', { name: 'Light' }).click();
    await setup.getByRole('button', { name: 'Leaf' }).click();
    await setup.getByRole('combobox', { name: 'Text size' }).selectOption('1.15');
    await setup.getByText('Play system sounds').click();
    await page.screenshot({ path: `${shots}/setup.png` });
    await setup.getByRole('button', { name: 'Get started' }).click();
    await expect(setup).toHaveCount(0);
    await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
    const css = await read(page, 'fs/etc/user.css');
    expect(css).toContain('/* wors:theme */');
    expect(css).toContain('"mode":"light","accent":"#2fa84f"');
    expect(css).toContain('"scale":1.15');
    expect(await read(page, 'fs/etc/kernel.css')).toMatch(/--system-sounds: off;/);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wors-accent').trim())).toBe('#2fa84f');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light');
    // Only once.
    await page.reload();
    await page.keyboard.press('Space');
    await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog', { name: 'Welcome to WOrS' })).toHaveCount(0);
  });
});

test('notification center: toasts, history, dismiss, Do not disturb and the badge', async ({ page }) => {
  await desktop(page);
  await notify(page, 'Backup finished', '1,204 files, 18 MB.');
  const toast = page.locator('.wors-toast', { hasText: '1,204 files' });
  await expect(toast).toBeVisible();
  await expect(page.locator('.wors-tray-bell')).toHaveAttribute('data-count', '1');
  await toast.getByRole('button', { name: 'Dismiss' }).click();
  await expect(toast).toHaveCount(0);

  await page.locator('.wors-clock').click();
  const panel = page.getByRole('dialog', { name: 'Notifications and quick settings' });
  await expect(panel).toBeVisible();
  await expect(page.locator('.wors-tray-bell')).toHaveAttribute('data-count', '0');
  await expect(panel.locator('.wors-note')).toHaveCount(1);
  await expect(panel.locator('.wors-note')).toContainText('Backup finished');
  await expect(panel.locator('.wors-cal-today')).toHaveText(String(new Date().getDate()));
  await page.screenshot({ path: `${shots}/notification-center.png` });

  // Do not disturb: the next one goes straight into the list, without a toast.
  await panel.getByRole('button', { name: /Do not disturb/ }).click();
  await expect(panel.getByRole('button', { name: /Do not disturb/ })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => read(page, 'fs/etc/kernel.css')).toMatch(/--do-not-disturb: on;/);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await notify(page, 'Quiet one', 'Shh.');
  await expect(page.locator('.wors-tray-bell')).toHaveAttribute('data-count', '1');
  await page.waitForTimeout(500);
  await expect(page.locator('.wors-toast', { hasText: 'Shh.' })).toHaveCount(0);
  await page.keyboard.press('Alt+n');
  await expect(panel.locator('.wors-note')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Dismiss Quiet one' }).click();
  await expect(panel.locator('.wors-note')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Clear all' }).click();
  await expect(panel.getByText('No notifications')).toBeVisible();

  // Quick settings: volume is saved in /etc/kernel.css, dark mode in /etc/user.css.
  await panel.getByRole('slider', { name: 'Volume' }).fill('25');
  await expect.poll(() => read(page, 'fs/etc/kernel.css')).toMatch(/--volume: 25;/);
  await panel.getByRole('button', { name: /Dark mode/ }).click();
  await expect.poll(() => read(page, 'fs/etc/user.css')).toContain('"mode":"light"');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light');
  await panel.getByRole('slider', { name: 'Brightness' }).fill('60');
  await expect.poll(() => page.evaluate(() => +getComputedStyle(document.querySelector('.wors-dim')).opacity)).toBeGreaterThan(0.3);
  await panel.getByRole('slider', { name: 'Brightness' }).fill('100');
});

test('lock, sleep and the power menu', async ({ page }) => {
  await desktop(page);
  await page.getByRole('button', { name: 'Start' }).click();
  await page.locator('.wors-menu').getByRole('button', { name: 'Power' }).click();
  const power = page.getByRole('menu');
  for (const item of ['Lock', 'Sleep', 'Sign out', 'Restart', 'Shut down']) await expect(power.getByRole('menuitem', { name: item })).toBeVisible();
  await page.screenshot({ path: `${shots}/power-menu.png` });
  await power.getByRole('menuitem', { name: 'Lock' }).click();
  const lock = page.getByRole('dialog', { name: 'Locked' });
  await expect(lock).toBeVisible();
  await expect(page.locator('.wors-menu')).toBeHidden();
  expect(await page.evaluate(() => document.getElementById('wors-desktop').inert)).toBe(true);
  await expect(lock.locator('.wors-lock-time')).toHaveText(/^\d{2}:\d{2}$/);
  // Hotkeys don't reach the desktop behind it.
  await page.keyboard.press('Alt+t');
  await page.waitForTimeout(400);
  await expect(page.locator('.wors-window[data-app="terminal"]')).toHaveCount(0);
  await page.screenshot({ path: `${shots}/lock-screen.png` });
  // It survives a reload of the tab.
  await page.reload();
  await page.keyboard.press('Space');
  await expect(page.getByRole('dialog', { name: 'Locked' })).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('dialog', { name: 'Locked' })).toHaveCount(0);
  expect(await page.evaluate(() => document.getElementById('wors-desktop').inert)).toBe(false);

  // Sleep is a dark screen; any key wakes it to the lock screen.
  await page.keyboard.press('Alt+l');
  await expect(page.getByRole('dialog', { name: 'Locked' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Locked' })).toHaveCount(0);
  await page.evaluate(() => window.wors.sleep());
  await expect(page.locator('.wors-sleep')).toBeVisible();
  await page.waitForTimeout(700);
  await page.keyboard.press('Shift');
  await expect(page.locator('.wors-sleep')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Locked' })).toBeVisible();
  await page.getByRole('button', { name: 'Unlock' }).click();
});

test('start menu search finds apps, settings pages and system actions; Alt+/ lists the shortcuts', async ({ page }) => {
  await desktop(page);
  await page.keyboard.press('Control+Space');
  const search = page.locator('.wors-menu').getByRole('searchbox', { name: 'Search' });
  await expect(search).toBeFocused();
  await search.fill('text size');
  await expect(page.locator('.wors-menu-item', { hasText: 'Accessibility' })).toBeVisible();
  await search.fill('lock');
  await expect(page.locator('.wors-menu-item', { hasText: 'System' }).filter({ hasText: 'Lock' }).first()).toBeVisible();
  await search.fill('sett');
  await expect(page.locator('.wors-menu-item').first()).toContainText('Settings');
  await search.fill('accessibility');
  await expect(page.locator('.wors-menu-item').first()).toContainText('Accessibility');
  await page.keyboard.press('Enter');
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await expect(settings.getByRole('heading', { name: 'Accessibility' })).toBeVisible();
  await expect(settings.getByRole('button', { name: /Accessibility/ })).toHaveAttribute('aria-current', 'page');

  // Arrow keys walk the menu.
  await page.keyboard.press('Control+Space');
  await expect(search).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.wors-menu-item').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.wors-menu')).toBeHidden();

  await page.keyboard.press('Alt+Slash');
  const keys = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(keys).toBeVisible();
  await expect(keys.locator('kbd', { hasText: 'Space' })).toBeVisible();
  await page.screenshot({ path: `${shots}/shortcuts.png` });
  await page.keyboard.press('Escape');
  await expect(keys).toHaveCount(0);
});

test('Alt+` switches windows, and windows snap to halves and quarters', async ({ page }) => {
  await desktop(page);
  const notepad = page.locator('.wors-window[data-app="notepad"]');
  const pid = await spawn(page, 'taskmgr');
  const taskmgr = page.locator(`.wors-window[data-pid="${pid}"]`);
  await expect(taskmgr).toHaveClass(/wors-focused/);
  await page.locator('.wors-desktop').click({ position: { x: 5, y: 5 }, force: true });
  await page.keyboard.down('Alt');
  await page.keyboard.press('Backquote');
  const switcher = page.getByRole('listbox', { name: 'Switch windows' });
  await expect(switcher).toBeVisible();
  await expect(switcher.getByRole('option', { selected: true })).toContainText('Notepad');
  await page.screenshot({ path: `${shots}/switcher.png` });
  await page.keyboard.up('Alt');
  await expect(switcher).toHaveCount(0);
  await expect(notepad).toHaveClass(/wors-focused/);

  // Drag Notepad's title bar (it is in front now) into the top-right corner: it fills that quarter.
  const bar = notepad.locator('.wors-titlebar');
  const box = await bar.boundingBox();
  const vw = page.viewportSize().width;
  await page.mouse.move(box.x + 60, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(vw - 300, 200, { steps: 5 });
  await page.mouse.move(vw - 1, 4, { steps: 5 });
  await expect(page.locator('.wors-snap-preview')).toBeVisible();
  await page.mouse.up();
  await expect(notepad).toHaveAttribute('data-snap', 'top-right');
  const r = await notepad.boundingBox();
  expect(Math.round(r.x + r.width)).toBeGreaterThanOrEqual(vw - 2);
  expect(r.y).toBeLessThan(2);
  const deskH = await page.locator('.wors-windows').evaluate((el) => el.clientHeight);
  expect(Math.abs(r.height - deskH / 2)).toBeLessThan(3);
});

test('Files: Properties, default apps, Undo after Trash, and dragging a file onto the Desktop', async ({ page }) => {
  await desktop(page);
  await page.evaluate(async () => {
    await fetch('fs/home/user/Documents/notes.md', { method: 'PUT', body: '# Notes\n', headers: { 'X-WOrS-Parents': '1' } });
    await fetch('fs/home/user/Documents/old.txt', { method: 'PUT', body: 'old' });
  });
  await spawn(page, 'files', { path: '/home/user/Documents' });
  const files = page.frameLocator('iframe[src*="apps/files/index.html"]');
  const notes = files.locator('.item', { hasText: 'notes.md' });
  await notes.click({ button: 'right' });
  await files.getByRole('button', { name: 'Properties' }).click();
  const props = files.getByRole('dialog', { name: 'Properties of notes.md' });
  await expect(props).toBeVisible();
  await expect(props).toContainText('Text (.md)');
  await expect(props).toContainText('8 bytes');
  await expect(props).toContainText('/home/user/Documents');
  await props.getByRole('combobox', { name: 'Opens with' }).selectOption('Writer');
  // Polls until the file exists: read() gives "HTTP 404" before the first write.
  await expect.poll(async () => { try { return JSON.parse(await read(page, 'fs/etc/defaults.json')); } catch { return null; } }).toEqual({ md: 'Writer' });
  await page.screenshot({ path: `${shots}/properties.png` });
  await props.getByRole('button', { name: 'Close' }).click();
  await expect(props).toHaveCount(0);
  // Double-clicking it now opens Writer.
  await notes.dblclick();
  await expect(page.locator('.wors-window[data-app="writer"]')).toBeVisible({ timeout: 30000 });
  await page.locator('.wors-window[data-app="writer"] .wors-win-close').click();

  // Move to Trash shows Undo, and Undo puts it back.
  const old = files.locator('.item', { hasText: 'old.txt' });
  await old.click({ button: 'right' });
  await files.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(old).toHaveCount(0);
  const toast = page.locator('.wors-toast', { hasText: 'Moved "old.txt" to the Trash.' });
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => read(page, 'fs/home/user/Documents/old.txt')).toBe('old');
  await expect(old).toBeVisible();

  // Drag and drop between Files and the Desktop moves the file.
  // Playwright cannot drag across an iframe boundary, so hand the Desktop the same drop the
  // browser would: a DataTransfer carrying the path the Files item puts on it.
  await expect(old).toHaveAttribute('draggable', 'true');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('application/x-wors-path', '/home/user/Documents/old.txt');
    const target = document.querySelector('.wors-desktop');
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 400, clientY: 400 }));
    }
  });
  await expect.poll(() => read(page, 'fs/home/user/Desktop/old.txt')).toBe('old');
  await expect(page.locator('.wors-icon', { hasText: 'old.txt' })).toBeVisible();
  expect(await read(page, 'fs/home/user/Documents/old.txt')).toBe('HTTP 404');
  // And the Desktop icon has Properties too (close the windows so they don't cover the icon).
  for (const app of ['files', 'notepad']) await page.locator(`.wors-window[data-app="${app}"] .wors-win-close`).click();
  await page.locator('.wors-icon', { hasText: 'old.txt' }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Properties' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('Settings: text size, high contrast, 12-hour clock and the About page', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'settings', { tab: 'accessibility' });
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await settings.getByRole('combobox', { name: 'Text size' }).selectOption('1.3');
  await expect.poll(() => read(page, 'fs/etc/user.css')).toContain('"scale":1.3');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.wors-taskbar')).height)).toBe('60px');
  await settings.getByRole('checkbox', { name: 'High contrast' }).check();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--wors-accent').trim())).toBe('#ffd400');
  await page.screenshot({ path: `${shots}/high-contrast.png` });
  await settings.getByRole('checkbox', { name: 'High contrast' }).uncheck();
  await settings.getByRole('combobox', { name: 'Text size' }).selectOption('1');
  await expect.poll(() => read(page, 'fs/etc/user.css')).not.toContain('wors:a11y');

  await settings.getByRole('button', { name: /Date & time/ }).click();
  await settings.getByRole('button', { name: '12-hour' }).click();
  await expect.poll(() => read(page, 'fs/etc/kernel.css')).toMatch(/--clock-format: 12h;/);
  await expect(page.locator('.wors-clock-time')).toHaveText(/^\d{1,2}:\d{2} (AM|PM)$/);
  await settings.getByRole('checkbox', { name: 'Show the date in the taskbar' }).uncheck();
  await expect(page.locator('.wors-clock-date')).toHaveCount(0);

  await settings.getByRole('button', { name: /About this system/ }).click();
  await expect(settings.locator('#sysInfo')).toContainText('0.');
  await expect(settings.locator('#sysInfo')).toContainText('Storage');
  await expect(settings.locator('#sysInfo')).toContainText('Browser tab');
});

test.describe('phone', () => {
  const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
  test.use({ ...pixel });

  test('the status bar opens notifications and quick settings; lock works with a finger', async ({ page }) => {
    await signIn(page);
    await expect(page.locator('body')).toHaveClass(/wors-phone/);
    await expect(page.locator('.wors-window.wors-focused[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
    await page.getByRole('button', { name: 'Home', exact: true }).tap();
    await notify(page, 'Package delivered', 'It was a kernel.');
    await expect(page.locator('.wors-status-dot')).toBeVisible();
    await page.locator('.wors-statusbar').tap();
    const panel = page.getByRole('dialog', { name: 'Notifications and quick settings' });
    await expect(panel).toBeVisible();
    await expect(panel.locator('.wors-note')).toContainText('Package delivered');
    const box = await panel.boundingBox();
    const nav = await page.locator('.wors-navbar').boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
    expect(box.width).toBeLessThanOrEqual(page.viewportSize().width);
    for (const t of await panel.locator('.wors-qs-tile').all()) expect((await t.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `${shots}/phone-quick-settings.png` });
    await page.getByRole('button', { name: 'Back', exact: true }).tap();
    await expect(panel).toBeHidden();

    await page.locator('.wors-statusbar').tap();
    await panel.getByRole('button', { name: /^Lock/ }).tap();
    const lock = page.getByRole('dialog', { name: 'Locked' });
    await expect(lock).toBeVisible();
    await expect(lock).toContainText('Swipe up');
    await page.screenshot({ path: `${shots}/phone-lock.png` });
    await lock.getByRole('button', { name: 'Unlock' }).tap();
    await expect(lock).toHaveCount(0);
  });

  test.describe('first run', () => {
    test.use({ storageState: { cookies: [], origins: [] } });
    test('setup fits a phone screen', async ({ page }) => {
      await signIn(page);
      const setup = page.getByRole('dialog', { name: 'Welcome to WOrS' });
      await expect(setup).toBeVisible();
      const box = await setup.boundingBox();
      const vp = page.viewportSize();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
      await expect(setup.getByRole('button', { name: 'Get started' })).toBeInViewport();
      await page.screenshot({ path: `${shots}/phone-setup.png` });
      await setup.getByRole('button', { name: 'Skip' }).tap();
      await expect(setup).toHaveCount(0);
      await expect(page.locator('.wors-window.wors-focused[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
    });
  });
});
