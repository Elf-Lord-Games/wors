import { test, expect } from '@playwright/test';

// The desktop app (Electron) has no prompt(), so WOrS asks with its own dialog.
// Make prompt() throw the way Electron does, then name a new folder in Files.
test('Files asks for a folder name without prompt()', async ({ page, context }) => {
  await context.addInitScript(() => { window.prompt = () => { throw new Error('prompt() is not supported.'); }; });
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });

  await page.keyboard.press('Alt+t');
  await expect.poll(() => page.frames().some((f) => f.url().includes('apps/terminal/'))).toBe(true);
  await page.waitForTimeout(2000);
  await page.keyboard.type('open /home/user/Documents');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.frames().some((f) => f.url().includes('apps/files/'))).toBe(true);
  const files = page.frames().find((f) => f.url().includes('apps/files/'));

  // Cancel creates nothing.
  await files.locator('#newfolder').click();
  await expect(files.locator('dialog.wors-ask')).toBeVisible();
  await files.getByRole('button', { name: 'Cancel' }).click();
  await expect(files.locator('dialog.wors-ask')).toHaveCount(0);

  // OK with a name creates the folder.
  await files.locator('#newfolder').click();
  await files.locator('.wors-ask-input').fill('Made without prompt');
  await files.locator('.wors-ask-input').press('Enter');
  await expect(files.locator('dialog.wors-ask')).toHaveCount(0);
  const status = await page.evaluate(() => fetch('fs/home/user/Documents/Made%20without%20prompt/').then((r) => r.status));
  expect(status).toBe(200);
});
