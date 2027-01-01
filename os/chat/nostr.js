/*
 * The Nostr backend: private messages over public relays.
 *
 * NIP-17 messages, encrypted with NIP-44 and wrapped as NIP-59 says: the text
 * is in a "rumor", sealed by your key, inside a "gift wrap" signed by a key
 * used once. A relay sees who a wrap is for, when it arrived and how big it is,
 * but not who it's from or what it says. The encryption and signatures come
 * from nostr-tools, which os/chat/backends.js installs from npm and hands to
 * this file's default export; the wrapping is here, because which checks are made on the
 * way in is the part that matters.
 */

import { problem, statusText } from './store.js';

// nostr-tools, once it's here.
let generateSecretKey, getPublicKey, finalizeEvent, verifyEvent, getEventHash, nip44, nip19, bytesToHex, hexToBytes;

const SEAL = 13, MESSAGE = 14, FILE = 15, WRAP = 1059, RELAY_LIST = 10050, AUTH = 22242;
const DAY = 86400;
const LOOK_BACK = 3 * DAY; // wraps are dated up to two days early on purpose
const MAX_BYTES = 10000; // encrypted twice, this still fits the 64 KB most relays allow
const MAX_THEIR_RELAYS = 4;
const MAX_PAGES = 20;
const ANSWER_MS = 10000;
const IDLE_MS = 20000;

const seconds = () => Math.floor(Date.now() / 1000);
const random = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
/** A time in the last two days, so the date on the envelope says little. */
const blurred = () => seconds() - random(2 * DAY);
const isHex = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

/* ----------------------------------------------------------- addresses */

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;
/** A relay's address in one spelling, or null. Plain ws: only works for a relay on this computer. */
export function relayUrl(text) {
  const s = String(text).trim();
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `wss://${s}`); } catch { return null; }
  if (u.username || u.password || !u.hostname) return null;
  if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && LOOPBACK.test(u.hostname))) return null;
  u.hash = '';
  return u.href.replace(/\/$/, '');
}

/**
 * Relays someone else chose. Their address or relay list shouldn't be able to
 * make WOrS knock on doors inside this computer or this network, so only
 * public names count. The relays you picked yourself are always fine.
 */
export function theirRelays(list, mine = []) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const url = relayUrl(raw);
    if (!url || out.includes(url)) continue;
    const { hostname: host, protocol } = new URL(url);
    const isPublic = protocol === 'wss:' && host.includes('.') && !/^[\d.]+$/.test(host) && !host.startsWith('[') && !/\.(local|localhost|internal|lan|home|arpa|test)\.?$/.test(host);
    if (mine.includes(url) || isPublic) out.push(url);
    if (out.length === MAX_THEIR_RELAYS) break;
  }
  return out;
}

function decode(address) {
  const bare = String(address).trim().replace(/^(web\+)?nostr:/i, '');
  if (/^nsec1/i.test(bare)) throw problem(400, "That's a secret key, not an address. Never share it. An address starts with nprofile1 or npub1.");
  let d;
  try { d = nip19.decode(bare.toLowerCase()); } catch { throw problem(400, "That isn't a Nostr address. One starts with nostr:nprofile1 or npub1."); }
  if (d.type === 'npub') return { key: d.data, relays: [] };
  if (d.type === 'nprofile') return { key: d.data.pubkey, relays: d.data.relays || [] };
  throw problem(400, "That's a Nostr address, but not a person's.");
}
const addressOf = (key, relays = []) => `nostr:${nip19.nprofileEncode({ pubkey: key, relays })}`;
const short = (key) => { const n = nip19.npubEncode(key); return `${n.slice(0, 10)}…${n.slice(-4)}`; };

/* ---------------------------------------------------------- encryption */

const lock = (text, secret, key) => nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(secret, key));
const unlock = (text, secret, key) => nip44.v2.decrypt(text, nip44.v2.utils.getConversationKey(secret, key));

/**
 * The signed envelope for one message to one person, and the id of what's
 * inside. The `id` tag makes two identical messages sent in the same second
 * two messages; without it they'd have the same id, and one would be dropped.
 * Nostr's own dates are in whole seconds, so `ms` carries the rest: without it
 * a quick answer can sort above its question.
 */
export function wrap(secret, to, { id, text, at }) {
  const rumor = { kind: MESSAGE, pubkey: getPublicKey(secret), created_at: Math.floor(Date.parse(at) / 1000), tags: [['p', to], ['id', String(id)], ['ms', String(Date.parse(at) % 1000)]], content: text };
  rumor.id = getEventHash(rumor);
  const seal = finalizeEvent({ kind: SEAL, created_at: blurred(), tags: [], content: lock(JSON.stringify(rumor), secret, to) }, secret);
  const once = generateSecretKey();
  return { ref: rumor.id, event: finalizeEvent({ kind: WRAP, created_at: blurred(), tags: [['p', to]], content: lock(JSON.stringify(seal), once, to) }, once) };
}

/** Opens an envelope whose own signature has been checked. Throws if anything inside doesn't add up. */
export function unwrap(secret, event) {
  const me = getPublicKey(secret);
  const seal = JSON.parse(unlock(event.content, secret, event.pubkey));
  if (seal.kind !== SEAL || !verifyEvent(seal)) throw problem(400, "the seal isn't signed by who it says");
  const rumor = JSON.parse(unlock(seal.content, secret, seal.pubkey));
  // The rumor has no signature of its own. Without this check anyone could write as anyone.
  if (rumor.pubkey !== seal.pubkey) throw problem(403, 'it claims to be from someone else');
  if (typeof rumor.content !== 'string' || !Number.isInteger(rumor.created_at) || rumor.created_at < 0 || !Array.isArray(rumor.tags)) throw problem(400, 'it is malformed');
  const id = getEventHash(rumor);
  if (rumor.id && rumor.id !== id) throw problem(400, 'its id is wrong');
  const others = rumor.tags.filter((t) => Array.isArray(t) && t[0] === 'p' && t[1] !== me && t[1] !== rumor.pubkey);
  const ms = /^\d{1,3}$/.exec(rumor.tags.find((t) => Array.isArray(t) && t[0] === 'ms')?.[1])?.[0] ?? 999;
  return { id, kind: rumor.kind, from: rumor.pubkey, text: rumor.content, created: rumor.created_at * 1000 + Number(ms), mine: rumor.pubkey === me, group: others.length > 0 };
}

/* -------------------------------------------------------------- relays */

/** What a relay's machine-readable refusal means in HTTP. */
export function refusal(message) {
  const word = /^([a-z-]+):/.exec(String(message))?.[1];
  return { pow: 428, blocked: 403, mute: 403, restricted: 403, 'rate-limited': 429, invalid: 400, 'auth-required': 401 }[word] || 502;
}

/** One connection to one relay. It doesn't reconnect: whoever holds it decides that. */
class Relay {
  constructor(url, io, secret) {
    this.url = url; this.io = io; this.secret = secret;
    this.subs = new Map(); // id -> {event, done, ended, live}
    this.offers = new Map(); // event id -> answer
    this.challenge = null; this.authed = null; this.closed = false; this.count = 0;
    this.gone = new Promise((resolve) => { this.leave = resolve; });
    this.opened = new Promise((resolve, reject) => {
      this.fail = (status, why) => { clearTimeout(this.timer); reject(problem(status, why)); this.lost(); };
      this.timer = setTimeout(() => { this.fail(504, "it didn't answer"); this.shut(); }, ANSWER_MS);
      try { this.socket = new io.WebSocket(url); } catch (e) { this.fail(400, e.message); return; }
      this.socket.onopen = () => { clearTimeout(this.timer); resolve(this); };
      this.socket.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this.hear(m); };
      this.socket.onerror = () => this.fail(503, "it couldn't be reached");
      this.socket.onclose = () => this.fail(503, 'it closed the connection');
    });
    this.opened.catch(() => {});
  }

  lost() {
    if (this.closed) return;
    this.closed = true;
    for (const answer of [...this.offers.values()]) answer({ ok: false, status: 503, message: 'the connection closed' });
    for (const s of [...this.subs.values()]) s.done({ ok: false, status: 503 });
    this.subs.clear();
    this.leave();
  }
  shut() { try { this.socket?.close(); } catch { /* it already is */ } }
  close() { this.fail(503, 'closed'); this.shut(); }
  say(...message) { this.socket.send(JSON.stringify(message)); }

  hear(m) {
    if (!Array.isArray(m)) return;
    const [type, id] = m;
    const sub = this.subs.get(id);
    if (type === 'EVENT') sub?.event(m[2]);
    else if (type === 'EOSE') sub?.done({ ok: true });
    else if (type === 'CLOSED' && sub) {
      this.subs.delete(id);
      if (sub.live) sub.ended(); else sub.done({ ok: false, status: refusal(m[2]), message: m[2] });
    } else if (type === 'OK') this.offers.get(id)?.(m[2] ? { ok: true, status: /^duplicate:/.test(m[3]) ? 200 : 201 } : { ok: false, status: refusal(m[3]), message: String(m[3] || 'it said no') });
    else if (type === 'AUTH') { this.challenge = String(id); this.authed = null; this.challenged?.(); }
  }

  /** Proves who is asking, once per challenge. */
  async auth() {
    if (!this.challenge) await new Promise((resolve) => { this.challenged = resolve; setTimeout(resolve, 2000); });
    if (!this.challenge) return false;
    this.authed ||= this.offer(finalizeEvent({ kind: AUTH, created_at: seconds(), tags: [['relay', this.url], ['challenge', this.challenge]], content: '' }, this.secret), 'AUTH');
    return (await this.authed).ok;
  }

  offer(event, verb = 'EVENT') {
    return new Promise((resolve) => {
      const answer = (r) => { clearTimeout(timer); this.offers.delete(event.id); resolve(r); };
      const timer = setTimeout(() => answer({ ok: false, status: 504, message: "it didn't answer" }), ANSWER_MS);
      this.offers.set(event.id, answer);
      try { this.say(verb, event); } catch { answer({ ok: false, status: 503, message: 'the connection closed' }); }
    });
  }

  async publish(event) {
    await this.opened;
    let r = await this.offer(event);
    if (r.status === 401 && await this.auth()) r = await this.offer(event);
    this.io.trace?.({ method: 'EVENT', url: this.url, status: r.status, statusText: statusText(r.status) });
    return r;
  }

  /** Asks a question. Resolves once the stored answers are in; with `live`, new ones keep coming until `ended`. */
  async ask(filter, onEvent, { live = false, ended = () => {} } = {}) {
    await this.opened;
    const once = () => new Promise((resolve) => {
      const id = `c${++this.count}`;
      const sub = { event: onEvent, ended, live: false };
      sub.done = (r) => {
        clearTimeout(timer);
        if (live && r.ok) sub.live = true;
        else if (this.subs.delete(id) && !this.closed) try { this.say('CLOSE', id); } catch { /* closed */ }
        resolve(r);
      };
      const timer = setTimeout(() => sub.done({ ok: false, status: 504 }), ANSWER_MS);
      this.subs.set(id, sub);
      try { this.say('REQ', id, filter); } catch { sub.done({ ok: false, status: 503 }); }
    });
    let r = await once();
    if (r.status === 401 && await this.auth()) r = await once();
    const status = r.ok ? 200 : r.status;
    this.io.trace?.({ method: 'REQ', url: this.url, status, statusText: statusText(status) });
    return r;
  }
}

/* ------------------------------------------------------------- sending */

/**
 * Connections for sending, kept apart from the one that reads your messages.
 * On one connection, a relay could tell that whoever reads your mailbox also
 * wrote this. A relay that wants to know who is asking gets a key made for
 * that connection alone.
 */
const senders = new WeakMap(); // io -> {pool, lists, made}
function sender(io) {
  let s = senders.get(io);
  if (s) return s;
  s = { pool: new Map(), lists: new Map(), made: new Map() };
  senders.set(io, s);
  io.signal.addEventListener('abort', () => { for (const c of s.pool.values()) { clearTimeout(c.timer); c.relay.close(); } s.pool.clear(); });
  return s;
}
function outgoing(url, io) {
  const { pool } = sender(io);
  let c = pool.get(url);
  if (!c || c.relay.closed) { clearTimeout(c?.timer); c = { relay: new Relay(url, io, generateSecretKey()) }; pool.set(url, c); }
  clearTimeout(c.timer);
  c.timer = setTimeout(() => { c.relay.close(); if (pool.get(url) === c) pool.delete(url); }, IDLE_MS);
  return c.relay;
}

/** Where someone says they read messages (their kind 10050 list). Looked up at most once an hour. */
async function inboxOf(key, hints, account, io) {
  const { lists } = sender(io);
  const had = lists.get(key);
  if (had && Date.now() - had.at < 3600000) return had.relays;
  let best = null;
  await Promise.all([...new Set([...hints, ...account.relays])].slice(0, 6).map(async (url) => {
    try {
      await outgoing(url, io).ask({ kinds: [RELAY_LIST], authors: [key], limit: 1 }, (e) => {
        if (e && e.kind === RELAY_LIST && e.pubkey === key && Array.isArray(e.tags) && (!best || e.created_at > best.created_at) && verifyEvent(e)) best = e;
      });
    } catch { /* another relay may know */ }
  }));
  const relays = best ? theirRelays(best.tags.filter((t) => t[0] === 'relay').map((t) => t[1]), account.relays) : [];
  if (relays.length) lists.set(key, { at: Date.now(), relays });
  return relays;
}

/* --------------------------------------------------------- the backend */

/** Looks over what someone typed: {relays, secret?}. Needs no nostr-tools, so it can come before installing it. */
export function check(answers) {
  const relays = [...new Set((answers.relays || []).map((r) => {
    const url = relayUrl(r);
    if (!url) throw problem(400, `"${r}" isn't a relay's address. One looks like wss://relay.example.org`);
    return url;
  }))];
  if (relays.length < 2) throw problem(400, 'Pick at least two relays. Any one of them can lose messages or disappear.');
  if (answers.secret && !isHex(answers.secret)) throw problem(400, "The key in that backup isn't a Nostr key.");
  return { relays, secret: answers.secret };
}

/** The backend, made with nostr-tools. */
export default function nostr(tools) {
  ({ generateSecretKey, getPublicKey, finalizeEvent, verifyEvent, getEventHash, nip44, nip19, utils: { bytesToHex, hexToBytes } } = tools);
  return backend;
}

const backend = {
  name: 'Nostr',
  schemes: ['nostr:'],
  /** Nostr recognises a repeat by its id, so sending the same message again is harmless. */
  retrySafe: true,
  available() { return { ok: true }; },

  /** -> {key, address, short}. The key is what makes two addresses the same person. */
  parse(address) {
    const { key, relays } = decode(address);
    return { key, address: addressOf(key, relays.map(relayUrl).filter(Boolean).slice(0, MAX_THEIR_RELAYS)), short: short(key) };
  },

  /** answers: {relays, secret?: a key from a backup}. Contacts nobody. */
  setUp(answers) {
    const { relays, secret } = check(answers);
    return { secret: secret || bytesToHex(generateSecretKey()), relays, created: new Date().toISOString() };
  },

  address: (account) => addressOf(getPublicKey(hexToBytes(account.secret)), account.relays),

  describe() {
    return { encrypted: true, accepts: true, receipts: false, seenBy: 'Relays can see that a key receives messages, when, and how big they are. On many relays, so can anyone else.' };
  },

  measure(text) {
    const bytes = new TextEncoder().encode(text).length;
    return { fits: bytes > 0 && bytes <= MAX_BYTES, parts: 1 };
  },

  /** The same 24 digits for both people, to compare over the phone. */
  code(account, address) {
    const keys = [getPublicKey(hexToBytes(account.secret)), decode(address).key].sort();
    // A SHA-256 of both keys: nostr-tools exports it only as the id of an event.
    const hash = hexToBytes(getEventHash({ kind: 0, pubkey: keys[0], created_at: 0, tags: [], content: `wors-chat-code-1:${keys[1]}` }));
    const digits = (i) => ((hash[i] * 2 ** 24 + hash[i + 1] * 2 ** 16 + hash[i + 2] * 2 ** 8 + hash[i + 3]) % 10000);
    return [0, 4, 8, 12, 16, 20].map((i) => String(digits(i)).padStart(4, '0')).join(' ');
  },

  async send(account, message, io) {
    const { key, relays: hints } = decode(message.to);
    const known = theirRelays(hints, account.relays);
    const inbox = await inboxOf(key, known, account, io);
    const relays = inbox.length ? inbox : known;
    if (!relays.length) return { state: 'waiting', status: 404, detail: "their address doesn't say which relays they use, and your relays don't know" };
    // An envelope is made once, so trying again offers the same one.
    const { made } = sender(io);
    if (!made.has(message.id)) made.set(message.id, wrap(hexToBytes(account.secret), key, message));
    const { ref, event } = made.get(message.id);
    const answers = await Promise.all(relays.map(async (url) => {
      try { return await outgoing(url, io).publish(event); } catch (e) {
        const status = e.status || 503;
        io.trace?.({ method: 'EVENT', url, status, statusText: statusText(status) });
        return { ok: false, status, message: e.message };
      }
    }));
    const took = answers.filter((a) => a.ok);
    if (took.length) {
      made.delete(message.id);
      return { state: 'sent', status: took.some((a) => a.status === 201) ? 201 : 200, ref, detail: `${took.length} of ${relays.length} relays took it` };
    }
    // Worth another try if any of them might change its mind.
    const soon = answers.find((a) => a.status === 429 || a.status >= 500);
    const { status, message: detail } = soon || answers[0];
    return { state: soon ? 'waiting' : 'failed', status, ref, detail };
  },

  /** Reads your relays until io.signal stops it, telling io.on() about messages, refusals and connections. */
  async receive(account, io) {
    const secret = hexToBytes(account.secret);
    const me = getPublicKey(secret);
    const saved = (await io.state.get()) || {};
    const synced = { ...saved.synced }; // relay -> when it had last been read to the end
    const seen = new Map(Object.entries(saved.seen || {})); // wrap and message ids -> the wrap's date
    const servers = new Map(account.relays.map((url) => [url, { url, status: 0, statusText: statusText(0) }]));
    let unsaved = 0;
    const report = (url, status) => {
      servers.set(url, { url, status, statusText: statusText(status) });
      const all = [...servers.values()];
      io.on({ type: 'connection', connected: all.filter((s) => s.status === 101).length, total: all.length, servers: all });
    };

    let saving = null;
    async function save() {
      clearTimeout(saving); saving = null;
      const oldest = Math.max(0, ...Object.values(synced)) - 30 * DAY;
      for (const [id, at] of seen) if (at < oldest) seen.delete(id);
      try { await io.state.set({ synced, seen: Object.fromEntries(seen) }); } catch { /* at worst we look at some messages twice */ }
    }
    const remember = (id, event) => { seen.set(id, Math.min(event.created_at, seconds())); saving ||= setTimeout(save, 500); };
    const refuse = (status, detail) => io.on({ type: 'refused', status, detail });

    async function take(event) {
      if (!event || event.kind !== WRAP || !isHex(event.id) || seen.has(event.id)) return;
      if (!Array.isArray(event.tags) || !event.tags.some((t) => t[0] === 'p' && t[1] === me)) return;
      // Only after this check is the id really this event's. Remembering it sooner would let a
      // relay hide a message by sending a broken copy of it first.
      if (!verifyEvent(event)) { await refuse(400, 'a relay changed it'); return; }
      let m;
      try { m = unwrap(secret, event); } catch (e) {
        remember(event.id, event);
        await refuse(e.status || 400, e.status ? e.message : "it couldn't be decrypted");
        return;
      }
      if (m.group) await refuse(415, "it's for a group, which Chat can't show yet");
      else if (!m.mine && [MESSAGE, FILE].includes(m.kind) && !seen.has(m.id)) {
        const kept = await io.on({
          type: 'message', id: m.id, from: m.from, address: addressOf(m.from), short: short(m.from), encrypted: true,
          at: new Date(Math.min(m.created, Date.now())).toISOString(),
          text: m.kind === FILE ? "[A file, which Chat can't receive yet]" : m.text,
        });
        if (kept === false) { unsaved++; return; } // not now: leave it on the relay and look again next time
      }
      remember(event.id, event);
      remember(m.id, event);
    }
    // One at a time, so the same message from two relays is one message.
    let line = Promise.resolve();
    const queue = (event) => {
      line = line.then(() => take(event)).catch((e) => { unsaved++; return refuse(507, `it couldn't be saved: ${e.message}`); }).catch(() => {});
      return line;
    };

    const announce = finalizeEvent({ kind: RELAY_LIST, created_at: Math.floor(Date.parse(account.created) / 1000), tags: account.relays.map((r) => ['relay', r]), content: '' }, secret);

    async function listen(url) {
      let wait = 1000;
      while (!io.signal.aborted) {
        const relay = new Relay(url, io, secret);
        const stop = () => relay.close();
        io.signal.addEventListener('abort', stop);
        let status = 503;
        try {
          await relay.opened;
          const began = seconds(), before = unsaved;
          const filter = { kinds: [WRAP], '#p': [me], ...(synced[url] ? { since: synced[url] - LOOK_BACK } : {}) };
          let batch = [], reading = true;
          const live = await relay.ask({ ...filter, limit: 500 }, (e) => { if (reading) batch.push(e); else queue(e); }, { live: true, ended: () => relay.close() });
          reading = false;
          if (!live.ok) throw problem(live.status, "it won't let us read");
          report(url, 101);
          wait = 1000;
          // A relay hands over so many at a time. Keep asking for older ones until there's nothing new.
          for (let n = 0; batch.length && n < MAX_PAGES; n++) {
            const fresh = batch.some((e) => e && !seen.has(e.id));
            const until = Math.min(...batch.map((e) => Number(e?.created_at) || Infinity));
            for (const e of batch.reverse()) queue(e);
            await line;
            if (!fresh || !Number.isFinite(until)) break;
            const older = [], had = new Set(batch.map((e) => e?.id));
            const r = await relay.ask({ ...filter, until, limit: 500 }, (e) => older.push(e));
            if (!r.ok) throw problem(r.status, 'it stopped answering');
            batch = older.filter((e) => e && !had.has(e.id));
          }
          if (unsaved === before) { synced[url] = began; await save(); }
          relay.publish(announce).catch(() => {});
          await relay.gone;
        } catch (e) { status = e.status || status; }
        io.signal.removeEventListener('abort', stop);
        relay.close();
        if (io.signal.aborted) break;
        report(url, status);
        await new Promise((resolve) => {
          let off = () => {};
          const go = () => { clearTimeout(timer); io.signal.removeEventListener('abort', go); off(); resolve(); };
          const timer = setTimeout(go, wait + random(500));
          io.signal.addEventListener('abort', go);
          if (io.onWake) off = io.onWake(go);
        });
        wait = Math.min(wait * 2, 300000);
      }
    }
    await Promise.all(account.relays.map(listen));
    await line;
    if (saving) await save();
  },
};
