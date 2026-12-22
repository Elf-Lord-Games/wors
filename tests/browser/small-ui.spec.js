import { test, expect } from '@playwright/test';

// Small things a person notices: Calendar's month view at narrow widths,
// Files' Home showing the Trash twice, and Contacts' ◀ with nowhere to go.

const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
}, [app, args]);

async function desktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

test.beforeEach(() => test.setTimeout(120000));

test('a narrow Calendar month shows the event title, not just its time', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await desktop(page);
  await spawn(page, 'calendar');
  const win = page.locator('.wors-window[data-app="calendar"]');
  await expect(win).toBeVisible({ timeout: 30000 });
  await win.locator('.wors-win-max').click();
  const cal = page.frameLocator('.wors-window[data-app="calendar"] iframe');
  await cal.getByRole('button', { name: '+ Event' }).click();
  await cal.locator('#side input[name="title"]').fill('Release party');
  await cal.locator('#side input[name="title"]').press('Enter');
  const chip = cal.locator('.day .chip', { hasText: 'Release party' });
  await expect(chip.locator('.tm')).toBeVisible();
  // About 70 px a day: the time alone used to fill the chip ("1pm …").
  await page.setViewportSize({ width: 820, height: 800 });
  await expect(chip.locator('.tm')).toBeHidden();
  await expect(chip).toHaveAttribute('title', /^Release party \(/);
});

test("Files' Home leaves the Trash to the sidebar", async ({ page }) => {
  await desktop(page);
  await spawn(page, 'files');
  const files = page.frameLocator('.wors-window[data-app="files"] iframe');
  await expect(files.locator('.item .name', { hasText: /^Documents$/ })).toBeVisible({ timeout: 30000 });
  await expect(files.locator('.item .name', { hasText: /^\.Trash$/ })).toHaveCount(0);
  await expect(files.locator('#places button', { hasText: 'Trash' })).toBeVisible();
});

test("Contacts' back button shows only when there is a list to go back to", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await desktop(page);
  await spawn(page, 'contacts');
  const win = page.locator('.wors-window[data-app="contacts"]');
  await expect(win).toBeVisible({ timeout: 30000 });
  await win.locator('.wors-title').click();
  await page.keyboard.press('Alt+ArrowLeft');
  const contacts = page.frameLocator('.wors-window[data-app="contacts"] iframe');
  const back = contacts.getByRole('button', { name: 'Back to list' });
  await expect(contacts.getByRole('button', { name: '+ Contact' })).toBeVisible({ timeout: 30000 });
  // Half of a 1000 px screen is a narrow window: the list fills it, and there is nothing to go back to.
  await expect(back).toBeHidden();
  await contacts.getByRole('button', { name: '+ Contact' }).click();
  await expect(back).toBeVisible();
  await back.click();
  await expect(back).toBeHidden();
});
