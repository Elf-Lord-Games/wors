import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const bin = new URL('../bin/wors.js', import.meta.url);

test('npx wors serves WOrS and the host API', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [bin.pathname.replace(/^\/(\w:)/, '$1'), '--no-open', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('is up')) resolve(); });
    child.on('exit', (code) => reject(new Error(`wors exited ${code}`)));
  });
  const base = `http://127.0.0.1:${port}/`;
  assert.match(await (await fetch(base)).text(), /WOrS/);
  assert.equal((await fetch(base + 'sw.js')).status, 200);
  assert.equal((await fetch(base + 'nope.js')).status, 404);
  const info = await (await fetch(base + '_host/info', { headers: { 'X-WOrS-Host': '1' } })).json();
  assert.equal(info.kind, 'npx');
  assert.equal(info.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
  assert.equal((await fetch(base + '_host/update', { method: 'POST', headers: { 'X-WOrS-Host': '1' } })).status, 404);
});

test('package exports wors/sdk with types, and ships what the pages need', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.private, undefined);
  assert.deepEqual(pkg.exports['./sdk'], { types: './os/sdk.d.ts', default: './os/sdk.js' });
  assert.equal(pkg.bin.wors, 'bin/wors.js');
  for (const f of ['index.html', 'sw.js', 'os/', 'apps/', 'runtime/dist/', 'desktop/server.js', 'desktop/package.json']) assert.ok(pkg.files.includes(f), f);
  assert.deepEqual(pkg.dependencies, undefined, 'runtime/dist bundles everything: no install-time dependencies');
});
