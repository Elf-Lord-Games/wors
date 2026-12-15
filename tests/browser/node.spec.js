// `node <script>` and npm in a project: npm install into ./node_modules, and
// npm run. The registry is faked with real tarballs; esbuild-wasm (which the
// node runner needs) comes from this checkout's node_modules.
import { test, expect } from '@playwright/test';
import { gzipSync } from 'node:zlib';
import { readdir } from 'node:fs/promises';
import { openTerminal } from './terminal.js';

const ROOT = new URL('../../', import.meta.url);
const REGISTRY = 'https://registry.npmjs.org';

function tar(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), h = Buffer.alloc(512);
    const put = (s, at, len) => h.write(s, at, len, 'latin1');
    put(name, 0, 100); put('0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
    put(data.length.toString(8).padStart(11, '0') + '\0', 124, 12); put('14500000000\0', 136, 12);
    put('0', 156, 1); put('ustar\0', 257, 6); put('00', 263, 2);
    h.fill(' ', 148, 156);
    let sum = 0; for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const PACKAGES = {
  'shout': { version: '1.2.0', dependencies: { 'exclaim': '^2.0.0' }, optionalDependencies: { 'native-thing': '1.0.0' },
    files: { 'index.js': "import exclaim from 'exclaim';\nexport default (s) => exclaim(s.toUpperCase());\n" }, module: 'index.js' },
  'exclaim': { version: '2.1.0', files: { 'index.js': "export default (s) => s + '!';\n" }, module: 'index.js' },
  'dev-tool': { version: '0.1.0', files: { 'index.js': 'export const dev = true;\n' }, module: 'index.js' },
};

async function filesUnder(dir) {
  const out = [];
  for (const e of await readdir(new URL(dir, ROOT), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...await filesUnder(`${dir}${e.name}/`)); else out.push(dir + e.name);
  }
  return out;
}

test('npm install and npm run in a project, with node scripts', async ({ page, context }) => {
  test.setTimeout(120000);
  const headers = { 'Access-Control-Allow-Origin': '*' };
  const requested = [];
  await context.route(`${REGISTRY}/**`, (route) => {
    const url = route.request().url();
    requested.push(url);
    const tgz = /\/-\/(.+)-(\d+\.\d+\.\d+)\.tgz$/.exec(url);
    if (tgz) {
      const p = PACKAGES[tgz[1]];
      const { files, ...meta } = p;
      return route.fulfill({ headers, contentType: 'application/octet-stream', body: tar({ 'package/package.json': JSON.stringify({ name: tgz[1], ...meta }), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`package/${k}`, v])) }) });
    }
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    const p = PACKAGES[name];
    if (!p) return route.fulfill({ status: 404, headers, contentType: 'application/json', body: '{"error":"Not found"}' });
    const { files, ...meta } = p;
    return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ name, 'dist-tags': { latest: p.version },
      versions: { [p.version]: { name, ...meta, dist: { tarball: `${REGISTRY}/${name}/-/${name}-${p.version}.tgz` } } } }) });
  });
  await context.route('**/__seed/**', (route) => route.fulfill({ path: new URL(decodeURIComponent(new URL(route.request().url()).pathname.replace(/^.*?\/__seed\//, '')), ROOT).pathname.replace(/^\/([A-Za-z]:)/, '$1') }));

  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible();
  // esbuild-wasm, as `npm install esbuild-wasm` would put it, in /node_modules.
  await page.evaluate(async (files) => {
    for (const f of files) {
      const body = await (await fetch(`/__seed/${f}`)).blob();
      await fetch(`/fs/${f}`, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
    }
  }, await filesUnder('node_modules/esbuild-wasm/'));
  await page.evaluate(async (files) => {
    for (const [f, body] of Object.entries(files)) await fetch(`/fs/home/user/proj/${f}`, { method: 'PUT', body, headers: { 'X-WOrS-Parents': '1' } });
  }, {
    'package.json': JSON.stringify({ name: 'proj', version: '1.0.0', dependencies: { shout: '^1.0.0' }, devDependencies: { 'dev-tool': '0.1.0' },
      scripts: { hello: 'node scripts/hello.mjs', twice: 'node scripts/hello.mjs one && node scripts/hello.mjs two', fail: 'node scripts/fail.mjs', piped: 'node scripts/hello.mjs | wc' } }),
    'scripts/hello.mjs': `
      import shout from 'shout';
      import { readFile, writeFile, mkdir } from 'node:fs/promises';
      import { existsSync } from 'node:fs';
      import path from 'node:path';
      import { createHash } from 'node:crypto';
      import { fileURLToPath } from 'node:url';
      import { dev } from 'dev-tool';
      const here = path.dirname(fileURLToPath(import.meta.url));
      const data = await readFile(path.join(here, '../data.txt'), 'utf8');
      await mkdir('out/deep', { recursive: true });
      await writeFile('out/deep/result.txt', shout(data.trim()) + ' ' + process.argv.slice(2).join(','));
      console.log(shout('hello from node in wors'), process.cwd(), here, existsSync('out/deep/result.txt'), dev);
      console.log(createHash('sha256').update('abc').digest('hex'));
    `,
    'scripts/fail.mjs': "console.error('about to fail'); process.exitCode = 3;",
    'data.txt': 'quiet words\n',
  });

  const terminal = await openTerminal(page);
  const input = terminal.getByRole('textbox', { name: 'Command', exact: true });
  const term = terminal.locator('#term');
  const run = async (line) => {
    const before = await term.locator('.term-line').count();
    await input.fill(line); await input.press('Enter');
    await expect(input).toBeVisible({ timeout: 60000 });
    return (await term.locator('.term-line').allTextContents()).slice(before + 1).join('\n');
  };
  await run('http off');
  expect(await run('npm install')).toContain('npm install with no package, and no package.json here or above');
  await run('cd proj/scripts');
  let out = await run('npm install');
  expect(out).toMatch(/\+ shout@1\.2\.0[\s\S]*\+ exclaim@2\.1\.0[\s\S]*\+ dev-tool@0\.1\.0[\s\S]*added 3 packages to \/home\/user\/proj\/node_modules/);
  expect(requested.some((u) => u.includes('native-thing'))).toBe(false); // optional: skipped
  expect(await page.evaluate(async () => (await fetch('/fs/node_modules/shout')).status)).toBe(404); // not global
  expect(await run('npm install')).toContain('up to date');

  out = await run('npm run');
  expect(out).toContain('  hello\n    node scripts/hello.mjs');
  out = await run('npm run hello -- a b');
  expect(out).toBe('> proj@1.0.0 hello\n> node scripts/hello.mjs\nHELLO FROM NODE IN WORS! /home/user/proj /home/user/proj/scripts true true\nba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  expect(await page.evaluate(async () => (await fetch('/fs/home/user/proj/out/deep/result.txt')).text())).toBe('QUIET WORDS! a,b');
  out = await run('npm run twice');
  expect(await page.evaluate(async () => (await fetch('/fs/home/user/proj/out/deep/result.txt')).text())).toBe('QUIET WORDS! two');
  out = await run('npm run fail');
  expect(out).toContain('about to fail\nnode: exited with status 3\nnpm: 500 Internal Server Error: "node scripts/fail.mjs" exited with status 3');
  expect(await run('npm run piped')).toContain('501 Not Implemented');
  expect(await run('npm run nope')).toContain('404 Not Found: Missing script: "nope"');
  // node directly, from another folder.
  await run('cd /home/user');
  out = await run('node proj/scripts/hello.mjs direct');
  expect(out).toContain('HELLO FROM NODE IN WORS! /home/user /home/user/proj/scripts true true');
  expect(await run('node -e 1')).toContain('501 Not Implemented');
  await run('echo "import cp from \'node:child_process\'; cp.exec(\'ls\')" > cp.mjs');
  expect(await run('node cp.mjs')).toContain('node:child_process is not available in WOrS');
});
