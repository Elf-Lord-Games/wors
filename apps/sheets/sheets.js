/*
 * Sheets: a spreadsheet. Formulas are computed by formula.js; files are
 * .xlsx, .xls and .ods (through SheetJS) and .csv/.tsv.
 *
 * The grid only draws the rows you can see (one innerHTML per scroll frame),
 * because every DOM call from QuickJS crosses the bridge to the browser.
 */
import { W, fs, norm, $, esc, extOf, baseName, dirName, stem, lib, readBase64, writeBase64, base64ToBlob, MIME, fileDialog, documentWindow, okToDiscard, printWindow, fail } from '../office/office.js';
import { recalc, display, editText, parseInput, addr, parseAddr, colName, WHY } from './formula.js';
import { newBook, usedSize, fromDelimited, toDelimited, fromSheetJS, toSheetJS, insertOrDelete, movedCell, renameSheet, parseDelimited, DEFAULT_WIDTH } from './workbook.js';

W.applyTheme('sheets');
const OPENS = ['xlsx', 'xlsm', 'xls', 'ods', 'csv', 'tsv'];
const WRITES = ['xlsx', 'ods', 'csv', 'tsv'];
const FORMATS = [
  { ext: 'xlsx', label: 'Excel workbook (.xlsx)' },
  { ext: 'ods', label: 'OpenDocument spreadsheet (.ods)' },
  { ext: 'csv', label: 'CSV, this sheet only (.csv)' },
  { ext: 'tsv', label: 'Tab-separated, this sheet only (.tsv)' },
];
const MAX_ROWS = 1048576, MAX_COLS = 16384;

const grid = $('grid'), table = $('table'), thead = $('thead'), tbody = $('tbody'), colgroup = $('colgroup'), editor = $('editor'), formula = $('formula'), nameBox = $('name');
const doc = documentWindow({ name: 'Sheets', onSave: save, onSaveAs: saveAs, onOpen: openDialog, onPrint: print });

let book = newBook();
let cur = 0;
let active = { r: 0, c: 0 }, anchor = { r: 0, c: 0 };
let editing = null; // { r, c, via: 'cell' | 'bar' }
let undoStack = [], redoStack = [];
let saveSuggestion = '';
let ROW_H = 24, HEAD_W = 46;
let nRows = 100, nCols = 26;

const S = () => book.sheets[cur];
const width = (c) => S().cols[c] || DEFAULT_WIDTH;
const rect = () => ({ r1: Math.min(active.r, anchor.r), r2: Math.max(active.r, anchor.r), c1: Math.min(active.c, anchor.c), c2: Math.max(active.c, anchor.c) });
const clone = (cell) => (cell ? JSON.parse(JSON.stringify(cell)) : null);

function measure() {
  const css = getComputedStyle(document.documentElement);
  ROW_H = parseFloat(css.getPropertyValue('--row-h')) || 24;
  HEAD_W = parseFloat(css.getPropertyValue('--head-w')) || 46;
}

/* --------------------------------------------------------------- drawing */

let frame = 0;
function schedule() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); }

function render() {
  const sheet = S();
  const used = usedSize(sheet);
  nRows = Math.min(MAX_ROWS, Math.max(used.rows + 50, 100, active.r + 30));
  nCols = Math.min(MAX_COLS, Math.max(used.cols + 4, 26, active.c + 4));
  const { r1, r2, c1, c2 } = rect();
  const widths = Array.from({ length: nCols }, (_, c) => width(c));
  colgroup.innerHTML = `<col style="width:${HEAD_W}px">` + widths.map((w) => `<col style="width:${w}px">`).join('');
  table.style.width = HEAD_W + widths.reduce((a, b) => a + b, 0) + 'px';
  thead.innerHTML = '<tr><th class="corner" title="Select everything"></th>' + widths.map((w, c) =>
    `<th class="col${c >= c1 && c <= c2 ? ' hl' : ''}" data-c="${c}">${colName(c)}<div class="rz" data-c="${c}" title="Drag to resize"></div></th>`).join('') + '</tr>';
  const top = grid.scrollTop, height = grid.clientHeight || 600;
  const first = Math.max(0, Math.floor(top / ROW_H) - 6);
  const last = Math.min(nRows, first + Math.ceil(height / ROW_H) + 14);
  let html = first ? `<tr class="spacer" style="height:${first * ROW_H}px"><td colspan="${nCols + 1}"></td></tr>` : '';
  for (let r = first; r < last; r++) {
    html += `<tr><th class="${r >= r1 && r <= r2 ? 'hl' : ''}" data-r="${r}">${r + 1}</th>`;
    for (let c = 0; c < nCols; c++) {
      const cell = sheet.cells[addr(c, r)];
      let cls = '';
      if (cell) cls = cell.e ? 'e' : typeof cell.v === 'number' ? 'n' : typeof cell.v === 'boolean' ? 'b' : '';
      if (r >= r1 && r <= r2 && c >= c1 && c <= c2 && (r1 !== r2 || c1 !== c2)) cls += ' in';
      if (r === active.r && c === active.c) cls += ' act';
      const tip = cell && cell.e && WHY.get(cell) ? ` title="${esc(`${cell.e} ${WHY.get(cell)}`)}"` : '';
      html += `<td data-r="${r}" data-c="${c}"${cls ? ` class="${cls.trim()}"` : ''}${tip}>${cell ? esc(display(cell)) : ''}</td>`;
    }
    html += '</tr>';
  }
  if (last < nRows) html += `<tr class="spacer" style="height:${(nRows - last) * ROW_H}px"><td colspan="${nCols + 1}"></td></tr>`;
  tbody.innerHTML = html;
  if (editing && editing.via === 'cell') placeEditor();
}

function renderBars() {
  const cell = S().cells[addr(active.c, active.r)];
  const { r1, r2, c1, c2 } = rect();
  nameBox.value = r1 === r2 && c1 === c2 ? addr(active.c, active.r) : `${addr(c1, r1)}:${addr(c2, r2)}`;
  if (!editing) formula.value = editText(cell);
  const z = cell && cell.z ? cell.z : '';
  const nf = $('nf');
  nf.value = [...nf.options].some((o) => o.value === z) ? z : '';
  // Sum, average and count of a selection, like the status bar of every spreadsheet.
  let text = '';
  if (r1 !== r2 || c1 !== c2) {
    let sum = 0, count = 0, filled = 0;
    const sheet = S();
    for (const [key, cell] of Object.entries(sheet.cells)) {
      const a = parseAddr(key);
      if (a.r < r1 || a.r > r2 || a.c < c1 || a.c > c2) continue;
      if (cell.v !== null && cell.v !== undefined) filled++;
      if (typeof cell.v === 'number') { sum += cell.v; count++; }
    }
    const f = (n) => display({ v: Math.round(n * 1e10) / 1e10, z: cell && cell.z && !/[yd@]/.test(cell.z) ? cell.z : undefined });
    text = count ? `Sum ${f(sum)} · Average ${f(sum / count)} · Count ${filled}` : `Count ${filled}`;
  } else if (cell && cell.f) text = `${addr(active.c, active.r)} = ${display(cell)}${cell.e && WHY.get(cell) ? ` · ${WHY.get(cell)}` : ''}`;
  $('sel').textContent = text || addr(active.c, active.r);
}

function renderTabs() {
  $('tabs').innerHTML = book.sheets.map((s, i) => `<button class="tab${i === cur ? ' cur' : ''}" role="tab" aria-selected="${i === cur}" data-i="${i}" title="Double-click to rename">${esc(s.name)}</button>`).join('')
    + '<button id="addSheet" title="Add a sheet" aria-label="Add a sheet">+</button><span class="grow" style="flex:1"></span>'
    + '<button data-act="rename" title="Rename this sheet">Rename</button><button data-act="delete" title="Delete this sheet">Delete sheet</button>';
}

function full() { render(); renderBars(); renderTabs(); }

function scrollToActive() {
  const top = active.r * ROW_H, bottom = top + ROW_H;
  const view = grid.clientHeight - ROW_H; // the header row is sticky
  if (top < grid.scrollTop) grid.scrollTop = top;
  else if (bottom > grid.scrollTop + view) grid.scrollTop = bottom - view;
  let left = 0;
  for (let c = 0; c < active.c; c++) left += width(c);
  const right = left + width(active.c), viewW = grid.clientWidth - HEAD_W;
  if (left < grid.scrollLeft) grid.scrollLeft = left;
  else if (right > grid.scrollLeft + viewW) grid.scrollLeft = right - viewW;
}

function select(r, c, extend = false) {
  active = { r: Math.max(0, Math.min(MAX_ROWS - 1, r)), c: Math.max(0, Math.min(MAX_COLS - 1, c)) };
  if (!extend) anchor = { ...active };
  scrollToActive();
  render();
  renderBars();
}

/* --------------------------------------------------------------- editing */

function placeEditor() {
  let left = HEAD_W;
  for (let c = 0; c < editing.c; c++) left += width(c);
  editor.style.left = left + 'px';
  editor.style.top = (editing.r + 1) * ROW_H + 'px';
  editor.style.width = Math.max(width(editing.c), 120) + 'px';
}

function startEdit(text, via = 'cell') {
  editing = { r: active.r, c: active.c, via };
  anchor = { ...active };
  if (via === 'cell') {
    scrollToActive();
    editor.hidden = false;
    placeEditor();
    editor.value = text;
    formula.value = text;
    editor.focus();
    editor.setSelectionRange(text.length, text.length);
  }
}

function commit(text) {
  if (!editing) return;
  const { r, c } = editing;
  editing = null;
  editor.hidden = true;
  // Looking isn't editing: the text shown for a cell can mean something else when typed (007, =1+1 from a CSV).
  setCells(text === editText(S().cells[addr(c, r)]) ? [] : [{ r, c, text }]);
}
function cancel() {
  editing = null;
  editor.hidden = true;
  renderBars();
  grid.focus();
}

/** Change cells, as one undoable step. changes: [{ r, c, text } | { r, c, cell }] */
function setCells(changes, sheetIndex = cur) {
  const sheet = book.sheets[sheetIndex];
  const step = { sheet: sheetIndex, changes: [] };
  for (const ch of changes) {
    const key = addr(ch.c, ch.r);
    const before = clone(sheet.cells[key]);
    let after;
    if (ch.cell !== undefined) after = ch.cell ? clone(ch.cell) : null;
    else {
      const text = ch.text;
      if (text === '' || text === null || text === undefined) after = before && before.z ? { v: null, z: before.z } : null;
      else if (before && before.z === '@' && !text.startsWith('=')) after = { v: text, z: '@' };
      else {
        const p = parseInput(text);
        after = p.f !== undefined ? { f: p.f } : { v: p.v };
        const z = p.z || (before && before.z);
        if (z) after.z = z;
        if (after.v === null && !after.z) after = null;
      }
    }
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (after) sheet.cells[key] = after; else delete sheet.cells[key];
    step.changes.push({ key, before, after: clone(after) });
  }
  if (!step.changes.length) { render(); renderBars(); return; }
  undoStack.push(step);
  redoStack = [];
  recalc(book);
  doc.markDirty();
  render();
  renderBars();
}

/** Structural changes (rows, columns, sheets, sorting) are undone from a snapshot. */
function structural(fn) {
  const before = JSON.stringify({ book, cur });
  fn();
  undoStack.push({ snapshot: before, after: JSON.stringify({ book, cur }) });
  redoStack = [];
  recalc(book);
  doc.markDirty();
  full();
}

function applyStep(step, undo) {
  if (step.snapshot) {
    const s = JSON.parse(undo ? step.snapshot : step.after);
    book = s.book; cur = Math.min(s.cur, book.sheets.length - 1);
  } else {
    cur = step.sheet;
    const sheet = book.sheets[step.sheet];
    for (const ch of undo ? [...step.changes].reverse() : step.changes) {
      const v = undo ? ch.before : ch.after;
      if (v) sheet.cells[ch.key] = clone(v); else delete sheet.cells[ch.key];
    }
    const a = parseAddr(step.changes[0].key);
    active = { r: a.r, c: a.c }; anchor = { ...active };
  }
  recalc(book);
  doc.markDirty();
  scrollToActive();
  full();
}
function undo() { const s = undoStack.pop(); if (!s) return; redoStack.push(s); applyStep(s, true); }
function redo() { const s = redoStack.pop(); if (!s) return; undoStack.push(s); applyStep(s, false); }

/* --------------------------------------------------------------- mouse */

let dragging = false;
grid.addEventListener('mousedown', (e) => {
  const rz = e.target.closest('.rz');
  if (rz) { e.preventDefault(); return startResize(+rz.dataset.c, e.clientX); }
  const td = e.target.closest('td[data-r]');
  const th = e.target.closest('th');
  if (editing && editing.via === 'cell' && e.target !== editor) commit(editor.value);
  if (td) {
    e.preventDefault();
    grid.focus();
    select(+td.dataset.r, +td.dataset.c, e.shiftKey);
    dragging = true;
  } else if (th && th.dataset.c !== undefined) {
    e.preventDefault(); grid.focus();
    anchor = { r: 0, c: e.shiftKey ? anchor.c : +th.dataset.c }; active = { r: Math.max(usedSize(S()).rows - 1, 0), c: +th.dataset.c };
    render(); renderBars();
  } else if (th && th.dataset.r !== undefined) {
    e.preventDefault(); grid.focus();
    anchor = { r: e.shiftKey ? anchor.r : +th.dataset.r, c: 0 }; active = { r: +th.dataset.r, c: Math.max(usedSize(S()).cols - 1, 0) };
    render(); renderBars();
  } else if (th && th.classList.contains('corner')) {
    e.preventDefault(); grid.focus();
    const u = usedSize(S());
    anchor = { r: 0, c: 0 }; active = { r: Math.max(u.rows - 1, 0), c: Math.max(u.cols - 1, 0) };
    render(); renderBars();
  }
});
grid.addEventListener('mouseover', (e) => {
  if (!dragging) return;
  const td = e.target.closest('td[data-r]');
  if (td && (+td.dataset.r !== active.r || +td.dataset.c !== active.c)) { active = { r: +td.dataset.r, c: +td.dataset.c }; render(); renderBars(); }
});
document.addEventListener('mouseup', () => { dragging = false; });
grid.addEventListener('dblclick', (e) => {
  const td = e.target.closest('td[data-r]');
  if (td) startEdit(editText(S().cells[addr(+td.dataset.c, +td.dataset.r)]));
});
grid.addEventListener('scroll', schedule);
window.addEventListener('resize', () => { measure(); schedule(); });

function startResize(c, x0) {
  const w0 = width(c);
  const before = JSON.stringify({ book, cur });
  const move = (e) => { S().cols[c] = Math.max(24, Math.min(800, Math.round(w0 + e.clientX - x0))); schedule(); };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    undoStack.push({ snapshot: before, after: JSON.stringify({ book, cur }) });
    doc.markDirty();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

/* --------------------------------------------------------------- keyboard */

grid.addEventListener('keydown', (e) => {
  if (editing) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const page = Math.max(1, Math.floor(grid.clientHeight / ROW_H) - 2);
  const k = e.key;
  const move = (dr, dc) => { e.preventDefault(); select(active.r + dr, active.c + dc, e.shiftKey); };
  if (k === 'ArrowDown') return move(ctrl ? usedSize(S()).rows - 1 - active.r : 1, 0);
  if (k === 'ArrowUp') return move(ctrl ? -active.r : -1, 0);
  if (k === 'ArrowRight') return move(0, ctrl ? usedSize(S()).cols - 1 - active.c : 1);
  if (k === 'ArrowLeft') return move(0, ctrl ? -active.c : -1);
  if (k === 'PageDown') return move(page, 0);
  if (k === 'PageUp') return move(-page, 0);
  if (k === 'Home') { e.preventDefault(); return select(ctrl ? 0 : active.r, 0, e.shiftKey); }
  if (k === 'End' && ctrl) { e.preventDefault(); const u = usedSize(S()); return select(Math.max(0, u.rows - 1), Math.max(0, u.cols - 1), e.shiftKey); }
  if (k === 'Enter') { e.preventDefault(); return select(active.r + (e.shiftKey ? -1 : 1), active.c); }
  if (k === 'Tab') { e.preventDefault(); return select(active.r, active.c + (e.shiftKey ? -1 : 1)); }
  if (k === 'F2') { e.preventDefault(); return startEdit(editText(S().cells[addr(active.c, active.r)])); }
  if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return clearSelection(); }
  if (k === 'Escape') { anchor = { ...active }; render(); renderBars(); return; }
  if (ctrl && !e.altKey) {
    const l = k.toLowerCase();
    if (l === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (l === 'y') { e.preventDefault(); return redo(); }
    if (l === 'a') { e.preventDefault(); const u = usedSize(S()); anchor = { r: 0, c: 0 }; active = { r: Math.max(0, u.rows - 1), c: Math.max(0, u.cols - 1) }; render(); renderBars(); return; }
    if (l === 'd') { e.preventDefault(); return fill('down'); }
    if (l === 'r') { e.preventDefault(); return fill('right'); }
    return;
  }
  if (k.length === 1 && !e.altKey) { e.preventDefault(); startEdit(k); }
});

editor.addEventListener('keydown', (e) => {
  e.stopPropagation(); // the editor sits inside the grid: its keys aren't the grid's
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    const { r, c } = editing;
    commit(editor.value);
    grid.focus();
    if (e.key === 'Enter') select(r + (e.shiftKey ? -1 : 1), c); else select(r, c + (e.shiftKey ? -1 : 1));
  } else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
});
editor.addEventListener('input', () => { formula.value = editor.value; });

formula.addEventListener('focus', () => {
  if (editing && editing.via === 'cell') { const v = editor.value; editor.hidden = true; editing.via = 'bar'; formula.value = v; return; }
  if (!editing) editing = { r: active.r, c: active.c, via: 'bar' };
});
formula.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    const { r, c } = editing || active;
    if (!editing) editing = { r, c, via: 'bar' };
    commit(formula.value);
    grid.focus();
    if (e.key === 'Enter') select(r + 1, c); else select(r, c + 1);
  } else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
});
formula.addEventListener('blur', () => { if (editing && editing.via === 'bar') { const t = formula.value; commit(t); } });

nameBox.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const [a, b] = nameBox.value.trim().split(':').map(parseAddr);
  if (!a) { doc.status(`400 Bad Request: "${nameBox.value}" isn't a cell, like B12`); return renderBars(); }
  grid.focus();
  select(a.r, a.c);
  if (b) { anchor = { r: a.r, c: a.c }; active = { r: b.r, c: b.c }; render(); renderBars(); }
});

/* ------------------------------------------------------- cell operations */

function clearSelection() {
  const { r1, r2, c1, c2 } = rect();
  const changes = [];
  for (const key of Object.keys(S().cells)) {
    const a = parseAddr(key);
    if (a.r >= r1 && a.r <= r2 && a.c >= c1 && a.c <= c2) changes.push({ r: a.r, c: a.c, text: '' });
  }
  setCells(changes);
}

function fill(dir) {
  const { r1, r2, c1, c2 } = rect();
  const changes = [];
  if (dir === 'down') {
    for (let c = c1; c <= c2; c++) for (let r = r1 + 1; r <= r2; r++) changes.push({ r, c, cell: movedCell(S().cells[addr(c, r1)], r - r1, 0) });
  } else {
    for (let r = r1; r <= r2; r++) for (let c = c1 + 1; c <= c2; c++) changes.push({ r, c, cell: movedCell(S().cells[addr(c1, r)], 0, c - c1) });
  }
  setCells(changes);
}

function setFormat(z) {
  const { r1, r2, c1, c2 } = rect();
  if ((r2 - r1 + 1) * (c2 - c1 + 1) > 20000) { doc.status('413 Payload Too Large: format at most 20,000 cells at a time.'); return; }
  const changes = [];
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
    const cell = clone(S().cells[addr(c, r)]) || { v: null };
    if (z) cell.z = z; else delete cell.z;
    if (cell.v === null && !cell.f && !cell.z) changes.push({ r, c, cell: null }); else changes.push({ r, c, cell });
  }
  setCells(changes);
}
$('nf').onchange = (e) => { setFormat(e.target.value); grid.focus(); };
function decimals(more) {
  const cell = S().cells[addr(active.c, active.r)];
  let z = cell && cell.z ? cell.z : '';
  if (!z || z === 'General') z = more ? '0.0' : '0';
  else if (/\.0+/.test(z)) z = more ? z.replace(/\.(0+)/, '.$10') : z.replace(/\.(0+)/, (m, d) => (d.length > 1 ? '.' + d.slice(1) : ''));
  else if (more && /0/.test(z)) z = z.replace(/0(?!.*0)/, '0.0');
  setFormat(z);
  grid.focus();
}
$('decMore').onclick = () => decimals(true);
$('decLess').onclick = () => decimals(false);

$('sum').onclick = () => {
  const { r1, r2, c1, c2 } = rect();
  const sheet = S();
  const isNum = (r, c) => { const x = sheet.cells[addr(c, r)]; return x && typeof x.v === 'number'; };
  if (r2 > r1 && c1 === c2) {
    setCells([{ r: r2 + 1, c: c1, text: `=SUM(${addr(c1, r1)}:${addr(c1, r2)})` }]);
    return select(r2 + 1, c1);
  }
  let top = active.r;
  while (top > 0 && isNum(top - 1, active.c)) top--;
  if (top < active.r) { setCells([{ r: active.r, c: active.c, text: `=SUM(${addr(active.c, top)}:${addr(active.c, active.r - 1)})` }]); return grid.focus(); }
  let left = active.c;
  while (left > 0 && isNum(active.r, left - 1)) left--;
  if (left < active.c) { setCells([{ r: active.r, c: active.c, text: `=SUM(${addr(left, active.r)}:${addr(active.c - 1, active.r)})` }]); return grid.focus(); }
  startEdit('=SUM(');
};

$('insRow').onclick = () => { const { r1, r2 } = rect(); structural(() => insertOrDelete(book, cur, 'row', r1, r2 - r1 + 1)); grid.focus(); };
$('delRow').onclick = () => { const { r1, r2 } = rect(); structural(() => insertOrDelete(book, cur, 'row', r1, -(r2 - r1 + 1))); anchor = { ...active }; grid.focus(); };
$('insCol').onclick = () => { const { c1, c2 } = rect(); structural(() => insertOrDelete(book, cur, 'col', c1, c2 - c1 + 1)); grid.focus(); };
$('delCol').onclick = () => { const { c1, c2 } = rect(); structural(() => insertOrDelete(book, cur, 'col', c1, -(c2 - c1 + 1))); anchor = { ...active }; grid.focus(); };

function sort(desc) {
  let { r1, r2, c1, c2 } = rect();
  const sheet = S();
  const u = usedSize(sheet);
  if (r1 === r2) {
    // One cell: sort the whole table, keeping a header row in place.
    r1 = 0; r2 = u.rows - 1; c1 = 0; c2 = u.cols - 1;
    const header = Array.from({ length: c2 + 1 }, (_, c) => sheet.cells[addr(c, 0)]).filter(Boolean);
    if (header.length && header.every((x) => typeof x.v === 'string')) r1 = 1;
  }
  if (r2 <= r1) return;
  const key = active.c;
  structural(() => {
    const rows = [];
    for (let r = r1; r <= r2; r++) rows.push({ r, cells: Array.from({ length: c2 - c1 + 1 }, (_, i) => sheet.cells[addr(c1 + i, r)] || null) });
    const val = (row) => row.cells[key - c1]?.v ?? null;
    const rank = (v) => (v === null ? 3 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
    rows.sort((a, b) => {
      const x = val(a), y = val(b);
      if (rank(x) !== rank(y)) return rank(x) - rank(y); // blanks last, either way
      const d = typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }) : x < y ? -1 : x > y ? 1 : 0;
      return desc ? -d : d;
    });
    rows.forEach((row, i) => {
      const r = r1 + i;
      row.cells.forEach((cell, j) => {
        const k = addr(c1 + j, r);
        if (cell) sheet.cells[k] = movedCell(cell, r - row.r, 0); else delete sheet.cells[k];
      });
    });
  });
  grid.focus();
}
$('sortAsc').onclick = () => sort(false);
$('sortDesc').onclick = () => sort(true);
$('undo').onclick = () => { undo(); grid.focus(); };
$('redo').onclick = () => { redo(); grid.focus(); };

/* -------------------------------------------------------------- clipboard */

let clip = null; // { tsv, cells: [[cell]] , r, c } from our own copy
function selectionTsv() {
  const { r1, r2, c1, c2 } = rect();
  const cells = [], lines = [];
  for (let r = r1; r <= r2; r++) {
    const row = [], line = [];
    for (let c = c1; c <= c2; c++) {
      const cell = S().cells[addr(c, r)];
      row.push(clone(cell));
      const t = display(cell);
      line.push(/[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
    }
    cells.push(row); lines.push(line.join('\t'));
  }
  return { tsv: lines.join('\n'), cells, r: r1, c: c1 };
}
document.addEventListener('copy', (e) => {
  if (editing || document.activeElement !== grid) return;
  e.preventDefault();
  clip = selectionTsv();
  e.clipboardData.setData('text/plain', clip.tsv);
  doc.status(`Copied ${nameBox.value}.`);
});
document.addEventListener('cut', (e) => {
  if (editing || document.activeElement !== grid) return;
  e.preventDefault();
  clip = selectionTsv();
  e.clipboardData.setData('text/plain', clip.tsv);
  clearSelection();
});
document.addEventListener('paste', (e) => {
  if (editing || document.activeElement !== grid) return;
  e.preventDefault();
  const text = e.clipboardData.getData('text/plain');
  const changes = [];
  if (clip && text === clip.tsv) {
    clip.cells.forEach((row, i) => row.forEach((cell, j) => changes.push({ r: active.r + i, c: active.c + j, cell: movedCell(cell, active.r - clip.r, active.c - clip.c) })));
  } else {
    parseDelimited(text.replace(/\r?\n$/, ''), '\t').forEach((row, i) => row.forEach((t, j) => changes.push({ r: active.r + i, c: active.c + j, text: t })));
  }
  setCells(changes);
});

/* ------------------------------------------------------------- sheet tabs */

$('tabs').addEventListener('click', async (e) => {
  const tab = e.target.closest('.tab');
  if (tab) { if (editing) commit(editor.value); cur = +tab.dataset.i; active = { r: 0, c: 0 }; anchor = { r: 0, c: 0 }; grid.scrollTop = 0; grid.scrollLeft = 0; full(); grid.focus(); return; }
  if (e.target.id === 'addSheet') {
    let n = book.sheets.length + 1;
    while (book.sheets.some((s) => s.name.toLowerCase() === `sheet${n}`)) n++;
    structural(() => { book.sheets.push({ name: `Sheet${n}`, cells: {}, cols: {} }); cur = book.sheets.length - 1; });
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'rename') rename();
  if (act === 'delete') {
    if (book.sheets.length === 1) { doc.status('409 Conflict: a workbook needs at least one sheet.'); return; }
    if (!confirm(`Delete the sheet "${S().name}"? Formulas that use it will show #REF!.`)) return;
    structural(() => { book.sheets.splice(cur, 1); cur = Math.max(0, cur - 1); });
  }
});
$('tabs').addEventListener('dblclick', (e) => { if (e.target.closest('.tab')) rename(); });
async function rename() {
  const name = (await W.ask('Sheet name:', S().name) || '').trim().replace(/[\\/?*[\]:]/g, '').slice(0, 31);
  if (!name || name === S().name) return;
  if (book.sheets.some((s, i) => i !== cur && s.name.toLowerCase() === name.toLowerCase())) { doc.status(`409 Conflict: there's already a sheet called ${name}.`); return; }
  structural(() => renameSheet(book, cur, name));
}

/* ------------------------------------------------------------------ files */

function setBook(b) {
  book = b; cur = 0; active = { r: 0, c: 0 }; anchor = { r: 0, c: 0 }; undoStack = []; redoStack = [];
  grid.scrollTop = 0; grid.scrollLeft = 0;
  full();
}

async function load(p) {
  p = norm(p);
  const ext = extOf(p);
  doc.status(`Opening ${p}…`);
  try {
    const st = await fs.stat(p);
    let b;
    if (!st || !st.size) b = newBook();
    else if (ext === 'csv' || ext === 'tsv' || ext === 'txt') b = fromDelimited(await fs.read(p), { sep: ext === 'tsv' ? '\t' : undefined, name: stem(p).slice(0, 31) || 'Sheet1' });
    else {
      const XLSX = await lib('XLSX');
      const wb = XLSX.read(await readBase64(p), { type: 'base64', cellFormula: true, cellNF: true, cellStyles: true, cellDates: false });
      b = fromSheetJS(wb, XLSX, { ods: ext === 'ods' });
    }
    setBook(b);
    doc.saw(p, st);
    doc.setPath(WRITES.includes(ext) ? p : '');
    doc.markClean();
    saveSuggestion = WRITES.includes(ext) ? '' : dirName(p) + '/' + stem(p) + '.xlsx';
    doc.status(!st ? `${p} doesn't exist yet. Saving will PUT it into existence.`
      : WRITES.includes(ext) ? `Opened ${p}: ${book.sheets.length} sheet${book.sheets.length > 1 ? 's' : ''}.` : `Opened ${p}. Sheets reads .${ext} but doesn't write it: Save makes an .xlsx.`);
  } catch (e) { fail(doc, e, `Couldn't open ${baseName(p)}`); }
  grid.focus();
}

async function writeTo(p) {
  if (editing) commit(editing.via === 'bar' ? formula.value : editor.value);
  const ext = extOf(p);
  if (!(await doc.mayReplace(p))) return;
  doc.status(`Saving ${p}…`);
  const edits = doc.edits;
  if (ext === 'csv' || ext === 'tsv') {
    await fs.write(p, toDelimited(S(), ext === 'tsv' ? '\t' : ','));
  } else {
    const XLSX = await lib('XLSX');
    const b64 = XLSX.write(toSheetJS(book, XLSX, { ods: ext === 'ods' }), { type: 'base64', bookType: ext, compression: true });
    await writeBase64(p, b64, MIME[ext]);
  }
  await doc.saw(p);
  doc.setPath(p);
  doc.markClean(edits);
  doc.status(`Saved ${p}${(ext === 'csv' || ext === 'tsv') && book.sheets.length > 1 ? ` (only "${S().name}": .${ext} holds one sheet)` : ''}.`);
}
async function save() {
  if (!doc.path || !WRITES.includes(extOf(doc.path))) return saveAs();
  try { await writeTo(doc.path); } catch (e) { fail(doc, e, 'Save failed'); }
}
async function saveAs() {
  const name = doc.path ? baseName(doc.path) : saveSuggestion ? baseName(saveSuggestion) : 'Untitled.xlsx';
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : '/home/user/Documents';
  const r = await fileDialog({ mode: 'save', title: 'Save spreadsheet as', dir, name, formats: FORMATS });
  if (!r) return;
  try { await writeTo(r.path); } catch (e) { fail(doc, e, 'Save failed'); }
}
async function openDialog() {
  if (!okToDiscard(doc)) return;
  const p = await fileDialog({ title: 'Open a spreadsheet', dir: doc.path ? dirName(doc.path) : '/home/user/Documents', exts: OPENS, accept: '.xlsx,.xls,.xlsm,.ods,.csv,.tsv' });
  if (p) await load(p);
}

function print() {
  const sheet = S();
  const u = usedSize(sheet);
  let html = `<h1>${esc(doc.path ? baseName(doc.path) : 'Untitled')} — ${esc(sheet.name)}</h1><table>`;
  for (let r = 0; r < u.rows; r++) {
    html += '<tr>';
    for (let c = 0; c < u.cols; c++) {
      const cell = sheet.cells[addr(c, r)];
      html += `<td${cell && typeof cell.v === 'number' ? ' class="n"' : ''}>${cell ? esc(display(cell)) : ''}</td>`;
    }
    html += '</tr>';
  }
  $('printArea').innerHTML = html + '</table>';
  printWindow();
}

$('new').onclick = () => { if (!okToDiscard(doc)) return; setBook(newBook()); doc.setPath(''); saveSuggestion = ''; doc.markClean(); doc.status('New spreadsheet.'); grid.focus(); };
$('open').onclick = openDialog;
$('save').onclick = save;
$('saveas').onclick = saveAs;
$('print').onclick = print;
$('download').onclick = async () => {
  try {
    const XLSX = await lib('XLSX');
    const name = (doc.path ? stem(doc.path) : 'Untitled') + '.xlsx';
    const b64 = XLSX.write(toSheetJS(book, XLSX), { type: 'base64', bookType: 'xlsx', compression: true });
    W.download(await base64ToBlob(b64, MIME.xlsx), name);
    doc.status(`Downloaded ${name}.`);
  } catch (e) { fail(doc, e, 'Download failed'); }
};

measure();
if (W.args.path) { full(); load(W.args.path); } else { full(); doc.setPath(''); doc.markClean(); grid.focus(); }
