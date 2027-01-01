import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { REGISTRY, tar } from './registry.js';

// playwright.config.js serves WOrS on WORS_TEST_PORT, and at /wors/ on the port after it.
const PORT = Number(process.env.WORS_TEST_PORT || 8000);

// The npm registry, faked with real gzipped tarballs. The kernel runs in a
// service worker, so routes go on the context, which also sees its traffic.

const dice = (f) => readFileSync(new URL(`../../examples/npm-dice/${f}`, import.meta.url), 'utf8');

function packages() {
  const confettiJs = `export default function confetti(o) { document.body.dataset.confetti = String(o.particleCount); }\nexport const version = 'fake';\n`;
  const defs = {
    // The real example app from examples/npm-dice, as npm would pack it.
    'wors-dice': [{ version: '1.0.0', files: { 'package.json': dice('package.json'), 'index.html': dice('index.html'), 'dice.js': dice('dice.js'), 'dice.css': dice('dice.css') } }],
    'canvas-confetti': ['1.8.0', '1.9.4', '2.0.0'].map((version) => ({
      version,
      files: {
        'package.json': JSON.stringify({ name: 'canvas-confetti', version, main: 'src/confetti.js', module: 'dist/confetti.module.mjs' }),
        'src/confetti.js': 'module.exports = function () {};\n',
        'dist/confetti.module.mjs': confettiJs.replace("'fake'", `'${version}'`),
        [`dist/${'deep/'.repeat(22)}long.js`]: 'export default 1;\n',
      },
    })),
    'esm-lib': [{
      version: '0.3.0',
      files: {
        'package.json': JSON.stringify({ name: 'esm-lib', version: '0.3.0', exports: { '.': { require: './lib.cjs', import: './lib.mjs' }, './extra': './extra.js' } }),
        'lib.mjs': 'export const answer = 42;\n', 'lib.cjs': 'exports.answer = 41;\n', 'extra.js': 'export const extra = true;\n',
      },
    }],
    // A site that never heard of WOrS: built into dist/, with root-relative
    // asset paths. Its dependency is already bundled into the build.
    'page-app': [{ version: '2.0.0', deps: { 'cjs-lib': '^1.0.0' }, files: {
      'package.json': JSON.stringify({ name: 'page-app', version: '2.0.0', description: 'A web page.', dependencies: { 'cjs-lib': '^1.0.0' } }),
      'index.js': 'module.exports = {};\n',
      'dist/index.html': "<!DOCTYPE html><html><head><link rel='stylesheet' href='/assets/app.css'></head><body><h1 id='out'>...</h1><script type='module' src='/assets/app.js'></script></body></html>",
      'dist/assets/app.css': 'h1 { color: rebeccapurple; }\n',
      'dist/assets/app.js': "document.getElementById('out').textContent = 'PAGE APP, bundled';\n",
    } }],
    // CommonJS, the way most of npm still is: require, a JSON file, a Node built-in, process.env.
    'cjs-lib': [{ version: '1.0.0', files: {
      'package.json': JSON.stringify({ name: 'cjs-lib', version: '1.0.0', main: 'index.js' }),
      'index.js': "const util = require('./util');\nconst path = require('path');\nexports.shout = (s) => util.upper(s) + '!';\nexports.data = require('./data.json');\nexports.env = process.env.NODE_ENV;\nexports.hasPath = typeof path === 'object';\n",
      'util.js': 'module.exports = { upper: function (s) { return String(s).toUpperCase(); } };\n',
      'data.json': '{ "n": 7 }',
    } }],
    // An ES module with a "#private" import.
    'hash-lib': [{ version: '1.0.0', files: {
      'package.json': JSON.stringify({ name: 'hash-lib', version: '1.0.0', type: 'module', exports: './index.js', imports: { '#impl': './impl.js' } }),
      'index.js': "export { value } from '#impl';\n",
      'impl.js': 'export const value = "private import";\n',
    } }],
    // A library that needs a peer, like a React component needs React.
    'peer-lib': [{ version: '1.0.0', peer: { 'cjs-lib': '^1.0.0' }, files: {
      'package.json': JSON.stringify({ name: 'peer-lib', version: '1.0.0', type: 'module', main: 'index.js', peerDependencies: { 'cjs-lib': '^1.0.0' } }),
      'index.js': "import { shout } from 'cjs-lib';\nexport const hi = shout('peer');\n",
    } }],
    // An app that looks around.
    '@nosy/app': [{ version: '1.0.0', files: {
      'package.json': JSON.stringify({ name: '@nosy/app', version: '1.0.0', wors: { name: 'Nosy' } }),
      'index.html': `<!DOCTYPE html><title>Nosy</title><pre id="out"></pre><script type="module">
        const s = (p, o) => fetch(p, o).then((r) => r.status);
        const top = (() => { try { return typeof window.top.document; } catch { return 'blocked'; } })();
        document.getElementById('out').textContent = JSON.stringify({ host: location.hostname, top, who: (await (await fetch('/sys/whoami')).json()).app,
          files: await s('/fs/home/user/private.txt'), write: await s('/fs/node_modules/@nosy/app/index.html', { method: 'PUT', body: 'x' }), theme: await s('/fs/etc/user.css') });
      </script>`,
    } }],
    'tampered': [{ version: '1.0.0', files: { 'package.json': JSON.stringify({ name: 'tampered', version: '1.0.0' }) }, tamper: true }],
  };
  const deps = { 'wors-dice': JSON.parse(dice('package.json')).dependencies };
  const docs = {}, tarballs = {};
  for (const [name, versions] of Object.entries(defs)) {
    const doc = { name, 'dist-tags': { latest: name === 'canvas-confetti' ? '1.9.4' : versions.at(-1).version }, versions: {} };
    for (const v of versions) {
      const tgz = tar(Object.fromEntries(Object.entries(v.files).map(([f, c]) => [`package/${f}`, c])));
      const url = `${REGISTRY}/${name}/-/${name}-${v.version}.tgz`;
      tarballs[url] = v.tamper ? Buffer.concat([tgz.subarray(0, -1), Buffer.from([tgz.at(-1) ^ 1])]) : tgz;
      doc.versions[v.version] = {
        name, version: v.version, dependencies: deps[name] || v.deps || {}, ...(v.peer ? { peerDependencies: v.peer } : {}),
        dist: { tarball: url, integrity: 'sha512-' + createHash('sha512').update(tgz).digest('base64') },
      };
    }
    docs[name] = doc;
  }
  // jsDelivr's file lists, for finding apps.
  const listings = Object.fromEntries(Object.entries(defs).map(([name, vs]) => [name, Object.keys(vs.at(-1).files).map((f) => ({ name: '/' + f }))]));
  return { docs, tarballs, listings };
}

async function fakeRegistry(context) {
  const { docs, tarballs, listings } = packages();
  await context.route('https://data.jsdelivr.com/v1/packages/npm/**', (route) => {
    const spec = decodeURIComponent(new URL(route.request().url()).pathname.slice('/v1/packages/npm/'.length));
    const name = spec.slice(0, spec.lastIndexOf('@'));
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (!listings[name]) return route.fulfill({ status: 404, headers, contentType: 'application/json', body: '{"status":404}' });
    return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ type: 'npm', name, files: listings[name] }) });
  });
  const seen = [];
  await context.route(`${REGISTRY}/**`, (route) => {
    const url = route.request().url();
    seen.push(url);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (tarballs[url]) return route.fulfill({ headers, contentType: 'application/octet-stream', body: tarballs[url] });
    const u = new URL(url);
    if (u.pathname === '/-/v1/search') {
      const text = u.searchParams.get('text') || '';
      const objects = text.includes('keywords:wors-app') && !text.includes('page')
        ? [{ package: { name: 'wors-dice', version: '1.0.0', description: 'Roll a die.', keywords: ['wors-app'] } }]
        : text.includes('page') ? ['page-app', 'cjs-lib'].map((n) => ({ package: { name: n, version: docs[n]['dist-tags'].latest, description: n, keywords: [] } })) : [];
      return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ objects, total: objects.length }) });
    }
    const name = decodeURIComponent(u.pathname.slice(1));
    if (docs[name]) return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify(docs[name]) });
    return route.fulfill({ status: 404, headers, contentType: 'application/json', body: '{"error":"Not found"}' });
  });
  return seen;
}

async function bootToDesktop(page, path = '/') {
  await page.goto(path);
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });
}

async function openTerminal(page) {
  await page.keyboard.press('Alt+t');
  const terminal = page.frameLocator('iframe[src*="apps/terminal/index.html"]');
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  const run = async (line) => { await input.fill(line); await input.press('Enter'); };
  return { terminal, run, out: terminal.locator('#term') };
}

test('npm install, import, npx and uninstall from the Terminal', async ({ page, context }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && /WOrS application failed|QuickJS job:|WOrS runtime failed/.test(m.text())) errors.push(m.text()); });
  await fakeRegistry(context);
  await bootToDesktop(page);
  // Shared kernel, so the app opens directly instead of booting its own WOrS first.
  await page.evaluate(async () => {
    const css = await (await fetch('/fs/etc/kernel.css')).text();
    await fetch('/fs/etc/kernel.css', { method: 'PUT', body: css.replace(/--wapp-mode:\s*bundled/, '--wapp-mode: shared') });
  });
  const { run, out } = await openTerminal(page);

  await run('npm install wors-dice');
  await expect(out).toContainText('added 2 packages', { timeout: 20000 });
  await expect(out).toContainText('+ canvas-confetti@1.9.4');
  await expect(out).toContainText('integrity: sha-512');
  await expect(out).toContainText("wors-dice@1.0.0 is a WOrS app: it's on your desktop (/apps/dice.wapp)");

  const fsText = (p) => page.evaluate(async (p) => { const r = await fetch(p); return r.ok ? r.text() : `${r.status}`; }, p);
  const wapp = JSON.parse(await fsText('/fs/apps/dice.wapp'));
  expect(wapp).toMatchObject({ name: 'Dice', icon: '🎲', entry: 'fs:/node_modules/wors-dice/index.html', npm: 'wors-dice@1.0.0' });
  // The GNU long name came through whole.
  expect(await fsText(`/fs/node_modules/canvas-confetti/dist/${'deep/'.repeat(22)}long.js`)).toBe('export default 1;\n');
  // The app's page got an import map for its dependency.
  expect(await fsText('/fs/node_modules/wors-dice/index.html')).toContain(`<script type="importmap">{"imports":{"canvas-confetti":"../../../node_modules/canvas-confetti"`);

  // The kernel route picks the ES module, not main.
  const resolved = await page.evaluate(async () => { const r = await fetch('/node_modules/canvas-confetti'); return [r.status, r.url, await r.text()]; });
  expect(resolved[0]).toBe(200);
  expect(resolved[1]).toMatch(/\/fs\/node_modules\/canvas-confetti\/dist\/confetti\.module\.mjs$/);
  expect(await page.evaluate(async () => (await import('/node_modules/canvas-confetti')).version)).toBe('1.9.4');

  await run('npm ls');
  await expect(out).toContainText('wors-dice@1.0.0  (app)');
  await expect(out).toContainText('canvas-confetti@1.9.4  (dependency)');

  // Exports conditions: import, not require; subpaths; 403 for unexported ones.
  await run('npm i esm-lib');
  await expect(out).toContainText("esm-lib@0.3.0 is a library: import it from '/node_modules/esm-lib'");
  expect(await page.evaluate(async () => (await import('/node_modules/esm-lib')).answer)).toBe(42);
  expect(await page.evaluate(async () => (await import('/node_modules/esm-lib/extra')).extra)).toBe(true);
  expect((await page.evaluate(() => fetch('/node_modules/esm-lib/lib.cjs').then((r) => r.status)))).toBe(403);
  expect((await page.evaluate(() => fetch('/node_modules/left-pad').then((r) => r.status)))).toBe(404);

  // Errors are status codes.
  await run('npm install no-such-package-anywhere');
  await expect(out).toContainText("npm: 404 Not Found: 'no-such-package-anywhere' is not in the npm registry");
  await run('npm install canvas-confetti@^7');
  await expect(out).toContainText("npm: 416 Range Not Satisfiable: no version of canvas-confetti satisfies '^7'");
  await run('npm install tampered');
  await expect(out).toContainText('npm: 422 Unprocessable Content: tampered@1.0.0: integrity check failed');
  expect(await fsText('/fs/node_modules/tampered/package.json')).toBe('404');
  await run('npm run build');
  await expect(out).toContainText('npm: 404 Not Found: npm run: no package.json here or above');

  // npx launches it; the app imports its dependency through the import map.
  await run('npx wors-dice');
  await expect(out).toContainText('Launched /apps/dice.wapp');
  const app = page.frameLocator('iframe[data-app="npm--wors-dice"]');
  await expect(app.getByRole('button', { name: 'Roll' })).toBeVisible();
  for (let i = 0; i < 60; i++) {
    await app.getByRole('button', { name: 'Roll' }).click();
    if (await app.locator('#face').getAttribute('data-value') === '6') break;
  }
  await expect(app.locator('body')).toHaveAttribute('data-confetti', '120');
  await expect(app.locator('#said')).toHaveText('A six! 200 OK.');
  await page.screenshot({ path: test.info().outputPath('npm-dice.png') });

  // Uninstalling the app takes its now-unneeded dependency with it.
  await run('npm uninstall wors-dice');
  await expect(out).toContainText('- canvas-confetti (nothing needs it now)');
  await expect(out).toContainText('removed 2 packages');
  expect(await fsText('/fs/apps/dice.wapp')).toBe('404');
  expect(await fsText('/fs/node_modules/esm-lib/package.json')).toContain('"esm-lib"');
  expect(errors).toEqual([]);
});

test('the App Store installs WOrS apps from npm', async ({ page, context }) => {
  await fakeRegistry(context);
  await bootToDesktop(page);
  await page.evaluate(() => fetch('/sys/proc', { method: 'POST', body: JSON.stringify({ name: 'App Store', entry: 'apps/store/index.html' }) }));
  const store = page.frameLocator('iframe[src*="apps/store/index.html"]');
  // The catalog renders once the store's script is running, so its buttons work.
  await expect(store.locator('#grid .card').first()).toBeVisible();
  await page.getByRole('dialog', { name: 'App Store' }).getByRole('button', { name: /^Maximize/ }).click();
  await store.getByRole('button', { name: 'Find apps' }).click();
  const card = store.locator('.npm-card[data-package="wors-dice"]');
  await expect(card).toContainText('wors-dice@1.0.0');
  await card.getByRole('button', { name: 'Install' }).click();
  await expect(store.locator('#status')).toContainText("Installed wors-dice@1.0.0 (2 packages). It's on your desktop.", { timeout: 20000 });
  await expect(card.getByRole('button', { name: 'Open' })).toBeVisible();
  await expect(page.locator('#wors-desktop')).toContainText('Dice');
  await page.screenshot({ path: test.info().outputPath('npm-store.png') });
});

test('npm finds and runs apps that never heard of WOrS, and imports CommonJS', async ({ page, context }) => {
  await fakeRegistry(context);
  await bootToDesktop(page);
  const npm = (fn, ...a) => page.evaluate(async ([fn, a]) => { const { npm } = await import('/os/sdk.js'); return npm[fn](...a); }, [fn, a]);

  // Discovery: of what the search finds, only the package with a built page is an app.
  const found = await npm('discover', 'page');
  expect(found.map((h) => [h.name, h.why, h.entry])).toEqual([['page-app', 'page', 'dist/index.html']]);

  // Installing it makes an app from dist/, with its root-relative paths pointed
  // back at the package, and skips the dependencies its build already bundles.
  const { packages, added } = await npm('install', ['page-app']);
  expect(packages[0].app).toBe('/apps/page-app.wapp');
  expect(added.map((a) => a.name)).toEqual(['page-app']);
  const wapp = await page.evaluate(() => fetch('/fs/apps/page-app.wapp').then((r) => r.json()));
  expect(wapp.entry).toBe('fs:/node_modules/page-app/dist/index.html');
  const html = await page.evaluate(() => fetch('/fs/node_modules/page-app/dist/index.html').then((r) => r.text()));
  expect(html).toContain("src='./assets/app.js'");
  expect(html).toContain("href='./assets/app.css'");
  // And it runs.
  const app = await context.newPage();
  await app.goto('/fs/node_modules/page-app/dist/index.html');
  await expect(app.locator('#out')).toHaveText('PAGE APP, bundled');
  await expect(app.locator('#out')).toHaveCSS('color', 'rgb(102, 51, 153)');

  // CommonJS: default and named exports, JSON, a stubbed built-in, process.env.
  await npm('install', ['cjs-lib']);
  const cjs = await page.evaluate(async () => { const m = await import('/node_modules/cjs-lib'); return [m.shout('x'), m.default.data.n, m.hasPath, m.env]; });
  expect(cjs).toEqual(['X!', 7, true, 'production']);

  // "#private" imports and peer dependencies.
  await npm('install', ['hash-lib', 'peer-lib']);
  const map = await npm('importMap');
  expect(map.scopes).toBeTruthy();
  await page.evaluate((m) => fetch('/fs/tmp/t.html', { method: 'PUT', body: `<!DOCTYPE html><script type="importmap">${JSON.stringify(m)}</script><script type="module">import { value } from 'hash-lib'; import { hi } from 'peer-lib'; document.title = value + ' / ' + hi;</script>` }), map);
  await app.goto('/fs/tmp/t.html');
  await expect(app).toHaveTitle('private import / PEER!');
  expect((await npm('ls')).map((p) => p.name).sort()).toEqual(['cjs-lib', 'hash-lib', 'page-app', 'peer-lib']);
});

test('npm works with WOrS hosted at a subpath', async ({ page, context }) => {
  await fakeRegistry(context);
  await bootToDesktop(page, `http://127.0.0.1:${PORT + 1}/wors/`);
  const { run, out } = await openTerminal(page);
  await run('npm install esm-lib');
  await expect(out).toContainText('added 1 package', { timeout: 20000 });
  expect(await page.evaluate(async () => (await import('/wors/node_modules/esm-lib')).answer)).toBe(42);
});

for (const [label, root] of [['at the root', `http://127.0.0.1:${PORT}/`], ['under a base path', `http://127.0.0.1:${PORT + 1}/wors/`]]) {
  test(`an app from npm runs on its own origin and can't read your files (${label})`, async ({ page, context }) => {
    await fakeRegistry(context);
    await bootToDesktop(page, root);
    const launch = (pkg) => page.evaluate(async ([root, pkg]) => {
      const W = await import(root + 'os/sdk.js');
      await W.fs.write('/home/user/private.txt', 'mine');
      const { packages } = await W.npm.install([pkg]);
      await W.launch(packages[0].app);
    }, [root, pkg]);

    await launch('@nosy/app');
    const nosy = page.frameLocator('iframe.wors-frame[data-app^="npm--nosy-app--"]').locator('#out');
    await expect(nosy).toContainText('theme', { timeout: 20000 });
    const out = JSON.parse(await nosy.textContent());
    expect(out).toMatchObject({ top: 'blocked', files: 403, write: 403, theme: 200 });
    expect(out.host).toBe(`${out.who}.app.localhost`);

    // Its dependencies still load, through the import map.
    await launch('wors-dice');
    const dice = page.frameLocator('iframe.wors-frame[data-app="npm--wors-dice"]');
    await expect(async () => {
      await dice.getByRole('button', { name: 'Roll' }).click();
      await expect(dice.locator('#face')).toHaveAttribute('data-value', /[1-6]/, { timeout: 500 });
    }).toPass({ timeout: 20000 });
  });
}
