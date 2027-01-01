import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseICS, toICS, occurrences, parseVCF, toVCF, parseLocal, ymd } from '../apps/calendar/ics.js';

test('iCalendar round trip keeps what Calendar edits and what it does not understand', () => {
  const src = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Someone Else//EN',
    'BEGIN:VEVENT', 'UID:abc@example.com', 'DTSTART:20261214T093000', 'DTEND:20261214T103000',
    'SUMMARY:Stand-up\\, again', 'LOCATION:Room 404', 'DESCRIPTION:Line one\\nLine two',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3', 'X-SOMETHING:kept',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT10M', 'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT', 'UID:holiday', 'DTSTART;VALUE=DATE:20261225', 'SUMMARY:A very long title that goes on and on and on so that it has to be folded across lines', 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n');
  const [a, b] = parseICS(src);
  assert.equal(a.title, 'Stand-up, again');
  assert.equal(a.start, '2026-12-14T09:30');
  assert.equal(a.end, '2026-12-14T10:30');
  assert.equal(a.notes, 'Line one\nLine two');
  assert.equal(a.repeat, 'WEEKLY');
  assert.ok(a.extra.includes('X-SOMETHING:kept'));
  assert.ok(a.extra.includes('TRIGGER:-PT10M'));
  assert.equal(b.allDay, true);
  assert.equal(b.end, '2026-12-26');

  const again = parseICS(toICS([a, b]));
  assert.deepEqual(again.map((e) => [e.uid, e.title, e.start, e.end, e.allDay, e.location, e.notes, e.repeat, e.rrule]),
    [a, b].map((e) => [e.uid, e.title, e.start, e.end, e.allDay, e.location, e.notes, e.repeat, e.rrule]));
  assert.match(toICS([a]), /RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3/);
  assert.ok(toICS([b]).split('\r\n').every((l) => l.length <= 75), 'long lines are folded');
});

test('iCalendar: saving leaves what was not edited as it came', () => {
  const calendar = ['X-WR-CALNAME:Work', 'METHOD:PUBLISH', 'BEGIN:VTIMEZONE', 'TZID:Asia/Tokyo', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'END:STANDARD', 'END:VTIMEZONE', 'BEGIN:VTODO', 'UID:t', 'SUMMARY:Buy milk', 'END:VTODO'];
  const a = ['BEGIN:VEVENT', 'DTSTAMP:20200101T000000Z', 'UID:a', 'SUMMARY;LANGUAGE=en:Call', 'DTSTART;TZID=Asia/Tokyo:20261214T090000', 'DURATION:PT1H', 'END:VEVENT'];
  const b = ['BEGIN:VEVENT', 'UID:b', 'DTSTART:20261214T120000Z', 'DTEND:20261214T130000Z', 'SUMMARY:' + 'x'.repeat(65) + '🎉'.repeat(40), 'RRULE:FREQ=HOURLY;COUNT=2', 'END:VEVENT'];
  const events = parseICS(['BEGIN:VCALENDAR', 'VERSION:2.0', ...calendar, ...a, ...b, 'END:VCALENDAR'].join('\r\n'));
  const save = (list) => new TextDecoder().decode(new TextEncoder().encode(toICS(list, events.rest))).replace(/\r\n /g, '');
  const same = save(events);
  for (const part of [calendar, a, b]) assert.ok(same.includes(part.join('\r\n')), part[0] + part[1]);
  assert.equal(same.match(/X-WR-CALNAME/g).length, 1);
  // A new title keeps the time as it was written; a new time keeps its zone.
  const renamed = save([{ ...events[0], title: 'Ring' }]);
  assert.match(renamed, /DTSTART;TZID=Asia\/Tokyo:20261214T090000\r\nDURATION:PT1H\r\nSUMMARY:Ring/);
  assert.match(save([{ ...events[0], start: '2026-12-15T09:00', end: '2026-12-15T10:00' }]), /DTSTART;TZID=Asia\/Tokyo:2026121[45]T\d{6}\r\nDTEND;TZID=Asia\/Tokyo:/);
  const utc = new Date(Date.UTC(2026, 11, 20, 15, 30));
  const local = `${ymd(utc)}T${String(utc.getHours()).padStart(2, '0')}:${String(utc.getMinutes()).padStart(2, '0')}`;
  assert.match(save([{ ...events[1], start: local, end: local }]), /DTSTART:20261220T153000Z/);
});

test('UTC times become local times', () => {
  const [e] = parseICS('BEGIN:VEVENT\nDTSTART:20260601T120000Z\nSUMMARY:x\nEND:VEVENT');
  const d = new Date(Date.UTC(2026, 5, 1, 12, 0));
  assert.equal(e.start, `${ymd(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
});

test('repeating events: interval, count, until, and the 31st of short months', () => {
  const ev = (start, rrule) => ({ uid: start, title: 't', start, end: start, allDay: false, repeat: rrule.match(/FREQ=(\w+)/)[1], rrule, extra: [] });
  const days = (list) => list.map((o) => ymd(o.start));
  const from = parseLocal('2026-01-01'), to = parseLocal('2027-01-01');
  assert.deepEqual(days(occurrences([ev('2026-03-02T09:00', 'FREQ=WEEKLY;INTERVAL=2;COUNT=3')], from, to)), ['2026-03-02', '2026-03-16', '2026-03-30']);
  assert.deepEqual(days(occurrences([ev('2026-12-29T09:00', 'FREQ=DAILY;UNTIL=20261231')], from, to)), ['2026-12-29', '2026-12-30', '2026-12-31']);
  // Monthly on the 31st skips months without one, like every other calendar.
  assert.deepEqual(days(occurrences([ev('2026-01-31T09:00', 'FREQ=MONTHLY')], from, parseLocal('2026-06-01')).slice(0, 3)), ['2026-01-31', '2026-03-31', '2026-05-31']);
  // An all-day event ends the day before its (exclusive) DTEND.
  const allDay = { uid: 'x', title: 'trip', start: '2026-07-01', end: '2026-07-04', allDay: true, repeat: '', extra: [] };
  assert.equal(occurrences([allDay], parseLocal('2026-07-03'), parseLocal('2026-07-04')).length, 1);
  assert.equal(occurrences([allDay], parseLocal('2026-07-04'), parseLocal('2026-07-05')).length, 0);
});

test('vCard: details Contacts has no field for survive an import and an edit', () => {
  const lines = ['N:Public;Jane;Quinn;Dr.;Jr.', 'ORG:Acme;Research', 'ADR;TYPE=HOME:;;1 Main St;Springfield;IL;62701;USA', 'ADR;TYPE=WORK:;;2 Office Rd;Chicago;IL;60601;USA', 'URL:https://a.example', 'URL:https://b.example', 'NOTE:one', 'NOTE:two'];
  const [c] = parseVCF(['BEGIN:VCARD', 'VERSION:3.0', 'FN:Dr. Jane Q. Public', ...lines, 'END:VCARD'].join('\r\n'));
  assert.equal(c.address, '1 Main St, Springfield, IL, 62701, USA');
  const out = toVCF(c).split('\r\n');
  for (const l of lines) assert.ok(out.includes(l), l);
  const edited = toVCF({ ...c, last: 'Private', org: 'Initech', address: '3 New St' }).split('\r\n');
  for (const l of ['N:Private;Jane;Quinn;Dr.;Jr.', 'ORG:Initech', 'ADR:;;3 New St;;;;', lines[3], lines[5], lines[7]]) assert.ok(edited.includes(l), l);
  assert.ok(!edited.includes(lines[1]) && !edited.includes(lines[2]));
});

test('vCard: parse what phones export, write it back', () => {
  const [c, d] = parseVCF([
    'BEGIN:VCARD', 'VERSION:3.0', 'N:Hopper;Grace;;;', 'FN:Grace Hopper', 'ORG:US Navy;COBOL', 'TEL;TYPE=CELL,VOICE:+1 555 0199',
    'item1.EMAIL;TYPE=INTERNET,WORK:grace@example.com', 'BDAY:1906-12-09', 'NOTE:Found a moth\\, once.', 'PHOTO;ENCODING=b:AAAA', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:4.0', 'EMAIL:someone@example.com', 'BDAY:--0704', 'END:VCARD',
  ].join('\r\n'));
  assert.deepEqual([c.name, c.first, c.last, c.org, c.birthday, c.notes], ['Grace Hopper', 'Grace', 'Hopper', 'US Navy', '1906-12-09', 'Found a moth, once.']);
  assert.deepEqual(c.phones, [{ type: 'cell', value: '+1 555 0199' }]);
  assert.deepEqual(c.emails, [{ type: 'work', value: 'grace@example.com' }]);
  assert.equal(d.name, 'someone@example.com');
  assert.equal(d.birthday, '--07-04');
  const out = toVCF(c);
  assert.match(out, /BDAY:19061209/);
  assert.match(out, /PHOTO;ENCODING=b:AAAA/);
  assert.match(toVCF(d), /BDAY:--0704/);
  const [back] = parseVCF(out);
  assert.deepEqual([back.name, back.phones, back.emails, back.birthday], [c.name, c.phones, c.emails, c.birthday]);
});
