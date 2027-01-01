/*
 * The WASI runner's process: a Web Worker running one WebAssembly program on
 * the browser's own WebAssembly engine (the JIT, not QuickJS), at near-native
 * speed, off the page's thread, so Ctrl+C can stop it even mid-loop.
 *
 * Its filesystem is the kernel's: every WASI file call becomes an fs syscall,
 * which is an HTTP request (synchronous XMLHttpRequest is allowed in workers,
 * and WASI's calls are synchronous). The page started it with:
 *   { prefix, path, argv, env, cwd, home, stdin, binary }   (stdin: text or a Blob)
 * and gets back { type: 'stdout' | 'stderr', text }, then { type: 'exit', code, unsupported }
 * or { type: 'error', message, status }. With `binary`, stdout comes at the end instead, as { type: 'stdout', blob }.
 */
import { WASI } from './wasi.js';
import { httpFS } from '../sysfs.js';

onmessage = async ({ data: job }) => {
  // Every write goes to the page as it happens (UTF-8 decoded here, so the page gets text).
  // Batching would be cheaper, but a worker busy in WebAssembly runs no timers, so a
  // batch written just before a long computation would sit there until it ended.
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const out = (type) => (bytes) => { const text = decoders[type].decode(bytes, { stream: true }); if (text) postMessage({ type, text }); };
  const raw = []; // stdout, when it's going to a file or another program
  const flush = () => { if (job.binary) postMessage({ type: 'stdout', blob: new Blob(raw.splice(0)) }); for (const type of ['stdout', 'stderr']) { const text = decoders[type].decode(); if (text) postMessage({ type, text }); } };
  try {
    const fs = httpFS(job.prefix);
    let module;
    try { module = await WebAssembly.compile(fs.read(job.path)); } catch (e) {
      throw Object.assign(new Error(e.status ? e.message : `not a WebAssembly program: ${e.message}`), { status: e.status || 415 });
    }
    const wasi = new WASI({
      args: job.argv, env: job.env, fs, stdin: job.stdin instanceof Blob ? new Uint8Array(await job.stdin.arrayBuffer()) : job.stdin || '',
      preopens: { '.': job.cwd, [job.home]: job.home },
      stdout: job.binary ? (bytes) => raw.push(bytes) : out('stdout'), stderr: out('stderr'),
    });
    const instance = await WebAssembly.instantiate(module, wasi.importsFor(module));
    let code;
    try { code = wasi.start(instance); } catch (e) {
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      out('stderr')(new TextEncoder().encode(`wasm trap: ${e.message}\n`));
      code = 134;
    }
    flush();
    postMessage({ type: 'exit', code, unsupported: [...wasi.unsupported] });
  } catch (e) {
    flush();
    postMessage({ type: 'error', message: e.message || String(e), status: e.status || 0 });
  }
};
