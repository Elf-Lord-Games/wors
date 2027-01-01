/*
 * What Writer, Sheets and Slides share: loading the vendored libraries,
 * reading and writing binary files as base64 (strings cross the QuickJS
 * bridge in one piece; bytes would cross as a JSON array of numbers), the
 * Open and Save as dialogs, and the window chrome every document app has
 * (title, dirty state, Ctrl+S/O/P, print).
 */
import W, { fs, norm } from '../../os/sdk.js';
import { loadLib } from './libs.js';

export { W, fs, norm };

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const extOf = (p) => (/\.([^./]+)$/.exec(p || '') || [, ''])[1].toLowerCase();
export const baseName = (p) => (p || '').split('/').pop();
export const dirName = (p) => (p || '').slice(0, (p || '').lastIndexOf('/')) || '/';
export const stem = (p) => baseName(p).replace(/\.[^.]+$/, '');

/* ------------------------------------------------------------- libraries */

async function vendorText(file) {
  const r = await fetch('../office/vendor/' + file);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}: ../office/vendor/${file}`);
  return r.text();
}
/** A vendored library by its global name: 'XLSX', 'mammoth', 'docx', 'JSZip', 'PptxGenJS'. */
export const lib = (name) => loadLib(name, vendorText);

/* ----------------------------------------------------------------- bytes */

/** A Blob (a browser object) as base64, without copying it into QuickJS a byte at a time. */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const s = reader.result; resolve(s.slice(s.indexOf(',') + 1)); };
    reader.onerror = () => reject(new Error('could not read the file'));
    reader.readAsDataURL(blob);
  });
}
export async function readBase64(path) { return blobToBase64(await fs.readBlob(path)); }

/** base64 -> a browser Blob, made by the browser. */
export async function base64ToBlob(b64, mime = 'application/octet-stream') {
  return (await fetch(`data:${mime};base64,${b64}`)).blob();
}
export async function writeBase64(path, b64, mime) { return fs.write(path, await base64ToBlob(b64, mime)); }

export const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odt: 'application/vnd.oasis.opendocument.text',
  csv: 'text/csv', html: 'text/html', md: 'text/markdown', txt: 'text/plain', json: 'application/json',
};

/* --------------------------------------------------------------- dialogs */

const PLACES = [['🏠', 'Home', '/home/user'], ['📄', 'Documents', '/home/user/Documents'], ['🖥️', 'Desktop', '/home/user/Desktop'], ['⬇️', 'Downloads', '/home/user/Downloads']];
const ICON = { dir: '📁', docx: '📘', odt: '📘', doc: '📘', rtf: '📘', xlsx: '📗', xls: '📗', ods: '📗', csv: '📗', tsv: '📗', pptx: '📙', wslides: '📙', html: '🌐', htm: '🌐', md: '📄', txt: '📄', png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', webp: '🖼️', svg: '🖼️', bmp: '🖼️' };

/** A name in dir that nothing has yet: report.docx, then report (2).docx... */
async function freePath(dir, name) {
  const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
  for (let n = 1; ; n++) {
    const p = norm(`${dir}/${n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`}`);
    if (!(await fs.exists(p))) return p;
  }
}

/**
 * The Open / Save as dialog: a small file browser over the WOrS filesystem.
 *   mode 'open': resolves to a path, or null.
 *   mode 'save': resolves to { path, ext }, or null. `formats` is [{ ext, label }].
 * "Upload…" copies a file from the real computer into the folder being shown.
 */
export function fileDialog({ mode = 'open', title, dir = '/home/user/Documents', name = '', exts = [], formats = [], accept = '' } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'office-dialog';
    d.innerHTML = `<form method="dialog">
      <div class="od-head"><strong class="od-title"></strong></div>
      <div class="od-bar"><button type="button" class="od-up" title="Up a folder" aria-label="Up a folder">⬆</button><input class="od-path" aria-label="Folder" spellcheck="false"></div>
      <div class="od-main"><nav class="od-places">${PLACES.map(([i, n, p]) => `<button type="button" data-place="${esc(p)}">${i} ${esc(n)}</button>`).join('')}</nav>
      <ul class="od-list" role="listbox" aria-label="Files"></ul></div>
      ${mode === 'save' ? `<div class="od-save"><label>Name <input class="od-name" spellcheck="false" aria-label="File name"></label>${formats.length > 1 ? `<label>Format <select class="od-format" aria-label="Format">${formats.map((f) => `<option value="${esc(f.ext)}">${esc(f.label)}</option>`).join('')}</select></label>` : ''}</div>` : ''}
      <div class="od-buttons"><button type="button" class="od-upload">Upload from this computer…</button><input type="file" class="od-file" hidden accept="${esc(accept)}"><span class="od-grow"></span>
      <button type="button" class="od-cancel">Cancel</button><button type="button" class="primary od-ok">${mode === 'save' ? 'Save' : 'Open'}</button></div>
      <div class="od-msg" role="status"></div></form>`;
    document.body.append(d);
    const q = (s) => d.querySelector(s);
    q('.od-title').textContent = title || (mode === 'save' ? 'Save as' : 'Open');
    const list = q('.od-list'), pathIn = q('.od-path'), nameIn = q('.od-name'), fmtSel = q('.od-format'), msg = q('.od-msg');
    let cwd = norm(dir), selected = null, done = false;
    const want = () => (mode === 'save' ? [fmtSel ? fmtSel.value : formats[0]?.ext].filter(Boolean) : exts);
    const finish = (value) => { if (done) return; done = true; d.close(); d.remove(); resolve(value); };

    async function show(path) {
      path = norm(path);
      let entries;
      try { entries = await fs.list(path); } catch (e) {
        if (e.status === 404 && path !== '/home/user') return show('/home/user');
        msg.textContent = `${e.status || ''} ${e.message}`; return;
      }
      cwd = path; pathIn.value = path; selected = null;
      const shown = entries.filter((e) => !e.name.startsWith('.') && (e.type === 'dir' || !want().length || want().includes(extOf(e.name)) || (mode === 'open' && !exts.length)));
      list.innerHTML = shown.length ? shown.map((e) => `<li role="option" tabindex="-1" data-name="${esc(e.name)}" data-type="${e.type}"><span class="od-ico">${e.type === 'dir' ? ICON.dir : ICON[extOf(e.name)] || '📄'}</span>${esc(e.name)}</li>`).join('')
        : `<li class="od-empty">${mode === 'open' ? 'No matching files here.' : 'Empty folder.'}</li>`;
      msg.textContent = mode === 'open' && exts.length ? `Showing ${exts.map((x) => '.' + x).join(' ')}` : '';
    }
    function pick(li) {
      for (const x of list.querySelectorAll('li.sel')) x.classList.remove('sel');
      li.classList.add('sel');
      selected = { name: li.dataset.name, type: li.dataset.type };
      if (mode === 'save' && selected.type === 'file') nameIn.value = selected.name.replace(/\.[^.]+$/, '');
    }
    async function ok() {
      if (mode === 'open') {
        if (!selected) { msg.textContent = 'Pick a file first.'; return; }
        if (selected.type === 'dir') return show(cwd + '/' + selected.name);
        return finish(norm(cwd + '/' + selected.name));
      }
      let n = nameIn.value.trim();
      if (!n) { msg.textContent = 'Give it a name.'; return; }
      const ext = want()[0];
      if (ext && extOf(n) !== ext) n = `${n}.${ext}`;
      const p = n.startsWith('/') || n.startsWith('~') ? norm(n) : norm(cwd + '/' + n);
      if (await fs.exists(p) && !confirm(`${baseName(p)} already exists. Replace it?`)) return;
      finish({ path: p, ext: extOf(p) });
    }
    list.addEventListener('click', (e) => { const li = e.target.closest('li[data-name]'); if (li) pick(li); });
    list.addEventListener('dblclick', (e) => {
      const li = e.target.closest('li[data-name]');
      if (!li) return;
      pick(li);
      if (li.dataset.type === 'dir') show(cwd + '/' + li.dataset.name); else ok();
    });
    q('.od-places').addEventListener('click', (e) => { const b = e.target.closest('button[data-place]'); if (b) show(b.dataset.place); });
    q('.od-up').onclick = () => show(cwd.replace(/\/[^/]*$/, '') || '/');
    pathIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); show(pathIn.value); } });
    q('.od-cancel').onclick = () => finish(null);
    q('.od-ok').onclick = ok;
    if (nameIn) {
      nameIn.value = name.replace(/\.[^.]+$/, '');
      nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    }
    if (fmtSel) {
      const initial = formats.find((f) => f.ext === extOf(name));
      if (initial) fmtSel.value = initial.ext;
      fmtSel.onchange = () => show(cwd);
    }
    d.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    q('.od-upload').onclick = () => q('.od-file').click();
    q('.od-file').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const p = await freePath(cwd, file.name);
      try {
        msg.textContent = `PUT ${p}…`;
        await fs.write(p, file);
        if (mode === 'open') return finish(p);
        await show(cwd);
      } catch (err) { msg.textContent = `${err.status || ''} ${err.message}`; }
    };
    d.showModal();
    show(cwd).then(() => (nameIn || list).focus());
  });
}

/* ---------------------------------------------------------- the document */

/**
 * The parts of a document window every office app has. `app` is
 * { name, icon?, onSave(), onOpen(), onPrint(), onNew() }.
 * Returns { path, dirty, edits, saw(), mayReplace(), setPath, markDirty, markClean, status }.
 */
export function documentWindow(app) {
  const state = { path: '', dirty: false, edits: 0, seen: '' };
  const stamp = (st) => (st ? `${st.mtime} ${st.size}` : '');
  const status = (text) => { const s = $('status'); if (s) s.textContent = text; };
  const title = () => {
    const n = state.path ? baseName(state.path) : 'Untitled';
    W.setTitle(`${app.name}: ${n}${state.dirty ? ' •' : ''}`).catch(() => {});
    document.body.classList.toggle('dirty', state.dirty);
    const f = $('file');
    if (f) f.textContent = state.path || 'Not saved yet';
  };
  W.onTrace((r) => { if (r.path && r.path.startsWith('/fs')) status(`${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`); });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); e.shiftKey ? app.onSaveAs() : app.onSave(); }
    else if (k === 'o') { e.preventDefault(); app.onOpen(); }
    else if (k === 'p') { e.preventDefault(); app.onPrint(); }
  });
  return {
    get path() { return state.path; },
    get dirty() { return state.dirty; },
    setPath(p) { state.path = p || ''; title(); },
    /** How many edits there have been: take it before a save, and give it to markClean after, so an edit made meanwhile stays unsaved. */
    get edits() { return state.edits; },
    markDirty() { state.edits++; if (!state.dirty) { state.dirty = true; title(); } },
    markClean(edits = state.edits) { state.dirty = edits !== state.edits; title(); },
    /** Remember the file as it is now (after opening or saving it)... */
    async saw(p, st) { state.seen = stamp(st === undefined ? await fs.stat(p) : st); },
    /** ...and ask before saving over it if something else has changed it since. */
    async mayReplace(p) {
      if (p !== state.path) return true;
      const now = stamp(await fs.stat(p));
      return !now || now === state.seen || confirm(`${baseName(p)} was changed somewhere else since you opened it. Replace it with yours?`);
    },
    status,
    title,
  };
}

/** Ask before throwing away unsaved changes. */
export function okToDiscard(doc) { return !doc.dirty || confirm('Discard your unsaved changes?'); }

/** The browser's print dialog for this window, which can also save a PDF. */
export function printWindow() { __browser.print(); }

/** Report an error the WOrS way: status code first. */
export function fail(doc, e, what = '') {
  const text = `${what ? what + ': ' : ''}${e && e.status ? e.status + ' ' : ''}${e && e.message ? e.message : e}`;
  doc.status(text);
  console.warn(text);
  return text;
}
