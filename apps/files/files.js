import W, { fs, norm } from '../../os/sdk.js';

W.applyTheme('files');

const $ = (id) => document.getElementById(id);
let cwd = W.args.path || '/home/user';
let selected = null;
let lastStatus = '';

W.onTrace((r) => {
  lastStatus = `${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`;
  $('status').textContent = lastStatus;
});

const ICONS = { dir: '📁', wapp: '🚀', txt: '📄', md: '📄', css: '🎨', js: '📜', json: '🧾', html: '🌐', png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', svg: '🖼️', webp: '🖼️', mp3: '🎵', wav: '🎵', mp4: '🎬', webm: '🎬', zip: '🗜️', pdf: '📕' };
const iconFor = (e) => (e.type === 'dir' ? ICONS.dir : ICONS[(e.name.split('.').pop() || '').toLowerCase()] || '📄');

async function nav(p) {
  const target = norm(p, cwd);
  try {
    const list = await fs.list(target);
    cwd = target;
    selected = null;
    render(list);
    W.setTitle(`Files: ${cwd}`).catch(() => {});
  } catch (e) {
    alert(`${e.status || ''} ${e.message}`);
  }
  $('path').value = cwd;
}

function render(list) {
  const grid = $('grid');
  grid.replaceChildren();
  if (!list.length) grid.innerHTML = '<div class="empty">This folder is empty. It is also a JSON array: <code>[]</code></div>';
  for (const e of list) {
    const b = document.createElement('button');
    b.className = 'item';
    b.type = 'button';
    b.innerHTML = `<span class="glyph"></span><span class="name"></span>`;
    b.querySelector('.glyph').textContent = iconFor(e);
    b.querySelector('.name').textContent = e.name;
    b.title = e.type === 'dir' ? e.name : `${e.name}\n${W.fmtBytes(e.size)}\n${e.mime || ''}`;
    b.addEventListener('click', () => select(e, b));
    b.addEventListener('dblclick', () => openEntry(e));
    b.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') openEntry(e); if (ev.key === 'Delete') del(); });
    grid.append(b);
  }
  updateButtons();
}

function select(e, el) {
  document.querySelectorAll('.item.selected').forEach((x) => x.classList.remove('selected'));
  selected = e;
  el.classList.add('selected');
  updateButtons();
}
function updateButtons() { $('rename').disabled = $('delete').disabled = !selected; }

async function openEntry(e) {
  const p = norm(e.name, cwd);
  if (e.type === 'dir') return nav(p);
  try { await W.open(p); } catch (err) { alert(err.message); }
}

async function del() {
  if (!selected) return;
  const p = norm(selected.name, cwd);
  if (!confirm(`Delete ${p}?${selected.type === 'dir' ? '\n\nThis sends DELETE with "Depth: infinity". Everything inside goes too.' : ''}`)) return;
  try { await fs.rm(p, { recursive: selected.type === 'dir' }); } catch (e) { alert(`${e.status || ''} ${e.message}`); }
  nav(cwd);
}

$('up').onclick = () => nav('..');
$('go').onclick = () => nav($('path').value);
$('path').addEventListener('keydown', (e) => { if (e.key === 'Enter') nav($('path').value); });
$('delete').onclick = del;
$('rename').onclick = async () => {
  if (!selected) return;
  const name = prompt('New name:', selected.name);
  if (!name || name === selected.name) return;
  try { await fs.move(norm(selected.name, cwd), norm(name, cwd)); } catch (e) { alert(`${e.status || ''} ${e.message}`); }
  nav(cwd);
};
$('newfolder').onclick = async () => {
  const name = prompt('Folder name:', 'New folder');
  if (!name) return;
  try { await fs.mkdir(norm(name, cwd)); } catch (e) { alert(`${e.status || ''} ${e.message}`); }
  nav(cwd);
};
$('newfile').onclick = async () => {
  const name = prompt('File name:', 'untitled.txt');
  if (!name) return;
  try { await fs.write(norm(name, cwd), ''); await W.open(norm(name, cwd)); } catch (e) { alert(`${e.status || ''} ${e.message}`); }
  nav(cwd);
};

async function uploadFiles(files) {
  for (const f of files) {
    try { await fs.write(norm(f.name, cwd), f); } catch (e) { alert(`${f.name}: ${e.status || ''} ${e.message}`); }
  }
  nav(cwd);
}
$('upload').onclick = () => $('uploadInput').click();
$('uploadInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };

$('install').onclick = () => {
  const zip = confirm('Install a web app.\n\nOK: pick a .zip file\nCancel: pick a folder\n\nEither way it needs an index.html.');
  (zip ? $('installZip') : $('installFolder')).click();
};

async function install(name, files) {
  const appName = prompt('App name:', name);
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
  const touched = [m.path, m.to].filter(Boolean).some((p) => p.slice(0, p.lastIndexOf('/')) === cwd || (cwd === '/' && p.lastIndexOf('/') === 0));
  if (touched) nav(cwd);
});

nav(cwd);
