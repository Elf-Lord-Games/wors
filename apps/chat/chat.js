/*
 * Chat: people messaging each other.
 *
 * This window only reads and writes files (os/chat/store.js). The desktop does
 * the sending and receiving (os/chat.js), so closing this doesn't stop it.
 * Everything other people wrote goes into the page as text, never as HTML.
 */
import W, { fs, npm, fmtBytes } from '../../os/sdk.js';
import { chatBackends } from '../../os/chat/backends.js';
import suggested from '../../os/chat/relays.js';
import { chatStore, linkParts, oneLine, dayOf, CHAT, CONFIG } from '../../os/chat/store.js';
import { formatDate, formatTime } from '../../os/prefs.js';
import { hostCan, hostCall } from '../../os/host.js';

W.applyTheme('chat');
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
const button = (label, onclick, attrs = {}) => h('button', { type: 'button', onclick, ...attrs }, label);

const NAME = 'nostr'; // the only backend so far
const store = chatStore(fs);
const backends = chatBackends({ fs, npm });
const SETUP = 'wors-chat-setup'; // what you chose, kept while the consent screen is open

let account = null, people = [], status = null;
let backend = null; // NAME's, once it's installed and checked. Old messages can be read without it.
let ready = null; // what backends.look() said
let view = { kind: 'none' }; // none | talk | person | add | me
let count = 200; // how many messages to show
const drafts = new Map();

const COLORS = ['#c9424d', '#a8651a', '#22805f', '#2a6fd1', '#7553d6', '#b8439b', '#0e7f8c', '#65721f'];
function avatar(person) {
  const letters = person.state === 'request' ? '?' : person.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase() || '?';
  let n = 0; for (const ch of person.key) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return h('span', { class: 'chat-avatar', style: `background:${COLORS[n % COLORS.length]}`, 'aria-hidden': 'true' }, letters);
}
const current = () => people.find((p) => p.key === view.key);
const clock = (at, seconds) => formatTime(new Date(at), { seconds });
const say = (text) => { $('status').textContent = text; };
const complain = (e) => say(e.status ? `${e.status} ${e.statusText || ''}: ${e.message}` : e.message);
/** Runs something for a button. Whatever goes wrong is said in `box`, or the status bar. */
const doing = (fn, box) => async (ev) => {
  ev?.preventDefault?.();
  if (box) box.textContent = '';
  try { await fn(); } catch (e) { if (box) box.textContent = e.status ? `${e.status} ${e.statusText || ''}: ${e.message}` : e.message; else complain(e); }
};

/* ---------------------------------------------------------- turning it on */

async function memoryOnly() {
  if (!(await hostCan('storage'))) return false;
  try { const s = await hostCall('GET', 'storage'); return !!(s.live && !s.persistent); } catch { return false; }
}

const privacyNotice = () => h('div', { class: 'chat-notice', role: 'note' },
  h('b', {}, 'Before you turn it on'),
  h('ul', {},
    h('li', {}, 'Messages are encrypted. Only you and the other person can read them.'),
    h('li', {}, 'On most relays, ', h('b', {}, 'anyone can see that your key is receiving messages, and when'), '. Not what they say, or who sent them.'),
    h('li', {}, 'Relays also see your IP address. Your key and the relays you use are public.'),
    h('li', {}, "Nobody promises to keep your messages. A relay can lose them or shut down, which is why you pick at least two."),
    h('li', {}, "It's good for friends. Don't use it for secrets that could get someone hurt.")));

/** Gets the backend from local files, or finds out why it can't be had. */
async function getBackend() {
  ready = await backends.look(NAME);
  backend = null;
  if (ready.ok) try { backend = await backends.load(NAME); } catch (e) { ready = { ok: false, problem: e.status ? e : Object.assign(e, { status: 500, statusText: 'Internal Server Error' }) }; }
}

const packageLine = (o) => `${o.package} ${o.version}`;
const sizes = (o) => `${fmtBytes(o.size)} to download, ${fmtBytes(o.unpacked)} on disk`;

/** Asks on the consent screen. Nothing is contacted until the answer is yes, and then only what it named. */
async function ask(choice, { install }) {
  const offer = install ? await backends.offer(NAME) : null;
  const state = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  sessionStorage.setItem(SETUP, JSON.stringify({ ...choice, state, offer }));
  const here = new URL(location.href);
  for (const k of ['code', 'state', 'error']) here.searchParams.delete(k);
  const consent = new URL('../../os/oauth.html', location.href);
  consent.searchParams.set('client_id', 'wors-chat');
  consent.searchParams.set('scope', offer ? 'install chat' : 'chat');
  consent.searchParams.set('redirect_uri', here.href);
  consent.searchParams.set('state', state);
  if (offer) {
    consent.searchParams.set('package', packageLine(offer));
    consent.searchParams.set('size', sizes(offer));
    consent.searchParams.set('from', offer.host);
  }
  for (const r of choice.relays) consent.searchParams.append('server', r);
  location.href = consent.href;
}
/** Installs the package again, or a newer one, and changes nothing else. */
const reinstall = () => ask({ relays: account.relays }, { install: true });

/** Why the backend can't be used, and the button that puts it right. Null if it can. */
function trouble() {
  if (backend) return null;
  const e = ready.problem, box = h('div', { class: 'chat-error', role: 'alert' });
  return h('div', { class: 'chat-notice', role: 'note', id: 'trouble' },
    h('b', {}, `${e.status} ${e.statusText}. `), e.message, ' Nothing is being sent or received. Your messages are still here.', box,
    h('div', { class: 'chat-buttons' }, [422, 424, 426].includes(e.status) ? button('Install it…', doing(reinstall, box), { class: 'primary' }) : button('Try again', doing(async () => { await getBackend(); go(view, true); renderStatus(); }, box))));
}

async function showSetup({ restore = null, error = '', relays = null } = {}) {
  document.body.classList.add('chat-off');
  $('bar').hidden = true; $('people').hidden = true; $('main').classList.add('showing');
  W.setTitle('Chat').catch(() => {});
  const [offer, look] = await Promise.all([backends.offer(NAME), backends.look(NAME)]);
  const had = relays || restore?.relays || account?.relays;
  const all = [...suggested, ...(had || []).filter((u) => !suggested.some((s) => s.url === u)).map((url) => ({ url, yours: true }))];
  const box = h('div', { class: 'chat-error', role: 'alert' }, error);
  const boxes = all.map((r) => {
    const tick = h('input', { type: 'checkbox', value: r.url, checked: had ? had.includes(r.url) : r.pick });
    return h('label', { class: 'chat-check' }, tick, h('span', {}, r.url.replace(/^wss:\/\//, ''), h('div', { class: 'chat-sub' }, r.yours ? 'You added this one.' : r.private ? 'Shows your messages only to you.' : 'Anyone can see when your key receives something.')));
  });
  const own = h('textarea', { id: 'ownRelays', 'aria-label': 'Other relays', placeholder: 'wss://relay.example.org', rows: '2' });
  const turnOn = doing(async () => {
    const relays = [...boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value), ...own.value.split(/\s+/).filter(Boolean)];
    // Checked here, before anyone is asked to agree to it.
    const checked = await backends.check(NAME, { relays, secret: restore?.secret || account?.secret });
    await ask({ relays: checked.relays, restore }, { install: !look.ok });
  }, box);
  const memory = h('div', { class: 'chat-notice', hidden: true }, h('b', {}, '507 Insufficient Storage. '), "This computer keeps your files in memory, so your keys, your messages and the package vanish when you power off. ", button('Open Settings', () => W.run('settings')));
  $('talk').replaceChildren(h('div', { class: 'chat-page chat-setup' },
    h('h1', {}, restore ? 'Restore from a backup' : account ? 'Chat is off' : 'Chat with people'),
    h('p', {}, restore ? `This backup has your address and ${restore.people.length} ${restore.people.length === 1 ? 'person' : 'people'}. Don't use one address in two places at once: each would get only some of what you send.`
      : account ? 'Nothing is being sent or received. Your address, people and messages are still here.'
        : 'Message your friends from WOrS. You need no account. Chat makes you an address, and messages travel through Nostr, an open network of public servers called relays. Nothing is contacted until you turn it on.'),
    memory,
    privacyNotice(),
    h('h2', {}, 'What gets installed'),
    look.ok ? h('p', { id: 'package' }, `${offer.package} ${look.version} is installed already, so there's nothing to download.`)
      : h('div', { id: 'package' },
        h('p', {}, h('b', {}, packageLine(offer)), `, from ${offer.host}: ${sizes(offer)}. It does the encryption and the Nostr addresses. WOrS checks that it's the exact copy it was tested with, and never updates it without asking.`),
        offer.replaces ? h('p', {}, `It replaces ${offer.package} ${offer.replaces}, which is in /node_modules now.`) : null,
        h('p', { class: 'chat-sub' }, 'It runs as part of Chat, so it can read all your files.')),
    h('h2', {}, 'Relays'),
    h('p', { class: 'chat-sub' }, 'Pick at least two. The WOrS project doesn’t run any of them.'),
    h('div', { role: 'group', 'aria-label': 'Relays' }, boxes),
    h('label', {}, 'Others, one per line', own),
    box,
    h('div', { class: 'chat-buttons' }, button('Turn on Chat…', turnOn, { class: 'primary', id: 'turnOn' }),
      restore ? button('Cancel', () => showSetup()) : account ? null : button('Restore from a backup…', () => $('pick').click()))));
  memory.hidden = !(await memoryOnly());
}

/** Back from the consent screen: installs what was agreed to and turns Chat on. Answers what showSetup() needs if it can't. */
async function finishSetup() {
  const qs = new URLSearchParams(location.search);
  if (!qs.has('code') && !qs.has('error')) return {};
  let asked = null;
  try { asked = JSON.parse(sessionStorage.getItem(SETUP)); } catch { /* nothing was asked */ }
  sessionStorage.removeItem(SETUP);
  const clean = new URL(location.href);
  for (const k of ['code', 'state', 'error']) clean.searchParams.delete(k);
  history.replaceState(null, '', clean.href);
  if (!asked || asked.state !== qs.get('state')) return {}; // reloaded, or not our question
  const { relays, restore } = asked;
  if (qs.has('error')) return { relays, restore, error: account?.on ? '' : '403 Forbidden: you said no, so Chat is still off.' };
  try {
    if (asked.offer) {
      // What they agreed to, and nothing else.
      const { replaces, ...now } = await backends.offer(NAME), { replaces: then, ...agreed } = asked.offer;
      if (JSON.stringify(now) !== JSON.stringify(agreed)) throw Object.assign(new Error('what would be installed has changed since you agreed to it. Look again'), { status: 409, statusText: 'Conflict' });
      $('talk').replaceChildren(h('p', { class: 'chat-empty', role: 'status' }, `Downloading ${packageLine(agreed)} from ${agreed.host}…`));
      await backends.install(NAME, { log: say });
    }
    await getBackend();
    if (!backend) throw ready.problem;
  } catch (e) { return { relays, restore, error: `${e.status || 500} ${e.statusText || ''}: ${e.message}` }; }
  account = { on: true, ...backend.setUp({ relays, secret: restore?.secret || account?.secret }) };
  if (asked.restore) {
    const old = asked.restore.people;
    await store.updatePeople((list) => {
      for (const p of old) {
        let who;
        try { who = backend.parse(p.address); } catch { continue; }
        if (list.some((x) => x.key === who.key)) continue;
        const name = oneLine(p.name || '') || who.short;
        list.push({ id: store.freeId(list, name, NAME), name, backend: NAME, key: who.key, address: who.address, state: p.state === 'blocked' ? 'blocked' : 'accepted', checked: p.checked === true, unread: 0 });
      }
    });
  }
  await store.saveAccount(NAME, account); // the desktop sees this and starts
  return {};
}

async function backUp() {
  if (!confirm('The backup has your secret key. Anyone who gets it can read your messages and write as you. Keep it somewhere safe.')) return;
  const data = { 'wors-chat-backup': 1, secret: account.secret, relays: account.relays, people: people.filter((p) => p.state !== 'request').map(({ name, address, state, checked }) => ({ name, address, state, checked })) };
  W.download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'chat-backup.json');
  say('Saved chat-backup.json. It does not include your messages: those are in ~/Chat.');
}
$('pick').addEventListener('change', async () => {
  const f = $('pick').files[0];
  $('pick').value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data['wors-chat-backup'] !== 1 || !Array.isArray(data.relays)) throw new Error('not one');
    await backends.check(NAME, { relays: ['wss://a.example.org', 'wss://b.example.org'], secret: String(data.secret) });
    await showSetup({ restore: { secret: data.secret, relays: data.relays.map(String), people: Array.isArray(data.people) ? data.people.filter((p) => p && typeof p.address === 'string') : [] } });
  } catch { await showSetup({ error: `415 Unsupported Media Type: ${f.name} isn't a Chat backup.` }); }
});

/* ---------------------------------------------------------------- people */

function row(p) {
  const last = p.last ? `${p.last.from === 'me' ? 'You: ' : ''}${p.last.text}` : 'Nothing said yet';
  return h('button', { type: 'button', class: `chat-person${view.key === p.key ? ' sel' : ''}`, 'data-person': p.id, onclick: () => go({ kind: 'talk', key: p.key }) },
    avatar(p),
    h('span', { class: 'chat-who' }, h('div', { class: 'chat-name' }, p.name), h('div', { class: 'chat-sub' }, p.state === 'request' ? 'New key. Click to review' : p.state === 'blocked' ? 'Blocked' : last)),
    p.unread && p.state === 'accepted' ? h('span', { class: 'chat-unread', 'aria-label': `${p.unread} unread` }, p.unread > 99 ? '99+' : String(p.unread)) : null);
}
function renderPeople() {
  const by = (state) => people.filter((p) => p.state === state).sort((a, b) => String(b.last?.at || '').localeCompare(String(a.last?.at || '')) || a.name.localeCompare(b.name));
  const friends = by('accepted'), waiting = by('request'), blocked = by('blocked');
  $('people').replaceChildren(...[
    ...friends.map(row),
    friends.length || waiting.length ? null : h('p', { class: 'chat-sub', style: 'padding: 8px' }, 'Nobody yet. Add someone by their address, or send them yours.'),
    ...(waiting.length ? [h('div', { class: 'chat-heading' }, 'Wants to chat'), ...waiting.map(row)] : []),
    ...(blocked.length ? [h('div', { class: 'chat-heading' }, 'Blocked'), ...blocked.map(row)] : []),
  ].filter(Boolean));
}

/* ----------------------------------------------------------- conversation */

function bubble(text, mine) {
  // Text nodes only. A link is the one thing made from what someone wrote, and it opens in the Browser.
  return h('div', { class: `chat-msg${mine ? ' chat-mine' : ''}` }, linkParts(text).map((p) => (p.url ? h('a', { href: '#', title: p.url, onclick: (ev) => { ev.preventDefault(); W.open(p.url).catch(complain); } }, p.text) : p.text)));
}
const code = (m) => h('span', { class: `status-${String(m.status)[0]}xx` }, `${m.status} ${m.statusText || ''}`.trim());
function meta(m) {
  if (m.from === 'them') return h('div', { class: 'chat-meta' }, clock(m.at), m.encrypted ? null : ' · not encrypted');
  if (!m.waiting) return h('div', { class: 'chat-meta chat-mine-meta', title: m.detail }, clock(m.at), ' · ', code(m), m.state === 'delivered' || m.state === 'read' ? `, ${m.state}` : null);
  const undo = button('Delete', doing(() => store.unqueue(m.id)));
  const again = (label) => button(label, doing(() => store.retry(m.id)));
  return h('div', { class: 'chat-meta chat-mine-meta', title: m.detail }, clock(m.at), ' · ', m.status ? code(m) : m.behind ? 'waiting for the one before it' : 'sending…',
    m.state === 'failed' ? ['. Not sent', m.detail ? `: ${m.detail}` : '', again('Try again'), undo]
      : m.state === 'unknown' ? ['. It may have arrived.', again('Send again'), undo]
        : m.status || m.behind ? [m.retry ? `. Trying again at ${clock(m.retry, true)}` : '', undo] : null);
}
function dayName(day) {
  if (day === dayOf(Date.now())) return 'Today';
  if (day === dayOf(Date.now() - 86400000)) return 'Yesterday';
  return formatDate(new Date(`${day}T12:00:00`), { long: true });
}

let draws = 0;
async function renderLog(person, log) {
  const mine = ++draws;
  const to = `${person.backend}/${person.id}`;
  const [said, outbox] = await Promise.all([store.messages(person, count), store.outbox()]);
  if (mine !== draws) return;
  const done = new Set(said.map((m) => m.id));
  const unsent = outbox.filter((m) => (m.to === to || m.to === person.id) && !done.has(m.id));
  // They go in order, so one that can't go yet holds up the rest.
  const stuck = unsent.findIndex((m) => m.state === 'waiting' && m.status);
  const all = [...said, ...unsent.map((m, i) => ({ ...m, from: 'me', waiting: true, behind: stuck >= 0 && i > stuck, at: m.at || new Date().toISOString() }))];
  const atEnd = !log.childElementCount || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const out = [];
  if (said.length >= count) out.push(h('div', { class: 'chat-day' }, button('Show older', () => { count += 200; renderLog(person, log); })));
  let day = '';
  for (const m of all) {
    const d = dayOf(m.at);
    if (d !== day) { out.push(h('div', { class: 'chat-day' }, dayName(d))); day = d; }
    out.push(bubble(String(m.text), m.from === 'me'), meta(m));
  }
  if (!all.length) out.push(h('p', { class: 'chat-empty' }, `Say hello to ${person.name}.`));
  log.replaceChildren(...out);
  if (atEnd) log.scrollTop = log.scrollHeight;
  if (person.unread && person.state === 'accepted' && document.hasFocus() && !document.hidden) store.update(person, { unread: 0 }).catch(complain);
}

function aboutLine(person) {
  if (!backend) return "Can't send or receive";
  const d = backend.describe(account, { people: [person.key] });
  return `${backend.name}, ${d.encrypted ? 'encrypted' : 'not encrypted'}.${person.state !== 'accepted' || !d.encrypted ? '' : person.checked ? ' Codes match.' : " You haven't compared codes yet."}`;
}

function talkView(person) {
  const about = backend?.describe(account, { people: [person.key] });
  const log = h('div', { class: 'chat-log', role: 'log', 'aria-label': `Messages with ${person.name}` });
  const parts = [h('div', { class: 'chat-head' }, avatar(person),
    h('div', { class: 'chat-who' }, h('div', { class: 'chat-name' }, h('b', {}, person.name)), h('div', { class: 'chat-sub' }, aboutLine(person))),
    person.state === 'request' ? null : button(person.checked || person.state === 'blocked' ? 'Details' : 'Compare codes', () => go({ kind: 'person', key: person.key }))), log];
  if (person.state === 'request') {
    const box = h('div', { class: 'chat-error', role: 'alert' });
    const name = h('input', { 'aria-label': 'What do you call them?', placeholder: 'What do you call them?', maxlength: '80', style: 'flex: 1; min-width: 120px' });
    parts.push(h('div', { class: 'chat-notice', style: 'margin: 0 14px 14px' },
      h('p', {}, h('b', {}, 'Someone with a new key wants to chat.'), " Anyone who has your address can write to you, and a name in a message proves nothing. They can't tell whether you've seen this."), box,
      h('form', { class: 'chat-buttons', onsubmit: doing(async () => { if (!name.value.trim()) { name.focus(); throw Object.assign(new Error('give them a name first'), { status: 400, statusText: 'Bad Request' }); } await store.accept(person, name.value); await load(); go({ kind: 'talk', key: person.key }, true); }, box) },
        name, h('button', { type: 'submit', class: 'primary' }, 'Accept'),
        button('Ignore', doing(async () => { await store.forget(person); go({ kind: 'none' }); }, box), { title: 'Delete this. They can ask again.' }),
        button('Block', doing(async () => { await store.update(person, { state: 'blocked' }); go({ kind: 'none' }); }, box), { class: 'danger', title: 'Never hear from this key again.' }))));
  } else if (!backend) {
    const t = trouble();
    t.style.margin = '0 14px 14px';
    parts.push(t);
  } else if (person.state === 'accepted') {
    if (!about.encrypted) parts.push(h('div', { class: 'chat-warning', role: 'note' }, h('span', { 'aria-hidden': 'true' }, '🔓'), h('span', {}, h('b', {}, 'Not encrypted.'), ` ${about.seenBy}`)));
    const text = h('textarea', { id: 'text', placeholder: `Message ${person.name}`, 'aria-label': `Message ${person.name}` });
    text.value = drafts.get(person.key) || '';
    const send = h('button', { type: 'submit', class: about.encrypted ? 'primary' : '' }, about.encrypted ? 'Send' : 'Send as text');
    const size = () => {
      drafts.set(person.key, text.value);
      text.style.height = '36px'; if (text.scrollHeight > 38) text.style.height = `${Math.min(text.scrollHeight + 2, 120)}px`;
      const m = backend.measure(text.value || ' ');
      send.disabled = !m.fits;
      say(!m.fits ? '413 Content Too Large: split this into shorter messages.' : m.parts > 1 ? `${m.parts} texts` : 'Ready.');
    };
    const form = h('form', { class: 'chat-compose', onsubmit: doing(async () => {
      if (!text.value.trim() || send.disabled) return;
      await store.queue(person, text.value);
      text.value = ''; size(); log.scrollTop = log.scrollHeight; text.focus();
    }) }, text, send);
    text.addEventListener('input', size);
    text.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !matchMedia('(pointer: coarse)').matches) { ev.preventDefault(); form.requestSubmit(); } });
    parts.push(form);
    setTimeout(() => { if (text.value) size(); if (!matchMedia('(max-width: 640px)').matches) text.focus(); }, 0);
  }
  $('talk').replaceChildren(...parts);
  renderLog(person, log).catch(complain);
}

function personView(person) {
  const box = h('div', { class: 'chat-error', role: 'alert' });
  const name = h('input', { value: person.name, maxlength: '80', 'aria-label': 'Name' });
  const back = () => go({ kind: 'talk', key: person.key }, true);
  const blocked = person.state === 'blocked';
  $('talk').replaceChildren(h('div', { class: 'chat-page' },
    h('h1', {}, person.name), box,
    blocked ? h('p', {}, 'Blocked. What they send is thrown away, and they aren’t told.') : [
      h('h2', {}, 'Compare codes'),
      h('p', {}, `Read this out to ${person.name} over the phone, or in person. If they see the same numbers here, the address is really theirs.`),
      backend ? h('div', { class: 'chat-code' }, backend.code(account, person.address)) : trouble(),
      h('div', { class: 'chat-buttons' }, person.checked
        ? [h('span', {}, 'You said these match. '), button("They don't any more", doing(async () => { await store.update(person, { checked: false }); await load(); go(view, true); }, box))]
        : button('They match', doing(async () => { await store.update(person, { checked: true }); await load(); back(); }, box), { class: 'primary' })),
    ],
    h('h2', {}, 'Name'),
    h('form', { class: 'chat-buttons', onsubmit: doing(async () => { const n = oneLine(name.value); if (!n) return; await store.update(person, { name: n }); await load(); back(); }, box) }, name, h('button', { type: 'submit' }, 'Rename')),
    h('h2', {}, 'Address'), h('div', { class: 'chat-address' }, person.address),
    h('div', { class: 'chat-buttons' }, button('Back', back),
      button('Show files', () => W.run('files', { path: store.folder(person) })),
      button(blocked ? 'Unblock' : 'Block', doing(async () => { await store.update(person, { state: blocked ? 'accepted' : 'blocked' }); await load(); back(); }, box), { class: blocked ? '' : 'danger' }),
      button('Delete', doing(async () => {
        if (!confirm(`Delete ${person.name} and everything said? It can't be undone. If they write again, you'll be asked again.`)) return;
        await store.forget(person); go({ kind: 'none' });
      }, box), { class: 'danger' }))));
}

function addView() {
  if (!backend) { $('talk').replaceChildren(h('div', { class: 'chat-page' }, h('h1', {}, 'Add someone'), trouble())); return; }
  const box = h('div', { class: 'chat-error', role: 'alert' });
  const address = h('textarea', { id: 'newAddress', placeholder: 'nostr:nprofile1…', spellcheck: 'false' });
  const name = h('input', { id: 'newName', maxlength: '80', placeholder: 'Ada', autocomplete: 'off' });
  const first = h('textarea', { id: 'newFirst', placeholder: "Hi, it's me." });
  address.value = view.address || ''; name.value = view.name || '';
  $('talk').replaceChildren(h('form', { class: 'chat-page', onsubmit: doing(async () => {
    const who = backend.parse(address.value);
    if (who.key === backend.parse(backend.address(account)).key) throw Object.assign(new Error("that's your own address"), { status: 400, statusText: 'Bad Request' });
    if (!name.value.trim()) { name.focus(); throw Object.assign(new Error('give them a name'), { status: 400, statusText: 'Bad Request' }); }
    const person = await store.add(NAME, who, name.value);
    if (first.value.trim()) await store.queue(person, first.value);
    await load(); go({ kind: 'talk', key: person.key });
  }, box) },
  h('h1', {}, 'Add someone'),
  h('p', {}, 'Ask them for their address: in Chat, it’s under My address. Other Nostr apps work too.'),
  h('label', {}, 'Their address', address),
  h('label', {}, 'What you call them', name),
  h('label', {}, 'First message. They see it before they decide whether to accept you', first),
  box, h('div', { class: 'chat-buttons' }, h('button', { type: 'submit', class: 'primary' }, 'Add'), button('Cancel', () => go({ kind: 'none' })))));
  setTimeout(() => (address.value ? name : address).focus(), 0);
}

async function meView() {
  const [offer, apart] = await Promise.all([backends.offer(NAME), W.canIsolate()]);
  if (view.kind !== 'me') return;
  const address = backend?.address(account);
  const servers = h('ul', { id: 'servers' });
  const copy = button('Copy', async () => {
    try { await navigator.clipboard.writeText(address); copy.textContent = 'Copied'; } catch { getSelection().selectAllChildren(text); say('Press Ctrl+C to copy.'); }
  }, { class: 'primary' });
  const text = h('div', { class: 'chat-address', id: 'address' }, address);
  $('talk').replaceChildren(h('div', { class: 'chat-page' },
    h('h1', {}, 'My address'),
    backend ? [h('p', {}, 'Send this to people who want to write to you. It isn’t secret, but anyone who has it can ask to chat.'),
      text, h('div', { class: 'chat-buttons' }, copy)] : trouble(),
    h('h2', {}, 'Relays'), servers,
    h('h2', {}, 'Who can see what'), h('p', {}, backend ? backend.describe().seenBy : '', ' Nobody but you and the other person can read the text.'),
    h('p', { id: 'appsSee' }, apart ? "Apps you install can't read your messages or keys unless you let them." : 'In WOrS Lite, every app you install can read all your files, and that includes your messages and keys.'),
    backend ? [h('h2', {}, 'Package'), h('p', { id: 'package' }, `${offer.package} ${ready.version}, in /node_modules. `,
      ready.update ? `WOrS has been tested with ${offer.version} since. It's ${sizes(offer)}, from ${offer.host}.` : "It's the one this WOrS was tested with."),
    ready.update ? h('div', { class: 'chat-buttons' }, button(`Update to ${offer.version}…`, doing(reinstall))) : null] : null,
    h('h2', {}, 'Keys'), h('p', {}, 'Your address works only with the secret key in ', h('code', {}, `~/.config/chat/${NAME}.json`), '. If you lose that file, nobody can give it back.'),
    h('div', { class: 'chat-buttons' }, button('Back up…', doing(backUp)), button('Turn off Chat', doing(async () => {
      if (!confirm('Turn Chat off? Nothing will be sent or received until you turn it on again. Relays may not keep what arrives meanwhile.')) return;
      account = { ...account, on: false }; await store.saveAccount(NAME, account); await load(); await showSetup();
    }), { class: 'danger' }))));
  renderStatus();
}

/* ---------------------------------------------------------------- the rest */

function renderStatus() {
  const b = status?.on && status.backends?.[NAME];
  const offline = navigator.onLine === false;
  const bad = !backend ? ready?.problem : b?.problem;
  $('pill').textContent = bad ? `Nostr: ${bad.status} ${bad.statusText}` : !b ? 'Nostr: starting…' : `Nostr: ${b.connected} of ${b.total} relays${b.connected ? '' : offline ? ', offline' : '. Reconnecting…'}`;
  $('pill').title = b ? b.servers.map((s) => `${s.url}: ${s.status ? `${s.status} ` : ''}${s.statusText}`).join('\n') : '';
  const l = status?.last;
  if (l && !$('talk').querySelector('.chat-compose button[disabled]')) say(`${l.method} ${l.url} -> ${l.status} ${l.statusText}${l.detail ? ` (${l.detail})` : ''}`);
  $('servers')?.replaceChildren(...(b?.servers || account.relays.map((url) => ({ url, statusText: 'Connecting' }))).map((s) => h('li', {}, `${s.url}: `, s.status ? code(s) : s.statusText)));
}

/** Shows a view. `again` redraws it even if it's the one already there. */
function go(next, again = false) {
  const same = !again && next.kind === view.kind && next.key === view.key && next.kind !== 'none';
  if (next.key !== view.key) count = 200;
  view = next;
  const person = current();
  if ((view.kind === 'talk' || view.kind === 'person') && !person) view = { kind: 'none' };
  $('main').classList.toggle('showing', view.kind !== 'none');
  $('back').hidden = view.kind === 'none';
  renderPeople();
  if (same) return;
  W.setTitle(view.kind === 'talk' ? `Chat: ${person.name}` : 'Chat').catch(() => {});
  if (view.kind === 'talk') talkView(person);
  else if (view.kind === 'person') personView(person);
  else if (view.kind === 'add') addView();
  else if (view.kind === 'me') meView().catch(complain);
  else $('talk').replaceChildren(h('div', { class: 'chat-page' }, h('div', { class: 'chat-empty' }, h('div', { style: 'font-size: 48px' }, '💬'), h('p', {}, people.length ? 'Pick someone from the list.' : 'Nobody here yet.'), people.length ? null : button('Show my address', () => go({ kind: 'me' })))));
}

async function load() { [people, status] = await Promise.all([store.people(), store.status()]); }

let refreshing = null, packagesChanged = false;
let started = false; // setting up writes files too, and mustn't be interrupted by its own changes
function refresh() {
  if (!started) return;
  refreshing ||= setTimeout(async () => {
    refreshing = null;
    try {
      const before = current();
      const now = await store.account(NAME);
      const wasOn = account?.on;
      account = now;
      await load();
      if (!account?.on) { if (wasOn) await showSetup(); return; }
      if (!wasOn) { await openApp(); return; }
      if (packagesChanged) {
        packagesChanged = false;
        const had = JSON.stringify(ready);
        await getBackend();
        if (JSON.stringify(ready) !== had && !(view.kind === 'add' && backend)) { go(view, true); renderStatus(); return; }
      }
      const after = current();
      renderPeople(); renderStatus();
      if (view.kind !== 'talk') return;
      if (!after || !before || after.state !== before.state || after.name !== before.name || after.checked !== before.checked) go(view, true);
      else await renderLog(after, $('talk').querySelector('.chat-log'));
    } catch (e) { complain(e); }
  }, 60);
}

function openPerson(args) {
  if (args.person) { go({ kind: 'talk', key: args.person }); return; }
  let who = null;
  try { who = backend.parse(args.address); } catch { /* shown when they press Add */ }
  if (who && people.some((p) => p.key === who.key && p.state !== 'request')) go({ kind: 'talk', key: who.key });
  else go({ kind: 'add', address: args.address, name: args.name });
}

async function openApp() {
  if (!ready) await getBackend();
  await load();
  // Shown once there's something behind the buttons.
  document.body.classList.remove('chat-off');
  $('bar').hidden = false; $('people').hidden = false;
  if (W.args.person || W.args.address) openPerson(W.args);
  else go({ kind: 'none' }, true);
  renderStatus();
}

$('add').onclick = () => go({ kind: 'add' });
$('me').onclick = () => go({ kind: 'me' });
$('back').onclick = () => go({ kind: 'none' });
addEventListener('focus', () => { if (view.kind === 'talk') refresh(); });
addEventListener('online', () => account?.on && renderStatus());
addEventListener('offline', () => account?.on && renderStatus());
addEventListener('message', (ev) => { if (ev.origin === location.origin && ev.data?.wors === 'chat-open' && account?.on) load().then(() => openPerson({ person: ev.data.person })); });
W.on((m) => {
  if (m.type !== 'fs-change' || m.machine !== W.machine) return;
  if (m.path === npm.WORLD) { packagesChanged = true; refresh(); }
  if ([m.path, m.to].some((p) => p && (p === CHAT || p.startsWith(`${CHAT}/`) || p.startsWith(`${CONFIG}/`)) && !p.startsWith(`${CHAT}/.state/`))) refresh();
});

if (W.machine !== 'main') {
  $('talk').replaceChildren(h('p', { class: 'chat-empty' }, '501 Not Implemented: Chat works in your main WOrS, not inside another one.'));
} else {
  try {
    // Listed from the top, so a machine without Chat doesn't log a 404.
    const has = (await fs.list('/home/user')).some((e) => e.name === '.config') && (await fs.list('/home/user/.config')).some((e) => e.name === 'chat');
    account = has ? await store.account(NAME) : null;
    const { error, ...chosen } = await finishSetup();
    if (account?.on) { await openApp(); if (error) say(error); } else await showSetup({ error, ...chosen });
    started = true; packagesChanged = false;
    refresh();
  } catch (e) { $('talk').replaceChildren(h('p', { class: 'chat-empty chat-error' }, `${e.status || 500} ${e.statusText || ''}: ${e.message}`)); }
}
