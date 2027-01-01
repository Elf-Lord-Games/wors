import W, { fs, req, base, VERSION } from '../../os/sdk.js';
import { appId } from '../../os/appid.js';
import { loadNetwork, loadHostStorage } from './host.js';
import {
  ACCENTS, TEXT_SIZES, getCssVar, setCssVar, readTheme, setTheme, readA11y, setA11y, THEMES_DIR, SNIPPETS_DIR, SCRIPTS_FILE,
  SHORTCUTS_FILE, STARTUP_FILE, SHELL_VARS, readShell, setShell, themeMeta, setThemeMeta, makeTheme, activeTheme, setActiveTheme,
  snippetInfo, sha256, parseStartup, readAsk, ASK_LEVELS,
} from '../../os/prefs.js';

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
let pending = 0; // writes queued or running: while there are any, the controls show what you chose, not the file
const serial = (fn) => {
  pending++;
  const run = () => Promise.resolve().then(fn).finally(() => { pending--; });
  return (queue = queue.then(run, run));
};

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
/* ---------------------------------------------------------------- themes */

// The presets above are where /etc/themes starts: written once, the first time it doesn't exist.
async function seedThemes() {
  if (await fs.exists(THEMES_DIR)) return;
  await fs.mkdir(THEMES_DIR, { parents: true });
  for (const [name, css] of Object.entries(PRESETS)) await fs.write(W.themes.path(slugOf(name)), makeTheme(name, css));
}
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'snippet';

let editing = null; // the theme file in the editor
let previewFrom = null; // user.css before a preview, to go back to
const say = (t) => { $('themeSaved').textContent = t; };
const undoToast = (msg, undo) => W.toast(msg, { title: 'Settings', actions: [{ label: 'Undo', action: undo }] });

async function useTheme(slug, name) {
  const before = await W.themes.switch(slug);
  say(slug ? `Using "${name}". One PUT /fs/etc/user.css.` : 'No theme: just /etc/user.css.');
  undoToast(slug ? `Switched to the ${name} theme.` : 'Switched off the theme.', () => fs.write('/etc/user.css', before));
  loadThemes();
}

function themeRow({ slug, name, path, active, author }) {
  const row = document.createElement('div');
  row.className = 'theme';
  row.setAttribute('role', 'listitem');
  row.dataset.theme = slug;
  row.setAttribute('aria-current', String(!!active));
  const label = document.createElement('span');
  label.className = 'theme-name';
  label.textContent = name;
  if (active || author) { const sm = document.createElement('small'); sm.textContent = [active && 'in use', author && `by ${author}`].filter(Boolean).join(' · '); label.append(sm); }
  row.append(label);
  const btn = (text, fn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.setAttribute('aria-label', `${text} ${name}`);
    b.onclick = () => Promise.resolve(fn()).catch((e) => say(`${e.status || ''} ${e.message}`));
    row.append(b);
  };
  if (!path) { if (!active) btn('Use', () => useTheme('', name)); return row; }
  if (!active) btn('Use', () => useTheme(slug, name));
  if (!active) btn('Preview', async () => {
    if (previewFrom === null) previewFrom = await fs.read('/etc/user.css').catch(() => '');
    await W.themes.switch(slug);
    $('previewBar').hidden = false;
    $('previewText').textContent = `Previewing ${name}. Everything you see is using it.`;
    loadThemes();
  });
  btn('Edit', () => editTheme(slug, name));
  btn('Duplicate', async () => {
    const copy = `${name} copy`;
    const to = await W.themes.freeSlug(copy);
    const css = await fs.read(path);
    await fs.write(W.themes.path(to), setThemeMeta(css, { ...themeMeta(css, slug), name: copy }));
    say(`Made "${copy}".`);
    await loadThemes();
    editTheme(to, copy);
  });
  btn('Rename', async () => {
    const next = await W.ask('New name for this theme:', name);
    if (!next || next === name) return;
    const to = await W.themes.freeSlug(next);
    const css = await fs.read(path);
    await fs.write(W.themes.path(to), setThemeMeta(css, { ...themeMeta(css, slug), name: next }));
    // Whether it's in use now, from the file: this row may have been drawn mid-preview.
    await editUserCss((u) => (activeTheme(u) === slug ? setActiveTheme(u, to) : u));
    await fs.rm(path);
    if (editing === path) editing = W.themes.path(to);
    say(`Renamed to "${next}" (${W.themes.path(to)}).`);
    loadThemes();
  });
  btn('Export', async () => {
    const css = await fs.read(path);
    const assets = `${THEMES_DIR}/${slug}`;
    if (await fs.exists(assets)) {
      // A theme with its own pictures and sounds goes out as a zip: the .css and its folder.
      const entries = [{ name: `${slug}.css`, blob: new Blob([css], { type: 'text/css' }) }];
      for (const f of await W.walk(assets)) entries.push({ name: f.path.slice(THEMES_DIR.length + 1), blob: await fs.readBlob(f.path) });
      W.download(await W.zip(entries), `${slug}.zip`);
    } else W.download(new Blob([css], { type: 'text/css' }), `${slug}.css`);
    say(`Exported ${name}.`);
  });
  btn('Delete', async () => {
    const before = await fs.read('/etc/user.css').catch(() => '');
    if (active) await W.themes.switch('');
    const trashed = await W.trash(path);
    if (editing === path) { editing = null; $('themeCss').value = ''; }
    undoToast(`Moved the ${name} theme to the Trash.`, async () => { await W.restoreFromTrash(trashed); await fs.write('/etc/user.css', before); });
    say(`Moved ${path} to the Trash.`);
    loadThemes();
  });
  return row;
}

async function loadThemes() {
  await seedThemes();
  const list = await W.themes.list();
  const active = await W.themes.active();
  const rows = [themeRow({ slug: '', name: 'No theme (just /etc/user.css)', active: !active })];
  for (const t of list) rows.push(themeRow({ ...t, active: t.slug === active }));
  $('themeList').replaceChildren(...rows);
  if (!editing && active) editTheme(active, (list.find((t) => t.slug === active) || {}).name || active);
}

async function editTheme(slug, name) {
  editing = W.themes.path(slug);
  $('themeEditTitle').textContent = `Edit ${name} (${editing})`;
  $('themeCss').value = await fs.read(editing).catch(() => '');
}
let themeTimer = null;
$('themeCss').addEventListener('input', () => {
  clearTimeout(themeTimer);
  const path = editing;
  if (!path) return;
  themeTimer = setTimeout(() => serial(async () => {
    themeTimer = null;
    await fs.write(path, $('themeCss').value);
    say(`Saved: PUT /fs${path} at ${new Date().toLocaleTimeString()}`);
  }), 350);
});
$('keepPreview').onclick = () => { previewFrom = null; $('previewBar').hidden = true; say('Kept.'); loadThemes(); };
$('endPreview').onclick = async () => {
  if (previewFrom !== null) await fs.write('/etc/user.css', previewFrom);
  previewFrom = null;
  $('previewBar').hidden = true;
  loadThemes();
};
$('newTheme').onclick = async () => {
  const name = await W.ask('Name your theme:', 'My theme');
  if (!name) return;
  const slug = await W.themes.freeSlug(name);
  await fs.write(W.themes.path(slug), makeTheme(name, `/* ${name}: change anything. The Assistant's theming guide lists every --wors-* property. */\n:root {\n  --wors-accent: #ff4fb8;\n}\n`), { parents: true });
  await loadThemes();
  editTheme(slug, name);
  say(`Made ${W.themes.path(slug)}. Press Use to switch to it.`);
};
$('importTheme').onclick = () => $('importInput').click();
$('importInput').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    let css;
    let assets = [];
    if (/\.zip$/i.test(f.name)) {
      const entries = await W.unzip(f);
      const main = entries.find((x) => /^[^/]+\.css$/.test(x.name));
      if (!main) throw new Error('that zip has no theme .css at its top level');
      css = await main.blob.text();
      assets = entries.filter((x) => x !== main && x.name.includes('/') && !x.name.endsWith('/'));
    } else css = await f.text();
    const name = themeMeta(css, f.name.replace(/\.(css|zip)$/i, '')).name;
    const slug = await W.themes.freeSlug(name);
    // A theme's pictures and sounds live in /etc/themes/<slug>/; its CSS points at them as "<slug>/...".
    const old = assets.length ? assets[0].name.split('/')[0] : '';
    if (old && old !== slug) css = css.split(`${old}/`).join(`${slug}/`);
    await fs.write(W.themes.path(slug), setThemeMeta(css, themeMeta(css, name)), { parents: true });
    for (const a of assets) await fs.write(`${THEMES_DIR}/${slug}/${a.name.split('/').slice(1).join('/')}`, a.blob, { parents: true });
    say(`Imported "${name}" as ${W.themes.path(slug)}${assets.length ? ` with ${assets.length} files` : ''}. Press Use to switch to it.`);
    loadThemes();
  } catch (err) { say(`Import failed: ${err.message}`); }
};
$('toThemes').onclick = (e) => { e.preventDefault(); document.querySelector('nav button[data-tab="themes"]').click(); };

/* ------------------------------------------------------ desktop & taskbar */

const SHELL_LABELS = {
  bottom: 'Bottom', top: 'Top', '36px': 'Small', '46px': 'Medium', '56px': 'Large', list: 'List', grid: 'Grid of icons',
  '0px': 'Square', '6px': 'Slightly rounded', '10px': 'Rounded', '16px': 'Very rounded', none: 'None', right: 'Right', left: 'Left',
  'minimize maximize close': 'Minimize, maximize, close', 'close minimize maximize': 'Close, minimize, maximize', close: 'Close only', show: 'Show', hide: 'Hide',
};
for (const [key, { values, label }] of Object.entries(SHELL_VARS)) {
  const row = document.createElement('div');
  row.className = 'setting';
  row.innerHTML = '<span><b></b><small></small></span><select></select>';
  row.querySelector('b').textContent = label;
  row.querySelector('small').textContent = `--wors-${key}`;
  const sel = row.querySelector('select');
  sel.id = `shell-${key}`;
  sel.setAttribute('aria-label', label);
  for (const v of ['', ...values]) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v ? SHELL_LABELS[v] || 'Soft' : "Theme's choice";
    sel.append(o);
  }
  sel.onchange = async () => {
    const value = sel.value;
    await editUserCss((css) => setShell(css, { ...readShell(css), [key]: value }));
    $('shellSaved').textContent = `${label}: ${sel.value ? sel.selectedOptions[0].textContent : "the theme's choice"}. Saved in /etc/user.css.`;
  };
  $('shellCard').append(row);
}

function jsonEditor(textarea, path, parse, format) {
  let timer = null;
  textarea.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => serial(async () => {
      timer = null;
      let text;
      try { text = format(textarea.value); } catch (e) { $('shellSaved').textContent = `Not saved yet: ${e.message}`; return; }
      await fs.write(path, text, { parents: true });
      $('shellSaved').textContent = `Saved: PUT /fs${path}`;
    }), 500);
  });
  return async () => { if (!timer) textarea.value = parse(await fs.read(path).catch(() => '')); };
}
const loadStartup = jsonEditor($('startup'), STARTUP_FILE, (t) => parseStartup(t).join('\n'),
  (v) => JSON.stringify(v.split('\n').map((x) => x.trim()).filter(Boolean), null, 2) + '\n');
const loadShortcuts = jsonEditor($('shortcuts'), SHORTCUTS_FILE, (t) => t || '{\n}\n', (v) => { JSON.parse(v || '{}'); return v; });

const readScripts = async () => { try { return (await fs.readJson(SCRIPTS_FILE)) || {}; } catch { return {}; } };
async function loadSnippetList() {
  const files = (await fs.list(SNIPPETS_DIR).catch(() => [])).filter((e) => e.type !== 'dir').map((e) => snippetInfo(e.name)).filter(Boolean);
  const approved = await readScripts();
  const rows = [];
  for (const sn of files.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${SNIPPETS_DIR}/${sn.file}`;
    const title = sn.kind === 'css' ? `${sn.name}.css` : sn.file;
    const row = document.createElement('div');
    row.className = 'snippet';
    row.setAttribute('role', 'listitem');
    const label = document.createElement('span');
    label.className = 'theme-name';
    label.textContent = title;
    row.append(label);
    let on = sn.on;
    if (sn.kind === 'js') {
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = 'code'; row.append(tag);
      on = !!approved[sn.file];
      if (on && approved[sn.file] !== (await sha256(await fs.read(path).catch(() => '')))) { on = false; label.textContent += ' (changed since you turned it on, so it is off)'; }
    }
    const edit = document.createElement('button');
    edit.type = 'button'; edit.textContent = 'Edit'; edit.setAttribute('aria-label', `Edit ${title}`);
    edit.onclick = () => W.run('notepad', { path });
    const sw = document.createElement('input');
    sw.type = 'checkbox'; sw.className = 'switch'; sw.checked = !!on; sw.setAttribute('aria-label', `${title} on`);
    sw.onchange = () => serial(async () => {
      if (sn.kind === 'css') {
        await fs.move(path, `${SNIPPETS_DIR}/${sn.name}.css${sw.checked ? '' : '.off'}`);
      } else if (sw.checked) {
        const text = await fs.read(path);
        const ok = await W.confirm(`${sn.file} is JavaScript. Turned on, it runs in the WOrS shell now and every time you sign in, with full access to your files and apps. Only turn on code you wrote or trust.\n\n${text.length > 600 ? text.slice(0, 600) + '…' : text}`, { title: 'Run this code?', ok: 'Turn on and run', danger: true });
        if (!ok) { sw.checked = false; return; }
        const a = await readScripts();
        a[sn.file] = await sha256(text);
        await fs.write(SCRIPTS_FILE, JSON.stringify(a, null, 2) + '\n', { parents: true });
      } else {
        const a = await readScripts();
        delete a[sn.file];
        await fs.write(SCRIPTS_FILE, JSON.stringify(a, null, 2) + '\n', { parents: true });
        $('shellSaved').textContent = `${sn.file} is off. Whatever it already did lasts until you sign in again.`;
      }
      loadSnippetList();
    });
    row.append(edit, sw);
    rows.push(row);
  }
  if (!rows.length) { const p = document.createElement('p'); p.textContent = 'No snippets yet.'; rows.push(p); }
  $('snippetList').replaceChildren(...rows);
}
async function newSnippet(kind) {
  const name = await W.ask(`Name the ${kind.toUpperCase()} snippet:`, kind === 'css' ? 'bigger-titles' : 'hello');
  if (!name) return;
  const file = `${slugOf(name)}.${kind}`;
  const path = `${SNIPPETS_DIR}/${file}`;
  if (!(await fs.exists(path)) && !(await fs.exists(`${path}.off`))) {
    await fs.write(path, kind === 'css' ? '/* A CSS snippet: loads after /etc/user.css, everywhere. */\n.wors-titlebar { height: 40px; }\n'
      : `// A JS snippet. It runs in the WOrS shell when you sign in, once you turn it on in Settings.\n// \`document\` is the desktop and \`wors\` the window manager.\nwors.toast('Hello from ${path}');\n`, { parents: true });
  }
  await loadSnippetList();
  W.run('notepad', { path });
}
$('newCssSnippet').onclick = () => newSnippet('css');
$('newJsSnippet').onclick = () => newSnippet('js');

async function loadShellTab() {
  const mine = readShell(await fs.read('/etc/user.css').catch(() => ''));
  for (const key of Object.keys(SHELL_VARS)) $(`shell-${key}`).value = mine[key] || '';
  await Promise.all([loadStartup(), loadShortcuts(), loadSnippetList()]);
}

/* ------------------------------------------------------------- assistant */

async function loadAsk() {
  const level = readAsk(await fs.read('/etc/kernel.css').catch(() => ''));
  document.querySelectorAll('input[name=ask]').forEach((r) => { r.checked = r.value === level; });
}
document.querySelectorAll('input[name=ask]').forEach((r) => r.addEventListener('change', async () => {
  if (!ASK_LEVELS.includes(r.value)) return;
  await setKernel('assistant-ask', r.value, 'What the Assistant asks about before doing it: everything | destructive | nothing');
  $('askSaved').textContent = { everything: 'The Assistant will ask before every change.', destructive: "The Assistant will ask only before things that can't be undone.", nothing: 'The Assistant will just do it. (JS snippets still ask.)' }[r.value];
}));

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

const SECRETS_LIST = '.wors-secrets.json';
$('backup').onclick = async () => {
  $('backupInfo').textContent = 'Walking the filesystem with GET requests…';
  try {
    const withSecrets = $('backupSecrets').checked;
    const found = await W.walk('/', { includeDirs: true });
    const all = found.filter((f) => f.type !== 'dir');
    const files = all.filter((f) => withSecrets || !f.secret);
    const entries = [];
    for (const f of files) entries.push({ name: f.path.slice(1), blob: await fs.readBlob(f.path) });
    const parents = new Set(found.map((f) => f.path.slice(0, f.path.lastIndexOf('/'))));
    for (const f of found) if (f.type === 'dir' && !parents.has(f.path)) entries.push({ name: f.path.slice(1) + '/', blob: new Blob([]) }); // an empty folder
    const secrets = files.filter((f) => f.secret).map((f) => f.path);
    if (secrets.length) entries.push({ name: SECRETS_LIST, blob: new Blob([JSON.stringify(secrets, null, 2)]) }); // so a restore keeps them secret
    $('backupInfo').textContent = `Compressing ${files.length} files…`;
    const blob = await W.zip(entries);
    W.download(blob, `wors-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    const left = all.length - files.length;
    $('backupInfo').textContent = `Backed up ${files.length} files (${W.fmtBytes(blob.size)})${left ? `, leaving out ${left} keys and tokens` : ''}.`;
  } catch (e) { $('backupInfo').textContent = `${e.status || ''} ${e.message}`; }
};
$('restoreBackup').onclick = () => $('restoreInput').click();
$('restoreInput').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!confirm('Restore this backup? Files in it overwrite files with the same path. Other files are left alone.')) return;
  try {
    const damaged = [];
    let entries = await W.unzip(f, { dirs: true, damaged });
    if (damaged.includes(SECRETS_LIST)) throw new Error('its list of keys and tokens is damaged, and without it they would come back readable by any app. Nothing was restored.');
    const list = entries.find((x) => x.name === SECRETS_LIST);
    const secrets = new Set(list ? JSON.parse(await list.blob.text()) : []);
    entries = entries.filter((x) => x !== list);
    let n = 0;
    W.sudo(true);
    try {
      for (const x of entries) {
        const path = '/' + x.name.replace(/^\/+/, '');
        if (x.dir) { if (!(await fs.exists(path))) await fs.mkdir(path, { parents: true }); continue; }
        await fs.write(path, x.blob, { parents: true, secret: secrets.has(path) });
        if (++n % 10 === 0) $('backupInfo').textContent = `Restored ${n}/${entries.length}…`;
      }
    } finally { W.sudo(false); }
    $('backupInfo').textContent = `Restored ${n} files.${damaged.length ? ` Damaged in this backup, and not restored: ${W.someOf(damaged)}.` : ''} Reboot to see everything.`;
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
/** Mode and accent: in the active theme's file, or in user.css when there is no theme. */
function editLook(fn) {
  edits++;
  return serial(async () => {
    const file = await W.themes.lookFile();
    const css = await fs.read(file).catch(() => '');
    const next = fn(css);
    if (next !== css) await fs.write(file, next);
    if (file === editing) $('themeCss').value = next;
    return next;
  });
}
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
    await editLook((css) => setTheme(css, { ...readTheme(css), accent }));
    loadLook();
  });
  $('accents').append(b);
}
$('modeSeg').querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
  await editLook((css) => setTheme(css, { ...readTheme(css), mode: b.dataset.mode }));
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
  const [css, look] = await serial(async () => {
    const userCss = await fs.read('/etc/user.css').catch(() => '');
    return [userCss, await fs.read(await W.themes.lookFile()).catch(() => '')];
  });
  if (edits !== before) return;
  const t = readTheme(look);
  $('modeNote').hidden = !activeTheme(css);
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

/** Every installed isolated app and what it has been given, from /etc/grants/<app>.json. */
async function loadAppPerms() {
  const apart = await W.canIsolate();
  if (!apart) $('appPermsHow').textContent = 'WOrS Lite runs every app on one origin, so the apps you install can read and change all your files. The desktop app and bare metal keep each app to its own files, plus what you give it.';
  const rows = []; // swapped in at the end, so two loads at once don't mix
  const apps = [];
  for (const e of await fs.list('/apps').catch(() => [])) {
    if (!e.name.endsWith('.wapp')) continue;
    const w = await fs.readJson('/apps/' + e.name).catch(() => null);
    const id = w && w.isolated && appId(w.entry);
    if (id) apps.push({ name: w.name, icon: w.icon || '📦', id });
  }
  const row = (cells, button) => {
    const tr = document.createElement('tr');
    for (const c of cells) { const td = document.createElement('td'); td.textContent = c; tr.append(td); }
    const td = document.createElement('td');
    if (button) td.append(button);
    tr.append(td);
    rows.push(tr);
  };
  if (!apps.length) row(['No installed apps. The apps WOrS comes with are part of the system and can use every file.', '']);
  for (const app of apps.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = `/etc/grants/${app.id}.json`;
    const paths = (await fs.readJson(file).catch(() => ({}))).paths || {};
    const entries = Object.entries(paths);
    if (!entries.length) row([`${app.icon} ${app.name}`, apart ? 'Only its own files' : 'Everything (WOrS Lite)']);
    for (const [path, mode] of entries) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Revoke';
      b.setAttribute('aria-label', `Revoke ${app.name}'s access to ${path}`);
      b.onclick = async () => {
        delete paths[path];
        await fs.write(file, JSON.stringify({ paths }, null, 2) + '\n');
        loadAppPerms();
      };
      row([`${app.icon} ${app.name}`, `${path} (${mode === 'rw' ? 'read and change' : 'read'})`], b);
    }
  }
  $('appPermsList').replaceChildren(...rows);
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
const loaders = { themes: loadThemes, shell: loadShellTab, assistantPrefs: loadAsk, appearance: loadLook, accessibility: loadLook, datetime: loadTime, sound: loadSound, defaults: loadDefaults, appPerms: loadAppPerms, about: loadAbout };

loadUser();
loadKernel().then(() => syncMode($('kernelCss').value));
const startTab = document.querySelector(`nav button[data-tab="${W.args.tab}"]`) || document.querySelector('nav button[data-tab="appearance"]');
startTab.click();
W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  // Our own writes come back as fs-change too. Redrawing from the file then would undo a click made since;
  // the last write's own fs-change redraws once nothing is pending.
  if (pending) return;
  const paths = [m.path, m.to];
  if (paths.includes('/etc/user.css')) loadUser();
  if (paths.includes('/etc/kernel.css')) loadKernel().then(() => syncMode($('kernelCss').value));
  const themesChanged = paths.some((p) => p && (p === THEMES_DIR || p.startsWith(THEMES_DIR + '/')));
  if (themesChanged && editing && paths.includes(editing) && !themeTimer) fs.read(editing).then((t) => { if ($('themeCss').value !== t) $('themeCss').value = t; }, () => {});
  const shellChanged = paths.some((p) => p && (p.startsWith(SNIPPETS_DIR) || p === STARTUP_FILE || p === SHORTCUTS_FILE));
  if (paths.includes('/etc/user.css') || paths.includes('/etc/kernel.css') || themesChanged || shellChanged) { const a = document.querySelector('nav button.active'); if (a && loaders[a.dataset.tab]) loaders[a.dataset.tab](); }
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
