/*
 * Slides' presentation model, themes, and .pptx export and import. Pure
 * JavaScript: PptxGenJS and JSZip are passed in, nothing touches the DOM.
 *
 * A deck is
 *   { format: 'wors-slides', version: 1, theme, slides: [{ bg, notes, els }] }
 * on a 960 x 540 canvas (16:9, 96 per inch, so 10 x 5.625 inches). Elements:
 *   { type: 'text', x, y, w, h, html, size (pt), color, bold, italic, underline, align, font }
 *   { type: 'image', x, y, w, h, src (a data: URL) }
 *   { type: 'shape', shape: 'rect' | 'ellipse', x, y, w, h, fill, line }
 * Colours are "#rrggbb"; a missing one means the theme's.
 */
import { htmlToBlocks, hexColor } from '../writer/convert.js';
import { parseMarkup, findAll, escapeText, escapeAttr } from '../office/markup.js';

export const W_PX = 960, H_PX = 540;

export const THEMES = {
  light: { name: 'Light', bg: '#ffffff', fg: '#1f2330', accent: '#4f6bed', font: 'Calibri' },
  dark: { name: 'Dark', bg: '#16182b', fg: '#ecedf7', accent: '#8c8cff', font: 'Calibri' },
  wors: { name: 'WOrS', bg: '#2a1f5c', fg: '#ffffff', accent: '#ff7ad9', font: 'Segoe UI' },
  ocean: { name: 'Ocean', bg: '#0f3b5f', fg: '#f1f7fb', accent: '#4fd1c5', font: 'Calibri' },
  sunset: { name: 'Sunset', bg: '#fff4e6', fg: '#3b1f0e', accent: '#e8590c', font: 'Calibri' },
  forest: { name: 'Forest', bg: '#f1f7ee', fg: '#1d3b2a', accent: '#2f9e44', font: 'Calibri' },
  paper: { name: 'Paper', bg: '#fbf7ef', fg: '#2b2b2b', accent: '#b5542b', font: 'Georgia' },
};
export const themeOf = (deck) => THEMES[deck.theme] || THEMES.light;

let counter = 0;
export const newId = () => `e${Date.now().toString(36)}${(counter++).toString(36)}`;

export function titleSlide(title = 'Click to add a title', subtitle = 'Click to add a subtitle') {
  return { id: newId(), notes: '', els: [
    { id: newId(), type: 'text', role: 'title', x: 80, y: 170, w: 800, h: 110, html: escapeText(title), size: 44, bold: true, align: 'center' },
    { id: newId(), type: 'text', role: 'subtitle', x: 80, y: 290, w: 800, h: 70, html: escapeText(subtitle), size: 24, align: 'center' },
  ] };
}
export function contentSlide(title = 'Click to add a title', body = ['Click to add text']) {
  return { id: newId(), notes: '', els: [
    { id: newId(), type: 'text', role: 'title', x: 60, y: 36, w: 840, h: 80, html: escapeText(title), size: 36, bold: true },
    { id: newId(), type: 'text', role: 'body', x: 60, y: 132, w: 840, h: 360, html: `<ul>${body.map((b) => `<li>${escapeText(b)}</li>`).join('')}</ul>`, size: 24 },
  ] };
}
/**
 * A text box still holding the prompt a new slide came with ("Click to add a
 * title") is a placeholder: the editor shows it, the show, print and .pptx
 * leave it out. It is recognised by its text, so the file format stays as it is.
 */
const PROMPTS = new Set(['Click to add a title', 'Click to add a subtitle', '<ul><li>Click to add text</li></ul>']);
export const isPlaceholder = (el) => el.type === 'text' && PROMPTS.has(String(el.html || '').trim());
export function blankSlide() { return { id: newId(), notes: '', els: [] }; }
export function newDeck() { return { format: 'wors-slides', version: 1, theme: 'light', slides: [titleSlide()] }; }

/** Check and repair a deck read from a .wslides file. */
export function normalizeDeck(d) {
  if (!d || d.format !== 'wors-slides' || !Array.isArray(d.slides)) throw Object.assign(new Error("that isn't a WOrS Slides file"), { status: 415 });
  const num = (v, dflt) => (Number.isFinite(+v) ? +v : dflt);
  return {
    format: 'wors-slides', version: 1, theme: THEMES[d.theme] ? d.theme : 'light',
    slides: d.slides.map((s) => ({
      id: s.id || newId(), notes: String(s.notes || ''), bg: hexColor(s.bg) ? '#' + hexColor(s.bg).toLowerCase() : undefined,
      els: (s.els || []).filter((e) => e && ['text', 'image', 'shape'].includes(e.type)).map((e) => ({
        ...e, id: e.id || newId(), x: num(e.x, 0), y: num(e.y, 0), w: Math.max(4, num(e.w, 200)), h: Math.max(4, num(e.h, 60)),
        ...(e.type === 'text' ? { html: String(e.html || ''), size: num(e.size, 24) } : {}),
      })),
    })),
  };
}

/* --------------------------------------------------------------- export */

const hex6 = (c) => hexColor(c);

/** Text element HTML -> PptxGenJS text runs: one paragraph per block, bullets for list items. */
export function textRuns(el, theme) {
  const blocks = htmlToBlocks(el.html || '');
  const runs = [];
  const flat = [];
  for (const b of blocks) {
    if (b.type === 'table') for (const row of b.rows) flat.push({ type: 'p', runs: [{ text: row.map((c) => c.blocks.map((x) => (x.runs || []).map((r) => r.text || '').join('')).join(' ')).join('    ') }] });
    else if (b.type !== 'hr') flat.push(b);
  }
  flat.forEach((b, i) => {
    const para = { breakLine: i < flat.length - 1 };
    if (b.type === 'li') { para.bullet = b.list === 'ol' ? { type: 'number' } : true; if (b.level) para.indentLevel = b.level; }
    if (b.align && b.align !== (el.align || 'left')) para.align = b.align === 'justify' ? 'justify' : b.align;
    const parts = b.runs.filter((r) => r.text !== undefined || r.br);
    if (!parts.length) parts.push({ text: '' });
    parts.forEach((r, j) => {
      const o = {};
      if (r.br) { runs.push({ text: '', options: { softBreakBefore: false, breakLine: true } }); return; }
      if (r.b) o.bold = true;
      if (r.i) o.italic = true;
      if (r.u) o.underline = { style: 'sng' };
      if (r.s) o.strike = 'sngStrike';
      if (r.color) o.color = r.color;
      if (r.size) o.fontSize = r.size;
      if (r.href) o.hyperlink = { url: r.href };
      if (r.font) o.fontFace = r.font;
      if (j === parts.length - 1) Object.assign(o, para);
      else if (j === 0) { if (para.bullet) o.bullet = para.bullet; if (para.indentLevel) o.indentLevel = para.indentLevel; if (para.align) o.align = para.align; }
      runs.push({ text: r.text, options: o });
    });
  });
  if (!runs.length) runs.push({ text: '', options: {} });
  return runs;
}

/** Build a PptxGenJS presentation from a deck. Write it with .write({ outputType: 'base64' }). */
export function deckToPptx(deck, PptxGenJS, { title = '' } = {}) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.author = 'WOrS Slides';
  if (title) pptx.title = title;
  const theme = themeOf(deck);
  const inch = (px) => Math.round(px / 96 * 1000) / 1000;
  for (const slide of deck.slides) {
    const s = pptx.addSlide();
    s.background = { color: hex6(slide.bg || theme.bg) };
    for (const el of slide.els) {
      if (isPlaceholder(el)) continue;
      const box = { x: inch(el.x), y: inch(el.y), w: inch(el.w), h: inch(el.h) };
      if (el.type === 'text') {
        s.addText(textRuns(el, theme), {
          ...box, fontFace: el.font || theme.font, fontSize: el.size || 24, color: hex6(el.color || theme.fg),
          bold: !!el.bold, italic: !!el.italic, underline: el.underline ? { style: 'sng' } : undefined,
          align: el.align || 'left', valign: el.role === 'title' && el.align === 'center' ? 'middle' : 'top', margin: 4, fit: 'none',
        });
      } else if (el.type === 'image' && /^data:image\//.test(el.src || '')) {
        s.addImage({ ...box, data: el.src.slice(5) });
      } else if (el.type === 'shape') {
        const fill = hex6(el.fill || theme.accent);
        s.addShape(el.shape === 'ellipse' ? pptx.ShapeType.ellipse : pptx.ShapeType.rect, {
          ...box, fill: { color: fill }, line: el.line ? { color: hex6(el.line), width: 1.5 } : { color: fill, width: 0 },
        });
      }
    }
    if (slide.notes) s.addNotes(slide.notes);
  }
  return pptx;
}

/* --------------------------------------------------------------- import */

const EMU_PER_INCH = 914400;
const attr = (n, name) => (n && n.attrs ? n.attrs[name] : undefined);
const child = (n, tag) => (n && n.children ? n.children.find((c) => c.tag === tag) : undefined);
const path = (n, ...tags) => tags.reduce((x, t) => child(x, t), n);
const resolvePath = (base, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const p of target.split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  return parts.join('/');
};
function rels(xml, base) {
  const out = {};
  if (!xml) return out;
  for (const r of findAll(parseMarkup(xml, { xml: true }), 'Relationship')) out[r.attrs.Id] = { target: resolvePath(base, r.attrs.Target), type: r.attrs.Type || '', external: r.attrs.TargetMode === 'External' };
  return out;
}
const relsPath = (p) => p.replace(/([^/]+)$/, '_rels/$1.rels');

function srgb(n) {
  const fill = child(n, 'a:solidFill');
  const c = child(fill, 'a:srgbClr');
  return c ? '#' + c.attrs.val.toLowerCase() : undefined;
}
const SCHEME = { tx1: 'fg', dk1: 'fg', tx2: 'fg', dk2: 'fg', bg1: 'bg', lt1: 'bg', bg2: 'bg', lt2: 'bg', accent1: 'accent', accent2: 'accent', hlink: 'accent' };

/**
 * Read a .pptx into a deck: text boxes (with bold, italic, underline, colour,
 * size, alignment and bullets), pictures, filled rectangles and ellipses,
 * slide backgrounds and speaker notes. Charts, tables, animations and
 * theme-only colours are not imported. `zip` is a JSZip instance.
 */
export async function pptxToDeck(zip) {
  const text = async (p) => { const f = zip.file(p); return f ? f.async('string') : null; };
  const presXml = await text('ppt/presentation.xml');
  if (!presXml) throw Object.assign(new Error('no ppt/presentation.xml: not a PowerPoint file'), { status: 415 });
  const pres = parseMarkup(presXml, { xml: true });
  const sz = findAll(pres, 'p:sldSz')[0];
  const cx = +(attr(sz, 'cx') || 12192000), cy = +(attr(sz, 'cy') || 6858000);
  const scale = Math.min(W_PX / cx, H_PX / cy);
  const offX = (W_PX - cx * scale) / 2, offY = (H_PX - cy * scale) / 2;
  const presRels = rels(await text('ppt/_rels/presentation.xml.rels'), 'ppt/presentation.xml');
  const order = findAll(pres, 'p:sldId').map((s) => presRels[s.attrs['r:id']]?.target).filter(Boolean);
  const deck = { format: 'wors-slides', version: 1, theme: 'light', slides: [] };
  const cache = new Map();
  const load = async (p) => { if (!cache.has(p)) { const x = await text(p); cache.set(p, x ? { tree: parseMarkup(x, { xml: true }), rels: rels(await text(relsPath(p)), p) } : null); } return cache.get(p); };

  // Placeholders without a position take their layout's (or master's).
  const phKey = (ph) => attr(ph, 'type') || (attr(ph, 'idx') ? 'idx' + attr(ph, 'idx') : 'body');
  async function placeholderXfrm(part, ph) {
    for (let p = part, depth = 0; p && depth < 3; depth++) {
      const parentRel = Object.values(p.rels).find((r) => /\/(slideLayout|slideMaster)$/.test(r.type));
      if (!parentRel) return null;
      const parent = await load(parentRel.target);
      if (!parent) return null;
      for (const sp of findAll(parent.tree, 'p:sp')) {
        const pph = findAll(sp, 'p:ph')[0];
        if (!pph) continue;
        const same = phKey(pph) === phKey(ph) || (attr(ph, 'idx') && attr(pph, 'idx') === attr(ph, 'idx')) || (/title/i.test(phKey(ph)) && /title/i.test(phKey(pph)));
        const xfrm = findAll(sp, 'a:xfrm')[0];
        if (same && xfrm) return xfrm;
      }
      p = parent;
    }
    return null;
  }
  const box = (xfrm) => {
    const off = child(xfrm, 'a:off'), ext = child(xfrm, 'a:ext');
    return {
      x: Math.round(offX + +(attr(off, 'x') || 0) * scale), y: Math.round(offY + +(attr(off, 'y') || 0) * scale),
      w: Math.max(4, Math.round(+(attr(ext, 'cx') || 0) * scale)), h: Math.max(4, Math.round(+(attr(ext, 'cy') || 0) * scale)),
    };
  };

  for (const slidePath of order) {
    const part = await load(slidePath);
    if (!part) continue;
    const slide = { id: newId(), notes: '', els: [] };
    const bg = findAll(part.tree, 'p:bgPr')[0];
    if (bg && srgb(bg)) slide.bg = srgb(bg);
    const walk = async (node) => {
      for (const n of node.children || []) {
        if (n.tag === 'p:grpSp') { await walk(n); continue; }
        if (n.tag === 'p:pic') {
          const blip = findAll(n, 'a:blip')[0];
          const rel = blip && part.rels[blip.attrs['r:embed']];
          const xfrm = findAll(n, 'a:xfrm')[0];
          if (!rel || !xfrm || !zip.file(rel.target)) continue;
          const ext = (/\.([a-z]+)$/i.exec(rel.target) || [, 'png'])[1].toLowerCase();
          const mime = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', svg: 'svg+xml', webp: 'webp' }[ext];
          if (!mime) continue;
          slide.els.push({ id: newId(), type: 'image', ...box(xfrm), src: `data:image/${mime};base64,${await zip.file(rel.target).async('base64')}` });
          continue;
        }
        if (n.tag !== 'p:sp') continue;
        const ph = findAll(n, 'p:ph')[0];
        let xfrm = path(n, 'p:spPr', 'a:xfrm');
        if (!xfrm && ph) xfrm = await placeholderXfrm(part, ph);
        if (!xfrm) continue;
        const b = box(xfrm);
        const spPr = child(n, 'p:spPr');
        const geom = attr(child(spPr, 'a:prstGeom'), 'prst');
        const fill = srgb(spPr);
        if (fill && (geom === 'rect' || geom === 'ellipse' || geom === 'roundRect')) {
          const ln = child(spPr, 'a:ln');
          slide.els.push({ id: newId(), type: 'shape', shape: geom === 'ellipse' ? 'ellipse' : 'rect', ...b, fill, line: ln ? srgb(ln) : undefined });
        }
        const tx = child(n, 'p:txBody');
        if (!tx) continue;
        const type = ph ? phKey(ph) : '';
        const isTitle = /title/i.test(type) && !/sub/i.test(type);
        const bulletsByDefault = ph && (type === 'body' || /^idx/.test(type));
        let html = '', firstSize = 0, firstColor, align;
        let list = null;
        const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
        for (const p of tx.children.filter((c) => c.tag === 'a:p')) {
          const pPr = child(p, 'a:pPr');
          const pAlign = { ctr: 'center', r: 'right', just: 'justify' }[attr(pPr, 'algn')];
          if (align === undefined) align = pAlign || 'left';
          const bullet = child(pPr, 'a:buNone') ? null : child(pPr, 'a:buAutoNum') ? 'ol' : child(pPr, 'a:buChar') || bulletsByDefault ? 'ul' : null;
          let inner = '';
          for (const r of p.children) {
            if (r.tag === 'a:br') { inner += '<br>'; continue; }
            if (r.tag !== 'a:r' && r.tag !== 'a:fld') continue;
            const rPr = child(r, 'a:rPr');
            const t = escapeText((child(r, 'a:t')?.children || []).map((x) => x.text || '').join(''));
            if (!t) continue;
            const size = +(attr(rPr, 'sz') || 0) / 100;
            const color = srgb(rPr);
            if (!firstSize && size) firstSize = size;
            if (firstColor === undefined) firstColor = color || null;
            let s = t;
            if (attr(rPr, 'b') === '1') s = `<b>${s}</b>`;
            if (attr(rPr, 'i') === '1') s = `<i>${s}</i>`;
            if (attr(rPr, 'u') && attr(rPr, 'u') !== 'none') s = `<u>${s}</u>`;
            const style = [color && color !== firstColor ? `color:${color}` : '', size && firstSize && size !== firstSize ? `font-size:${size}pt` : ''].filter(Boolean).join(';');
            if (style) s = `<span style="${escapeAttr(style)}">${s}</span>`;
            const link = child(rPr, 'a:hlinkClick');
            const href = link && part.rels[link.attrs['r:id']];
            if (href && href.external) s = `<a href="${escapeAttr(href.target.replace(/^.*?(https?:)/, '$1'))}">${s}</a>`;
            inner += s;
          }
          if (bullet && inner) {
            if (list !== bullet) { closeList(); html += `<${bullet}>`; list = bullet; }
            html += `<li>${inner}</li>`;
          } else {
            closeList();
            html += `<div${pAlign && pAlign !== align ? ` style="text-align:${pAlign}"` : ''}>${inner || '<br>'}</div>`;
          }
        }
        closeList();
        if (!html.replace(/<[^>]+>/g, '').trim() && !/<img/.test(html)) continue;
        slide.els.push({
          id: newId(), type: 'text', role: isTitle ? 'title' : bulletsByDefault ? 'body' : undefined, ...b, html,
          size: firstSize || (isTitle ? (type === 'ctrTitle' ? 44 : 36) : type === 'subTitle' ? 24 : bulletsByDefault ? 22 : 18),
          bold: isTitle || undefined, align: align && align !== 'left' ? align : undefined, color: firstColor || undefined,
        });
      }
    };
    const tree = findAll(part.tree, 'p:spTree')[0];
    if (tree) await walk(tree);
    const notesRel = Object.values(part.rels).find((r) => /notesSlide/.test(r.type));
    if (notesRel) {
      const notes = await load(notesRel.target);
      if (notes) {
        const body = findAll(notes.tree, 'p:sp').find((sp) => attr(findAll(sp, 'p:ph')[0], 'type') === 'body');
        if (body) slide.notes = findAll(body, 'a:p').map((p) => findAll(p, 'a:t').map((t) => (t.children || []).map((x) => x.text || '').join('')).join('')).join('\n').trim();
      }
    }
    deck.slides.push(slide);
  }
  if (!deck.slides.length) deck.slides.push(blankSlide());
  // A dark first slide means a dark deck: pick the theme that matches.
  const bg0 = hexColor(deck.slides[0].bg);
  if (bg0 && parseInt(bg0.slice(0, 2), 16) + parseInt(bg0.slice(2, 4), 16) + parseInt(bg0.slice(4, 6), 16) < 240) deck.theme = 'dark';
  return deck;
}

/* ------------------------------------------------------------- rendering */

/** A slide as HTML for the stage, the thumbnails, the show and print. `audience` leaves placeholders out. */
export function slideHtml(slide, deck, { selected = null, editing = null, audience = false } = {}) {
  const t = themeOf(deck);
  let html = `<div class="slide" style="background:${escapeAttr(slide.bg || t.bg)};color:${escapeAttr(t.fg)};font-family:${escapeAttr(fontStack(t.font))}">`;
  for (const el of slide.els) {
    if (audience && isPlaceholder(el)) continue;
    const pos = `left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px`;
    const sel = el.id === selected ? ' sel' : '';
    const handle = el.id === selected ? '<span class="handle" aria-hidden="true"></span>' : '';
    if (el.type === 'text') {
      const st = [pos, `font-size:${(el.size || 24) * 4 / 3}px`, el.color ? `color:${el.color}` : '', el.bold ? 'font-weight:700' : '', el.italic ? 'font-style:italic' : '',
        el.underline ? 'text-decoration:underline' : '', el.align ? `text-align:${el.align}` : '', el.font ? `font-family:${fontStack(el.font)}` : '',
        el.role === 'title' && el.align === 'center' ? 'display:flex;flex-direction:column;justify-content:center' : ''].filter(Boolean).join(';');
      html += `<div class="el el-text${sel}${el.role ? ' role-' + el.role : ''}${isPlaceholder(el) ? ' placeholder' : ''}" data-id="${el.id}" style="${escapeAttr(st)}"${el.id === editing ? ' contenteditable="true"' : ''}>${el.html || ''}${el.id === editing ? '' : handle}</div>`;
    } else if (el.type === 'image') {
      html += `<div class="el el-image${sel}" data-id="${el.id}" style="${pos}"><img src="${escapeAttr(el.src)}" alt="" draggable="false">${handle}</div>`;
    } else if (el.type === 'shape') {
      const st = [pos, `background:${el.fill || t.accent}`, el.shape === 'ellipse' ? 'border-radius:50%' : '', el.line ? `border:2px solid ${el.line}` : ''].filter(Boolean).join(';');
      html += `<div class="el el-shape${sel}" data-id="${el.id}" style="${escapeAttr(st)}">${handle}</div>`;
    }
  }
  return html + '</div>';
}
export const fontStack = (f) => `${/\s/.test(f) ? `'${f}'` : f}, Carlito, 'Segoe UI', system-ui, sans-serif`;
