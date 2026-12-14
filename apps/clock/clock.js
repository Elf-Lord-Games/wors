import W, { fs } from '../../os/sdk.js';

W.applyTheme('clock');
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
const pad = (n) => String(n).padStart(2, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// QuickJS has no Intl of its own; the runtime lends it the browser's, timezone database included.
const Intl_ = globalThis.Intl;

const CONFIG = '/home/user/.config/clock/clock.json';
let cfg = { h24: false, zones: ['Europe/London', 'Asia/Tokyo'], alarms: [], timer: null };
async function loadCfg() { try { cfg = { ...cfg, ...(await fs.readJson(CONFIG)) }; } catch { /* first run */ } }
let saving = Promise.resolve();
function saveCfg() { saving = saving.then(() => fs.write(CONFIG, JSON.stringify(cfg, null, 2), { parents: true })).catch((e) => { $('status').textContent = `${e.status} ${e.message}`; }); return saving; }

function fmt(hh, mm, ss) {
  if (cfg.h24) return `${pad(hh)}:${pad(mm)}${ss != null ? ':' + pad(ss) : ''}`;
  return `${hh % 12 || 12}:${pad(mm)}${ss != null ? ':' + pad(ss) : ''}`;
}
const ampm = (hh) => (cfg.h24 ? '' : hh < 12 ? 'AM' : 'PM');

/* ------------------------------------------------------------------ tabs */

let tab = 'clock';
for (const b of document.querySelectorAll('[data-tab]')) {
  b.onclick = () => {
    tab = b.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach((x) => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', String(x === b)); });
    document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.id !== tab; });
  };
}

/* ----------------------------------------------------------------- clock */

/** The wall time in a timezone, as numbers, via the host's Intl. */
function zoneParts(zone, now) {
  const f = new Intl_.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const m = String(f.format(now)).match(/(\d+)\/(\d+)\/(\d+),?\s+(\d+):(\d+)/);
  return m ? { y: +m[3], mo: +m[1], d: +m[2], hh: +m[4] % 24, mm: +m[5] } : null;
}
const cityOf = (zone) => zone.split('/').pop().replace(/_/g, ' ');

function renderWorld() {
  const now = Date.now();
  const local = new Date(now);
  const localDay = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  const localMin = local.getHours() * 60 + local.getMinutes();
  const rows = cfg.zones.map((zone) => {
    let p = null;
    try { p = Intl_ && zoneParts(zone, now); } catch { p = null; }
    let rel = 'Unknown timezone';
    let time = '--:--';
    if (p) {
      const diffMin = Math.round(((Date.UTC(p.y, p.mo - 1, p.d) - localDay) / 6e4) + (p.hh * 60 + p.mm) - localMin);
      const hrs = diffMin / 60;
      const dayWord = Date.UTC(p.y, p.mo - 1, p.d) > localDay ? 'Tomorrow' : Date.UTC(p.y, p.mo - 1, p.d) < localDay ? 'Yesterday' : 'Today';
      rel = `${dayWord}, ${hrs === 0 ? 'same time' : `${hrs > 0 ? '+' : '−'}${Math.abs(hrs) % 1 ? Math.abs(hrs).toFixed(1) : Math.abs(hrs)} h`}`;
      time = `${fmt(p.hh, p.mm)} ${ampm(p.hh)}`.trim();
    }
    return h('div', { class: 'item' },
      h('div', { class: 'main' }, h('div', { class: 'l' }, `${cityOf(zone)} · ${rel}`), h('div', { class: 't' }, time)),
      h('button', { type: 'button', 'aria-label': `Remove ${cityOf(zone)}`, title: 'Remove', onclick: () => { cfg.zones = cfg.zones.filter((z) => z !== zone); saveCfg(); renderWorld(); } }, '×'));
  });
  $('world').replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, 'No other cities. It is the same time everywhere you care about.')]));
}

function tickClock() {
  const d = new Date();
  $('now').replaceChildren(fmt(d.getHours(), d.getMinutes(), d.getSeconds()), ampm(d.getHours()) ? h('small', {}, ampm(d.getHours())) : '');
  $('today').textContent = `${LONG_DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  if (d.getSeconds() === 0 || !$('world').childElementCount) renderWorld();
}
$('now').title = 'Click to switch between 12- and 24-hour time';
$('now').style.cursor = 'pointer';
$('now').onclick = () => { cfg.h24 = !cfg.h24; saveCfg(); tickClock(); renderWorld(); renderAlarms(); };

let zones = [];
try {
  const list = Intl_.supportedValuesOf('timeZone');
  for (let i = 0; i < list.length; i++) zones.push(String(list[i]));
} catch { zones = ['UTC', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Australia/Sydney']; }
$('zones').replaceChildren(...zones.map((z) => h('option', { value: z }, cityOf(z))));
function addZone() {
  const q = $('zone').value.trim();
  if (!q) return;
  const want = q.toLowerCase().replace(/\s+/g, '_');
  const zone = zones.find((z) => z.toLowerCase() === want) || zones.find((z) => z.toLowerCase().split('/').pop() === want) || zones.find((z) => z.toLowerCase().includes(want));
  if (!zone) { $('status').textContent = `404 Not Found: no timezone called "${q}". Try a big city nearby, the way timezones do.`; return; }
  if (!cfg.zones.includes(zone)) cfg.zones.push(zone);
  $('zone').value = '';
  $('status').textContent = `Added ${cityOf(zone)} (${zone}).`;
  saveCfg(); renderWorld();
}
$('addZone').onclick = addZone;
$('zone').addEventListener('keydown', (e) => { if (e.key === 'Enter') addZone(); });

/* ------------------------------------------------------------------ sound */

// A beep, synthesised as a WAV file, because there's no AudioContext in QuickJS. Retro by necessity.
let beepUrl = null;
function beep() {
  if (!beepUrl) {
    const rate = 8000, n = rate; // one second: beep beep beep, rest
    const bytes = new Uint8Array(44 + n);
    const dv = new DataView(bytes.buffer);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); str(36, 'data'); dv.setUint32(40, n, true);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const on = t < 0.6 && (t % 0.2) < 0.12;
      bytes[44 + i] = on ? 128 + Math.round(70 * Math.sin(2 * Math.PI * 880 * t)) : 128;
    }
    beepUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  }
  return beepUrl;
}
const audio = h('audio', { loop: true });
document.body.append(audio);
let ringing = 0;
function startRinging() {
  ringing++;
  audio.src = beep();
  const p = audio.play();
  if (p && p.catch) p.catch(() => { $('status').textContent = 'The browser blocked the sound until you click something in Clock. The notification will have to do.'; });
}
function stopRinging() { ringing = Math.max(0, ringing - 1); if (!ringing) audio.pause(); }

/* ----------------------------------------------------------------- alarms */

const dayBoxes = DAYS.map((d, i) => h('label', { title: LONG_DAYS[i] }, h('input', { type: 'checkbox', value: String(i), 'aria-label': LONG_DAYS[i] }), d[0] + d[1]));
$('alarmDays').replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((i) => dayBoxes[i]));
const ringingAlarms = new Set();

function repeatText(days) {
  if (!days || !days.length) return 'Once';
  if (days.length === 7) return 'Every day';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return 'Weekdays';
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'Weekends';
  return [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => DAYS[d]).join(', ');
}

function renderAlarms() {
  const sorted = [...cfg.alarms].sort((a, b) => a.time.localeCompare(b.time));
  $('alarmList').replaceChildren(...(sorted.length ? sorted.map((a) => {
    const [hh, mm] = a.time.split(':').map(Number);
    const isRinging = ringingAlarms.has(a.id);
    const toggle = h('input', { type: 'checkbox', class: 'switch', checked: a.on, 'aria-label': `Alarm ${a.time} on` });
    toggle.addEventListener('change', () => { a.on = toggle.checked; saveCfg(); renderAlarms(); });
    return h('div', { class: `item${a.on ? '' : ' off'}${isRinging ? ' ringing' : ''}`, 'data-alarm': a.id },
      h('div', { class: 'main' }, h('div', { class: 't' }, `${fmt(hh, mm)} ${ampm(hh)}`.trim()), h('div', { class: 'l' }, [a.label, repeatText(a.days)].filter(Boolean).join(' · '))),
      isRinging ? [
        h('button', { type: 'button', onclick: () => snooze(a) }, 'Snooze'),
        h('button', { type: 'button', class: 'primary', onclick: () => dismiss(a) }, 'Stop'),
      ] : [
        toggle,
        h('button', { type: 'button', 'aria-label': `Delete alarm ${a.time}`, title: 'Delete', onclick: () => { cfg.alarms = cfg.alarms.filter((x) => x !== a); saveCfg(); renderAlarms(); } }, '×'),
      ]);
  }) : [h('p', { class: 'empty' }, 'No alarms. You wake up naturally, like some kind of animal.')]));
}

$('addAlarm').onclick = () => {
  const time = $('alarmTime').value;
  if (!/^\d{2}:\d{2}$/.test(time)) { $('status').textContent = '400 Bad Request: that is not a time.'; return; }
  const days = dayBoxes.filter((l) => l.querySelector('input').checked).map((l) => +l.querySelector('input').value);
  cfg.alarms.push({ id: Date.now().toString(36), time, label: $('alarmLabel').value.trim(), days, on: true });
  $('alarmLabel').value = '';
  dayBoxes.forEach((l) => { l.querySelector('input').checked = false; });
  saveCfg(); renderAlarms();
  $('status').textContent = `Alarm set for ${time}${days.length ? ', ' + repeatText(days).toLowerCase() : ''}.`;
};

function ring(a) {
  if (ringingAlarms.has(a.id)) return;
  ringingAlarms.add(a.id);
  startRinging();
  W.notify('⏰ ' + (a.label || 'Alarm'), `It's ${a.time}.`, '⏰').catch(() => {});
  tab !== 'alarms' && document.querySelector('[data-tab="alarms"]').click();
  renderAlarms();
}
function dismiss(a) {
  ringingAlarms.delete(a.id);
  stopRinging();
  if (a.snoozeOf) cfg.alarms = cfg.alarms.filter((x) => x !== a);
  else if (!a.days || !a.days.length) a.on = false;
  saveCfg(); renderAlarms();
}
function snooze(a) {
  const t = new Date(Date.now() + 9 * 60000);
  dismiss(a);
  cfg.alarms.push({ id: Date.now().toString(36), time: `${pad(t.getHours())}:${pad(t.getMinutes())}`, label: `${a.label || 'Alarm'} (snoozed)`, days: [], on: true, snoozeOf: a.id });
  saveCfg(); renderAlarms();
}

let lastMinute = '';
function checkAlarms() {
  const d = new Date();
  const key = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (key === lastMinute) return;
  lastMinute = key;
  for (const a of cfg.alarms) {
    if (!a.on || a.time !== key) continue;
    if (a.days && a.days.length && !a.days.includes(d.getDay())) continue;
    ring(a);
  }
}

/* ------------------------------------------------------------------ timer */

let timerTotal = 300000;
let timerLeft = 300000;
let timerEnd = 0; // running when non-zero
let timerDone = false;
const CIRC = 289.03;
const hms = (ms, tenths = false) => {
  const s = Math.max(0, tenths ? ms / 1000 : Math.ceil(ms / 1000));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return `${hh ? hh + ':' + pad(mm) : mm}:${pad(ss)}${tenths ? '.' + pad(Math.floor((ms % 1000) / 10)) : ''}`;
};
function readTimerInputs() {
  const v = (id, max) => Math.min(max, Math.max(0, Math.floor(+$(id).value || 0)));
  return (v('tH', 99) * 3600 + v('tM', 59) * 60 + v('tS', 59)) * 1000;
}
function renderTimer() {
  const left = timerEnd ? timerEnd - Date.now() : timerLeft;
  $('timerOut').textContent = timerDone ? "Time's up" : hms(left);
  $('arc').setAttribute('stroke-dashoffset', String(timerTotal ? CIRC * (1 - Math.max(0, left) / timerTotal) : 0));
  $('timerGo').textContent = timerDone ? 'Stop' : timerEnd ? 'Pause' : timerLeft < timerTotal ? 'Resume' : 'Start';
  $('timerSet').hidden = !!timerEnd || timerLeft < timerTotal || timerDone;
  $('presets').hidden = $('timerSet').hidden;
}
function persistTimer() { cfg.timer = timerEnd ? { end: timerEnd, total: timerTotal } : null; saveCfg(); }
$('timerGo').onclick = () => {
  if (timerDone) { timerDone = false; stopRinging(); timerLeft = timerTotal; }
  else if (timerEnd) { timerLeft = timerEnd - Date.now(); timerEnd = 0; }
  else {
    if (timerLeft === timerTotal) { timerTotal = timerLeft = readTimerInputs(); }
    if (timerLeft <= 0) { $('status').textContent = '416 Range Not Satisfiable: a timer needs more than zero seconds.'; return; }
    timerEnd = Date.now() + timerLeft;
  }
  persistTimer(); renderTimer();
};
$('timerReset').onclick = () => { if (timerDone) stopRinging(); timerDone = false; timerEnd = 0; timerTotal = timerLeft = readTimerInputs(); persistTimer(); renderTimer(); };
for (const [label, min] of [['1 min', 1], ['3 min', 3], ['5 min', 5], ['10 min', 10], ['25 min', 25], ['1 hour', 60]]) {
  $('presets').append(h('button', { type: 'button', onclick: () => { $('tH').value = String(Math.floor(min / 60)); $('tM').value = String(min % 60); $('tS').value = '0'; timerTotal = timerLeft = min * 60000; renderTimer(); } }, label));
}
for (const id of ['tH', 'tM', 'tS']) $(id).addEventListener('input', () => { if (!timerEnd) { timerTotal = timerLeft = readTimerInputs(); renderTimer(); } });
function tickTimer() {
  if (!timerEnd) return;
  if (Date.now() >= timerEnd) {
    timerEnd = 0; timerLeft = 0; timerDone = true;
    persistTimer();
    startRinging();
    W.notify("⏲️ Time's up", `Your ${hms(timerTotal)} timer is done.`, '⏲️').catch(() => {});
    if (tab !== 'timer') document.querySelector('[data-tab="timer"]').click();
  }
  renderTimer();
}

/* -------------------------------------------------------------- stopwatch */

let swStart = 0, swAcc = 0, laps = [];
const swNow = () => swAcc + (swStart ? performance.now() - swStart : 0);
function renderSw() {
  $('swOut').textContent = hms(swNow(), true);
  $('swGo').textContent = swStart ? 'Stop' : swAcc ? 'Resume' : 'Start';
  $('swLap').disabled = !swStart;
}
$('swGo').onclick = () => { if (swStart) { swAcc += performance.now() - swStart; swStart = 0; } else swStart = performance.now(); renderSw(); };
$('swReset').onclick = () => { swStart = 0; swAcc = 0; laps = []; $('laps').tBodies[0].replaceChildren(); renderSw(); };
$('swLap').onclick = () => {
  const total = swNow();
  const split = total - (laps.length ? laps[laps.length - 1] : 0);
  laps.push(total);
  $('laps').tBodies[0].prepend(h('tr', {}, h('td', {}, String(laps.length)), h('td', {}, hms(split, true)), h('td', {}, hms(total, true))));
};

/* ------------------------------------------------------------------- boot */

await loadCfg();
if (cfg.timer && cfg.timer.end) {
  timerTotal = cfg.timer.total;
  if (cfg.timer.end > Date.now()) timerEnd = cfg.timer.end;
  else { timerLeft = timerTotal; cfg.timer = null; $('status').textContent = 'A timer finished while Clock was closed. It rang in an empty room.'; saveCfg(); }
}
if (W.args.tab) document.querySelector(`[data-tab="${W.args.tab}"]`)?.click();
tickClock(); renderWorld(); renderAlarms(); renderTimer(); renderSw();
setInterval(() => { tickClock(); checkAlarms(); tickTimer(); }, 250);
setInterval(() => { if (swStart) renderSw(); }, 47);
