import W, { fs, req, base, VERSION } from '../../os/sdk.js';
import { loadNetwork, loadHostStorage } from './host.js';
import { ACCENTS, TEXT_SIZES, getCssVar, setCssVar, readTheme, setTheme, readA11y, setA11y, generatedBlocks } from '../../os/prefs.js';

W.applyTheme('settings');
const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ tabs */

document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button, section').forEach((x) => x.classList.remove('active'));
  b.classList.add('active');
  $(b.dataset.tab).classList.add('active');
  b.setAttribute('aria-current', 'page');
  document.querySelectorAll('nav button').forEach((x) => { if (x !== b) x.removeAttribute('aria-current'); });
  if (b.dataset.tab === 'storage') { loadStorage(); loadHostStorage(); }
  if (b.dataset.tab === 'network') loadNetwork();
  if (b.dataset.tab === 'updates') loadUpdates();
  if (loaders[b.dataset.tab]) loaders[b.dataset.tab]();
}));

/* ---------------------------------------------------------- live editors */

/*
 * Settings never keeps its own copy of a file. Every change reads the file,
 * changes it and writes it back, one at a time (serial), and the editors
 * reload whenever anyone else (quick settings, the Assistant, Notepad, another
 * Settings window) writes the file. Before, a preset was built from the text
 * in the editor, which could be minutes old, so picking a theme quietly undid
 * whatever had changed since Settings opened.
 */
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

function liveEditor(textarea, path, savedEl, after) {
  let timer = null;
  textarea.addEventListener('input', () => {
    clearTimeout(timer);
    savedEl.textContent = 'Editing...';
    timer = setTimeout(() => serial(async () => {
      timer = null;
      try {
        await fs.write(path, textarea.value);
        savedEl.textContent = `Saved: PUT /fs${path} at ${new Date().toLocaleTimeString()}`;
        if (after) after(textarea.value);
      } catch (e) { savedEl.textContent = `${e.status || ''} ${e.message}`; }
    }), 350);
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); }
  });
  // Reloads the editor from the file, unless you are in the middle of typing in it.
  return async () => {
    if (timer) return;
    const text = await fs.read(path).catch(() => '');
    if (!timer && textarea.value !== text) textarea.value = text;
  };
}

const loadUser = liveEditor($('userCss'), '/etc/user.css', $('userSaved'));
const loadKernel = liveEditor($('kernelCss'), '/etc/kernel.css', $('kernelSaved'), syncMode);

function syncMode(text) {
  const m = text.match(/--wapp-mode:\s*([a-z]+)/);
  const mode = m ? m[1] : 'bundled';
  document.querySelectorAll('input[name=mode]').forEach((r) => { r.checked = r.value === mode; });
  $('phoneMode').value = (text.match(PHONE_RE) || [])[1] || 'auto';
}

/* ------------------------------------------------------------ phone mode */

const PHONE_RE = /--phone-mode:\s*([a-z]+)\s*;/;
$('phoneMode').addEventListener('change', async () => {
  const v = $('phoneMode').value;
  await editKernelCss((t) => (PHONE_RE.test(t) ? t.replace(PHONE_RE, `--phone-mode: ${v};`) : t.replace(/:root\s*\{/, `:root {\n  /* Phone mode: auto | on | off */\n  --phone-mode: ${v};\n`)));
  $('kernelSaved').textContent = v === 'on' ? 'Phone mode on. Your windows have been told to take turns.'
    : v === 'off' ? 'Phone mode off. Windows everywhere, even where they don\'t fit.'
    : 'Phone mode is automatic: on for small touch screens, off for everything else.';
});
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', async () => {
  await editKernelCss((t) => (/--wapp-mode:\s*[a-z]+/.test(t) ? t.replace(/--wapp-mode:\s*[a-z]+/, `--wapp-mode: ${r.value}`) : t.replace(/:root\s*\{/, `:root {\n  --wapp-mode: ${r.value};`)));
  $('kernelSaved').textContent = r.value === 'shared'
    ? 'Shared mode on. New app windows will share this kernel. Your apps are now 2.4 GB lighter and slightly sadder.'
    : 'Bundled mode on. Every app gets its own WOrS again, as nature intended.';
}));

/* --------------------------------------------------------------- presets */

const HEADER = '/* /etc/user.css: loaded into every part of WOrS. Edit freely. */\n';
const PRESETS = {
  'Default': '',
  'WOrS 95': `:root {
  --wors-font: Tahoma, "MS Sans Serif", "Segoe UI", sans-serif;
  --wors-bg: #008080; --wors-fg: #000; --wors-muted: #404040; --wors-accent: #000080; --wors-accent-fg: #fff;
  --wors-surface: #c0c0c0; --wors-surface-2: #c0c0c0; --wors-border: #808080; --wors-radius: 0px;
  --wors-shadow: 1px 1px 0 #000; --wors-window-bg: #c0c0c0; --wors-titlebar-fg: #fff;
  --wors-titlebar-bg: linear-gradient(90deg, #000080, #1084d0);
  --wors-titlebar-inactive-bg: linear-gradient(90deg, #808080, #b5b5b5);
  --wors-taskbar-bg: #c0c0c0; --wors-taskbar-height: 40px; --wors-ok: #008000;
  --wors-panic-bg: #0000aa; --wors-panic-fg: #fff;
  color-scheme: light;
}
.wors-window, .wors-start, .wors-task, .wors-menu, .wors-app button, .wors-win-btn {
  border: 2px outset #fff !important; border-radius: 0 !important;
}
.wors-titlebar { height: 26px; }
.wors-win-btn { background: #c0c0c0; color: #000; width: 22px; height: 18px; font-size: 12px; }
.wors-start { background: #c0c0c0; color: #000; }
.wors-start-logo { background: #000080; color: #fff; border-radius: 0; }
.wors-task-active { border-style: inset !important; box-shadow: none; }
.wors-tray { border: 2px inset #fff; height: 30px; }
.wors-icon-label { color: #fff; text-shadow: none; }
.wors-menu { background: #c0c0c0; backdrop-filter: none; }
.wors-menu-item:hover { background: #000080; color: #fff; }
.wors-app input, .wors-app textarea, .wors-app select { background: #fff; color: #000; border: 2px inset #fff; border-radius: 0; }
body[data-app="terminal"] { --term-bg: #000; --term-fg: #c0c0c0; --term-prompt: #c0c0c0; --term-path: #c0c0c0; }
`,
  'Phosphor': `:root {
  --wors-font: var(--wors-mono);
  --wors-bg: #000; --wors-fg: #33ff66; --wors-muted: #1f9940; --wors-accent: #33ff66; --wors-accent-fg: #000;
  --wors-surface: #000; --wors-surface-2: #001a08; --wors-border: #1f9940; --wors-radius: 0px; --wors-shadow: 0 0 18px #33ff6640;
  --wors-titlebar-bg: #003311; --wors-titlebar-inactive-bg: #000; --wors-titlebar-fg: #33ff66; --wors-taskbar-bg: #000;
  --wors-boot-fg: #33ff66; --wors-panic-fg: #33ff66;
}
* { text-shadow: 0 0 4px #33ff6699; }
body[data-app="terminal"] { --term-bg: #000; --term-fg: #33ff66; --term-prompt: #33ff66; --term-path: #33ff66; }
`,
  'Comic Sans Enterprise': `:root {
  --wors-font: "Comic Sans MS", "Comic Neue", cursive;
  --wors-bg: repeating-linear-gradient(45deg, #ffd1f0 0 40px, #d1f0ff 40px 80px);
  --wors-fg: #3b1f5e; --wors-muted: #7a5c99; --wors-accent: #ff4fb8; --wors-accent-fg: #fff;
  --wors-surface: #fffaf0; --wors-surface-2: #fff0fa; --wors-border: #ffb3e0; --wors-radius: 22px;
  --wors-window-bg: #fffaf0; --wors-titlebar-bg: #ff9ad5; --wors-titlebar-inactive-bg: #ffd1ec; --wors-titlebar-fg: #3b1f5e;
  --wors-taskbar-bg: #ffe0f4; --wors-panic-bg: #ff4fb8; --wors-panic-fg: #fff;
  color-scheme: light;
}
.wors-icon-label { color: #3b1f5e; text-shadow: none; font-weight: 700; }
.wors-window { transform: rotate(-.4deg); }
.wors-focused { transform: none; }
body[data-app="terminal"] { --term-bg: #fffaf0; --term-fg: #3b1f5e; --term-prompt: #ff4fb8; --term-path: #00a0d0; }
`,
  'Frosted Glass': `:root {
  --wors-bg: radial-gradient(800px 500px at 15% 20%, #ff8a5c 0%, transparent 60%), radial-gradient(900px 600px at 85% 30%, #5ce1ff 0%, transparent 55%), radial-gradient(900px 700px at 50% 100%, #8a5cff 0%, transparent 60%), #1a1d33;
  --wors-window-bg: rgba(30, 34, 60, .55); --wors-surface: rgba(30, 34, 60, .55); --wors-surface-2: rgba(255, 255, 255, .08);
  --wors-titlebar-bg: rgba(255, 255, 255, .10); --wors-titlebar-inactive-bg: rgba(255, 255, 255, .04);
  --wors-radius: 16px;
}
.wors-window { backdrop-filter: blur(24px) saturate(1.4); }
`,
};
for (const [name, css] of Object.entries(PRESETS)) {
  const b = document.createElement('button');
  b.textContent = name;
  b.addEventListener('click', async () => {
    // A preset replaces your hand-written CSS but keeps the mode, accent, accessibility and wallpaper settings,
    // as they are in the file now: not as they were when Settings opened.
    await editUserCss((now) => {
      const kept = generatedBlocks(now);
      return HEADER + (css ? `\n/* Preset: ${name} */\n${css}` : '') + (kept ? '\n' + kept : '');
    });
    $('userSaved').textContent = `Applied "${name}". Everything you can see just got restyled by one PUT request.`;
  });
  $('presets').append(b);
}

/* ------------------------------------------------------------- wallpaper */

const WP_RE = /\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/;
$('wallpaper').onclick = () => $('wallpaperInput').click();
$('wallpaperInput').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const ext = (f.name.split('.').pop() || 'png').toLowerCase();
  const path = `/home/user/Pictures/wallpaper.${ext}`;
  await fs.write(path, f, { parents: true });
  await editUserCss((css) => `${css.replace(WP_RE, '')}/* wors:wallpaper */\n:root { --wors-bg: url("${fs.url(path)}?v=${Date.now()}") center / cover no-repeat, #111; }\n/* /wors:wallpaper */\n`);
  $('userSaved').textContent = `Wallpaper saved to ${path} and wired up in /etc/user.css.`;
};
$('noWallpaper').onclick = async () => {
  await editUserCss((css) => css.replace(WP_RE, ''));
  $('userSaved').textContent = 'Wallpaper removed.';
};

/* ---------------------------------------------------------------- backup */

$('backup').onclick = async () => {
  $('backupInfo').textContent = 'Walking the filesystem with GET requests…';
  try {
    const files = await W.walk('/');
    const entries = [];
    for (const f of files) entries.push({ name: f.path.slice(1), blob: await fs.readBlob(f.path) });
    $('backupInfo').textContent = `Compressing ${entries.length} files…`;
    const blob = await W.zip(entries);
    W.download(blob, `wors-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    $('backupInfo').textContent = `Backed up ${entries.length} files (${W.fmtBytes(blob.size)}).`;
  } catch (e) { $('backupInfo').textContent = `${e.status || ''} ${e.message}`; }
};
$('restoreBackup').onclick = () => $('restoreInput').click();
$('restoreInput').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!confirm('Restore this backup? Files in it overwrite files with the same path. Other files are left alone.')) return;
  try {
    const entries = await W.unzip(f);
    let n = 0;
    W.sudo(true);
    try {
      for (const x of entries) {
        await fs.write('/' + x.name.replace(/^\/+/, ''), x.blob, { parents: true });
        if (++n % 10 === 0) $('backupInfo').textContent = `Restored ${n}/${entries.length}…`;
      }
    } finally { W.sudo(false); }
    $('backupInfo').textContent = `Restored ${n} files. Reboot to see everything.`;
  } catch (err) { $('backupInfo').textContent = `Restore failed: ${err.message}`; }
};

/* --------------------------------------------------------------- storage */

async function loadStorage() {
  const j = await (await req('GET', 'sys/meminfo')).json();
  $('storageInfo').innerHTML = `Used: ${W.fmtBytes(j.storage.usedBytes)} of ${W.fmtBytes(j.storage.quotaBytes)}<br>Kernels: ${j.kernels.running} (${j.kernels.bundled} bundled inside apps)<br>Swap: 4 KB of cookies`;
  if (navigator.storage && navigator.storage.persisted) {
    $('persistInfo').textContent = (await navigator.storage.persisted()) ? 'The browser has agreed not to delete your files. Probably.' : 'The browser may delete your files if it runs low on space.';
  }
}
$('persist').onclick = async () => {
  if (!navigator.storage || !navigator.storage.persist) return alert('This browser has no way to ask.');
  const ok = await navigator.storage.persist();
  $('persistInfo').textContent = ok ? 'Granted. Your files are now slightly more permanent.' : 'The browser said no.';
};
$('reset').onclick = async () => {
  if (!confirm('Factory reset deletes every file on this machine, including anything you installed, and reboots.\n\nContinue?')) return;
  W.sudo(true);
  try { await req('POST', 'sys/reset'); } finally { W.sudo(false); }
};

/* ----------------------------------------------------------------- about */

$('aboutText').innerHTML = `WOrS ${VERSION}, the <b>W</b>eb <b>O</b>pe<b>r</b>ating <b>S</b>ystem, by Elf Lord Studios.<br><br>
Kernel: <code>os/kernel.js</code>, running in QuickJS/WebAssembly through a service worker. Machine: <code>${W.esc(W.machine)}</code>.<br>
Executable support: ARMv4T Linux ELF (static or dynamic/PIE with an installed guest linker; ARM and Thumb, soft-float).<br>
Everything is a web app. We took that literally.`;
$('openHome').onclick = () => W.run('browser', { url: base + 'os/home.html' });
$('openKernel').onclick = () => W.run('notepad', { path: '/boot/kernel.js' });


/* ------------------------------------------- appearance, a11y, time, sound */

// `edits` counts changes, so a loadLook() that started reading before one
// doesn't put the old values back in the controls.
let edits = 0;
function editUserCss(fn) {
  edits++;
  return serial(async () => {
    const css = await fs.read('/etc/user.css').catch(() => '');
    const next = fn(css);
    if (next !== css) await fs.write('/etc/user.css', next);
    $('userCss').value = next;
    return next;
  });
}
function editKernelCss(fn) {
  return serial(async () => {
    const css = await fs.read('/etc/kernel.css').catch(() => ':root {\n}\n');
    const next = fn(css);
    if (next !== css) await fs.write('/etc/kernel.css', next);
    $('kernelCss').value = next;
    return next;
  });
}
const setKernel = (name, value, comment) => editKernelCss((css) => setCssVar(css, name, value, comment));
const pressed = (group, attr, value) => group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === value)));

for (const [name, color] of ACCENTS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.dataset.color = color;
  b.title = name;
  b.setAttribute('aria-label', name);
  b.style.background = color;
  b.addEventListener('click', async () => {
    const accent = color === ACCENTS[0][1] ? '' : color;
    await editUserCss((css) => setTheme(css, { ...readTheme(css), accent }));
    loadLook();
  });
  $('accents').append(b);
}
$('modeSeg').querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
  await editUserCss((css) => setTheme(css, { ...readTheme(css), mode: b.dataset.mode }));
  loadLook();
}));
for (const [v, label] of TEXT_SIZES) {
  const o = document.createElement('option');
  o.value = String(v);
  o.textContent = `${label} (${Math.round(v * 100)}%)`;
  $('textSize').append(o);
}
// Each control saves only its own setting, with the value it had when it
// changed (not when the queued write runs, when a reload may have reset it),
// on top of what user.css says: the other controls may still show their
// defaults while the page loads, or old values from a reload.
const saveA11y = (key, value) => editUserCss((css) => setA11y(css, { ...readA11y(css), [key]: value }));
$('textSize').onchange = () => saveA11y('scale', +$('textSize').value);
$('contrast').onchange = () => saveA11y('contrast', $('contrast').checked);
$('motion').onchange = () => saveA11y('motion', $('motion').checked);

async function loadLook() {
  // Read after any edit still queued, and give up if another starts meanwhile:
  // either way the controls would show a choice older than the user's last.
  const before = edits;
  const css = await serial(() => fs.read('/etc/user.css').catch(() => ''));
  if (edits !== before) return;
  const t = readTheme(css);
  pressed($('modeSeg'), 'mode', t.mode);
  const accent = t.accent || ACCENTS[0][1];
  $('accents').querySelectorAll('.swatch').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.color.toLowerCase() === accent.toLowerCase())));
  const a = readA11y(css);
  $('textSize').value = String(a.scale);
  if ($('textSize').value !== String(a.scale)) $('textSize').value = '1';
  $('contrast').checked = a.contrast;
  $('motion').checked = a.motion;
}

async function loadTime() {
  const css = await fs.read('/etc/kernel.css').catch(() => '');
  pressed($('clockSeg'), 'v', getCssVar(css, 'clock-format', '24h'));
  $('clockSeconds').checked = getCssVar(css, 'clock-seconds', 'off') === 'on';
  $('clockDate').checked = getCssVar(css, 'clock-date', 'on') !== 'off';
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* */ }
  const off = -new Date().getTimezoneOffset();
  $('tzInfo').textContent = `${tz || 'Your device\'s time zone'} (UTC${off >= 0 ? '+' : '−'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}:${String(Math.abs(off) % 60).padStart(2, '0')}). WOrS uses your device's.`;
}
$('clockSeg').querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
  await setKernel('clock-format', b.dataset.v, 'Clock: 24h | 12h');
  pressed($('clockSeg'), 'v', b.dataset.v);
}));
$('clockSeconds').onchange = () => setKernel('clock-seconds', $('clockSeconds').checked ? 'on' : 'off', 'Show seconds in the taskbar clock: on | off');
$('clockDate').onchange = () => setKernel('clock-date', $('clockDate').checked ? 'on' : 'off', 'Show the date under the taskbar clock: on | off');

async function loadSound() {
  const css = await fs.read('/etc/kernel.css').catch(() => '');
  $('sounds').checked = getCssVar(css, 'system-sounds', 'on') !== 'off';
  $('volume').value = getCssVar(css, 'volume', '60');
  $('dnd').checked = getCssVar(css, 'do-not-disturb', 'off') === 'on';
}
$('sounds').onchange = () => setKernel('system-sounds', $('sounds').checked ? 'on' : 'off', 'System sounds: on | off');
$('volume').onchange = () => setKernel('volume', $('volume').value, 'System sound volume, 0-100');
$('dnd').onchange = () => setKernel('do-not-disturb', $('dnd').checked ? 'on' : 'off', 'Do not disturb: notifications wait in the notification center. on | off');
$('testSound').onclick = async () => {
  await W.notify('Test notification', 'This is what notifications look like. And sound like.', '🔔');
  $('soundSaved').textContent = $('dnd').checked ? 'Sent. Do not disturb is on, so it went straight to the notification center.' : 'Sent.';
};

async function loadDefaults() {
  const d = await W.defaults.get();
  const rows = Object.entries(d).sort(([a], [b]) => a.localeCompare(b));
  const body = $('defaultsList');
  body.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="3" class="muted">No choices yet: every type opens with the app WOrS picks. Change one from a file\'s Properties.</td>';
    body.append(tr);
  }
  for (const [ext, app] of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td class="mono"></td><td></td><td><button type="button">Reset</button></td>';
    tr.children[0].textContent = '.' + ext;
    tr.children[1].textContent = app;
    tr.querySelector('button').setAttribute('aria-label', `Reset .${ext}`);
    tr.querySelector('button').onclick = async () => { await W.defaults.set('x.' + ext, ''); loadDefaults(); };
    body.append(tr);
  }
}

async function loadAbout() {
  const rows = [['WOrS', `${VERSION} (the Web Operating System)`], ['Machine', W.machine]];
  let host = 'Browser tab (WOrS Lite)';
  try { const b = top.document.body.classList; host = b.contains('wors-electron') ? 'Desktop app (Electron)' : b.contains('wors-bare-metal') ? 'Bare metal (bootable image)' : host; } catch { /* */ }
  rows.push(['Runs on', host], ['Kernel', 'os/kernel.js in QuickJS/WebAssembly, behind a service worker']);
  try {
    const j = await (await req('GET', 'sys/meminfo')).json();
    rows.push(['Storage', `${W.fmtBytes(j.storage.usedBytes)} used of ${W.fmtBytes(j.storage.quotaBytes)}`]);
    rows.push(['Kernels running', `${j.kernels.running} (${j.kernels.bundled} bundled inside apps)`]);
  } catch { /* */ }
  try { rows.push(['Processes', String((await W.proc.list()).length)]); } catch { /* */ }
  rows.push(['Processor', `${navigator.hardwareConcurrency || '?'} cores (borrowed from your browser)`]);
  rows.push(['Display', `${screen.width} × ${screen.height}${devicePixelRatio !== 1 ? ` at ${devicePixelRatio}×` : ''}`]);
  rows.push(['Browser', navigator.userAgent]);
  rows.push(['Language', navigator.language || 'unknown']);
  const dl = $('sysInfo');
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
}
const loaders = { appearance: loadLook, accessibility: loadLook, datetime: loadTime, sound: loadSound, defaults: loadDefaults, about: loadAbout };

loadUser();
loadKernel().then(() => syncMode($('kernelCss').value));
const startTab = document.querySelector(`nav button[data-tab="${W.args.tab}"]`) || document.querySelector('nav button[data-tab="appearance"]');
startTab.click();
W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  const paths = [m.path, m.to];
  if (paths.includes('/etc/user.css')) loadUser();
  if (paths.includes('/etc/kernel.css')) loadKernel().then(() => syncMode($('kernelCss').value));
  if (paths.includes('/etc/user.css') || paths.includes('/etc/kernel.css')) { const a = document.querySelector('nav button.active'); if (a && loaders[a.dataset.tab]) loaders[a.dataset.tab](); }
});

/* --------------------------------------------------------------- updates */

const AUTO_RE = /--auto-update:\s*([a-z]+)\s*;/;
let latestUpdate = null;

async function loadUpdates() {
  const css = await fs.read('/etc/kernel.css').catch(() => '');
  $('autoUpdate').value = (css.match(AUTO_RE) || [])[1] || 'notify';
  checkForUpdates();
}

async function checkForUpdates() {
  $('updateInfo').textContent = 'Checking…  GET /sys/update';
  $('installUpdate').hidden = true;
  $('updateNotes').hidden = true;
  try {
    const u = await W.update.check();
    latestUpdate = u;
    const when = u.latest.published ? u.latest.published.slice(0, 10) : 'unknown date';
    $('updateInfo').textContent = `Running WOrS ${u.current} (${u.host}).\nLatest release: ${u.latest.tag}, ${when}.\n${u.available ? '426 Upgrade Required: an update is available.' : '200 OK: you are up to date.'}`;
    $('installUpdate').hidden = !u.available || !u.canInstall;
    $('installUpdate').textContent = `Install ${u.latest.tag}`;
    if (u.available && u.latest.notes) { $('updateNotes').hidden = false; $('updateNotes').textContent = u.latest.notes; }
    let electron = false;
    try { electron = top.document.body.classList.contains('wors-electron'); } catch { /* not ours */ }
    $('updateHostNote').textContent = u.host === 'browser'
      ? 'This is WOrS Lite: it runs whatever the website serves, so "installing" just fetches the newest kernel from it.'
      : electron
        ? 'In the desktop app, updates are downloaded into the app data folder and used from the next reboot. This updates WOrS, not the Electron app around it.'
        : 'On bare metal, updates are downloaded into /var/lib/wors. On the live USB that lives in memory, so it lasts until you power off, unless Settings > Storage keeps your files.';
  } catch (e) {
    $('updateInfo').textContent = `Couldn't check: ${e.message}`;
  }
}

$('checkUpdate').onclick = checkForUpdates;
$('installUpdate').onclick = async () => {
  $('installUpdate').disabled = true;
  $('updateInfo').textContent += '\nInstalling…  POST /sys/update (sudo)';
  try {
    const r = await W.update.install(latestUpdate && latestUpdate.latest.tag);
    $('updateInfo').textContent += `\n${r.note || 'Installed.'}`;
    $('installUpdate').hidden = true;
    $('rebootUpdate').hidden = !r.reboot;
  } catch (e) {
    $('updateInfo').textContent += `\nFailed: ${e.message}`;
  } finally { $('installUpdate').disabled = false; }
};
$('rebootUpdate').onclick = () => (window.top.wors ? window.top.wors.reboot() : window.top.location.reload());
$('autoUpdate').onchange = async () => {
  const v = $('autoUpdate').value;
  await editKernelCss((css) => (AUTO_RE.test(css) ? css.replace(AUTO_RE, `--auto-update: ${v};`) : css.replace(/:root\s*\{/, `:root {\n  /* Updates: notify | install | off */\n  --auto-update: ${v};\n`)));
};
