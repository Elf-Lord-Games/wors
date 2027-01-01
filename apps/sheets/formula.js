/*
 * The Sheets formula engine: =SUM(A1:A3)*2 and friends.
 *
 * parse() turns a formula (without its "=") into a tree, evaluate() runs the
 * tree against a workbook, and stringify() turns a tree back into text, which
 * is how copying a formula moves its references (shift) and how inserting a
 * row keeps the formulas below it pointing at the same cells (adjust).
 *
 * Values are numbers, strings, booleans, null (an empty cell) and FormulaError.
 * Dates are Excel serial numbers (days since 1899-12-30), like in .xlsx files.
 * Pure JavaScript: no DOM, so it runs in QuickJS, in Node's tests, anywhere.
 */

export class FormulaError {
  constructor(code) { this.code = code; }
  toString() { return this.code; }
}
export const ERR = {
  DIV0: new FormulaError('#DIV/0!'), VALUE: new FormulaError('#VALUE!'), REF: new FormulaError('#REF!'),
  NAME: new FormulaError('#NAME?'), NA: new FormulaError('#N/A'), NUM: new FormulaError('#NUM!'), CIRC: new FormulaError('#CIRC!'),
};
const ERROR_CODES = Object.fromEntries(Object.values(ERR).map((e) => [e.code, e]));
export const isError = (v) => v instanceof FormulaError;

/* ------------------------------------------------------------- addresses */

export function colName(c) {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export function colIndex(name) {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
/** "B3" -> { c: 1, r: 2 }, or null. */
export function parseAddr(a) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(a).trim());
  return m ? { c: colIndex(m[1]), r: +m[2] - 1 } : null;
}
export const addr = (c, r) => colName(c) + (r + 1);

/* ------------------------------------------------------------- tokenizer */

const FUNC_RE = /^[A-Za-z_][A-Za-z0-9_.]*(?=\s*\()/;
const CELL_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/;
const COLS_RE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(])/;
const ROWS_RE = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![0-9])/;

function tokenize(src) {
  const out = [];
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    const rest = s.slice(i);
    let m;
    if (ch === '"') {
      let j = i + 1, v = '';
      for (;;) {
        if (j >= s.length) throw new SyntaxError('unterminated string');
        if (s[j] === '"') { if (s[j + 1] === '"') { v += '"'; j += 2; continue; } break; }
        v += s[j++];
      }
      out.push({ t: 'str', v }); i = j + 1; continue;
    }
    if (ch === '#') {
      const code = Object.keys(ERROR_CODES).find((c) => rest.toUpperCase().startsWith(c));
      if (!code) throw new SyntaxError('unknown error literal');
      out.push({ t: 'err', v: code }); i += code.length; continue;
    }
    // A sheet prefix: Sheet2!A1 or 'My sheet'!A1
    let sheet = null;
    if (ch === "'") {
      let j = i + 1, v = '';
      for (;;) {
        if (j >= s.length) throw new SyntaxError('unterminated sheet name');
        if (s[j] === "'") { if (s[j + 1] === "'") { v += "'"; j += 2; continue; } break; }
        v += s[j++];
      }
      if (s[j + 1] !== '!') throw new SyntaxError('expected ! after sheet name');
      sheet = v; i = j + 2;
    } else if ((m = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(rest))) {
      sheet = m[1]; i += m[0].length;
    }
    const r2 = s.slice(i);
    if (sheet !== null || !FUNC_RE.test(r2)) {
      if ((m = COLS_RE.exec(r2))) {
        out.push({ t: 'range', sheet, c1: colIndex(m[2]), r1: 0, c2: colIndex(m[4]), r2: 1048575, ac1: !!m[1], ar1: true, ac2: !!m[3], ar2: true, whole: 'cols' });
        i += m[0].length; continue;
      }
      if ((m = ROWS_RE.exec(r2))) {
        out.push({ t: 'range', sheet, c1: 0, r1: +m[2] - 1, c2: 16383, r2: +m[4] - 1, ac1: true, ar1: !!m[1], ac2: true, ar2: !!m[3], whole: 'rows' });
        i += m[0].length; continue;
      }
      if ((m = CELL_RE.exec(r2))) {
        const a = { t: 'ref', sheet, c: colIndex(m[2]), r: +m[4] - 1, ac: !!m[1], ar: !!m[3] };
        i += m[0].length;
        const m2 = /^\s*:\s*(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/.exec(s.slice(i));
        if (m2) {
          out.push({ t: 'range', sheet, c1: a.c, r1: a.r, ac1: a.ac, ar1: a.ar, c2: colIndex(m2[2]), r2: +m2[4] - 1, ac2: !!m2[1], ar2: !!m2[3] });
          i += m2[0].length;
        } else out.push(a);
        continue;
      }
      if (sheet !== null) throw new SyntaxError('expected a cell after ' + sheet + '!');
    }
    if ((m = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(r2))) { out.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue; }
    if ((m = FUNC_RE.exec(r2))) { out.push({ t: 'fn', v: m[0].toUpperCase() }); i += m[0].length; continue; }
    if ((m = /^(TRUE|FALSE)(?![A-Za-z0-9_])/i.exec(r2))) { out.push({ t: 'bool', v: m[1].toUpperCase() === 'TRUE' }); i += m[0].length; continue; }
    if ((m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(r2))) { out.push({ t: 'name', v: m[0] }); i += m[0].length; continue; }
    if ((m = /^(<>|<=|>=|[-+*/^&=<>%(),;:])/.exec(r2))) { out.push({ t: 'op', v: m[0] === ';' ? ',' : m[0] }); i += m[0].length; continue; }
    throw new SyntaxError(`unexpected "${ch}"`);
  }
  return out;
}

/* ---------------------------------------------------------------- parser */

const BIN = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };

/** Parse a formula (no leading "="). Throws SyntaxError on nonsense. */
export function parse(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => toks[p] && toks[p].t === 'op' && toks[p].v === v;
  function expr(minPrec = 0) {
    let left = unary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || !(t.v in BIN)) break;
      const prec = BIN[t.v];
      if (prec < minPrec) break;
      p++;
      // Everything is left-associative, ^ included: in Excel 2^3^2 is 64.
      const right = expr(prec + 1);
      left = { t: 'bin', op: t.v, a: left, b: right };
    }
    return left;
  }
  // Negation binds tighter than ^, so -2^2 is 4, as in Excel.
  function unary() {
    if (isOp('-') || isOp('+')) { const op = toks[p++].v; return { t: 'un', op, a: unary() }; }
    let node = primary();
    while (isOp('%')) { p++; node = { t: 'pct', a: node }; }
    return node;
  }
  function primary() {
    const t = toks[p++];
    if (!t) throw new SyntaxError('formula ends too soon');
    if (t.t === 'num' || t.t === 'str' || t.t === 'bool') return { t: t.t, v: t.v };
    if (t.t === 'err') return { t: 'err', v: t.v };
    if (t.t === 'ref' || t.t === 'range') return t;
    if (t.t === 'name') return { t: 'name', v: t.v };
    if (t.t === 'fn') {
      if (!isOp('(')) throw new SyntaxError('expected (');
      p++;
      const args = [];
      if (isOp(')')) { p++; return { t: 'fn', name: t.v, args }; }
      for (;;) {
        if (isOp(',') || isOp(')')) args.push({ t: 'blank' });
        else args.push(expr());
        if (isOp(',')) { p++; continue; }
        if (isOp(')')) { p++; break; }
        throw new SyntaxError('expected , or )');
      }
      return { t: 'fn', name: t.v, args };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = expr();
      if (!isOp(')')) throw new SyntaxError('expected )');
      p++;
      return { t: 'paren', a: e };
    }
    throw new SyntaxError(`unexpected ${t.v ?? t.t}`);
  }
  const tree = expr();
  if (p < toks.length) throw new SyntaxError(`unexpected ${toks[p].v ?? toks[p].t}`);
  return tree;
}

/* ------------------------------------------------------------ stringify */

const quoteSheet = (s) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(s) && !parseAddr(s) ? s : `'${s.replace(/'/g, "''")}'`);
const sheetPrefix = (s) => (s === null || s === undefined ? '' : quoteSheet(s) + '!');
const refText = (c, r, ac, ar) => (c < 0 || r < 0 ? '#REF!' : `${ac ? '$' : ''}${colName(c)}${ar ? '$' : ''}${r + 1}`);

export function stringify(n) {
  switch (n.t) {
    case 'num': return String(n.v);
    case 'str': return '"' + n.v.replace(/"/g, '""') + '"';
    case 'bool': return n.v ? 'TRUE' : 'FALSE';
    case 'err': return n.v;
    case 'blank': return '';
    case 'name': return n.v;
    case 'ref': return n.c < 0 || n.r < 0 ? '#REF!' : sheetPrefix(n.sheet) + refText(n.c, n.r, n.ac, n.ar);
    case 'range':
      if (n.c1 < 0 || n.r1 < 0 || n.c2 < 0 || n.r2 < 0) return '#REF!';
      if (n.whole === 'cols') return `${sheetPrefix(n.sheet)}${n.ac1 ? '$' : ''}${colName(n.c1)}:${n.ac2 ? '$' : ''}${colName(n.c2)}`;
      if (n.whole === 'rows') return `${sheetPrefix(n.sheet)}${n.ar1 ? '$' : ''}${n.r1 + 1}:${n.ar2 ? '$' : ''}${n.r2 + 1}`;
      return sheetPrefix(n.sheet) + refText(n.c1, n.r1, n.ac1, n.ar1) + ':' + refText(n.c2, n.r2, n.ac2, n.ar2);
    case 'fn': return `${n.name}(${n.args.map(stringify).join(',')})`;
    case 'paren': return `(${stringify(n.a)})`;
    case 'un': return n.op + stringify(n.a);
    case 'pct': return stringify(n.a) + '%';
    case 'bin': return stringify(n.a) + n.op + stringify(n.b);
    default: throw new Error('cannot stringify ' + n.t);
  }
}

function mapRefs(n, f) {
  if (!n || typeof n !== 'object') return n;
  if (n.t === 'ref' || n.t === 'range') return f({ ...n });
  const out = { ...n };
  if (n.a) out.a = mapRefs(n.a, f);
  if (n.b) out.b = mapRefs(n.b, f);
  if (n.args) out.args = n.args.map((x) => mapRefs(x, f));
  return out;
}

/** A formula copied dr rows down and dc columns right: relative references move, $absolute ones don't. */
export function shift(src, dr, dc) {
  try {
    return stringify(mapRefs(parse(src), (n) => {
      if (n.t === 'ref') { if (!n.ac) n.c += dc; if (!n.ar) n.r += dr; return n; }
      if (n.whole !== 'rows') { if (!n.ac1) n.c1 += dc; if (!n.ac2) n.c2 += dc; }
      if (n.whole !== 'cols') { if (!n.ar1) n.r1 += dr; if (!n.ar2) n.r2 += dr; }
      return n;
    }));
  } catch { return src; }
}

/**
 * Rows or columns were inserted (count > 0) or deleted (count < 0) at index `at`
 * of sheet `sheetName`. Rewrites a formula on sheet `home` so its references
 * still point at the same cells; references to deleted cells become #REF!.
 */
export function adjust(src, home, sheetName, axis, at, count) {
  try {
    return stringify(mapRefs(parse(src), (n) => {
      const target = n.sheet === null || n.sheet === undefined ? home : n.sheet;
      if (target !== sheetName) return n;
      const move = (i) => {
        if (i < at) return i;
        if (count < 0 && i < at - count) return -1;
        return i + count;
      };
      if (n.t === 'ref') {
        if (axis === 'row') n.r = move(n.r); else n.c = move(n.c);
        return n;
      }
      const lo = axis === 'row' ? 'r1' : 'c1', hi = axis === 'row' ? 'r2' : 'c2';
      if ((axis === 'row' && n.whole === 'cols') || (axis === 'col' && n.whole === 'rows')) return n;
      let a = n[lo], b = n[hi];
      if (count > 0) { if (a >= at) a += count; if (b >= at) b += count; }
      else {
        const end = at - count; // first index after the deleted block
        if (a >= at && b < end) { a = -1; b = -1; } else {
          if (a >= end) a += count; else if (a >= at) a = at;
          if (b >= end) b += count; else if (b >= at) b = at - 1;
        }
      }
      n[lo] = a; n[hi] = b;
      return n;
    }));
  } catch { return src; }
}

/* ------------------------------------------------------------ evaluation */

const isRange = (v) => v && v.t === 'rangeval';
const isNum = (v) => typeof v === 'number';

/** A value as a number, the way arithmetic sees it. */
export function toNumber(v) {
  if (isError(v)) return v;
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (isRange(v)) return toNumber(v.rows[0]?.[0] ?? null);
  const s = String(v).trim().replace(/,/g, '');
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?%?$/.test(s)) return s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s);
  const d = parseDate(s);
  if (d !== null) return d;
  return ERR.VALUE;
}
export function toText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return formatGeneral(v);
  if (isRange(v)) return toText(v.rows[0]?.[0] ?? null);
  return String(v);
}
function toBool(v) {
  if (isError(v)) return v;
  if (typeof v === 'boolean') return v;
  if (v === null || v === undefined || v === '') return false;
  if (typeof v === 'number') return v !== 0;
  if (isRange(v)) return toBool(v.rows[0]?.[0] ?? null);
  const s = String(v).toUpperCase();
  if (s === 'TRUE') return true;
  if (s === 'FALSE') return false;
  return ERR.VALUE;
}

/** Numbers the way a General-formatted cell shows them: at most 10 significant digits, no float noise. */
export function formatGeneral(n) {
  if (!Number.isFinite(n)) return n > 0 ? '#NUM!' : '#NUM!';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const a = Math.abs(n);
  if (a !== 0 && (a >= 1e11 || a < 1e-9)) return n.toExponential(5).replace(/\.?0+e/, 'E').replace('E+', 'E+').toUpperCase();
  return String(parseFloat(n.toPrecision(10)));
}

/* Dates: Excel serial numbers, 1900 date system (day 60 is the fake 1900-02-29). */
const EPOCH = Date.UTC(1899, 11, 30);
export function dateToSerial(y, m, d) { return (Date.UTC(y, m - 1, d) - EPOCH) / 86400000; }
export function serialToDate(n) {
  const t = new Date(EPOCH + Math.floor(n) * 86400000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
}
/** "2026-12-13", "12/13/2026", "2026-12-13 14:30" -> serial, or null. */
export function parseDate(s) {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  let y, mo, d, hh = 0, mm = 0, ss = 0;
  if (m) { [y, mo, d] = [+m[1], +m[2], +m[3]]; hh = +(m[4] || 0); mm = +(m[5] || 0); ss = +(m[6] || 0); }
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) { [mo, d, y] = [+m[1], +m[2], +m[3]]; }
  else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (serialToDate(dateToSerial(y, mo, d)).d !== d) return null; // February 31st
  return dateToSerial(y, mo, d) + (hh * 3600 + mm * 60 + ss) / 86400;
}

function flatten(args, { keepText = false } = {}) {
  const out = [];
  for (const a of args) {
    if (isRange(a)) for (const row of a.rows) for (const v of row) out.push({ v, direct: false });
    else out.push({ v: a, direct: true });
  }
  return keepText ? out : out;
}
/** The numbers in some arguments, Excel-style: text and blanks in ranges are skipped, typed-in text must be a number. */
function numbers(args) {
  const out = [];
  for (const { v, direct } of flatten(args)) {
    if (isError(v)) throw v;
    if (direct) {
      if (v === null) continue;
      const n = toNumber(v);
      if (isError(n)) throw n;
      out.push(n);
    } else if (isNum(v)) out.push(v);
  }
  return out;
}
const num1 = (v) => { const n = toNumber(v); if (isError(n)) throw n; return n; };
const text1 = (v) => { if (isError(v)) throw v; return toText(v); };
const bool1 = (v) => { const b = toBool(v); if (isError(b)) throw b; return b; };

function compare(a, b) {
  // Excel order: numbers < text < booleans; text compares case-insensitively.
  const rank = (v) => (v === null ? 0 : typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3);
  if (a === null && typeof b === 'string') a = '';
  if (b === null && typeof a === 'string') b = '';
  if (a === null && typeof b === 'number') a = 0;
  if (b === null && typeof a === 'number') b = 0;
  if (a === null && typeof b === 'boolean') a = false;
  if (b === null && typeof a === 'boolean') b = false;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'string') { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** "=5", ">3", "<>x", "a*" -> a predicate, like SUMIF and COUNTIF want. */
function criterion(c) {
  if (typeof c === 'number' || typeof c === 'boolean') return (v) => v === c || (typeof c === 'number' && typeof v === 'string' && v.trim() !== '' && Number(v) === c);
  const s = toText(c);
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(s);
  const op = m[1] || '=', rhs = m[2];
  const n = rhs.trim() !== '' && !isNaN(Number(rhs)) ? Number(rhs) : null;
  if (n !== null) {
    return (v) => {
      if (typeof v !== 'number') return op === '<>' ? true : false;
      return { '=': v === n, '<>': v !== n, '<': v < n, '>': v > n, '<=': v <= n, '>=': v >= n }[op];
    };
  }
  if (op === '=' || op === '<>') {
    const re = new RegExp('^' + rhs.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/~\*/g, '\u0001').replace(/~\?/g, '\u0002').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\u0001/g, '\\*').replace(/\u0002/g, '\\?') + '$', 'is');
    const eq = (v) => (rhs === '' ? v === null || v === '' : v !== null && re.test(toText(v)));
    return op === '=' ? eq : (v) => !eq(v);
  }
  return (v) => {
    if (typeof v !== 'string') return false;
    const r = compare(v, rhs);
    return { '<': r < 0, '>': r > 0, '<=': r <= 0, '>=': r >= 0 }[op];
  };
}

const round = (n, d) => { const f = 10 ** d; return Math.round((n + (n >= 0 ? 1 : -1) * Number.EPSILON * Math.abs(n)) * f) / f; };

const FUNCS = {
  SUM: (args) => numbers(args).reduce((a, b) => a + b, 0),
  PRODUCT: (args) => numbers(args).reduce((a, b) => a * b, 1),
  AVERAGE: (args) => { const n = numbers(args); if (!n.length) throw ERR.DIV0; return n.reduce((a, b) => a + b, 0) / n.length; },
  MIN: (args) => { const n = numbers(args); return n.length ? Math.min(...n) : 0; },
  MAX: (args) => { const n = numbers(args); return n.length ? Math.max(...n) : 0; },
  MEDIAN: (args) => { const n = numbers(args).sort((a, b) => a - b); if (!n.length) throw ERR.NUM; const h = n.length >> 1; return n.length % 2 ? n[h] : (n[h - 1] + n[h]) / 2; },
  COUNT: (args) => flatten(args).filter(({ v, direct }) => isNum(v) || (direct && (typeof v === 'boolean' || (typeof v === 'string' && !isError(toNumber(v)))))).length,
  COUNTA: (args) => flatten(args).filter(({ v }) => v !== null && v !== '').length,
  COUNTBLANK: (args) => flatten(args).filter(({ v }) => v === null || v === '').length,
  ABS: ([a]) => Math.abs(num1(a)),
  INT: ([a]) => Math.floor(num1(a)),
  ROUND: ([a, d]) => round(num1(a), d === undefined ? 0 : Math.trunc(num1(d))),
  ROUNDUP: ([a, d]) => { const f = 10 ** (d === undefined ? 0 : Math.trunc(num1(d))); const n = num1(a); return (n < 0 ? -Math.ceil(-n * f - 1e-9) : Math.ceil(n * f - 1e-9)) / f; },
  ROUNDDOWN: ([a, d]) => { const f = 10 ** (d === undefined ? 0 : Math.trunc(num1(d))); return Math.trunc(num1(a) * f + (num1(a) < 0 ? -1e-9 : 1e-9)) / f; },
  MOD: ([a, b]) => { const x = num1(a), y = num1(b); if (y === 0) throw ERR.DIV0; return x - y * Math.floor(x / y); },
  POWER: ([a, b]) => num1(a) ** num1(b),
  SQRT: ([a]) => { const n = num1(a); if (n < 0) throw ERR.NUM; return Math.sqrt(n); },
  PI: () => Math.PI,
  RAND: () => Math.random(),
  SIGN: ([a]) => Math.sign(num1(a)),
  IF: ([c, a, b]) => (bool1(c) ? (a === undefined ? true : a) : (b === undefined ? false : b)),
  IFERROR: ([a, b]) => (isError(a) ? b : a),
  IFNA: ([a, b]) => (a === ERR.NA ? b : a),
  AND: (args) => flatten(args).filter(({ v }) => v !== null).every(({ v }) => bool1(v)),
  OR: (args) => flatten(args).filter(({ v }) => v !== null).some(({ v }) => bool1(v)),
  NOT: ([a]) => !bool1(a),
  ISBLANK: ([a]) => a === null,
  ISNUMBER: ([a]) => typeof a === 'number',
  ISTEXT: ([a]) => typeof a === 'string',
  ISERROR: ([a]) => isError(a),
  LEN: ([a]) => text1(a).length,
  LEFT: ([a, n]) => text1(a).slice(0, n === undefined ? 1 : num1(n)),
  RIGHT: ([a, n]) => { const s = text1(a), k = n === undefined ? 1 : num1(n); return k ? s.slice(-k) : ''; },
  MID: ([a, start, n]) => text1(a).substr(num1(start) - 1, num1(n)),
  UPPER: ([a]) => text1(a).toUpperCase(),
  LOWER: ([a]) => text1(a).toLowerCase(),
  PROPER: ([a]) => text1(a).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (m, p, c) => p + c.toUpperCase()),
  TRIM: ([a]) => text1(a).trim().replace(/ +/g, ' '),
  CONCAT: (args) => flatten(args).map(({ v }) => text1(v)).join(''),
  CONCATENATE: (args) => args.map(text1).join(''),
  TEXTJOIN: ([sep, skip, ...rest]) => flatten(rest).map(({ v }) => text1(v)).filter((s) => !bool1(skip) || s !== '').join(text1(sep)),
  REPT: ([a, n]) => text1(a).repeat(Math.max(0, num1(n))),
  SUBSTITUTE: ([a, from, to]) => text1(a).split(text1(from)).join(text1(to)),
  FIND: ([what, within, start]) => { const i = text1(within).indexOf(text1(what), (start === undefined ? 1 : num1(start)) - 1); if (i < 0) throw ERR.VALUE; return i + 1; },
  SEARCH: ([what, within, start]) => { const i = text1(within).toLowerCase().indexOf(text1(what).toLowerCase(), (start === undefined ? 1 : num1(start)) - 1); if (i < 0) throw ERR.VALUE; return i + 1; },
  VALUE: ([a]) => num1(a),
  TEXT: ([a, f]) => formatValue(isError(toNumber(a)) ? a : num1(a), text1(f)),
  TODAY: () => { const d = new Date(); return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()); },
  NOW: () => { const d = new Date(); return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400; },
  DATE: ([y, m, d]) => (Date.UTC(num1(y), num1(m) - 1, num1(d)) - EPOCH) / 86400000,
  YEAR: ([a]) => serialToDate(num1(a)).y,
  MONTH: ([a]) => serialToDate(num1(a)).m,
  DAY: ([a]) => serialToDate(num1(a)).d,
  WEEKDAY: ([a]) => serialToDate(num1(a)).dow + 1,
  SUMIF: ([range, crit, sumRange]) => {
    if (!isRange(range)) throw ERR.VALUE;
    const ok = criterion(crit), src = isRange(sumRange) ? sumRange : range;
    let total = 0;
    range.rows.forEach((row, i) => row.forEach((v, j) => { const s = src.rows[i]?.[j]; if (ok(v) && isNum(s)) total += s; }));
    return total;
  },
  COUNTIF: ([range, crit]) => {
    if (!isRange(range)) throw ERR.VALUE;
    const ok = criterion(crit);
    let n = 0;
    for (const row of range.rows) for (const v of row) if (ok(v)) n++;
    return n;
  },
  AVERAGEIF: ([range, crit, avgRange]) => {
    if (!isRange(range)) throw ERR.VALUE;
    const ok = criterion(crit), src = isRange(avgRange) ? avgRange : range;
    let total = 0, n = 0;
    range.rows.forEach((row, i) => row.forEach((v, j) => { const s = src.rows[i]?.[j]; if (ok(v) && isNum(s)) { total += s; n++; } }));
    if (!n) throw ERR.DIV0;
    return total / n;
  },
  VLOOKUP: ([key, table, col, approx]) => lookup(key, table, col, approx, false),
  HLOOKUP: ([key, table, row, approx]) => lookup(key, table, row, approx, true),
  INDEX: ([table, r, c]) => {
    if (!isRange(table)) return table;
    let ri = r === undefined || r === null ? 1 : num1(r), ci = c === undefined || c === null ? 1 : num1(c);
    if (table.rows.length === 1 && c === undefined) { ci = ri; ri = 1; }
    const row = table.rows[ri - 1];
    if (!row || ci < 1 || ci > row.length) throw ERR.REF;
    return row[ci - 1];
  },
  MATCH: ([key, range, type]) => {
    if (!isRange(range)) throw ERR.NA;
    const list = range.rows.length === 1 ? range.rows[0] : range.rows.map((r) => r[0]);
    const t = type === undefined ? 1 : num1(type);
    if (t === 0) {
      const ok = typeof key === 'string' ? criterion(key) : (v) => compare(v, key) === 0;
      const i = list.findIndex((v) => ok(v));
      if (i < 0) throw ERR.NA;
      return i + 1;
    }
    let best = -1;
    list.forEach((v, i) => { if (v !== null && (t > 0 ? compare(v, key) <= 0 : compare(v, key) >= 0)) best = i; });
    if (best < 0) throw ERR.NA;
    return best + 1;
  },
  ROWS: ([r]) => (isRange(r) ? r.rows.length : 1),
  COLUMNS: ([r]) => (isRange(r) ? (r.rows[0] || []).length : 1),
};
FUNCS.AVG = FUNCS.AVERAGE;

function lookup(key, table, idx, approx, horizontal) {
  if (!isRange(table)) throw ERR.NA;
  const rows = horizontal ? table.rows[0].map((_, j) => table.rows.map((r) => r[j])) : table.rows;
  const k = num1(idx);
  if (k < 1 || k > (rows[0] || []).length) throw ERR.REF;
  const exact = approx !== undefined && !bool1(approx);
  if (exact) {
    const ok = typeof key === 'string' ? criterion(key) : (v) => compare(v, key) === 0;
    const row = rows.find((r) => ok(r[0]));
    if (!row) throw ERR.NA;
    return row[k - 1];
  }
  let found = null;
  for (const r of rows) { if (r[0] !== null && compare(r[0], key) <= 0) found = r; else if (r[0] !== null) break; }
  if (!found) throw ERR.NA;
  return found[k - 1];
}

export const FUNCTION_NAMES = Object.keys(FUNCS).sort();

/**
 * Why a cell's formula failed, in words: set by recalc() for each cell that
 * ends in an error. Kept beside the cell, not in it, so files don't change.
 */
export const WHY = new WeakMap();
const MEANING = {
  '#DIV/0!': 'It, or a cell it uses, divides by zero.',
  '#VALUE!': 'A value has the wrong type here or in a cell it uses, such as text where a number belongs.',
  '#REF!': "It, or a cell it uses, refers to a cell or sheet that isn't there.",
  '#NAME?': "It, or a cell it uses, has a name or function that Sheets doesn't know.",
  '#N/A': 'A lookup found no match, here or in a cell it uses.',
  '#NUM!': "The result isn't a number Sheets can hold, such as one that is infinitely big.",
  '#CIRC!': 'It depends on its own value, through a circle of formulas.',
};
let why = '';

/**
 * Evaluate a parsed formula. `ctx.cell(sheet, c, r)` returns a cell's value
 * (evaluating its formula if it has one); `ctx.sheet` is the formula's own sheet.
 */
export function evaluate(node, ctx) {
  try {
    const v = ev(node, ctx);
    if (isRange(v)) return v.rows.length === 1 && v.rows[0].length === 1 ? v.rows[0][0] : ERR.VALUE;
    if (typeof v === 'number' && !Number.isFinite(v)) return ERR.NUM;
    return v;
  } catch (e) {
    if (isError(e)) return e;
    throw e;
  }
}

function ev(n, ctx) {
  switch (n.t) {
    case 'num': case 'str': case 'bool': return n.v;
    case 'err': return ERROR_CODES[n.v];
    case 'blank': return null;
    case 'paren': return ev(n.a, ctx);
    case 'name': why = `There is no name called ${n.v}. Text in a formula goes in "quotes".`; throw ERR.NAME;
    case 'ref': {
      if (n.c < 0 || n.r < 0) throw ERR.REF;
      const sheet = n.sheet ?? ctx.sheet;
      if (!ctx.hasSheet(sheet)) throw ERR.REF;
      return ctx.cell(sheet, n.c, n.r);
    }
    case 'range': {
      const sheet = n.sheet ?? ctx.sheet;
      if (!ctx.hasSheet(sheet) || n.c1 < 0 || n.r1 < 0) throw ERR.REF;
      const size = ctx.size ? ctx.size(sheet) : { rows: n.r2 + 1, cols: n.c2 + 1 };
      const r1 = Math.min(n.r1, n.r2), r2 = Math.min(Math.max(n.r1, n.r2), Math.max(size.rows - 1, r1));
      const c1 = Math.min(n.c1, n.c2), c2 = Math.min(Math.max(n.c1, n.c2), Math.max(size.cols - 1, c1));
      const rows = [];
      for (let r = r1; r <= r2; r++) { const row = []; for (let c = c1; c <= c2; c++) row.push(ctx.cell(sheet, c, r)); rows.push(row); }
      return { t: 'rangeval', rows };
    }
    case 'un': { const a = num1(ev(n.a, ctx)); return n.op === '-' ? -a : a; }
    case 'pct': return num1(ev(n.a, ctx)) / 100;
    case 'bin': {
      const a = ev(n.a, ctx), b = ev(n.b, ctx);
      const av = isRange(a) ? (a.rows.length === 1 && a.rows[0].length === 1 ? a.rows[0][0] : ERR.VALUE) : a;
      const bv = isRange(b) ? (b.rows.length === 1 && b.rows[0].length === 1 ? b.rows[0][0] : ERR.VALUE) : b;
      if (isError(av)) throw av;
      if (isError(bv)) throw bv;
      switch (n.op) {
        case '&': return toText(av) + toText(bv);
        case '=': return compare(av, bv) === 0;
        case '<>': return compare(av, bv) !== 0;
        case '<': return compare(av, bv) < 0;
        case '>': return compare(av, bv) > 0;
        case '<=': return compare(av, bv) <= 0;
        case '>=': return compare(av, bv) >= 0;
      }
      const x = num1(av), y = num1(bv);
      switch (n.op) {
        case '+': return x + y;
        case '-': return x - y;
        case '*': return x * y;
        case '/': if (y === 0) throw ERR.DIV0; return x / y;
        case '^': return x ** y;
      }
      throw ERR.VALUE;
    }
    case 'fn': {
      const f = FUNCS[n.name.replace(/^_XLFN\./, '')];
      if (!f) { why = `There is no function called ${n.name}.`; throw ERR.NAME; }
      // IF and IFERROR only evaluate the branch they need, so =IF(A1=0,0,1/A1) is fine.
      if (n.name === 'IF') {
        const c = bool1(ev(n.args[0] || { t: 'blank' }, ctx));
        const branch = c ? n.args[1] : n.args[2];
        if (!branch) return c;
        const v = ev(branch, ctx);
        return v;
      }
      if (n.name === 'IFERROR' || n.name === 'IFNA') {
        let v;
        try { v = ev(n.args[0], ctx); if (isRange(v)) v = v.rows[0]?.[0] ?? null; } catch (e) { if (!isError(e)) throw e; v = e; }
        if (isError(v) && (n.name === 'IFERROR' || v === ERR.NA)) return ev(n.args[1] || { t: 'blank' }, ctx);
        return v;
      }
      const lazyErrors = ['ISERROR', 'ISBLANK', 'ISNUMBER', 'ISTEXT', 'COUNT', 'COUNTA', 'COUNTBLANK'];
      const args = n.args.map((a) => {
        try { return ev(a, ctx); } catch (e) { if (isError(e) && lazyErrors.includes(n.name)) return e; throw e; }
      });
      // Functions that take one value get the cell, not a 1x1 range.
      const RANGE_ARGS = ['SUM', 'PRODUCT', 'AVERAGE', 'AVG', 'MIN', 'MAX', 'MEDIAN', 'COUNT', 'COUNTA', 'COUNTBLANK', 'AND', 'OR', 'CONCAT', 'TEXTJOIN', 'SUMIF', 'COUNTIF', 'AVERAGEIF', 'VLOOKUP', 'HLOOKUP', 'INDEX', 'MATCH', 'ROWS', 'COLUMNS'];
      const plain = RANGE_ARGS.includes(n.name) ? args : args.map((a) => (isRange(a) ? (a.rows.length === 1 && a.rows[0].length === 1 ? a.rows[0][0] : ERR.VALUE) : a));
      if (!RANGE_ARGS.includes(n.name) && !lazyErrors.includes(n.name)) for (const a of plain) if (isError(a)) throw a;
      const v = f(plain);
      return v === undefined ? null : v;
    }
    default: throw ERR.VALUE;
  }
}

/* --------------------------------------------------------- number format */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function groupThousands(intPart) { return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

/**
 * A value in a number format: the common subset of Excel's codes
 * ("0.00", "#,##0", "0%", "$#,##0.00", "yyyy-mm-dd", "h:mm", "@", "General").
 */
export function formatValue(v, z) {
  if (v === null || v === undefined) return '';
  if (isError(v)) return v.code;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return v;
  if (!z || z === 'General' || z === '@') return formatGeneral(v);
  const sections = splitSections(z);
  let fmt = sections[0];
  let n = v;
  if (v < 0 && sections[1] !== undefined) { fmt = sections[1]; n = -v; }
  else if (v === 0 && sections[2] !== undefined) fmt = sections[2];
  fmt = fmt.replace(/\[(?!h\]|m\]|s\])[^\]]*\]/gi, ''); // colours and conditions
  const bare = fmt.replace(/"[^"]*"|\\./g, '');
  if (/[ydhs]/i.test(bare) || (/m/i.test(bare) && !/[0#?]/.test(bare))) return formatDate(n, fmt);
  return formatNumber(n, fmt, v < 0 && sections[1] === undefined);
}
function splitSections(z) {
  const out = []; let cur = '', q = false;
  for (const ch of z) { if (ch === '"') q = !q; if (ch === ';' && !q) { out.push(cur); cur = ''; } else cur += ch; }
  out.push(cur);
  return out;
}
function formatNumber(n, fmt, negative) {
  // Quoted text and \escapes become placeholders, so a "0" in a label isn't a digit.
  const lits = [];
  const masked = fmt.replace(/_./g, ' ').replace(/\*./g, '').replace(/"([^"]*)"|\\(.)/g, (m, q, e) => {
    lits.push(q !== undefined ? q : e);
    return '\u0001' + String.fromCharCode(0xe000 + lits.length - 1);
  });
  const unmask = (str) => str.replace(/\u0001(.)/g, (m, c) => lits[c.charCodeAt(0) - 0xe000]);
  const core = /[#0?,]*[#0?][#0?,]*(\.[#0?]*)?|\.[#0?]+/.exec(masked);
  if (!core) return (negative ? '-' : '') + unmask(masked);
  const pct = (masked.match(/%/g) || []).length;
  const x = Math.abs(n) * 100 ** pct;
  const [ip, dp = ''] = core[0].split('.');
  const decimals = (dp.match(/[0#?]/g) || []).length;
  const minDec = (dp.match(/0/g) || []).length;
  let [i, d = ''] = x.toFixed(decimals).split('.');
  while (d.length > minDec && d.endsWith('0')) d = d.slice(0, -1);
  const minInt = (ip.match(/0/g) || []).length;
  if (i === '0' && minInt === 0) i = '';
  i = i.padStart(minInt, '0');
  if (ip.includes(',')) i = groupThousands(i);
  const body = (i || (d ? '' : '0')) + (d ? '.' + d : '');
  return (negative ? '-' : '') + unmask(masked.slice(0, core.index)) + body + unmask(masked.slice(core.index + core[0].length));
}
function formatDate(serial, fmt) {
  const { y, m, d, dow } = serialToDate(serial);
  let secs = Math.round((serial - Math.floor(serial)) * 86400);
  if (secs >= 86400) secs = 0;
  const H = Math.floor(secs / 3600), M = Math.floor((secs % 3600) / 60), S = secs % 60;
  const ampm = /AM\/PM|A\/P/i.test(fmt);
  const tokens = fmt.match(/"[^"]*"|\\.|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|am\/pm|A\/P|a\/p|./gi) || [];
  let out = '';
  tokens.forEach((t, i) => {
    const prev = tokens.slice(0, i).reverse().find((x) => /^[hms]/i.test(x) && !/^"/.test(x));
    const next = tokens.slice(i + 1).find((x) => /^[hmsdy]/i.test(x) && !/^"/.test(x));
    const lower = t.toLowerCase();
    // "m" is minutes right after an hour or right before seconds, months otherwise.
    const isMinute = (lower === 'm' || lower === 'mm') && ((prev && /^h/i.test(prev)) || (next && /^s/i.test(next)));
    if (t.startsWith('"')) out += t.slice(1, -1);
    else if (t.startsWith('\\')) out += t.slice(1);
    else if (lower === 'yyyy') out += y;
    else if (lower === 'yy') out += String(y).slice(-2);
    else if (isMinute) out += lower === 'mm' ? String(M).padStart(2, '0') : M;
    else if (lower === 'mmmmm') out += MONTHS_LONG[m - 1][0];
    else if (lower === 'mmmm') out += MONTHS_LONG[m - 1];
    else if (lower === 'mmm') out += MONTHS_SHORT[m - 1];
    else if (lower === 'mm') out += String(m).padStart(2, '0');
    else if (lower === 'm') out += m;
    else if (lower === 'dddd') out += DAYS_LONG[dow];
    else if (lower === 'ddd') out += DAYS_SHORT[dow];
    else if (lower === 'dd') out += String(d).padStart(2, '0');
    else if (lower === 'd') out += d;
    else if (lower === 'hh' || lower === 'h') { const h = ampm ? ((H + 11) % 12) + 1 : H; out += lower === 'hh' ? String(h).padStart(2, '0') : h; }
    else if (lower === 'ss') out += String(S).padStart(2, '0');
    else if (lower === 's') out += S;
    else if (/^am\/pm$/i.test(t)) out += H < 12 ? 'AM' : 'PM';
    else if (/^a\/p$/i.test(t)) out += H < 12 ? 'A' : 'P';
    else out += t;
  });
  return out;
}

/* ------------------------------------------------------------ cell input */

/**
 * What a person typed into a cell -> { v, f?, z? }. "=..." is a formula,
 * "12%" a percentage, "$1,200" currency, "2026-12-13" a date, "'007" text.
 */
export function parseInput(text) {
  const s = String(text);
  if (s.startsWith('=') && s.length > 1) {
    // Tidied the way spreadsheets do: =sum(a1:a2) becomes =SUM(A1:A2). A formula that doesn't parse is kept as typed, and shows its error.
    try { return { f: stringify(parse(s.slice(1))) }; } catch { return { f: s.slice(1) }; }
  }
  if (s.startsWith("'")) return { v: s.slice(1), z: '@' };
  const t = s.trim();
  if (t === '') return { v: null };
  if (/^(true|false)$/i.test(t)) return { v: t.toUpperCase() === 'TRUE' };
  let m;
  if ((m = /^([-+]?)(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.exec(t))) {
    const n = parseFloat(t.replace(/,/g, ''));
    return m[3] ? { v: n, z: m[4] ? '#,##0.' + '0'.repeat(m[4].length - 1) : '#,##0' } : { v: n };
  }
  if (/^[-+]?(\d+\.?\d*|\.\d+)[eE][-+]?\d+$/.test(t)) return { v: parseFloat(t) };
  if (/^[-+]?\.\d+$/.test(t)) return { v: parseFloat(t) };
  if ((m = /^([-+]?(\d+\.?\d*|\.\d+))%$/.exec(t))) return { v: parseFloat(m[1]) / 100, z: m[1].includes('.') ? '0.' + '0'.repeat(m[1].split('.')[1].length) + '%' : '0%' };
  if ((m = /^(-?)([$€£¥])\s?(\d{1,3}(,\d{3})*|\d+)(\.\d+)?$/.exec(t))) {
    const n = parseFloat((m[3] + (m[5] || '')).replace(/,/g, '')) * (m[1] ? -1 : 1);
    return { v: n, z: `"${m[2]}"#,##0${m[5] ? '.' + '0'.repeat(Math.max(2, m[5].length - 1)) : ''}` };
  }
  const d = parseDate(t);
  if (d !== null) return { v: d, z: /:\d\d:/.test(t) ? 'yyyy-mm-dd h:mm:ss' : /:/.test(t) ? 'yyyy-mm-dd h:mm' : /\//.test(t) ? 'm/d/yyyy' : 'yyyy-mm-dd' };
  return { v: s };
}

/* -------------------------------------------------------------- workbook */

const AST = new WeakMap(); // cell -> { src, ast }: each formula is parsed once

/**
 * Compute every formula in a workbook model:
 *   { sheets: [{ name, cells: { A1: { v, f, z } } }] }
 * Results go into each cell's `v` (and `e` for an error code). Cycles get #CIRC!.
 * Returns the number of formulas evaluated.
 */
export function recalc(model) {
  const byName = new Map(model.sheets.map((s) => [s.name.toLowerCase(), s]));
  const state = new Map(); // "sheet!A1" -> 1 computing, 2 done
  const sizes = new Map();
  let count = 0;
  const size = (name) => {
    const s = byName.get(String(name).toLowerCase());
    if (!sizes.has(s)) {
      let rows = 0, cols = 0;
      for (const k of Object.keys(s.cells)) { const a = parseAddr(k); if (a) { rows = Math.max(rows, a.r + 1); cols = Math.max(cols, a.c + 1); } }
      sizes.set(s, { rows, cols });
    }
    return sizes.get(s);
  };
  const valueOf = (cell) => (cell.e ? ERROR_CODES[cell.e] || ERR.VALUE : cell.v ?? null);
  function compute(sheet, key) {
    const cell = sheet.cells[key];
    if (!cell) return null;
    if (cell.f === undefined || cell.f === null || cell.f === '') return valueOf(cell);
    const id = sheet.name + '!' + key;
    const st = state.get(id);
    if (st === 2) return valueOf(cell);
    if (st === 1) return ERR.CIRC;
    state.set(id, 1);
    const outer = why;
    why = '';
    let v;
    try {
      let cached = AST.get(cell);
      if (!cached || cached.src !== cell.f) { cached = { src: cell.f, ast: parse(cell.f) }; AST.set(cell, cached); }
      v = evaluate(cached.ast, {
        sheet: sheet.name,
        hasSheet: (n) => byName.has(String(n).toLowerCase()),
        size,
        cell: (n, c, r) => compute(byName.get(String(n).toLowerCase()), addr(c, r)),
      });
    } catch (e) {
      if (e instanceof SyntaxError) why = `Sheets can't read this formula: ${e.message}.`;
      v = e instanceof SyntaxError ? ERR.NAME : isError(e) ? e : ERR.VALUE;
    }
    // A function we don't know, in a file from elsewhere: keep the value the file came with.
    if (v === ERR.NAME && cell.cached !== undefined) v = cell.cached;
    count++;
    if (isError(v)) { cell.e = v.code; cell.v = null; WHY.set(cell, (v === ERR.NAME && why) || MEANING[v.code] || ''); } else { delete cell.e; cell.v = v; WHY.delete(cell); }
    why = outer;
    state.set(id, 2);
    return v;
  }
  for (const s of model.sheets) {
    for (const key of Object.keys(s.cells)) compute(s, key);
  }
  return count;
}

/** What a cell shows. */
export function display(cell) {
  if (!cell) return '';
  if (cell.e) return cell.e;
  return formatValue(cell.v ?? null, cell.z);
}

/** What a cell shows in the formula bar / editor. */
export function editText(cell) {
  if (!cell) return '';
  if (cell.f) return '=' + cell.f;
  const v = cell.v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') {
    if (cell.z && /[yd]|mmm/i.test(cell.z.replace(/"[^"]*"/g, ''))) return formatValue(v, Number.isInteger(v) ? 'yyyy-mm-dd' : /s/i.test(cell.z) ? 'yyyy-mm-dd h:mm:ss' : 'yyyy-mm-dd h:mm');
    if (cell.z && /%/.test(cell.z)) return formatGeneral(+(v * 100).toPrecision(12)) + '%';
    return String(Number.isInteger(v) ? v : +v.toPrecision(15));
  }
  return (cell.z === '@' && /^[=+\-0-9.]/.test(v) ? "'" : '') + v;
}
