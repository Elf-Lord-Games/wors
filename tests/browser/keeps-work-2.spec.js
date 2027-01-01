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

test('Calendar never saves over a calendar it could not read', async ({ page }) => {
  // The disk has a bad moment: reads of this file answer 500 while the switch is on.
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (url, init) => (localStorage.getItem('bad-read') && /Calendar\/calendar\.ics/.test(String(url?.url || url)) && (init?.method || 'GET') === 'GET'
      ? Promise.resolve(new Response('{"error":"the disk said no"}', { status: 500, statusText: 'Internal Server Error' })) : real(url, init));
  });
  await desktop(page);
  const file = '/home/user/Calendar/calendar.ics';
  const d = new Date();
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:${day}T090000\r\nSUMMARY:Dentist\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  await put(page, file, ics);
  await page.evaluate(() => localStorage.setItem('bad-read', '1'));
  await spawn(page, 'calendar');
  const cal = page.frameLocator('.wors-window[data-app="calendar"] iframe');
  await expect(cal.locator('.day.today')).toBeVisible({ timeout: 30000 });
  await cal.locator('#new').click();
  const title = cal.locator('input[name="title"]');
  if (await title.isVisible()) { // the old Calendar offered a form, and its Add emptied the file
    await title.fill('Lunch');
    await cal.getByRole('button', { name: 'Add', exact: true }).click();
    await page.waitForTimeout(1000);
  }
  await page.evaluate(() => localStorage.removeItem('bad-read'));
  expect(await get(page, file)).toBe(ics);
  await expect(cal.locator('#side')).toContainText('500');
  await cal.getByRole('button', { name: 'Try again' }).click();
  await expect(cal.locator('#side .ev .title')).toHaveText('Dentist');
});

// The app's PUTs wait while the switch is on, so there is time to type during a save.
const slowSaves = (page) => page.addInitScript(() => {
  const real = window.fetch;
  window.fetch = async (url, init) => {
    if (init?.method === 'PUT' && /Documents/.test(String(url))) while (localStorage.getItem('slow-save')) await new Promise((r) => setTimeout(r, 50));
    return real(url, init);
  };
});
for (const [app, name, target] of [['notepad', 'Notepad', '#text'], ['writer', 'Writer', '#page'], ['sheets', 'Sheets', 'td[data-r="4"][data-c="0"]']]) {
  test(`${name} still says unsaved after typing during a save`, async ({ page }) => {
    await slowSaves(page);
    await desktop(page);
    const ext = app === 'sheets' ? 'csv' : 'txt', file = `/home/user/Documents/slow.${ext}`;
    await put(page, file, 'start');
    await spawn(page, app, { path: file });
    const title = page.locator(`.wors-window[data-app="${app}"] .wors-title-text`).last();
    const frame = page.frameLocator(`.wors-window[data-app="${app}"] iframe`).last();
    await expect(title).toHaveText(`${name}: slow.${ext}`, { timeout: 30000 });
    await frame.locator(target).click();
    const type = async (text) => { await page.keyboard.type(text); if (app === 'sheets') await page.keyboard.press('Enter'); };
    await type('before');
    await expect(title).toContainText('•');
    await page.evaluate(() => localStorage.setItem('slow-save', '1'));
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(700);
    await type('after');
    await page.waitForTimeout(300);
    await page.evaluate(() => localStorage.removeItem('slow-save'));
    await expect.poll(() => get(page, file)).toContain('before');
    await page.waitForTimeout(700);
    expect(await get(page, file)).not.toContain('after');
    await expect(title).toHaveText(`${name}: slow.${ext} •`);
    await page.keyboard.press('Control+s');
    await expect(title).toHaveText(`${name}: slow.${ext}`);
    expect(await get(page, file)).toContain('after');
  });
}

for (const [app, name, target] of [['notepad', 'Notepad', '#text'], ['writer', 'Writer', '#page'], ['sheets', 'Sheets', 'td[data-r="4"][data-c="0"]']]) {
  test(`${name} asks before saving over a change made somewhere else`, async ({ page }) => {
    await desktop(page);
    const ext = app === 'sheets' ? 'csv' : 'txt', file = `/home/user/Documents/shared.${ext}`;
    await put(page, file, 'start');
    await spawn(page, app, { path: file });
    const title = page.locator(`.wors-window[data-app="${app}"] .wors-title-text`).last();
    const frame = page.frameLocator(`.wors-window[data-app="${app}"] iframe`).last();
    await expect(title).toHaveText(`${name}: shared.${ext}`, { timeout: 30000 });
    const asked = [];
    let answer = false;
    page.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
    await frame.locator(target).click();
    const type = async (text) => { await page.keyboard.type(text); if (app === 'sheets') await page.keyboard.press('Enter'); await expect(title).toContainText('•'); };
    const save = async () => { await page.keyboard.press('Control+s'); await expect(title).toHaveText(`${name}: shared.${ext}`); };
    // Its own saves don't count as somebody else's.
    await type('one'); await save();
    await type('two'); await save();
    expect(asked).toEqual([]);
    await put(page, file, 'written by the Assistant');
    await type('three');
    await page.keyboard.press('Control+s');
    await expect.poll(() => asked).toEqual([`shared.${ext} was changed somewhere else since you opened it. Replace it with yours?`]);
    expect(await get(page, file)).toBe('written by the Assistant');
    await expect(title).toContainText('•');
    answer = true;
    await save();
    expect(await get(page, file)).toContain('three');
  });
}

test('Calendar edits and deletes a moved occurrence without touching its series', async ({ page }) => {
  await desktop(page);
  const file = '/home/user/Calendar/calendar.ics';
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
  const series = ['BEGIN:VEVENT', 'UID:s', `DTSTART:${day(-1)}T090000`, 'SUMMARY:Stand-up', 'RRULE:FREQ=DAILY;COUNT=2', 'END:VEVENT'];
  const moved = ['BEGIN:VEVENT', 'UID:s', `RECURRENCE-ID:${day(0)}T090000`, `DTSTART:${day(0)}T150000`, 'SUMMARY:Late stand-up', 'END:VEVENT'];
  await put(page, file, ['BEGIN:VCALENDAR', 'VERSION:2.0', ...series, ...moved, 'END:VCALENDAR', ''].join('\r\n'));
  await spawn(page, 'calendar');
  const cal = page.frameLocator('.wors-window[data-app="calendar"] iframe');
  const titles = cal.locator('#side .ev .title');
  await expect(titles).toHaveText(['Late stand-up'], { timeout: 30000 });
  await titles.click();
  await cal.locator('input[name="title"]').fill('Later stand-up');
  await cal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => get(page, file)).toContain('SUMMARY:Later stand-up');
  expect(await get(page, file)).toContain(series.join('\r\n'));
  page.on('dialog', (d) => d.accept());
  await titles.click();
  await cal.getByRole('button', { name: 'Delete' }).click();
  await expect(titles).toHaveCount(0);
  await expect.poll(() => get(page, file)).toContain(`EXDATE:${day(0)}T090000`);
  const left = await get(page, file);
  expect(left).toContain('RRULE:FREQ=DAILY;COUNT=2');
  expect(left).not.toContain('Later stand-up');
});

test('Calendar shows an event from another time zone at the local time', async ({ page }) => {
  await desktop(page);
  // A zone two hours ahead of this computer's (POSIX signs are backwards), so the test works anywhere.
  const zone = await page.evaluate(() => { const ahead = -new Date().getTimezoneOffset() / 60 + 2; return `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(Math.trunc(ahead))}`; });
  const d = new Date();
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  await put(page, '/home/user/Calendar/calendar.ics', `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:z\r\nDTSTART;TZID=${zone}:${day}T150000\r\nSUMMARY:Call\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
  await spawn(page, 'calendar');
  const cal = page.frameLocator('.wors-window[data-app="calendar"] iframe');
  await expect(cal.locator('#side .ev .t')).toHaveText('1:00 PM', { timeout: 30000 });
});
