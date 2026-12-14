/*
 * Writer's document conversions, all pure JavaScript (no DOM):
 *
 *   HTML (what the editor holds) -> blocks -> .docx (with the docx library),
 *                                           -> Markdown, plain text
 *   Markdown, plain text, .odt XML -> HTML
 *
 * .docx -> HTML is mammoth's job (see writer.js). Blocks are the common
 * middle: paragraphs, headings, list items, tables and rules, each with runs
 * of text that are bold, italic, linked and so on.
 */
import { parseMarkup, findAll, textOf, escapeText, escapeAttr, sanitizeHtml } from '../office/markup.js';
import { base64ToBytes } from '../office/textcodec.js';

/* ------------------------------------------------------- HTML -> blocks */

const HEADINGS = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'li', 'table', 'hr', 'section', 'article', 'header', 'footer', 'main', 'figure', 'figcaption', 'center', 'address']);

function styleMap(style) {
  const out = {};
  for (const d of String(style || '').split(';')) {
    const i = d.indexOf(':');
    if (i > 0) out[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
  }
  return out;
}
/** CSS colour -> "RRGGBB", or undefined. */
export function hexColor(c) {
  if (!c) return undefined;
  const s = String(c).trim().toLowerCase();
  let m;
  if ((m = /^#([0-9a-f]{6})$/.exec(s))) return m[1].toUpperCase();
  if ((m = /^#([0-9a-f]{3})$/.exec(s))) return m[1].split('').map((x) => x + x).join('').toUpperCase();
  if ((m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s))) return [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('').toUpperCase();
  const named = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080', yellow: 'FFFF00', navy: '000080', teal: '008080', maroon: '800000' };
  return named[s];
}
/** CSS font-size -> points. */
function points(size) {
  const s = String(size || '').trim();
  let m;
  if ((m = /^([\d.]+)pt$/.exec(s))) return +m[1];
  if ((m = /^([\d.]+)px$/.exec(s))) return Math.round(+m[1] * 0.75 * 2) / 2;
  if ((m = /^([\d.]+)(em|rem)$/.exec(s))) return Math.round(+m[1] * 12 * 2) / 2;
  const named = { 'xx-small': 7, 'x-small': 7.5, small: 10, medium: 12, large: 13.5, 'x-large': 18, 'xx-large': 24, 'xxx-large': 36 };
  return named[s];
}
const FONT_SIZES = [0, 7.5, 10, 12, 13.5, 18, 24, 36]; // <font size="1..7">

function alignOf(el) {
  const st = styleMap(el.attrs.style);
  const a = (st['text-align'] || el.attrs.align || '').toLowerCase();
  if (el.tag === 'center') return 'center';
  return ['left', 'center', 'right', 'justify'].includes(a) ? a : a === 'start' ? 'left' : a === 'end' ? 'right' : undefined;
}

/**
 * Parse editor HTML into blocks:
 *   { type: 'p', style: 'p'|'h1'..'h6'|'quote'|'pre', align, runs }
 *   { type: 'li', list: 'ul'|'ol', level, listId, align, runs }
 *   { type: 'table', rows: [[{ blocks, colspan, header }]] }
 *   { type: 'hr' }
 * A run is { text, b, i, u, s, sup, sub, code, color, font, size, href },
 * { br: true } or { image: { src, width, height, alt } }.
 */
export function htmlToBlocks(html) {
  const root = parseMarkup(html);
  const blocks = [];
  let listCounter = 0;
  walkBlocks(root.children, blocks, { style: 'p', inline: {}, list: null, level: 0 });
  return blocks.filter((b) => b.type !== 'p' || b.runs.length || b.keep);

  function newBlock(out, ctx, el) {
    const b = ctx.list
      ? { type: 'li', list: ctx.list.type, listId: ctx.list.id, level: ctx.level, runs: [] }
      : { type: 'p', style: ctx.style, runs: [] };
    const align = el ? alignOf(el) : ctx.align;
    if (align) b.align = align;
    out.push(b);
    return b;
  }

  function walkBlocks(nodes, out, ctx) {
    let current = null; // the paragraph loose inline content goes into
    const inlineTarget = () => current || (current = newBlock(out, ctx));
    for (const n of nodes) {
      if (n.text !== undefined) {
        if (!current && !n.text.trim()) continue;
        addInline(n, inlineTarget().runs, ctx.inline, ctx);
        continue;
      }
      const tag = n.tag;
      if (!BLOCK_TAGS.has(tag)) {
        if (tag === 'br' && !current) { const b = newBlock(out, ctx); b.keep = true; continue; }
        addInline(n, inlineTarget().runs, ctx.inline, ctx);
        continue;
      }
      current = null;
      if (tag === 'hr') { out.push({ type: 'hr' }); continue; }
      if (tag === 'table') { out.push(tableBlock(n, ctx)); continue; }
      if (tag === 'ul' || tag === 'ol') {
        const list = { type: tag, id: ++listCounter };
        walkBlocks(n.children, out, { ...ctx, list, level: ctx.list ? ctx.level + 1 : 0, align: undefined });
        continue;
      }
      if (tag === 'li') {
        const lctx = ctx.list ? ctx : { ...ctx, list: { type: 'ul', id: ++listCounter }, level: 0 };
        const b = newBlock(out, lctx, n);
        // Nested lists inside an item become their own items; the rest is this item's text.
        const nested = [];
        for (const c of n.children) {
          if (c.tag === 'ul' || c.tag === 'ol') nested.push(c);
          else if (c.tag && BLOCK_TAGS.has(c.tag) && c.tag !== 'li') {
            if (b.runs.length) b.runs.push({ br: true });
            for (const cc of c.children) addInline(cc, b.runs, inlineFrom(c, lctx.inline), lctx);
          } else addInline(c, b.runs, lctx.inline, lctx);
        }
        trimRuns(b.runs);
        for (const c of nested) walkBlocks([c], out, lctx);
        continue;
      }
      if (HEADINGS[tag]) { blockFrom(n, { ...ctx, style: tag }); continue; }
      if (tag === 'blockquote') { walkContainer(n, { ...ctx, style: 'quote' }); continue; }
      if (tag === 'pre') {
        const b = newBlock(out, { ...ctx, style: 'pre' }, n);
        const text = textOf(n).replace(/\n$/, '');
        text.split('\n').forEach((line, i) => { if (i) b.runs.push({ br: true }); if (line) b.runs.push({ text: line, code: true }); });
        b.keep = true;
        continue;
      }
      // p, div and friends: a paragraph, unless it holds other blocks.
      walkContainer(n, ctx);
    }
    if (current) trimRuns(current.runs);

    function blockFrom(el, c) {
      const b = newBlock(out, c, el);
      const inline = inlineFrom(el, c.inline);
      for (const child of el.children) {
        if (child.tag && BLOCK_TAGS.has(child.tag)) { trimRuns(b.runs); walkBlocks([child], out, c); }
        else addInline(child, b.runs, inline, c);
      }
      trimRuns(b.runs);
      if (!b.runs.length) b.keep = true; // an empty paragraph is a deliberate blank line
    }
    function walkContainer(el, c) {
      const hasBlocks = el.children.some((x) => x.tag && BLOCK_TAGS.has(x.tag));
      if (!hasBlocks) return blockFrom(el, c);
      walkBlocks(el.children, out, { ...c, align: alignOf(el) || c.align, inline: inlineFrom(el, c.inline) });
    }
  }

  function tableBlock(el, ctx) {
    const rows = [];
    for (const tr of findAll(el, 'tr')) {
      const row = [];
      for (const cell of tr.children.filter((c) => c.tag === 'td' || c.tag === 'th')) {
        const blocks = [];
        walkBlocks(cell.children, blocks, { style: 'p', inline: cell.tag === 'th' ? { b: true } : {}, list: null, level: 0 });
        row.push({ blocks: blocks.filter((b) => b.type !== 'p' || b.runs.length), colspan: +cell.attrs.colspan || 1, header: cell.tag === 'th' });
      }
      if (row.length) rows.push(row);
    }
    return { type: 'table', rows };
  }

  function inlineFrom(el, base) {
    const f = { ...base };
    const st = styleMap(el.attrs.style);
    switch (el.tag) {
      case 'b': case 'strong': f.b = true; break;
      case 'i': case 'em': case 'cite': case 'dfn': f.i = true; break;
      case 'u': case 'ins': f.u = true; break;
      case 's': case 'strike': case 'del': f.s = true; break;
      case 'sup': f.sup = true; break;
      case 'sub': f.sub = true; break;
      case 'code': case 'kbd': case 'samp': case 'tt': f.code = true; break;
      case 'a': if (el.attrs.href) f.href = el.attrs.href; break;
      case 'font':
        if (el.attrs.color) f.color = hexColor(el.attrs.color) || f.color;
        if (el.attrs.face) f.font = el.attrs.face.split(',')[0].replace(/["']/g, '').trim();
        if (el.attrs.size) f.size = FONT_SIZES[Math.min(7, Math.max(1, +el.attrs.size || 3))];
        break;
      case 'mark': f.highlight = true; break;
    }
    if (/^(bold|bolder|[6-9]00)$/.test(st['font-weight'] || '')) f.b = true;
    if (/^(normal|[1-4]00)$/.test(st['font-weight'] || '')) f.b = false;
    if (st['font-style'] === 'italic') f.i = true;
    const deco = st['text-decoration'] || st['text-decoration-line'] || '';
    if (/underline/.test(deco)) f.u = true;
    if (/line-through/.test(deco)) f.s = true;
    if (st.color) f.color = hexColor(st.color) || f.color;
    if (st['font-size']) f.size = points(st['font-size']) || f.size;
    if (st['font-family']) f.font = st['font-family'].split(',')[0].replace(/["']/g, '').trim();
    return f;
  }

  function addInline(n, runs, fmt, ctx) {
    if (n.text !== undefined) {
      const text = n.text.replace(/[\t\r\n ]+/g, ' ');
      if (!text) return;
      const prev = runs[runs.length - 1];
      if (!prev || prev.br || prev.image) { if (text === ' ') return; }
      const run = { text, ...clean(fmt) };
      if (prev && prev.text !== undefined && sameFormat(prev, run)) prev.text += text; else runs.push(run);
      return;
    }
    if (n.tag === 'br') { runs.push({ br: true }); return; }
    if (n.tag === 'img') {
      const w = parseInt(n.attrs.width, 10) || parseInt(styleMap(n.attrs.style).width, 10) || undefined;
      const h = parseInt(n.attrs.height, 10) || parseInt(styleMap(n.attrs.style).height, 10) || undefined;
      if (n.attrs.src) runs.push({ image: { src: n.attrs.src, width: w, height: h, alt: n.attrs.alt || '' } });
      return;
    }
    if (['script', 'style', 'head', 'title'].includes(n.tag)) return;
    const f = inlineFrom(n, fmt);
    for (const c of n.children || []) {
      if (c.tag && BLOCK_TAGS.has(c.tag)) { runs.push({ br: true }); for (const cc of c.children) addInline(cc, runs, inlineFrom(c, f), ctx); }
      else addInline(c, runs, f, ctx);
    }
  }
}

const FORMAT_KEYS = ['b', 'i', 'u', 's', 'sup', 'sub', 'code', 'color', 'font', 'size', 'href', 'highlight'];
function clean(f) { const o = {}; for (const k of FORMAT_KEYS) if (f[k]) o[k] = f[k]; return o; }
function sameFormat(a, b) { return FORMAT_KEYS.every((k) => (a[k] || undefined) === (b[k] || undefined)); }
function trimRuns(runs) {
  while (runs.length && runs[runs.length - 1].br) runs.pop();
  const first = runs.find((r) => r.text !== undefined);
  if (first && runs[0] === first) first.text = first.text.replace(/^ +/, '');
  const last = [...runs].reverse().find((r) => r.text !== undefined);
  if (last && runs[runs.length - 1] === last) last.text = last.text.replace(/ +$/, '');
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i].text === '') runs.splice(i, 1);
}

/* ------------------------------------------------------- blocks -> docx */

const DATA_URL = /^data:image\/(png|jpe?g|gif|bmp);base64,(.*)$/i;

/** Pixel size of a PNG, JPEG or GIF, from its bytes, or null. */
export function imageSize(bytes) {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) return { width: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, height: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
  if (b[0] === 0x47 && b[1] === 0x49) return { width: b[6] | b[7] << 8, height: b[8] | b[9] << 8 };
  if (b[0] === 0x42 && b[1] === 0x4d) return { width: b[18] | b[19] << 8 | b[20] << 16 | b[21] << 24, height: Math.abs(b[22] | b[23] << 8 | b[24] << 16 | b[25] << 24) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1], len = b[i + 2] << 8 | b[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: b[i + 7] << 8 | b[i + 8], height: b[i + 5] << 8 | b[i + 6] };
      i += 2 + len;
    }
  }
  return null;
}

/**
 * Build a docx.Document from blocks. `docx` is the docx library. Pictures
 * must be data: URLs (the editor keeps them that way); others are skipped.
 */
export function blocksToDocx(blocks, docx, { title = '' } = {}) {
  const { Document, Paragraph, TextRun, ExternalHyperlink, ImageRun, Table, TableRow, TableCell, WidthType, HeadingLevel, AlignmentType, BorderStyle, LevelFormat } = docx;
  const HEADING = { h1: HeadingLevel.HEADING_1, h2: HeadingLevel.HEADING_2, h3: HeadingLevel.HEADING_3, h4: HeadingLevel.HEADING_4, h5: HeadingLevel.HEADING_5, h6: HeadingLevel.HEADING_6 };
  const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };
  const MAX_W = 600; // px: the text column of a Letter page with 1" margins is about 6.5"
  const olIds = new Map();

  function textRun(r, extra = {}) {
    const o = { text: r.text, ...extra };
    if (r.b) o.bold = true;
    if (r.i) o.italics = true;
    if (r.u) o.underline = {};
    if (r.s) o.strike = true;
    if (r.sup) o.superScript = true;
    if (r.sub) o.subScript = true;
    if (r.color) o.color = r.color;
    if (r.size) o.size = Math.round(r.size * 2);
    if (r.code) o.font = 'Courier New';
    else if (r.font) o.font = r.font;
    if (r.highlight) o.highlight = 'yellow';
    return new TextRun(o);
  }
  function runs(list) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.br) { out.push(new TextRun({ break: 1 })); continue; }
      if (r.image) {
        const m = DATA_URL.exec(r.image.src || '');
        if (!m) { if (r.image.alt) out.push(new TextRun({ text: `[${r.image.alt}]`, italics: true })); continue; }
        const data = base64ToBytes(m[2]);
        const natural = imageSize(data) || { width: 300, height: 200 };
        let w = r.image.width || natural.width, h = r.image.height || (r.image.width ? Math.round(natural.height * r.image.width / natural.width) : natural.height);
        if (w > MAX_W) { h = Math.round(h * MAX_W / w); w = MAX_W; }
        const type = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
        out.push(new ImageRun({ type, data, transformation: { width: w, height: h }, altText: r.image.alt ? { name: r.image.alt, description: r.image.alt, title: r.image.alt } : undefined }));
        continue;
      }
      if (r.href) {
        // Neighbouring runs with the same link become one hyperlink.
        const group = [r];
        while (list[i + 1] && list[i + 1].href === r.href) group.push(list[++i]);
        out.push(new ExternalHyperlink({ link: r.href, children: group.map((g) => textRun(g, { style: 'Hyperlink' })) }));
        continue;
      }
      out.push(textRun(r));
    }
    return out;
  }
  function paragraph(b) {
    const o = { children: runs(b.runs) };
    if (b.align) o.alignment = ALIGN[b.align];
    if (b.type === 'li') {
      if (b.list === 'ol') {
        if (!olIds.has(b.listId)) olIds.set(b.listId, olIds.size + 1);
        o.numbering = { reference: 'wors-numbers', level: Math.min(b.level, 8), instance: olIds.get(b.listId) };
      } else o.bullet = { level: Math.min(b.level, 8) };
    } else if (HEADING[b.style]) o.heading = HEADING[b.style];
    else if (b.style === 'quote') { o.indent = { left: 720, right: 720 }; o.style = 'Quote'; }
    else if (b.style === 'pre') o.style = 'Code';
    return new Paragraph(o);
  }
  function convert(list) {
    const out = [];
    for (const b of list) {
      if (b.type === 'hr') out.push(new Paragraph({ children: [], border: { bottom: { color: 'auto', space: 1, style: BorderStyle.SINGLE, size: 6 } } }));
      else if (b.type === 'table') {
        const cols = Math.max(1, ...b.rows.map((r) => r.reduce((a, c) => a + (c.colspan || 1), 0)));
        out.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          columnWidths: Array.from({ length: cols }, () => Math.floor(9000 / cols)),
          rows: b.rows.map((row) => new TableRow({
            tableHeader: row.every((c) => c.header) || undefined,
            children: row.map((c) => new TableCell({ columnSpan: c.colspan > 1 ? c.colspan : undefined, children: c.blocks.length ? convert(c.blocks) : [new Paragraph('')] })),
          })),
        }));
      } else out.push(paragraph(b));
    }
    return out;
  }
  const levels = Array.from({ length: 9 }, (_, level) => ({
    level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START,
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
  }));
  return new Document({
    title: title || undefined,
    creator: 'WOrS Writer',
    styles: {
      paragraphStyles: [
        { id: 'Quote', name: 'Quote', basedOn: 'Normal', next: 'Normal', run: { italics: true, color: '555555' }, paragraph: { indent: { left: 720, right: 720 } } },
        { id: 'Code', name: 'Code', basedOn: 'Normal', next: 'Normal', run: { font: 'Courier New', size: 20 } },
      ],
      characterStyles: [{ id: 'Hyperlink', name: 'Hyperlink', basedOn: 'DefaultParagraphFont', run: { color: '0563C1', underline: { type: 'single' } } }],
    },
    numbering: { config: [{ reference: 'wors-numbers', levels }] },
    sections: [{ properties: {}, children: convert(blocks) }],
  });
}

/* ------------------------------------------------- blocks -> text, md */

function runsText(runs) { return runs.map((r) => (r.br ? '\n' : r.image ? (r.image.alt ? `[${r.image.alt}]` : '') : r.text)).join(''); }

export function blocksToText(blocks) {
  const out = [];
  const olCount = new Map();
  for (const b of blocks) {
    if (b.type === 'hr') out.push('----------');
    else if (b.type === 'table') out.push(b.rows.map((r) => r.map((c) => blocksToText(c.blocks).replace(/\s+/g, ' ').trim()).join('\t')).join('\n'));
    else if (b.type === 'li') {
      const n = (olCount.get(b.listId) || 0) + 1;
      olCount.set(b.listId, n);
      out.push('  '.repeat(b.level) + (b.list === 'ol' ? `${n}. ` : '• ') + runsText(b.runs));
    } else out.push(runsText(b.runs));
  }
  return out.join('\n') + (out.length ? '\n' : '');
}

function mdEscape(s) { return s.replace(/([\\`*_[\]#<>|])/g, '\\$1').replace(/^(\s*)([-+]|\d+\.)(\s)/, '$1\\$2$3'); }
function runsMarkdown(runs) {
  let out = '';
  for (const r of runs) {
    if (r.br) { out += '  \n'; continue; }
    if (r.image) { out += `![${r.image.alt || ''}](${r.image.src})`; continue; }
    let t = r.code ? '`' + r.text.replace(/`/g, '\u02cb') + '`' : mdEscape(r.text);
    const lead = /^\s*/.exec(t)[0], trail = /\s*$/.exec(t)[0];
    t = t.trim();
    if (!t) { out += lead; continue; }
    if (r.s) t = `~~${t}~~`;
    if (r.i) t = `*${t}*`;
    if (r.b) t = `**${t}**`;
    if (r.href) t = `[${t}](${r.href})`;
    out += lead + t + trail;
  }
  return out;
}
export function blocksToMarkdown(blocks) {
  const out = [];
  const olCount = new Map();
  let prev = null, topList = null;
  for (const b of blocks) {
    // Lists are tight; a new top-level list (or anything else) gets a blank line first.
    const sameList = b.type === 'li' && (b.level > 0 || b.listId === topList);
    const sep = prev && !(prev.type === 'li' && sameList) ? '\n' : '';
    if (b.type === 'li' && !b.level) topList = b.listId;
    if (b.type === 'hr') out.push(sep + '---');
    else if (b.type === 'table') {
      const rows = b.rows.map((r) => r.map((c) => runsMarkdown(c.blocks.flatMap((x, i) => (i ? [{ br: true }, ...(x.runs || [])] : x.runs || []))
        .map((run) => (c.header && run.b ? { ...run, b: false } : run))).replace(/\|/g, '\\|').replace(/ {2}\n/g, '<br>')));
      const cols = Math.max(...rows.map((r) => r.length));
      const line = (r) => '| ' + Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ') + ' |';
      out.push(sep + [line(rows[0]), '| ' + Array(cols).fill('---').join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n'));
    } else if (b.type === 'li') {
      const n = (olCount.get(b.listId) || 0) + 1;
      olCount.set(b.listId, n);
      out.push(sep + '   '.repeat(b.level) + (b.list === 'ol' ? `${n}. ` : '- ') + runsMarkdown(b.runs));
    } else if (b.style && /^h\d$/.test(b.style)) out.push(sep + '#'.repeat(+b.style[1]) + ' ' + runsMarkdown(b.runs));
    else if (b.style === 'quote') out.push(sep + runsMarkdown(b.runs).split('\n').map((l) => '> ' + l).join('\n'));
    else if (b.style === 'pre') out.push(sep + '```\n' + runsText(b.runs) + '\n```');
    else out.push(sep + (b.runs.length ? runsMarkdown(b.runs) : '&nbsp;'));
    prev = b;
  }
  return out.join('\n') + '\n';
}

/* ----------------------------------------------------- text, md -> HTML */

export function textToHtml(text) {
  const paras = String(text).replace(/\r\n?/g, '\n').split('\n');
  return paras.map((p) => (p ? `<p>${escapeText(p)}</p>` : '<p><br></p>')).join('');
}

function mdInline(s) {
  const codes = [];
  let t = s.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  t = escapeText(t);
  t = t.replace(/\\([\\`*_[\]#<>|~-])/g, (m, c) => `&#${c.charCodeAt(0)};`);
  t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, alt, src) => `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}">`);
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, txt, href) => `<a href="${escapeAttr(href)}">${txt}</a>`);
  t = t.replace(/(^|[^\w"])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (m, p, u) => `${p}<a href="${u}">${u}</a>`);
  t = t.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (m, a, b) => `<strong>${a ?? b}</strong>`);
  t = t.replace(/\*([^*]+)\*|(^|[^\w])_([^_]+)_(?!\w)/g, (m, a, p, b) => (a !== undefined ? `<em>${a}</em>` : `${p}<em>${b}</em>`));
  t = t.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  t = t.replace(/ {2,}$/g, '<br>');
  return t.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${escapeText(codes[+i])}</code>`);
}

/** CommonMark-ish: headings, emphasis, links, images, lists, quotes, code, rules, tables. */
export function markdownToHtml(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = /^```|^~~~/.exec(line))) {
      const fence = m[0];
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence)) body.push(lines[i++]);
      i++;
      out.push(`<pre>${escapeText(body.join('\n'))}</pre>`);
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { out.push(`<h${m[1].length}>${mdInline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdownToHtml(body.join('\n'))}</blockquote>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => mdInline(c.trim().replace(/\\\|/g, '|')));
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (listRe.test(line)) {
      // A run of list lines, nested by indentation.
      const items = [];
      while (i < lines.length && (listRe.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const l = lines[i++];
        const lm = listRe.exec(l);
        if (lm) items.push({ indent: lm[1].replace(/\t/g, '    ').length, ordered: /\d/.test(lm[2]), text: lm[3] });
        else items[items.length - 1].text += ' ' + l.trim();
      }
      let html = '';
      const stack = [];
      for (const it of items) {
        while (stack.length && it.indent < stack[stack.length - 1].indent) html += `</li></${stack.pop().tag}>`;
        const top = stack[stack.length - 1];
        const tag = it.ordered ? 'ol' : 'ul';
        if (top && it.indent === top.indent && top.tag !== tag) { html += `</li></${stack.pop().tag}>`; }
        const now = stack[stack.length - 1];
        if (!now || it.indent > now.indent) { stack.push({ indent: it.indent, tag }); html += `<${tag}><li>`; }
        else html += '</li><li>';
        html += mdInline(it.text);
      }
      while (stack.length) html += `</li></${stack.pop().tag}>`;
      out.push(html);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|~~~|\s*>|\s*([-*_])(\s*\2){2,}\s*$)/.test(lines[i]) && !listRe.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${para.map(mdInline).join('\n').replace(/<br>\n/g, '<br>')}</p>`);
  }
  return out.join('\n');
}

/* ------------------------------------------------------------ .odt -> HTML */

/**
 * OpenDocument text (content.xml, plus styles.xml for named styles) -> HTML.
 * `image(href)` returns a data: URL for a picture in the package, or null.
 */
export function odtToHtml(contentXml, stylesXml = '', image = () => null) {
  const content = parseMarkup(contentXml, { xml: true });
  const styles = new Map(); // name -> { parent, family, b, i, u, s, align, heading, bulleted }
  const lists = new Map(); // list style name -> ['bullet' | 'number', ...per level]
  for (const doc of [parseMarkup(stylesXml || '', { xml: true }), content]) {
    for (const st of findAll(doc, 'style:style')) {
      const tp = st.children.find((c) => c.tag === 'style:text-properties')?.attrs || {};
      const pp = st.children.find((c) => c.tag === 'style:paragraph-properties')?.attrs || {};
      styles.set(st.attrs['style:name'], {
        parent: st.attrs['style:parent-style-name'], display: st.attrs['style:display-name'] || st.attrs['style:name'],
        b: tp['fo:font-weight'] === 'bold' || undefined, i: tp['fo:font-style'] === 'italic' || undefined,
        u: (tp['style:text-underline-style'] && tp['style:text-underline-style'] !== 'none') || undefined,
        s: (tp['style:text-line-through-style'] && tp['style:text-line-through-style'] !== 'none') || undefined,
        color: hexColor(tp['fo:color']), align: { start: 'left', end: 'right', left: 'left', right: 'right', center: 'center', justify: 'justify' }[pp['fo:text-align']],
        list: st.attrs['style:list-style-name'],
      });
    }
    for (const ls of findAll(doc, 'text:list-style')) {
      lists.set(ls.attrs['style:name'], ls.children.filter((c) => c.tag && c.tag.startsWith('text:list-level-style')).map((c) => (c.tag === 'text:list-level-style-number' ? 'number' : 'bullet')));
    }
  }
  const resolve = (name, key, seen = 0) => {
    const s = styles.get(name);
    if (!s || seen > 10) return undefined;
    return s[key] !== undefined ? s[key] : resolve(s.parent, key, seen + 1);
  };
  const displayChain = (name) => { const out = []; for (let n = name, k = 0; n && k < 10; n = styles.get(n)?.parent, k++) out.push(String(styles.get(n)?.display || n)); return out.join(' '); };
  const fmtOpen = (name) => {
    let open = '', close = '';
    const wrap = (tag) => { open += `<${tag}>`; close = `</${tag}>` + close; };
    if (resolve(name, 'b')) wrap('strong');
    if (resolve(name, 'i')) wrap('em');
    if (resolve(name, 'u')) wrap('u');
    if (resolve(name, 's')) wrap('s');
    const color = resolve(name, 'color');
    if (color && color !== '000000') { open += `<span style="color:#${color}">`; close = '</span>' + close; }
    return [open, close];
  };
  const inline = (n) => {
    if (n.text !== undefined) return escapeText(n.text);
    switch (n.tag) {
      case 'text:span': { const [o, c] = fmtOpen(n.attrs['text:style-name']); return o + n.children.map(inline).join('') + c; }
      case 'text:a': return `<a href="${escapeAttr(n.attrs['xlink:href'] || '')}">${n.children.map(inline).join('')}</a>`;
      case 'text:line-break': return '<br>';
      case 'text:tab': return '\u00a0\u00a0\u00a0\u00a0';
      case 'text:s': return ' '.repeat(+n.attrs['text:c'] || 1);
      case 'draw:frame': {
        const img = findAll(n, 'draw:image')[0];
        const src = img && image(img.attrs['xlink:href']);
        const w = parseFloat(n.attrs['svg:width']) || 0, unit = /in$/.test(n.attrs['svg:width'] || '') ? 96 : /cm$/.test(n.attrs['svg:width'] || '') ? 37.8 : 0;
        return src ? `<img src="${escapeAttr(src)}"${w && unit ? ` width="${Math.round(w * unit)}"` : ''} alt="">` : '';
      }
      case 'text:note': case 'office:annotation': case 'text:bookmark': case 'text:bookmark-start': case 'text:bookmark-end': case 'text:soft-page-break': return '';
      default: return (n.children || []).map(inline).join('');
    }
  };
  const para = (n, tag) => {
    const name = n.attrs['text:style-name'];
    const align = resolve(name, 'align');
    const [o, c] = fmtOpen(name);
    const body = n.children.map(inline).join('');
    let t = tag;
    if (tag === 'p') {
      const chain = displayChain(name);
      if (/\bTitle\b/i.test(chain)) t = 'h1';
      else if (/Quot/i.test(chain)) t = 'blockquote';
      else if (/Preformatted|Source/i.test(chain)) t = 'pre';
    }
    return `<${t}${align && align !== 'left' ? ` style="text-align:${align}"` : ''}>${o}${body || (t === 'p' ? '<br>' : '')}${c}</${t}>`;
  };
  const block = (n, listStyle, level = 0) => {
    switch (n.tag) {
      case 'text:p': return para(n, 'p');
      case 'text:h': return para(n, 'h' + Math.min(6, +n.attrs['text:outline-level'] || 1));
      case 'text:list': {
        const style = n.attrs['text:style-name'] || listStyle;
        const kind = (lists.get(style) || [])[level] || 'bullet';
        const tag = kind === 'number' ? 'ol' : 'ul';
        const items = n.children.filter((c) => c.tag === 'text:list-item' || c.tag === 'text:list-header').map((li) => {
          const parts = li.children.map((c) => (c.tag === 'text:list' ? block(c, style, level + 1) : c.tag === 'text:p' || c.tag === 'text:h' ? inline(c) : block(c, style, level)));
          return `<li>${parts.join('')}</li>`;
        });
        return `<${tag}>${items.join('')}</${tag}>`;
      }
      case 'table:table': {
        const rows = findAll(n, 'table:table-row').map((r) => `<tr>${r.children.filter((c) => c.tag === 'table:table-cell').map((c) => {
          const span = +c.attrs['table:number-columns-spanned'] || 1;
          return `<td${span > 1 ? ` colspan="${span}"` : ''}>${c.children.map((x) => block(x)).join('')}</td>`;
        }).join('')}</tr>`);
        return `<table>${rows.join('')}</table>`;
      }
      case 'text:section': case 'text:index-body': case 'text:table-of-content': return n.children.map((c) => block(c, listStyle, level)).join('');
      default: return '';
    }
  };
  const body = find(content, 'office:text');
  return body ? sanitizeHtml(body.children.map((c) => block(c)).join('\n')) : '';
}
function find(node, tag) { return findAll(node, tag)[0] || null; }
