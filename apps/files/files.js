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
// Or in a folder that is in the Trash: deleting there is for good too.
const underTrash = () => inTrash() || cwd.startsWith(TRASH + '/');
const full = (name) => norm(name, cwd);
const fail = (e) => W.toast(`${e.status || ''} ${e.message}`.trim(), { title: 'Files', error: true });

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
    // The Trash has its own place in the sidebar; Home doesn't need to show it as a folder too.
    else list = list.filter((e) => norm(e.name, target) !== TRASH);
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
    b.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.altKey) { ev.preventDefault(); W.properties(p).catch(fail); return; }
      if (ev.key === 'Enter') openEntry(e);
      if (ev.key === 'Delete') del();
      if (ev.key === 'F2') rename();
      const ctrl = (ev.ctrlKey || ev.metaKey) && !ev.altKey && !inTrash();
      if (ctrl && ev.key.toLowerCase() === 'c') { ev.preventDefault(); clip(p, false); }
      if (ctrl && ev.key.toLowerCase() === 'x') { ev.preventDefault(); clip(p, true); }
    });
    // Drag a file onto the Desktop, into a folder, or into another Files window.
    b.draggable = !inTrash();
    b.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('application/x-wors-path', p);
      ev.dataTransfer.setData('text/plain', p);
      ev.dataTransfer.effectAllowed = 'copyMove';
    });
    if (e.type === 'dir') {
      b.addEventListener('dragover', (ev) => { if ([...ev.dataTransfer.types].includes('application/x-wors-path')) { ev.preventDefault(); b.classList.add('drop'); } });
      b.addEventListener('dragleave', () => b.classList.remove('drop'));
      b.addEventListener('drop', (ev) => { b.classList.remove('drop'); const from = ev.dataTransfer.getData('application/x-wors-path'); if (from) { ev.preventDefault(); ev.stopPropagation(); moveInto(from, p, ev.ctrlKey); } });
    }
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
  if (inTrash()) return W.toast('Restore it from the Trash first.', { title: 'Files' });
  try { await W.open(p); } catch (err) { fail(err); }
}

async function del() {
  if (!selected) return;
  const p = full(selected.name);
  if (underTrash()) {
    const { name } = selected, top = inTrash();
    if (!(await W.confirm(`Permanently delete ${name}? This sends a DELETE and cannot be undone.`, { ok: 'Delete', danger: true }))) return;
    await fs.rm(p, { recursive: true }).catch(fail);
    if (top) {
      const info = await fs.readJson(`${TRASH}/.trashinfo.json`).catch(() => ({}));
      delete info[name];
      await fs.write(`${TRASH}/.trashinfo.json`, JSON.stringify(info, null, 2)).catch(() => {});
    }
  } else {
    try {
      const name = selected.name;
      const inTrashAs = await W.trash(p);
      $('status').textContent = `Moved ${name} to the Trash (a MOVE request, not a DELETE).`;
      W.toast(`Moved "${name}" to the Trash.`, { actions: [{ label: 'Undo', action: () => restore(inTrashAs) }] });
    } catch (e) { fail(e); }
  }
  nav(cwd, false);
}

async function restore(name) {
  try { W.toast(`Restored to ${await W.restoreFromTrash(name)}`, { title: 'Files' }); } catch (e) { fail(e); }
  nav(cwd, false);
}

async function rename() {
  if (!selected) return;
  const name = await W.ask('New name:', selected.name);
  if (!name || name === selected.name) return;
  // MOVE replaces what is there, so look first: renaming must never delete another file.
  if (await fs.exists(full(name)) && name.toLowerCase() !== selected.name.toLowerCase()) return fail({ status: 412, message: `${name} already exists here. Pick another name.` });
  await fs.move(full(selected.name), full(name)).catch(fail);
  nav(cwd, false);
}

/* ------------------------------------------------- cut, copy and paste */

// The clipboard is a path in localStorage, so it works between Files windows.
const CLIP = 'wors-files-clipboard';
const clipboard = () => { try { return JSON.parse(localStorage.getItem(CLIP)); } catch { return null; } };
function clip(p, cut) {
  localStorage.setItem(CLIP, JSON.stringify({ path: p, cut }));
  $('status').textContent = `${cut ? 'Cut' : 'Copied'} ${p.split('/').pop()}. Paste it into a folder with Ctrl+V, or right-click > Paste.`;
}
async function paste() {
  const c = clipboard();
  if (!c || inTrash()) return;
  if (!(await fs.exists(c.path))) { localStorage.removeItem(CLIP); return fail({ status: 404, message: `${c.path} is not there any more.` }); }
  const dir = c.path.slice(0, c.path.lastIndexOf('/')) || '/';
  if (dir === cwd) {
    if (!c.cut) await duplicate(c.path);
    return;
  }
  if (await moveInto(c.path, cwd, !c.cut) && c.cut) localStorage.removeItem(CLIP);
}
/** "notes.txt" becomes "notes copy.txt", then "notes copy 2.txt": a copy never lands on a file that is there. */
async function duplicate(p) {
  const name = p.split('/').pop();
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const dir = p.slice(0, p.lastIndexOf('/')) || '/';
  for (let n = 1; ; n++) {
    const to = norm(`${stem} copy${n > 1 ? ' ' + n : ''}${ext}`, dir);
    if (await fs.exists(to)) continue;
    try { await fs.copy(p, to); $('status').textContent = `Copied ${name} to ${to.split('/').pop()}`; } catch (e) { fail(e); }
    return nav(cwd, false);
  }
}
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'v' || e.target.matches('input, textarea')) return;
  e.preventDefault();
  paste().catch(fail);
});

async function downloadSel(e = selected) {
  if (!e || e.type !== 'file') return;
  W.download(await fs.readBlob(full(e.name)), e.name);
}

async function extract(p) {
  const dir = p.replace(/\.zip$/i, '');
  if (!(await W.confirm(`Extract ${p.split('/').pop()} into ${dir}/ ?`, { ok: 'Extract' }))) return;
  try {
    const n = await W.unzipTo(await fs.readBlob(p), dir, (names) => W.confirm(`${names.length === 1 ? '1 file is' : `${names.length} files are`} already in ${dir}: ${W.someOf(names)}.`, { ok: 'Replace', cancel: 'Keep mine', danger: true }));
    $('status').textContent = `Extracted ${n} files into ${dir}`;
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
    if (it.hint) { const k = document.createElement('span'); k.className = 'wors-menu-hint'; k.textContent = it.hint; b.append(k); }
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
      { label: 'Restore', icon: '↩️', action: () => restore(e.name) },
      { label: 'Delete permanently', icon: '🔥', action: del },
      '-',
      { label: 'Properties', icon: 'ℹ️', action: () => W.properties(p) },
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
  items.push({ label: 'Cut', icon: '✂️', hint: 'Ctrl+X', action: () => clip(p, true) });
  items.push({ label: 'Copy', icon: '📋', hint: 'Ctrl+C', action: () => clip(p, false) });
  items.push({ label: 'Duplicate', icon: '🗐', action: () => duplicate(p) });
  items.push({ label: 'Rename', icon: '✏️', action: rename });
  items.push(underTrash() ? { label: 'Delete permanently', icon: '🔥', action: del } : { label: 'Move to Trash', icon: '🗑️', action: del });
  items.push('-');
  items.push({ label: 'Properties', icon: 'ℹ️', action: () => W.properties(p) });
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
    clipboard() ? { label: `Paste ${clipboard().path.split('/').pop()}`, icon: '📋', action: paste } : null,
    { label: 'Open Terminal here', icon: '🖥️', action: () => W.run('terminal', { cwd }) },
    { label: 'Refresh', icon: '⟳', action: () => nav(cwd, false) },
    '-',
    { label: 'Properties', icon: 'ℹ️', action: () => W.properties(cwd) },
  ]);
});

/* ---------------------------------------------------------------- toolbar */

async function emptyTrash() {
  if (!(await W.confirm('Permanently delete everything in the Trash? This cannot be undone.', { title: 'Empty Trash', ok: 'Empty Trash', danger: true }))) return;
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
$('restore').onclick = () => { if (selected) restore(selected.name); };
$('newfolder').onclick = async () => {
  const name = await W.ask('Folder name:', 'New folder');
  if (!name) return;
  await fs.mkdir(full(name)).catch(fail);
  nav(cwd, false);
};
$('newfile').onclick = async () => {
  const name = await W.ask('File name:', 'untitled.txt');
  if (!name) return;
  // A PUT of nothing would empty a file that is already there.
  if (await fs.exists(full(name))) return fail({ status: 412, message: `${name} already exists here. Pick another name.` });
  try { await fs.write(full(name), ''); await W.open(full(name)); } catch (e) { fail(e); }
  nav(cwd, false);
};

async function uploadFiles(files) {
  for (const f of files) {
    try {
      const p = full(f.name);
      if ((await fs.stat(p))?.type === 'file' && !(await W.confirm(`${f.name} already exists here. Replace it with the one you are uploading?`, { ok: 'Replace', cancel: 'Skip', danger: true }))) continue;
      await fs.write(p, f);
    } catch (e) { fail({ message: `${f.name}: ${e.status || ''} ${e.message}` }); }
  }
  nav(cwd, false);
}
$('upload').onclick = () => $('uploadInput').click();
$('uploadInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };

$('install').onclick = () => {
  const r = $('installZip');
  W.confirm('Install a web app from a .zip file or from a folder. Either way it needs an index.html.', { title: 'Install app', ok: 'Pick a .zip', cancel: 'Pick a folder' })
    .then((zip) => (zip ? r : $('installFolder')).click());
};

async function install(name, files) {
  const appName = await W.ask('App name:', name);
  if (!appName) return;
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read('/etc/kernel.css').catch(() => ''));
  $('status').textContent = `Installing ${appName} (${files.length} files)...`;
  try {
    const wapp = await W.installFiles(appName, files, { bundled });
    $('status').textContent = `Installed ${appName} -> ${wapp}${bundled ? ' (2.4 GB with its bundled WOrS)' : ''}`;
    if (await W.confirm(`${appName} is installed. Launch it now?`, { ok: 'Launch', cancel: 'Not now' })) W.launch(wapp);
  } catch (e) {
    W.toast(`Install failed: ${e.message}`, { title: 'Files', error: true });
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
  try { install(f.name.replace(/\.zip$/i, ''), await W.unzip(f)); } catch (err) { W.toast(`Could not read zip: ${err.message}`, { title: 'Files', error: true }); }
};

const content = $('content');
content.addEventListener('dragover', (e) => { e.preventDefault(); content.classList.add('drop'); });
content.addEventListener('dragleave', () => content.classList.remove('drop'));
content.addEventListener('drop', (e) => {
  e.preventDefault();
  content.classList.remove('drop');
  const from = e.dataTransfer.getData('application/x-wors-path');
  if (from) moveInto(from, cwd, e.ctrlKey);
  else uploadFiles([...e.dataTransfer.files]);
});

/** Drag and drop inside WOrS: move (or, holding Ctrl, copy) a file into a folder. */
async function moveInto(from, dir, copy = false) {
  const name = from.split('/').pop();
  const to = dir === '/' ? '/' + name : `${dir}/${name}`;
  if (to === from || dir === from || dir.startsWith(from + '/')) return;
  try {
    if (await fs.exists(to)) throw new Error(`${to} already exists`);
    await (copy ? fs.copy(from, to) : fs.move(from, to));
    $('status').textContent = `${copy ? 'Copied' : 'Moved'} ${name} to ${dir}`;
    nav(cwd, false);
    return true;
  } catch (e) { fail(e); return false; }
}

W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  const touched = [m.path, m.to].filter(Boolean).some((p) => (p.slice(0, p.lastIndexOf('/')) || '/') === cwd);
  if (touched) nav(cwd, false);
});

renderPlaces();
nav(cwd, false).then(() => { if (W.args.extract) extract(W.args.extract); });
