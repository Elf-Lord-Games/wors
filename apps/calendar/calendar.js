import W, { fs, norm } from '../../os/sdk.js';
import { parseICS, toICS, occurrences, parseVCF, parseLocal, addDays, ymd, hm, newUid, MONTHS, DAYS } from './ics.js';

W.applyTheme('calendar');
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

const DEFAULT = '/home/user/Calendar/calendar.ics';
const CONTACTS = '/home/user/Contacts';
const file = W.args.path ? norm(W.args.path) : DEFAULT;
let events = [];
let rest = []; // the lines of the file that aren't events, kept as they are
let birthdays = [];
let cursor = new Date(); cursor.setDate(1);
let selected = ymd(new Date());
let view = 'month';
let editing = null; // an event being edited in the side panel, or null
let lastSaved = '';
let unread = ''; // why the file couldn't be read; until it can, nothing is written over it

W.onTrace((r) => { if (r.path && r.path.startsWith('/fs')) $('status').textContent = `${r.method} ${r.path} -> ${r.status} ${r.statusText}`; });
$('file').textContent = file;
W.setTitle(file === DEFAULT ? 'Calendar' : `Calendar: ${file.split('/').pop()}`).catch(() => {});

/* ------------------------------------------------------------- storage */

let loads = 0;
async function load() {
  const mine = ++loads; // fs-change events can start several loads at once; only the newest one wins
  let found = [];
  let problem = '';
  const bdays = [];
  try {
    const text = await fs.read(file);
    if (text.trim() && !/^BEGIN:V/im.test(text)) throw Object.assign(new Error("it isn't an iCalendar file"), { status: 415 });
    lastSaved = text;
    found = parseICS(text);
  } catch (e) {
    if (e.status !== 404) problem = `${e.status || ''} ${e.message}`.trim();
  }
  try {
    for (const entry of await fs.list(CONTACTS)) {
      if (!/\.vcf$/i.test(entry.name)) continue;
      for (const c of parseVCF(await fs.read(`${CONTACTS}/${entry.name}`))) {
        if (!c.birthday) continue;
        const md = c.birthday.slice(-5);
        const year = /^\d{4}/.test(c.birthday) ? +c.birthday.slice(0, 4) : 2000;
        bdays.push({ uid: `bday-${entry.name}`, title: `🎂 ${c.name}`, start: `${year}-${md}`, end: ymd(addDays(parseLocal(`${year}-${md}`), 1)), allDay: true, repeat: 'YEARLY', birthday: true, contact: `${CONTACTS}/${entry.name}` });
      }
    }
  } catch { /* no contacts yet */ }
  if (mine !== loads) return;
  unread = problem;
  if (!unread) { events = found; rest = found.rest || []; }
  birthdays = bdays;
  render();
}

async function save() {
  if (unread) { alert(`${unread}\n\n${file} couldn't be read, so nothing was saved over it.`); return; }
  const text = toICS(events, rest);
  try {
    await fs.write(file, text, { parents: true });
    lastSaved = text;
  } catch (e) {
    alert(`${e.status} ${e.statusText}: ${e.message}`);
  }
}

/* ------------------------------------------------------------- display */

const fmtTime = (d) => { const hh = d.getHours(); return `${hh % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`; };
const fmtDay = (d) => `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== new Date().getFullYear() ? ', ' + d.getFullYear() : ''}`;
function when(o) {
  if (o.ev.allDay) {
    const days = Math.round((o.end - o.start) / 864e5);
    return days > 1 ? `All day, ${days} days` : 'All day';
  }
  return o.end > o.start ? `${fmtTime(o.start)} – ${fmtTime(o.end)}` : fmtTime(o.start);
}
const all = () => events.concat(birthdays);

function render() {
  $('month').textContent = view === 'month' ? `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}` : 'Upcoming';
  $('monthView').hidden = view !== 'month';
  $('agendaView').hidden = view !== 'agenda';
  $('vMonth').classList.toggle('active', view === 'month');
  $('vAgenda').classList.toggle('active', view === 'agenda');
  if (view === 'month') renderMonth(); else renderAgenda();
  renderSide();
}

function renderMonth() {
  // Weeks start on Monday, as ISO 8601 and most of the planet intended.
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  const end = addDays(start, 42);
  const occ = occurrences(all(), start, end);
  const today = ymd(new Date());
  $('dow').replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((d) => h('div', {}, DAYS[d].slice(0, 3))));
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const day = addDays(start, i);
    const key = ymd(day);
    const next = addDays(day, 1);
    const todays = occ.filter((o) => o.start < next && (o.end > day || (o.end - o.start === 0 && o.start >= day)));
    const max = 3;
    cells.push(h('button', {
      type: 'button',
      class: `day${day.getMonth() !== cursor.getMonth() ? ' other' : ''}${key === today ? ' today' : ''}${key === selected ? ' sel' : ''}`,
      'data-date': key,
      'aria-label': `${fmtDay(day)}, ${todays.length} event${todays.length === 1 ? '' : 's'}`,
      onclick: () => { selected = key; editing = null; render(); },
      ondblclick: () => { selected = key; startNew(); },
    }, h('span', { class: 'n' }, String(day.getDate())),
    todays.slice(0, max).map((o) => h('div', { class: `chip${o.ev.allDay ? ' all' : ''}${o.ev.birthday ? ' bday' : ''}`, title: `${o.ev.title} (${when(o)})` },
      o.ev.allDay ? o.ev.title : [h('span', { class: 'tm' }, `${fmtTime(o.start).replace(':00', '').replace(' ', '').toLowerCase()} `), o.ev.title])),
    todays.length > max ? h('div', { class: 'more' }, `+${todays.length - max} more`) : null));
  }
  $('grid').replaceChildren(...cells);
}

function eventCard(o) {
  return h('div', {
    class: 'ev', tabindex: '0', role: 'button',
    onclick: () => edit(o.ev),
    onkeydown: (e) => { if (e.key === 'Enter') edit(o.ev); },
  }, h('div', { class: 't' }, when(o) + (o.ev.repeat ? ` · repeats ${o.ev.repeat.toLowerCase()}` : '')),
  h('div', { class: 'title' }, o.ev.title || '(untitled)'),
  o.ev.location ? h('div', { class: 'loc' }, '📍 ' + o.ev.location) : null);
}

function renderAgenda() {
  const from = parseLocal(ymd(new Date()));
  const occ = occurrences(all(), from, addDays(from, 60));
  const box = $('agendaView');
  box.replaceChildren();
  if (!occ.length) { box.append(h('p', { class: 'empty' }, 'Nothing in the next 60 days. Either you are very free or very disorganised. Both are valid.')); return; }
  let last = '';
  for (const o of occ) {
    const day = o.start < from ? from : o.start;
    const key = ymd(day);
    if (key !== last) { box.append(h('h3', {}, key === ymd(from) ? `Today · ${fmtDay(day)}` : fmtDay(day))); last = key; }
    box.append(eventCard(o));
  }
}

function renderSide() {
  const side = $('side');
  if (unread) {
    side.replaceChildren(h('h2', {}, "Can't read this calendar"), h('p', {}, `${file}: ${unread}`), h('p', { class: 'muted' }, 'Nothing in it has been changed.'),
      h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'primary', onclick: load }, 'Try again')));
    return;
  }
  if (editing) return renderForm(side);
  const day = parseLocal(selected);
  const occ = occurrences(all(), day, addDays(day, 1));
  side.replaceChildren(
    h('h2', {}, fmtDay(day)),
    ...(occ.length ? occ.map(eventCard) : [h('p', { class: 'empty' }, 'No events. A rare and beautiful thing.')]),
    h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'primary', onclick: startNew }, '+ New event')),
  );
}

/* --------------------------------------------------------------- editor */

function startNew() {
  if (unread) return;
  const now = new Date();
  const hour = Math.min(22, now.getHours() + 1);
  editing = { uid: newUid(), title: '', start: `${selected}T${String(hour).padStart(2, '0')}:00`, end: `${selected}T${String(hour + 1).padStart(2, '0')}:00`, allDay: false, location: '', notes: '', repeat: '', extra: [], isNew: true };
  render();
  setTimeout(() => document.querySelector('#side input[name="title"]')?.focus(), 0);
}

function edit(ev) {
  if (ev.birthday) { W.run('contacts', { path: ev.contact }); return; }
  editing = { ...ev };
  render();
}

function renderForm(side) {
  const e = editing;
  const sd = e.start.slice(0, 10);
  const st = e.start.slice(11, 16) || '09:00';
  // All-day ends are exclusive in iCalendar; show the last day instead.
  const ed = e.allDay ? ymd(addDays(parseLocal(e.end || e.start), -1)) : (e.end || e.start).slice(0, 10);
  const et = (e.end || '').slice(11, 16) || st;
  const input = (name, attrs = {}) => h('input', { name, ...attrs });
  const form = h('form', { 'aria-label': 'Event' },
    h('label', {}, 'Title', input('title', { value: e.title, placeholder: 'Lunch with the kernel', required: true })),
    h('label', { class: 'check' }, input('allDay', { type: 'checkbox', checked: !!e.allDay }), 'All day'),
    h('div', { class: 'row' },
      h('label', {}, 'Starts', input('sd', { type: 'date', value: sd, required: true })),
      h('label', { class: 'time' }, 'at', input('st', { type: 'time', value: st }))),
    h('div', { class: 'row' },
      h('label', {}, 'Ends', input('ed', { type: 'date', value: ed < sd ? sd : ed })),
      h('label', { class: 'time' }, 'at', input('et', { type: 'time', value: et }))),
    h('label', {}, 'Repeats', h('select', { name: 'repeat' },
      ...[['', 'Never'], ['DAILY', 'Every day'], ['WEEKLY', 'Every week'], ['MONTHLY', 'Every month'], ['YEARLY', 'Every year']]
        .map(([v, t]) => h('option', { value: v, selected: (e.repeat || '') === v }, t)))),
    h('label', {}, 'Location', input('location', { value: e.location || '', placeholder: 'Optional' })),
    h('label', {}, 'Notes', h('textarea', { name: 'notes' }, e.notes || '')),
    h('div', { class: 'buttons' },
      h('button', { type: 'submit', class: 'primary' }, e.isNew ? 'Add' : 'Save'),
      h('button', { type: 'button', onclick: () => { editing = null; render(); } }, 'Cancel'),
      e.isNew ? null : h('button', { type: 'button', class: 'danger', onclick: remove }, 'Delete')),
  );
  const syncTimes = () => form.querySelectorAll('.time').forEach((l) => { l.hidden = form.allDay.checked; });
  form.allDay.addEventListener('change', syncTimes);
  syncTimes();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = form.elements;
    const allDay = f.allDay.checked;
    let start = allDay ? f.sd.value : `${f.sd.value}T${f.st.value || '09:00'}`;
    let endDate = f.ed.value || f.sd.value;
    if (endDate < f.sd.value) endDate = f.sd.value;
    let end = allDay ? ymd(addDays(parseLocal(endDate), 1)) : `${endDate}T${f.et.value || f.st.value || '10:00'}`;
    if (!allDay && end < start) end = start;
    const updated = { ...e, title: f.title.value.trim() || '(untitled)', allDay, start, end, repeat: f.repeat.value, location: f.location.value.trim(), notes: f.notes.value };
    if (updated.repeat !== e.repeat) delete updated.rrule;
    delete updated.isNew;
    const i = events.findIndex((x) => same(x, e));
    if (i >= 0) events[i] = updated; else events.push(updated);
    selected = start.slice(0, 10);
    const d = parseLocal(selected);
    cursor = new Date(d.getFullYear(), d.getMonth(), 1);
    editing = null;
    render();
    await save();
  });
  side.replaceChildren(h('h2', {}, e.isNew ? 'New event' : 'Edit event'), form);
}

// A moved occurrence shares its series' uid; what tells them apart is the time it was moved from.
const same = (a, b) => a.uid === b.uid && a.movedFrom === b.movedFrom;

async function remove() {
  const e = editing;
  if (!confirm(`Delete "${e.title}"${e.repeat ? ' and every repeat of it' : ''}?`)) return;
  events = events.filter((x) => (e.movedFrom ? !same(x, e) : x.uid !== e.uid));
  const series = e.movedFrom && events.find((x) => x.uid === e.uid && !x.movedFrom);
  if (series) { // cancel it there too, or it would come back at its old time
    series.extra = [...series.extra, e.extra.find((l) => /^RECURRENCE-ID/i.test(l)).replace(/^RECURRENCE-ID(;RANGE=[^;:]*)?/i, 'EXDATE')];
    series.cancelled = [...(series.cancelled || []), e.movedFrom];
  }
  editing = null;
  render();
  await save();
}

/* ------------------------------------------------------------- controls */

const move = (n) => { cursor = new Date(cursor.getFullYear(), cursor.getMonth() + n, 1); render(); };
$('prev').onclick = () => move(-1);
$('next').onclick = () => move(1);
$('today').onclick = () => { const t = new Date(); cursor = new Date(t.getFullYear(), t.getMonth(), 1); selected = ymd(t); editing = null; render(); };
$('new').onclick = startNew;
$('vMonth').onclick = () => { view = 'month'; render(); };
$('vAgenda').onclick = () => { view = 'agenda'; render(); };
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowLeft' && view === 'month') move(-1);
  else if (e.key === 'ArrowRight' && view === 'month') move(1);
  else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); startNew(); }
  else if (e.key === 't') $('today').click();
  else if (e.key === 'Escape' && editing) { editing = null; render(); }
});

// Someone else (another Calendar, Notepad, the Assistant) changed the file or a contact: reload.
W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  const paths = [m.path, m.to].filter(Boolean);
  if (paths.some((p) => p === file || p.startsWith(CONTACTS))) {
    fs.read(file).catch(() => '').then((t) => { if (t !== lastSaved || paths.some((p) => p.startsWith(CONTACTS))) load(); });
  }
});

await load();
