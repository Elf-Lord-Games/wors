/*
 * WOrS Unchained: the background half.
 *
 * Every WOrS process is an iframe, and most big websites send X-Frame-Options
 * or CSP frame-ancestors so they can't be shown in one. This extension removes
 * those headers, but only for frames inside a tab whose top page is WOrS. A
 * site that frames WOrS doesn't count, and neither does any other tab.
 *
 * It also lets the WOrS Browser save downloads into the WOrS filesystem, and
 * tells it when a page fails to load so it can show the right status code.
 */

const RULE_ID = 1;
const FETCH_CHUNK = 4 * 1024 * 1024;

/** Is this URL a WOrS? Keep in step with the bridge.js matches in manifest.json. */
function isWors(u) {
  try {
    const x = new URL(u);
    if (x.origin === 'https://elf-lord-games.github.io') return x.pathname === '/wors' || x.pathname.startsWith('/wors/');
    return x.protocol === 'http:' && (x.hostname === 'localhost' || x.hostname === '127.0.0.1');
  } catch { return false; }
}

/* ------------------------------------------------- which tabs are WOrS */

/* The set of WOrS tabs lives in the rule itself (session rules survive the
   service worker going to sleep), so there's one source of truth. */
async function worsTabs() {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  const r = rules.find((x) => x.id === RULE_ID);
  return new Set((r && r.condition.tabIds) || []);
}

async function writeTabs(set) {
  const addRules = set.size ? [{
    id: RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        // DNR can't edit a header, only drop it, so the whole CSP goes. Only
        // for frames inside WOrS, where the alternative is no page at all.
        { header: 'content-security-policy', operation: 'remove' },
      ],
    },
    condition: { resourceTypes: ['sub_frame'], tabIds: [...set] },
  }] : [];
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE_ID], addRules });
}

let queue = Promise.resolve();
const serially = (fn) => (queue = queue.then(fn, fn));

const addTab = (tabId) => serially(async () => {
  const s = await worsTabs();
  if (!s.has(tabId)) { s.add(tabId); await writeTabs(s); }
});
const dropTab = (tabId) => serially(async () => {
  const s = await worsTabs();
  if (s.delete(tabId)) await writeTabs(s);
  await forgetFrames((f) => f.tabId === tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => { dropTab(tabId); });
chrome.webNavigation.onCommitted.addListener((d) => {
  // The tab went somewhere that isn't WOrS: it gets its headers back.
  if (d.frameId === 0 && !isWors(d.url)) dropTab(d.tabId);
});

/* ------------------------------------------- frames the Browser adopted */

/* Pages framed by the WOrS Browser, so a download can be traced back to the
   Browser it came from. Kept in session storage: the worker sleeps a lot. */
async function frames() { return (await chrome.storage.session.get('frames')).frames || {}; }
async function forgetFrames(test) {
  const all = await frames();
  for (const [k, f] of Object.entries(all)) if (test(f)) delete all[k];
  await chrome.storage.session.set({ frames: all });
}
async function rememberFrame(sender, url) {
  const all = await frames();
  all[`${sender.tab.id}:${sender.frameId}`] = { tabId: sender.tab.id, frameId: sender.frameId, url, t: Date.now() };
  await chrome.storage.session.set({ frames: all });
}

/* -------------------------------------------------------------- messages */

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    const tab = sender.tab;
    if (!tab || !m) return { ok: false };
    if (m.type === 'register') {
      // A WOrS frame says hello. Only believe it if the tab's top page is WOrS.
      if (!isWors(sender.url)) return { ok: false };
      const top = await chrome.tabs.get(tab.id).catch(() => null);
      const topUrl = (top && (top.url || top.pendingUrl)) || (sender.frameId === 0 ? sender.url : '');
      if (!isWors(topUrl)) return { ok: false, why: 'WOrS is framed by something else' };
      await addTab(tab.id);
      return { ok: true };
    }
    if (m.type === 'adopt' || m.type === 'page') {
      // A framed page in a WOrS tab: remember it for downloads.
      if (!(await worsTabs()).has(tab.id)) return { ok: false };
      if (typeof m.url === 'string') await rememberFrame(sender, m.url);
      return { ok: true };
    }
    return { ok: false };
  })().then(reply, (e) => reply({ ok: false, error: String(e) }));
  return true;
});

/* ------------------------------------------------------------- downloads */

const jobs = new Map();
let jobSeq = 0;

/** Which Browser-framed page started this download, if any. */
async function frameFor(item) {
  const all = Object.values(await frames());
  if (!all.length) return null;
  const tabs = await worsTabs();
  const live = all.filter((f) => tabs.has(f.tabId)).sort((a, b) => b.t - a.t);
  const ref = item.referrer || '';
  let f = live.find((x) => x.url === ref);
  if (!f && ref) {
    let origin = '';
    try { origin = new URL(ref).origin; } catch { /* no referrer */ }
    f = live.find((x) => { try { return new URL(x.url).origin === origin; } catch { return false; } });
  }
  if (!f) {
    // No referrer to go on (referrer policies). If the focused tab is WOrS,
    // it's the page the user touched last.
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active && tabs.has(active.id)) f = live.find((x) => x.tabId === active.id);
  }
  return f || null;
}

chrome.downloads.onCreated.addListener(async (item) => {
  if (item.byExtensionId || !/^(https?|data):/i.test(item.finalUrl || item.url)) return;
  const f = await frameFor(item);
  if (!f) return;
  // It came from inside WOrS, so it belongs in the WOrS filesystem, not on the
  // host's disk. Cancel the real download and hand the Browser a ticket for it.
  await chrome.downloads.cancel(item.id).catch(() => {});
  chrome.downloads.erase({ id: item.id }).catch(() => {});
  const jobId = `dl-${Date.now().toString(36)}-${++jobSeq}`;
  const url = item.finalUrl || item.url;
  jobs.set(jobId, { url, credentials: 'include', made: Date.now() });
  setTimeout(() => jobs.delete(jobId), 5 * 60 * 1000);
  const name = (item.filename || '').split(/[\\/]/).pop();
  chrome.tabs.sendMessage(f.tabId, { type: 'download', jobId, url, filename: name, mime: item.mime || '', size: item.totalBytes || 0 }, { frameId: f.frameId })
    .catch(() => { jobs.delete(jobId); chrome.downloads.download({ url }).catch(() => {}); });
});

function filenameFrom(res, url) {
  const cd = res.headers.get('content-disposition') || '';
  let m = cd.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
  if (m) { try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ } }
  m = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (m) return m[1].trim();
  try {
    const p = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (p) return decodeURIComponent(p);
  } catch { /* fall through */ }
  return '';
}

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/* The Browser pulls bytes over a port, in base64 chunks (extension messages are
   JSON, so that's the only way bytes travel). Fetches by URL go without
   cookies: any app running inside WOrS can ask for one, and it shouldn't get
   to read your mail. Downloads you clicked keep your cookies. */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'wors-fetch') return;
  port.onMessage.addListener(async (m) => {
    const s = port.sender || {};
    if (!s.tab || !isWors(s.url) || !(await worsTabs()).has(s.tab.id)) {
      port.postMessage({ error: true, status: 403, statusText: 'Forbidden (not a WOrS tab)' });
      return;
    }
    let url = m.url;
    let credentials = 'omit';
    if (m.jobId) {
      const job = jobs.get(m.jobId);
      if (!job) { port.postMessage({ error: true, status: 410, statusText: 'Gone (that download ticket expired)' }); return; }
      jobs.delete(m.jobId);
      ({ url, credentials } = job);
    }
    if (typeof url !== 'string' || !/^(https?|data):/i.test(url)) {
      port.postMessage({ error: true, status: 400, statusText: 'Bad Request (http, https or data URLs only)' });
      return;
    }
    let res;
    try {
      res = await fetch(url, { credentials, redirect: 'follow', cache: 'no-store' });
    } catch (e) {
      port.postMessage({ error: true, status: 502, statusText: `Bad Gateway (${e.message})` });
      return;
    }
    port.postMessage({
      head: {
        status: res.status, statusText: res.statusText, url: res.url,
        type: (res.headers.get('content-type') || '').split(';')[0].trim(),
        filename: filenameFrom(res, res.url || url),
        size: +(res.headers.get('content-length') || 0),
      },
    });
    try {
      const reader = res.body.getReader();
      let buf = new Uint8Array(FETCH_CHUNK);
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let off = 0;
        while (off < value.length) {
          const take = Math.min(value.length - off, FETCH_CHUNK - n);
          buf.set(value.subarray(off, off + take), n);
          n += take; off += take;
          if (n === FETCH_CHUNK) { port.postMessage({ chunk: b64(buf) }); buf = new Uint8Array(FETCH_CHUNK); n = 0; }
        }
      }
      if (n) port.postMessage({ chunk: b64(buf.subarray(0, n)) });
      port.postMessage({ done: true });
    } catch (e) {
      try { port.postMessage({ error: true, status: 502, statusText: `Bad Gateway (${e.message})` }); } catch { /* port closed */ }
    }
  });
});

/* ---------------------------------------------------------- load errors */

chrome.webNavigation.onErrorOccurred.addListener(async (d) => {
  if (d.frameId === 0 || /ABORTED/i.test(d.error || '')) return;
  if (!(await worsTabs()).has(d.tabId)) return;
  const opts = typeof d.parentFrameId === 'number' && d.parentFrameId >= 0 ? { frameId: d.parentFrameId } : undefined;
  chrome.tabs.sendMessage(d.tabId, { type: 'nav-error', url: d.url, error: d.error }, opts).catch(() => {});
});
