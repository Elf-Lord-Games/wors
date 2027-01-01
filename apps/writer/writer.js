/*
 * Writer: a word processor. The page is a contenteditable; files are .docx
 * (read with mammoth, written with docx), .odt (read), .html, .md and .txt.
 */
import { W, fs, norm, $, extOf, baseName, dirName, stem, lib, readBase64, writeBase64, base64ToBlob, blobToBase64, MIME, fileDialog, documentWindow, okToDiscard, printWindow, fail } from '../office/office.js';
import { base64ToBytes } from '../office/textcodec.js';
import { sanitizeHtml, bodyOf, escapeText, escapeAttr } from '../office/markup.js';
import { htmlToBlocks, blocksToDocx, blocksToMarkdown, blocksToText, markdownToHtml, textToHtml, odtToHtml } from './convert.js';

W.applyTheme('writer');
const page = $('page');
const OPENS = ['docx', 'odt', 'html', 'htm', 'md', 'markdown', 'txt'];
const WRITES = ['docx', 'html', 'htm', 'md', 'markdown', 'txt'];
const FORMATS = [
  { ext: 'docx', label: 'Word document (.docx)' },
  { ext: 'html', label: 'Web page (.html)' },
  { ext: 'md', label: 'Markdown (.md)' },
  { ext: 'txt', label: 'Plain text (.txt)' },
];

const doc = documentWindow({ name: 'Writer', onSave: save, onSaveAs: saveAs, onOpen: openDialog, onPrint: print });
document.execCommand('defaultParagraphSeparator', false, 'p');

/* ----------------------------------------------------------- editing */

const fmt = $('fmt');
// Toolbar buttons mustn't take the focus (and the selection) away from the page.
fmt.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
fmt.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-cmd]');
  if (!b) return;
  page.focus();
  document.execCommand(b.dataset.cmd, false, null);
  changed();
});
$('block').onchange = (e) => { page.focus(); document.execCommand('formatBlock', false, e.target.value); changed(); };
$('font').onchange = (e) => { page.focus(); if (e.target.value) document.execCommand('fontName', false, e.target.value); changed(); };
$('size').onchange = (e) => { page.focus(); if (e.target.value) document.execCommand('fontSize', false, e.target.value); e.target.value = ''; changed(); };
$('color').oninput = (e) => { page.focus(); document.execCommand('foreColor', false, e.target.value); changed(); };

let stateQueued = false;
function refreshState() {
  stateQueued = false;
  const states = {};
  for (const b of fmt.querySelectorAll('button[data-state]')) {
    let on = false;
    try { on = document.queryCommandState(b.dataset.cmd); } catch { /* not in the page */ }
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    states[b.dataset.cmd] = on;
  }
  const block = String(document.queryCommandValue('formatBlock') || 'p').toLowerCase().replace(/[<>]/g, '');
  $('block').value = ['h1', 'h2', 'h3', 'blockquote', 'pre'].includes(block) ? block : 'p';
}
document.addEventListener('selectionchange', () => { if (!stateQueued) { stateQueued = true; requestAnimationFrame(refreshState); } });

let countTimer = 0;
function changed() {
  doc.markDirty();
  clearTimeout(countTimer);
  countTimer = setTimeout(countWords, 400);
}
function countWords() {
  const text = page.innerText || '';
  const words = (text.match(/[\p{L}\p{N}'’-]+/gu) || []).length;
  $('words').textContent = `${words} word${words === 1 ? '' : 's'} · ${text.replace(/\s/g, '').length} characters`;
}
page.addEventListener('input', changed);

// Pasted HTML is cleaned first: no scripts, no styles from elsewhere, no tracking pixels.
page.addEventListener('paste', (e) => {
  const html = e.clipboardData && e.clipboardData.getData('text/html');
  if (!html) return;
  e.preventDefault();
  document.execCommand('insertHTML', false, sanitizeHtml(bodyOf(html)));
  changed();
});

page.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); insertLink(); }
  if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    const inList = document.queryCommandState('insertUnorderedList') || document.queryCommandState('insertOrderedList');
    if (inList) document.execCommand(e.shiftKey ? 'outdent' : 'indent'); else if (!e.shiftKey) document.execCommand('insertText', false, '\t');
    changed();
  }
});
// Ctrl+click follows a link, in the Browser.
page.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); W.open(a.getAttribute('href')).catch(() => {}); }
});

async function insertLink() {
  const sel = document.getSelection();
  const range = sel.rangeCount ? sel.getRangeAt(0) : null;
  const url = await W.ask('Link to (a web address):', 'https://');
  if (!url || url === 'https://') return;
  page.focus();
  if (range) { sel.removeAllRanges(); sel.addRange(range); }
  if (sel.isCollapsed) document.execCommand('insertHTML', false, `<a href="${escapeAttr(url)}">${escapeText(url)}</a>`);
  else document.execCommand('createLink', false, url);
  changed();
}
$('link').onclick = insertLink;

$('image').onclick = async () => {
  const sel = document.getSelection();
  const range = sel.rangeCount ? sel.getRangeAt(0) : null;
  const p = await fileDialog({ title: 'Insert a picture', dir: '/home/user/Pictures', exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'], accept: 'image/*' });
  if (!p) return;
  try {
    const blob = await fs.readBlob(p);
    const type = { jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml' }[extOf(p)] || `image/${extOf(p)}`;
    const src = `data:${type};base64,${await blobToBase64(blob)}`;
    page.focus();
    if (range) { sel.removeAllRanges(); sel.addRange(range); }
    document.execCommand('insertHTML', false, `<img src="${src}" alt="${escapeAttr(stem(p))}">`);
    changed();
  } catch (e) { fail(doc, e, p); }
};

$('table').onclick = async () => {
  const sel = document.getSelection();
  const range = sel.rangeCount ? sel.getRangeAt(0) : null;
  const size = await W.ask('Table size, columns × rows:', '3 x 3');
  const m = /(\d+)\s*[x×*,]\s*(\d+)/i.exec(size || '');
  if (!m) return;
  const cols = Math.min(20, Math.max(1, +m[1])), rows = Math.min(200, Math.max(1, +m[2]));
  const row = (tag) => `<tr>${`<${tag}><br></${tag}>`.repeat(cols)}</tr>`;
  page.focus();
  if (range) { sel.removeAllRanges(); sel.addRange(range); }
  document.execCommand('insertHTML', false, `<table>${row('th')}${row('td').repeat(rows - 1)}</table><p><br></p>`);
  changed();
};

/* ------------------------------------------------------------- files */

function setContent(html) {
  page.innerHTML = html || '<p><br></p>';
  countWords();
}

async function load(p) {
  p = norm(p);
  const ext = extOf(p);
  doc.status(`Opening ${p}…`);
  try {
    const st = await fs.stat(p);
    if (!st) { setContent(''); doc.saw(p, st); doc.setPath(p); doc.markClean(); doc.status(`${p} doesn't exist yet. Saving will PUT it into existence.`); return; }
    let html;
    if (!st.size) html = '';
    else if (ext === 'docx') {
      const mammoth = await lib('mammoth');
      const bytes = base64ToBytes(await readBase64(p));
      const r = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer }, {
        styleMap: ['u => u', 'strike => s', "p[style-name='Quote'] => blockquote:fresh", "p[style-name='Intense Quote'] => blockquote:fresh", "p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh", "p[style-name='Code'] => pre:fresh"],
      });
      html = sanitizeHtml(r.value);
    } else if (ext === 'odt') {
      const JSZip = await lib('JSZip');
      const zip = await JSZip.loadAsync(await readBase64(p), { base64: true });
      const pictures = {};
      for (const name of Object.keys(zip.files)) {
        if (/^Pictures\/.+\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(name)) {
          const e = extOf(name);
          pictures[name] = `data:image/${e === 'jpg' ? 'jpeg' : e === 'svg' ? 'svg+xml' : e};base64,${await zip.file(name).async('base64')}`;
        }
      }
      const content = await zip.file('content.xml')?.async('string');
      if (!content) throw Object.assign(new Error(`${baseName(p)} has no content.xml, so it isn't an OpenDocument text file`), { status: 415 });
      const styles = (await zip.file('styles.xml')?.async('string')) || '';
      html = odtToHtml(content, styles, (href) => pictures[href] || null);
    } else {
      const text = await fs.read(p);
      if (ext === 'html' || ext === 'htm') html = sanitizeHtml(bodyOf(text));
      else if (ext === 'md' || ext === 'markdown') html = sanitizeHtml(markdownToHtml(text));
      else html = textToHtml(text);
    }
    setContent(html);
    doc.saw(p, st);
    doc.setPath(WRITES.includes(ext) ? p : '');
    doc.markClean();
    if (!WRITES.includes(ext)) {
      saveSuggestion = dirName(p) + '/' + stem(p) + '.docx';
      doc.status(`Opened ${p}. Writer reads .${ext} but doesn't write it: Save makes a .docx.`);
    } else doc.status(`Opened ${p} (${st.size} bytes).`);
  } catch (e) {
    fail(doc, e, `Couldn't open ${baseName(p)}`);
  }
  page.focus();
}
let saveSuggestion = '';

/** Pictures need a size in the .docx; the page knows how big they're shown. */
function sizeImages() {
  for (const img of page.querySelectorAll('img')) {
    if (!img.getAttribute('width') && img.width) img.setAttribute('width', String(Math.round(img.width)));
    if (!img.getAttribute('height') && img.height) img.setAttribute('height', String(Math.round(img.height)));
  }
}

/** The document in a format, as { b64 } for binary formats or { text }. */
async function render(ext, name) {
  sizeImages();
  const html = page.innerHTML;
  if (ext === 'docx') {
    const docx = await lib('docx');
    return { b64: await docx.Packer.toBase64String(blocksToDocx(htmlToBlocks(html), docx, { title: stem(name) })) };
  }
  if (ext === 'html' || ext === 'htm') {
    return { text: `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>${escapeText(stem(name))}</title>\n<style>body { max-width: 46em; margin: 2em auto; padding: 0 1em; font: 12pt/1.5 Calibri, "Segoe UI", sans-serif; } table { border-collapse: collapse; } td, th { border: 1px solid #bbb; padding: 4px 8px; } img { max-width: 100%; } blockquote { border-left: 3px solid #ccc; margin-left: 0; padding-left: 1em; color: #555; }</style>\n</head>\n<body>\n${html}\n</body>\n</html>\n` };
  }
  if (ext === 'md' || ext === 'markdown') return { text: blocksToMarkdown(htmlToBlocks(html)) };
  return { text: blocksToText(htmlToBlocks(html)) };
}

async function writeTo(p) {
  const ext = extOf(p);
  if (!(await doc.mayReplace(p))) return;
  doc.status(`Saving ${p}…`);
  const edits = doc.edits;
  const out = await render(ext, p);
  if (out.b64 !== undefined) await writeBase64(p, out.b64, MIME[ext]);
  else await fs.write(p, out.text);
  await doc.saw(p);
  doc.setPath(p);
  doc.markClean(edits);
  doc.status(`Saved ${p}${ext === 'docx' ? ' (Word document)' : ''}.`);
}

async function save() {
  if (!doc.path || !WRITES.includes(extOf(doc.path))) return saveAs();
  try { await writeTo(doc.path); } catch (e) { fail(doc, e, 'Save failed'); }
}
async function saveAs() {
  const name = doc.path ? baseName(doc.path) : saveSuggestion ? baseName(saveSuggestion) : 'Untitled.docx';
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : '/home/user/Documents';
  const r = await fileDialog({ mode: 'save', title: 'Save document as', dir, name, formats: FORMATS });
  if (!r) return;
  try { await writeTo(r.path); } catch (e) { fail(doc, e, 'Save failed'); }
}
async function openDialog() {
  if (!okToDiscard(doc)) return;
  const p = await fileDialog({ title: 'Open a document', dir: doc.path ? dirName(doc.path) : '/home/user/Documents', exts: OPENS, accept: '.docx,.odt,.html,.htm,.md,.txt' });
  if (p) await load(p);
}
function print() { printWindow(); }

$('new').onclick = () => { if (!okToDiscard(doc)) return; setContent(''); doc.setPath(''); saveSuggestion = ''; doc.markClean(); doc.status('New document.'); page.focus(); };
$('open').onclick = openDialog;
$('save').onclick = save;
$('saveas').onclick = saveAs;
$('print').onclick = print;
$('download').onclick = async () => {
  try {
    const name = (doc.path ? stem(doc.path) : 'Untitled') + '.docx';
    const out = await render('docx', name);
    W.download(await base64ToBlob(out.b64, MIME.docx), name);
    doc.status(`Downloaded ${name}.`);
  } catch (e) { fail(doc, e, 'Download failed'); }
};

if (W.args.path) load(W.args.path);
else { setContent(''); doc.setPath(''); doc.markClean(); page.focus(); }
