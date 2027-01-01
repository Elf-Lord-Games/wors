/*
 * Chat's files, and the rules for them. The Chat app, the Terminal's `chat`
 * and the desktop's chat service (os/chat.js) all come through here, so there
 * is one idea of what a conversation is. Nothing here uses the network.
 *
 *   ~/Chat/<backend>/<person>/<day>.jsonl   what was said, one JSON object a line
 *   ~/Chat/.outbox/<id>.json                waiting to be sent: write one to send
 *   ~/Chat/.status.json                     what the service is doing right now
 *   ~/.config/chat/<backend>.json           your account: keys and servers
 *   ~/.config/chat/people.json              who you know, and who may write to you
 */

export const CHAT = '/home/user/Chat';
export const OUTBOX = `${CHAT}/.outbox`;
export const STATUS = `${CHAT}/.status.json`;
export const CONFIG = '/home/user/.config/chat';
export const PEOPLE = `${CONFIG}/people.json`;
export const accountFile = (backend) => `${CONFIG}/${backend}.json`;
export const stateFile = (backend) => `${CHAT}/.state/${backend}.json`;

/** Strangers who can wait for an answer at once, and what each may say while waiting. */
export const MAX_REQUESTS = 20;
export const MAX_REQUEST_MESSAGES = 20;

const TEXTS = {
  0: 'Connecting', 101: 'Switching Protocols', 200: 'OK', 201: 'Created', 202: 'Accepted', 300: 'Multiple Choices', 400: 'Bad Request', 401: 'Unauthorized',
  403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 413: 'Content Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Content', 424: 'Failed Dependency', 426: 'Upgrade Required', 428: 'Precondition Required', 429: 'Too Many Requests',
  500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 507: 'Insufficient Storage',
};
export const statusText = (status) => TEXTS[status] || 'Unknown';
export const problem = (status, message) => Object.assign(new Error(message), { status, statusText: statusText(status) });

/**
 * Text from outside, made safe to keep and show as text. Control characters
 * could drive a terminal, and bidirectional overrides can make a line read as
 * something it isn't. Line breaks and tabs stay.
 */
export function cleanText(text) {
  return String(text).replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
}
/** The same, on one line and not endless: for names, notifications and lists. */
export function oneLine(text, max = 80) {
  const s = [...cleanText(text).replace(/\s+/g, ' ').trim()];
  return s.length > max ? `${s.slice(0, max - 1).join('')}…` : s.join('');
}

/** Splits text into {text} and {text, url} parts. Only http and https are links. */
export function linkParts(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const raw = m[0].replace(/[.,;:!?)\]}]+$/, '');
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: raw, url: url.href });
    at = m.index + raw.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export function slug(name) {
  const s = String(name);
  return (s.normalize ? s.normalize('NFKD') : s).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'someone';
}
const two = (n) => String(n).padStart(2, '0');
/** The local day a moment belongs to: 2026-12-16. */
export const dayOf = (at) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const newId = () => `${Date.now()}-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

/** One writer at a time, across every window and tab. */
const browserLock = (fn) => navigator.locks.request('wors-chat-files', fn);

export function chatStore(fs, { lock = browserLock } = {}) {
  const missing = (e) => e.status === 404;
  // A missing file is empty. A broken one is an error: never write over it as if it had been empty.
  const readJson = async (path, otherwise) => {
    let text;
    try { text = await fs.read(path); } catch (e) { if (missing(e)) return otherwise; throw e; }
    try { return JSON.parse(text); } catch { throw problem(500, `${path} isn't valid JSON. Fix it or move it away.`); }
  };
  const writeJson = (path, value) => fs.write(path, `${JSON.stringify(value, null, 2)}\n`, { parents: true });
  const list = async (path) => { try { return await fs.list(path); } catch (e) { if (missing(e)) return []; throw e; } };
  const readDay = async (path) => { try { return await fs.read(path); } catch (e) { if (missing(e)) return ''; throw e; } };
  const folder = (person) => `${CHAT}/${person.backend}/${person.id}`;
  const days = async (person) => (await list(folder(person))).map((e) => e.name).filter((n) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(n)).sort().reverse();
  const parse = (text) => text.split('\n').flatMap((line) => { try { const m = JSON.parse(line); return m && typeof m === 'object' ? [m] : []; } catch { return []; } });
  const join = (messages) => messages.map((m) => `${JSON.stringify(m)}\n`).join('');
  const same = (a) => (b) => a.id === b.id && a.backend === b.backend;

  const store = {
    readJson, writeJson, folder, lock,

    people: () => readJson(PEOPLE, []),
    account: (backend) => readJson(accountFile(backend), null),
    saveAccount: (backend, account) => fs.write(accountFile(backend), `${JSON.stringify(account, null, 2)}\n`, { parents: true, secret: true }), // its private key
    status: () => readJson(STATUS, null).catch(() => null),

    /** Changes people.json. `fn` gets the list and may change it; what it returns is the answer. */
    updatePeople: (fn) => lock(async () => {
      const people = await store.people();
      const before = JSON.stringify(people);
      const answer = await fn(people);
      if (JSON.stringify(people) !== before) await writeJson(PEOPLE, people);
      return answer;
    }),

    /** An id no one else on this backend has, so each person gets their own folder. */
    freeId(people, name, backend) {
      const base = slug(name);
      let id = base;
      for (let i = 2; people.some((p) => p.id === id && p.backend === backend); i++) id = `${base}-${i}`;
      return id;
    },

    /** Adds someone by address, or accepts them if they were already waiting. `parsed` is the backend's parse(address). */
    async add(backend, parsed, name) {
      const mine = (p) => p.backend === backend && p.key === parsed.key;
      const known = (await store.people()).find(mine);
      if (known && known.state === 'request') return store.accept(known, name, parsed.address);
      return store.updatePeople((people) => {
        const there = people.find(mine);
        if (there) throw problem(409, there.state === 'blocked' ? `You blocked this address, as ${there.name}. Unblock it first.` : `You already have this address, as ${there.name}.`);
        const clean = oneLine(name || '') || parsed.short;
        const person = { id: store.freeId(people, clean, backend), name: clean, backend, key: parsed.key, address: parsed.address, state: 'accepted', checked: false, unread: 0 };
        people.push(person);
        return person;
      });
    },

    /** Lets a stranger in under the name you give them. Their folder is renamed to match. */
    accept: (person, name, address) => store.updatePeople(async (people) => {
      const p = people.find(same(person));
      if (!p) throw problem(404, 'They are no longer waiting.');
      const clean = oneLine(name || '') || p.name;
      const id = store.freeId(people.filter((x) => x !== p), clean, p.backend);
      if (id !== p.id) {
        try { await fs.move(folder(p), folder({ ...p, id })); } catch (e) { if (!missing(e)) throw e; }
      }
      Object.assign(p, { id, name: clean, state: 'accepted' }, address ? { address } : {});
      delete p.waiting;
      return p;
    }),

    /**
     * Forgets someone, what was said, and what hadn't gone yet: left in the outbox, it would go
     * to the next person given that name. If they write again they are a stranger again.
     */
    forget: (person) => store.updatePeople(async (people) => {
      const i = people.findIndex(same(person));
      if (i < 0) return;
      for (const item of await store.outbox()) if (await store.find(item.to).then(same(person), () => false)) await store.unqueue(item.id);
      try { await fs.rm(folder(person), { recursive: true }); } catch (e) { if (!missing(e)) throw e; }
      people.splice(i, 1);
    }),

    update: (person, patch) => store.updatePeople((people) => {
      const p = people.find(same(person));
      if (p) Object.assign(p, patch);
      return p;
    }),

    /** The last `count` messages, oldest first. */
    async messages(person, count = 200) {
      let out = [];
      for (const day of await days(person)) {
        out = [...parse(await readDay(`${folder(person)}/${day}`)), ...out];
        if (out.length >= count) break;
      }
      // Two servers can hand over messages out of order, so they are put in order here.
      return out.map((m, i) => [m, i]).sort(([a, i], [b, j]) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || i - j).map(([m]) => m).slice(-count);
    },

    /** Writes a message to its day. Answers false if that day already has it. Call this holding the lock. */
    async append(person, message) {
      const path = `${folder(person)}/${dayOf(message.at)}.jsonl`;
      const text = await readDay(path);
      if (parse(text).some((m) => m.id === message.id)) return false;
      await fs.write(path, (text && !text.endsWith('\n') ? `${text}\n` : text) + join([message]), { parents: true });
      return true;
    },

    /** Changes a message already written, found by the backend's `ref`: a delivery report, say. */
    amend: (person, ref, patch) => lock(async () => {
      for (const day of (await days(person)).slice(0, 14)) {
        const path = `${folder(person)}/${day}`;
        const messages = parse(await readDay(path));
        const m = messages.find((x) => x.ref === ref);
        if (!m) continue;
        Object.assign(m, patch);
        await fs.write(path, join(messages));
        return true;
      }
      return false;
    }),

    /** Someone by name, id or address; `nostr/ada` picks one backend's. 404 if nobody, 300 if more than one. */
    async find(name) {
      const said = String(name).trim();
      const want = said.toLowerCase();
      const hits = (await store.people()).filter((p) => p.state !== 'request' && (`${p.backend}/${p.id}` === want || p.id === want || p.name.toLowerCase() === want || p.address === said));
      if (!hits.length) throw problem(404, `Nobody called "${oneLine(said)}" in Chat.`);
      if (hits.length > 1) throw problem(300, `More than one fits: ${hits.map((p) => `${p.backend}/${p.id}`).join(', ')}. Say which.`);
      return hits[0];
    },

    /** Queues a message. The service sends it, now or as soon as it can. */
    async queue(person, text) {
      const clean = cleanText(text).trimEnd();
      if (!clean.trim()) throw problem(400, 'There is nothing to send.');
      if (person.state !== 'accepted') throw problem(403, person.state === 'blocked' ? `You blocked ${person.name}.` : `Accept ${person.name} first.`);
      const item = { to: `${person.backend}/${person.id}`, text: clean, at: new Date().toISOString(), state: 'waiting' };
      const id = newId();
      await writeJson(`${OUTBOX}/${id}.json`, item);
      return { id, ...item };
    },

    /** What's waiting, oldest first. A file that can't be read is listed as failed rather than skipped. */
    async outbox() {
      const out = [];
      for (const e of (await list(OUTBOX)).filter((x) => x.type === 'file' && x.name.endsWith('.json')).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        let item;
        try { item = await readJson(`${OUTBOX}/${e.name}`, null); } catch { item = { state: 'failed', status: 400 }; }
        if (item && typeof item === 'object') out.push({ ...item, text: String(item.text ?? ''), to: String(item.to ?? ''), id: e.name.slice(0, -5) });
      }
      return out;
    },
    /** Only if it's still there: you may have taken the message back while it was being tried. */
    async saveOutbox({ id, ...item }) {
      const path = `${OUTBOX}/${id}.json`;
      if (await fs.exists(path)) await writeJson(path, item);
    },
    async unqueue(id) { try { await fs.rm(`${OUTBOX}/${id}.json`); } catch (e) { if (!missing(e)) throw e; } },
    async retry(id) {
      const item = (await store.outbox()).find((x) => x.id === id);
      if (item) await store.saveOutbox({ id, to: item.to, text: item.text, at: item.at, state: 'waiting' });
    },
  };
  return store;
}
