/*
 * A small, forgiving HTML and XML parser, in plain JavaScript.
 *
 * The office apps parse documents inside QuickJS, where asking the browser's
 * DOMParser would mean one bridge call per node. This reads the kind of HTML
 * a contenteditable produces (and what mammoth makes from a .docx), and the
 * XML inside .odt and .pptx files, into { tag, attrs, children } trees.
 */

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'template', 'noscript']);
// Opening one of these closes an open <p>.
const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  copy: '©', reg: '®', trade: '™', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°',
  times: '×', divide: '÷', laquo: '«', raquo: '»', shy: '­', ensp: ' ', emsp: ' ', thinsp: ' ',
};
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);?/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    const v = ENTITIES[e.toLowerCase()] ?? ENTITIES[e];
    return v !== undefined && (m.endsWith(';') || /^(amp|lt|gt|quot|nbsp)$/i.test(e)) ? v : m;
  });
}
export const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttr = (s) => escapeText(s).replace(/"/g, '&quot;');

const lastIndex = (list, f) => { for (let i = list.length - 1; i >= 0; i--) if (f(list[i])) return i; return -1; };

const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
function parseAttrs(src, xml) {
  const attrs = {};
  for (const m of src.matchAll(ATTR_RE)) {
    const name = xml ? m[1] : m[1].toLowerCase();
    attrs[name] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return attrs;
}

/**
 * Parse markup into a tree: elements are { tag, attrs, children }, text is
 * { text }. HTML tag names are lower-cased; XML ones are kept as written.
 */
export function parseMarkup(src, { xml = false } = {}) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const s = String(src);
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/\s*([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  let last = 0, m;
  const text = (t) => {
    if (!t) return;
    const node = top();
    const prev = node.children[node.children.length - 1];
    const v = decodeEntities(t);
    if (prev && prev.text !== undefined) prev.text += v; else node.children.push({ text: v });
  };
  const close = (tag) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i].tag === tag) { stack.length = i; return true; }
    }
    return false;
  };
  while ((m = re.exec(s))) {
    text(s.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== undefined) { const node = top(); node.children.push({ text: m[1] }); continue; }
    if (m[2]) { close(xml ? m[2] : m[2].toLowerCase()); continue; }
    if (!m[3]) continue; // comment, doctype, processing instruction
    const tag = xml ? m[3] : m[3].toLowerCase();
    const el = { tag, attrs: parseAttrs(m[4] || '', xml), children: [] };
    if (!xml) {
      if (CLOSES_P.has(tag) && stack.some((n) => n.tag === 'p')) close('p');
      if (tag === 'li') { const i = lastIndex(stack, (n) => n.tag === 'li' || n.tag === 'ul' || n.tag === 'ol'); if (i > 0 && stack[i].tag === 'li') stack.length = i; }
      if (tag === 'tr') { const i = lastIndex(stack, (n) => n.tag === 'tr' || n.tag === 'table'); if (i > 0 && stack[i].tag === 'tr') stack.length = i; }
      if (tag === 'td' || tag === 'th') { const i = lastIndex(stack, (n) => n.tag === 'td' || n.tag === 'th' || n.tag === 'tr'); if (i > 0 && stack[i].tag !== 'tr') stack.length = i; }
      if (RAW.has(tag)) {
        const end = s.toLowerCase().indexOf(`</${tag}`, last);
        const body = s.slice(last, end < 0 ? s.length : end);
        if (tag === 'textarea' || tag === 'title') el.children.push({ text: decodeEntities(body) });
        top().children.push(el);
        last = end < 0 ? s.length : s.indexOf('>', end) + 1;
        re.lastIndex = last;
        continue;
      }
    }
    top().children.push(el);
    if (!m[5] && !(!xml && VOID.has(tag))) stack.push(el);
  }
  text(s.slice(last));
  return root;
}

/** All descendant elements with this tag (XML: exact name, or local name after a prefix when `local`). */
export function findAll(node, tag, out = []) {
  for (const c of node.children || []) {
    if (c.tag === tag) out.push(c);
    if (c.children) findAll(c, tag, out);
  }
  return out;
}
export const find = (node, tag) => findAll(node, tag)[0] || null;
export const textOf = (node) => (node.text !== undefined ? node.text : (node.children || []).map(textOf).join(''));

/* -------------------------------------------------------- safe HTML out */

const SAFE_TAGS = new Set(['p', 'div', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'code', 'pre', 'kbd',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'caption', 'colgroup', 'col', 'font', 'mark', 'small', 'big', 'figure', 'figcaption', 'section', 'article', 'header', 'footer', 'main', 'center']);
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'title', 'head', 'svg', 'math', 'form', 'button', 'select', 'textarea', 'input']);
const SAFE_STYLE = new Set(['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'font-size', 'font-family', 'width', 'height', 'margin-left', 'padding-left', 'vertical-align', 'border', 'border-collapse']);

const safeUrl = (u, img) => {
  const v = String(u).trim();
  if (img) return /^(data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,|https?:|blob:)/i.test(v) || !/^[a-z][a-z0-9+.-]*:/i.test(v);
  return /^(https?:|mailto:|tel:|#)/i.test(v) || !/^[a-z][a-z0-9+.-]*:/i.test(v);
};
export function safeStyle(style) {
  return String(style || '').split(';').map((d) => d.trim()).filter(Boolean).filter((d) => {
    const [k, ...v] = d.split(':');
    const val = v.join(':');
    return SAFE_STYLE.has(k.trim().toLowerCase()) && !/url\(|expression|javascript:/i.test(val);
  }).join('; ');
}

/** Serialise a tree back to HTML, keeping only tags, attributes and styles that can't run code. */
export function toSafeHtml(node) {
  if (node.text !== undefined) return escapeText(node.text);
  if (DROP_WITH_CONTENT.has(node.tag)) return '';
  const inner = (node.children || []).map(toSafeHtml).join('');
  if (node.tag === '#root' || !SAFE_TAGS.has(node.tag)) return inner;
  const a = node.attrs || {};
  const out = [];
  for (const [k, v] of Object.entries(a)) {
    if (k === 'href' && safeUrl(v, false)) out.push(`href="${escapeAttr(v)}"`);
    else if (k === 'src' && node.tag === 'img' && safeUrl(v, true)) out.push(`src="${escapeAttr(v)}"`);
    else if (['alt', 'title', 'colspan', 'rowspan', 'width', 'height', 'align', 'start', 'type', 'color', 'face', 'size'].includes(k)) out.push(`${k}="${escapeAttr(v)}"`);
    else if (k === 'style') { const st = safeStyle(v); if (st) out.push(`style="${escapeAttr(st)}"`); }
  }
  const open = `<${node.tag}${out.length ? ' ' + out.join(' ') : ''}>`;
  return VOID.has(node.tag) ? open : `${open}${inner}</${node.tag}>`;
}
export const sanitizeHtml = (html) => toSafeHtml(parseMarkup(html));

/** The <body> of an HTML document, or the whole thing if it's a fragment. */
export function bodyOf(html) {
  const m = /<body[^>]*>([\s\S]*?)(<\/body>|$)/i.exec(html);
  return m ? m[1] : html;
}
