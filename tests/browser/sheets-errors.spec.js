import { test, expect } from '@playwright/test';

// Sheets: an error value says what it means, and why this formula got it.

test.beforeEach(() => test.setTimeout(120000));

test('a formula error explains itself in the status bar and the cell tooltip', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
  await page.evaluate(async () => { const m = await import('./os/sdk.js'); await m.run('sheets', {}); });
  await expect.poll(() => page.frames().filter((f) => f.url().includes('apps/sheets/')).length, { timeout: 30000 }).toBeGreaterThan(0);
  const sheets = page.frames().filter((f) => f.url().includes('apps/sheets/')).pop();
  await expect.poll(() => sheets.evaluate(() => document.body.dataset.app), { timeout: 30000 }).toBe('sheets');

  await sheets.locator('td[data-r="0"][data-c="0"]').click();
  for (const t of ['5', '=A1*', '=FOO(2)']) { await page.keyboard.type(t); await page.keyboard.press('Enter'); }
  const typo = sheets.locator('td[data-r="1"][data-c="0"]');
  await expect(typo).toHaveText('#NAME?');
  await expect(typo).toHaveAttribute('title', "#NAME? Sheets can't read this formula: formula ends too soon.");
  await typo.click();
  await expect(sheets.locator('#sel')).toHaveText("A2 = #NAME? · Sheets can't read this formula: formula ends too soon.");
  await sheets.locator('td[data-r="2"][data-c="0"]').click();
  await expect(sheets.locator('#sel')).toHaveText('A3 = #NAME? · There is no function called FOO.');
});
