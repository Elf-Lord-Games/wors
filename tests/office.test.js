import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateLib, LIBS } from '../apps/office/libs.js';
import { TextEncoder as Enc, TextDecoder as Dec, bytesToBase64, base64ToBytes } from '../apps/office/textcodec.js';
import { sanitizeHtml } from '../apps/office/markup.js';
import { htmlToBlocks, blocksToDocx, blocksToMarkdown, markdownToHtml, odtToHtml } from '../apps/writer/convert.js';
import { fromSheetJS, toSheetJS, fromDelimited, toDelimited, insertOrDelete, renameSheet } from '../apps/sheets/workbook.js';
import { recalc, display, parseInput } from '../apps/sheets/formula.js';
import { newDeck, contentSlide, deckToPptx, pptxToDeck, normalizeDeck, slideHtml, isPlaceholder } from '../apps/slides/deck.js';

// The vendored libraries, evaluated the way the apps evaluate them (in Node here, in QuickJS there).
const lib = (name) => globalThis[name] || evaluateLib(readFileSync(new URL(`../apps/office/vendor/${LIBS[name].file}`, import.meta.url), 'utf8'), name);
const XLSX = lib('XLSX'), mammoth = lib('mammoth'), docx = lib('docx'), JSZip = lib('JSZip'), PptxGenJS = lib('PptxGenJS');

test('every vendored library has its license next to it', () => {
  for (const f of ['sheetjs', 'mammoth', 'docx', 'jszip', 'pptxgenjs']) assert.ok(readFileSync(new URL(`../apps/office/vendor/LICENSE.${f}`, import.meta.url), 'utf8').length > 500, f);
});

test('the pure-JS text codec and base64 agree with the platform', () => {
  const s = 'Grüße, 世界 🌍';
  assert.deepEqual([...new Enc().encode(s)], [...new TextEncoder().encode(s)]);
  assert.equal(new Dec().decode(new TextEncoder().encode(s)), s);
  const bytes = new TextEncoder().encode(s);
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
  assert.deepEqual([...base64ToBytes('data:text/plain;base64,' + Buffer.from(bytes).toString('base64'))], [...bytes]);
});

test('pasted HTML is cleaned', () => {
  const out = sanitizeHtml('<p onclick="x()">Hi <script>alert(1)</script><a href="javascript:alert(1)">link</a><img src=x onerror=y></p>');
  assert.doesNotMatch(out, /onclick|script|javascript:|onerror/i);
  assert.match(out, /Hi/);
});

test('Writer: a document survives .docx save and reopen', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const html = '<h1>Report</h1><p>Plain <b>bold</b> <i>italic</i> <u>under</u> <a href="https://example.com/">link</a></p>'
    + '<ul><li>one<ul><li>nested</li></ul></li><li>two</li></ul><ol><li>first</li></ol>'
    + `<p><img src="${png}" width="10" height="10"></p><table><tr><th>Name</th><th>Qty</th></tr><tr><td>Pears</td><td>3</td></tr></table>`;
  const b64 = await docx.Packer.toBase64String(blocksToDocx(htmlToBlocks(html), docx, { title: 'Report' }));
  const back = (await mammoth.convertToHtml({ arrayBuffer: Buffer.from(b64, 'base64') }, { styleMap: ['u => u'] })).value;
  assert.match(back, /<h1>Report<\/h1>/);
  assert.match(back, /<strong>bold<\/strong>/);
  assert.match(back, /<em>italic<\/em>/);
  assert.match(back, /<u>under<\/u>/);
  assert.match(back, /<a href="https:\/\/example.com\/">link<\/a>/);
  assert.match(back, /<ul><li>one<ul><li>nested<\/li><\/ul><\/li><li>two<\/li><\/ul>/);
  assert.match(back, /<ol><li>first<\/li><\/ol>/);
  assert.match(back, /<img src="data:image\/png;base64,/);
  assert.match(back, /<table>.*Pears.*<\/table>/s);
});

test('Writer: Markdown in and out', () => {
  const md = '# Title\n\nSome **bold** and *italic* text with a [link](https://example.com).\n\n- a\n   - b\n- c\n\n1. one\n2. two\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n';
  const html = markdownToHtml(md);
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<table>/);
  assert.equal(blocksToMarkdown(htmlToBlocks(html)).trim(), md.trim());
});

test('Writer: OpenDocument text', () => {
  const content = '<office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f"><office:automatic-styles>'
    + '<style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>'
    + '<office:body><office:text><text:h text:outline-level="1">Heading</text:h><text:p>Hello <text:span text:style-name="T1">world</text:span></text:p>'
    + '<text:list><text:list-item><text:p>item</text:p></text:list-item></text:list></office:text></office:body></office:document-content>';
  const html = odtToHtml(content);
  assert.match(html, /<h1>Heading<\/h1>/);
  assert.match(html, /<b>world<\/b>|<strong>world<\/strong>|font-weight:\s*bold[^>]*>world/);
  assert.match(html, /<li>.*item.*<\/li>/s);
});

/** A workbook from typed text: { Sheet1: { A1: '1', ... } }. */
function bookOf(sheets) {
  const book = { sheets: Object.entries(sheets).map(([name, cells]) => ({ name, cols: {}, cells: Object.fromEntries(Object.entries(cells).map(([k, t]) => { const p = parseInput(t); return [k, p.f !== undefined ? { f: p.f } : { v: p.v, ...(p.z ? { z: p.z } : {}) }]; })) })) };
  recalc(book);
  return book;
}

test('Sheets: formulas, values, formats and widths survive .xlsx and .ods', () => {
  const book = bookOf({ Sheet1: { A1: 'Item', B1: 'Price', A2: 'Apples', B2: '1.5', B3: '2.25', B4: '=SUM(B2:B3)', C1: '2026-12-13' }, Other: { A1: '=Sheet1!B4*2' } });
  book.sheets[0].cells.B4.z = '"$"#,##0.00';
  book.sheets[0].cols[1] = 150;
  recalc(book);
  for (const bookType of ['xlsx', 'ods']) {
    const b64 = XLSX.write(toSheetJS(book, XLSX, { ods: bookType === 'ods' }), { type: 'base64', bookType, compression: true });
    const back = fromSheetJS(XLSX.read(b64, { type: 'base64', cellFormula: true, cellNF: true, cellStyles: true }), XLSX, { ods: bookType === 'ods' });
    recalc(back);
    const [s1, s2] = back.sheets;
    assert.deepEqual(back.sheets.map((s) => s.name), ['Sheet1', 'Other'], bookType);
    assert.equal(s1.cells.B4.f, 'SUM(B2:B3)', bookType);
    assert.equal(display(s1.cells.B4), '$3.75', bookType);
    assert.equal(display(s1.cells.C1), '2026-12-13', bookType);
    assert.equal(display(s2.cells.A1), '7.5', bookType);
    if (bookType === 'xlsx') assert.equal(Math.round(s1.cols[1]), 150); // SheetJS doesn't read column widths back from .ods
  }
});

test('Sheets: CSV keeps what you see', () => {
  const book = fromDelimited('name,qty\n"Smith, J",3\n=1+1,4\n');
  recalc(book);
  const s = book.sheets[0];
  assert.equal(s.cells.A2.v, 'Smith, J');
  assert.equal(s.cells.A3.v, '=1+1'); // a CSV is data: formulas in one stay text
  assert.equal(toDelimited(s), 'name,qty\r\n"Smith, J",3\r\n=1+1,4\r\n');
});

test('Sheets: opening and saving a CSV keeps codes, long numbers and dates', () => {
  const csv = 'zip,phone,card,pi,amount,not a date,when\r\n02134,+15550100,1234567890123456,3.14159265358979,1234567.891234,2026-02-31,2026-12-13 14:30:45\r\n';
  const s = fromDelimited(csv).sheets[0];
  assert.equal(toDelimited(s), csv);
  assert.equal(typeof s.cells.E2.v, 'number');
  assert.equal(typeof s.cells.G2.v, 'number');
});

test('Sheets: inserting rows and renaming sheets rewrite formulas', () => {
  const book = bookOf({ Data: { B2: '1', B3: '2', B4: '=SUM(B2:B3)' }, Sheet2: { A1: '=Data!B4' } });
  insertOrDelete(book, 0, 'row', 0, 1);
  assert.equal(book.sheets[0].cells.B5.f, 'SUM(B3:B4)');
  assert.equal(book.sheets[1].cells.A1.f, 'Data!B5');
  renameSheet(book, 0, 'Money 2026');
  assert.equal(book.sheets[1].cells.A1.f, "'Money 2026'!B5");
});

test('Slides: a deck survives .pptx export and import', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const deck = newDeck();
  deck.slides[0].els[0].html = 'Quarterly <b>results</b>';
  const s2 = contentSlide('Agenda', ['One', 'Two']);
  s2.els.push({ id: 'i', type: 'image', x: 600, y: 300, w: 100, h: 100, src: png }, { id: 's', type: 'shape', shape: 'ellipse', x: 10, y: 10, w: 50, h: 50, fill: '#ff0000' });
  s2.notes = 'Say hello';
  s2.bg = '#003366';
  deck.slides.push(s2);
  const b64 = await deckToPptx(deck, PptxGenJS, { title: 'T' }).write({ outputType: 'base64' });
  const back = await pptxToDeck(await JSZip.loadAsync(b64, { base64: true }));
  assert.equal(back.slides.length, 2);
  const [a, b] = back.slides;
  assert.match(a.els[0].html, /Quarterly/);
  assert.match(a.els[0].html, /<b>results<\/b>/);
  assert.deepEqual([a.els[0].x, a.els[0].y, a.els[0].w, a.els[0].h], [80, 170, 800, 110]);
  assert.match(b.els[1].html, /<ul><li>One<\/li><li>Two<\/li><\/ul>/);
  assert.ok(b.els.some((e) => e.type === 'image' && e.src.startsWith('data:image/png;base64,')));
  assert.ok(b.els.some((e) => e.type === 'shape' && e.shape === 'ellipse' && e.fill === '#ff0000'));
  assert.equal(b.notes, 'Say hello');
  assert.equal(b.bg, '#003366');
  assert.deepEqual(normalizeDeck(JSON.parse(JSON.stringify(back))).slides.length, 2);
  assert.throws(() => normalizeDeck({ hello: 1 }), /isn't a WOrS Slides file/);
});

test('Slides: prompt text nobody replaced stays out of the show and the .pptx', async () => {
  const deck = newDeck();
  deck.slides[0].els[0].html = 'Launch plan';
  deck.slides.push(contentSlide());
  deck.slides[1].els[1].html = '<ul><li>Ship it</li></ul>';
  assert.ok(isPlaceholder(deck.slides[0].els[1]), 'the untouched subtitle is a placeholder');
  assert.ok(isPlaceholder(deck.slides[1].els[0]), 'so is the untouched title of a new content slide');
  // The editor shows it (faintly); the audience doesn't see it.
  assert.match(slideHtml(deck.slides[0], deck), /Click to add a subtitle/);
  assert.doesNotMatch(slideHtml(deck.slides[0], deck, { audience: true }), /Click to add/);
  assert.match(slideHtml(deck.slides[0], deck, { audience: true }), /Launch plan/);
  const back = await pptxToDeck(await JSZip.loadAsync(await deckToPptx(deck, PptxGenJS).write({ outputType: 'base64' }), { base64: true }));
  const text = back.slides.flatMap((s) => s.els.map((e) => e.html || '')).join(' ');
  assert.match(text, /Launch plan/);
  assert.match(text, /Ship it/);
  assert.doesNotMatch(text, /Click to add/);
});
