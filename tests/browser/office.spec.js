import { test, expect } from '@playwright/test';

// The office suite: Writer, Sheets and Slides. Each test makes a file the way
// a person would, saves it into the WOrS filesystem in a real format, and
// opens it again (from Files, by double-clicking, for the .docx).

test.beforeEach(() => test.setTimeout(180000));
// A click that can't happen fails with what blocked it, instead of waiting out the test.
test.use({ actionTimeout: 30000 });
// WORS_CPU_THROTTLE=6 makes this machine about as slow as a CI runner.
test.beforeEach(async ({ page }) => {
  if (process.env.WORS_CPU_THROTTLE) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: +process.env.WORS_CPU_THROTTLE });
});

async function signIn(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  // First boot opens the README a moment later; let it, so it doesn't land on top of what we open.
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}
const appErrors = (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });
  return errors;
};
/** Runs an app (with args) and returns its newest frame, maximized and focused. */
async function launch(page, app, args = {}) {
  const before = page.frames().filter((f) => f.url().includes(`apps/${app}/`)).length;
  await page.evaluate(async ([app, args]) => { const m = await import('./os/sdk.js'); await m.run(app, args); }, [app, args]);
  return frameOf(page, app, before);
}
async function frameOf(page, app, before = 0) {
  await expect.poll(() => page.frames().filter((f) => f.url().includes(`apps/${app}/`)).length, { timeout: 30000 }).toBeGreaterThan(before);
  const frame = page.frames().filter((f) => f.url().includes(`apps/${app}/`)).pop();
  await expect.poll(() => frame.evaluate(() => document.body.dataset.app), { timeout: 30000 }).toBe(app);
  const win = page.locator(`.wors-window[data-app="${app}"]`).last();
  await win.locator('.wors-title').click();
  await win.locator('.wors-win-max').click();
  return frame;
}
const status = (frame) => frame.locator('#status');
const size = (page, path) => page.evaluate(async (p) => { const r = await fetch(p, { method: 'HEAD' }); return r.ok ? +r.headers.get('content-length') : r.status; }, path);
async function saveAs(frame, name) {
  await frame.locator('.od-name').fill(name);
  await frame.locator('.od-ok').click();
}

test('Writer saves a .docx, and Files opens it again in Writer', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const writer = await launch(page, 'writer');
  await writer.locator('#page').click();
  await page.keyboard.type('Dear diary. ');
  await writer.locator('button[data-cmd="bold"]').click();
  await page.keyboard.type('Today I wrote a Word document.');
  await page.keyboard.press('Control+s');
  await saveAs(writer, 'Diary');
  await expect(status(writer)).toContainText('Saved /home/user/Documents/Diary.docx', { timeout: 60000 });
  // A real .docx: a zip, starting with PK.
  const head = await page.evaluate(async () => new Uint8Array(await (await fetch('fs/home/user/Documents/Diary.docx')).arrayBuffer()).slice(0, 2).join());
  expect(head).toBe('80,75');

  const files = await launch(page, 'files', { path: '/home/user/Documents' });
  await files.locator('button.item', { hasText: 'Diary.docx' }).dblclick();
  const reopened = await frameOf(page, 'writer', 1);
  await expect(status(reopened)).toContainText('Opened /home/user/Documents/Diary.docx', { timeout: 60000 });
  await expect(reopened.locator('#page')).toContainText('Dear diary.');
  await expect(reopened.locator('#page strong')).toHaveText('Today I wrote a Word document.');
  expect(errors).toEqual([]);
});

test('Sheets computes =SUM, and it survives saving and reopening an .xlsx', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const sheets = await launch(page, 'sheets');
  await sheets.locator('td[data-r="0"][data-c="0"]').click();
  for (const t of ['10', '20.5', '30', '=SUM(A1:A3)']) { await page.keyboard.type(t); await page.keyboard.press('Enter'); }
  await expect(sheets.locator('td[data-r="3"][data-c="0"]')).toHaveText('60.5');
  // Change a number: the total follows.
  await sheets.locator('td[data-r="0"][data-c="0"]').click();
  await page.keyboard.type('11');
  await page.keyboard.press('Enter');
  await expect(sheets.locator('td[data-r="3"][data-c="0"]')).toHaveText('61.5');
  await page.keyboard.press('Control+s');
  await saveAs(sheets, 'Budget');
  await expect(status(sheets)).toContainText('Saved /home/user/Documents/Budget.xlsx', { timeout: 60000 });
  expect(await size(page, 'fs/home/user/Documents/Budget.xlsx')).toBeGreaterThan(1000);

  const again = await launch(page, 'sheets', { path: '/home/user/Documents/Budget.xlsx' });
  await expect(status(again)).toContainText('Opened /home/user/Documents/Budget.xlsx', { timeout: 60000 });
  await expect(again.locator('td[data-r="3"][data-c="0"]')).toHaveText('61.5');
  await again.locator('td[data-r="3"][data-c="0"]').click();
  await expect(again.locator('#formula')).toHaveValue('=SUM(A1:A3)');
  expect(errors).toEqual([]);
});

test('Slides exports a .pptx, imports it again, and presents', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const slides = await launch(page, 'slides');
  await slides.locator('.stage .el.role-title').dblclick();
  await page.keyboard.type('Launch plan');
  await slides.locator('#layout').selectOption('content');
  await slides.locator('.stage .el.role-title').dblclick();
  await page.keyboard.type('Next steps');
  await expect(slides.locator('.thumb')).toHaveCount(2);

  await slides.locator('#export').click();
  await saveAs(slides, 'Launch');
  await expect(status(slides)).toContainText('Exported /home/user/Documents/Launch.pptx (2 slides)', { timeout: 60000 });

  // Present from the first slide; arrow keys move through, Escape ends it.
  await slides.locator('.thumb[data-i="0"]').click();
  await slides.locator('#present').click();
  await expect(slides.locator('#show')).toBeVisible();
  await expect(slides.locator('#showCount')).toHaveText('1 / 2');
  await expect(slides.locator('#showHolder')).toContainText('Launch plan');
  await page.keyboard.press('ArrowRight');
  await expect(slides.locator('#showCount')).toHaveText('2 / 2');
  await expect(slides.locator('#showHolder')).toContainText('Next steps');
  await page.keyboard.press('Escape');
  await expect(slides.locator('#show')).toBeHidden();

  // Presenting made the Slides frame full screen; leaving it is asynchronous, and
  // until it's done the frame covers the whole desktop, title bar included.
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  // Close this window first: a second, maximized Slides window behind it can
  // leave the new window's title bar covered, which made this test flaky on CI.
  // Dispatch the click: right after presenting, the app's own frame can still sit
  // over its title bar, so a pointer click lands in the app instead.
  await page.locator('.wors-window[data-app="slides"] .wors-win-close').dispatchEvent('click');
  await expect(page.locator('.wors-window[data-app="slides"]')).toHaveCount(0);
  const imported = await launch(page, 'slides', { path: '/home/user/Documents/Launch.pptx' });
  await expect(status(imported)).toContainText('Imported /home/user/Documents/Launch.pptx: 2 slides', { timeout: 60000 });
  await expect(imported.locator('.thumb')).toHaveCount(2);
  await expect(imported.locator('.thumb[data-i="1"]')).toContainText('Next steps');
  expect(errors).toEqual([]);
});
