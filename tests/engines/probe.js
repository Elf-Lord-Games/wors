// The engine probe: what the WOrS shell needs from a browser engine, checked
// one feature at a time. A classic script in plain ES2017, so it can report
// even from an engine that can't run WOrS. Results go to POST /__probe/report
// (tests/engines/serve.mjs); the page also shows them.
//
// Each check says how much WOrS needs it:
//   boot   WOrS doesn't reach the desktop without it
//   apps   the desktop starts, but some apps or features break
//   looks  only the look suffers (blur, tints)
//   unused WOrS doesn't use it; reported for comparison with other engines
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var RUN = params.get('run') || 'manual';
  var BOOT = params.get('boot') !== '0';
  var checks = [];
  var out = document.getElementById('results');

  function report(step, data) {
    var body = JSON.stringify({ run: RUN, step: step, page: location.pathname, t: Date.now(), data: data });
    return fetch('/__probe/report', { method: 'POST', body: body, headers: { 'Content-Type': 'application/json' }, keepalive: true })
      .catch(function () { try { navigator.sendBeacon('/__probe/report', body); } catch (e) { /* nothing left to try */ } });
  }
  window.addEventListener('error', function (e) { report('page-error', { message: String(e.message), at: (e.filename || '') + ':' + (e.lineno || 0) }); });

  function check(id, need, label, fn) { checks.push({ id: id, need: need, label: label, fn: fn }); }
  function timeout(ms, what) {
    return new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error(what + ': no answer in ' + ms + ' ms')); }, ms); });
  }
  function race(p, ms, what) { return Promise.race([p, timeout(ms, what)]); }
  function idbRoundTrip(idb, name) {
    return new Promise(function (resolve, reject) {
      var r = idb.open(name, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('s'); };
      r.onerror = function () { reject(r.error || new Error('open failed')); };
      r.onsuccess = function () {
        var db = r.result;
        var tx = db.transaction('s', 'readwrite');
        tx.objectStore('s').put({ bytes: new Uint8Array([1, 2, 3]), when: new Date(0) }, 'k');
        tx.onerror = function () { reject(tx.error || new Error('put failed')); };
        tx.oncomplete = function () {
          var get = db.transaction('s').objectStore('s').get('k');
          get.onsuccess = function () {
            var v = get.result;
            db.close();
            if (!v || !(v.bytes instanceof Uint8Array) || v.bytes[2] !== 3 || !(v.when instanceof Date)) reject(new Error('read back ' + JSON.stringify(v)));
            else resolve('put, get and structured clone of Uint8Array and Date');
          };
          get.onerror = function () { reject(get.error || new Error('get failed')); };
        };
      };
    });
  }

  // A 52-byte module: (func $add (param i32 i32) (result i32)) and an
  // exported memory of one page with no maximum. probe-sw.js has a copy.
  var WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 5, 3, 1, 0, 1,
    7, 13, 2, 3, 97, 100, 100, 0, 0, 3, 109, 101, 109, 2, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);

  /* ------------------------------------------------------------ scripts */

  check('modules', 'boot', 'ES module scripts (runtime/dist/browser.js is one)', function () {
    return race(new Promise(function (resolve, reject) {
      window.__probeModule = function (detail) { resolve(detail); };
      var s = document.createElement('script');
      s.type = 'module';
      s.src = 'probe-module.js';
      s.onerror = function () { reject(new Error('module script failed to load')); };
      document.head.appendChild(s);
    }), 10000, 'module script');
  });
  check('dynamic-import', 'apps', 'import() (apps load the SDK this way)', function () {
    return new Function('return import("./probe-module.js?dynamic")')().then(function (m) {
      if (m.answer !== 42) throw new Error('module evaluated, wrong export ' + m.answer);
      return 'import() of a module URL';
    });
  });
  check('es2022', 'boot', 'ES2022 syntax (the bundles target es2022)', function () {
    new Function('class A { #x = 1; static s = 2; get x() { return this.#x; } } return new A().x + A.s + (null ?? 0) + ([1].at(-1)) + (({a: 1})?.a)')();
    if (typeof BigInt !== 'function') throw new Error('no BigInt');
    return 'private fields, static fields, ??, ?., Array.at, BigInt';
  });

  /* ------------------------------------------------------ WebAssembly */

  check('wasm', 'boot', 'WebAssembly.instantiate from bytes (the QuickJS engine)', function () {
    if (typeof WebAssembly !== 'object') throw new Error('no WebAssembly object');
    return WebAssembly.instantiate(WASM).then(function (r) {
      if (r.instance.exports.add(40, 2) !== 42) throw new Error('add(40, 2) did not give 42');
      return 'compiled and called';
    });
  });
  check('wasm-grow', 'boot', 'WebAssembly memory growth to 256 MB (QuickJS may use 192 MB)', function () {
    return WebAssembly.instantiate(WASM).then(function (r) {
      var mem = r.instance.exports.mem;
      var pages = 1, step = 256; // 16 MB at a time
      try { while (pages < 4096) { mem.grow(step); pages += step; } } catch (e) {
        throw new Error('grow stopped at ' + (pages * 64 / 1024).toFixed(0) + ' MB: ' + e.message);
      }
      var view = new Uint8Array(mem.buffer);
      view[view.length - 1] = 7;
      if (view[view.length - 1] !== 7) throw new Error('last byte not writable');
      return 'grew to ' + (mem.buffer.byteLength / 1048576) + ' MB in 16 MB steps';
    });
  });
  check('coi', 'unused', 'Cross-origin isolation and SharedArrayBuffer', function () {
    var detail = 'crossOriginIsolated=' + (typeof crossOriginIsolated === 'undefined' ? 'undefined' : crossOriginIsolated) +
      ', SharedArrayBuffer ' + (typeof SharedArrayBuffer === 'function' ? 'defined' : 'not defined') +
      ' (WOrS sends no COOP/COEP headers and runs QuickJS single-threaded)';
    return { ok: typeof SharedArrayBuffer === 'function', detail: detail };
  });

  /* ----------------------------------------------------- service worker */

  check('sw', 'boot', 'Service worker: register, activate, claim, intercept fetch', function () {
    if (!('serviceWorker' in navigator)) throw new Error('navigator.serviceWorker is missing');
    var sw = navigator.serviceWorker;
    return race(sw.register('probe-sw.js', { scope: './' }).then(function () {
      if (sw.controller) return;
      return new Promise(function (resolve) { sw.addEventListener('controllerchange', resolve); });
    }).then(function () {
      return fetch('__sw/echo');
    }).then(function (r) { return r.text(); }).then(function (text) {
      if (text !== 'intercepted') throw new Error('fetch was not intercepted: got ' + JSON.stringify(text.slice(0, 60)));
      return 'registered, clients.claim() took this page, fetch answered by the worker';
    }), 20000, 'service worker');
  });
  check('sw-inside', 'boot', 'Inside the service worker: importScripts, WebAssembly, IndexedDB, fetch', function () {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) throw new Error('needs a controlling service worker');
    return race(fetch('__sw/selftest').then(function (r) { return r.json(); }).then(function (j) {
      var bad = Object.keys(j).filter(function (k) { return j[k] !== true; });
      if (bad.length) throw new Error(bad.map(function (k) { return k + ': ' + j[k]; }).join('; '));
      return Object.keys(j).join(', ');
    }), 20000, 'worker self-test');
  });
  check('sw-message', 'boot', 'Service worker to page messages (clients.matchAll, postMessage)', function () {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) throw new Error('needs a controlling service worker');
    return race(new Promise(function (resolve, reject) {
      navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.probe === 'pong') resolve('page heard the worker'); });
      fetch('__sw/ping').catch(reject);
    }), 10000, 'message from the worker');
  });
  check('sw-navigate', 'apps', 'Service worker answers an iframe navigation', function () {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) throw new Error('needs a controlling service worker');
    return race(new Promise(function (resolve) {
      var f = document.createElement('iframe');
      addEventListener('message', function on(e) { if (e.data === 'sw-page') { removeEventListener('message', on); f.remove(); resolve('the worker made the page'); } });
      f.src = '__sw/page';
      document.body.appendChild(f);
    }), 10000, 'iframe page from the worker');
  });

  /* ------------------------------------------------------------ storage */

  check('idb', 'boot', 'IndexedDB in the page', function () { return idbRoundTrip(indexedDB, 'wors-probe'); });
  check('web-storage', 'boot', 'localStorage and sessionStorage (sign-in token, session)', function () {
    localStorage.setItem('wors-probe-x', '1'); sessionStorage.setItem('wors-probe-x', '1');
    var ok = localStorage.getItem('wors-probe-x') === '1' && sessionStorage.getItem('wors-probe-x') === '1';
    localStorage.removeItem('wors-probe-x'); sessionStorage.removeItem('wors-probe-x');
    if (!ok) throw new Error('value did not read back');
    return 'set, get, remove';
  });
  check('storage-estimate', 'apps', 'navigator.storage.estimate() (disk usage in Settings)', function () {
    if (!navigator.storage || !navigator.storage.estimate) return { ok: false, detail: 'missing; Settings shows no quota' };
    return navigator.storage.estimate().then(function (e) { return 'quota ' + Math.round((e.quota || 0) / 1048576) + ' MB'; });
  });

  /* ------------------------------------------------- frames and messages */

  check('iframe', 'boot', 'Same-origin iframes: load, reach the document, postMessage both ways', function () {
    return race(new Promise(function (resolve, reject) {
      var f = document.createElement('iframe');
      f.src = 'probe-frame.html';
      addEventListener('message', function on(e) {
        if (e.data !== 'frame-pong') return;
        removeEventListener('message', on);
        try {
          var text = f.contentDocument.getElementById('t').textContent;
          f.remove();
          resolve('child said "' + text + '" and answered a message');
        } catch (err) { reject(err); }
      });
      f.onload = function () { f.contentWindow.postMessage('frame-ping', '*'); };
      document.body.appendChild(f);
    }), 10000, 'iframe');
  });
  check('inert', 'apps', 'The inert attribute (dialogs block the desktop)', function () {
    if (!('inert' in HTMLElement.prototype)) return { ok: false, detail: 'missing; modal dialogs do not block clicks behind them' };
    return 'HTMLElement.inert';
  });
  check('events', 'boot', 'Constructed KeyboardEvent and MouseEvent', function () {
    var got = null;
    var d = document.createElement('div');
    d.addEventListener('keydown', function (e) { got = e.code + (e.altKey ? '+alt' : ''); });
    d.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', altKey: true }));
    if (got !== 'KeyT+alt') throw new Error('listener saw ' + got);
    new MouseEvent('click');
    return 'dispatched with code and altKey';
  });

  /* -------------------------------------------------------- other APIs */

  check('fetch-body', 'boot', 'fetch with Uint8Array bodies, Request and Response', function () {
    var res = new Response(new Uint8Array([104, 105]));
    return res.text().then(function (t) {
      if (t !== 'hi') throw new Error('Response from bytes gave ' + t);
      new Request('/x', { method: 'PUT', body: new Uint8Array([1]) });
      return 'Response(Uint8Array), Request with PUT body';
    });
  });
  check('crypto', 'boot', 'crypto.getRandomValues', function () { crypto.getRandomValues(new Uint8Array(16)); return 'present'; });
  check('subtle', 'apps', 'crypto.subtle (npm integrity checks; WOrS falls back)', function () {
    if (!crypto.subtle) return { ok: false, detail: 'missing; WOrS hashes in JavaScript instead' };
    return crypto.subtle.digest('SHA-256', new Uint8Array([97])).then(function () { return 'SHA-256 digest'; });
  });
  check('compression', 'apps', 'CompressionStream and DecompressionStream (zip, npm tarballs)', function () {
    if (typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function') throw new Error('missing');
    var gz = new Blob([new Uint8Array([1, 2, 3])]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(gz.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then(function (b) {
      if (new Uint8Array(b)[2] !== 3) throw new Error('round trip lost bytes');
      return 'gzip round trip';
    });
  });
  check('domparser', 'apps', 'DOMParser (Writer, feeds)', function () {
    var doc = new DOMParser().parseFromString('<p id="a">x</p>', 'text/html');
    if (!doc.getElementById('a')) throw new Error('parsed document has no element');
    return 'text/html';
  });
  check('clipboard-events', 'apps', 'Copy and paste events with clipboardData (Sheets, Writer)', function () {
    if (typeof ClipboardEvent !== 'function') return { ok: false, detail: 'no ClipboardEvent' };
    return 'ClipboardEvent defined';
  });
  check('clipboard-api', 'unused', 'Async Clipboard API (navigator.clipboard)', function () {
    return { ok: !!navigator.clipboard, detail: navigator.clipboard ? 'present' : 'missing' };
  });
  check('notification-api', 'unused', 'Notification API (WOrS draws its own notifications)', function () {
    return { ok: typeof Notification === 'function', detail: typeof Notification === 'function' ? 'present' : 'missing' };
  });
  check('audio', 'apps', 'AudioContext (Clock alarms)', function () {
    var A = window.AudioContext || window.webkitAudioContext;
    return { ok: !!A, detail: A ? 'present' : 'missing; alarms are silent' };
  });

  /* ---------------------------------------------------------------- CSS */

  function supports(decl) { return typeof CSS !== 'undefined' && CSS.supports && CSS.supports(decl); }
  function computed(style, prop) {
    var d = document.createElement('div');
    d.setAttribute('style', style);
    document.body.appendChild(d);
    var v = getComputedStyle(d)[prop];
    d.remove();
    return v;
  }
  check('css-grid', 'boot', 'CSS grid (desktop icons, login, dialogs)', function () {
    var v = computed('display: grid; grid-template-columns: repeat(2, 10px); place-items: center', 'gridTemplateColumns');
    if (!supports('display: grid') || !/10px 10px/.test(v)) throw new Error('grid-template-columns computed to ' + JSON.stringify(v));
    return 'display: grid, repeat(), place-items';
  });
  check('css-vars', 'boot', 'CSS custom properties (the whole theme)', function () {
    var v = computed('--probe-w: 12px; width: var(--probe-w); position: absolute', 'width');
    if (v !== '12px') throw new Error('var() resolved to ' + JSON.stringify(v));
    return 'var() resolves';
  });
  check('css-color-mix', 'looks', 'color-mix() (translucent panels)', function () {
    if (!supports('color: color-mix(in srgb, red 50%, blue)')) return { ok: false, detail: 'unsupported; panels fall back to no background' };
    return 'color-mix(in srgb, …)';
  });
  check('css-backdrop', 'looks', 'backdrop-filter: blur() (taskbar, menus, lock screen)', function () {
    if (supports('backdrop-filter: blur(4px)')) return 'backdrop-filter';
    if (supports('-webkit-backdrop-filter: blur(4px)')) return { ok: false, detail: 'only -webkit-backdrop-filter, which WOrS does not write: no blur' };
    return { ok: false, detail: 'unsupported: no blur behind panels' };
  });
  check('css-inset', 'boot', 'inset, gap, position: fixed (windows, taskbar)', function () {
    var v = computed('position: fixed; inset: 3px', 'top');
    if (v !== '3px') throw new Error('inset computed top as ' + JSON.stringify(v));
    if (!supports('gap: 4px')) throw new Error('no gap');
    return 'inset and gap';
  });

  /* -------------------------------------------------------------- run */

  function show(c) {
    var li = document.createElement('li');
    li.className = c.ok === true ? 'pass' : 'fail';
    li.textContent = (c.ok ? 'PASS ' : 'FAIL ') + '[' + c.need + '] ' + c.label + ': ' + c.detail;
    out.appendChild(li);
  }
  async function runAll() {
    report('probe-start', { ua: navigator.userAgent });
    var results = [];
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i], r = { id: c.id, need: c.need, label: c.label };
      try {
        var v = await race(Promise.resolve().then(c.fn), 30000, c.id);
        if (v && typeof v === 'object' && 'ok' in v) { r.ok = v.ok; r.detail = v.detail; } else { r.ok = true; r.detail = String(v); }
      } catch (e) { r.ok = false; r.detail = (e && e.message) || String(e); }
      results.push(r); show(r);
    }
    await report('features', { ua: navigator.userAgent, results: results });
    if (!BOOT) return report('done', { ok: true, bootSkipped: true });
    // The probe's worker must not stay in charge of /tests/engines/ while
    // WOrS boots: unregister it, then hand over to the boot test (drive.js).
    try {
      var regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
      for (var j = 0; j < regs.length; j++) await regs[j].unregister();
    } catch (e) { /* the boot test reports what the worker does */ }
    // The probe server keeps the run's state from here on (see serve.mjs).
    await report('boot-start', { token: 'probe-' + RUN + '-' + Date.now().toString(36) });
    location.href = '/';
  }
  runAll().catch(function (e) { report('fail', { step: 'probe', error: String(e && e.message || e) }).then(function () { report('done', { ok: false }); }); });
})();
