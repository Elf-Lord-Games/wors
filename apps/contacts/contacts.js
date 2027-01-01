import W, { fs, norm } from '../../os/sdk.js';
import { parseVCF, splitVCF, toVCF, MONTHS } from '../calendar/ics.js';

W.applyTheme('contacts');
const $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
  return el;
};

// One contact per .vcf file, so Files, Notepad and every other address book can read them.
const DIR = '/home/user/Contacts';
let people = []; // { id, path, card, text }: a file from elsewhere can hold several people
let current = null; // id of the selected contact: its path, and its number in the file after the first
let editing = null; // a card being edited (or created)
let importing = null; // { path, cards } when a .vcf from somewhere else was opened

W.onTrace((r) => { if (r.path && r.path.startsWith('/fs')) $('status').textContent = `${r.method} ${r.path} -> ${r.status} ${r.statusText}`; });

const slugify = (s) => (s || 'contact').normalize?.('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 48) || 'contact';
const COLORS = ['#e8505b', '#f7a440', '#3fb68b', '#3d8bfd', '#8f6cf0', '#e264c4', '#14a8b8', '#7a8a2e'];
function avatar(name, big = false) {
  const initials = String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  let n = 0; for (const ch of String(name)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return h('span', { class: `avatar${big ? ' big' : ''}`, style: `background:${COLORS[n % COLORS.length]}`, 'aria-hidden': 'true' }, initials);
}
const sortKey = (c) => (c.last || c.name || '').toLowerCase() + ' ' + (c.first || '').toLowerCase();
const bdayText = (b) => {
  const m = b.match(/^(\d{4}|-)-?(\d{2})-(\d{2})$/);
  if (!m) return b;
  return `${MONTHS[+m[2] - 1]} ${+m[3]}${/^\d{4}$/.test(m[1]) ? ', ' + m[1] : ''}`;
};

// A chat address is the vCard's IMPP line, which the card keeps among the lines it doesn't otherwise read.
const IMPP = /^(?:item\d+\.)?IMPP[^:]*:(nostr:.+)$/i;
const chatAddress = (card) => (card.extra || []).map((l) => IMPP.exec(l)?.[1]).find(Boolean)?.trim() || '';

let loads = 0;
async function load() {
  const mine = ++loads; // fs-change events can start several loads at once; only the newest one wins
  const found = [];
  try {
    for (const e of await fs.list(DIR)) {
      if (e.type !== 'file' || !/\.vcf$/i.test(e.name)) continue;
      const p = `${DIR}/${e.name}`;
      try {
        const file = await fs.read(p), texts = splitVCF(file);
        parseVCF(file).forEach((card, i) => found.push({ id: i ? `${p}\n${i}` : p, path: p, card, text: texts[i] }));
      } catch { /* unreadable, skip */ }
    }
  } catch (e) { if (e.status !== 404) $('status').textContent = `${e.status} ${e.message}`; }
  if (mine !== loads) return;
  people = found;
  people.sort((a, b) => sortKey(a.card).localeCompare(sortKey(b.card)));
  renderList();
  renderDetail();
}

function renderList() {
  const q = $('q').value.trim().toLowerCase();
  const shown = people.filter(({ card: c }) => !q || [c.name, c.org, c.notes, ...c.phones.map((p) => p.value), ...c.emails.map((e) => e.value)].join(' ').toLowerCase().includes(q));
  const out = [];
  let letter = '';
  for (const { id, card } of shown) {
    const L = (sortKey(card).trim()[0] || '#').toUpperCase();
    if (L !== letter && !q) { out.push(h('div', { class: 'letter' }, L)); letter = L; }
    out.push(h('button', {
      type: 'button', role: 'listitem', class: `person${id === current ? ' sel' : ''}`,
      onclick: () => { current = id; editing = null; importing = null; renderList(); renderDetail(); },
    }, avatar(card.name), h('span', { class: 'who' }, h('div', { class: 'nm' }, card.name), h('div', { class: 'sub' }, card.org || card.emails[0]?.value || card.phones[0]?.value || ''))));
  }
  if (!people.length) out.push(h('p', { class: 'empty' }, 'Nobody here yet.'));
  else if (!shown.length) out.push(h('p', { class: 'empty' }, `No one matches "${q}".`));
  $('people').replaceChildren(...out);
}

function renderDetail() {
  const d = $('detail');
  $('main').classList.toggle('showing', !!(current || editing || importing));
  // On a phone the list and a contact take turns; ◀ goes back to the list, so it shows only when there is one to go back to.
  $('back').hidden = !(current || editing || importing);
  if (importing) return renderImport(d);
  if (editing) return renderForm(d);
  const person = people.find((p) => p.id === current);
  if (!person) {
    d.replaceChildren(h('div', { class: 'empty' }, h('div', { style: 'font-size:48px' }, '📇'),
      h('p', {}, people.length ? 'Pick someone from the list.' : 'Your address book is empty, which is either peaceful or concerning.'),
      h('p', {}, `Contacts are vCard files in ${DIR}, one per person.`)));
    return;
  }
  const c = person.card;
  const rows = [];
  for (const p of c.phones) rows.push([p.type || 'phone', h('a', { href: `tel:${p.value}` }, p.value)]);
  for (const e of c.emails) rows.push([e.type ? `${e.type} email` : 'email', h('a', { href: `mailto:${e.value}`, target: '_blank' }, e.value)]);
  const chat = chatAddress(c);
  if (chat) rows.push(['chat', chat]);
  if (c.address) rows.push(['address', c.address]);
  if (c.birthday) rows.push(['birthday', bdayText(c.birthday)]);
  if (c.url) rows.push(['website', h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); W.open(/^https?:/i.test(c.url) ? c.url : 'https://' + c.url); } }, c.url)]);
  if (c.notes) rows.push(['notes', h('div', { class: 'notes' }, c.notes)]);
  d.replaceChildren(
    h('div', { class: 'head' }, avatar(c.name, true), h('div', {}, h('h1', {}, c.name), h('div', { class: 'sub' }, [c.title, c.org].filter(Boolean).join(', ')))),
    rows.length ? h('dl', {}, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : h('p', { class: 'muted' }, 'No details. Just a name, floating in the void.'),
    h('div', { class: 'buttons' },
      h('button', { type: 'button', class: 'primary', onclick: () => { editing = JSON.parse(JSON.stringify(c)); editing.person = person; renderDetail(); } }, 'Edit'),
      chat ? h('button', { type: 'button', onclick: () => W.run('chat', { address: chat, name: c.name }) }, 'Chat') : null,
      c.birthday ? h('button', { type: 'button', onclick: () => W.run('calendar') }, 'Calendar') : null,
      h('button', { type: 'button', onclick: () => W.run('notepad', { path: person.path }) }, 'Show .vcf'),
      h('button', { type: 'button', class: 'danger', onclick: () => remove(person) }, 'Delete')),
  );
}

function renderForm(d) {
  const c = editing;
  const multi = (kind, list, types, placeholder) => {
    const box = h('div', { class: 'multi', 'data-kind': kind });
    const add = (item = { type: types[0], value: '' }) => {
      const line = h('div', { class: 'line' },
        h('select', { 'aria-label': `${kind} type` }, ...(types.includes(item.type) ? types : [item.type, ...types]).map((t) => h('option', { value: t, selected: t === item.type }, t || 'other'))),
        h('input', { value: item.value, placeholder, 'aria-label': kind, type: kind === 'email' ? 'email' : 'text' }),
        h('button', { type: 'button', 'aria-label': `Remove ${kind}`, onclick: () => line.remove() }, '×'));
      box.insertBefore(line, box.lastChild);
    };
    box.append(h('button', { type: 'button', onclick: () => add() }, `+ ${kind}`));
    for (const item of list.length ? list : [{ type: types[0], value: '' }]) add(item);
    return box;
  };
  const input = (name, value, attrs = {}) => h('input', { name, value: value || '', ...attrs });
  const bday = /^\d{4}-\d{2}-\d{2}$/.test(c.birthday || '') ? c.birthday : '';
  const form = h('form', { 'aria-label': 'Contact' },
    h('div', { class: 'row' }, h('label', {}, 'First name', input('first', c.first, { autocomplete: 'off' })), h('label', {}, 'Last name', input('last', c.last, { autocomplete: 'off' }))),
    h('div', { class: 'row' }, h('label', {}, 'Company', input('org', c.org)), h('label', {}, 'Job title', input('title', c.title))),
    h('label', {}, 'Phone', multi('phone', c.phones, ['cell', 'home', 'work', ''], '+1 555 0100')),
    h('label', {}, 'Email', multi('email', c.emails, ['home', 'work', ''], 'name@example.com')),
    h('label', {}, 'Chat address', input('chat', chatAddress(c), { placeholder: 'nostr:nprofile1…', autocomplete: 'off', spellcheck: 'false' })),
    h('label', {}, 'Address', input('address', c.address)),
    h('div', { class: 'row' }, h('label', {}, 'Birthday', input('birthday', bday, { type: 'date' })), h('label', {}, 'Website', input('url', c.url))),
    h('label', {}, 'Notes', h('textarea', { name: 'notes' }, c.notes || '')),
    h('div', { class: 'buttons' },
      h('button', { type: 'submit', class: 'primary' }, 'Save'),
      h('button', { type: 'button', onclick: () => { editing = null; renderDetail(); } }, 'Cancel')),
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = form.elements;
    const lines = (kind) => [...form.querySelectorAll(`.multi[data-kind="${kind}"] .line`)].map((l) => ({ type: l.querySelector('select').value, value: l.querySelector('input').value.trim() })).filter((x) => x.value);
    const first = f.first.value.trim(), last = f.last.value.trim(), org = f.org.value.trim();
    const card = {
      ...c, first, last, org, title: f.title.value.trim(), phones: lines('phone'), emails: lines('email'),
      address: f.address.value.trim(), url: f.url.value.trim(), notes: f.notes.value,
      birthday: f.birthday.value || (/^--/.test(c.birthday || '') ? c.birthday : ''),
    };
    const chat = f.chat.value.trim();
    card.extra = [...(c.extra || []).filter((l) => !IMPP.test(l)), ...(chat ? [`IMPP:${/^nostr:/i.test(chat) ? chat : `nostr:${chat}`}`] : [])];
    // A name that says more than first and last ("Dr. Jane Q. Public", or only "Plato") stays until one of those changes.
    const ownName = c.name && c.name !== '(no name)' && c.name !== nameFrom(c);
    card.name = ownName && first === c.first && last === c.last ? c.name : nameFrom(card);
    if (!card.name) { alert('400 Bad Request: a contact needs at least a name, a company, an email or a phone number.'); return; }
    delete card.person;
    const path = c.person ? c.person.path : await freePath(card.name);
    try {
      if (c.person) await replaceIn(c.person, toVCF(card)); else await fs.write(path, toVCF(card), { parents: true });
    } catch (e) { alert(`${e.status} ${e.statusText}: ${e.message}`); return; }
    editing = null;
    current = c.person ? c.person.id : path;
    await load();
  });
  d.replaceChildren(h('div', { class: 'head' }, avatar([c.first, c.last].filter(Boolean).join(' ') || c.name || '+', true), h('h1', {}, c.person ? 'Edit contact' : 'New contact')), form);
  setTimeout(() => form.elements.first.focus(), 0);
}

const nameFrom = (c) => [c.first, c.last].filter(Boolean).join(' ') || c.org || c.emails[0]?.value || c.phones[0]?.value || '';

async function freePath(name) {
  const base = slugify(name);
  let p = `${DIR}/${base}.vcf`;
  for (let i = 2; await fs.exists(p); i++) p = `${DIR}/${base}-${i}.vcf`;
  return p;
}

/** Put new text (or none) where a person's card is in its file, leaving everyone else in it alone. */
async function replaceIn(person, text) {
  const file = await fs.read(person.path).catch((e) => { if (e.status === 404) return ''; throw e; });
  const at = person.text ? file.indexOf(person.text) : -1;
  if (at >= 0) return fs.write(person.path, file.slice(0, at) + text + file.slice(at + person.text.length));
  if (splitVCF(file).length > 1) throw Object.assign(new Error(`${person.path} has changed since you opened it. Nothing was saved.`), { status: 409, statusText: 'Conflict' });
  return fs.write(person.path, text, { parents: true });
}

async function remove(person) {
  if (!confirm(`Move ${person.card.name} to the Trash?`)) return;
  try {
    if (people.some((p) => p !== person && p.path === person.path)) {
      // Others live in this file: this one goes to the Trash as a file of their own.
      const own = await freePath(person.card.name);
      await fs.write(own, person.text);
      await W.trash(own);
      await replaceIn(person, '');
    } else await W.trash(person.path);
  } catch (e) { alert(`${e.status} ${e.message}`); return; }
  current = null;
  await load();
}

/* --------------------------------------------------------- import/export */

function renderImport(d) {
  const { path, cards } = importing;
  d.replaceChildren(
    h('div', { class: 'banner' }, h('span', {}, `${path.split('/').pop()} has ${cards.length} contact${cards.length === 1 ? '' : 's'}.`),
      h('button', { type: 'button', class: 'primary', onclick: doImport }, `Import ${cards.length === 1 ? 'it' : 'all ' + cards.length}`),
      h('button', { type: 'button', onclick: () => { importing = null; renderDetail(); } }, 'Cancel')),
    h('div', {}, ...cards.map((c) => h('div', { class: 'person' }, avatar(c.name), h('span', { class: 'who' }, h('div', { class: 'nm' }, c.name), h('div', { class: 'sub' }, c.emails[0]?.value || c.phones[0]?.value || ''))))),
  );
}

async function doImport() {
  let n = 0;
  for (const card of importing.cards) {
    const path = await freePath(card.name);
    await fs.write(path, toVCF(card), { parents: true });
    n++;
  }
  $('status').textContent = `Imported ${n} contact${n === 1 ? '' : 's'} into ${DIR}.`;
  importing = null;
  await load();
}

async function openVcf(path) {
  path = norm(path);
  if (path.startsWith(DIR + '/')) { current = path; await load(); return; }
  try {
    const cards = parseVCF(await fs.read(path));
    if (!cards.length) { alert(`415 Unsupported Media Type: ${path} has no vCards in it.`); return; }
    importing = { path, cards };
    renderDetail();
  } catch (e) { alert(`${e.status || ''} ${e.message}`); }
}

$('new').onclick = () => { importing = null; editing = { first: '', last: '', org: '', title: '', phones: [], emails: [], address: '', birthday: '', url: '', notes: '', extra: [] }; renderDetail(); };
$('back').onclick = () => { current = null; editing = null; importing = null; renderList(); renderDetail(); };
$('q').addEventListener('input', renderList);
$('import').onclick = () => $('pick').click();
$('pick').addEventListener('change', async () => {
  const f = $('pick').files[0];
  if (!f) return;
  const p = `/home/user/Downloads/${f.name}`;
  await fs.write(p, f, { parents: true });
  $('pick').value = '';
  await openVcf(p);
});
$('export').onclick = async () => {
  if (!people.length) { alert('204 No Content: there is nobody to export.'); return; }
  const text = people.map((p) => toVCF(p.card)).join('');
  const p = '/home/user/Documents/contacts.vcf';
  await fs.write(p, text, { parents: true });
  $('status').textContent = `Exported ${people.length} contacts to ${p}.`;
  W.download(new Blob([text], { type: 'text/vcard' }), 'contacts.vcf');
};
W.on((m) => {
  if (m.type === 'fs-change' && m.machine === W.machine && [m.path, m.to].some((p) => p && p.startsWith(DIR)) && !editing) load();
});

await load();
if (W.args.path) await openVcf(W.args.path);
