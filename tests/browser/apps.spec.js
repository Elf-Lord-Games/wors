import { test, expect } from '@playwright/test';

// The daily-driver apps: Calendar, Contacts, Clock and Weather. Each is opened
// the way a person would, from the Terminal, and keeps its data in the WOrS
// filesystem (checked with plain fs/ GETs).

async function signIn(page) {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  // First boot opens the README a moment later (much more than a moment on a slow CI runner): wait for it,
  // or it lands on top of the app under test and takes its clicks.
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

/** Alt+T, type a command, Enter; returns the frame of the app whose URL contains `app`. */
async function fromTerminal(page, command, app, match = '') {
  if (!page.frames().some((f) => f.url().includes('apps/terminal/'))) {
    await page.keyboard.press('Alt+t');
    await expect.poll(() => page.frames().some((f) => f.url().includes('apps/terminal/'))).toBe(true);
  }
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await expect(input).toBeVisible();
  await input.fill(command);
  await input.press('Enter');
  const mine = (f) => f.url().includes(`apps/${app}/`) && decodeURIComponent(f.url()).includes(match);
  await expect.poll(() => page.frames().some(mine)).toBe(true);
  const frame = page.frames().filter(mine).pop();
  await expect.poll(() => frame.evaluate(() => document.body.dataset.app)).toBe(app);
  return frame;
}
const read = (page, path) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);
const appErrors = (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });
  return errors;
};

test('Calendar and Contacts keep events and people as .ics and .vcf files', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  for (const app of ['calendar', 'clock', 'weather', 'contacts']) {
    expect(JSON.parse(await read(page, `fs/apps/${app}.wapp`)).entry).toBe(`apps/${app}/index.html`);
  }

  // A contact with a birthday.
  const contacts = await fromTerminal(page, 'open contacts', 'contacts');
  await contacts.getByRole('button', { name: '+ Contact' }).click();
  await contacts.locator('input[name="first"]').fill('Ada');
  await contacts.locator('input[name="last"]').fill('Lovelace');
  await contacts.locator('input[name="org"]').fill('Analytical Engines Ltd');
  await contacts.getByRole('textbox', { name: 'email', exact: true }).fill('ada@example.com');
  const today = new Date();
  const bday = `1815-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  await contacts.locator('input[name="birthday"]').fill(bday);
  await contacts.getByRole('button', { name: 'Save' }).click();
  await expect(contacts.locator('.detail h1')).toHaveText('Ada Lovelace');
  const vcf = await read(page, 'fs/home/user/Contacts/ada-lovelace.vcf');
  expect(vcf).toContain('FN:Ada Lovelace');
  expect(vcf).toContain('EMAIL;TYPE=home:ada@example.com');
  expect(vcf).toContain(`BDAY:${bday.replace(/-/g, '')}`);
  await page.screenshot({ path: '.cache/contacts.png' });

  // Opening a .vcf from elsewhere offers to import it.
  await page.evaluate(() => fetch('fs/home/user/Downloads/friends.vcf', { method: 'PUT', body: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Grace Hopper\r\nN:Hopper;Grace;;;\r\nTEL;TYPE=cell:+1 555 0199\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alan Turing\r\nN:Turing;Alan;;;\r\nEND:VCARD\r\n' }));
  const imported = await fromTerminal(page, 'open ~/Downloads/friends.vcf', 'contacts', 'friends.vcf');
  await expect(imported.locator('.banner')).toContainText('friends.vcf has 2 contacts');
  await imported.getByRole('button', { name: 'Import all 2' }).click();
  await expect(imported.locator('#people .person')).toHaveCount(3);
  expect(await read(page, 'fs/home/user/Contacts/grace-hopper.vcf')).toContain('TEL;TYPE=cell:+1 555 0199');

  // An event, saved as iCalendar; the birthday shows up from Contacts.
  const cal = await fromTerminal(page, 'open calendar', 'calendar');
  await expect(cal.locator('.day.today .chip.bday')).toContainText('Ada Lovelace');
  await cal.locator('#new').click();
  await cal.locator('input[name="title"]').fill('Demo day');
  await cal.locator('input[name="st"]').fill('14:30');
  await cal.locator('input[name="et"]').fill('15:45');
  await cal.locator('select[name="repeat"]').selectOption('WEEKLY');
  await cal.locator('input[name="location"]').fill('The kernel, room 404');
  await cal.getByRole('button', { name: 'Add' }).click();
  await expect(cal.locator('.side .ev .title').filter({ hasText: 'Demo day' })).toBeVisible();
  await expect.poll(() => read(page, 'fs/home/user/Calendar/calendar.ics')).toContain('SUMMARY:Demo day'); // saving is a PUT, after the click
  const ics = await read(page, 'fs/home/user/Calendar/calendar.ics');
  expect(ics).toContain('BEGIN:VCALENDAR');
  expect(ics).toContain('SUMMARY:Demo day');
  expect(ics).toMatch(/DTSTART:\d{8}T143000/);
  expect(ics).toContain('RRULE:FREQ=WEEKLY');
  expect(ics).toContain('LOCATION:The kernel\\, room 404');
  // Weekly: next week has it too.
  const next = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7);
  const nextKey = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
  if (next.getMonth() !== today.getMonth()) await cal.locator('#next').click();
  await expect(cal.locator(`.day[data-date="${nextKey}"] .chip`).filter({ hasText: 'Demo day' })).toBeVisible();
  await cal.locator('#today').click();
  await page.screenshot({ path: '.cache/calendar.png' });

  // Edit it in Notepad and Calendar notices.
  await page.evaluate(async () => {
    const t = await (await fetch('fs/home/user/Calendar/calendar.ics')).text();
    await fetch('fs/home/user/Calendar/calendar.ics', { method: 'PUT', body: t.replace('SUMMARY:Demo day', 'SUMMARY:Demo day (moved)') });
  });
  await expect(cal.locator('.side .ev .title').filter({ hasText: 'Demo day (moved)' })).toBeVisible();
  await cal.locator('#vAgenda').click();
  await expect(cal.locator('#agendaView')).toContainText('Demo day (moved)');
  expect(errors).toEqual([]);
});

test('Clock: world clock, alarms, timer and stopwatch', async ({ page }) => {
  const errors = appErrors(page);
  await signIn(page);
  const clock = await fromTerminal(page, 'open clock', 'clock');
  await expect(clock.locator('#now')).toHaveText(/^\d{1,2}:\d{2}:\d{2}/);
  // The default world clocks come from the browser's Intl, borrowed into QuickJS.
  await expect(clock.locator('#world .item')).toHaveCount(2);
  await expect(clock.locator('#world .item').first()).toContainText(/London · (Today|Tomorrow|Yesterday)/);
  await expect(clock.locator('#world .item').first().locator('.t')).toHaveText(/^\d{1,2}:\d{2}/);
  await clock.locator('#zone').fill('Sydney');
  await clock.locator('#addZone').click();
  await expect(clock.locator('#world .item')).toHaveCount(3);
  await page.screenshot({ path: '.cache/clock.png' });

  await clock.getByRole('tab', { name: 'Alarms' }).click();
  await clock.locator('#alarmTime').fill('06:45');
  await clock.locator('#alarmLabel').fill('Feed the kernel');
  await clock.getByRole('checkbox', { name: 'Monday' }).check({ force: true });
  await clock.locator('#addAlarm').click();
  await expect(clock.locator('#alarmList .item')).toContainText('Feed the kernel · Mon');
  await expect.poll(async () => JSON.parse(await read(page, 'fs/home/user/.config/clock/clock.json')).alarms.length).toBe(1);
  const cfg = JSON.parse(await read(page, 'fs/home/user/.config/clock/clock.json'));
  expect(cfg.alarms[0]).toMatchObject({ time: '06:45', label: 'Feed the kernel', days: [1], on: true });
  expect(cfg.zones).toContain('Australia/Sydney');

  // A one-second timer finishes, rings and sends a notification.
  await clock.getByRole('tab', { name: 'Timer' }).click();
  await clock.locator('#tM').fill('0');
  await clock.locator('#tS').fill('1');
  await clock.locator('#timerGo').click();
  await expect(clock.locator('#timerOut')).toHaveText("Time's up", { timeout: 5000 });
  await expect(page.locator('.wors-toast, .wors-notification').filter({ hasText: "Time's up" }).first()).toBeVisible();
  await clock.locator('#timerGo').click();
  await expect(clock.locator('#timerOut')).toHaveText('0:01');

  await clock.getByRole('tab', { name: 'Stopwatch' }).click();
  await clock.locator('#swGo').click();
  await page.waitForTimeout(300);
  await clock.locator('#swLap').click();
  await clock.locator('#swGo').click();
  await expect(clock.locator('#laps tbody tr')).toHaveCount(1);
  await expect(clock.locator('#swOut')).not.toHaveText('0:00.00');
  expect(errors).toEqual([]);
});

test('Weather searches Open-Meteo, shows a forecast and keeps it for offline', async ({ page, context }) => {
  const errors = appErrors(page);
  const day = (i) => { const d = new Date(Date.now() + i * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const hours = Array.from({ length: 48 }, (_, i) => `${day(Math.floor(i / 24))}T${String(i % 24).padStart(2, '0')}:00`);
  const forecast = {
    current: { time: `${day(0)}T09:00`, temperature_2m: 21.4, apparent_temperature: 20, relative_humidity_2m: 55, weather_code: 2, wind_speed_10m: 12, is_day: 1, precipitation: 0 },
    hourly: { time: hours, temperature_2m: hours.map((_, i) => 15 + (i % 24) / 2), weather_code: hours.map((_, i) => (i % 5 ? 1 : 61)), precipitation_probability: hours.map((_, i) => (i % 5 ? 0 : 60)), is_day: hours.map((_, i) => +(i % 24 > 6 && i % 24 < 19)) },
    daily: { time: [0, 1, 2, 3, 4, 5, 6].map(day), weather_code: [2, 61, 3, 0, 95, 71, 1], temperature_2m_max: [23, 19, 18, 25, 22, 3, 20], temperature_2m_min: [12, 11, 10, 14, 15, -4, 9], precipitation_probability_max: [5, 80, 20, 0, 90, 70, 0], sunrise: [0, 1, 2, 3, 4, 5, 6].map((i) => `${day(i)}T07:12`), sunset: [0, 1, 2, 3, 4, 5, 6].map((i) => `${day(i)}T16:58`) },
  };
  let online = true;
  await context.route('https://geocoding-api.open-meteo.com/**', (route) => route.fulfill({ json: { results: [{ name: 'Reykjavík', admin1: 'Capital Region', country: 'Iceland', latitude: 64.1355, longitude: -21.8954 }] }, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await context.route('https://api.open-meteo.com/**', (route) => (online ? route.fulfill({ json: forecast, headers: { 'Access-Control-Allow-Origin': '*' } }) : route.abort()));
  await signIn(page);
  const weather = await fromTerminal(page, 'open weather', 'weather');
  await expect(weather.locator('.empty')).toContainText('Search for a city');
  await weather.locator('#q').fill('Reykjavik');
  await weather.getByRole('button', { name: /Reykjavík/ }).click();
  await expect(weather.locator('.now .temp')).toHaveText('21°');
  await expect(weather.locator('.now .desc')).toHaveText('Partly cloudy');
  await expect(weather.locator('.now .where')).toHaveText('Reykjavík, Capital Region, Iceland');
  await expect(weather.locator('.day')).toHaveCount(7);
  await expect(weather.locator('.hour')).toHaveCount(24);
  await expect(weather.locator('#status')).toContainText('200 OK');
  await weather.locator('#uF').click();
  await expect(weather.locator('.now .temp')).toHaveText('71°');
  await page.screenshot({ path: '.cache/weather.png' });
  const places = JSON.parse(await read(page, 'fs/home/user/.config/weather/places.json'));
  expect(places).toMatchObject({ unit: 'F', current: 0, places: [{ name: 'Reykjavík', country: 'Iceland' }] });
  expect(await read(page, 'fs/home/user/.cache/weather/64.14,-21.90.json')).toContain('"temperature_2m":21.4');

  // Offline: the cached forecast still shows, with the error as a status code.
  online = false;
  await weather.locator('#refresh').click();
  await expect(weather.locator('#status')).toContainText('503 Service Unavailable');
  await expect(weather.locator('.now .temp')).toHaveText('71°');
  expect(errors).toEqual([]);
});
