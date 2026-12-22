import { test, expect } from '@playwright/test';

// Slides: the prompts a new slide comes with ("Click to add a subtitle") are for
// the person editing. The audience never sees them.

test.beforeEach(() => test.setTimeout(120000));

test('presenting leaves out placeholder text nobody replaced', async ({ page }) => {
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

  await frame.locator('.stage .el.role-title').dblclick();
  await page.keyboard.type('Launch plan');
  await page.keyboard.press('Escape');
  // The editor still shows the untouched subtitle, marked as a placeholder.
  await expect(frame.locator('.stage .el.role-subtitle')).toHaveClass(/placeholder/);
  await expect(frame.locator('.stage .el.role-title')).not.toHaveClass(/placeholder/);

  await frame.locator('#present').click();
  await expect(frame.locator('#show')).toBeVisible();
  await expect(frame.locator('#showHolder')).toContainText('Launch plan');
  await expect(frame.locator('#showHolder')).not.toContainText('Click to add');
});
