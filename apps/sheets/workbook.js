/*
 * Sheets' workbook model and its conversions, pure JavaScript:
 *
 *   { sheets: [{ name, cells: { A1: { v, f, z, e } }, cols: { 0: 120 } }] }
 *
 * v is the value (number, string, boolean), f a formula without its "=",
 * z a number format ("0.00", "yyyy-mm-dd"), e an error code ("#DIV/0!").
 * cols maps a column index to its width in pixels.
 *
 * .xlsx, .xls and .ods go through SheetJS (passed in as XLSX); .csv and .tsv
 * are parsed here, so a cell in a CSV means what it would if you typed it.
 */
import { parseAddr, addr, colName, recalc, display, editText, parseInput, adjust, shift } from './formula.js';

export const DEFAULT_WIDTH = 100;

export function newBook() { return { sheets: [{ name: 'Sheet1', cells: {}, cols: {} }] }; }

/** The used size of a sheet: { rows, cols }. */
export function usedSize(sheet) {
  let rows = 0, cols = 0;
  for (const k of Object.keys(sheet.cells)) { const a = parseAddr(k); if (a) { rows = Math.max(rows, a.r + 1); cols = Math.max(cols, a.c + 1); } }
  return { rows, cols };
}

/* -------------------------------------------------------------- CSV, TSV */

/** RFC 4180-ish: quoted fields, "" escapes, CRLF or LF. Returns rows of strings. */
export function parseDelimited(text, sep = ',') {
  const rows = [];
  let row = [], field = '', i = 0, quoted = false;
  const s = String(text).replace(/^\ufeff/, '');
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === sep) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Guess , ; or tab from the first lines. */
export function sniffSeparator(text) {
  const head = String(text).split(/\r?\n/).slice(0, 5).join('\n');
  const count = (c) => head.split(c).length;
  return [',', '\t', ';'].sort((a, b) => count(b) - count(a))[0];
}

/** Digits that are a name, not an amount: 02134, +15550100, a 16-digit card number. As numbers they'd be saved as 2134, 15550100 and 1.23457E+15. */
const NOT_A_NUMBER = /^([-+]?0\d[\d.]*|\+\d{7,}|[-+]?\d{16,})$/;

export function fromDelimited(text, { sep, name = 'Sheet1' } = {}) {
  const rows = parseDelimited(text, sep || sniffSeparator(text));
  const sheet = { name, cells: {}, cols: {} };
  rows.forEach((row, r) => row.forEach((field, c) => {
    if (field === '') return;
    // A CSV cell is data, not a formula to run: "=1+1" from a file stays text.
    const cell = field.startsWith('=') ? { v: field } : NOT_A_NUMBER.test(field.trim()) ? { v: field, z: '@' } : parseInput(field);
    if (cell.v === null || cell.v === undefined) return;
    sheet.cells[addr(c, r)] = cell;
  }));
  const book = { sheets: [sheet] };
  recalc(book);
  return book;
}

/** A sheet as CSV (or TSV with sep "\t"): what each cell shows, like Excel's "Save as CSV", but plain numbers in full. */
export function toDelimited(sheet, sep = ',') {
  const { rows, cols } = usedSize(sheet);
  const out = [];
  for (let r = 0; r < rows; r++) {
    const line = [];
    for (let c = 0; c < cols; c++) {
      const cell = sheet.cells[addr(c, r)];
      const t = cell && !cell.e && !cell.z && typeof cell.v === 'number' ? editText({ v: cell.v }) : display(cell);
      line.push(/[",\r\n]/.test(t) || t.includes(sep) || /^\s|\s$/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
    }
    out.push(line.join(sep).replace(new RegExp(`${sep === '\t' ? '\\t' : sep}+$`), ''));
  }
  return out.join('\r\n') + (out.length ? '\r\n' : '');
}

/* ---------------------------------------------------------------- SheetJS */

const ERROR_NUMBERS = { '#NULL!': 0x00, '#DIV/0!': 0x07, '#VALUE!': 0x0f, '#REF!': 0x17, '#NAME?': 0x1d, '#NUM!': 0x24, '#N/A': 0x2a, '#CIRC!': 0x0f };
const ERROR_NAMES = Object.fromEntries(Object.entries(ERROR_NUMBERS).filter(([k]) => k !== '#CIRC!').map(([k, v]) => [v, k]));

const isDateFormat = (z) => /[yd]/i.test(String(z).replace(/"[^"]*"|\\./g, ''));
/*
 * SheetJS reads an .ods date format's numeric month as "mmm"/"mmmm" (a month
 * name) and quotes its separators; it writes a bare "-" or space in one as an error.
 * These two undo and avoid that, so yyyy-mm-dd survives a trip through .ods.
 */
export function fromOdsFormat(z) {
  let s = String(z).replace(/"([-/.: ,])"/g, '$1');
  if (isDateFormat(s)) s = s.replace(/(^|[-/.])(m{3,4})(?=$|[-/.])/g, (m, p, mm) => p + (mm.length === 4 ? 'mm' : 'm'));
  return s;
}
export function toOdsFormat(z) { return isDateFormat(z) ? String(z).replace(/(^|[^"\\])([- ])(?!")/g, '$1"$2"') : z; }

/** A SheetJS workbook -> our model. Formula results the file came with are kept as fallbacks. */
export function fromSheetJS(wb, XLSX, { ods = false } = {}) {
  const book = { sheets: [] };
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name] || {};
    const sheet = { name, cells: {}, cols: {} };
    for (const key of Object.keys(ws)) {
      if (key[0] === '!') continue;
      const c = ws[key];
      const cell = {};
      if (c.f) { cell.f = String(c.f).replace(/^=/, ''); if (c.t !== 'e' && c.v !== undefined) cell.cached = c.t === 'd' ? dateSerial(c.v) : c.v; }
      if (c.t === 'n') cell.v = c.v;
      else if (c.t === 's' || c.t === 'str') cell.v = c.v === '' && !c.f ? null : String(c.v);
      else if (c.t === 'b') cell.v = !!c.v;
      else if (c.t === 'd') { cell.v = dateSerial(c.v); if (!c.z) cell.z = 'yyyy-mm-dd'; }
      else if (c.t === 'e') cell.e = ERROR_NAMES[c.v] || c.w || '#VALUE!';
      else if (c.t === 'z' && !c.f) continue;
      if (c.z && c.z !== 'General') cell.z = ods ? fromOdsFormat(c.z) : String(c.z);
      if ((cell.v === null || cell.v === undefined) && !cell.f && !cell.e) continue;
      sheet.cells[key.replace(/\$/g, '')] = cell;
    }
    for (const [i, col] of (ws['!cols'] || []).entries()) {
      if (!col) continue;
      const px = col.wpx || (col.wch ? Math.round(col.wch * 7 + 5) : col.width ? Math.round(col.width * 7 + 5) : 0);
      if (px && Math.abs(px - DEFAULT_WIDTH) > 2) sheet.cols[i] = Math.max(24, Math.min(800, px));
    }
    book.sheets.push(sheet);
  }
  if (!book.sheets.length) book.sheets.push({ name: 'Sheet1', cells: {}, cols: {} });
  recalc(book);
  return book;
}
function dateSerial(d) {
  const t = d instanceof Date ? d.getTime() : Date.parse(d);
  return (t - Date.UTC(1899, 11, 30)) / 86400000;
}

/** Our model -> a SheetJS workbook, with formulas and their current results. */
export function toSheetJS(book, XLSX, { ods = false } = {}) {
  recalc(book);
  const wb = XLSX.utils.book_new();
  for (const sheet of book.sheets) {
    const ws = {};
    let maxR = 0, maxC = 0;
    for (const [key, cell] of Object.entries(sheet.cells)) {
      const a = parseAddr(key);
      if (!a) continue;
      let out;
      if (cell.e) out = { t: 'e', v: ERROR_NUMBERS[cell.e] ?? 0x0f, w: cell.e };
      else if (typeof cell.v === 'number') out = { t: 'n', v: cell.v };
      else if (typeof cell.v === 'boolean') out = { t: 'b', v: cell.v };
      else if (cell.v === null || cell.v === undefined) out = cell.f ? { t: 'n', v: 0 } : null;
      else out = { t: 's', v: String(cell.v) };
      if (!out) continue;
      if (cell.f) out.f = cell.f;
      if (cell.z && cell.z !== '@') out.z = ods ? toOdsFormat(cell.z) : cell.z;
      ws[key] = out;
      maxR = Math.max(maxR, a.r); maxC = Math.max(maxC, a.c);
    }
    ws['!ref'] = `A1:${addr(maxC, maxR)}`;
    const widths = Object.entries(sheet.cols || {});
    if (widths.length) {
      const cols = [];
      for (const [i, px] of widths) cols[+i] = { wpx: px, wch: Math.max(1, Math.round((px - 5) / 7)) };
      for (let i = 0; i < cols.length; i++) if (!cols[i]) cols[i] = { wpx: DEFAULT_WIDTH, wch: 13 };
      ws['!cols'] = cols;
    }
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
  }
  return wb;
}

/* ------------------------------------------------- rows and columns */

/**
 * Insert (count > 0) or delete (count < 0) rows or columns at `at` in sheet
 * number `index`. Cells move, column widths move, and every formula in the
 * book is rewritten to keep pointing at the same cells.
 */
export function insertOrDelete(book, index, axis, at, count) {
  const sheet = book.sheets[index];
  const cells = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const a = parseAddr(key);
    let { r, c } = a;
    const i = axis === 'row' ? r : c;
    if (count < 0 && i >= at && i < at - count) continue; // deleted
    if (i >= at) { if (axis === 'row') r += count; else c += count; }
    cells[addr(c, r)] = cell;
  }
  sheet.cells = cells;
  if (axis === 'col') {
    const cols = {};
    for (const [i, w] of Object.entries(sheet.cols || {})) {
      const n = +i;
      if (count < 0 && n >= at && n < at - count) continue;
      cols[n >= at ? n + count : n] = w;
    }
    sheet.cols = cols;
  }
  for (const s of book.sheets) {
    for (const cell of Object.values(s.cells)) {
      if (cell.f) cell.f = adjust(cell.f, s.name, sheet.name, axis, at, count);
    }
  }
  recalc(book);
}

/** A copied cell, pasted dr rows and dc columns away: its formula's relative references move. */
export function movedCell(cell, dr, dc) {
  if (!cell) return null;
  const out = { ...cell };
  delete out.cached;
  if (out.f) out.f = shift(out.f, dr, dc);
  return out;
}

/** Rename a sheet, and the references to it in every formula. */
export function renameSheet(book, index, name) {
  const old = book.sheets[index].name;
  const re = new RegExp(`(^|[^A-Za-z0-9_.'])(?:'${old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "''")}'|${/^[A-Za-z_][A-Za-z0-9_.]*$/.test(old) ? old.replace(/\./g, '\\.') : '\\u0000'})!`, 'gi');
  const quoted = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !parseAddr(name) ? name : `'${name.replace(/'/g, "''")}'`;
  for (const s of book.sheets) for (const cell of Object.values(s.cells)) {
    if (cell.f) cell.f = cell.f.replace(re, (m, p) => `${p}${quoted}!`);
  }
  book.sheets[index].name = name;
  recalc(book);
}

export { colName, addr, parseAddr };
