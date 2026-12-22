/* Code: a code editor for WOrS, written so that WOrS can be written in it. */

import W, { fs, proc, req, norm, esc } from '../../os/sdk.js';
import * as gh from '../../os/gh.js';

W.applyTheme('code');
const $ = (id) => document.getElementById(id);
const text = $('text');
const status = (m) => { $('status').textContent = m; };

let root = null; // the folder in the sidebar
let clone = null; // the gh clone root, if root is inside one
let path = null; // the open file
let saved = '';
let changes = new Map(); // relative path -> 'M' | 'A'
const open = new Set(); // expanded folders

/* ------------------------------------------------------------ highlight */

const LANGS = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'javascript', css: 'css', json: 'json', wapp: 'json',
  html: 'markup', htm: 'markup', svg: 'markup', xml: 'markup', md: 'markdown', py: 'python', sh: 'bash',
  yml: 'yaml', yaml: 'yaml', diff: 'diff', patch: 'diff',
};
const langFor = (p) => {
  const name = (p || '').split('/').pop();
  if (/^(wors-session|wors-diag|build\.sh)$/.test(name)) return 'bash';
  return LANGS[(name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()] || null;
};

// WOrS runs this app in QuickJS, where highlighting a big file takes a few
// hundred milliseconds. When it's that slow, show the plain text while you
// type (body.code-stale) and highlight once you pause.
let pending = false;
let gutterLines = 0;
let cost = 0;
let idle;
function gutter() {
  const n = text.value.split('\n').length;
  if (gutterLines === n) return;
  gutterLines = n;
  $('gutter').textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n') + '\n';
}
function render(typing = false) {
  gutter();
  if (typing && cost > 40) {
    document.body.classList.add('code-stale');
    clearTimeout(idle);
    idle = setTimeout(() => render(), 400);
    return;
  }
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    const t0 = performance.now();
    const src = text.value + '\n';
    const lang = langFor(path);
    const g = lang && window.Prism && Prism.languages[lang];
    $('hlcode').innerHTML = g ? Prism.highlight(src, g, lang) : esc(src);
    cost = performance.now() - t0;
    document.body.classList.remove('code-stale');
    sync();
  });
}
function sync() {
  $('hl').scrollTop = text.scrollTop;
  $('hl').scrollLeft = text.scrollLeft;
  $('gutter').scrollTop = text.scrollTop;
}
text.addEventListener('scroll', sync);
// The title ends in " •" while there are unsaved changes: that is how the
// window manager knows to ask before closing, shutting down or signing out.
let shownTitle = '';
function dirty() {
  const d = path !== null && text.value !== saved;
  document.body.classList.toggle('dirty', d);
  const t = path === null ? '' : `Code: ${path.split('/').pop()}${d ? ' •' : ''}`;
  if (t && t !== shownTitle) { shownTitle = t; W.setTitle(t).catch(() => {}); }
}
text.addEventListener('input', () => { render(true); dirty(); });

/* ---------------------------------------------------------------- files */

async function load(p) {
  p = norm(p);
  if (path && text.value !== saved && p !== path && !confirm(`${path.split('/').pop()} has unsaved changes. Open ${p.split('/').pop()} anyway?`)) return;
  const st = await fs.stat(p);
  if (st && st.type === 'dir') { await setRoot(p); return; }
  const t = st ? await fs.read(p) : '';
  path = p; saved = t; text.value = t; $('path').value = p;
  text.setSelectionRange(0, 0); text.scrollTop = 0; text.scrollLeft = 0;
  status(st ? `${p}  ·  ${langFor(p) || 'plain text'}` : `${p} does not exist yet. Saving will PUT it into existence.`);
  if (!root || !p.startsWith(root + '/')) await setRoot((await gh.findRoot(p)) || p.slice(0, p.lastIndexOf('/')) || '/');
  else markActive();
  render(); dirty();
}

async function save() {
  const p = norm($('path').value || path || '/home/user/untitled.js');
  try {
    await fs.write(p, text.value, { parents: true });
    const isNew = p !== path;
    path = p; saved = text.value; dirty();
    status(`Saved ${p} (PUT, ${W.fmtBytes(new Blob([saved]).size)})${clone && p === `${clone}/sw.js` ? '. That was the kernel: Run boots it.' : ''}`);
    if (isNew) await drawTree();
    refreshChanges();
  } catch (e) {
    status(`${e.status || ''} ${e.statusText || ''}: ${e.message}`);
  }
}

/* ----------------------------------------------------------------- tree */

async function setRoot(dir) {
  root = norm(dir);
  clone = await gh.findRoot(root);
  open.clear();
  await drawTree();
  refreshChanges();
}

async function drawTree() {
  const nav = $('tree');
  const frag = document.createDocumentFragment();
  const head = document.createElement('div');
  head.className = 'code-tree-item code-tree-root';
  head.textContent = `📂 ${root.split('/').pop() || '/'}`;
  head.title = root;
  frag.append(head);
  async function add(dir, depth) {
    let list;
    try { list = await fs.list(dir); } catch { return; }
    for (const e of list) {
      if (e.name === '.git' && e.type === 'dir') continue;
      const p = dir === '/' ? `/${e.name}` : `${dir}/${e.name}`;
      const item = document.createElement('div');
      item.className = 'code-tree-item';
      item.style.paddingLeft = `${8 + depth * 12}px`;
      item.dataset.path = p;
      const isOpen = open.has(p);
      item.append(`${e.type === 'dir' ? (isOpen ? '▾ ' : '▸ ') : ''}${e.name}`);
      const badge = document.createElement('span');
      badge.className = 'badge';
      item.append(badge);
      item.onclick = async () => {
        if (e.type === 'dir') { if (isOpen) open.delete(p); else open.add(p); await drawTree(); } else await load(p);
      };
      frag.append(item);
      if (e.type === 'dir' && isOpen) await add(p, depth + 1);
    }
  }
  await add(root, 0);
  nav.replaceChildren(frag);
  markActive();
  markChanges();
}

function markActive() {
  for (const el of $('tree').querySelectorAll('.code-tree-item')) el.classList.toggle('active', el.dataset.path === path);
}
function markChanges() {
  for (const el of $('tree').querySelectorAll('.code-tree-item[data-path]')) {
    const rel = clone && el.dataset.path.startsWith(clone + '/') ? el.dataset.path.slice(clone.length + 1) : null;
    let c = rel && changes.get(rel);
    if (!c && rel) for (const k of changes.keys()) if (k.startsWith(rel + '/')) { c = '•'; break; }
    el.dataset.change = c || '';
    el.querySelector('.badge').textContent = c || '';
  }
}
let changesTimer;
function refreshChanges() {
  clearTimeout(changesTimer);
  if (!clone) return;
  changesTimer = setTimeout(async () => {
    try {
      const s = await gh.status(clone);
      changes = new Map(s.changes.filter((c) => c.status !== 'D').map((c) => [c.path, c.status]));
      markChanges();
    } catch { /* not a clone after all */ }
  }, 150);
}

/* ------------------------------------------------------------------ run */

let runPid = null;
async function run() {
  if (text.value !== saved) await save();
  const dir = clone || root;
  const name = dir.split('/').pop().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'dev';
  const r = await req('POST', `sys/hack/${name}`, { body: { src: dir } });
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).error; } catch { /* */ }
    status(`${r.status} ${r.statusText}: ${msg}`);
    return;
  }
  const info = await r.json();
  for (const p of await proc.list()) if (p.entry === info.url || p.pid === runPid) await proc.kill(p.pid).catch(() => {});
  const p = await proc.spawn({ name: `WOrS (${name})`, title: `WOrS, booted from ${dir}`, icon: '🧪', entry: info.url });
  runPid = p.pid;
  status(`Booted ${dir} as dev machine '${name}' (pid ${p.pid}), with its own kernel and its own disk.`);
}

/* ----------------------------------------------------------------- keys */

function indentOf(line) { return line.match(/^[ \t]*/)[0]; }
text.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === 's') { e.preventDefault(); save(); return; }
  if (mod && e.shiftKey && (e.key === 'B' || e.key === 'b')) { e.preventDefault(); run(); return; }
  if (e.key === 'Tab') {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: en, value: v } = text;
    if (s === en && !e.shiftKey) { document.execCommand('insertText', false, '  '); return; }
    const ls = v.lastIndexOf('\n', s - 1) + 1;
    const block = v.slice(ls, en);
    const out = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
    text.setSelectionRange(ls, en);
    document.execCommand('insertText', false, out);
    text.setSelectionRange(ls, ls + out.length);
    return;
  }
  if (e.key === 'Enter' && !mod) {
    e.preventDefault();
    const v = text.value; const s = text.selectionStart;
    const line = v.slice(v.lastIndexOf('\n', s - 1) + 1, s);
    const extra = /[{[(]\s*$/.test(line) ? '  ' : '';
    document.execCommand('insertText', false, '\n' + indentOf(line) + extra);
  }
});
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });

$('save').onclick = save;
$('run').onclick = run;
$('changes').onclick = () => W.run('terminal', { cwd: clone || root, run: clone ? 'gh status' : 'ls -l' });
$('path').addEventListener('keydown', (e) => { if (e.key === 'Enter') load($('path').value); });

W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  if (m.path === path && text.value === saved && m.op === 'write') {
    fs.read(path).then((t) => { if (text.value === saved && t !== saved) { saved = t; text.value = t; render(); dirty(); status(`${path} changed on disk; reloaded.`); } }).catch(() => {});
  }
  if (root && (m.path.startsWith(root + '/') || (m.to && m.to.startsWith(root + '/'))) && m.op !== 'write') drawTree();
});

/* ---------------------------------------------------------------- start */

(async () => {
  const start = W.args.path ? norm(W.args.path) : (await fs.exists(gh.DEFAULT_DIR)) ? gh.DEFAULT_DIR : '/home/user';
  const st = await fs.stat(start);
  if (st && st.type === 'dir') { await setRoot(start); status(`${start}. Pick a file on the left.${clone ? ' This folder is a clone: ▶ Run boots it, Changes shows what you changed.' : ''}`); } else await load(start);
  render();
  text.focus();
})();
