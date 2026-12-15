import { test, expect } from '@playwright/test';

// The bare-metal host (boot/host/wors-host.py) is faked here, with the same
// endpoints and status codes as the real one (docs/host-api.md). Routes go on
// the context so service worker traffic sees them too.

const shots = process.env.WORS_SHOTS || '.cache';

async function signIn(page, url = '/') {
  await page.goto(url);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  // First boot seeds the filesystem, which can take a while on a slow CI machine.
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  // First boot opens the README a moment later: wait for it, so it doesn't land on top of Settings.
  await expect(page.locator('.wors-window[data-app="notepad"]')).toBeVisible({ timeout: 60000 });
}

function openSettings(page, tab) {
  return page.evaluate((tab) => fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Settings', entry: 'apps/settings/index.html', args: { tab } }) }), tab);
}

const GiB = 1024 ** 3;

/** Answers the next dialogs (confirm, prompt, alert) in order: true accepts, false dismisses, a string is typed. */
function answerDialogs(page) {
  const answers = [];
  page.on('dialog', (d) => {
    const a = answers.length ? answers.shift() : false;
    return a === false ? d.dismiss() : d.accept(typeof a === 'string' ? a : undefined);
  });
  return (...a) => answers.push(...a);
}

/** A fake wors-host. Its state changes the way the real one's would. */
function fakeHost() {
  const h = {
    calls: [],
    network: { state: 'wired', connectivity: 'full', internet: true, wired: { device: 'enp0s3', connection: 'Wired connection 1' }, wifi: { device: 'wlp2s0', connected: false, ssid: null, signal: null } },
    networks: [
      { ssid: 'Neighbours', signal: 81, security: 'WPA1 WPA2', secure: true, active: false, saved: false },
      { ssid: 'Office', signal: 44, security: 'WPA2', secure: true, active: false, saved: true },
      { ssid: 'Cafe', signal: 40, security: '', secure: false, active: false, saved: false },
    ],
    storage: {
      live: true, persistent: false, persistence: null, pending: null,
      medium: { device: 'sdb', model: 'Stick', size: 8 * GiB, removable: true, transport: 'usb' },
      options: [
        { device: 'sdb', model: 'Stick', size: 8 * GiB, removable: true, transport: 'usb', mode: 'free-space', free: 6 * GiB, erases: false, confirm_token: 'tok-stick' },
        { device: 'sda', model: 'Internal SSD', size: 128 * GiB, removable: false, transport: 'sata', mode: 'erase-disk', erases: true, confirm_token: 'tok-ssd' },
      ],
    },
  };
  h.install = (context) => context.route('**/_host/**', async (route) => {
    const req = route.request();
    if (req.headers()['x-wors-host'] !== '1') return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' });
    const path = new URL(req.url()).pathname.replace(/^.*\/_host\//, '');
    const body = req.method() === 'POST' ? (req.postDataJSON() || {}) : null;
    h.calls.push({ method: req.method(), path, body });
    const reply = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (path === 'info') return reply(200, { name: 'WOrS Live', kind: 'bare-metal', version: '0.5.0', update: true, storage: true, network: true });
    if (path === 'network') return reply(200, h.network);
    if (path === 'network/wifi') return reply(200, { networks: h.networks });
    if (path === 'network/connect') {
      const n = h.networks.find((x) => x.ssid === body.ssid);
      if (!n) return reply(404, { error: `No network with SSID '${body.ssid}' found.` });
      if (n.secure && !n.saved && body.password !== 'correct horse') return reply(401, { error: body.password ? 'wrong password' : 'this network needs a password' });
      h.networks.forEach((x) => { x.active = x === n; });
      n.saved = true;
      h.network = { ...h.network, state: 'wired', wifi: { device: 'wlp2s0', connected: true, ssid: n.ssid, signal: n.signal, security: n.security } };
      return reply(200, { ok: true, ...h.network });
    }
    if (path === 'network/disconnect') {
      h.networks.forEach((x) => { x.active = false; });
      h.network = { ...h.network, wifi: { device: 'wlp2s0', connected: false, ssid: null, signal: null } };
      return reply(200, { ok: true, ...h.network });
    }
    if (path === 'network/forget') {
      const n = h.networks.find((x) => x.ssid === body.ssid && x.saved);
      if (!n) return reply(404, { error: `no saved network called ${body.ssid}` });
      n.saved = false;
      return reply(200, { ok: true, forgotten: 1 });
    }
    if (path === 'storage') return reply(200, h.storage);
    if (path === 'storage/enable') {
      const option = h.storage.options.find((o) => o.device === body.device && o.mode === body.mode);
      if (!option) return reply(404, { error: `${body.device} isn't offered for ${body.mode}` });
      if (body.confirm_token !== option.confirm_token) return reply(409, { error: `${body.device} isn't the disk you agreed to any more` });
      h.storage = { ...h.storage, options: [], pending: { device: `${body.device}3`, reboot: true } };
      return reply(202, { ok: true, device: `${body.device}3`, reboot: true });
    }
    return reply(404, { error: 'not found' });
  });
  return h;
}

test.beforeEach(() => test.setTimeout(120000));

test('without a host there is no Network tab and no storage card', async ({ page }) => {
  await signIn(page);
  await openSettings(page, 'storage');
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await expect(settings.locator('#storageInfo')).toContainText('Used:');
  await expect(settings.getByRole('button', { name: '📶 Network' })).toBeHidden();
  await expect(settings.locator('#hostStorage')).toBeHidden();
  await expect(page.locator('.wors-tray-net')).not.toHaveClass(/wors-tray-host-net/);
});

test('on bare metal, Settings joins Wi-Fi networks through the host', async ({ page, context }) => {
  const host = fakeHost();
  await host.install(context);
  const answer = answerDialogs(page);
  await signIn(page);

  // The tray shows the host's view of the network, not navigator.onLine.
  const tray = page.locator('.wors-tray .wors-tray-net');
  await expect(tray).toHaveAttribute('data-state', 'wired');
  await expect(tray).toHaveAttribute('title', /Wired \(enp0s3\)/);

  // Quick settings shows it as a tile, which opens Settings > Network.
  await page.getByRole('button', { name: 'Quick settings', exact: true }).click();
  await page.locator('.wors-qs-tile', { hasText: 'Wired' }).click();
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await expect(settings.getByRole('button', { name: '📶 Network' })).toBeVisible();
  await expect(settings.locator('#netStatus')).toContainText('Wired');
  const rows = settings.locator('#netList .net');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Neighbours');
  await expect(settings.locator('.net[data-ssid="Office"]')).toContainText('saved');

  // A secured network asks for its password; a wrong one says so and keeps the box open.
  const neighbours = settings.locator('.net[data-ssid="Neighbours"]');
  await neighbours.getByRole('button', { name: 'Connect' }).click();
  const password = settings.getByRole('textbox', { name: 'Password for Neighbours' });
  await password.fill('wrong');
  await password.press('Enter');
  await expect(settings.locator('#netError')).toHaveText('Wrong password for Neighbours.');
  await settings.getByRole('textbox', { name: 'Password for Neighbours' }).fill('correct horse');
  await settings.locator('.net[data-ssid="Neighbours"]').getByRole('button', { name: 'Join' }).click();
  await expect(settings.locator('#netError')).toBeHidden();
  await expect(settings.locator('.net[data-ssid="Neighbours"]')).toContainText('connected');
  await expect(settings.locator('.net.active')).toHaveCount(1);
  expect(host.calls.filter((c) => c.path === 'network/connect').map((c) => c.body)).toEqual([
    { ssid: 'Neighbours', password: 'wrong' },
    { ssid: 'Neighbours', password: 'correct horse' },
  ]);

  // Saved networks connect without asking again, and can be forgotten.
  await settings.locator('.net[data-ssid="Office"]').getByRole('button', { name: 'Connect' }).click();
  await expect(settings.locator('.net[data-ssid="Office"]')).toContainText('connected');
  expect(host.calls.filter((c) => c.path === 'network/connect').pop().body).toEqual({ ssid: 'Office' });
  answer(true);
  await settings.locator('.net[data-ssid="Neighbours"]').getByRole('button', { name: 'Forget' }).click();
  await expect(settings.locator('.net[data-ssid="Neighbours"]')).not.toContainText('saved');
  await settings.locator('.net[data-ssid="Office"]').getByRole('button', { name: 'Disconnect' }).click();
  await expect(settings.locator('.net.active')).toHaveCount(0);

  // Off the cable and on Wi-Fi, the tray follows.
  host.network = { ...host.network, state: 'wifi', wired: null, wifi: { device: 'wlp2s0', connected: true, ssid: 'Cafe', signal: 40 } };
  await page.evaluate(() => dispatchEvent(new Event('wors-network-changed')));
  await expect(tray).toHaveAttribute('data-state', 'wifi');
  await expect(tray).toHaveAttribute('data-signal', '40');
  await page.screenshot({ path: `${shots}/host-network.png` });
});

test('on a live USB, WOrS says files are in memory and keeps them only after you confirm', async ({ page, context }) => {
  const host = fakeHost();
  await host.install(context);
  const answer = answerDialogs(page);
  await signIn(page);
  await expect(page.locator('.wors-toast')).toContainText('507 Insufficient Storage');

  await openSettings(page, 'storage');
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  const card = settings.locator('#hostStorage');
  await expect(card).toContainText('Live session');
  await expect(card).toHaveAttribute('data-state', 'live');

  // Erasing a disk needs its name typed; anything else erases nothing.
  answer('sdb', true);
  await card.locator('button[data-mode="erase-disk"]').click();
  await expect.poll(() => host.calls.filter((c) => c.path === 'storage/enable').length).toBe(0);

  // Saying no to the confirmation changes nothing.
  answer(false);
  await card.getByRole('button', { name: 'Keep my files on this stick' }).click();
  await page.waitForTimeout(300);
  expect(host.calls.filter((c) => c.path === 'storage/enable')).toEqual([]);

  // Saying yes asks the host for exactly the disk that was shown.
  answer(true);
  await card.getByRole('button', { name: 'Keep my files on this stick' }).click();
  await expect(card).toHaveAttribute('data-state', 'pending');
  await expect(card).toContainText('Reboot to start keeping your files');
  await expect(card.getByRole('button', { name: 'Reboot now' })).toBeVisible();
  expect(host.calls.filter((c) => c.path === 'storage/enable').map((c) => c.body)).toEqual([{ mode: 'free-space', device: 'sdb', confirm_token: 'tok-stick' }]);
  await page.screenshot({ path: `${shots}/host-storage.png` });

  // After the reboot it says so.
  host.storage = { ...host.storage, persistent: true, pending: null, persistence: { device: 'sdb3', size: 6 * GiB, free: 5 * GiB } };
  await settings.getByRole('button', { name: '💾 Storage' }).click();
  await expect(card).toHaveAttribute('data-state', 'persistent');
  await expect(card).toContainText('kept across reboots, on sdb3');
});

test.describe('phone mode', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  test('the status bar shows the host network', async ({ page, context }) => {
    await fakeHost().install(context);
    await signIn(page, '/?mobile=1');
    await expect(page.locator('body')).toHaveClass(/wors-phone/);
    await expect(page.locator('.wors-statusbar .wors-tray-net')).toHaveAttribute('data-state', 'wired');
  });
});
