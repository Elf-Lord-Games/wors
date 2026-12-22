import { test, expect } from '@playwright/test';

// Everyday window handling that a person notices at once when it goes wrong:
// the start menu opening what you typed, the keyboard focus after a window
// closes, and closing a window that holds unsaved work.

const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  const r = await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
  return (await r.json()).pid;
}, [app, args]);

/** Signs in, then closes the first-boot README so the desktop is empty. */
async function desktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  const readme = page.locator('.wors-window[data-app="notepad"]');
  await expect(readme).toBeVisible({ timeout: 60000 });
  await readme.locator('.wors-win-close').click();
  await expect(page.locator('.wors-window')).toHaveCount(0);
}

test.beforeEach(() => test.setTimeout(120000));

test('the start menu opens what was typed, even when Enter comes straight after', async ({ page }) => {
  await desktop(page);
  await page.keyboard.press('Control+Space');
  await expect(page.locator('.wors-menu-search')).toBeFocused();
  // No pause between the last letter and Enter: the search is debounced, and Enter used to open
  // the first app of the unfiltered list (Files).
  await page.keyboard.type('writer');
  await page.keyboard.press('Enter');
  await expect(page.locator('.wors-window[data-app="writer"]')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="files"]')).toHaveCount(0);
});

test('closing or minimizing the front window hands the focus to the one under it', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'clock');
  await expect(page.locator('.wors-window[data-app="clock"]')).toHaveClass(/wors-focused/, { timeout: 30000 });
  await spawn(page, 'calendar');
  const calendar = page.locator('.wors-window[data-app="calendar"]');
  await expect(calendar).toHaveClass(/wors-focused/, { timeout: 30000 });
  await spawn(page, 'contacts');
  const contacts = page.locator('.wors-window[data-app="contacts"]');
  await expect(contacts).toHaveClass(/wors-focused/, { timeout: 30000 });

  await contacts.locator('.wors-win-min').click();
  await expect(calendar).toHaveClass(/wors-focused/);

  await calendar.locator('.wors-win-close').click();
  await expect(calendar).toHaveCount(0);
  const clock = page.locator('.wors-window[data-app="clock"]');
  await expect(clock).toHaveClass(/wors-focused/);
  // And the keyboard follows: Alt+Q now closes the Clock instead of doing nothing.
  await page.keyboard.press('Alt+q');
  await expect(clock).toHaveCount(0);
});

test('closing a window with unsaved changes asks first', async ({ page }) => {
  await desktop(page);
  await spawn(page, 'notepad');
  const win = page.locator('.wors-window[data-app="notepad"]');
  const notepad = page.frameLocator('.wors-window[data-app="notepad"] iframe');
  // The script has run once it fills in the default path.
  await expect(notepad.getByRole('textbox', { name: 'File path', exact: true })).toHaveValue('/home/user/untitled.txt', { timeout: 30000 });
  await notepad.getByRole('textbox', { name: 'File contents', exact: true }).fill('A draft worth keeping');
  await expect(win.locator('.wors-title-text')).toHaveText('Notepad: untitled.txt •');

  await win.locator('.wors-win-close').click();
  const dialog = page.locator('dialog.wors-confirm');
  await expect(dialog).toContainText('Notepad: untitled.txt has unsaved changes');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(win).toBeVisible();

  // Saved work closes without a question.
  await notepad.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(win.locator('.wors-title-text')).toHaveText('Notepad: untitled.txt');
  await notepad.getByRole('textbox', { name: 'File contents', exact: true }).fill('A second thought');
  await expect(win.locator('.wors-title-text')).toHaveText('Notepad: untitled.txt •');
  await page.keyboard.press('Alt+q');
  await dialog.getByRole('button', { name: 'Close without saving' }).click();
  await expect(win).toHaveCount(0);
  expect(await page.evaluate(async () => (await fetch('fs/home/user/untitled.txt')).text())).toBe('A draft worth keeping');
});

test('shutting down with unsaved work asks once, naming the windows', async ({ page }) => {
  await desktop(page);
  for (const name of ['one.txt', 'two.txt']) {
    await spawn(page, 'notepad', { path: `/home/user/${name}` });
    const notepad = page.frameLocator(`.wors-window[data-app="notepad"] iframe[src*="${name}"]`);
    await expect(notepad.getByRole('textbox', { name: 'File path', exact: true })).toHaveValue(`/home/user/${name}`, { timeout: 30000 });
    await notepad.getByRole('textbox', { name: 'File contents', exact: true }).fill(`draft of ${name}`);
    await expect(page.locator('.wors-title-text', { hasText: `Notepad: ${name} •` })).toBeVisible();
  }
  await spawn(page, 'clock');
  await expect(page.locator('.wors-window[data-app="clock"]')).toBeVisible({ timeout: 30000 });

  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByRole('button', { name: 'Power' }).click();
  await page.getByRole('menuitem', { name: 'Shut down' }).click();
  const dialog = page.locator('dialog.wors-confirm');
  await expect(dialog).toContainText('These windows have unsaved changes:\n• Notepad: one.txt\n• Notepad: two.txt');
  await expect(dialog).not.toContainText('Clock');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.wors-window')).toHaveCount(3);

  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByRole('button', { name: 'Power' }).click();
  await page.getByRole('menuitem', { name: 'Shut down' }).click();
  await dialog.getByRole('button', { name: 'Shut down anyway' }).click();
  await expect(page.locator('.wors-shutdown')).toBeVisible();
});
