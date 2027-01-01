/*
 * Slides: presentations. Decks are saved as .wslides (JSON), exported as
 * .pptx with PptxGenJS, and .pptx files are imported (text, pictures, shapes,
 * backgrounds, notes). ▶ Present shows them full screen; arrows, space, click.
 */
import { W, fs, norm, $, esc, extOf, baseName, dirName, stem, lib, readBase64, writeBase64, base64ToBlob, blobToBase64, MIME, fileDialog, documentWindow, okToDiscard, printWindow, fail } from '../office/office.js';
import { sanitizeHtml } from '../office/markup.js';
import { hexColor } from '../writer/convert.js';
import { THEMES, themeOf, newDeck, titleSlide, contentSlide, blankSlide, normalizeDeck, deckToPptx, pptxToDeck, slideHtml, newId, W_PX, H_PX } from './deck.js';

W.applyTheme('slides');
const stage = $('stage'), holder = $('holder'), rail = $('rail'), notes = $('notes'), show = $('show');
const doc = documentWindow({ name: 'Slides', onSave: save, onSaveAs: saveAs, onOpen: openDialog, onPrint: print });

let deck = newDeck();
let cur = 0;
let selected = null; // element id
let editing = null; // element id whose text is being edited
let scale = 1;
let saveSuggestion = '';
let history = [], future = [];

const slide = () => deck.slides[cur];
const elById = (id) => slide().els.find((e) => e.id === id);

$('theme').innerHTML = Object.entries(THEMES).map(([k, t]) => `<option value="${k}">${esc(t.name)}</option>`).join('');

/* --------------------------------------------------------------- drawing */

function fit() {
  const w = stage.clientWidth - 32, h = stage.clientHeight - 32;
  scale = Math.max(0.1, Math.min(w / W_PX, h / H_PX));
  holder.style.transform = `scale(${scale}) translate(-50%, -50%)`;
}
function renderStage() { holder.innerHTML = slideHtml(slide(), deck, { selected, editing }); }
function renderRail() {
  rail.innerHTML = deck.slides.map((s, i) => `<button class="thumb${i === cur ? ' cur' : ''}" data-i="${i}" aria-label="Slide ${i + 1}" aria-current="${i === cur}"><span class="n">${i + 1}</span><span class="frame">${slideHtml(s, deck)}</span></button>`).join('');
}
function renderThumb(i = cur) {
  const f = rail.querySelector(`.thumb[data-i="${i}"] .frame`);
  if (f) f.innerHTML = slideHtml(deck.slides[i], deck); else renderRail();
}
function renderProps() {
  const el = selected && elById(selected);
  const t = themeOf(deck);
  $('theme').value = deck.theme;
  $('bg').value = '#' + (hexColor(slide().bg || t.bg) || 'ffffff').toLowerCase();
  $('color').value = '#' + (hexColor(el && el.color || t.fg) || '000000').toLowerCase();
  $('fill').value = '#' + (hexColor(el && el.fill || t.accent) || '000000').toLowerCase();
  $('size').value = el && el.type === 'text' ? String(el.size || '') : '';
  for (const [id, on] of [['bold', el && el.bold], ['italic', el && el.italic], ['underline', el && el.underline], ['alignL', el && el.type === 'text' && (!el.align || el.align === 'left')], ['alignC', el && el.align === 'center'], ['alignR', el && el.align === 'right']]) $(id).classList.toggle('on', !!on);
  if (document.activeElement !== notes) notes.value = slide().notes || '';
}
function renderAll() { fit(); renderStage(); renderRail(); renderProps(); }

/* ------------------------------------------------------------ undo, dirty */

function snapshot() { return JSON.stringify({ deck, cur }); }
/** Every change goes through here: remember the state before it, then redraw. */
function change(fn, { rail: redrawRail = false } = {}) {
  history.push(snapshot());
  if (history.length > 100) history.shift();
  future = [];
  fn();
  doc.markDirty();
  renderStage();
  if (redrawRail) renderRail(); else renderThumb();
  renderProps();
}
function restore(s) { const x = JSON.parse(s); deck = x.deck; cur = Math.min(x.cur, deck.slides.length - 1); selected = null; editing = null; doc.markDirty(); renderAll(); }
function undo() { if (!history.length) return; future.push(snapshot()); restore(history.pop()); }
function redo() { if (!future.length) return; history.push(snapshot()); restore(future.pop()); }

function go(i) {
  finishEditing();
  cur = Math.max(0, Math.min(deck.slides.length - 1, i));
  selected = null;
  renderStage(); renderRail(); renderProps();
  rail.querySelector('.thumb.cur')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/* --------------------------------------------------------- the stage */

let drag = null;
stage.addEventListener('pointerdown', (e) => {
  const handle = e.target.closest('.handle');
  const node = e.target.closest('.el');
  if (editing && node && node.dataset.id === editing) return; // clicks inside the text being edited
  finishEditing();
  if (!node) { selected = null; renderStage(); renderProps(); stage.focus(); return; }
  e.preventDefault();
  stage.focus();
  if (selected !== node.dataset.id) { selected = node.dataset.id; renderStage(); renderProps(); }
  const el = elById(selected);
  drag = { id: el.id, mode: handle ? 'resize' : 'move', x0: e.clientX, y0: e.clientY, el0: { x: el.x, y: el.y, w: el.w, h: el.h }, before: snapshot(), moved: false };
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = (e.clientX - drag.x0) / scale, dy = (e.clientY - drag.y0) / scale;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
  drag.moved = true;
  const el = elById(drag.id);
  if (!el) return;
  if (drag.mode === 'move') { el.x = Math.round(drag.el0.x + dx); el.y = Math.round(drag.el0.y + dy); }
  else { el.w = Math.max(16, Math.round(drag.el0.w + dx)); el.h = Math.max(16, Math.round(drag.el0.h + dy)); }
  const node = holder.querySelector(`.el[data-id="${el.id}"]`);
  if (node) node.style.cssText += `;left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px`;
});
document.addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.moved) { history.push(drag.before); future = []; doc.markDirty(); renderThumb(); }
  drag = null;
});
stage.addEventListener('dblclick', (e) => {
  const node = e.target.closest('.el-text');
  if (!node || editing === node.dataset.id) return;
  startEditing(node.dataset.id);
});

function startEditing(id) {
  selected = id; editing = id;
  renderStage();
  const node = holder.querySelector(`.el[data-id="${id}"]`);
  if (!node) return;
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = document.getSelection();
  sel.removeAllRanges(); sel.addRange(range);
}
function finishEditing() {
  if (!editing) return;
  const id = editing;
  const node = holder.querySelector(`.el[data-id="${id}"]`);
  editing = null;
  const el = elById(id);
  if (node && el) {
    const html = sanitizeHtml(node.innerHTML);
    if (html !== el.html) { history.push(snapshot()); future = []; el.html = html; doc.markDirty(); }
  }
  renderStage();
  renderThumb();
}

stage.addEventListener('keydown', (e) => {
  if (editing) { if (e.key === 'Escape') { e.preventDefault(); finishEditing(); stage.focus(); } return; }
  const ctrl = e.ctrlKey || e.metaKey;
  const el = selected && elById(selected);
  if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (ctrl && e.key.toLowerCase() === 'y') { e.preventDefault(); return redo(); }
  if (ctrl && e.key.toLowerCase() === 'd' && el) { e.preventDefault(); return change(() => { const copy = { ...el, id: newId(), x: el.x + 20, y: el.y + 20 }; slide().els.push(copy); selected = copy.id; }); }
  if (el && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); return deleteElement(); }
  if (el && (e.key === 'Enter' || e.key === 'F2') && el.type === 'text') { e.preventDefault(); return startEditing(el.id); }
  // Typing on a selected text box replaces its text, as in every presentation program. No preventDefault:
  // the key lands in the box, which startEditing has focused with all of its text selected.
  if (el && el.type === 'text' && e.key.length === 1 && !ctrl && !e.altKey) return startEditing(el.id);
  if (el && e.key.startsWith('Arrow')) {
    e.preventDefault();
    const d = e.shiftKey ? 10 : 1;
    return change(() => { if (e.key === 'ArrowLeft') el.x -= d; if (e.key === 'ArrowRight') el.x += d; if (e.key === 'ArrowUp') el.y -= d; if (e.key === 'ArrowDown') el.y += d; });
  }
  if (!el && (e.key === 'PageDown' || e.key === 'ArrowDown' || e.key === 'ArrowRight')) { e.preventDefault(); return go(cur + 1); }
  if (!el && (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'ArrowLeft')) { e.preventDefault(); return go(cur - 1); }
  if (e.key === 'Escape') { selected = null; renderStage(); renderProps(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'F5' && show.hidden) { e.preventDefault(); present(e.shiftKey ? cur : 0); } });

rail.addEventListener('click', (e) => { const t = e.target.closest('.thumb'); if (t) go(+t.dataset.i); });
rail.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); go(cur + 1); rail.querySelector('.thumb.cur')?.focus(); }
  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); go(cur - 1); rail.querySelector('.thumb.cur')?.focus(); }
});
notes.addEventListener('input', () => { slide().notes = notes.value; doc.markDirty(); });
window.addEventListener('resize', () => { fit(); if (!show.hidden) fitShow(); });

/* ------------------------------------------------------------ the toolbar */

// Formatting buttons keep the text selection while editing.
document.querySelector('.office-bar').addEventListener('mousedown', (e) => { if (editing && e.target.closest('button')) e.preventDefault(); });

$('layout').onchange = (e) => {
  const kind = e.target.value;
  e.target.value = '';
  if (!kind) return;
  finishEditing();
  change(() => {
    const s = kind === 'title' ? titleSlide() : kind === 'blank' ? blankSlide() : contentSlide();
    deck.slides.splice(cur + 1, 0, s);
    cur++; selected = null;
  }, { rail: true });
};
$('dup').onclick = () => { finishEditing(); change(() => { const copy = JSON.parse(JSON.stringify(slide())); copy.id = newId(); copy.els.forEach((x) => { x.id = newId(); }); deck.slides.splice(cur + 1, 0, copy); cur++; selected = null; }, { rail: true }); };
$('delSlide').onclick = () => {
  finishEditing();
  change(() => { deck.slides.splice(cur, 1); if (!deck.slides.length) deck.slides.push(blankSlide()); cur = Math.min(cur, deck.slides.length - 1); selected = null; }, { rail: true });
};
$('up').onclick = () => { if (cur > 0) change(() => { const [s] = deck.slides.splice(cur, 1); deck.slides.splice(cur - 1, 0, s); cur--; }, { rail: true }); };
$('down').onclick = () => { if (cur < deck.slides.length - 1) change(() => { const [s] = deck.slides.splice(cur, 1); deck.slides.splice(cur + 1, 0, s); cur++; }, { rail: true }); };

function addElement(el) { finishEditing(); change(() => { slide().els.push(el); selected = el.id; }); stage.focus(); }
$('addText').onclick = () => { const el = { id: newId(), type: 'text', x: 280, y: 220, w: 400, h: 80, html: 'Text', size: 24 }; addElement(el); startEditing(el.id); };
$('addRect').onclick = () => addElement({ id: newId(), type: 'shape', shape: 'rect', x: 380, y: 190, w: 200, h: 140 });
$('addEllipse').onclick = () => addElement({ id: newId(), type: 'shape', shape: 'ellipse', x: 400, y: 190, w: 160, h: 160 });
$('addImage').onclick = async () => {
  const p = await fileDialog({ title: 'Insert a picture', dir: '/home/user/Pictures', exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'], accept: 'image/*' });
  if (!p) return;
  try {
    const ext = extOf(p);
    const src = `data:${{ jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml' }[ext] || 'image/' + ext};base64,${await blobToBase64(await fs.readBlob(p))}`;
    // Ask the browser for the picture's size, then fit it on the slide.
    const size = await new Promise((resolve) => { const img = new Image(); img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight }); img.onerror = () => resolve({ w: 400, h: 300 }); img.src = src; });
    const k = Math.min(1, 640 / size.w, 400 / size.h);
    const w = Math.round(size.w * k), h = Math.round(size.h * k);
    addElement({ id: newId(), type: 'image', x: Math.round((W_PX - w) / 2), y: Math.round((H_PX - h) / 2), w, h, src });
  } catch (e) { fail(doc, e, p); }
};
function deleteElement() { if (!selected) return; change(() => { slide().els = slide().els.filter((x) => x.id !== selected); selected = null; }); }
$('delEl').onclick = deleteElement;
$('front').onclick = () => { const el = selected && elById(selected); if (el) change(() => { slide().els = [...slide().els.filter((x) => x !== el), el]; }); };
$('back').onclick = () => { const el = selected && elById(selected); if (el) change(() => { slide().els = [el, ...slide().els.filter((x) => x !== el)]; }); };

$('theme').onchange = (e) => { finishEditing(); change(() => { deck.theme = e.target.value; }, { rail: true }); };
$('bg').oninput = (e) => change(() => { slide().bg = e.target.value; });

/** Formatting: while editing text, it applies to the selected words; otherwise to the whole box. */
function format(cmd, prop) {
  const el = selected && elById(selected);
  if (editing) { document.execCommand(cmd, false, null); return; }
  if (el && el.type === 'text') change(() => { el[prop] = !el[prop]; });
}
$('bold').onclick = () => format('bold', 'bold');
$('italic').onclick = () => format('italic', 'italic');
$('underline').onclick = () => format('underline', 'underline');
$('bullets').onclick = () => {
  if (editing) { document.execCommand('insertUnorderedList', false, null); return; }
  const el = selected && elById(selected);
  if (!el || el.type !== 'text') return;
  change(() => {
    if (/<li/.test(el.html)) el.html = el.html.replace(/<\/?(ul|ol)>/g, '').replace(/<li>/g, '<div>').replace(/<\/li>/g, '</div>');
    else {
      const lines = el.html.split(/<br\s*\/?>|<\/div>\s*<div[^>]*>|<\/p>\s*<p[^>]*>/).map((l) => l.replace(/<\/?(div|p)[^>]*>/g, '')).filter((l) => l.trim());
      el.html = `<ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>`;
    }
  });
};
const align = (a) => () => { const el = selected && elById(selected); if (el && el.type === 'text') { finishEditing(); change(() => { el.align = a === 'left' ? undefined : a; }); } };
$('alignL').onclick = align('left');
$('alignC').onclick = align('center');
$('alignR').onclick = align('right');
$('size').onchange = (e) => {
  const el = selected && elById(selected);
  if (el && el.type === 'text' && e.target.value) { finishEditing(); change(() => { el.size = +e.target.value; }); }
};
$('color').oninput = (e) => {
  if (editing) { document.execCommand('foreColor', false, e.target.value); return; }
  const el = selected && elById(selected);
  if (el && el.type === 'text') change(() => { el.color = e.target.value; });
};
$('fill').oninput = (e) => { const el = selected && elById(selected); if (el && el.type === 'shape') change(() => { el.fill = e.target.value; }); };

/* ------------------------------------------------------------ the show */

let showing = -1;
function fitShow() {
  const k = Math.min(innerWidth / W_PX, innerHeight / H_PX);
  $('showHolder').style.transform = `scale(${k}) translate(-50%, -50%)`;
}
function showSlide(i) {
  showing = Math.max(0, Math.min(deck.slides.length, i));
  if (showing === deck.slides.length) {
    $('showHolder').innerHTML = '<div class="slide end" style="background:#000;display:grid;place-items:center">End of slide show. Click or press Esc to exit.</div>';
    $('showCount').textContent = '';
  } else {
    $('showHolder').innerHTML = slideHtml(deck.slides[showing], deck, { audience: true });
    $('showCount').textContent = `${showing + 1} / ${deck.slides.length}`;
  }
  show.dataset.slide = String(showing + 1);
}
function present(from = cur) {
  finishEditing();
  show.hidden = false;
  fitShow();
  showSlide(from);
  show.focus();
  // Full screen if the browser allows it; the window otherwise.
  try { const r = document.documentElement.requestFullscreen(); if (r && r.catch) r.catch(() => {}); } catch { /* not allowed here */ }
}
function endShow() {
  if (show.hidden) return;
  show.hidden = true;
  if (document.fullscreenElement) { try { document.exitFullscreen(); } catch { /* fine */ } }
  go(Math.min(showing, deck.slides.length - 1));
  stage.focus();
}
$('present').onclick = () => present(cur);
show.tabIndex = -1;
document.addEventListener('keydown', (e) => {
  if (show.hidden) return;
  const k = e.key;
  if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n', 'N'].includes(k)) { e.preventDefault(); if (showing >= deck.slides.length) endShow(); else showSlide(showing + 1); }
  else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p', 'P'].includes(k)) { e.preventDefault(); showSlide(showing - 1); }
  else if (k === 'Home') { e.preventDefault(); showSlide(0); }
  else if (k === 'End') { e.preventDefault(); showSlide(deck.slides.length - 1); }
  else if (k === 'Escape') { e.preventDefault(); endShow(); }
}, true);
show.addEventListener('click', (e) => {
  if (showing >= deck.slides.length) return endShow();
  // Tap the left third to go back, anywhere else to go on.
  if (e.clientX < innerWidth / 3) showSlide(showing - 1); else showSlide(showing + 1);
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !show.hidden) endShow();
  // requestFullscreen is asynchronous: if the show ended before it was granted, leave full screen again.
  else if (document.fullscreenElement && show.hidden) document.exitFullscreen().catch(() => {});
});

/* ------------------------------------------------------------------ files */

function setDeck(d) {
  deck = d; cur = 0; selected = null; editing = null; history = []; future = [];
  renderAll();
}

async function load(p) {
  p = norm(p);
  const ext = extOf(p);
  doc.status(`Opening ${p}…`);
  try {
    const st = await fs.stat(p);
    if (!st || !st.size) { setDeck(newDeck()); doc.saw(p, st); doc.setPath(ext === 'wslides' ? p : ''); doc.markClean(); doc.status(st ? `${p} is empty: a new presentation.` : `${p} doesn't exist yet.`); return; }
    if (ext === 'pptx') {
      const JSZip = await lib('JSZip');
      const zip = await JSZip.loadAsync(await readBase64(p), { base64: true });
      setDeck(await pptxToDeck(zip));
      doc.setPath('');
      saveSuggestion = dirName(p) + '/' + stem(p) + '.wslides';
      doc.markClean();
      doc.status(`Imported ${p}: ${deck.slides.length} slides (text, pictures, shapes and notes). Save keeps it as .wslides; Export .pptx makes a PowerPoint file.`);
    } else {
      setDeck(normalizeDeck(JSON.parse(await fs.read(p))));
      doc.saw(p, st);
      doc.setPath(p);
      doc.markClean();
      doc.status(`Opened ${p}: ${deck.slides.length} slide${deck.slides.length === 1 ? '' : 's'}.`);
    }
  } catch (e) { fail(doc, e, `Couldn't open ${baseName(p)}`); }
  stage.focus();
}

async function save() {
  finishEditing();
  if (!doc.path) return saveAs();
  try {
    if (!(await doc.mayReplace(doc.path))) return;
    const edits = doc.edits;
    await fs.write(doc.path, JSON.stringify(deck));
    await doc.saw(doc.path);
    doc.markClean(edits);
    doc.status(`Saved ${doc.path}.`);
  } catch (e) { fail(doc, e, 'Save failed'); }
}
async function saveAs() {
  finishEditing();
  const name = doc.path ? baseName(doc.path) : saveSuggestion ? baseName(saveSuggestion) : 'Untitled.wslides';
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : '/home/user/Documents';
  const r = await fileDialog({ mode: 'save', title: 'Save presentation as', dir, name, formats: [{ ext: 'wslides', label: 'WOrS Slides (.wslides)' }] });
  if (!r) return;
  await doc.saw(r.path);
  doc.setPath(r.path);
  await save();
}
async function exportPptx() {
  finishEditing();
  const name = (doc.path ? stem(doc.path) : saveSuggestion ? stem(saveSuggestion) : 'Untitled') + '.pptx';
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : '/home/user/Documents';
  const r = await fileDialog({ mode: 'save', title: 'Export as PowerPoint', dir, name, formats: [{ ext: 'pptx', label: 'PowerPoint (.pptx)' }] });
  if (!r) return;
  try {
    doc.status(`Exporting ${r.path}…`);
    const PptxGenJS = await lib('PptxGenJS');
    const b64 = await deckToPptx(deck, PptxGenJS, { title: stem(r.path) }).write({ outputType: 'base64' });
    await writeBase64(r.path, b64, MIME.pptx);
    doc.status(`Exported ${r.path} (${deck.slides.length} slides).`);
  } catch (e) { fail(doc, e, 'Export failed'); }
}
async function openDialog() {
  if (!okToDiscard(doc)) return;
  const p = await fileDialog({ title: 'Open a presentation', dir: doc.path ? dirName(doc.path) : '/home/user/Documents', exts: ['wslides', 'pptx'], accept: '.pptx,.wslides' });
  if (p) await load(p);
}
function print() {
  finishEditing();
  $('printArea').innerHTML = deck.slides.map((s) => `<div class="print-page">${slideHtml(s, deck, { audience: true })}</div>`).join('');
  printWindow();
}

$('new').onclick = () => { if (!okToDiscard(doc)) return; setDeck(newDeck()); doc.setPath(''); saveSuggestion = ''; doc.markClean(); doc.status('New presentation.'); };
$('open').onclick = openDialog;
$('save').onclick = save;
$('saveas').onclick = saveAs;
$('export').onclick = exportPptx;
$('print').onclick = print;
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !editing && document.activeElement !== notes && !e.altKey) {
    if (e.key.toLowerCase() === 'z' && document.activeElement !== stage) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  }
});

renderAll();
if (W.args.path) load(W.args.path); else { doc.setPath(''); doc.markClean(); }
