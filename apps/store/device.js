/*
 * The App Store's "Installs on your device" section: apps whose files are
 * downloaded into the WOrS filesystem (see install.js and installable.js).
 */
import W, { fmtBytes } from '../../os/sdk.js';
import { INSTALLABLE } from './installable.js';
import { install, installedApps, slugOf, sourceId, sourceUrl } from './install.js';

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
  return el;
};

/**
 * Render the section into `grid`. `status(text)` reports in the status bar,
 * `bundled()` says whether installs get their own WOrS. Returns { render(filter) }.
 */
export function deviceSection(grid, { status, bundled }) {
  let installed = new Map(); // slug -> { path, wapp }
  const busy = new Map(); // slug -> progress text
  let filter = () => true;

  async function refresh() {
    installed = new Map();
    for (const { path, wapp } of await installedApps()) {
      if (wapp.store && wapp.store.id && typeof wapp.entry === 'string' && wapp.entry.startsWith('fs:')) installed.set(wapp.store.id, { path, wapp });
    }
    render();
  }

  function card(app) {
    const slug = slugOf(app);
    const have = installed.get(slug);
    const outdated = have && have.wapp.store.source !== sourceId(app.install);
    const progress = busy.get(slug);
    const src = app.install;
    const where = src.gh ? `github.com/${src.gh}` : `npm: ${src.npm}`;
    const bar = h('div', { class: 'progress', hidden: !progress }, h('i', { style: `width:${progress ? progress.pct : 0}%` }));
    const actions = h('div', { class: 'actions' });
    const btn = (label, cls, fn, attrs = {}) => actions.append(h('button', { type: 'button', class: cls, onclick: fn, ...attrs }, label));
    if (progress) {
      actions.append(h('span', { class: 'size busy', role: 'status' }, progress.text));
    } else if (have) {
      btn('Open', 'primary', () => W.launch(have.path));
      if (outdated) btn('Update', '', () => doInstall(app, 'Updated'));
      btn('Uninstall', 'danger', () => doUninstall(app, have));
      actions.append(h('span', { class: 'size' }, `Installed · ${fmtBytes(have.wapp.store.bytes || 0)}`));
    } else {
      btn('Install', 'primary', () => doInstall(app, 'Installed'), { 'aria-label': `Install ${app.name}` });
      actions.append(h('span', { class: 'size' }, app.size || ''));
    }
    return h('div', { class: 'card device', 'data-slug': slug },
      h('div', { class: 'ico' }, app.icon),
      h('div', { class: 'body' },
        h('div', { class: 'cat' }, h('span', { class: 'kind kind-device' }, '💾 Installs on your device'), ' · ', app.category),
        h('h3', {}, app.name),
        h('p', {}, app.desc),
        h('div', { class: 'meta' },
          h('span', { class: 'pill', title: `${app.name} is distributed under the ${app.license} license by its authors.` }, app.license),
          ' ',
          h('a', { href: '#', title: sourceId(src), onclick: (e) => { e.preventDefault(); W.run('browser', { url: sourceUrl(src) }); } }, where)),
        bar,
        actions));
  }

  function render(f) {
    if (f) filter = f;
    const list = INSTALLABLE.filter(filter);
    grid.replaceChildren(...list.map(card));
    if (!list.length) grid.append(h('p', { class: 'muted none' }, 'No installable apps match.'));
  }

  async function doInstall(app, verb) {
    const slug = slugOf(app);
    const apart = await W.canIsolate();
    if (!apart && !(await W.confirm(`WOrS Lite runs every app on one origin, so ${app.name} will be able to read and change all your files, like the apps WOrS comes with. The desktop app and bare metal keep each app to what you give it.`, { title: `Install ${app.name}?`, ok: 'Install' }))) return;
    busy.set(slug, { pct: 0, text: 'Asking for the file list…' });
    render();
    const b = await bundled();
    try {
      const p = await install(app, {
        bundled: b,
        onProgress: (x) => {
          const pct = x.totalBytes ? (x.bytes / x.totalBytes) * 100 : (x.done / x.total) * 100;
          const text = `${x.done}/${x.total} files · ${fmtBytes(x.bytes)} of ${fmtBytes(x.totalBytes)}`;
          busy.set(slug, { pct, text });
          // Update just this card's bar and text, not the whole grid, many times a second.
          const el = grid.querySelector(`[data-slug="${slug}"]`);
          if (el) {
            el.querySelector('.progress').hidden = false;
            el.querySelector('.progress i').style.width = pct.toFixed(1) + '%';
            const s = el.querySelector('.busy');
            if (s) s.textContent = text;
          }
          status(`GET ${x.via === 'GitHub' ? 'raw.githubusercontent.com' : 'cdn.jsdelivr.net'} … PUT fs/apps/${slug}/${x.file}`);
        },
      });
      busy.delete(slug);
      await refresh();
      status(`${verb} ${app.name} to ${p} from ${sourceId(app.install)}${b ? ', with its own copy of WOrS (2.4 GB)' : ''}. It runs from your disk, offline${apart ? ', on its own origin, and sees only the files you give it' : ''}. It's on your desktop.`);
    } catch (e) {
      busy.delete(slug);
      render();
      status(`${app.name}: ${e.message}`);
    }
  }

  async function doUninstall(app, have) {
    if (!(await W.confirmUninstall(app.name, have.wapp.isolated))) return;
    try {
      const clear = await W.uninstall(have.path);
      status(`Uninstalled ${app.name}: DELETE ${have.path} and ${have.wapp.entry.slice(3).split('/').slice(0, 3).join('/')}/.${clear ? '' : " What it saved in the browser couldn't be cleared."}`);
    } catch (e) { status(`${e.status || ''} ${e.message}`); }
    await refresh();
  }

  W.on((m) => { if (m.type === 'fs-change' && m.machine === W.machine && /^\/apps\/[^/]+\.wapp$/.test(m.path || '') && !busy.size) refresh(); });
  return { refresh, render };
}
