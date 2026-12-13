import { test, expect } from '@playwright/test';
import { helloARM, helloThumb, elf, words, dynamicELF } from '../fixtures/elf.js';
test('boots the QuickJS kernel and desktop, then opens Terminal', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(message.text())) errors.push(message.text());
  });
  await page.goto('/');
  await page.keyboard.press('Space');
  await expect(page.locator('.wors-login')).toBeVisible();
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible();
  expect(await page.evaluate(() => window.__worsRuntime)).toEqual({ engine: 'QuickJS', backend: 'WebAssembly' });
  await page.keyboard.press('Alt+t');
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await expect(input).toBeVisible();
  await input.fill('http off'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('HTTP tracing is off');
  await input.fill('arm-hello -f browser-test'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('argument: browser-test');
  await expect.poll(async () => page.evaluate(async () => (await fetch('/fs/home/user/arm-output.txt')).text())).toBe('Written by an ARM Linux executable.\n');
  for (const [command, message] of [['arm-dynamic-hello', 'Hello from dynamic ET_EXEC!'], ['arm-pie-hello', 'Hello from ARM PIE!'], ['arm-thumb-pie', 'Hello from Thumb PIE!']]) {
    await input.fill(command + ' one two'); await input.press('Enter');
    await expect(terminal.locator('#term')).toContainText(message);
  }
  await input.fill('arm-pie-hello > pie-output.txt'); await input.press('Enter');
  await expect.poll(async () => page.evaluate(async () => (await fetch('/fs/home/user/pie-output.txt')).text()))
    .toBe('Hello from the shared ARM library.\nHello from ARM PIE!\n');
  await page.evaluate(async fixtures => {
    for (const [name, bytes] of fixtures) {
      const r = await fetch('/fs/home/user/' + name, { method: 'PUT', body: new Uint8Array(bytes) });
      if (!r.ok) throw new Error('fixture upload failed: ' + r.status);
    }
  }, [['hello', [...helloARM()]], ['thumb.elf', [...helloThumb()]], ['loop.elf', [...elf(words([0xeafffffe]))]],
    ['dynamic.elf', [...dynamicELF(words([0xeafffffe]), { interpreter: '/home/user/ld-test.so' })]],
    ['ld-test.so', [...dynamicELF(words([0x202b, 0x2701, 0xdf00], 2), { thumb: true })]]]);
  await input.fill('./hello'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('hello: exited with status 7');
  await input.fill('arm thumb.elf | wc -l'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('thumb.elf: exited with status 9');
  await input.fill('./dynamic.elf'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('dynamic.elf: exited with status 43');
  await input.fill('./hello > result.txt'); await input.press('Enter');
  await expect.poll(async () => page.evaluate(async () => (await fetch('/fs/home/user/result.txt')).text())).toBe('hello\n');
  await input.fill('./loop.elf'); await input.press('Enter');
  await expect.poll(async () => page.evaluate(async () => (await (await fetch('/sys/proc')).json()).some(p => p.architecture === 'armv4t'))).toBe(true);
  await page.keyboard.press('Control+c');
  await expect(terminal.locator('#term')).toContainText('ARM program interrupted');
  await expect.poll(async () => page.evaluate(async () => (await (await fetch('/sys/proc')).json()).some(p => p.architecture === 'armv4t'))).toBe(false);
  await input.fill('edit /home/user/note.txt'); await input.press('Enter');
  const notepad = page.frameLocator('iframe[src*="apps/notepad/index.html"][src*="note.txt"]');
  await expect(notepad.getByRole('textbox', { name: 'File path', exact: true })).toHaveValue('/home/user/note.txt');
  await notepad.getByRole('textbox', { name: 'File contents', exact: true }).fill('Saved through QuickJS');
  await notepad.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => page.evaluate(async () => (await fetch('/fs/home/user/note.txt')).text())).toBe('Saved through QuickJS');
  await page.keyboard.press('Alt+e');
  await expect(page.frameLocator('iframe[src*="apps/files/index.html"]').getByRole('button', { name: 'New folder', exact: true })).toBeVisible();
  await page.screenshot({ path: '.cache/desktop.png' });
  for (const app of ['settings', 'taskmgr', 'media', 'photos', 'store', 'browser', 'code']) {
    await page.evaluate(async app => {
      const r = await fetch('/sys/proc', { method: 'POST', body: JSON.stringify({ name: app, entry: `apps/${app}/index.html` }) });
      if (!r.ok) throw new Error('spawn failed');
    }, app);
    const frame = page.frameLocator(`iframe[src*="apps/${app}/index.html"]`);
    await expect(frame.locator('body')).toHaveAttribute('data-app', app);
  }
  await page.evaluate(async () => {
    await fetch('/sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Calculator', entry: 'fs:/apps/calculator/index.html', bundled: true }) });
  });
  await expect.poll(() => page.frames().some(f => f.url().includes('/fs/apps/calculator/index.html'))).toBe(true);
  const calculator = page.frames().find(f => f.url().includes('/fs/apps/calculator/index.html'));
  await expect.poll(() => calculator.evaluate(() => window.__worsRuntime?.engine)).toBe('QuickJS');
  await calculator.getByRole('button', { name: '7', exact: true }).click();
  await expect(calculator.locator('#out')).toHaveText('7');
  expect(errors).toEqual([]);
});

test('runs under a GitHub Pages-style subpath and preserves the filesystem across reload', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${Number(process.env.WORS_TEST_PORT || 8000) + 1}/wors/`);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible();
  await page.evaluate(async () => {
    const r = await fetch('/wors/fs/home/user/persist.txt', { method: 'PUT', body: 'still here' });
    if (!r.ok) throw new Error('write failed');
  });
  await page.reload();
  await page.keyboard.press('Space');
  await expect(page.locator('#wors-desktop')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await fetch('/wors/fs/home/user/persist.txt')).text())).toBe('still here');
  await page.keyboard.press('Alt+t');
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await input.fill('arm-hello subpath'); await input.press('Enter');
  await expect(terminal.locator('#term')).toContainText('argument: subpath');
  await page.keyboard.press('Alt+a');
  const assistant = page.frameLocator('iframe[src*="apps/assistant/index.html"]');
  await expect(assistant.getByRole('textbox', { name: 'Message' })).toBeVisible();
});
