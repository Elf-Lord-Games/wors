import { test, expect } from '@playwright/test';

// The document apps never replace or change a person's work without saying so.

const spawn = (page, app, args = {}) => page.evaluate(async ([a, x]) => {
  await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: a, title: a, entry: `apps/${a}/index.html`, args: x }) });
}, [app, args]);
const put = (page, path, body) => page.evaluate(async ([p, b]) => {
  const r = await fetch(`fs${p}`, { method: 'PUT', body: b, headers: { 'X-WOrS-Parents': '1' } });
  if (!r.ok) throw new Error(`PUT ${p}: ${r.status}`);
}, [path, body]);
const get = (page, path) => page.evaluate(async (p) => {
  const r = await fetch(`fs${p}`);
  return r.ok ? r.text() : null;
}, path);

async function desktop(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

test.beforeEach(() => test.setTimeout(120000));

const vcards = (...names) => names.map((n) => `BEGIN:VCARD\r\nVERSION:3.0\r\nN:Smith;${n};;;\r\nFN:${n} Smith\r\nNICKNAME:${n}y\r\nEND:VCARD\r\n`).join('');

test('a .vcf of several people in ~/Contacts shows them all, and changing one leaves the rest', async ({ page }) => {
  await desktop(page);
  const file = '/home/user/Contacts/family.vcf';
  await put(page, file, vcards('Ann', 'Bob', 'Cat'));
  await spawn(page, 'contacts');
  const contacts = page.frameLocator('.wors-window[data-app="contacts"] iframe');
  const people = contacts.locator('#people .person');
  await expect(people).toHaveCount(3, { timeout: 30000 });
  await people.filter({ hasText: 'Bob' }).click();
  await contacts.getByRole('button', { name: 'Edit' }).click();
  await contacts.getByRole('textbox', { name: 'phone', exact: true }).fill('555 0100');
  await contacts.getByRole('button', { name: 'Save' }).click();
  await expect(contacts.locator('.detail h1')).toHaveText('Bob Smith');
  const text = await get(page, file);
  expect(text.startsWith(vcards('Ann'))).toBe(true);
  expect(text.endsWith(vcards('Cat'))).toBe(true);
  expect(text).toContain('TEL;TYPE=cell:555 0100');

  page.on('dialog', (d) => d.accept());
  await people.filter({ hasText: 'Ann' }).click();
  await contacts.getByRole('button', { name: 'Delete' }).click();
  await expect(people).toHaveCount(2);
  const left = await get(page, file);
  expect(left).toBe(text.slice(vcards('Ann').length));
  expect(await get(page, '/home/user/.Trash/ann-smith.vcf')).toBe(vcards('Ann'));
});
