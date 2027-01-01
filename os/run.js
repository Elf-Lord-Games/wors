/*
 * Run a program in a Web Worker: a WASI program (os/wasi/worker.js) or a Node
 * script (os/node/worker.js).
 *
 * This side runs in the app, inside QuickJS. The program itself never does:
 * it runs on the browser's own engines in the worker, and only its output
 * (text, or a Blob if `binary`) comes back across. Aborting the signal terminates the worker, which
 * stops even a program stuck in a loop.
 */
import { base, prefix } from './sdk.js';

/** True if `bytes` (at least 4 of them) start a WebAssembly module: "\0asm". */
export const isWasm = (bytes) => bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;

const STATUS = { 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 415: 'Unsupported Media Type', 424: 'Failed Dependency', 501: 'Not Implemented' };

/** Start `script` (a path under the OS, e.g. 'os/wasi/worker.js'), send it `job`, stream its output. Resolves to its exit message. */
export function runWorker(script, job, { signal, stdout = () => {}, stderr = () => {} } = {}) {
  const Worker = globalThis.Worker || globalThis.__browser?.Worker;
  if (!Worker) throw Object.assign(new Error('this browser has no Web Workers'), { status: 501, statusText: 'Not Implemented' });
  const worker = new Worker(new URL(script, base).href, { type: 'module' });
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const stop = () => { worker.terminate(); reject(Object.assign(new Error('interrupted'), { interrupted: true })); };
    if (signal) { if (signal.aborted) return stop(); signal.addEventListener('abort', stop); }
    worker.onmessage = (event) => {
      const m = event.data;
      if (m.type === 'stdout') stdout(m.blob || m.text);
      else if (m.type === 'stderr') stderr(m.text);
      else if (m.type === 'exit') resolve({ ...m, exitCode: m.code, ms: performance.now() - t0 });
      else if (m.type === 'error') reject(Object.assign(new Error(m.message), m.status ? { status: m.status, statusText: STATUS[m.status] || '' } : {}));
    };
    worker.onerror = (event) => reject(new Error(`${script} failed: ${event.message || 'it did not start'}`));
    worker.postMessage({ prefix, ...job });
  }).finally(() => worker.terminate());
}

/** A WASI program: { path, argv, cwd, stdin, env, binary } -> { exitCode, unsupported, ms }. */
export function runWASI({ path, argv, env = {}, cwd = '/home/user', home = '/home/user', stdin = '', binary = false, ...io }) {
  return runWorker('os/wasi/worker.js', {
    path, argv, cwd, home, stdin, binary,
    env: { HOME: home, USER: 'user', PWD: cwd, PATH: '/bin:/usr/bin', LANG: 'C.UTF-8', TERM: 'dumb', ...env },
  }, io);
}

/** A Node script, with esbuild-wasm: { script, args, cwd } -> { exitCode, ms }. */
export function runNode({ script, args = [], cwd = '/home/user', env = {}, ...io }) {
  return runWorker('os/node/worker.js', { script, args, cwd, env }, io);
}
