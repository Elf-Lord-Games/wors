/*
 * Just enough iCalendar (RFC 5545) and vCard (RFC 6350) to keep a calendar in
 * a text file that other calendars can also read. New events get local
 * "floating" times, because your computer is a browser tab and has no idea
 * which timezone it's in either. Events from elsewhere keep the zone they came with.
 */

export const pad = (n, w = 2) => String(n).padStart(w, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "2026-12-13" or "2026-12-13T09:30" -> a local Date. */
export function parseLocal(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return new Date(NaN);
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
}
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

/** Unfold, then split "NAME;P=V:value" lines. */
function lines(text) {
  const out = [];
  for (const raw of String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    if (!raw.trim()) continue;
    const colon = raw.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (colon < 0) continue;
    const [name, ...params] = raw.slice(0, colon).split(';');
    const p = {};
    for (const kv of params) { const i = kv.indexOf('='); if (i > 0) p[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1).replace(/^"|"$/g, ''); }
    out.push({ name: name.toUpperCase(), params: p, value: raw.slice(colon + 1), raw });
  }
  return out;
}
export const unescapeText = (s) => String(s).replace(/\\(n|N|,|;|\\)/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
export const escapeText = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

/** Fold to 75 octets-ish (we count characters; close enough for a joke OS, and readers are lenient). */
function fold(line) {
  const out = [];
  while (line.length > 74) {
    const n = /[\ud800-\udbff]/.test(line[73]) ? 73 : 74; // never through the middle of an emoji
    out.push(line.slice(0, n)); line = ' ' + line.slice(n);
  }
  out.push(line);
  return out.join('\r\n');
}

/*
 * Time zones. A wall time is a Date whose UTC fields are what a clock on the
 * wall there shows. No zone (or one the browser doesn't know) means here.
 */
const clocks = new Map();
function clock(zone) {
  if (!clocks.has(zone)) {
    let c = null;
    try { c = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }); } catch { /* not one it knows */ }
    clocks.set(zone, c);
  }
  return clocks.get(zone);
}
function wallTime(zone, d) {
  if (zone === 'UTC') return new Date(+d);
  const c = zone && clock(zone);
  if (!c) return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()));
  const [mo, day, y, h, mi] = c.format(d.getTime()).match(/\d+/g).map(Number);
  return new Date(Date.UTC(y, mo - 1, day, h % 24, mi));
}
function realTime(zone, w) {
  if (zone === 'UTC') return new Date(+w);
  if (!zone || !clock(zone)) return new Date(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), w.getUTCHours(), w.getUTCMinutes());
  let t = +w;
  for (let i = 0; i < 2; i++) t = +w - (wallTime(zone, new Date(t)) - t);
  return new Date(t);
}
const localText = (d, allDay) => (allDay ? ymd(d) : `${ymd(d)}T${hm(d)}`);

/** ICS date/datetime -> { value: "YYYY-MM-DD[THH:MM]", allDay } */
function icsDate(v, params) {
  const m = String(v).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  if (!m[4] || params.VALUE === 'DATE') return { value: `${m[1]}-${m[2]}-${m[3]}`, allDay: true };
  const d = realTime(m[7] ? 'UTC' : params.TZID, new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])));
  return { value: localText(d), allDay: false };
}
/** "DTSTART" and a date -> the whole line, in the event's own time zone if it came with one. */
function dateLine(name, s, e) {
  if (e.allDay) return `${name};VALUE=DATE:${s.slice(0, 10).replace(/-/g, '')}`;
  const at = wallTime(e.zone, parseLocal(s)).toISOString().replace(/[-:]|\.\d+Z/g, '');
  if (e.zone === 'UTC') return `${name}:${at}Z`;
  return `${name}${e.zone ? `;TZID=${/[:;,]/.test(e.zone) ? `"${e.zone}"` : e.zone}` : ''}:${at}`;
}
// What an event said when it was read: one that still says it is written back line for line.
const dates = (e) => JSON.stringify([e.start, e.end, e.allDay]);
const fields = (e) => JSON.stringify([dates(e), e.title, e.location, e.notes, e.repeat, e.rrule, e.extra]);

const KNOWN = new Set(['UID', 'SUMMARY', 'DTSTART', 'DTEND', 'DURATION', 'LOCATION', 'DESCRIPTION', 'RRULE', 'DTSTAMP', 'BEGIN', 'END']);

/** The events in a calendar. Everything else in it (its name, time zones, to-dos) is in .rest, for toICS. */
export function parseICS(text) {
  const events = [];
  const rest = events.rest = [];
  let ev = null, raw = [];
  let depth = 0;
  for (const l of lines(text)) {
    if (l.name === 'BEGIN' && l.value.toUpperCase() === 'VEVENT') { ev = { uid: '', title: '', start: '', end: '', allDay: false, location: '', notes: '', repeat: '', extra: [] }; depth = 0; raw = []; continue; }
    if (!ev) { if (!/^(VERSION|PRODID|CALSCALE)$/.test(l.name) && !/^(BEGIN|END):VCALENDAR/i.test(l.raw)) rest.push(l.raw); continue; }
    if (depth > 0 || !(l.name === 'END' && l.value.toUpperCase() === 'VEVENT')) raw.push(l.raw);
    if (l.name === 'BEGIN') { depth++; ev.extra.push(l.raw); continue; }
    if (l.name === 'END' && l.value.toUpperCase() !== 'VEVENT') { depth--; ev.extra.push(l.raw); continue; }
    if (l.name === 'END') { if (ev.start) { ev.was = { raw, dates: raw.filter((r) => /^(DTSTART|DTEND|DURATION)[;:]/i.test(r)) }; events.push(ev); } ev = null; continue; }
    if (depth > 0) { ev.extra.push(l.raw); continue; } // VALARM and friends: keep, don't understand
    switch (l.name) {
      case 'UID': ev.uid = l.value; break;
      case 'SUMMARY': ev.title = unescapeText(l.value); break;
      case 'LOCATION': ev.location = unescapeText(l.value); break;
      case 'DESCRIPTION': ev.notes = unescapeText(l.value); break;
      case 'DTSTART': { const d = icsDate(l.value, l.params); if (d) { ev.start = d.value; ev.allDay = d.allDay; ev.zone = d.allDay ? '' : /Z$/.test(l.value) ? 'UTC' : l.params.TZID || ''; } break; }
      case 'DTEND': { const d = icsDate(l.value, l.params); if (d) ev.end = d.value; break; }
      case 'DURATION': ev.duration = l.value; break;
      case 'RRULE': { const f = l.value.match(/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i); ev.repeat = f ? f[1].toUpperCase() : ''; ev.rrule = l.value; break; }
      case 'EXDATE': ev.extra.push(l.raw); ev.cancelled = [...(ev.cancelled || []), ...l.value.split(',').map((v) => icsDate(v, l.params)?.value)]; break;
      case 'RECURRENCE-ID': ev.extra.push(l.raw); ev.movedFrom = icsDate(l.value, l.params)?.value; break;
      default: if (!KNOWN.has(l.name)) ev.extra.push(l.raw);
    }
  }
  for (const e of events) {
    if (!e.uid) e.uid = newUid();
    if (!e.end && e.duration) {
      const m = e.duration.match(/P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
      if (m) {
        const s = parseLocal(e.start);
        const d = new Date(s.getTime() + ((+(m[1] || 0) * 7 + +(m[2] || 0)) * 24 * 60 + +(m[3] || 0) * 60 + +(m[4] || 0)) * 60000);
        e.end = e.allDay ? ymd(d) : `${ymd(d)}T${hm(d)}`;
      }
    }
    if (!e.end) e.end = e.allDay ? ymd(addDays(parseLocal(e.start), 1)) : e.start;
    delete e.duration;
    Object.assign(e.was, { on: dates(e), said: fields(e) });
  }
  return events;
}

export function toICS(events, rest = []) {
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//WOrS//Calendar 1.0//EN', 'CALSCALE:GREGORIAN'];
  if (!rest.some((l) => /^X-WR-CALNAME[;:]/i.test(l))) out.push('X-WR-CALNAME:WOrS');
  out.push(...rest.map(fold));
  for (const e of events) {
    if (e.was && e.was.said === fields(e)) { out.push('BEGIN:VEVENT', ...e.was.raw.map(fold), 'END:VEVENT'); continue; }
    out.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`);
    if (e.was && e.was.on === dates(e)) out.push(...e.was.dates);
    else { out.push(dateLine('DTSTART', e.start, e)); if (e.end) out.push(dateLine('DTEND', e.end, e)); }
    out.push(fold(`SUMMARY:${escapeText(e.title || '(untitled)')}`));
    if (e.location) out.push(fold(`LOCATION:${escapeText(e.location)}`));
    if (e.notes) out.push(fold(`DESCRIPTION:${escapeText(e.notes)}`));
    if (e.rrule || e.repeat) out.push(`RRULE:${e.rrule || `FREQ=${e.repeat}`}`);
    for (const x of e.extra || []) out.push(fold(x));
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n') + '\r\n';
}

export const newUid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}@wors`;

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** The dates (wall times) a rule gives in its i-th day, week, month or year after w0: FREQ and BYDAY ("MO,WE", "2TU", "-1FR"), BYSETPOS. */
function datesIn(rule, freq, w0, i) {
  const y = w0.getUTCFullYear(), m = w0.getUTCMonth(), d = w0.getUTCDate();
  const at = (yy, mm, dd) => new Date(Date.UTC(yy, mm, dd, w0.getUTCHours(), w0.getUTCMinutes()));
  const by = (rule.BYDAY || '').toUpperCase().split(',').map((x) => /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x.trim())).filter(Boolean).map((x) => ({ n: +(x[1] || 0), day: WEEKDAYS.indexOf(x[2]) }));
  const has = (w) => by.some((b) => b.day === w.getUTCDay());
  if (freq === 'DAILY') return [at(y, m, d + i)].filter((w) => !by.length || has(w));
  if (freq === 'WEEKLY') {
    if (!by.length) return [at(y, m, d + 7 * i)];
    const wkst = Math.max(0, WEEKDAYS.indexOf((rule.WKST || 'MO').toUpperCase()));
    const first = d - ((w0.getUTCDay() - wkst + 7) % 7) + 7 * i;
    return Array.from({ length: 7 }, (_, k) => at(y, m, first + k)).filter(has);
  }
  const yy = freq === 'YEARLY' ? y + i : y, mm = freq === 'YEARLY' ? m : m + i;
  // Monthly on the 31st skips months without one. "The 20th Monday of the year" is nobody's birthday: the plain date will do.
  if (!by.length || (freq === 'YEARLY' && !rule.BYMONTH)) return [at(yy, mm, d)].filter((w) => w.getUTCDate() === d);
  const month = Array.from({ length: at(yy, mm + 1, 0).getUTCDate() }, (_, k) => at(yy, mm, k + 1));
  const dates = month.filter((w) => by.some((b) => {
    if (b.day !== w.getUTCDay()) return false;
    const same = month.filter((x) => x.getUTCDay() === b.day);
    return !b.n || same[b.n > 0 ? b.n - 1 : same.length + b.n] === w;
  }));
  const pos = (rule.BYSETPOS || '').split(',').filter(Boolean).map(Number);
  return pos.length ? dates.filter((w, k) => pos.includes(k + 1) || pos.includes(k - dates.length)) : dates;
}

/**
 * Occurrences of events between two local dates (inclusive start, exclusive end),
 * as { ev, start: Date, end: Date }. Repeats honour FREQ, INTERVAL, COUNT, UNTIL and
 * BYDAY, count in the event's own time zone, and leave out cancelled and moved ones.
 */
export function occurrences(events, from, to) {
  const out = [];
  const moved = new Set(events.filter((e) => e.movedFrom).map((e) => `${e.uid} ${e.movedFrom}`));
  for (const ev of events) {
    const s0 = parseLocal(ev.start);
    let e0 = parseLocal(ev.end || ev.start);
    if (isNaN(s0)) continue;
    if (isNaN(e0) || e0 < s0) e0 = s0;
    if (!ev.repeat && (s0 >= to || e0 < from)) continue;
    const w0 = wallTime(ev.zone, s0), len = wallTime(ev.zone, e0) - w0;
    const rule = ev.repeat && !ev.movedFrom ? Object.fromEntries((ev.rrule || `FREQ=${ev.repeat}`).split(';').map((kv) => kv.split('=')).map(([k, v]) => [k.toUpperCase(), v])) : null;
    const step = rule ? Math.max(1, +(rule.INTERVAL || 1)) : 1;
    const count = rule && rule.COUNT ? +rule.COUNT : Infinity;
    const until = rule && rule.UNTIL ? untilWall(rule.UNTIL, ev) : Infinity;
    // Time zones are at most a day or so apart: only dates near the range are worth converting.
    const lo = wallTime('', from) - len - 2 * 864e5, hi = +wallTime('', to) + 2 * 864e5;
    let n = 0;
    periods: for (let i = 0; i < 20000 * step; i += step) {
      for (const w of rule ? datesIn(rule, ev.repeat, w0, i) : [w0]) {
        if (w < w0) continue;
        if (++n > count || w > until || w > hi) break periods;
        if (w < lo) continue;
        const s = realTime(ev.zone, w), e = realTime(ev.zone, new Date(+w + len));
        const key = localText(s, ev.allDay);
        if (s >= to || (rule && ((ev.cancelled || []).includes(key) || moved.has(`${ev.uid} ${key}`)))) continue;
        // An all-day event's end is exclusive; a timed event that starts and ends at once still counts for its day.
        if (e > from || (len === 0 && s >= from)) out.push({ ev, start: s, end: e });
      }
      if (!rule) break;
    }
  }
  return out.sort((a, b) => (b.ev.allDay - a.ev.allDay) || (a.start - b.start) || String(a.ev.title).localeCompare(String(b.ev.title)));
}
function untilWall(v, ev) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?/.exec(v);
  if (!m) return Infinity;
  if (!m[4] || ev.allDay) return Date.UTC(+m[1], +m[2] - 1, +m[3], 23, 59);
  const w = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return m[6] ? wallTime(ev.zone, w) : w;
}

/* ------------------------------------------------------------------ vCard */

// Contacts has one plain field for each of these. The line a card came with is kept, so a
// field nobody changed is written back whole (middle name, department, street and city).
const KEPT = { N: 'n', ORG: 'org', ADR: 'address', URL: 'url', NOTE: 'notes' };
const keptValue = (c, field) => (field === 'n' ? `${c.last || ''};${c.first || ''}` : c[field] || '');

/** Parse every VCARD in a .vcf into plain objects. */
export function parseVCF(text) {
  const cards = [];
  let c = null;
  for (const l of lines(text)) {
    const name = l.name.replace(/^ITEM\d+\./, '');
    if (name === 'BEGIN' && l.value.toUpperCase() === 'VCARD') { c = { name: '', first: '', last: '', org: '', title: '', phones: [], emails: [], address: '', birthday: '', url: '', notes: '', extra: [], kept: {} }; continue; }
    if (!c) continue;
    if (name === 'END') { cards.push(c); c = null; continue; }
    const field = KEPT[name];
    if (field && c.kept[field]) { c.extra.push(l.raw); continue; } // a second address, note or website
    const type = (l.params.TYPE || '').toLowerCase().split(',').filter((t) => !['internet', 'pref', 'voice'].includes(t))[0] || '';
    switch (name) {
      case 'FN': c.name = unescapeText(l.value); break;
      case 'N': { const [last = '', first = ''] = l.value.split(/(?<!\\);/).map(unescapeText); c.last = last; c.first = first; break; }
      case 'ORG': c.org = unescapeText(l.value.split(';')[0]); break;
      case 'TITLE': c.title = unescapeText(l.value); break;
      case 'TEL': c.phones.push({ type, value: l.value.replace(/^tel:/i, '') }); break;
      case 'EMAIL': c.emails.push({ type, value: l.value }); break;
      case 'ADR': c.address = l.value.split(';').map(unescapeText).filter(Boolean).join(', '); break;
      case 'BDAY': c.birthday = normBday(l.value); break;
      case 'URL': c.url = l.value; break;
      case 'NOTE': c.notes = unescapeText(l.value); break;
      case 'VERSION': case 'PRODID': case 'REV': break;
      default: c.extra.push(l.raw);
    }
    if (field) c.kept[field] = { raw: l.raw, value: keptValue(c, field) };
  }
  for (const card of cards) if (!card.name) card.name = [card.first, card.last].filter(Boolean).join(' ') || card.org || card.emails[0]?.value || '(no name)';
  return cards;
}

/** The text of each card in a .vcf, in the order parseVCF reads them, so one can be replaced without touching the others. */
export const splitVCF = (text) => String(text).match(/^BEGIN:VCARD\r?$[\s\S]*?^END:VCARD[ \t]*(?:\r?\n|$)/gim) || [];

/** "19900513", "1990-05-13", "--0513" -> "1990-05-13" or "--05-13". */
export function normBday(v) {
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^--(\d{2})-?(\d{2})/);
  return m ? `--${m[1]}-${m[2]}` : '';
}

export function toVCF(c) {
  const out = ['BEGIN:VCARD', 'VERSION:4.0', 'PRODID:-//WOrS//Contacts 1.0//EN'];
  out.push(fold(`FN:${escapeText(c.name || [c.first, c.last].filter(Boolean).join(' ') || '(no name)')}`));
  const line = (field, text) => { const k = c.kept?.[field]; out.push(k && k.value === keptValue(c, field) ? k.raw : fold(text)); };
  const others = c.kept?.n ? c.kept.n.raw.slice(c.kept.n.raw.indexOf(':') + 1).split(/(?<!\\);/).slice(2).join(';') : '';
  line('n', `N:${escapeText(c.last || '')};${escapeText(c.first || '')};${others || ';;'}`);
  if (c.org) line('org', `ORG:${escapeText(c.org)}`);
  if (c.title) out.push(fold(`TITLE:${escapeText(c.title)}`));
  for (const p of c.phones || []) if (p.value) out.push(`TEL${p.type ? `;TYPE=${p.type}` : ''}:${p.value}`);
  for (const e of c.emails || []) if (e.value) out.push(`EMAIL${e.type ? `;TYPE=${e.type}` : ''}:${e.value}`);
  if (c.address) line('address', `ADR:;;${escapeText(c.address)};;;;`);
  if (c.birthday) out.push(`BDAY:${c.birthday.replace(/-/g, '').replace(/^(\d{8})$/, '$1').replace(/^(\d{4})$/, '--$1')}`);
  if (c.url) line('url', `URL:${c.url}`);
  if (c.notes) line('notes', `NOTE:${escapeText(c.notes)}`);
  for (const x of c.extra || []) out.push(x);
  out.push('END:VCARD');
  return out.join('\r\n') + '\r\n';
}
