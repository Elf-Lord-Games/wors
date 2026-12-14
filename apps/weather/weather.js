import W, { fs } from '../../os/sdk.js';

W.applyTheme('weather');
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

// Open-Meteo: free, no key, sends CORS headers. https://open-meteo.com (CC BY 4.0 data)
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const API = 'https://api.open-meteo.com/v1/forecast';
const CONFIG = '/home/user/.config/weather/places.json';
const CACHE = '/home/user/.cache/weather';

let cfg = { places: [], current: 0, unit: 'C' };
let data = null; // the last forecast for the current place

const WMO = {
  0: ['Clear', '☀️', '🌙'], 1: ['Mostly clear', '🌤️', '🌙'], 2: ['Partly cloudy', '⛅', '☁️'], 3: ['Overcast', '☁️', '☁️'],
  45: ['Fog', '🌫️'], 48: ['Freezing fog', '🌫️'],
  51: ['Light drizzle', '🌦️', '🌧️'], 53: ['Drizzle', '🌦️', '🌧️'], 55: ['Heavy drizzle', '🌧️'], 56: ['Freezing drizzle', '🌧️'], 57: ['Freezing drizzle', '🌧️'],
  61: ['Light rain', '🌦️', '🌧️'], 63: ['Rain', '🌧️'], 65: ['Heavy rain', '🌧️'], 66: ['Freezing rain', '🌧️'], 67: ['Freezing rain', '🌧️'],
  71: ['Light snow', '🌨️'], 73: ['Snow', '🌨️'], 75: ['Heavy snow', '❄️'], 77: ['Snow grains', '🌨️'],
  80: ['Showers', '🌦️', '🌧️'], 81: ['Showers', '🌧️'], 82: ['Violent showers', '⛈️'], 85: ['Snow showers', '🌨️'], 86: ['Snow showers', '🌨️'],
  95: ['Thunderstorm', '⛈️'], 96: ['Thunderstorm, hail', '⛈️'], 99: ['Thunderstorm, hail', '⛈️'],
};
const SKY = { clear: '#f5a623', cloud: '#7d8aa5', rain: '#3d6bfd', snow: '#9ed8ff', storm: '#7b2cbf', fog: '#8a8f99', night: '#24306e' };
const wmo = (code, day = 1) => { const w = WMO[code] || ['Weather', '🌡️']; return { text: w[0], icon: (!day && w[2]) || w[1] }; };
const skyFor = (code, day) => (!day && code <= 2 ? SKY.night : code <= 1 ? SKY.clear : code <= 3 ? SKY.cloud : code <= 48 ? SKY.fog : code >= 95 ? SKY.storm : (code >= 71 && code <= 77) || code >= 85 ? SKY.snow : SKY.rain);
const temp = (c) => (c == null ? '–' : `${Math.round(cfg.unit === 'F' ? c * 9 / 5 + 32 : c)}°`);
const wind = (kmh) => (cfg.unit === 'F' ? `${Math.round(kmh / 1.609)} mph` : `${Math.round(kmh)} km/h`);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hourLabel = (iso) => { const hh = +iso.slice(11, 13); return cfg.unit === 'F' ? `${hh % 12 || 12} ${hh < 12 ? 'AM' : 'PM'}` : `${String(hh).padStart(2, '0')}:00`; };
const placeName = (p) => [p.name, p.admin && p.admin !== p.name ? p.admin : '', p.country].filter(Boolean).join(', ');
const cacheFile = (p) => `${CACHE}/${p.lat.toFixed(2)},${p.lon.toFixed(2)}.json`;

async function loadCfg() { try { cfg = { ...cfg, ...(await fs.readJson(CONFIG)) }; } catch { /* first run */ } }
const saveCfg = () => fs.write(CONFIG, JSON.stringify(cfg, null, 2), { parents: true }).catch(() => {});

/** fetch() that reports in status codes, since that's how WOrS talks. */
async function getJson(url) {
  let r;
  try { r = await fetch(url); } catch { throw Object.assign(new Error('503 Service Unavailable: no network, or Open-Meteo is unreachable.'), { offline: true }); }
  if (!r.ok) {
    let reason = '';
    try { reason = JSON.parse(await r.text()).reason || ''; } catch { /* not json */ }
    throw new Error(`${r.status} ${r.statusText}${reason ? ': ' + reason : ''}`);
  }
  // Parse here, not with r.json(): that would hand QuickJS a proxy of the browser's object.
  return JSON.parse(await r.text());
}

/* --------------------------------------------------------------- places */

function renderPlaces() {
  $('place').replaceChildren(...cfg.places.map((p, i) => h('option', { value: String(i), selected: i === cfg.current }, p.name)));
  $('place').hidden = $('remove').hidden = !cfg.places.length;
  $('uC').classList.toggle('active', cfg.unit === 'C');
  $('uF').classList.toggle('active', cfg.unit === 'F');
}

function addPlace(p) {
  let i = cfg.places.findIndex((x) => Math.abs(x.lat - p.lat) < 0.01 && Math.abs(x.lon - p.lon) < 0.01);
  if (i < 0) { cfg.places.push(p); i = cfg.places.length - 1; }
  cfg.current = i;
  saveCfg();
  renderPlaces();
  refresh();
}

let searchTimer = 0;
async function search() {
  const q = $('q').value.trim();
  if (q.length < 2) { $('results').hidden = true; return; }
  try {
    const j = await getJson(`${GEO}?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
    const list = j.results || [];
    $('results').replaceChildren(...(list.length ? list.map((r) => h('button', {
      type: 'button',
      onclick: () => { $('q').value = ''; $('results').hidden = true; addPlace({ name: r.name, admin: r.admin1 || '', country: r.country || '', lat: r.latitude, lon: r.longitude }); },
    }, r.name, ' ', h('span', { class: 'muted' }, [r.admin1, r.country].filter(Boolean).join(', ')))) : [h('div', { class: 'muted', style: 'padding:8px 10px' }, `404 Not Found: nowhere called "${q}".`)]));
    $('results').hidden = false;
  } catch (e) { $('status').textContent = e.message; }
}
$('q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 300); });
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(searchTimer); search().then(() => $('results').querySelector('button')?.click()); }
  if (e.key === 'Escape') $('results').hidden = true;
});
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('results').hidden = true; });
$('place').onchange = () => { cfg.current = +$('place').value; saveCfg(); refresh(); };
$('remove').onclick = () => {
  const p = cfg.places[cfg.current];
  if (!p || !confirm(`Forget ${p.name}?`)) return;
  cfg.places.splice(cfg.current, 1);
  cfg.current = 0;
  saveCfg(); renderPlaces(); refresh();
};
$('locate').onclick = () => {
  if (!navigator.geolocation) { $('status').textContent = '501 Not Implemented: this browser has no geolocation.'; return; }
  $('status').textContent = 'Asking the browser where you are…';
  navigator.geolocation.getCurrentPosition(
    (pos) => addPlace({ name: 'My location', admin: '', country: '', lat: pos.coords.latitude, lon: pos.coords.longitude }),
    (err) => { $('status').textContent = err.code === 1 ? '403 Forbidden: location permission was denied. Search for a city instead.' : `504 Gateway Timeout: couldn't find you (${err.message}).`; },
    { timeout: 15000, maximumAge: 600000 },
  );
};
$('uC').onclick = () => { cfg.unit = 'C'; saveCfg(); renderPlaces(); render(); };
$('uF').onclick = () => { cfg.unit = 'F'; saveCfg(); renderPlaces(); render(); };
$('refresh').onclick = () => refresh();

/* ------------------------------------------------------------- forecast */

async function refresh() {
  const p = cfg.places[cfg.current];
  if (!p) { data = null; render(); return; }
  // Show what we had while we ask for something newer: forecasts are files too.
  try { data = await fs.readJson(cacheFile(p)); render(); } catch { data = null; render(); }
  const url = `${API}?latitude=${p.lat}&longitude=${p.lon}&timezone=auto&forecast_days=7`
    + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day,precipitation'
    + '&hourly=temperature_2m,weather_code,precipitation_probability,is_day'
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset';
  $('status').textContent = `GET ${API.replace('https://', '')} …`;
  try {
    const j = await getJson(url);
    j.fetched = Date.now();
    data = j;
    render();
    $('status').textContent = `200 OK · updated ${new Date().toTimeString().slice(0, 5)} · saved to ${cacheFile(p)}`;
    await fs.write(cacheFile(p), JSON.stringify(j), { parents: true });
  } catch (e) {
    $('status').textContent = data ? `${e.message} Showing the forecast from ${new Date(data.fetched).toString().slice(0, 21)}.` : e.message;
    if (!data) render(e.message);
  }
}

function render(error) {
  const main = $('main');
  const p = cfg.places[cfg.current];
  if (!p) {
    main.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big' }, '🌦️'),
      h('p', {}, 'Search for a city, or press 📍 to use your location.'),
      h('p', { class: 'credit' }, 'Forecasts from Open-Meteo. Your searches and coordinates go to open-meteo.com, which is the price of knowing whether to bring a coat.')));
    return;
  }
  if (!data) { main.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big' }, error ? '📡' : '⏳'), h('p', {}, error || `Asking the sky about ${p.name}…`))); return; }
  const c = data.current;
  const w = wmo(c.weather_code, c.is_day);
  const d = data.daily;
  main.style.setProperty('--sky', skyFor(c.weather_code, c.is_day));

  // Next 24 hours, starting with the current one (times are the place's local time).
  const nowHour = c.time.slice(0, 13);
  let start = data.hourly.time.findIndex((t) => t.slice(0, 13) === nowHour);
  if (start < 0) start = 0;
  const hours = [];
  for (let i = start; i < Math.min(start + 24, data.hourly.time.length); i++) {
    const hw = wmo(data.hourly.weather_code[i], data.hourly.is_day[i]);
    const pp = data.hourly.precipitation_probability[i];
    hours.push(h('div', { class: 'hour', title: hw.text }, h('div', {}, i === start ? 'Now' : hourLabel(data.hourly.time[i])), h('div', { class: 'i' }, hw.icon), h('div', { class: 'tt' }, temp(data.hourly.temperature_2m[i])), h('div', { class: 'p' }, pp >= 10 ? `${pp}%` : '')));
  }

  const lo = Math.min(...d.temperature_2m_min), hi = Math.max(...d.temperature_2m_max);
  const days = d.time.map((t, i) => {
    const dw = wmo(d.weather_code[i]);
    const date = new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10));
    const left = ((d.temperature_2m_min[i] - lo) / (hi - lo || 1)) * 100;
    const width = ((d.temperature_2m_max[i] - d.temperature_2m_min[i]) / (hi - lo || 1)) * 100;
    return h('div', { class: 'day', title: dw.text },
      h('span', {}, i === 0 ? 'Today' : DAYS[date.getDay()] + (main.clientWidth > 560 ? ` ${date.getDate()}` : '')),
      h('span', { class: 'i' }, dw.icon),
      h('span', { class: 'lo' }, temp(d.temperature_2m_min[i])),
      h('div', { class: 'bar' }, h('i', { style: `left:${left}%;width:${Math.max(width, 3)}%` })),
      h('span', {}, temp(d.temperature_2m_max[i])),
      h('span', { class: 'p' }, d.precipitation_probability_max[i] >= 10 ? `💧${d.precipitation_probability_max[i]}%` : ''));
  });

  const age = Date.now() - (data.fetched || 0);
  main.replaceChildren(
    h('div', { class: 'now' },
      h('div', { class: 'icon', 'aria-hidden': 'true' }, w.icon),
      h('div', {}, h('div', { class: 'temp' }, temp(c.temperature_2m)), h('div', { class: 'desc' }, w.text), h('div', { class: 'where' }, placeName(p))),
      h('div', { class: 'facts' },
        h('span', {}, 'Feels like'), h('span', {}, temp(c.apparent_temperature)),
        h('span', {}, 'High / low'), h('span', {}, `${temp(d.temperature_2m_max[0])} / ${temp(d.temperature_2m_min[0])}`),
        h('span', {}, 'Humidity'), h('span', {}, `${c.relative_humidity_2m}%`),
        h('span', {}, 'Wind'), h('span', {}, wind(c.wind_speed_10m)),
        h('span', {}, 'Sunrise'), h('span', {}, d.sunrise[0].slice(11)),
        h('span', {}, 'Sunset'), h('span', {}, d.sunset[0].slice(11)))),
    h('section', {}, h('h2', {}, 'Next 24 hours'), h('div', { class: 'hours' }, hours)),
    h('section', {}, h('h2', {}, '7 days'), h('div', { class: 'days' }, days)),
    h('p', { class: 'credit' }, age > 3 * 3600e3 ? `⚠️ This forecast is ${Math.round(age / 3600e3)} hours old. ` : '',
      'Weather data by ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); W.open('https://open-meteo.com/'); } }, 'Open-Meteo.com'), ' (CC BY 4.0).'),
  );
}

await loadCfg();
renderPlaces();
if (W.args.q) { $('q').value = W.args.q; search(); }
await refresh();
setInterval(() => { if (cfg.places.length && Date.now() - (data?.fetched || 0) > 30 * 60e3) refresh(); }, 60e3);
