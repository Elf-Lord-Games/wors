// Calendar on a computer in New York, with calendars from elsewhere.
process.env.TZ = 'America/New_York';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseICS, toICS, occurrences, parseLocal, ymd, hm } from '../apps/calendar/ics.js';

const event = (...lines) => ['BEGIN:VEVENT', 'UID:e', 'SUMMARY:e', ...lines, 'END:VEVENT'].join('\r\n');
const shown = (ics, from, to) => occurrences(parseICS(ics), parseLocal(from), parseLocal(to)).map((o) => `${ymd(o.start)} ${hm(o.start)}`);

test('an event in another time zone shows at its local time, and repeats on that zone\'s clock', () => {
  const tokyo = event('DTSTART;TZID=Asia/Tokyo:20261214T090000', 'DTEND;TZID=Asia/Tokyo:20261214T100000');
  const [e] = parseICS(tokyo);
  assert.deepEqual([e.start, e.end], ['2026-12-13T19:00', '2026-12-13T20:00']);
  assert.match(toICS([{ ...e, start: '2026-12-13T20:00', end: '2026-12-13T21:00' }]), /DTSTART;TZID=Asia\/Tokyo:20261214T100000\r\nDTEND;TZID=Asia\/Tokyo:20261214T110000/);
  // London changes its clocks three weeks after New York, in 2026 on March 29th.
  assert.deepEqual(shown(event('DTSTART;TZID=Europe/London:20260302T090000', 'RRULE:FREQ=WEEKLY'), '2026-03-01', '2026-04-01'),
    ['2026-03-02 04:00', '2026-03-09 05:00', '2026-03-16 05:00', '2026-03-23 05:00', '2026-03-30 04:00']);
  // A zone the browser has never heard of is taken as local, as before.
  assert.equal(parseICS(event('DTSTART;TZID=Middle-earth/Shire:20261214T090000'))[0].start, '2026-12-14T09:00');
});

test('repeats on several weekdays, on the nth weekday, and until a UTC time', () => {
  const days = (rule, from, to, start = '20261214T090000') => shown(event(`DTSTART:${start}`, `RRULE:${rule}`), from, to).map((s) => s.slice(0, 10));
  assert.deepEqual(days('FREQ=WEEKLY;BYDAY=MO,WE,FR', '2026-12-01', '2026-12-26'), ['2026-12-14', '2026-12-16', '2026-12-18', '2026-12-21', '2026-12-23', '2026-12-25']);
  assert.deepEqual(days('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=3', '2026-12-01', '2027-02-01'), ['2026-12-14', '2026-12-16', '2026-12-28']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=2MO', '2026-12-01', '2027-03-01'), ['2026-12-14', '2027-01-11', '2027-02-08']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=-1FR', '2026-12-01', '2027-02-01', '20261225T090000'), ['2026-12-25', '2027-01-29']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '2026-12-01', '2027-02-01', '20261231T090000'), ['2026-12-31', '2027-01-29']);
  assert.deepEqual(days('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '2026-01-01', '2029-01-01', '20261126T090000'), ['2026-11-26', '2027-11-25', '2028-11-23']);
  // 04:59 UTC on the 17th is still the 16th here.
  assert.deepEqual(days('FREQ=DAILY;UNTIL=20261217T045959Z', '2026-12-01', '2027-01-01'), ['2026-12-14', '2026-12-15', '2026-12-16']);
  // Every day since 2015 is still every day.
  assert.deepEqual(days('FREQ=DAILY', '2026-12-30', '2027-01-01', '20150101T090000'), ['2026-12-30', '2026-12-31']);
});

test('cancelled and moved occurrences leave their old place', () => {
  const series = event('DTSTART;TZID=Europe/London:20261207T090000', 'RRULE:FREQ=WEEKLY', 'EXDATE;TZID=Europe/London:20261214T090000,20261221T090000');
  const moved = event('RECURRENCE-ID;TZID=Europe/London:20261228T090000', 'DTSTART;TZID=Europe/London:20261229T150000');
  assert.deepEqual(shown(`${series}\r\n${moved}`, '2026-12-01', '2027-01-05'), ['2026-12-07 04:00', '2026-12-29 10:00', '2027-01-04 04:00']);
});
