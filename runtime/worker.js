import { createVM } from './bridge.js';
import { seal, unseal } from './sealed.js';

// Event listeners must be installed synchronously, before QuickJS finishes
// compiling. A suspended worker starts a new VM before serving its first call.
let dispatch;
const bindings = {};
for (const name of ['registration', 'clients', 'location', 'navigator', 'indexedDB', 'IDBKeyRange',
  'performance', 'console', 'URL', 'URLSearchParams', 'Blob', 'File', 'Headers', 'Request', 'Response',
  'TextEncoder', 'TextDecoder']) if (name in self) bindings[name] = self[name];
bindings.fetch = self.fetch.bind(self);
bindings.addEventListener = (type, listener) => { if (type === 'fetch') dispatch = listener; };
bindings.__random = n => crypto.getRandomValues(new Uint8Array(n));
bindings.__seal = seal;
bindings.__unseal = unseal;
bindings.console = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(level => [level,
  (...args) => console[level](...args.map(value => value?.stack || value))]));
const ready = (async () => {
  const vm = await createVM(bindings);
  vm.evaluate(`globalThis.crypto = { getRandomValues(array) {
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(__random(array.byteLength)); return array;
  } };`);
  const response = await fetch(new URL('runtime/dist/kernel.js', self.registration.scope));
  if (!response.ok) throw new Error(`Cannot load WOrS kernel: HTTP ${response.status}`);
  vm.evaluate(await response.text(), 'wors:kernel');
  if (!dispatch) throw new Error('QuickJS kernel did not install a request handler');
  return vm;
})();
self.addEventListener('install', event => event.waitUntil(ready.then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(ready.then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  event.respondWith(ready.then(() => {
    let result;
    dispatch({ request: event.request, respondWith(value) { result = value; } });
    return result === undefined ? fetch(event.request) : result;
  }));
});
