// The boot test, driven from inside the page so it runs in engines that have
// no WebDriver. tests/engines/serve.mjs adds this script to WOrS's own
// index.html and os/oauth.html while a run is on (WOrS itself is not
// changed), with the run's state in window.__worsProbe.
//
//   boot:     sign in, desktop, open Terminal, echo a token into a file, reload
//   reload:   desktop again without signing in, cat the file in a new Terminal
//   restart:  the runner kills the engine and starts it again on the same
//             profile (a reboot, as far as the browser can tell): cat again
//
// Every step is reported to POST /__probe/report, so a run that hangs still
// says how far it got; a heartbeat every 5 s says what the screen shows.
(function () {
  'use strict';
  if (window.top !== window) return;
  var run = window.__worsProbe;
  if (!run) return;
  var current = 'start';
  var FILE = '/home/user/probe.txt';

  function report(step, data) {
    var body = JSON.stringify({ run: run.id, step: step, phase: run.phase, page: location.pathname, t: Date.now(), data: data || {} });
    return fetch('/__probe/report', { method: 'POST', body: body, headers: { 'Content-Type': 'application/json' }, keepalive: true })
      .catch(function () { try { navigator.sendBeacon('/__probe/report', body); } catch (e) { /* nothing left */ } });
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function visible(el) { return !!el && el.getClientRects().length > 0; }
  function text(el) { return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function snapshot() {
    var lines = Array.prototype.slice.call(document.querySelectorAll('.wors-boot-line')).slice(-4).map(text);
    return {
      url: location.pathname + location.search.replace(/code=[^&]+/, 'code=…'),
      bootLines: lines,
      bootError: text($('.wors-boot-error')) || undefined,
      login: !!$('.wors-login'),
      desktop: visible($('#wors-desktop')),
      locked: !!$('.wors-lock'),
      terminals: document.querySelectorAll('iframe[src*="apps/terminal/index.html"]').length,
      runtime: window.__worsRuntime || null,
      controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
    };
  }
  function bootError() { var e = $('.wors-boot-error'); return e ? text(e) : null; }

  async function waitFor(label, fn, ms) {
    current = label;
    var until = Date.now() + ms;
    for (;;) {
      var err = bootError();
      if (err) throw new Error('WOrS showed a boot error: ' + err);
      var v;
      try { v = await fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() > until) throw new Error(label + ': not after ' + Math.round(ms / 1000) + ' s');
      await sleep(250);
    }
  }

  var errors = 0;
  function forward(kind, message) { if (errors++ < 20) report(kind, { message: String(message).slice(0, 500) }); }
  window.addEventListener('error', function (e) { forward('page-error', e.message + ' at ' + (e.filename || '') + ':' + (e.lineno || 0)); });
  window.addEventListener('unhandledrejection', function (e) { forward('page-error', 'unhandled rejection: ' + (e.reason && e.reason.stack || e.reason)); });
  var consoleError = console.error;
  console.error = function () {
    forward('console-error', Array.prototype.map.call(arguments, function (a) { return a && a.stack || String(a); }).join(' '));
    return consoleError.apply(console, arguments);
  };

  function terminalFrames() { return document.querySelectorAll('iframe[src*="apps/terminal/index.html"]'); }
  async function openTerminal() {
    var before = terminalFrames().length;
    var frame = await waitFor('a Terminal window opens (Alt+T)', async function () {
      if (terminalFrames().length > before) return terminalFrames()[terminalFrames().length - 1];
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', altKey: true, bubbles: true }));
      await sleep(1500);
      return terminalFrames().length > before ? terminalFrames()[terminalFrames().length - 1] : null;
    }, 45000);
    await waitFor('the Terminal shows its prompt', function () {
      var doc = frame.contentDocument;
      return doc && $('input[aria-label="Command"]', doc) && text($('#term', doc)).length > 0;
    }, 45000);
    return frame;
  }
  function type(frame, line) {
    var doc = frame.contentDocument, win = frame.contentWindow;
    var input = $('input[aria-label="Command"]', doc);
    input.focus();
    input.value = line;
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  }
  function termText(frame) { return text($('#term', frame.contentDocument)); }

  async function main() {
    if (/\/os\/oauth\.html$/.test(location.pathname)) {
      await report('oauth', snapshot());
      var allow = await waitFor('the Allow button is enabled', function () { var b = document.getElementById('allow'); return b && !b.disabled && b; }, 30000);
      allow.click();
      return;
    }
    var phase = run.phase;
    await report('page', snapshot());
    var beat = setInterval(function () { report('heartbeat', { waiting: current, screen: snapshot() }); }, 5000);
    // A key press skips the boot animation, as a person would.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
    var where = await waitFor('the sign-in screen or the desktop', function () {
      if (visible($('#wors-desktop'))) return 'desktop';
      if ($('.wors-login-button')) return 'login';
      if ($('.wors-lock-unlock')) return 'locked';
      return null;
    }, 120000);
    if (where === 'locked') throw new Error('WOrS came up locked');
    if (where === 'login') {
      if (phase !== 'boot') throw new Error('asked to sign in again after the ' + phase + ': the sign-in did not persist');
      await report('login', snapshot());
      $('.wors-login-button').click();
      clearInterval(beat);
      return;
    }
    await report(phase === 'boot' ? 'desktop' : phase === 'reload' ? 'reloaded' : 'restarted', snapshot());
    var term = await openTerminal();
    await report('terminal', { phase: phase });
    if (phase === 'boot') {
      type(term, 'echo ' + run.token + ' > ' + FILE);
      await waitFor('the file holds the token (GET /fs' + FILE + ')', async function () {
        var r = await fetch('/fs' + FILE, { cache: 'no-store' });
        return r.ok && (await r.text()).trim() === run.token;
      }, 30000);
      await report('wrote', {});
      clearInterval(beat);
      location.reload();
      return;
    }
    type(term, 'cat ' + FILE);
    try {
      await waitFor('cat prints the token', function () { return termText(term).indexOf(run.token) >= 0; }, 30000);
    } catch (e) {
      // Say what was there instead: the Terminal's last lines, and what the kernel serves.
      var r = await fetch('/fs' + FILE, { cache: 'no-store' }).catch(function () { return null; });
      var body = r ? r.status + ' ' + (await r.text()).replace(/\s+/g, ' ').slice(0, 120) : 'fetch failed';
      throw new Error(e.message + '. The Terminal ends "' + termText(term).slice(-160) + '"; GET /fs' + FILE + ' gives ' + body);
    }
    clearInterval(beat);
    if (phase === 'reload') {
      await report('readback', {});
      await report('await-restart', {});
    } else {
      await report('restart-readback', {});
      await report('done', { ok: true });
    }
  }

  function start() {
    main().catch(function (e) {
      report('fail', { step: current, error: String(e && e.message || e), screen: snapshot() }).then(function () { report('done', { ok: false }); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
