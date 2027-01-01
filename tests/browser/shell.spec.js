import { test, expect } from '@playwright/test';
import { openTerminal } from './terminal.js';

// wsh, the Terminal's shell: command lists (`;`, `&&`, `||`) and typing ahead
// while a command runs, the way anyone who has used sh types.

const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);

async function terminal(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  const term = await openTerminal(page);
  const input = term.getByRole('textbox', { name: 'Command', exact: true });
  await expect(input).toBeVisible();
  await input.fill('http off'); await input.press('Enter');
  await expect(term.locator('#term')).toContainText('HTTP tracing is off');
  return { term, input };
}

test.beforeEach(() => test.setTimeout(120000));

test('wsh runs lists: ; runs the next command, && only after success, || only after failure', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  // A line of output, not the echoed command line that contains the same words.
  const line = (text) => term.locator('.term-line').filter({ hasText: new RegExp(`^${text}$`) });
  await input.fill('echo one > list.txt; echo two >> list.txt; cat list.txt'); await input.press('Enter');
  await expect(line('two')).toHaveCount(1);
  expect(await read(page, 'fs/home/user/list.txt')).toBe('one\ntwo\n');
  // Not a file called "list.txt;".
  expect(await read(page, 'fs/home/user/list.txt%3B')).toBe('HTTP 404');

  await input.fill('cat no-such-file && echo AND-RAN || echo OR-RAN'); await input.press('Enter');
  await expect(line('OR-RAN')).toHaveCount(1);
  await expect(line('AND-RAN')).toHaveCount(0);
  await input.fill('cat list.txt && echo AND-AFTER-OK || echo OR-AFTER-OK'); await input.press('Enter');
  await expect(line('AND-AFTER-OK')).toHaveCount(1);
  await expect(line('OR-AFTER-OK')).toHaveCount(0);

  // && is an operator, not two file names for mv.
  await input.fill('mv list.txt Documents/ && ls Documents'); await input.press('Enter');
  await expect.poll(() => read(page, 'fs/home/user/Documents/list.txt')).toBe('one\ntwo\n');
  await expect(out).not.toContainText('&&: ');

  await input.fill('; ls'); await input.press('Enter');
  await expect(out).toContainText('wsh: syntax error near ;');
});

test('a command typed while another runs waits its turn', async ({ page }) => {
  const { term, input } = await terminal(page);
  await input.fill('find / | wc -l'); await input.press('Enter');
  // Straight away, while find is still walking the filesystem.
  await page.keyboard.type('echo second');
  await page.keyboard.press('Enter');
  const lines = term.locator('.term-line');
  await expect(lines.filter({ hasText: /^second$/ })).toHaveCount(1);
  const texts = await lines.allTextContents();
  const count = texts.findIndex((t) => /^\d+$/.test(t.trim()));
  const echo = texts.findIndex((t) => t.endsWith('echo second'));
  expect(count).toBeGreaterThan(-1);
  // The second command line shows (and runs) after the first one's output, not in the middle of it.
  expect(echo).toBeGreaterThan(count);
});

test('ps, free and neofetch show no invented memory figures', async ({ page }) => {
  const { term, input } = await terminal(page);
  const out = term.locator('#term');
  await input.fill('ps; free; neofetch'); await input.press('Enter');
  await expect(out).toContainText('Memory: whatever the tab gets');
  await expect(out).toContainText('Swap:');
  await expect(out).toContainText(/PID +PPID STAT +PRI +NAME/);
  await expect(out).toContainText(/Mem: +whatever the tab gets +unknown/);
  await expect(out).not.toContainText(/\d MB +init|MB \(reported\)/);
  expect(await page.evaluate(() => fetch('/sys/meminfo').then((r) => r.json()).then((j) => j.ram))).not.toHaveProperty('reportedMB');
});
