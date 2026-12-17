import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildARMDemos } from './build-arm-demos.mjs';

const root = process.cwd();
await buildARMDemos();
const out = path.join(root, 'runtime/dist');
await mkdir(out, { recursive: true });
await build({ entryPoints: ['runtime/browser.js'], bundle: true, format: 'esm', platform: 'browser', target: 'es2022', outfile: `${out}/browser.js` });
await build({ entryPoints: ['runtime/worker.js'], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', outfile: `${out}/worker.js` });

// `import('./chat.js')` in a page: code most people never need, so it gets a bundle of its own
// (runtime/dist/os-chat.js) that's fetched the first time the import runs. QuickJS can't import
// modules, so the import becomes a module that fetches the bundle and evaluates it.
const define = { 'import.meta.url': 'globalThis.__worsSdkURL' };
const lazyBundles = new Set();
const lazy = {
  name: 'lazy',
  setup(b) {
    b.onResolve({ filter: /^\./ }, (args) => (args.kind === 'dynamic-import'
      ? { path: path.relative(root, path.resolve(args.resolveDir, args.path)).replaceAll('\\', '/'), namespace: 'lazy' } : undefined));
    b.onLoad({ filter: /.*/, namespace: 'lazy' }, (args) => {
      lazyBundles.add(args.path);
      const url = JSON.stringify(`runtime/dist/${lazyName(args.path)}`);
      // import() waits for anything with a then(), so this hands over the bundle's own exports.
      // It runs on every import(), which is how a failed download gets another try.
      return { contents: `let loading;
        async function load() {
          const response = await fetch(new URL(${url}, globalThis.__worsBase));
          if (!response.ok) throw new Error('Cannot load ' + ${url} + ': HTTP ' + response.status);
          return (0, eval)(await response.text());
        }
        export function then(resolve, reject) {
          loading ||= load().catch((e) => { loading = null; throw e; });
          loading.then(resolve, reject);
        }` };
    });
  },
};
const lazyName = (file) => file.replace(/\.js$/, '').replaceAll('/', '-') + '.js';

const pages = ['index.html', ...['terminal','files','browser','settings','notepad','code','photos','media','taskmgr','store','assistant','calendar','clock','weather','contacts','chat','writer','sheets','slides'].map(name => `apps/${name}/index.html`), 'os/oauth.html', 'os/home.html', 'os/blocked.html'];
for (const page of pages) {
  let html = await readFile(page, 'utf8');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  let index = 0;
  for (const match of scripts) {
    if (/runtime\/dist\/browser\.js/.test(match[1])) continue;
    const src = match[1].match(/src="([^"]+)"/);
    const output = page.replace(/\/index\.html$|\.html$/, '').replaceAll('/', '-') + `-${index++}.js`;
    const original = match[1].match(/data-source="([^"]+)"/);
    // Source stays in the HTML for inline scripts, so builds remain repeatable.
    const source = original ? original[1] : src?.[1];
    const input = source ? { entryPoints: [path.join(path.dirname(page), source)] }
      : { stdin: { contents: match[2], resolveDir: path.resolve(path.dirname(page)), sourcefile: page + '.js' } };
    const bundled = await build({ ...input, bundle: true, format: 'esm', target: 'es2022', write: false, define, plugins: [lazy] });
    await writeFile(`${out}/${output}`, `(async () => {\n${bundled.outputFiles[0].text}\n})().catch(error => console.error('WOrS application failed', error));\n`);
    const relative = path.relative(path.dirname(page), `runtime/dist/${output}`).replaceAll('\\', '/');
    const tag = source ? `<script type="application/wors" src="${relative}" data-source="${source}"></script>`
      : `<script type="application/wors" data-bundle="${relative}">${match[2]}</script>`;
    html = html.replace(match[0], tag);
  }
  if (scripts.some(m => !/runtime\/dist\/browser\.js/.test(m[1])) && !html.includes('runtime/dist/browser.js')) {
    const relative = path.relative(path.dirname(page), 'runtime/dist/browser.js').replaceAll('\\', '/');
    html = html.replace('</body>', `  <script type="module" src="${relative}"></script>\n</body>`);
  }
  await writeFile(page, html);
}
for (const file of lazyBundles) { // one of these can add more
  const bundled = await build({ entryPoints: [file], bundle: true, format: 'iife', globalName: '__lazy', target: 'es2022', write: false, define, plugins: [lazy] });
  await writeFile(`${out}/${lazyName(file)}`, `(() => {\n${bundled.outputFiles[0].text}\nreturn __lazy;\n})()\n`);
}
await build({ entryPoints: ['os/kernel.js'], bundle: true, format: 'iife', target: 'es2022', outfile: `${out}/kernel.js` });
const kernelHash = createHash('sha256').update(await readFile(`${out}/kernel.js`)).digest('hex');
await writeFile('sw.js', `// Browser host for the QuickJS/WASM kernel. Generated assets are local.\n// Kernel SHA-256: ${kernelHash}\nimportScripts("runtime/dist/worker.js");\n`);
await build({ entryPoints: ['examples/calculator/app.js'], bundle: true, format: 'iife', target: 'es2022', outfile: `${out}/calculator.js` });
const notices = [
  ['quickjs-emscripten-core', 'node_modules/quickjs-emscripten-core/LICENSE'],
  ['QuickJS WebAssembly', 'node_modules/@jitl/quickjs-singlefile-browser-release-sync/LICENSE'],
  ['gba.js ARM7TDMI interpreter', 'vendor/gbajs/COPYING'],
  ['nostr-tools and the cryptography it uses', 'os/chat/vendor/LICENSES.md'],
];
await writeFile('runtime/THIRD_PARTY_NOTICES.md', (await Promise.all(notices.map(async ([name, file]) => `## ${name}\n\n${await readFile(file, 'utf8')}`))).join('\n\n'));
