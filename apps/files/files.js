import W, { fs, norm, TRASH } from '../../os/sdk.js';

W.applyTheme('files');

const $ = (id) => document.getElementById(id);
let cwd = W.args.path || '/home/user';
let selected = null;
const history_ = [];

W.onTrace((r) => { $('status').textContent = `${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`; });

const PLACES = [
  ['🏠', 'Home', '/home/user'], ['🖥️', 'Desktop', '/home/user/Desktop'], ['📄', 'Documents', '/home/user/Documents'],
  ['⬇️', 'Downloads', '/home/user/Downloads'], ['🖼️', 'Pictures', '/home/user/Pictures'], ['🎵', 'Music', '/home/user/Music'],
  ['🎬', 'Videos', '/home/user/Videos'], '-', ['🚀', 'Apps', '/apps'], ['⚙️', 'Config', '/etc'], ['💽', 'Root', '/'], '-', ['🗑️', 'Trash', TRASH],
];

const ICONS = { dir: '📁', wapp: '🚀', txt: '📄', md: '📄', css: '🎨', js: '📜', json: '🧾', html: '🌐', png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', svg: '🖼️', webp: '🖼️', mp3: '🎵', wav: '🎵', ogg: '🎵', flac: '🎵', m4a: '🎵', mp4: '🎬', webm: '🎬', mov: '🎬', zip: '🗜️', pdf: '📕',
  docx: '📘', odt: '📘', xlsx: '📗', xlsm: '📗', xls: '📗', ods: '📗', csv: '📗', tsv: '📗', pptx: '📙', wslides: '📙' };
const iconFor = (e) => (e.type === 'dir' ? ICONS.dir : ICONS[(e.name.split('.').pop() || '').toLowerCase()] || '📄');
const inTrash = () => cwd === TRASH;
const full = (name) => norm(name, cwd);
const fail = (e) => alert(`${e.status || ''} ${e.message}`);

function renderPlaces() {
  $('places').replaceChildren(...PLACES.map((p) => {
    if (p === '-') { const d = document.createElement('div'); d.className = 'sep'; return d; }
    const b = document.createElement('button');
    b.textContent = `${p[0]} ${p[1]}`;
    b.title = p[2];
    b.classList.toggle('active', cwd === p[2]);
    b.onclick = () => nav(p[2]);
    return b;
  }));
}

async function nav(p, push = true) {
  const target = norm(p, cwd);
  try {
    let list = await fs.list(target);
    if (target === TRASH) list = list.filter((e) => e.name !== '.trashinfo.json');
    if (push && target !== cwd) history_.push(cwd);
    cwd = target;
    selected = null;
    document.body.classList.toggle('in-trash', inTrash());
    render(list);
    renderPlaces();
    W.setTitle(`Files: ${cwd === TRASH ? 'Trash' : cwd}`).catch(() => {});
  } catch (e) { fail(e); }
  $('path').value = cwd;
}

function render(list) {
  const grid = $('grid');
  grid.replaceChildren();
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.innerHTML = inTrash() ? 'The Trash is empty. Clean.' : 'This folder is empty. It is also a JSON array: <code>[]</code><br><br>Drop files here to upload them.';
    grid.append(d);
  }
  for (const e of list) {
    const b = document.createElement('button');
    b.className = 'item';
    b.type = 'button';
    b.innerHTML = '<span class="glyph"></span><span class="name"></span>';
    const p = full(e.name);
    if (e.type === 'file' && W.IMAGE_EXT.test(e.name) && e.size < 4e6) {
      const img = document.createElement('img');
      img.src = fs.url(p);
      img.alt = '';
      img.loading = 'lazy';
      b.querySelector('.glyph').append(img);
    } else b.querySelector('.glyph').textContent = iconFor(e);
    b.querySelector('.name').textContent = e.name;
    b.title = e.type === 'dir' ? e.name : `${e.name}\n${W.fmtBytes(e.size)}\n${e.mime || ''}`;
    // On a touch screen, tap selects (for Rename, Delete and friends) and a second tap opens: double-clicking with a finger is a lot to ask.
    b.addEventListener('click', () => { if (touch.matches && selected === e) openEntry(e); else select(e, b); });
    b.addEventListener('dblclick', () => openEntry(e));
    b.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') openEntry(e); if (ev.key === 'Delete') del(); if (ev.key === 'F2') rename(); });
    b.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); select(e, b); itemMenu(ev.clientX, ev.clientY, e); });
    grid.append(b);
  }
  updateButtons();
}

const touch = matchMedia('(pointer: coarse)');
function select(e, el) {
  document.querySelectorAll('.item.selected').forEach((x) => x.classList.remove('selected'));
  selected = e;
  el.classList.add('selected');
  updateButtons();
}
function updateButtons() {
  $('rename').disabled = $('delete').disabled = !selected;
  $('download').disabled = !selected || selected.type !== 'file';
  $('restore').disabled = !selected;
}

async function openEntry(e) {
  const p = full(e.name);
  if (e.type === 'dir') return nav(p);
  if (inTrash()) return alert('Restore it from the Trash first.');
  try { await W.open(p); } catch (err) { fail(err); }
}

async function del() {
  if (!selected) return;
  const p = full(selected.name);
  if (inTrash()) {
    if (!confirm(`Permanently delete ${selected.name}? This sends a DELETE and cannot be undone.`)) return;
    await fs.rm(p, { recursive: true }).catch(fail);
    const info = await fs.readJson(`${TRASH}/.trashinfo.json`).catch(() => ({}));
    delete info[selected.name];
    await fs.write(`${TRASH}/.trashinfo.json`, JSON.stringify(info, null, 2)).catch(() => {});
  } else {
    try { await W.trash(p); $('status').textContent = `Moved ${selected.name} to the Trash (a MOVE request, not a DELETE).`; } catch (e) { fail(e); }
  }
  nav(cwd, false);
}

async function rename() {
  if (!selected) return;
  const name = await W.ask('New name:', selected.name);
  if (!name || name === selected.name) return;
  await fs.move(full(selected.name), full(name)).catch(fail);
  nav(cwd, false);
}

async function downloadSel(e = selected) {
  if (!e || e.type !== 'file') return;
  W.download(await fs.readBlob(full(e.name)), e.name);
}

async function extract(p) {
  const dir = p.replace(/\.zip$/i, '');
  if (!confirm(`Extract ${p.split('/').pop()} into ${dir}/ ?`)) return;
  try {
    const entries = await W.unzip(await fs.readBlob(p));
    for (const x of entries) await fs.write(`${dir}/${x.name}`, x.blob, { parents: true });
    $('status').textContent = `Extracted ${entries.length} files into ${dir}`;
    nav(cwd, false);
  } catch (err) { fail(err); }
}

async function setWallpaper(p) {
  let css = await fs.read('/etc/user.css').catch(() => '');
  css = css.replace(/\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/, '');
  css += `/* wors:wallpaper */\n:root { --wors-bg: url("${fs.url(p)}") center / cover no-repeat, #111; }\n/* /wors:wallpaper */\n`;
  await fs.write('/etc/user.css', css);
  $('status').textContent = 'Wallpaper set (it\'s a few lines in /etc/user.css).';
}

/* ---------------------------------------------------------- context menus */

let ctx = null;
function closeCtx() { if (ctx) { ctx.remove(); ctx = null; } }
function menu(x, y, items) {
  closeCtx();
  ctx = document.createElement('div');
  ctx.className = 'wors-context';
  for (const it of items) {
    if (it === '-') { const s = document.createElement('div'); s.className = 'wors-menu-sep'; ctx.append(s); continue; }
    if (!it) continue;
    const b = document.createElement('button');
    b.className = 'wors-menu-item';
    b.type = 'button';
    b.innerHTML = '<span class="wors-menu-icon"></span><span class="wors-menu-label"></span>';
    b.querySelector('.wors-menu-icon').textContent = it.icon || '';
    b.querySelector('.wors-menu-label').textContent = it.label;
    b.onclick = () => { closeCtx(); Promise.resolve(it.action()).catch(fail); };
    ctx.append(b);
  }
  document.body.append(ctx);
  const r = ctx.getBoundingClientRect();
  ctx.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
  ctx.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
}
document.addEventListener('pointerdown', (e) => { if (ctx && !ctx.contains(e.target)) closeCtx(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtx(); });

function itemMenu(x, y, e) {
  const p = full(e.name);
  if (inTrash()) {
    return menu(x, y, [
      { label: 'Restore', icon: '↩️', action: async () => { const to = await W.restoreFromTrash(e.name); $('status').textContent = `Restored to ${to}`; nav(cwd, false); } },
      { label: 'Delete permanently', icon: '🔥', action: del },
    ]);
  }
  const items = [{ label: 'Open', icon: '▶️', action: () => openEntry(e) }];
  if (e.type === 'file') {
    for (const [name, fn] of W.handlersFor(p)) items.push({ label: `Open with ${name}`, icon: '↪️', action: fn });
    items.push('-');
    if (/\.zip$/i.test(e.name)) items.push({ label: 'Extract here', icon: '🗜️', action: () => extract(p) });
    if (/\.zip$/i.test(e.name)) items.push({ label: 'Install as app', icon: '🚀', action: async () => install(e.name.replace(/\.zip$/i, ''), await W.unzip(await fs.readBlob(p))) });
    if (W.IMAGE_EXT.test(e.name)) items.push({ label: 'Set as wallpaper', icon: '🖼️', action: () => setWallpaper(p) });
    items.push({ label: 'Download', icon: '⬇️', action: () => downloadSel(e) });
  } else {
    items.push({ label: 'Open in Terminal', icon: '🖥️', action: () => W.run('terminal', { cwd: p }) });
  }
  items.push({ label: 'Copy', icon: '📋', action: async () => { await fs.copy(p, full(e.name.replace(/(\.[^.]*)?$/, ' copy$1'))); nav(cwd, false); } });
  items.push({ label: 'Rename', icon: '✏️', action: rename });
  items.push({ label: 'Move to Trash', icon: '🗑️', action: del });
  menu(x, y, items);
}

$('content').addEventListener('contextmenu', (e) => {
  if (e.target.closest('.item')) return;
  e.preventDefault();
  if (inTrash()) return menu(e.clientX, e.clientY, [{ label: 'Empty Trash', icon: '🔥', action: emptyTrash }]);
  menu(e.clientX, e.clientY, [
    { label: 'New folder', icon: '📁', action: () => $('newfolder').click() },
    { label: 'New file', icon: '📝', action: () => $('newfile').click() },
    { label: 'Upload files…', icon: '⬆️', action: () => $('upload').click() },
    { label: 'Open Terminal here', icon: '🖥️', action: () => W.run('terminal', { cwd }) },
    { label: 'Refresh', icon: '⟳', action: () => nav(cwd, false) },
  ]);
});

/* ---------------------------------------------------------------- toolbar */

async function emptyTrash() {
  if (!confirm('Permanently delete everything in the Trash?')) return;
  await W.emptyTrash().catch(fail);
  nav(cwd, false);
}

$('back').onclick = () => { if (history_.length) nav(history_.pop(), false); };
$('up').onclick = () => nav('..');
$('go').onclick = () => nav($('path').value);
$('path').addEventListener('keydown', (e) => { if (e.key === 'Enter') nav($('path').value); });
$('delete').onclick = del;
$('rename').onclick = rename;
$('download').onclick = () => downloadSel();
$('empty').onclick = emptyTrash;
$('restore').onclick = async () => { if (selected) { const to = await W.restoreFromTrash(selected.name).catch(fail); if (to) $('status').textContent = `Restored to ${to}`; nav(cwd, false); } };
$('newfolder').onclick = async () => {
  const name = await W.ask('Folder name:', 'New folder');
  if (!name) return;
  await fs.mkdir(full(name)).catch(fail);
  nav(cwd, false);
};
$('newfile').onclick = async () => {
  const name = await W.ask('File name:', 'untitled.txt');
  if (!name) return;
  try { await fs.write(full(name), ''); await W.open(full(name)); } catch (e) { fail(e); }
  nav(cwd, false);
};

async function uploadFiles(files) {
  for (const f of files) {
    try { await fs.write(full(f.name), f); } catch (e) { alert(`${f.name}: ${e.status || ''} ${e.message}`); }
  }
  nav(cwd, false);
}
$('upload').onclick = () => $('uploadInput').click();
$('uploadInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };

$('install').onclick = () => {
  const zip = confirm('Install a web app.\n\nOK: pick a .zip file\nCancel: pick a folder\n\nEither way it needs an index.html.');
  (zip ? $('installZip') : $('installFolder')).click();
};

async function install(name, files) {
  const appName = await W.ask('App name:', name);
  if (!appName) return;
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read('/etc/kernel.css').catch(() => ''));
  $('status').textContent = `Installing ${appName} (${files.length} files)...`;
  try {
    const wapp = await W.installFiles(appName, files, { bundled });
    $('status').textContent = `Installed ${appName} -> ${wapp}${bundled ? ' (2.4 GB with its bundled WOrS)' : ''}`;
    if (confirm(`${appName} is installed. Launch it now?`)) W.launch(wapp);
  } catch (e) {
    alert(`Install failed: ${e.message}`);
  }
}
$('installFolder').onchange = (e) => {
  const list = [...e.target.files];
  e.target.value = '';
  if (!list.length) return;
  const files = list.map((f) => ({ name: f.webkitRelativePath || f.name, blob: f }));
  install(files[0].name.split('/')[0], files);
};
$('installZip').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try { install(f.name.replace(/\.zip$/i, ''), await W.unzip(f)); } catch (err) { alert(`Could not read zip: ${err.message}`); }
};

const content = $('content');
content.addEventListener('dragover', (e) => { e.preventDefault(); content.classList.add('drop'); });
content.addEventListener('dragleave', () => content.classList.remove('drop'));
content.addEventListener('drop', (e) => { e.preventDefault(); content.classList.remove('drop'); uploadFiles([...e.dataTransfer.files]); });

W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  const touched = [m.path, m.to].filter(Boolean).some((p) => (p.slice(0, p.lastIndexOf('/')) || '/') === cwd);
  if (touched) nav(cwd, false);
});

renderPlaces();
nav(cwd, false).then(() => { if (W.args.extract) extract(W.args.extract); });
