import { test, expect } from '@playwright/test';

// Isolated apps (docs/app-isolation.md): an app installed with "isolated": true
// runs on its own origin, <app>.app.localhost, and reaches WOrS only through
// the window manager, which tags its requests with X-WOrS-App.

const PORT = Number(process.env.WORS_TEST_PORT || 8000);

const APP = `<!DOCTYPE html><title>Iso demo</title><h1>Iso demo</h1><pre id="out">running</pre>
<script type="module">
const out = { origin: location.origin, client: !!window.__worsApp };
try { out.top = typeof window.top.document; } catch { out.top = 'blocked'; }
out.whoami = await fetch('/sys/whoami').then((r) => r.json());
out.hostname = await fetch('/fs/etc/hostname').then((r) => r.status);
out.host = await fetch('/_host/info', { headers: { 'X-WOrS-Host': '1' } }).then((r) => r.status);
out.sudo = await fetch('/fs/boot/kernel.js', { method: 'DELETE', headers: { 'X-WOrS-Sudo': 'please' } }).then((r) => r.status);
out.forged = await fetch('/sys/whoami', { headers: { 'X-WOrS-App': 'files' } }).then((r) => r.json()).then((j) => j.app);
const status = (path, init) => fetch(path, init).then((r) => r.status);
out.ownCode = await status('/fs/apps/iso-demo/index.html', { method: 'PUT', body: 'x' });
out.grants = await status('/fs/etc/grants/iso-demo.json');
out.procs = await status('/sys/proc');
out.granted = await fetch('/fs/home/user/Documents/shared.txt').then((r) => r.text());
out.grantedWrite = await status('/fs/home/user/Documents/shared.txt', { method: 'PUT', body: 'x' });
out.home = await status('/fs/home/user/');
const sdk = await import('/os/sdk.js');
await sdk.fs.write('/home/user/.local/share/iso-demo/note.txt', 'written by an isolated app', { parents: true });
out.sdk = await sdk.fs.read('/home/user/.local/share/iso-demo/note.txt');
sdk.toast('hello from the other origin', { title: 'Iso demo' });
document.getElementById('out').textContent = JSON.stringify(out);
</script>`;

async function bootToDesktop(page, url) {
  await page.goto(url);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}

async function installAndLaunch(page, root) {
  await page.evaluate(async ({ root, html }) => {
    const put = (p, body) => fetch(root + 'fs' + p, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
    await put('/apps/iso-demo/index.html', html);
    await put('/home/user/Documents/shared.txt', 'shared with iso-demo');
    await put('/etc/grants/iso-demo.json', JSON.stringify({ paths: { '/home/user/Documents/shared.txt': 'r' } }));
    await put('/apps/iso-demo.wapp', JSON.stringify({ name: 'Iso demo', icon: '🧪', entry: 'fs:/apps/iso-demo/index.html', bundled: true, isolated: true }));
    const W = await import(root + 'os/sdk.js');
    await W.launch('/apps/iso-demo.wapp');
  }, { root, html: APP });
}

for (const [label, url, root] of [['at the root', `http://127.0.0.1:${PORT}/`, '/'], ['under a base path', `http://127.0.0.1:${PORT + 1}/wors/`, '/wors/']]) {
  test(`an isolated app runs on its own origin and reaches WOrS only through the window manager (${label})`, async ({ page }) => {
    await bootToDesktop(page, url);
    await installAndLaunch(page, root);

    const frame = page.locator('iframe.wors-frame[src*="iso-demo.app.localhost"]');
    await expect(frame).toHaveCount(1, { timeout: 15000 });
    const app = page.frameLocator('iframe.wors-frame[src*="iso-demo.app.localhost"]');
    // Its sudo delete of the kernel asks the person, in the desktop, and they say no.
    const prompt = page.locator('dialog.wors-confirm');
    await expect(prompt).toContainText('Allow Iso demo to delete /boot/kernel.js?', { timeout: 20000 });
    await prompt.getByRole('button', { name: "Don't allow" }).click();
    await expect(app.locator('#out')).toContainText('"sdk"', { timeout: 20000 });
    const out = JSON.parse(await app.locator('#out').textContent());

    expect(out.origin).toBe(`http://iso-demo.app.localhost:${new URL(url).port}`);
    expect(out.client).toBe(true);
    expect(out.top).toBe('blocked');
    expect(out.whoami).toEqual({ app: 'iso-demo', isolated: true });
    expect(out.forged).toBe('iso-demo');
    expect(out.sudo).toBe(403);
    expect(out.hostname).toBe(403);
    expect(out.ownCode).toBe(403);
    expect(out.grants).toBe(403);
    expect(out.procs).toBe(403);
    expect(out.home).toBe(403);
    expect(out.granted).toBe('shared with iso-demo');
    expect(out.grantedWrite).toBe(403);
    expect(out.host).toBe(403);
    expect(out.sdk).toBe('written by an isolated app');
    await expect(page.locator('.wors-toast', { hasText: 'hello from the other origin' })).toBeVisible();

    // The system itself is still the system.
    expect(await page.evaluate((r) => fetch(r + 'sys/whoami').then((x) => x.json()), root)).toEqual({ app: null, isolated: false });

    // WOrS's shortcuts still work from inside the app: Alt+Q closes its window.
    await page.evaluate((pid) => window.wors.focusWin(pid), Number(await frame.getAttribute('data-pid')));
    await app.locator('h1').click();
    await page.keyboard.press('Alt+q');
    await expect(frame).toHaveCount(0);
  });
}

test('opening a file with an isolated app grants it that file', async ({ page }) => {
  await bootToDesktop(page, `http://127.0.0.1:${PORT}/`);
  const grants = await page.evaluate(async () => {
    const put = (p, body) => fetch('/fs' + p, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
    await put('/apps/iso-demo/index.html', '<!DOCTYPE html><h1>Iso demo</h1>');
    await put('/home/user/Documents/letter.txt', 'Dear app');
    const W = await import('/os/sdk.js');
    await W.proc.spawn({ name: 'Iso demo', entry: 'fs:/apps/iso-demo/index.html', isolated: true, args: { path: '/home/user/Documents/letter.txt' } });
    return (await fetch('/fs/etc/grants/iso-demo.json')).json();
  });
  expect(grants).toEqual({ paths: { '/home/user/Documents/letter.txt': 'rw' } });

  // Settings > App permissions lists the grant, and Revoke takes it away.
  await page.evaluate(async () => {
    await fetch('/fs/apps/iso-demo.wapp', { method: 'PUT', body: JSON.stringify({ name: 'Iso demo', icon: '🧪', entry: 'fs:/apps/iso-demo/index.html', isolated: true }) });
    await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Settings', entry: 'apps/settings/index.html', args: { tab: 'appPerms' } }) });
  });
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await settings.getByRole('button', { name: '🔐 App permissions' }).dispatchEvent('click'); // Notepad may open on top
  const row = settings.locator('#appPermsList tr', { hasText: 'Iso demo' });
  await expect(row).toContainText('/home/user/Documents/letter.txt (read and change)');
  await settings.getByRole('button', { name: "Revoke Iso demo's access to /home/user/Documents/letter.txt" }).dispatchEvent('click');
  await expect(row).toContainText('Only its own files');
  expect(await page.evaluate(() => fetch('/fs/etc/grants/iso-demo.json').then((r) => r.json()))).toEqual({ paths: {} });
});

test('an isolated app gets a file only through the desktop picker, and then only that file', async ({ page }) => {
  await bootToDesktop(page, `http://127.0.0.1:${PORT}/`);
  await page.evaluate(async () => {
    const put = (p, body) => fetch('/fs' + p, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
    await put('/home/user/Documents/picked.txt', 'the picked one');
    await put('/home/user/Documents/other.txt', 'not this one');
    await put('/apps/iso-demo/index.html', `<!DOCTYPE html><h1>Iso demo</h1><pre id="out">running</pre><script type="module">
const sdk = await import('/os/sdk.js');
const out = { before: await fetch('/fs/home/user/Documents/picked.txt').then((r) => r.status) };
out.path = await sdk.pick({ mode: 'open' });
out.text = await fetch('/fs' + out.path).then((r) => r.text());
out.other = await fetch('/fs/home/user/Documents/other.txt').then((r) => r.status);
document.getElementById('out').textContent = JSON.stringify(out);
</script>`);
    const W = await import('/os/sdk.js');
    await put('/apps/iso-demo.wapp', JSON.stringify({ name: 'Iso demo', entry: 'fs:/apps/iso-demo/index.html', isolated: true }));
    await W.launch('/apps/iso-demo.wapp');
  });
  const picker = page.locator('dialog.wors-pick');
  await expect(picker).toBeVisible({ timeout: 15000 });
  await expect(picker.locator('.wors-dialog-title')).toContainText('wants to open a file');
  await picker.getByRole('button', { name: /Documents/ }).click();
  await picker.getByRole('button', { name: /picked\.txt/ }).click();
  await picker.getByRole('button', { name: 'Open', exact: true }).click();
  const frame = page.frameLocator('iframe.wors-frame[data-app="iso-demo"]');
  await expect(frame.locator('#out')).not.toHaveText('running', { timeout: 15000 });
  const out = JSON.parse(await frame.locator('#out').textContent());
  expect(out).toEqual({ before: 403, path: '/home/user/Documents/picked.txt', text: 'the picked one', other: 403 });
});

test('where WOrS cannot isolate apps (Lite), Settings says installed apps can see every file', async ({ page }) => {
  await page.context().route('**/.wors/isolation', (r) => r.fulfill({ status: 404, body: 'Not Found' })); // the kernel's fetch too
  await bootToDesktop(page, `http://127.0.0.1:${PORT}/`);
  await page.evaluate(() => fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Settings', entry: 'apps/settings/index.html', args: { tab: 'appPerms' } }) }));
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await settings.getByRole('button', { name: '🔐 App permissions' }).dispatchEvent('click');
  await expect(settings.locator('#appPermsHow')).toContainText('WOrS Lite runs every app on one origin');
});

test('sudo from an isolated app does what the person allowed, once, and never touches its own grants', async ({ page }) => {
  await bootToDesktop(page, `http://127.0.0.1:${PORT}/`);
  await page.evaluate(async () => {
    const put = (p, body) => fetch('/fs' + p, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
    await put('/apps/iso-demo/index.html', `<!DOCTYPE html><h1>Iso demo</h1><pre id="out">running</pre><script type="module">
const sudo = (path, init) => fetch(path, { ...init, headers: { 'X-WOrS-Sudo': 'please' } }).then((r) => r.status);
const out = { grants: await sudo('/fs/etc/grants/iso-demo.json', { method: 'PUT', body: '{"paths":{"/":"rw"}}' }) };
out.motd = await sudo('/fs/etc/motd', { method: 'PUT', body: 'changed by Iso demo' });
out.again = await fetch('/fs/etc/motd', { method: 'PUT', body: 'without asking' }).then((r) => r.status);
document.getElementById('out').textContent = JSON.stringify(out);
</script>`);
    await put('/apps/iso-demo.wapp', JSON.stringify({ name: 'Iso demo', entry: 'fs:/apps/iso-demo/index.html', isolated: true }));
    const W = await import('/os/sdk.js');
    await W.launch('/apps/iso-demo.wapp');
  });
  const prompt = page.locator('dialog.wors-confirm');
  await expect(prompt).toContainText('Allow Iso demo to write /etc/motd?', { timeout: 20000 });
  await prompt.getByRole('button', { name: 'Allow once' }).click();
  const app = page.frameLocator('iframe.wors-frame[data-app="iso-demo"]');
  await expect(app.locator('#out')).not.toHaveText('running', { timeout: 15000 });
  const out = JSON.parse(await app.locator('#out').textContent());
  expect(out.grants).toBe(403); // no prompt at all: an app can't change its own permissions
  expect(out.motd).toBeLessThan(300);
  expect(out.again).toBe(403);
  expect(await page.evaluate(() => fetch('/fs/etc/motd').then((r) => r.text()))).toBe('changed by Iso demo');
  expect(await page.evaluate(() => fetch('/fs/etc/grants/iso-demo.json').then((r) => r.status))).toBe(404);
});

// Keeps something in every kind of storage an app has, and can show what's there.
const KEEPER = `<!DOCTYPE html><title>Keeper</title><h1>Keeper</h1><pre id="out"></pre>
<script type="module">
const db = (v) => new Promise((ok, no) => { const r = indexedDB.open('keep', v); r.onupgradeneeded = () => r.result.createObjectStore('s'); r.onsuccess = () => ok(r.result); r.onerror = no; });
const look = async () => ({
  local: localStorage.getItem('k'),
  db: (await indexedDB.databases()).map((d) => d.name),
  caches: await caches.keys(),
  files: await Array.fromAsync((await navigator.storage.getDirectory()).keys()),
});
const before = await look();
localStorage.setItem('k', 'v');
await db(1);
await caches.open('c');
await (await navigator.storage.getDirectory()).getFileHandle('f', { create: true });
document.getElementById('out').textContent = JSON.stringify({ before, after: await look() });
</script>`;
const NOTHING = { local: null, db: [], caches: [], files: [] };
const SOMETHING = { local: 'v', db: ['keep'], caches: ['c'], files: ['f'] };

async function openKeeper(page, name) {
  await page.evaluate(async ({ name, html }) => {
    const W = await import('/os/sdk.js');
    await W.fs.write(`/apps/${name}/index.html`, html, { parents: true });
    await W.fs.write(`/apps/${name}.wapp`, JSON.stringify({ name, icon: '🧪', entry: `fs:/apps/${name}/index.html`, isolated: true }));
    await W.launch(`/apps/${name}.wapp`);
  }, { name, html: KEEPER });
  const out = page.frameLocator(`iframe.wors-frame[data-app="${name}"]`).locator('#out');
  await expect(out).toContainText('after', { timeout: 20000 });
  return JSON.parse(await out.textContent());
}

test('uninstalling an isolated app takes its windows, permissions and saved data, and nobody else\'s', async ({ page }) => {
  test.setTimeout(120000);
  await bootToDesktop(page, `http://127.0.0.1:${PORT}/`);
  expect(await openKeeper(page, 'keeper')).toEqual({ before: NOTHING, after: SOMETHING });
  await openKeeper(page, 'other');
  const status = (p) => page.evaluate((x) => fetch(x).then((r) => r.status), p);
  await page.evaluate(() => fetch('/fs/etc/grants/keeper.json', { method: 'PUT', body: '{"paths":{"/home/user/Documents":"rw"}}', headers: { 'X-WOrS-Parents': '1' } }));

  await page.locator('.wors-icon[data-app="keeper"]').dispatchEvent('contextmenu', { button: 2, clientX: 300, clientY: 300 });
  await page.locator('.wors-menu, [role="menu"]').getByText('Uninstall', { exact: true }).click();
  const ask = page.locator('dialog.wors-confirm');
  await expect(ask).toContainText('everything it saved inside itself');
  await ask.getByRole('button', { name: 'Uninstall' }).click();
  const toast = page.locator('.wors-toast', { hasText: 'keeper uninstalled.' });
  await expect(toast).toBeVisible({ timeout: 15000 });
  await expect(toast).not.toContainText('cleared');
  await expect(page.locator('iframe[data-app="keeper"]')).toHaveCount(0);
  for (const p of ['/fs/apps/keeper.wapp', '/fs/apps/keeper/index.html', '/fs/etc/grants/keeper.json']) expect(await status(p), p).toBe(404);

  // Installed again, it starts from nothing. The other app still has its things.
  expect((await openKeeper(page, 'keeper')).before).toEqual(NOTHING);
  await page.evaluate(() => import('/os/sdk.js').then(async (W) => { for (const p of await W.proc.list()) if (/apps\/other\//.test(p.entry)) await W.proc.kill(p.pid); }));
  await expect(page.locator('iframe[data-app="other"]')).toHaveCount(0);
  expect((await openKeeper(page, 'other')).before).toEqual(SOMETHING);
});

test('an app cannot clear another app by opening its clearing page', async ({ page }) => {
  test.setTimeout(120000);
  await bootToDesktop(page, `http://127.0.0.1:${PORT}/`);
  await openKeeper(page, 'keeper');
  await openKeeper(page, 'attacker');
  const attacker = page.frames().find((f) => f.url().startsWith(`http://attacker.app.localhost:${PORT}/`));
  // Inside a frame of its own, where it can answer "yes" itself.
  await attacker.evaluate((url) => {
    addEventListener('message', (e) => { if (e.data && e.data.wors === 'forget?') e.source.postMessage({ wors: 'forget' }, '*'); });
    const f = document.createElement('iframe');
    f.src = url;
    document.body.append(f);
  }, `http://keeper.app.localhost:${PORT}/.wors/boot.html?forget`);
  await expect.poll(() => page.frames().filter((f) => f.url().endsWith('?forget')).length).toBe(1);
  await expect(page.frames().find((f) => f.url().endsWith('?forget')).locator('body')).toContainText('403 Forbidden');
  // And by sending its whole window there, where only the desktop could answer.
  await attacker.evaluate((url) => { location.href = url; }, `http://keeper.app.localhost:${PORT}/.wors/boot.html?forget`);
  await page.waitForTimeout(1500);

  await page.evaluate(() => import('/os/sdk.js').then(async (W) => { for (const p of await W.proc.list()) if (/apps\/keeper\//.test(p.entry)) await W.proc.kill(p.pid); }));
  await expect(page.locator('iframe[data-app="keeper"]')).toHaveCount(0);
  expect((await openKeeper(page, 'keeper')).before).toEqual(SOMETHING);
});
