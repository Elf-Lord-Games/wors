import { test, expect } from '@playwright/test';

// The Browser runs inside the QuickJS runtime, which only sees the browser APIs
// runtime/browser.js hands it. If one it needs is missing, startup fails
// silently and the window stays blank, so check that it actually opens a tab.
test('the Browser starts and opens a page in a tab', async ({ page, context }) => {
  await context.route('https://example.com/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Example Domain</title><h1>Example Domain</h1>',
  }));
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });

  // Open it the way a user would: Alt+T for a Terminal, then `open <url>`.
  await page.keyboard.press('Alt+t');
  await expect.poll(() => page.frames().some((f) => f.url().includes('apps/terminal/'))).toBe(true);
  await page.waitForTimeout(2000);
  await page.keyboard.type('open https://example.com/');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.frames().some((f) => f.url().includes('apps/browser/'))).toBe(true);
  const browser = page.frames().find((f) => f.url().includes('apps/browser/'));
  await expect(browser.locator('body')).toContainText('example.com', { timeout: 15000 });
});
