// @slow: WOrS builds itself. A copy of this repository goes into the WOrS
// filesystem, `npm run build` runs in Terminal (scripts/build.mjs, with
// esbuild-wasm, in the node runner), and every file it makes must be
// byte-identical to the build Node made of the same source (npm run build,
// which CI runs before the browser tests).
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { openTerminal } from './terminal.js';

const ROOT = new URL('../../', import.meta.url);
const SRC = '/home/user/src/wors';
// Packages the build imports, and esbuild-wasm to build with. (npm install would
// fetch these and @playwright/test from the registry; the test takes them from disk.)
const PACKAGES = ['esbuild-wasm', 'quickjs-emscripten-core', '@jitl/quickjs-ffi-types', '@jitl/quickjs-singlefile-browser-release-sync'];

async function filesUnder(dir) {
  const out = [];
  for (const e of await readdir(new URL(dir, ROOT), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...await filesUnder(`${dir}${e.name}/`)); else out.push(dir + e.name);
  }
  return out;
}

test('npm run build in WOrS makes the same bundles as Node @slow', async ({ page, context }) => {
  test.setTimeout(10 * 60 * 1000);
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  // What the build writes. It starts without them, so they must all be made.
  const generated = new Set([...tracked.filter((f) => f.startsWith('runtime/dist/') || /^examples\/arm\/(dynamic-hello|pie-hello|thumb-pie)\.elf$|^examples\/arm\/.*\.so$/.test(f)), 'sw.js', 'runtime/THIRD_PARTY_NOTICES.md']);
  const pages = (await readFile(new URL('scripts/build.mjs', ROOT), 'utf8')).match(/const pages = .*/)[0];
  const seed = [...tracked.filter((f) => !generated.has(f) && !f.startsWith('desktop/') && !f.startsWith('boot/')),
    ...(await Promise.all(PACKAGES.map((p) => filesUnder(`node_modules/${p}/`)))).flat()];
  await context.route('**/__seed/**', (route) => route.fulfill({ path: new URL(decodeURIComponent(new URL(route.request().url()).pathname.replace(/^.*?\/__seed\//, '')), ROOT).pathname.replace(/^\/([A-Za-z]:)/, '$1') }));

  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible();
  // As if `gh repo clone` had made it: .git/wors.json with every file's git blob SHA.
  const files = {};
  for (const f of tracked.filter((f) => !f.startsWith('desktop/') && !f.startsWith('boot/'))) {
    const bytes = await readFile(new URL(f, ROOT));
    files[f] = { sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), mode: '100644' };
  }
  const meta = { repo: 'Elf-Lord-Games/wors', base: 'main', commit: '0'.repeat(40), tree: '0'.repeat(40), pushRepo: null, branch: null, pr: null, files };
  await page.evaluate(async ({ files, src, meta }) => {
    await fetch(`/fs${src}/.git/wors.json`, { method: 'PUT', body: JSON.stringify(meta), headers: { 'X-WOrS-Parents': '1' } });
    const queue = [...files];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let f; (f = queue.shift());) {
        const body = await (await fetch(`/__seed/${f.split('/').map(encodeURIComponent).join('/')}`)).blob();
        const r = await fetch(`/fs${src}/${f.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
        if (!r.ok) throw new Error(`seed ${f}: ${r.status}`);
      }
    }));
  }, { files: seed, src: SRC, meta });

  const terminal = await openTerminal(page);
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  const term = terminal.locator('#term');
  await input.fill('http off'); await input.press('Enter');
  await input.fill(`cd ${SRC}`); await input.press('Enter');
  const t0 = Date.now();
  await input.fill('npm run build'); await input.press('Enter');
  await expect(term).toContainText('> node scripts/build.mjs', { timeout: 30000 });
  await expect(input).toBeVisible({ timeout: 8 * 60 * 1000 });
  const seconds = (Date.now() - t0) / 1000;
  const text = await term.textContent();
  test.info().annotations.push({ type: 'self-build', description: `npm run build in WOrS took ${seconds.toFixed(1)} s` });
  console.log(`npm run build in WOrS: ${seconds.toFixed(1)} s`);
  expect(text).not.toMatch(/exited with status|Error|Not Implemented/);

  const outputs = [...generated, ...JSON.parse(`[${pages.replace(/^const pages = \[|\];$/g, '').replace(/\.\.\.\[(.*?)\]\.map\(name => `apps\/\$\{name\}\/index\.html`\)/, (_, names) => names.split(',').map((n) => `"apps/${n.trim().slice(1, -1)}/index.html"`).join(',')).replaceAll("'", '"')}]`)];
  expect(outputs.length).toBeGreaterThan(40);
  const built = await page.evaluate(async ({ files, src }) => Object.fromEntries(await Promise.all(files.map(async (f) => {
    const r = await fetch(`/fs${src}/${f}`);
    return [f, r.ok ? [...new Uint8Array(await r.arrayBuffer())] : null];
  }))), { files: outputs, src: SRC });
  const different = [];
  for (const f of outputs) {
    const expected = await readFile(new URL(f, ROOT));
    if (!built[f]) different.push(`${f}: not made`);
    else if (!expected.equals(Buffer.from(built[f]))) different.push(`${f}: differs (${built[f].length} bytes, Node made ${expected.length})`);
  }
  expect(different).toEqual([]);

  // The loop: edit, build, boot the copy's bundles. The dev machine runs what WOrS just built.
  await page.evaluate(async (src) => {
    const wm = await (await fetch(`/fs${src}/os/wm.js`)).text();
    await fetch(`/fs${src}/os/wm.js`, { method: 'PUT', body: wm.replace("'Trash (a folder: /home/user/.Trash)'", "'Trash, built in WOrS'") });
  }, SRC);
  await input.fill('npm run build'); await input.press('Enter');
  await expect(input).toBeVisible({ timeout: 8 * 60 * 1000 });
  expect(await page.evaluate(async (src) => (await fetch(`/fs${src}/runtime/dist/index-0.js`)).text(), SRC)).toContain('Trash, built in WOrS');
  // What `gh pr create` would send: the edit and the bundle rebuilt from it, not node_modules/.
  const before = await term.locator('.term-line').count();
  await input.fill('gh status'); await input.press('Enter');
  // gh status hashes every file in the clone before it prints anything: give a slow CI runner time.
  await expect(term).toContainText('M  runtime/dist/index-0.js', { timeout: 60000 });
  await expect(input).toBeVisible({ timeout: 60000 });
  expect((await term.locator('.term-line').allTextContents()).slice(before + 2).filter((l) => /^\s+[MAD]  /.test(l))).toEqual(['  M  os/wm.js', '  M  runtime/dist/index-0.js']);
  await input.fill('hack --bundles'); await input.press('Enter');
  await expect(term).toContainText("as dev machine 'wors'", { timeout: 60000 });
  const dev = page.frameLocator('iframe[src*="hack/wors/"]');
  // The session is shared with the host, so the dev machine goes straight to its desktop.
  await expect(dev.getByRole('listitem', { name: 'Trash, built in WOrS' })).toBeVisible({ timeout: 30000 });
});
