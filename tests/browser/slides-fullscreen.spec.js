// Slides: ending a show before the browser grants full screen must not leave the window
// full screen (it covered its own title bar, so the window could not be closed).
import { test, expect } from '@playwright/test';
test('Slides leaves full screen when the show ends before full screen is granted', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await page.evaluate(async () => { const m = await import('./os/sdk.js'); await m.run('slides', {}); });
  await expect.poll(() => page.frames().filter((f) => f.url().includes('apps/slides/')).length, { timeout: 30000 }).toBeGreaterThan(0);
  const frame = page.frames().filter((f) => f.url().includes('apps/slides/')).pop();
  await expect.poll(() => frame.evaluate(() => document.body.dataset.app), { timeout: 30000 }).toBe('slides');
  for (let i = 0; i < 5; i++) {
    // Present, then end the show before the fullscreen request has resolved.
    await frame.evaluate(() => { document.getElementById('present').click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { timeout: 5000 }).toBe(false);
  }
  await page.locator('.wors-window[data-app="slides"] .wors-win-close').click({ timeout: 5000 });
});
