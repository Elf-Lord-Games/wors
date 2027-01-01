import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recalc, display, parseInput, shift, adjust, formatValue, dateToSerial, editText, WHY } from '../apps/sheets/formula.js';

/** A one-sheet workbook from { A1: '12', B2: '=A1*2' }, recalculated; returns the displayed text of each cell. */
function sheet(inputs, more = {}) {
  const cells = {};
  for (const [k, text] of Object.entries(inputs)) {
    const p = parseInput(text);
    cells[k] = p.f !== undefined ? { f: p.f } : { v: p.v, ...(p.z ? { z: p.z } : {}) };
  }
  const book = { sheets: [{ name: 'Sheet1', cells, cols: {} }, ...(more.sheets || [])] };
  recalc(book);
  const out = {};
  for (const k of Object.keys(cells)) out[k] = display(cells[k]);
  return out;
}

test('arithmetic and precedence work like a spreadsheet', () => {
  const r = sheet({ A1: '=2^3^2', A2: '=-2^2', A3: '=1+2*3', A4: '=(1+2)*3', A5: '=10/4', A6: '="a"&"b"&1', A7: '=1/0', A8: '=50%' });
  assert.deepEqual(r, { A1: '64', A2: '4', A3: '7', A4: '9', A5: '2.5', A6: 'ab1', A7: '#DIV/0!', A8: '0.5' });
});

test('functions: SUM over ranges, IF, lookups, text and errors', () => {
  const r = sheet({
    A1: '1', A2: '2', A3: '3', B1: 'apple', B2: 'pear', B3: 'plum',
    C1: '=SUM(A1:A3)', C2: '=AVERAGE(A:A)', C3: '=IF(C1>5,"big","small")', C4: '=VLOOKUP(2,A1:B3,2,FALSE)',
    C5: '=INDEX(B1:B3,MATCH(3,A1:A3,0))', C6: '=COUNTIF(A1:A3,">1")', C7: '=SUMIF(B1:B3,"p*",A1:A3)',
    C8: '=UPPER(LEFT(B2,2))&LEN(B3)', C9: '=ROUND(2.345,2)', C10: '=nosuch(1)', C11: '=C11+1', C12: '=IFERROR(1/0,"none")',
    C13: '=TEXT(0.256,"0.0%")', C14: '=DATE(2026,12,13)',
  });
  assert.equal(r.C1, '6');
  assert.equal(r.C2, '2');
  assert.equal(r.C3, 'big');
  assert.equal(r.C4, 'pear');
  assert.equal(r.C5, 'plum');
  assert.equal(r.C6, '2');
  assert.equal(r.C7, '5');
  assert.equal(r.C8, 'PE4');
  assert.equal(r.C9, '2.35');
  assert.equal(r.C10, '#NAME?');
  assert.equal(r.C11, '#CIRC!');
  assert.equal(r.C12, 'none');
  assert.equal(r.C13, '25.6%');
  assert.equal(r.C14, String(dateToSerial(2026, 12, 13)));
});

test('formulas recalculate through chains and across sheets', () => {
  const data = { name: 'Data 2026', cells: { A1: { v: 40 } }, cols: {} };
  const r = sheet({ A1: "='Data 2026'!A1+2", A2: '=A1*10', A3: '=A2-A1' }, { sheets: [data] });
  assert.deepEqual(r, { A1: '42', A2: '420', A3: '378' });
});

test('number formats', () => {
  assert.equal(formatValue(1234.5, '"$"#,##0.00'), '$1,234.50');
  assert.equal(formatValue(-1234.5, '#,##0.00'), '-1,234.50');
  assert.equal(formatValue(0.256, '0.0%'), '25.6%');
  assert.equal(formatValue(dateToSerial(2026, 12, 13), 'yyyy-mm-dd'), '2026-12-13');
  assert.equal(formatValue(dateToSerial(2026, 12, 13), 'mmm d, yyyy'), 'Dec 13, 2026');
  assert.equal(formatValue(0.5, 'h:mm AM/PM'), '12:00 PM');
});

test('typing: numbers, percentages, currency, dates and text', () => {
  assert.deepEqual(parseInput('12.5'), { v: 12.5 });
  assert.equal(parseInput('15%').v, 0.15);
  assert.equal(parseInput('$1,200').v, 1200);
  assert.equal(parseInput('2026-12-13').v, dateToSerial(2026, 12, 13));
  assert.equal(parseInput('TRUE').v, true);
  assert.equal(parseInput('hello').v, 'hello');
  assert.equal(parseInput("'123").v, '123');
  assert.equal(parseInput('=sum(a1:a2)').f, 'SUM(A1:A2)');
  assert.equal(editText({ f: 'SUM(A1:A2)', v: 3 }), '=SUM(A1:A2)');
  for (const v of [1234567.891234, 1234567890123456, 0.000000012345]) assert.equal(parseInput(editText({ v })).v, v);
  assert.equal(editText({ v: 0.1 + 0.2 }), '0.3');
});

test('copying a formula shifts relative references, and deleting rows breaks the right ones', () => {
  assert.equal(shift('SUM(A1:B2)+$C$1+C$1+$C1', 2, 1), 'SUM(B3:C4)+$C$1+D$1+$C3');
  assert.equal(adjust('SUM(B2:B3)', 'Sheet1', 'Sheet1', 'row', 0, 1), 'SUM(B3:B4)');
  assert.equal(adjust('A5*2', 'Sheet1', 'Sheet1', 'row', 4, -1), '#REF!*2');
});

test('a failed formula says why', () => {
  const cells = {};
  const inputs = { A1: '5', B1: '=A1*', B2: '=FOO(1)', B3: '=A1/0', B4: '=B3+1', B5: '=total+1', B6: '=B6+1', B7: '=A1*2' };
  for (const [k, text] of Object.entries(inputs)) cells[k] = { f: parseInput(text).f, v: parseInput(text).v };
  recalc({ sheets: [{ name: 'Sheet1', cells, cols: {} }] });
  assert.match(WHY.get(cells.B1), /^Sheets can't read this formula: formula ends too soon\.$/);
  assert.equal(WHY.get(cells.B2), 'There is no function called FOO.');
  assert.equal(WHY.get(cells.B3), 'It, or a cell it uses, divides by zero.');
  assert.equal(WHY.get(cells.B4), 'It, or a cell it uses, divides by zero.');
  assert.match(WHY.get(cells.B5), /^There is no name called total\./);
  assert.match(WHY.get(cells.B6), /circle of formulas/);
  assert.equal(WHY.get(cells.B7), undefined);
  // Fix the formula, and the reason goes with the error.
  cells.B2.f = 'SUM(1)';
  recalc({ sheets: [{ name: 'Sheet1', cells, cols: {} }] });
  assert.equal(WHY.get(cells.B2), undefined);
});
