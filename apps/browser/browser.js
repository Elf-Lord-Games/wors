/*
 * The WOrS Browser: a web browser that is a web app running in a web OS
 * running in a web browser. Pages are iframes, so sites that forbid being
 * framed can't load here; for those we say so rather than show a blank page.
 */

import W, { base, fs } from '../../os/sdk.js';

W.applyTheme('browser');
const $ = (id) => document.getElementById(id);
const HOME = base + 'os/home.html';
const stack = [];
let pos = -1;
let searchTemplate = 'https://search.marginalia.nu/search?query=%s';

/* Sites that send X-Frame-Options / frame-ancestors and so can't be embedded.
   Checked by hand; the web changes, so this is a best effort. */
const BLOCKED = [
  'google.com', 'google.co.uk', 'bing.com', 'duckduckgo.com', 'mojeek.com', 'yahoo.com', 'youtube.com', 'music.youtube.com',
  'github.com', 'gitlab.com', 'reddit.com', 'x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'linkedin.com',
  'tiktok.com', 'threads.net', 'stackoverflow.com', 'stackexchange.com', 'superuser.com', 'serverfault.com',
  'amazon.com', 'netflix.com', 'discord.com', 'twitch.tv', 'spotify.com', 'chatgpt.com', 'openai.com', 'claude.ai',
  'wolframalpha.com', 'neal.fun', 'vscode.dev', 'stackblitz.com', 'codepen.io', 'monkeytype.com', 'hackmd.io',
  'element.io', 'telegram.org', 'shadertoy.com', 'regex101.com', 'bandlab.com', 'tinkercad.com', 'onshape.com',
  'openstreetmap.org', 'play2048.co', 'kleki.com', 'windy.com', 'medium.com', 'notion.so', 'figma.com',
  'news.ycombinator.com', 'apple.com', 'microsoft.com', 'live.com', 'office.com', 'paypal.com', 'ebay.com', 'cnn.com', 'nytimes.com',
];

const BOOKMARKS = [
  ['🏠 Home', HOME],
  ['📚 Wikipedia', 'https://en.wikipedia.org/wiki/Special:Random'],
  ['🔎 Marginalia', 'https://search.marginalia.nu/'],
  ['🦞 Lobsters', 'https://lobste.rs/'],
  ['📻 NPR (text)', 'https://text.npr.org/'],
  ['📖 Gutenberg', 'https://www.gutenberg.org/'],
  ['🏛️ Archive.org', 'https://archive.org/'],
  ['🌍 Radio Garden', 'https://radio.garden/'],
  ['🗺️ Map', 'https://www.openstreetmap.org/export/embed.html?bbox=-180,-70,180,80&layer=mapnik'],
  ['🛍️ App Store', 'wors:store'],
];

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const isBlocked = (u) => {
  const h = host(u);
  if (!h) return false;
  if (/(^|\.)google\.[a-z.]+$/.test(h)) return true;
  return BLOCKED.some((d) => h === d || h.endsWith('.' + d));
};

/** Turn things that can't be embedded into equivalents that can. */
function rewrite(u) {
  let url;
  try { url = new URL(u); } catch { return u; }
  const h = url.hostname.replace(/^(www|m)\./, '');
  if (h === 'youtube.com' && url.pathname === '/watch' && url.searchParams.get('v')) return `https://www.youtube-nocookie.com/embed/${url.searchParams.get('v')}`;
  if (h === 'youtu.be' && url.pathname.length > 1) return `https://www.youtube-nocookie.com/embed${url.pathname}`;
  if (h === 'youtube.com' && url.pathname.startsWith('/shorts/')) return `https://www.youtube-nocookie.com/embed/${url.pathname.split('/')[2]}`;
  if (/^google\.[a-z.]+$/.test(h) && url.pathname === '/search' && url.searchParams.get('q')) return searchUrl(url.searchParams.get('q'));
  if (h === 'duckduckgo.com' && url.searchParams.get('q')) return searchUrl(url.searchParams.get('q'));
  if (h === 'en.m.wikipedia.org') return u.replace('en.m.wikipedia.org', 'en.wikipedia.org');
  return u;
}

const searchUrl = (q) => searchTemplate.replace('%s', encodeURIComponent(q));

function normalize(u) {
  u = u.trim();
  if (!u) return HOME;
  if (u === 'wors:store') return u;
  if (u.startsWith('/')) return W.fs.url(u);
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(u) || /^localhost(:\d+)?(\/|$)/.test(u)) return (u.startsWith('localhost') ? 'http://' : 'https://') + u;
  return searchUrl(u);
}

function show(url) {
  $('url').value = url;
  if (url === 'wors:store') { W.run('store').catch(() => {}); return; }
  const target = rewrite(url);
  if (target !== url) $('status').textContent = `Rewrote to ${target} (the embeddable version).`;
  else $('status').textContent = '';
  if (isBlocked(target)) {
    $('frame').src = `${base}os/blocked.html?url=${encodeURIComponent(target)}&m=${W.machine}`;
    $('status').textContent = `${host(target)} sends X-Frame-Options, so it can't run inside WOrS. Use ↗ to open it in a real tab.`;
  } else {
    $('frame').src = target;
  }
  W.setTitle('Browser: ' + (host(target) || target).slice(0, 40)).catch(() => {});
}

function go(u, push = true) {
  const url = normalize(u);
  if (push) { stack.splice(pos + 1); stack.push(url); pos = stack.length - 1; }
  show(url);
}

$('frame').addEventListener('load', () => {
  try {
    const href = $('frame').contentWindow.location.href;
    if (href && href !== 'about:blank' && !href.includes('/os/blocked.html')) {
      $('url').value = href;
      const t = $('frame').contentDocument.title;
      if (t) W.setTitle('Browser: ' + t).catch(() => {});
      if (stack[pos] !== href) { stack.splice(pos + 1); stack.push(href); pos = stack.length - 1; }
    }
  } catch { /* cross-origin: we don't get to know where it went, and that's fine */ }
});

window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data || !e.data.worsBrowser) return;
  if (e.data.worsBrowser === 'search') go(e.data.q);
});

$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') go($('url').value); });
$('url').addEventListener('focus', () => $('url').select());
$('back').onclick = () => { if (pos > 0) show(stack[--pos]); };
$('fwd').onclick = () => { if (pos < stack.length - 1) show(stack[++pos]); };
$('reload').onclick = () => show(stack[pos] || HOME);
$('home').onclick = () => go(HOME);
const bareMetal = () => { try { return top.document.body.classList.contains('wors-bare-metal'); } catch { return false; } };
$('real').onclick = () => {
  if (bareMetal() && !confirm('On bare metal this opens a separate full-screen browser window, outside WOrS.\n\nPress Ctrl+W in it to come back.')) return;
  window.open(rewrite(stack[pos] || $('url').value), '_blank', 'noopener');
};
$('install').onclick = async () => {
  const url = rewrite(stack[pos] || $('url').value);
  if (isBlocked(url)) { alert(`${host(url)} can't be embedded, so it can't be installed as a WOrS app. Sorry. (Not that sorry.)`); return; }
  let guess = host(url) || 'App';
  try { guess = $('frame').contentDocument.title || guess; } catch { /* cross-origin */ }
  const name = prompt('Install this page as an app. Name:', guess);
  if (!name) return;
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read('/etc/kernel.css').catch(() => ''));
  const p = await W.installUrl(name, url, { bundled });
  alert(`Installed ${name} (${p}).${bundled ? '\n\nIt bundles its own copy of WOrS (2.4 GB). You are welcome.' : ''}`);
};

for (const [label, url] of BOOKMARKS) {
  const b = document.createElement('button');
  b.textContent = label;
  b.title = url;
  b.onclick = () => go(url);
  $('bookmarks').append(b);
}

(async () => {
  // The search engine is kernel configuration, so it lives in /etc/kernel.css.
  try {
    const m = (await fs.read('/etc/kernel.css')).match(/--browser-search:\s*["']([^"']+)["']/);
    if (m && m[1].includes('%s')) searchTemplate = m[1];
  } catch { /* default */ }
  go(W.args.url || HOME);
})();
