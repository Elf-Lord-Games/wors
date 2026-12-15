/*
 * `node <script>` for WOrS: a Web Worker that runs a Node build script.
 *
 * WOrS has no Node, but a build script mostly wants files, paths, hashes and
 * esbuild. So: esbuild-wasm (esbuild's official WebAssembly build, from the
 * project's node_modules, installed by WOrS's own npm) is started here with
 * the WOrS filesystem as its fs. It bundles the script, mapping Node's built-in
 * modules to os/node/builtins.js and `import 'esbuild'` to itself. Then the
 * bundle runs, here, in the browser's own JavaScript engine.
 *
 * The page sends { prefix, cwd, script, args, env } and gets back
 * { type: 'stdout' | 'stderr', text } and { type: 'exit', code } or
 * { type: 'error', message, status }.
 */
import { httpFS, asyncFS } from '../sysfs.js';
import { makeGoFS } from './gofs.js';
import { makePath, makeURL, makeCrypto, makeFS, Buffer, EventEmitter } from './builtins.js';

const td = new TextDecoder();
const send = (type, text) => { if (text) postMessage({ type, text }); };
const NODE_ONLY = new Set(['assert', 'child_process', 'cluster', 'dgram', 'dns', 'http', 'http2', 'https', 'inspector', 'module', 'net', 'perf_hooks', 'readline', 'repl', 'stream', 'tls', 'tty', 'v8', 'vm', 'worker_threads', 'zlib']);
class Exit { constructor(code) { this.code = code; } }

/** Where `import 'esbuild-wasm'` finds it from `dir`: node_modules folders up to /. */
function findPackage(sync, dir, name) {
  for (let d = dir; ; d = d.slice(0, d.lastIndexOf('/')) || '/') {
    const at = `${d === '/' ? '' : d}/node_modules/${name}`;
    if (sync.stat(`${at}/package.json`)) return at;
    if (d === '/') return null;
  }
}

onmessage = async ({ data: job }) => {
  const sync = httpFS(job.prefix), afs = asyncFS(job.prefix);
  let cwd = job.cwd;
  const path = makePath(() => cwd), url = makeURL(path);
  const fs = makeFS({ sync, async: afs, path, url });
  let finished = false;
  const finish = (code) => { if (!finished) { finished = true; postMessage({ type: 'exit', code }); } };

  const stream = (type) => ({ write: (chunk) => { send(type, typeof chunk === 'string' ? chunk : td.decode(chunk)); return true; }, isTTY: false, columns: 80 });
  const process = Object.assign(new EventEmitter(), {
    argv: ['node', path.resolve(job.script), ...job.args], argv0: 'node', execArgv: [], execPath: '/usr/bin/node',
    env: { HOME: '/home/user', USER: 'user', PATH: '/bin:/usr/bin', PWD: cwd, ...job.env },
    platform: 'linux', arch: 'wasm32', version: 'v22.0.0', versions: { node: '22.0.0', wors: '1' }, release: { name: 'node' },
    pid: 42, ppid: 1, title: 'node', exitCode: undefined,
    cwd: () => cwd,
    chdir: (d) => { const to = path.resolve(d); if (sync.stat(to)?.type !== 'dir') throw Object.assign(new Error(`ENOENT: no such directory, chdir '${to}'`), { code: 'ENOENT' }); cwd = to; },
    exit: (code = process.exitCode ?? 0) => { throw new Exit(code); },
    stdout: stream('stdout'), stderr: stream('stderr'), stdin: { isTTY: false, on() {} },
    nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
    hrtime: Object.assign((prev) => { const ns = BigInt(Math.round(performance.now() * 1e6)); const t = [Number(ns / 1000000000n), Number(ns % 1000000000n)]; return prev ? [t[0] - prev[0], t[1] - prev[1]] : t; }, { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }),
    uptime: () => performance.now() / 1000, memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }),
    emitWarning: (w) => send('stderr', `(node) Warning: ${w}\n`),
    // For Go's runtime (esbuild-wasm), which asks these.
    getuid: () => 1000, getgid: () => 1000, geteuid: () => 1000, getegid: () => 1000, getgroups: () => [1000], umask: () => 0o22,
  });

  const fail = (e) => {
    if (e instanceof Exit) return finish(e.code);
    send('stderr', `${e && e.stack && !e.status ? e.stack : e && e.message ? e.message : e}\n`);
    finish(1);
  };
  self.addEventListener('unhandledrejection', (event) => { event.preventDefault(); fail(event.reason); });
  self.addEventListener('error', (event) => { event.preventDefault(); fail(event.error || event.message); });

  try {
    // Node's globals.
    for (const level of ['log', 'info', 'debug']) console[level] = (...a) => send('stdout', format(a) + '\n');
    for (const level of ['warn', 'error', 'trace']) console[level] = (...a) => send('stderr', format(a) + '\n');
    Object.assign(globalThis, { process, Buffer, global: globalThis });
    globalThis.fs = makeGoFS(afs, () => cwd, { write: (fd, bytes) => send(fd === 2 ? 'stderr' : 'stdout', td.decode(bytes)) });

    const script = path.resolve(job.script);
    if (!sync.stat(script)) throw Object.assign(new Error(`Cannot find module '${script}'`), { status: 404 });
    const dir = findPackage(sync, path.dirname(script), 'esbuild-wasm');
    if (!dir) throw Object.assign(new Error('node in WOrS needs esbuild-wasm to load scripts: npm install esbuild-wasm (or npm install, in a project that has it)'), { status: 424 });
    const prefixURL = new URL(job.prefix, location.href).href;
    const esbuild = await import(`${prefixURL}fs${encodeURI(dir)}/esm/browser.js`);
    await esbuild.initialize({ wasmURL: `${prefixURL}fs${encodeURI(dir)}/esbuild.wasm`, worker: false });

    // `import 'esbuild'` in the script: this esbuild, with Node's defaults
    // (relative to the working directory, and written to disk unless write: false).
    const api = {
      ...esbuild,
      async build(options) {
        const write = options.write !== false;
        const result = await esbuild.build({ ...options, absWorkingDir: options.absWorkingDir || cwd, write: false });
        if (write) {
          for (const file of result.outputFiles) await afs.write(file.path, file.contents, { parents: true });
          delete result.outputFiles;
        }
        return result;
      },
      context: () => { throw Object.assign(new Error('esbuild.context (watch and serve) is not available in WOrS'), { status: 501 }); },
    };
    api.default = api;
    const modules = {
      fs, 'fs/promises': fs.promises, path, 'path/posix': path, url, crypto: makeCrypto(), process, buffer: { Buffer },
      events: Object.assign(EventEmitter, { EventEmitter, default: EventEmitter }),
      os: { EOL: '\n', platform: () => 'linux', type: () => 'Linux', arch: () => 'wasm32', release: () => 'wors', hostname: () => 'wors',
        homedir: () => '/home/user', tmpdir: () => '/tmp', cpus: () => [{ model: 'WebAssembly', speed: 0 }], totalmem: () => 0, freemem: () => 0, endianness: () => 'LE' },
      util: { format: (...a) => format(a), inspect: (v) => format([v]), promisify: (fn) => (...a) => new Promise((ok, no) => fn(...a, (e, v) => (e ? no(e) : ok(v)))),
        TextEncoder, TextDecoder, isDeepStrictEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b), types: { isPromise: (p) => p instanceof Promise } },
      timers: { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate: (fn, ...a) => setTimeout(fn, 0, ...a) },
      'timers/promises': { setTimeout: (ms, v) => new Promise((ok) => setTimeout(() => ok(v), ms)) },
      esbuild: api,
    };
    globalThis.__worsNode = modules;
    const exportsOf = (m) => Object.keys(m).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default');
    const plugin = {
      name: 'wors-node',
      setup(build) {
        build.onResolve({ filter: /^(node:)?[a-z_/]+$/ }, (args) => {
          const name = args.path.replace(/^node:/, '');
          if (name in modules) return { path: name, namespace: 'wors-node' };
          if (args.path.startsWith('node:') || NODE_ONLY.has(name)) return { path: name, namespace: 'wors-missing' };
          return undefined;
        });
        build.onLoad({ filter: /.*/, namespace: 'wors-node' }, (args) => ({
          contents: `const m = globalThis.__worsNode[${JSON.stringify(args.path)}];\nexport default m;\nexport const { ${exportsOf(modules[args.path]).join(', ')} } = m;\n`,
          loader: 'js',
        }));
        build.onLoad({ filter: /.*/, namespace: 'wors-missing' }, (args) => ({
          contents: `throw Object.assign(new Error("node:${args.path} is not available in WOrS (no processes, sockets or threads here)"), { status: 501 });`, loader: 'js',
        }));
        // import.meta.url is each file's own file: URL, as under Node.
        build.onLoad({ filter: /\.(m?js|cjs)$/ }, async (args) => {
          const source = td.decode(await afs.read(args.path));
          if (!source.includes('import.meta')) return undefined;
          const { code } = await esbuild.transform(source, { loader: 'js', format: 'esm', sourcefile: args.path, define: { 'import.meta.url': JSON.stringify(url.pathToFileURL(args.path).href) } });
          return { contents: code, loader: 'js' };
        });
      },
    };
    const bundle = await esbuild.build({ entryPoints: [script], bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'],
      conditions: ['node', 'import', 'default'], write: false, absWorkingDir: cwd, plugins: [plugin], logLevel: 'silent', target: 'es2022' });
    const blob = URL.createObjectURL(new Blob([bundle.outputFiles[0].text], { type: 'text/javascript' }));
    await import(blob);
    finish(process.exitCode ?? 0);
  } catch (e) {
    if (e && e.errors && e.errors.length) send('stderr', e.errors.map((m) => `${m.location ? `${m.location.file}:${m.location.line}:${m.location.column}: ` : ''}error: ${m.text}`).join('\n') + '\n');
    fail(e && e.errors ? new Exit(1) : e);
  }
};

function format(args) {
  return args.map((a) => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.stack || a.message;
    try { return typeof a === 'object' && a !== null ? JSON.stringify(a, null, 2) : String(a); } catch { return String(a); }
  }).join(' ');
}
