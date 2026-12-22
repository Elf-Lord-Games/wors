import { createVM } from './bridge.js';
import { seal, unseal } from './sealed.js';

const base = new URL('../../', import.meta.url).href;
const timers = new Set(), intervals = new Set();
const bindings = {
  __browser: window,
  __worsBase: base,
  __worsSdkURL: new URL('os/sdk.js', base).href,
  __publish: value => { window.wors = value; },
};
for (const name of [
  'document', 'navigator', 'location', 'history', 'screen', 'localStorage', 'sessionStorage',
  'performance', 'console', 'URL', 'URLSearchParams', 'Blob', 'File', 'FormData', 'Headers',
  'Request', 'Response', 'TextEncoder', 'TextDecoder', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent',
  'DOMParser', 'CompressionStream', 'DecompressionStream', 'ReadableStream', 'WritableStream',
  'AbortController', 'Image', 'FileReader', 'Intl', 'WebSocket',
]) if (name in window) bindings[name] = window[name];
for (const name of [
  'fetch', 'getComputedStyle', 'getSelection', 'alert', 'confirm', 'prompt', 'open',
  'addEventListener', 'removeEventListener', 'dispatchEvent', 'requestAnimationFrame',
  'cancelAnimationFrame', 'atob', 'btoa', 'matchMedia', 'postMessage',
]) bindings[name] = window[name].bind(window);
bindings.setTimeout = (fn, ms, ...args) => {
  if (typeof fn !== 'function') throw new TypeError('WOrS timers require a function');
  const id = setTimeout(() => { timers.delete(id); fn(...args); }, ms);
  timers.add(id); return id;
};
bindings.clearTimeout = id => { clearTimeout(id); timers.delete(id); };
bindings.setInterval = (fn, ms, ...args) => {
  if (typeof fn !== 'function') throw new TypeError('WOrS timers require a function');
  const id = setInterval(fn, ms, ...args); intervals.add(id); return id;
};
bindings.clearInterval = id => { clearInterval(id); intervals.delete(id); };
bindings.__random = n => crypto.getRandomValues(new Uint8Array(n));
// SubtleCrypto, for npm's integrity checks. Undefined outside a secure context.
if (crypto.subtle) bindings.__subtle = crypto.subtle;
if (crypto.subtle) Object.assign(bindings, { __seal: seal, __unseal: unseal }); // for kernels bundled in an app
bindings.console = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(level => [level,
  (...args) => console[level](...args.map(value => value?.stack || value))]));

try {
  const vm = await createVM(bindings);
  vm.evaluate(`
    for (const name of ['parent','top','innerWidth','innerHeight','devicePixelRatio','isSecureContext']) {
      Object.defineProperty(globalThis, name, { get: () => __browser[name] });
    }
    globalThis.crypto = {
      getRandomValues(array) { new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(__random(array.byteLength)); return array; },
      subtle: globalThis.__subtle,
    };
    globalThis.WORS_RUNTIME = Object.freeze({ engine: 'QuickJS', backend: 'WebAssembly' });
  `);
  window.__worsRuntime = Object.freeze({ engine: 'QuickJS', backend: 'WebAssembly' });
  for (const script of document.querySelectorAll('script[type="application/wors"]')) {
    const src = script.getAttribute('src') || script.dataset.bundle;
    const response = src ? await fetch(new URL(src, location.href)) : null;
    if (response && !response.ok) throw new Error(`Cannot load ${src}: HTTP ${response.status}`);
    vm.evaluate(response ? await response.text() : script.textContent, src || location.pathname);
  }
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
    vm.dispose();
  }, { once: true });
} catch (error) {
  console.error('WOrS runtime failed', error);
  const message = document.createElement('pre');
  message.className = 'wors-boot-error';
  message.textContent = `WOrS could not start its WebAssembly JavaScript engine.\n${error.message}`;
  document.body.append(message);
}
