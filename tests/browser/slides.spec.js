import { test, expect } from '@playwright/test';

// Slides: a selected text box takes what you type, as in every presentation program.

test.beforeEach(() => test.setTimeout(120000));

test('typing on a selected text box replaces its text', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
  await page.evaluate(async () => { const m = await import('./os/sdk.js'); await m.run('slides', {}); });
  await expect.poll(() => page.frames().filter((f) => f.url().includes('apps/slides/')).length, { timeout: 30000 }).toBeGreaterThan(0);
  const frame = page.frames().filter((f) => f.url().includes('apps/slides/')).pop();
  await expect.poll(() => frame.evaluate(() => document.body.dataset.app), { timeout: 30000 }).toBe('slides');

  const title = frame.locator('.stage .el.role-title');
  await expect(title).toHaveText('Click to add a title');
  // One click selects the box; typing then replaces "Click to add a title".
  await title.click();
  await expect(title).toHaveClass(/sel/);
  await page.keyboard.type('Quarterly plan');
  await page.keyboard.press('Escape');
  await expect(title).toHaveText('Quarterly plan');
  await expect(frame.locator('.thumb[data-i="0"]')).toContainText('Quarterly plan');

  // Shortcuts on a selected box still are shortcuts: Ctrl+D duplicates it rather than typing a "d".
  await title.click();
  await page.keyboard.press('Control+d');
  await expect(frame.locator('.stage .el.role-title')).toHaveCount(2);
});
