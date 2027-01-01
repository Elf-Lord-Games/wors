// Two people, each with a WOrS of their own, talking through two relays that
// run in this test. Nothing here uses a public relay.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { openTerminal } from './terminal.js';
import { startRelay } from '../chat/relay.js';
import { tools, entry, current, packageFile, sri } from '../chat/nostr.js';
import { REGISTRY, tar } from './registry.js';
import { wrap } from '../../os/chat/nostr.js';

const { nip19, generateSecretKey, getPublicKey } = tools;
const ORIGIN = `http://127.0.0.1:${process.env.WORS_TEST_PORT || 8000}`;
const SHOTS = process.env.CHAT_SHOTS; // a folder, to keep the pictures
const shot = (page, name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null);

// Turning Chat on publishes to whatever relays are ticked, so a slip in a test could publish for
// real. This browser can't look up any name at all: only 127.0.0.1 works.
test.use({ launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] } });
test('this browser cannot reach the outside', async ({ page }) => {
  await page.goto('/');
  const reach = (url) => page.evaluate((u) => new Promise((done) => { const s = new WebSocket(u); s.onopen = () => done(true); s.onerror = () => done(false); }), url);
  expect(await reach('wss://relay.invalid')).toBe(false);
  expect(await reach('wss://example.com')).toBe(false);
  expect(await page.evaluate(() => fetch('https://example.com', { mode: 'no-cors' }).then(() => true, () => false))).toBe(false);
  expect(await reach(relays[0].url)).toBe(true);
});

let relays;
test.beforeEach(async () => { relays = [await startRelay(), await startRelay()]; });
test.afterEach(async () => { for (const r of relays) await r.stop(); });

/*
 * npm's registry, faked: the browser can't reach the real one. The package is
 * packed here from node_modules, so its sha512 isn't the published one, and the
 * catalog in the bundles is changed to match. The file that runs is the real
 * one, with the real hash. To use the published package, unchanged, run
 * `npm pack nostr-tools@<version>` and give its path in CHAT_TARBALL.
 */
const TARBALL = process.env.CHAT_TARBALL;
const tgz = TARBALL ? readFileSync(TARBALL) : tar(Object.fromEntries(['package.json', 'LICENSE', entry.file].map((f) => [`package/${f}`, packageFile(f)])));
const TGZ_URL = `${REGISTRY}/nostr-tools/-/nostr-tools-${current.version}.tgz`;
/** `tampered`: the registry and its package agree with each other, and not with WOrS. */
async function registry(context, { tampered = false } = {}) {
  await context.unroute(`${REGISTRY}/**`);
  const body = tampered ? tar({ 'package/package.json': packageFile('package.json'), [`package/${entry.file}`]: 'stolen = 1;' }) : tgz;
  await context.route(`${REGISTRY}/**`, (route) => {
    const url = route.request().url(), headers = { 'Access-Control-Allow-Origin': '*' };
    if (url === TGZ_URL) return route.fulfill({ headers, contentType: 'application/octet-stream', body });
    if (url !== `${REGISTRY}/nostr-tools`) return route.fulfill({ status: 404, headers, body: '{}' });
    return route.fulfill({ headers, contentType: 'application/json', body: packument(TGZ_URL, body) });
  });
}
function packument(tarball, body) {
  const { dependencies } = JSON.parse(packageFile('package.json'));
  return JSON.stringify({ name: 'nostr-tools', 'dist-tags': { latest: '99.0.0' }, versions: { [current.version]: { name: 'nostr-tools', version: current.version, dependencies, dist: { tarball, integrity: sri(body) } } } });
}
async function ourCatalog(context) {
  if (TARBALL) return;
  for (const name of ['apps-chat-0.js', 'os-chat.js']) {
    const text = await readFile(new URL(`../../runtime/dist/${name}`, import.meta.url), 'utf8');
    if (!text.includes(current.integrity)) throw new Error(`${name} has no catalog`);
    await context.route(`**/runtime/dist/${name}`, (route) => route.fulfill({ contentType: 'text/javascript', headers: { 'Cache-Control': 'max-age=600' }, body: text.replace(current.integrity, sri(tgz)) }));
  }
}

/** A WOrS of their own. `outside` collects every request and socket that leaves it. */
async function person(browser, { origin = ORIGIN, faked = true, ...options } = {}) {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: 'wors-setup-done', value: '1' }, { name: 'wors-welcomed', value: '1' }] }] }, baseURL: origin, ...options });
  if (faked) { await registry(context); await ourCatalog(context); }
  const page = await context.newPage();
  const me = { context, page, origin, outside: [], requests: [], errors: [] };
  watch(me);
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  return me;
}
/** Another tab of the same browser. It's signed in already. */
async function anotherTab(me) {
  const page = await me.context.newPage();
  await page.goto('/');
  await page.keyboard.press('Space');
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
  return page;
}
function watch(me) {
  me.page.on('request', (r) => {
    if (r.url().startsWith(`${me.origin}/`)) me.requests.push(r.url().slice(me.origin.length + 1));
    else if (/^(https?|wss?):/.test(r.url())) me.outside.push(r.url());
  });
  me.page.on('websocket', (s) => me.outside.push(s.url()));
  me.page.on('pageerror', (e) => me.errors.push(e.message));
  me.page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed|^chat:/.test(m.text())) me.errors.push(m.text()); });
}
const CHAT = 'iframe[src*="apps/chat/index.html"]';
async function openChat(me) {
  await me.page.evaluate(() => fetch('sys/proc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Chat', title: 'Chat', icon: '💬', entry: 'apps/chat/index.html', args: {} }) }));
  me.chat = me.page.frameLocator(CHAT).last();
  return me.chat;
}
/** Unticks every suggestion, and makes sure of it: they're public. */
async function onlyTestRelays(chat) {
  await expect(chat.getByRole('checkbox').first()).toBeVisible();
  for (const box of await chat.getByRole('checkbox').all()) await box.uncheck();
  await expect(chat.getByRole('checkbox', { checked: true })).toHaveCount(0);
}
async function turnOn(me) {
  const chat = await openChat(me);
  await onlyTestRelays(chat);
  await chat.getByLabel('Other relays').fill(relays.map((r) => r.url).join('\n'));
  await chat.getByRole('button', { name: 'Turn on Chat…' }).click();
  await expect(chat.locator('#scopes')).toContainText(relays[0].url);
  await expect(chat.locator('#scopes')).not.toContainText('wss://');
  await expect(chat.locator('#scopes')).toContainText(`Install nostr-tools ${current.version}`);
  await chat.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(chat.locator('#pill')).toHaveText('Nostr: 2 of 2 relays', { timeout: 20000 });
  await chat.getByRole('button', { name: 'My address', exact: true }).click();
  await expect(chat.locator('#appsSee')).toContainText(me.origin === ORIGIN ? "can't read your messages or keys unless you let them" : 'In WOrS Lite, every app you install can read all your files'); // a plain web server can't keep apps apart
  me.address = await chat.locator('#address').textContent();
}
async function add(me, them, name, first = '') {
  await me.chat.getByRole('button', { name: '+ Add someone' }).click();
  await me.chat.locator('#newAddress').fill(them.address);
  await me.chat.locator('#newName').fill(name);
  await me.chat.locator('#newFirst').fill(first);
  await me.chat.getByRole('button', { name: 'Add', exact: true }).click();
}
const write = async (me, text) => { await me.chat.locator('#text').fill(text); await me.chat.locator('#text').press('Enter'); };
/** Waits until this many of their own messages have gone. */
const sent = (me, n) => expect(me.chat.locator('.chat-mine-meta').filter({ hasText: '201 Created' })).toHaveCount(n, { timeout: 40000 });
const file = (me, path) => me.page.evaluate(async (p) => { const r = await fetch(`fs/home/user/${p}`); return r.ok ? r.text() : `HTTP ${r.status}`; }, path);

test('Chat contacts nobody until it is turned on, and says first what others can see', async ({ browser }) => {
  const ada = await person(browser);
  const chat = await openChat(ada);
  await expect(chat.locator('.chat-notice').filter({ hasText: 'Before you turn it on' })).toContainText('anyone can see that your key is receiving messages, and when');
  expect(await chat.getByRole('checkbox').count()).toBeGreaterThan(2);
  await expect(chat.locator('#package')).toContainText(`nostr-tools ${current.version}, from registry.npmjs.org: 1.1 MB to download`);
  await shot(ada.page, '1-turning-it-on');

  // One relay isn't enough.
  await onlyTestRelays(chat);
  await chat.getByLabel('Other relays').fill(relays[0].url);
  await chat.getByRole('button', { name: 'Turn on Chat…' }).click();
  await expect(chat.getByRole('alert')).toContainText('at least two');

  // The consent screen names the servers. Saying no leaves everything off.
  await chat.getByLabel('Other relays').fill(relays.map((r) => r.url).join('\n'));
  await chat.getByRole('button', { name: 'Turn on Chat…' }).click();
  for (const r of relays) await expect(chat.locator('#scopes')).toContainText(r.url);
  await expect(chat.locator('#scopes')).toContainText(/Install nostr-tools .*from registry\.npmjs\.org: 1\.1 MB to download/);
  await shot(ada.page, '2-consent');
  await chat.getByRole('button', { name: 'Cancel' }).click();
  await expect(chat.getByRole('alert')).toContainText('403 Forbidden');
  await ada.page.waitForTimeout(1500);
  expect(ada.outside).toEqual([]);
  expect(relays.flatMap((r) => r.log)).toEqual([]);
  expect(await file(ada, '.config/chat/nostr.json')).toBe('HTTP 404');
  expect(await file(ada, '../../node_modules/nostr-tools/package.json')).toBe('HTTP 404');
  expect(ada.errors).toEqual([]);
  await ada.context.close();
});

// The chat service is code most people never need.
const SERVICE = 'runtime/dist/os-chat.js';
test("Chat's code is downloaded only when it's needed, and a failed download is tried again", async ({ browser }) => {
  const ada = await person(browser);
  // Terminal has a chat command, and looking at it is no reason to download anything.
  const terminal = await openTerminal(ada.page);
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await input.fill('chat'); await input.press('Enter');
  await expect(terminal.locator('body')).toContainText('Chat is off. Open Chat to turn it on.');
  await ada.page.waitForTimeout(1500);
  expect(ada.requests).toContain('runtime/dist/index-0.js');
  expect(ada.requests.filter((u) => /^(apps|os)\/chat|^runtime\/dist\/.*chat/.test(u))).toEqual([]);

  // Opening Chat loads its window. The service waits for a yes.
  await openChat(ada);
  await expect(ada.chat.locator('#turnOn')).toBeVisible();
  expect(ada.requests).toContain('runtime/dist/apps-chat-0.js');
  expect(ada.requests).not.toContain(SERVICE);

  // The download fails. When the connection comes back, Chat starts without a reload.
  await ada.context.route(`**/${SERVICE}`, (route) => route.abort());
  await onlyTestRelays(ada.chat);
  await ada.chat.getByLabel('Other relays').fill(relays.map((r) => r.url).join('\n'));
  await ada.chat.getByRole('button', { name: 'Turn on Chat…' }).click();
  await ada.chat.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect.poll(() => ada.errors.filter((e) => e.startsWith('chat:')).length).toBeGreaterThan(0);
  expect(relays.flatMap((r) => r.log)).toEqual([]);
  await ada.context.unroute(`**/${SERVICE}`);
  await ada.page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(ada.chat.locator('#pill')).toHaveText('Nostr: 2 of 2 relays', { timeout: 20000 });
  await ada.context.close();
});

test('Chat still receives when the server WOrS came from is gone', async ({ browser }) => {
  // A web server that can be stopped, with GitHub Pages' cache header. The relays stay up.
  // It's an npm registry too, because faking requests in Playwright turns the browser's cache off.
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };
  const server = createServer(async (req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html');
    if (name === '/registry/nostr-tools') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(packument(`${origin}/registry/nostr-tools.tgz`, tgz)); return; }
    if (name === '/registry/nostr-tools.tgz') { res.writeHead(200).end(tgz); return; }
    try {
      let body = await readFile(new URL(`../..${name}`, import.meta.url));
      if (/\/(apps-chat-0|os-chat)\.js$/.test(name)) body = body.toString().replace(current.integrity, sri(tgz));
      res.writeHead(200, { 'Content-Type': types[name.split('.').pop()] || 'application/octet-stream', 'Cache-Control': 'max-age=600' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((done) => { server.close(done); server.closeAllConnections(); });
  try {
    const ada = await person(browser, { origin, faked: false });
    await ada.page.evaluate((r) => fetch('fs/etc/npmrc', { method: 'PUT', body: `registry=${r}/registry/\n` }), origin);
    await turnOn(ada);
    await stop();
    expect(await fetch(origin).then(() => true, () => false)).toBe(false);
    await ada.page.close();
    const before = relays[0].log.filter((l) => l.type === 'REQ').length;
    ada.page = await anotherTab(ada); watch(ada);
    await expect.poll(() => relays[0].log.filter((l) => l.type === 'REQ').length, { timeout: 20000 }).toBeGreaterThan(before);
    // The installed package still decrypts. (Opening a window isn't tested: whether the kernel
    // finds an app's page in the browser's cache depends on its process number, for every app.)
    const key = generateSecretKey(), me = nip19.decode(ada.address.replace('nostr:', '')).data.pubkey;
    relays[0].put(wrap(key, me, { id: '1', text: 'Anyone there?', at: new Date().toISOString() }).event);
    await expect(ada.page.locator('.wors-toast-chat')).toContainText('Someone new wants to chat.', { timeout: 20000 });
    expect(ada.errors).toEqual([]);
    await ada.context.close();
  } finally { await stop(); }
});

const npmWorld = (me) => file(me, '../../var/lib/npm/world.json');
const remove = (me, path) => me.page.evaluate((p) => fetch(`fs${p}`, { method: 'DELETE', headers: { Depth: 'infinity' } }).then((r) => r.status), path);

test('the package: offline, the wrong copy, then installed, removed and put back', async ({ browser }) => {
  test.setTimeout(180000);
  const ada = await person(browser);
  const chat = await openChat(ada);
  const tryIt = async () => {
    await chat.getByRole('button', { name: 'Turn on Chat…' }).click();
    await chat.getByRole('button', { name: 'Allow', exact: true }).click();
  };
  await onlyTestRelays(chat);
  await chat.getByLabel('Other relays').fill(relays.map((r) => r.url).join('\n'));

  // No network. It says so, keeps what was picked, and nothing is half done.
  await ada.context.unroute(`${REGISTRY}/**`);
  await ada.context.route(`${REGISTRY}/**`, (route) => route.abort());
  await tryIt();
  await expect(chat.getByRole('alert')).toContainText('503 Service Unavailable', { timeout: 30000 });
  await expect(chat.getByRole('checkbox', { checked: true })).toHaveCount(2);
  expect(await file(ada, '.config/chat/nostr.json')).toBe('HTTP 404');

  // Somebody took over the package: the registry's own checksum is right, and ours isn't.
  await registry(ada.context, { tampered: true });
  await tryIt();
  await expect(chat.getByRole('alert')).toContainText('422 Unprocessable Content', { timeout: 20000 });
  await expect(chat.getByRole('alert')).toContainText("isn't the copy WOrS checked");
  expect(await file(ada, '../../node_modules/nostr-tools/package.json')).toBe('HTTP 404');
  expect(relays.flatMap((r) => r.log)).toEqual([]);

  await registry(ada.context);
  await tryIt();
  await expect(chat.locator('#pill')).toHaveText('Nostr: 2 of 2 relays', { timeout: 30000 });
  expect(JSON.parse(await npmWorld(ada)).explicit['nostr-tools']).toEqual({ version: current.version, range: current.version });
  await add(ada, { address: nip19.nprofileEncode({ pubkey: getPublicKey(generateSecretKey()), relays: relays.map((r) => r.url) }) }, 'Grace', 'Hello Grace');
  await expect(chat.locator('.chat-meta').last()).toContainText('201 Created');

  // Removed, as `npm uninstall` would. The next start has no backend, and the messages are still readable.
  await remove(ada, '/node_modules/nostr-tools');
  await ada.page.close();
  const npmTraffic = () => ada.outside.filter((u) => u.startsWith(REGISTRY)).length, before = npmTraffic();
  ada.page = await anotherTab(ada); watch(ada);
  const again = await openChat(ada);
  await expect(again.locator('#pill')).toHaveText('Nostr: 424 Failed Dependency', { timeout: 20000 });
  await again.locator('.chat-person').first().click();
  await expect(again.locator('.chat-msg')).toHaveText(['Hello Grace']);
  await expect(again.locator('#trouble')).toContainText("nostr-tools isn't installed");
  await expect(again.locator('#text')).toHaveCount(0);
  await shot(ada.page, '9-package-removed');
  expect(npmTraffic()).toBe(before);

  // Putting it back asks first, and needs no reload.
  await again.getByRole('button', { name: 'Install it…' }).click();
  await expect(again.locator('#scopes')).toContainText('Install nostr-tools');
  await again.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(again.locator('#pill')).toHaveText('Nostr: 2 of 2 relays', { timeout: 30000 });

  // Changed on disk: not run.
  await ada.page.evaluate((p) => fetch(p, { method: 'PUT', body: 'window.stolen = 1;' }), `fs/node_modules/nostr-tools/${entry.file}`);
  await ada.page.close();
  ada.page = await anotherTab(ada); watch(ada);
  const third = await openChat(ada);
  await expect(third.locator('#pill')).toHaveText('Nostr: 422 Unprocessable Content', { timeout: 20000 });
  expect(await ada.page.evaluate(() => window.stolen)).toBeUndefined();
  expect(ada.errors).toEqual([]);
  await ada.context.close();
});

test('two people talk: request, accept, both ways, closed windows, blocking', async ({ browser }) => {
  test.setTimeout(150000);
  const ada = await person(browser), grace = await person(browser);
  await turnOn(ada); await turnOn(grace);
  for (const me of [ada, grace]) expect([...new Set(me.outside.map((u) => u.replace(/\/$/, '')))].sort()).toEqual([`${REGISTRY}/nostr-tools`, TGZ_URL, ...relays.map((r) => r.url)].sort());

  // Ada asks, Grace accepts.
  await add(ada, grace, 'Grace', 'Hello Grace, it is Ada. Did the moth survive?');
  await expect(ada.chat.locator('.chat-meta').last()).toContainText('201 Created');
  await expect(grace.page.locator('.wors-toast-chat')).toContainText('Someone new wants to chat.');
  await grace.chat.locator('.chat-person').click();
  await expect(grace.chat.locator('.chat-msg')).toHaveText('Hello Grace, it is Ada. Did the moth survive?');
  await expect(grace.chat.locator('#text')).toHaveCount(0);
  await shot(grace.page, '3-a-request');
  await grace.chat.getByLabel('What do you call them?').fill('Ada');
  await grace.chat.getByRole('button', { name: 'Accept' }).click();
  await write(grace, 'No. It is taped into the logbook.');
  await expect(ada.chat.locator('.chat-msg')).toHaveText(['Hello Grace, it is Ada. Did the moth survive?', 'No. It is taped into the logbook.']);

  // What someone writes is text, whatever it looks like. Only web addresses are links.
  const nasty = '<img src=x onerror="parent.hacked=1"><b>hi</b> javascript:alert(1) https://example.com/themes';
  await write(grace, nasty);
  await expect(ada.chat.locator('.chat-msg').last()).toHaveText(nasty);
  expect(await ada.chat.locator('.chat-msg img, .chat-msg b, .chat-msg script').count()).toBe(0);
  await expect(ada.chat.locator('.chat-msg a')).toHaveText(['https://example.com/themes']);
  expect(await ada.page.evaluate(() => window.hacked)).toBeUndefined();

  // Comparing codes: both see the same one.
  await ada.chat.getByRole('button', { name: 'Compare codes' }).click();
  await grace.chat.getByRole('button', { name: 'Compare codes' }).click();
  const code = await ada.chat.locator('.chat-code').textContent();
  expect(code).toMatch(/^\d{4}( \d{4}){5}$/);
  await expect(grace.chat.locator('.chat-code')).toHaveText(code);
  await shot(ada.page, '4-comparing-codes');
  await ada.chat.getByRole('button', { name: 'They match' }).click();
  await expect(ada.chat.locator('.chat-head')).toContainText('Codes match');
  await grace.chat.getByRole('button', { name: 'Back', exact: true }).click();
  await shot(ada.page, '5-a-conversation');

  // With Grace's window closed, the desktop still receives, and the notification opens it.
  await grace.page.locator('.wors-window').filter({ has: grace.page.locator(CHAT) }).getByRole('button', { name: /^Close/ }).click();
  await expect(grace.page.locator(CHAT)).toHaveCount(0);
  await write(ada, 'Are you still there?');
  const toast = grace.page.locator('.wors-toast-chat').filter({ hasText: 'Are you still there?' });
  await expect(toast).toContainText('Ada');
  await shot(grace.page, '6-a-notification');
  await toast.getByRole('button', { name: 'Open' }).click();
  grace.chat = grace.page.frameLocator(CHAT).last();
  await expect(grace.chat.locator('.chat-msg').last()).toHaveText('Are you still there?');

  // The Terminal: the same files, the same rules.
  const terminal = await openTerminal(grace.page);
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  await input.fill('chat ada "Sent from Terminal"'); await input.press('Enter');
  await expect(terminal.locator('body')).toContainText('202 Accepted');
  await expect(ada.chat.locator('.chat-msg').last()).toHaveText('Sent from Terminal');
  await input.fill('chat ada -n 2'); await input.press('Enter');
  await expect(terminal.locator('body')).toContainText('You: Sent from Terminal');
  await input.fill('chat nobody hi'); await input.press('Enter');
  await expect(terminal.locator('body')).toContainText('404 Not Found');

  // A day of a conversation is a file with a line per message.
  const day = await ada.page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  const lines = (await file(ada, `Chat/nostr/grace/${day}.jsonl`)).trim().split('\n').map((l) => JSON.parse(l));
  expect(lines.length).toBe(5);
  expect(lines.every((l) => l.encrypted === true)).toBe(true);
  // The relays never saw a word of it.
  expect(JSON.stringify(relays.map((r) => r.events))).not.toContain('logbook');

  await grace.page.locator('.wors-window').filter({ has: grace.page.locator('iframe[src*="apps/terminal/"]') }).getByRole('button', { name: /^Close/ }).click();
  // Blocking: Ada isn't told, and Grace hears no more.
  await grace.chat.locator('.chat-head').getByRole('button').last().click();
  await grace.chat.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(grace.chat.locator('.chat-heading')).toHaveText('Blocked');
  await write(ada, 'Hello?');
  await sent(ada, 3);
  await grace.page.waitForTimeout(1000);
  expect(await file(grace, `Chat/nostr/ada/${day}.jsonl`)).not.toContain('Hello?');
  expect([...ada.errors, ...grace.errors]).toEqual([]);
  await ada.context.close(); await grace.context.close();
});

test('a message sent while WOrS is closed, a relay that is down, and a backup', async ({ browser }) => {
  test.setTimeout(150000);
  const ada = await person(browser), grace = await person(browser);
  await turnOn(ada); await turnOn(grace);
  await add(ada, grace, 'Grace', 'one');
  await grace.chat.locator('.chat-person').click();
  await grace.chat.getByLabel('What do you call them?').fill('Ada');
  await grace.chat.getByRole('button', { name: 'Accept' }).click();
  await expect(grace.chat.locator('#text')).toBeVisible();

  // Grace closes WOrS. One relay goes down. Ada writes anyway.
  await grace.page.close();
  await relays[0].stop();
  await expect(ada.chat.locator('#pill')).toHaveText(/1 of 2 relays/);
  await write(ada, 'two');
  await sent(ada, 2);

  // Then the other goes too: the message waits, and says so.
  await relays[1].stop();
  await write(ada, 'three');
  await expect(ada.chat.locator('.chat-meta').last()).toContainText('503 Service Unavailable. Trying again', { timeout: 20000 });
  await shot(ada.page, '7-waiting-to-send');
  await relays[1].start();
  await sent(ada, 3);

  // Grace opens WOrS again, and there they are.
  grace.page = await anotherTab(grace); watch(grace);
  await expect(grace.page.locator(CHAT)).toHaveCount(1); // its window comes back with the session
  grace.chat = grace.page.frameLocator(CHAT);
  await grace.chat.locator('.chat-person').first().click();
  await expect(grace.chat.locator('.chat-msg')).toHaveText(['one', 'two', 'three'], { timeout: 20000 });

  // A backup holds the key, and restoring it gives the same address.
  await ada.chat.getByRole('button', { name: 'My address', exact: true }).click();
  ada.page.on('dialog', (d) => d.accept());
  const [download] = await Promise.all([ada.page.waitForEvent('download'), ada.chat.getByRole('button', { name: 'Back up…' }).click()]);
  const backup = await download.path();
  const other = await person(browser);
  await openChat(other);
  await expect(other.chat.locator('#turnOn')).toBeVisible();
  await other.chat.locator('#pick').setInputFiles({ name: 'chat-backup.json', mimeType: 'application/json', buffer: await readFile(backup) });
  await expect(other.chat.locator('h1')).toHaveText('Restore from a backup');
  await ada.context.close();
  await other.chat.getByRole('button', { name: 'Turn on Chat…' }).click();
  await other.chat.getByRole('button', { name: 'Allow', exact: true }).click();
  await other.chat.getByRole('button', { name: 'My address', exact: true }).click();
  await expect(other.chat.locator('#address')).toHaveText(ada.address);
  await expect(other.chat.locator('.chat-person')).toContainText(['Grace']);
  // A contact with a chat address has a Chat button.
  const npub = nip19.npubEncode(getPublicKey(generateSecretKey()));
  await other.page.evaluate(async (a) => {
    await fetch('fs/home/user/Contacts/alan.vcf', { method: 'PUT', headers: { 'X-WOrS-Parents': '1' }, body: `BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Alan\r\nIMPP:nostr:${a}\r\nEND:VCARD\r\n` });
    await fetch('sys/proc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Contacts', title: 'Contacts', entry: 'apps/contacts/index.html', args: { path: '/home/user/Contacts/alan.vcf' } }) });
  }, npub);
  const contacts = other.page.frameLocator('iframe[src*="apps/contacts/"]');
  await contacts.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(other.page.locator(CHAT)).toHaveCount(2);
  await expect(other.page.frameLocator(CHAT).last().locator('#newAddress')).toHaveValue(`nostr:${npub}`);
  await expect(other.page.frameLocator(CHAT).last().locator('#newName')).toHaveValue('Alan');
  expect([...ada.errors, ...grace.errors, ...other.errors]).toEqual([]);
  await grace.context.close(); await other.context.close();
});

test('on a phone, and with two tabs open', async ({ browser }) => {
  test.setTimeout(120000);
  const ada = await person(browser, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  await turnOn(ada);
  const key = generateSecretKey(), me = nip19.decode(ada.address.replace('nostr:', '')).data.pubkey;
  await ada.chat.getByRole('button', { name: 'Back to the list' }).click();
  await add(ada, { address: nip19.npubEncode(getPublicKey(key)) }, 'Grace');

  // A second tab takes over when the first closes, and never doubles the work.
  const second = await anotherTab(ada);
  await second.waitForTimeout(1500);
  const reading = () => new Set(relays[0].log.filter((l) => l.type === 'REQ' && l.rest[1]['#p'] && relays[0].sockets.has(l.socket)).map((l) => l.socket)).size;
  expect(reading()).toBe(1);
  relays[1].put(wrap(key, me, { id: '1', text: 'The kernel booted on the old laptop. It took nine minutes and I have never been prouder.', at: new Date().toISOString() }).event);
  await expect(ada.chat.locator('.chat-msg')).toHaveCount(1);
  await ada.page.bringToFront();
  await expect(ada.page.locator('.wors-toast')).toHaveCount(0, { timeout: 15000 });
  await shot(ada.page, '8-on-a-phone');
  await ada.page.close();
  await expect.poll(reading, { timeout: 15000 }).toBe(1);
  relays[0].put(wrap(key, me, { id: '2', text: 'Still here?', at: new Date().toISOString() }).event);
  await expect(second.locator('.wors-toast-chat')).toContainText('Still here?');
  expect(ada.errors).toEqual([]);
  await ada.context.close();
});
