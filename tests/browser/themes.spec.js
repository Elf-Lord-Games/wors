import { test, expect } from '@playwright/test';

// Themes: switching them in Settings restyles every open window, every time.

const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);
const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  const r = await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
  return (await r.json()).pid;
}, [app, args]);

async function desktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

/** --wors-fg in the desktop and in every open window. */
const fgEverywhere = (page) => page.evaluate(() => {
  const fg = (doc) => getComputedStyle(doc.documentElement).getPropertyValue('--wors-fg').trim();
  const out = { desktop: fg(document) };
  for (const f of document.querySelectorAll('.wors-window iframe')) {
    try { out[f.closest('.wors-window').dataset.app] = fg(f.contentDocument); } catch { out.x = 'cross-origin'; }
  }
  return out;
});

test.beforeEach(() => test.setTimeout(180000));

const scheme = (page) => page.evaluate(() => {
  const out = [getComputedStyle(document.documentElement).colorScheme];
  for (const f of document.querySelectorAll('.wors-window iframe')) out.push(getComputedStyle(f.contentDocument.documentElement).colorScheme);
  return out;
});

test('switching themes back and forth restyles every open window', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'files');
  await spawn(page, 'calendar');
  await spawn(page, 'settings');
  const settings = page.frameLocator('.wors-window[data-app="settings"] iframe');
  await expect(settings.getByRole('button', { name: 'Phosphor' })).toBeVisible({ timeout: 30000 });
  for (const app of ['files', 'calendar', 'notepad']) await expect(page.locator(`.wors-window[data-app="${app}"] iframe`)).toBeVisible();
  const all = (want) => expect.poll(async () => Object.values(await fgEverywhere(page)), { timeout: 15000 }).toEqual(Array(5).fill(want));
  const mode = (want) => expect.poll(() => scheme(page), { timeout: 15000 }).toEqual(Array(5).fill(want));

  // Light mode, chosen somewhere else (quick settings) after Settings opened.
  await page.keyboard.press('Alt+n');
  await page.getByRole('button', { name: /Dark mode/ }).click();
  await mode('light');
  await page.keyboard.press('Escape');

  for (let i = 0; i < 3; i++) {
    // Picking a theme keeps that light mode: it used to come from Settings' stale copy of the file.
    await settings.getByRole('button', { name: 'Comic Sans Enterprise' }).click();
    await all('#1b1d30');
    await mode('light');
    await settings.getByRole('button', { name: 'WOrS 95' }).click();
    await all('#1b1d30');
    // Dark mode, then straight away a theme: the two writes must not trample each other.
    await settings.getByRole('button', { name: /Dark/ }).click();
    await settings.getByRole('button', { name: 'Phosphor' }).click();
    await all('#33ff66');
    await mode('dark');
    await settings.getByRole('button', { name: 'Default', exact: true }).click();
    await all('#e8e9f3');
    await settings.getByRole('button', { name: /Light/ }).click();
    await all('#1b1d30');
  }
  // The editor in Settings shows the file as it is.
  await expect(settings.locator('#userCss')).toHaveValue(await read(page, 'fs/etc/user.css'));
});
