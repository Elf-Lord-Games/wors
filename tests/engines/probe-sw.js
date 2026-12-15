// The probe's service worker: a classic worker, like sw.js, that answers
// /tests/engines/__sw/* and checks what the WOrS kernel does inside a worker.
importScripts('probe-sw-import.js');

var WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 5, 3, 1, 0, 1,
  7, 13, 2, 3, 97, 100, 100, 0, 0, 3, 109, 101, 109, 2, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);

self.addEventListener('install', function (e) { e.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var path = new URL(e.request.url).pathname;
  var m = path.match(/\/__sw\/([a-z]+)$/);
  if (!m) return;
  if (m[1] === 'echo') e.respondWith(new Response('intercepted', { headers: { 'Content-Type': 'text/plain' } }));
  else if (m[1] === 'selftest') e.respondWith(selftest().then(function (j) { return new Response(JSON.stringify(j), { headers: { 'Content-Type': 'application/json' } }); }));
  else if (m[1] === 'ping') e.respondWith(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    cs.forEach(function (c) { c.postMessage({ probe: 'pong' }); });
    return new Response(String(cs.length));
  }));
  else if (m[1] === 'page') e.respondWith(new Response('<!DOCTYPE html><script>parent.postMessage("sw-page", "*")</script>', { headers: { 'Content-Type': 'text/html' } }));
});

function attempt(fn) {
  return Promise.resolve().then(fn).then(function () { return true; }, function (e) { return String(e && e.message || e); });
}
function selftest() {
  var tests = {
    importScripts: function () { if (!self.probeImported) throw new Error('imported script did not run'); },
    webAssembly: function () {
      return WebAssembly.instantiate(WASM).then(function (r) {
        if (r.instance.exports.add(1, 2) !== 3) throw new Error('wrong sum');
        r.instance.exports.mem.grow(1024); // 64 MB, inside the worker
      });
    },
    indexedDB: function () {
      return new Promise(function (resolve, reject) {
        var r = indexedDB.open('wors-probe-sw', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('s'); };
        r.onerror = function () { reject(r.error); };
        r.onsuccess = function () {
          var tx = r.result.transaction('s', 'readwrite');
          tx.objectStore('s').put(new Uint8Array([9]), 'k');
          tx.oncomplete = function () { r.result.close(); resolve(); };
          tx.onerror = function () { reject(tx.error); };
        };
      });
    },
    fetchFromWorker: function () {
      return fetch('probe-frame.html', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); });
    },
    randomValues: function () { crypto.getRandomValues(new Uint8Array(8)); },
  };
  var names = Object.keys(tests), out = {};
  return Promise.all(names.map(function (n) { return attempt(tests[n]).then(function (v) { out[n] = v; }); })).then(function () { return out; });
}
