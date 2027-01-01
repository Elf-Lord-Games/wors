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

test('Notepad asks before a new note replaces a file that is there', async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/untitled.txt', 'the first note');
  await spawn(page, 'notepad');
  const win = page.locator('.wors-window[data-app="notepad"]').last();
  const notepad = page.frameLocator('.wors-window[data-app="notepad"] iframe').last();
  await expect(notepad.locator('#path')).toHaveValue('/home/user/untitled.txt', { timeout: 30000 });
  await notepad.locator('#text').fill('the second note');
  const asked = [];
  let answer = false;
  page.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
  await notepad.locator('#save').click();
  await expect.poll(() => asked).toEqual(['untitled.txt already exists. Replace it?']);
  expect(await get(page, '/home/user/untitled.txt')).toBe('the first note');
  await expect(win.locator('.wors-title-text')).toHaveText('Notepad: untitled.txt •');
  answer = true;
  await notepad.locator('#save').click();
  await expect.poll(() => get(page, '/home/user/untitled.txt')).toBe('the second note');
  // It's this window's file now: saving again doesn't ask.
  await notepad.locator('#text').fill('the second note, longer');
  await notepad.locator('#save').click();
  await expect.poll(() => get(page, '/home/user/untitled.txt')).toBe('the second note, longer');
  expect(asked).toHaveLength(2);
});

test('uploading a document keeps the one that has the same name', async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/Documents/report.txt', 'the first report');
  await spawn(page, 'writer');
  const writer = page.frameLocator('.wors-window[data-app="writer"] iframe');
  await writer.locator('#open').click({ timeout: 30000 });
  await writer.locator('.od-file').setInputFiles({ name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from('the second report') });
  await expect(writer.locator('#page')).toContainText('the second report', { timeout: 30000 });
  expect(await get(page, '/home/user/Documents/report.txt')).toBe('the first report');
  expect(await get(page, '/home/user/Documents/report (2).txt')).toBe('the second report');
});

test('looking at a cell in the formula bar does not change it', async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/Documents/data.csv', 'big,text\r\n1234567.891234,=1+1\r\n');
  await spawn(page, 'sheets', { path: '/home/user/Documents/data.csv' });
  const win = page.locator('.wors-window[data-app="sheets"]');
  const sheets = page.frameLocator('.wors-window[data-app="sheets"] iframe');
  const cell = (r, c) => sheets.locator(`td[data-r="${r}"][data-c="${c}"]`);
  await expect(cell(1, 1)).toHaveText('=1+1', { timeout: 30000 });
  for (const c of [0, 1]) {
    await cell(1, c).click();
    await sheets.locator('#formula').click();
    await cell(3, 3).click();
    await cell(1, c).click();
    await page.keyboard.press('F2');
    await page.keyboard.press('Enter');
  }
  await expect(cell(1, 1)).toHaveText('=1+1');
  await cell(1, 0).click();
  await expect(sheets.locator('#formula')).toHaveValue('1234567.891234');
  await expect(win.locator('.wors-title-text')).toHaveText('Sheets: data.csv');
});

test("editing a contact's phone number keeps the details the form has no field for", async ({ page }) => {
  await desktop(page);
  await put(page, '/home/user/Contacts/jane.vcf', ['BEGIN:VCARD', 'VERSION:3.0', 'N:Public;Jane;Quinn;Dr.;', 'FN:Dr. Jane Q. Public', 'TEL;TYPE=FAX:555 0100',
    'ADR;TYPE=HOME:;;1 Main St;Springfield;IL;62701;USA', 'ADR;TYPE=WORK:;;2 Office Rd;Chicago;IL;60601;USA', 'END:VCARD', ''].join('\r\n'));
  await put(page, '/home/user/Contacts/plato.vcf', 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Plato\r\nEMAIL:plato@example.com\r\nEND:VCARD\r\n');
  await spawn(page, 'contacts');
  const contacts = page.frameLocator('.wors-window[data-app="contacts"] iframe');
  const edit = async (name, phone) => {
    await contacts.locator('#people .person', { hasText: name }).click({ timeout: 30000 });
    await contacts.getByRole('button', { name: 'Edit' }).click();
    await contacts.getByRole('textbox', { name: 'phone', exact: true }).fill(phone);
    await contacts.getByRole('button', { name: 'Save' }).click();
    await expect(contacts.locator('.detail h1')).toHaveText(name);
  };
  await edit('Dr. Jane Q. Public', '555 0199');
  const jane = await get(page, '/home/user/Contacts/jane.vcf');
  expect(jane).toContain('N:Public;Jane;Quinn;Dr.;');
  expect(jane).toContain('TEL;TYPE=fax:555 0199');
  expect(jane).toContain('ADR;TYPE=HOME:;;1 Main St;Springfield;IL;62701;USA');
  expect(jane).toContain('ADR;TYPE=WORK:;;2 Office Rd;Chicago;IL;60601;USA');
  await edit('Plato', '555 0101');
  expect(await get(page, '/home/user/Contacts/plato.vcf')).toContain('FN:Plato');
});
