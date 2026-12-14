// How much of npm works in WOrS? Boots a real WOrS in Edge/Chrome, runs
// `npm install` against the real registry for the most-downloaded packages,
// then imports each one in a page with an import map, and sorts the results.
//
//   node scripts/npm-survey.mjs [count=200] [out=npm-survey.json]
//   node scripts/npm-survey.mjs --apps <pkg>.. [out=npm-apps.json]
//
// --apps checks app packages instead: each must install as a .wapp, and its
// page must load from /node_modules with no uncaught errors and something on
// screen. That's the bar for os/npm.js KNOWN_APPS.
//
// Takes a while (every package is a real download). Needs Playwright's browser.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const APPS = process.argv[2] === '--apps' ? process.argv.slice(3).filter((a) => !a.endsWith('.json')) : null;
const COUNT = APPS ? APPS.length : Number(process.argv[2] || 200);
const OUT = process.argv.slice(2).find((a) => a.endsWith('.json')) || (APPS ? 'npm-apps.json' : 'npm-survey.json');
const PORT = Number(process.env.SURVEY_PORT || 8090);

// npm's search can't sort by downloads, but it reports them, so cast a wide
// net of generic words and keep the most downloaded.
const WORDS = ['javascript', 'typescript', 'browser', 'util', 'utility', 'string', 'array', 'object', 'date', 'time', 'math', 'number', 'color', 'css', 'dom', 'html',
  'parser', 'json', 'yaml', 'markdown', 'url', 'http', 'fetch', 'promise', 'async', 'event', 'stream', 'crypto', 'hash', 'uuid', 'id', 'validation', 'schema',
  'react', 'vue', 'svelte', 'ui', 'component', 'chart', 'animation', 'canvas', 'image', 'svg', 'audio', 'state', 'store', 'i18n', 'format', 'test', 'cli', 'node',
  'lodash', 'functional', 'immutable', 'compression', 'zip', 'regex', 'template', 'editor', 'syntax', 'highlight', 'graph', '3d', 'webgl', 'game', 'map', 'storage'];

async function popular(count) {
  try { const cached = JSON.parse(await (await import('node:fs/promises')).readFile(OUT.replace(/\.json$/, '-list.json'), 'utf8')); if (cached.length >= count) return cached.slice(0, count); } catch { /* none yet */ }
  const list = await search(count);
  await writeFile(OUT.replace(/\.json$/, '-list.json'), JSON.stringify(list));
  return list;
}
async function search(count) {
  const seen = new Map();
  for (const w of WORDS) {
    const r = await fetch(`https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(w)}&size=250`);
    if (!r.ok) continue;
    for (const o of (await r.json()).objects || []) {
      const n = o.package.name;
      if (n.startsWith('@types/')) continue; // types only: nothing to import
      const d = (o.downloads && o.downloads.weekly) || 0;
      if (!seen.has(n) || seen.get(n).weekly < d) seen.set(n, { name: n, weekly: d, version: o.package.version });
    }
  }
  return [...seen.values()].sort((a, b) => b.weekly - a.weekly).slice(0, count);
}

function classify(msg) {
  if (!msg) return 'other';
  if (/\b(require|module|exports) is not defined/.test(msg)) return 'commonjs';
  if (/Failed to resolve module specifier ["'](node:)?(fs|path|os|util|events|stream|crypto|http|https|url|buffer|child_process|net|tls|zlib|assert|tty|readline|worker_threads|module|process|v8|vm|dns|querystring|string_decoder|perf_hooks|async_hooks|constants)(\/[^"']*)?["']/.test(msg)) return 'node-builtins';
  if (/Failed to resolve module specifier/.test(msg)) return 'unresolved-bare-import';
  if (/\b(process|Buffer|global|__dirname|__filename|setImmediate) is not defined/.test(msg)) return 'node-globals';
  if (/MIME type|Failed to fetch dynamically imported module|404/.test(msg)) return 'missing-file';
  if (/does not provide an export named/.test(msg)) return 'commonjs';
  return 'other';
}

const server = spawn(process.execPath, ['scripts/serve.mjs'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
const base = `http://127.0.0.1:${PORT}`;
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const list = APPS ? APPS.map((name) => ({ name, weekly: 0 })) : await popular(COUNT);
  console.log(`Surveying ${list.length} packages (from ${list[0].name} at ${list[0].weekly}/week to ${list.at(-1).name} at ${list.at(-1).weekly}/week)`);
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  for (let i = 0; i < 50; i++) { try { await page.goto('/'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.locator('#wors-desktop').waitFor({ timeout: 60000 });
  const probe = await context.newPage();
  const results = [];
  for (const [i, p] of list.entries()) {
    const r = { name: p.name, weekly: p.weekly };
    // Clean slate per package, so one package's files can't rescue another.
    const installed = await page.evaluate(async (name) => {
      await fetch('/fs/node_modules/', { method: 'DELETE', headers: { Depth: 'infinity' } }).catch(() => {});
      await fetch('/fs/var/lib/npm/world.json', { method: 'DELETE' }).catch(() => {});
      const { npm } = await import('/os/sdk.js');
      const t = Date.now();
      try {
        const res = await Promise.race([npm.install([name]), new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('took over 90 s'), { status: 408 })), 90000))]);
        return { ok: true, ms: Date.now() - t, packages: res.added.length, app: res.packages[0].app, version: res.packages[0].version, map: await npm.importMap() };
      } catch (e) { return { ok: false, status: e.status || 0, error: String(e.message || e) }; }
    }, p.name).catch((e) => ({ ok: false, status: 0, error: String(e.message || e) }));
    if (!installed.ok) {
      Object.assign(r, { result: 'install-failed', status: installed.status, error: installed.error.slice(0, 300) });
    } else if (APPS) {
      Object.assign(r, { version: installed.version, packages: installed.packages, app: installed.app });
      if (!installed.app) { r.result = 'not-an-app'; results.push(r); console.log(`${String(i + 1).padStart(3)} not-an-app  ${p.name}`); continue; }
      const entry = (await page.evaluate((a) => fetch('/fs' + a).then((x) => x.json()), installed.app)).entry.replace(/^fs:/, '/fs');
      const errs = [];
      const onErr = (e) => errs.push(String(e.message || e));
      probe.on('pageerror', onErr);
      await probe.goto(entry).catch((e) => errs.push(String(e.message)));
      await probe.waitForTimeout(6000);
      const shown = await probe.evaluate(() => ({ text: document.body ? document.body.innerText.trim().length : 0, nodes: document.querySelectorAll('body *').length, canvas: !!document.querySelector('canvas') })).catch(() => ({ text: 0, nodes: 0 }));
      probe.off('pageerror', onErr);
      r.entry = entry;
      r.result = errs.length ? 'app-errors' : (shown.nodes > 3 || shown.canvas) ? 'app-works' : 'app-blank';
      if (errs.length) r.error = errs[0].slice(0, 300);
      await probe.screenshot({ path: `${OUT.replace(/\.json$/, '')}-${p.name.replace(/[^a-z0-9]+/gi, '-')}.png` }).catch(() => {});
    } else {
      Object.assign(r, { version: installed.version, packages: installed.packages, installMs: installed.ms, app: installed.app });
      const html = `<!DOCTYPE html><script type="importmap">${JSON.stringify(installed.map)}</script><script type="module">
        try { const m = await import(${JSON.stringify(p.name)}); const keys = Object.keys(m); document.title = JSON.stringify({ ok: true, exports: keys.length, default: 'default' in m }); }
        catch (e) { document.title = JSON.stringify({ ok: false, error: String(e && e.message || e) }); }
        </script>`;
      await page.evaluate((h) => fetch('/fs/tmp/npm-survey.html', { method: 'PUT', body: h }), html);
      const route = await page.evaluate(async (n) => { const x = await fetch('/node_modules/' + n); return { status: x.status, cjs: x.headers.get('X-WOrS-CommonJS'), body: x.status >= 400 ? await x.text() : '' }; }, p.name);
      if (route.cjs) r.commonjs = route.cjs;
      if (route.status === 404 && /only TypeScript types/.test(route.body)) { r.result = 'types-only'; results.push(r); console.log(`${String(i + 1).padStart(3)} types-only             ${p.name}`); continue; }
      const errs = [];
      const onErr = (e) => errs.push(String(e.message || e));
      probe.on('pageerror', onErr);
      await probe.goto('/fs/tmp/npm-survey.html');
      let out;
      try { await probe.waitForFunction(() => document.title.startsWith('{'), null, { timeout: 30000 }); out = JSON.parse(await probe.title()); }
      catch { out = { ok: false, error: errs[0] || 'import never finished (30 s)' }; }
      probe.off('pageerror', onErr);
      if (out.ok) r.result = 'works';
      else { r.result = classify(out.error); r.error = out.error.slice(0, 300); }
      if (out.ok) r.exports = out.exports;
    }
    results.push(r);
    console.log(`${String(i + 1).padStart(3)} ${r.result.padEnd(22)} ${p.name}${r.error ? '  ' + r.error.slice(0, 90) : ''}`);
  }
  const tally = {};
  for (const r of results) tally[r.result] = (tally[r.result] || 0) + 1;
  await writeFile(OUT, JSON.stringify({ date: new Date().toISOString(), count: results.length, tally, results }, null, 2));
  console.log('\n' + Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.padEnd(24)} ${v}  (${Math.round(100 * v / results.length)}%)`).join('\n'));
} finally {
  await browser.close();
  server.kill();
}
