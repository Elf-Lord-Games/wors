import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Secrets ("Secrets" in docs/app-isolation.md): files written with { secret: true }
// are encrypted at rest, never served to an installed app, and left out of backups.

const PORT = Number(process.env.WORS_TEST_PORT || 8000);

async function bootToDesktop(page) {
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}

/** The stored node, straight from the kernel's IndexedDB. */
const rawNode = (page, path) => page.evaluate((path) => new Promise((resolve, reject) => {
  const r = indexedDB.open('wors');
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
    const g = r.result.transaction('files').objectStore('files').get('main:' + path);
    g.onsuccess = async () => resolve(g.result && { secret: !!g.result.secret, text: await g.result.data.text() });
  };
}), path);

test('a secret is encrypted at rest, readable by the system, and stays secret when overwritten', async ({ page }) => {
  await bootToDesktop(page);
  const read = await page.evaluate(async () => {
    const { fs } = await import('/os/sdk.js');
    await fs.write('/home/user/.config/demo/token', 'ghp_not-a-real-token', { parents: true, secret: true });
    const first = await fs.read('/home/user/.config/demo/token');
    await fs.write('/home/user/.config/demo/token', 'ghp_second-value');
    const listed = (await fs.list('/home/user/.config/demo')).find((e) => e.name === 'token');
    return { first, second: await fs.read('/home/user/.config/demo/token'), listed };
  });
  expect(read.first).toBe('ghp_not-a-real-token');
  expect(read.second).toBe('ghp_second-value');
  expect(read.listed).toMatchObject({ secret: true, size: 'ghp_second-value'.length });
  const raw = await rawNode(page, '/home/user/.config/demo/token');
  expect(raw.secret).toBe(true);
  expect(raw.text).not.toContain('ghp_');
  // Ordinary files are stored as they are.
  expect((await rawNode(page, '/etc/hostname')).secret).toBe(false);
});

test('an installed app never gets a secret, even inside a folder it was given', async ({ page }) => {
  await bootToDesktop(page);
  await page.evaluate(async () => {
    const { fs, launch } = await import('/os/sdk.js');
    await fs.write('/home/user/Projects/notes.txt', 'plain notes', { parents: true });
    await fs.write('/home/user/Projects/api-key.txt', 'not-a-real-key', { secret: true });
    await fs.write('/etc/grants/iso-demo.json', JSON.stringify({ paths: { '/home/user/Projects': 'rw' } }), { parents: true });
    await fs.write('/apps/iso-demo/index.html', `<!DOCTYPE html><pre id="out">running</pre><script type="module">
const status = (p, init) => fetch(p, init).then((r) => r.status);
document.getElementById('out').textContent = JSON.stringify({
  notes: await status('/fs/home/user/Projects/notes.txt'),
  secret: await status('/fs/home/user/Projects/api-key.txt'),
  overwrite: await status('/fs/home/user/Projects/api-key.txt', { method: 'PUT', body: 'mine now' }),
  copy: await status('/fs/home/user/Projects/api-key.txt', { method: 'COPY', headers: { Destination: location.origin + '/fs/home/user/Projects/copy' } }),
});
</script>`, { parents: true });
    await fs.write('/apps/iso-demo.wapp', JSON.stringify({ name: 'Iso demo', entry: 'fs:/apps/iso-demo/index.html', isolated: true }));
    await launch('/apps/iso-demo.wapp');
  });
  const app = page.frameLocator('iframe.wors-frame[data-app="iso-demo"]');
  await expect(app.locator('#out')).not.toHaveText('running', { timeout: 20000 });
  expect(JSON.parse(await app.locator('#out').textContent())).toEqual({ notes: 200, secret: 403, overwrite: 403, copy: 403 });
  expect(await page.evaluate(async () => (await import('/os/sdk.js')).fs.read('/home/user/Projects/api-key.txt'))).toBe('not-a-real-key');
});

test('a backup leaves secrets out unless asked, and a restore keeps them secret', async ({ page }) => {
  await bootToDesktop(page);
  await page.evaluate(async () => {
    const { fs } = await import('/os/sdk.js');
    await fs.write('/home/user/.config/demo/token', 'ghp_not-a-real-token', { parents: true, secret: true });
    await fs.write(`/home/user/${'down/'.repeat(20)}deep.txt`, 'still here', { parents: true });
    await fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Settings', entry: 'apps/settings/index.html', args: { tab: 'storage' } }) });
  });
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await expect.poll(() => settings.locator('#backup').evaluate((b) => !!b.onclick), { timeout: 30000 }).toBe(true); // a click before that is lost
  await settings.getByRole('button', { name: /Storage/ }).dispatchEvent('click');
  const names = async () => {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), settings.locator('#backup').dispatchEvent('click')]);
    const b64 = readFileSync(await download.path()).toString('base64');
    return page.evaluate(async (b64) => {
      const { unzip } = await import('/os/sdk.js');
      const entries = await unzip(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
      return Object.fromEntries(await Promise.all(entries.filter((e) => /token|secrets|hostname|deep\.txt/.test(e.name)).map(async (e) => [e.name, await e.blob.text()])));
    }, b64);
  };
  const without = await names();
  // However deep a file is, it's in there.
  expect(Object.keys(without).sort()).toEqual(['etc/hostname', `home/user/${'down/'.repeat(20)}deep.txt`]);
  await expect(settings.locator('#backupInfo')).toContainText(/leaving out [1-9]\d* keys and tokens/);
  await settings.locator('#backupSecrets').evaluate((box) => { box.checked = true; }); // another window may cover it
  const withSecrets = await names();
  expect(withSecrets['home/user/.config/demo/token']).toBe('ghp_not-a-real-token');
  expect(JSON.parse(withSecrets['.wors-secrets.json'])).toContain('/home/user/.config/demo/token');
});

test('a zip with more than 65,535 files comes back whole, and says so the standard way', async ({ page }) => {
  test.setTimeout(120000);
  await bootToDesktop(page);
  const r = await page.evaluate(async () => {
    const { zip, unzip } = await import('/os/sdk.js');
    const N = 65600;
    const blob = await zip(Array.from({ length: N }, (_, i) => ({ name: `f${i}`, blob: new Blob([String(i % 10)]) })));
    const back = await unzip(blob);
    const tail = new DataView(await blob.slice(-98).arrayBuffer());
    return { files: back.length, last: [back.at(-1).name, await back.at(-1).blob.text()], zip64: [tail.getUint32(0, true), tail.getUint32(32, true), tail.getUint32(56, true), tail.getUint16(86, true)] };
  });
  // The ZIP64 end record, with the real count; its locator; and an old end record that says "see ZIP64".
  expect(r).toEqual({ files: 65600, last: ['f65599', '9'], zip64: [0x06064b50, 65600, 0x07064b50, 0xffff] });
});

test('a damaged backup gives back what is good, names what is not, and never restores a secret unmarked', async ({ page }) => {
  await bootToDesktop(page);
  page.on('dialog', (d) => d.accept());
  await page.evaluate(() => fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: 'Settings', entry: 'apps/settings/index.html', args: { tab: 'storage' } }) }));
  const settings = page.frameLocator('iframe[src*="apps/settings/index.html"]');
  await expect.poll(() => settings.locator('#restoreInput').evaluate((i) => !!i.onchange), { timeout: 30000 }).toBe(true);
  // A backup in which one byte of the text `hurt` has changed.
  const restore = async (hurt) => {
    const bytes = await page.evaluate(async (hurt) => {
      const { zip } = await import('/os/sdk.js');
      const b = new Uint8Array(await (await zip([
        { name: 'home/user/good.txt', blob: new Blob(['GOOD']) }, { name: 'home/user/bad.txt', blob: new Blob(['BAD!']) },
        { name: 'home/user/key.txt', blob: new Blob(['KEY!']) }, { name: 'home/user/Empty/', blob: new Blob([]) },
        { name: '.wors-secrets.json', blob: new Blob(['["/home/user/key.txt"]']) },
      ])).arrayBuffer());
      const at = new TextDecoder('latin1').decode(b).indexOf(hurt);
      b[at] ^= 1;
      return [...b];
    }, hurt);
    await settings.locator('#restoreInput').setInputFiles({ name: 'b.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) });
  };
  const status = (p) => page.evaluate((x) => fetch(x).then((r) => r.status), `/fs/home/user/${p}`);

  await restore('["/home');
  await expect(settings.locator('#backupInfo')).toContainText('Nothing was restored');
  expect(await status('key.txt')).toBe(404);

  await restore('BAD!');
  await expect(settings.locator('#backupInfo')).toContainText('Restored 2 files. Damaged in this backup, and not restored: home/user/bad.txt.');
  expect([await status('good.txt'), await status('key.txt'), await status('Empty/'), await status('bad.txt')]).toEqual([200, 200, 200, 404]);
  expect(await page.evaluate(async () => (await (await import('/os/sdk.js')).fs.list('/home/user')).find((e) => e.name === 'key.txt').secret)).toBe(true);
});
