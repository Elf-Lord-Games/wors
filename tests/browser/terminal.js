import { expect } from '@playwright/test';

const TERMINAL = 'iframe[src*="apps/terminal/index.html"]';

/**
 * Press Alt+T and return the Terminal's frame.
 *
 * The window manager listens for Alt+T as soon as the desktop is up, but the
 * key goes wherever focus is. Right after boot that can be an app window that
 * is still loading (the README on first boot, windows restored after a
 * reload, an app the test just opened), and an app forwards hotkeys only once
 * its SDK has started. A press that lands there is lost, so press again until
 * a Terminal opens.
 */
export async function openTerminal(page) {
  const frames = page.locator(TERMINAL);
  const before = await frames.count();
  await expect(async () => {
    if (await frames.count() === before) await page.keyboard.press('Alt+t');
    await expect.poll(() => frames.count(), { timeout: 2000 }).toBeGreaterThan(before);
  }).toPass({ timeout: 30000 });
  return page.frameLocator(TERMINAL).last();
}
