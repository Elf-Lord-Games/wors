// Installing Chat's backend from the real npm registry, with os/npm.js. It runs
// only when asked (CHAT_REAL_NPM=1), because it contacts registry.npmjs.org. The
// relays are local ones: nothing else outside this computer is reached.
import { test, expect } from '@playwright/test';
import { startRelay } from '../chat/relay.js';
import { entry, current } from '../chat/nostr.js';

const REGISTRY = 'https://registry.npmjs.org';
test.skip(!process.env.CHAT_REAL_NPM, 'contacts registry.npmjs.org: set CHAT_REAL_NPM=1');
test.use({ launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE registry.npmjs.org'] } });

test('turning Chat on installs the pinned nostr-tools from registry.npmjs.org', async ({ browser }) => {
  test.setTimeout(180000);
  const relays = [await startRelay(), await startRelay()];
  const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(test.info().project.use.baseURL).origin, localStorage: [{ name: 'wors-setup-done', value: '1' }, { name: 'wors-welcomed', value: '1' }] }] } });
  const page = await context.newPage();
  const outside = [], errors = [];
  page.on('request', (r) => { if (/^(https?|wss?):/.test(r.url()) && !r.url().startsWith('http://127.0.0.1')) outside.push(r.url()); });
  page.on('websocket', (s) => outside.push(s.url()));
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|^chat:/.test(m.text())) errors.push(m.text()); });
  try {
    await page.goto('/');
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
    await page.evaluate(() => fetch('sys/proc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Chat', title: 'Chat', icon: '💬', entry: 'apps/chat/index.html', args: {} }) }));
    const chat = page.frameLocator('iframe[src*="apps/chat/index.html"]').last();
    await expect(chat.locator('#package')).toContainText(`nostr-tools ${current.version}, from registry.npmjs.org`);
    for (const box of await chat.getByRole('checkbox').all()) await box.uncheck();
    await expect(chat.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await chat.getByLabel('Other relays').fill(relays.map((r) => r.url).join('\n'));
    await chat.getByRole('button', { name: 'Turn on Chat…' }).click();
    await expect(chat.locator('#scopes')).not.toContainText('wss://');
    await chat.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(chat.locator('#pill')).toHaveText('Nostr: 2 of 2 relays', { timeout: 120000 });

    const world = await page.evaluate(() => fetch('fs/var/lib/npm/world.json').then((r) => r.json()));
    expect(world.explicit['nostr-tools']).toEqual({ version: current.version, range: current.version });
    const pkg = await page.evaluate(() => fetch('fs/node_modules/nostr-tools/package.json').then((r) => r.json()));
    expect(pkg.version).toBe(current.version);
    // Checked against the catalog the way Chat checks it, in the browser.
    const hash = await page.evaluate(async (f) => {
      const d = new Uint8Array(await crypto.subtle.digest('SHA-512', await (await fetch(`fs/node_modules/nostr-tools/${f}`)).arrayBuffer()));
      return `sha512-${btoa(String.fromCharCode(...d))}`;
    }, entry.file);
    expect(hash).toBe(current.fileIntegrity);
    await chat.getByRole('button', { name: 'My address', exact: true }).click();
    await expect(chat.locator('#address')).toContainText('nostr:nprofile1');
    await expect(chat.locator('#package')).toContainText("It's the one this WOrS was tested with.");

    const npm = [...new Set(outside.filter((u) => u.startsWith(REGISTRY)))].sort();
    expect(npm).toEqual([`${REGISTRY}/-/nostr-tools-${current.version}.tgz`.replace('/-/', '/nostr-tools/-/'), `${REGISTRY}/nostr-tools`].sort());
    expect(outside.filter((u) => !u.startsWith(REGISTRY)).map((u) => u.replace(/\/$/, '')).sort()).toEqual(relays.map((r) => r.url).sort());
    expect(errors).toEqual([]);
    console.log('outside:', JSON.stringify([...new Set(outside)]));
  } finally { await context.close(); for (const r of relays) await r.stop(); }
});
