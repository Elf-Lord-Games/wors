/*
 * The chat service: it sends what's in ~/Chat/.outbox and saves what arrives.
 *
 * It runs in the desktop, started by os/wm.js once Chat is turned on. The
 * kernel can't do this, because browsers stop a service worker that's idle.
 * The Chat window can't, because closing it would stop your messages. With two
 * WOrS tabs open, a Web Lock makes sure only one of them does the work.
 *
 * How messages travel is up to the backends (os/chat/backends.js), and what
 * the files look like is up to the store (os/chat/store.js).
 */

import { chatStore, cleanText, oneLine, problem, statusText, CHAT, OUTBOX, PEOPLE, STATUS, accountFile, stateFile, MAX_REQUESTS, MAX_REQUEST_MESSAGES } from './chat/store.js';

export { chatBackends } from './chat/backends.js';

const NPM_WORLD = '/var/lib/npm/world.json'; // written last, when an install is finished
const browserTurn = (signal, fn) => navigator.locks.request('wors-chat', { signal }, fn).catch((e) => { if (e.name !== 'AbortError') throw e; });

/**
 * Makes the service. `notify({title, body, person, kind})` shows a
 * notification, `isLocked()` says if the screen is locked, and `isWatching(person)`
 * if their conversation is in front of the user already. `backends` is
 * {name: the backend, or a function that gets it}: one that has to be installed
 * can be missing, and the rest still work.
 */
export function createChat({ fs, backends, WebSocket, fetch, notify = () => {}, isLocked = () => false, isWatching = () => false, lock, turn = browserTurn, retryMs = 8000, log = () => {} }) {
  const store = chatStore(fs, { lock });
  const wakers = new Set();
  let run = null; // {stop, done, accounts}
  let status = null, statusTimer = null;
  let tries = new Map(); // outbox id -> {n, due, retry}
  let left = new Map(); // backend and key -> whose messages were left on the server, for want of room

  /* ---------------------------------------------------------- status */

  function setStatus(patch) {
    status = { ...status, ...patch };
    statusTimer ||= setTimeout(writeStatus, 150);
  }
  async function writeStatus() {
    clearTimeout(statusTimer); statusTimer = null;
    try { await store.writeJson(STATUS, status); } catch (e) { log(e); }
  }

  /* ------------------------------------------------------- receiving */

  /** Answers false if the message should be left where it is for now. Otherwise it has been saved, or isn't wanted. */
  async function received(name, backend, ev) {
    let news = null;
    const kept = await store.updatePeople(async (people) => {
      let p = people.find((x) => x.backend === name && x.key === ev.from);
      if (p?.state === 'blocked') return true;
      if (!p) {
        const accepts = backend.describe(run?.accounts[name], { people: [ev.from] }).accepts;
        if (accepts && people.filter((x) => x.state === 'request').length >= MAX_REQUESTS) return false;
        p = { id: store.freeId(people, ev.short, name), name: oneLine(ev.short), backend: name, key: ev.from, address: ev.address, state: accepts ? 'request' : 'accepted', checked: false, unread: 0, ...(accepts ? { waiting: 0 } : {}) };
        people.push(p);
        news = p;
      }
      if (p.state === 'request' && p.waiting >= MAX_REQUEST_MESSAGES) return false;
      const text = cleanText(ev.text);
      if (!(await store.append(p, { id: ev.id, at: ev.at, received: new Date().toISOString(), from: 'them', text, encrypted: !!ev.encrypted }))) return true;
      if (p.state === 'request') p.waiting++;
      p.unread = (p.unread || 0) + 1;
      p.last = { at: ev.at, from: 'them', text: oneLine(text) };
      if (p.state === 'accepted') news = p;
      return true;
    });
    if (news) tell(news);
    if (!kept) left.set(`${name}/${ev.from}`, { name, key: ev.from });
    return kept;
  }

  /** You accepted someone, or answered a stranger. If that made room for what was left on the server, read it again. */
  async function makeRoom() {
    if (!left.size) return;
    const people = await store.people();
    const full = people.filter((p) => p.state === 'request').length >= MAX_REQUESTS;
    const fits = ({ name, key }) => { const p = people.find((x) => x.backend === name && x.key === key); return p ? p.state !== 'request' : !full; };
    if ([...left.values()].some(fits)) { left = new Map(); await refresh(true); }
  }

  function tell(person) {
    if (person.state === 'request') { notify({ title: 'Chat', body: 'Someone new wants to chat.', person, kind: 'request' }); return; }
    if (isWatching(person)) return;
    notify({ title: person.name, body: isLocked() ? 'Sent you a message.' : person.last.text, person, kind: 'message' });
  }

  async function onEvent(name, backend, ev) {
    switch (ev.type) {
      case 'message': return received(name, backend, ev);
      case 'state': {
        const p = (await store.people()).find((x) => x.backend === name && x.key === ev.to);
        return p ? store.amend(p, ev.ref, { state: ev.state, status: ev.status, statusText: statusText(ev.status) }) : false;
      }
      case 'connection': {
        const was = status?.backends?.[name]?.connected || 0;
        setStatus({ backends: { ...status?.backends, [name]: { connected: ev.connected, total: ev.total, servers: ev.servers } } });
        if (ev.connected && !was) { tries = new Map(); pump(); }
        return true;
      }
      case 'refused':
        setStatus({ refused: (status?.refused || 0) + 1, last: { method: 'RECEIVE', url: name, status: ev.status, statusText: statusText(ev.status), detail: oneLine(ev.detail) } });
        return true;
      default: return true;
    }
  }

  /* --------------------------------------------------------- sending */

  async function deliver(item, current) {
    let person, backend, account, result;
    try {
      person = await store.find(item.to);
      backend = current.backends[person.backend];
      account = current.accounts[person.backend];
      if (person.state !== 'accepted') throw problem(403, `${person.name} is blocked`);
      if (!account) throw problem(503, `${person.backend} is turned off`);
      // Not the message's fault, so it waits until the backend is back.
      if (!backend) { const why = current.missing[person.backend] || problem(503, 'Chat is starting'); throw Object.assign(problem(why.status, why.message), { wait: true }); }
      if (!item.at || Number.isNaN(Date.parse(item.at))) { item.at = new Date().toISOString(); await store.saveOutbox(item); }
      const text = cleanText(item.text);
      if (!text.trim()) throw problem(400, 'there is nothing in it');
      if (!backend.measure(text).fits) throw problem(413, 'it is too long to send as one message');
      if (!backend.retrySafe) {
        // If WOrS stopped halfway through, nobody knows whether it went. Only the sender may decide to repeat it.
        if (item.state === 'sending') result = { state: 'unknown', status: 504, detail: 'WOrS stopped while it was being sent' };
        else await store.saveOutbox({ ...item, state: 'sending' });
      }
      result ||= await backend.send(account, { id: item.id, to: person.address, text, at: item.at }, current.io[person.backend]);
      if (!['waiting', 'failed', 'unknown'].includes(result.state)) {
        await store.updatePeople(async (people) => {
          const p = people.find((x) => x.id === person.id && x.backend === person.backend);
          if (!p) return;
          const { encrypted } = backend.describe(account, { people: [p.key] });
          await store.append(p, { id: item.id, at: item.at, from: 'me', text, encrypted, state: result.state, status: result.status, statusText: statusText(result.status), detail: result.detail, ref: result.ref });
          p.last = { at: item.at, from: 'me', text: oneLine(text) };
        });
        await store.unqueue(item.id);
        tries.delete(item.id);
        return true;
      }
    } catch (e) {
      if (current.signal.aborted) return false;
      result = { state: e.status && e.status < 500 && !e.wait ? 'failed' : 'waiting', status: e.status || 500, detail: e.message };
    }
    if (current.signal.aborted) { if (item.state !== 'sending' && backend && !backend.retrySafe) await store.saveOutbox({ ...item, state: result.state === 'waiting' ? 'waiting' : 'unknown' }); return false; }
    const next = { ...item, state: result.state, status: result.status, statusText: statusText(result.status), detail: result.detail && oneLine(result.detail, 200) };
    delete next.retry;
    if (result.state === 'waiting') {
      const n = (tries.get(item.id)?.n || 0) + 1;
      const due = Date.now() + Math.min(retryMs * 2 ** (n - 1), 300000);
      next.retry = new Date(due).toISOString();
      tries.set(item.id, { n, due, retry: next.retry });
    }
    await store.saveOutbox(next);
    return false;
  }

  let pumping = false, again = false, pumpTimer = null;
  /** Sends everything that's due. One person's messages go in order; different people don't wait for each other. */
  async function pump() {
    if (pumping) { again = true; return; }
    pumping = true;
    try {
      do {
        again = false;
        const current = run;
        if (!current?.io) return;
        let soonest = Infinity;
        const lines = new Map();
        for (const item of await store.outbox()) lines.set(item.to, [...(lines.get(item.to) || []), item]);
        await Promise.all([...lines.values()].map(async (items) => {
          for (const item of items) {
            if (current.signal.aborted) return;
            if (item.state === 'failed' || item.state === 'unknown') continue;
            const t = tries.get(item.id);
            if (!(t && t.retry === item.retry && t.due > Date.now())) await deliver(item, current);
            const left = tries.get(item.id);
            if (left) { soonest = Math.min(soonest, left.due); return; }
          }
        }));
        clearTimeout(pumpTimer);
        if (soonest < Infinity && !current.signal.aborted) pumpTimer = setTimeout(pump, Math.max(50, soonest - Date.now()));
      } while (again);
    } catch (e) { log(e); } finally { pumping = false; }
  }

  /* ------------------------------------------------- starting, stopping */

  async function readAccounts() {
    const accounts = {};
    for (const name of Object.keys(backends)) {
      const a = await store.account(name);
      if (a && a.on) accounts[name] = a;
    }
    return accounts;
  }

  function begin(accounts) {
    const controller = new AbortController();
    const { signal } = controller;
    const mine = { accounts, signal, io: null, backends: {}, missing: {}, stop: () => controller.abort() };
    mine.done = turn(signal, async () => {
      if (signal.aborted) return;
      status = { on: true, since: new Date().toISOString(), refused: 0, backends: {} };
      tries = new Map(); left = new Map();
      await Promise.all(Object.keys(accounts).map(async (name) => {
        try { mine.backends[name] = typeof backends[name] === 'function' ? await backends[name]() : backends[name]; } catch (e) {
          if (!e.status) log(e);
          const { status: code = 500, message } = e;
          mine.missing[name] = { status: code, message };
          setStatus({ backends: { ...status.backends, [name]: { connected: 0, total: 0, servers: [], problem: { status: code, statusText: statusText(code), detail: message } } } });
        }
      }));
      if (signal.aborted) return;
      mine.io = {};
      const jobs = Object.entries(accounts).filter(([name]) => mine.backends[name]).map(([name, account]) => {
        const backend = mine.backends[name];
        const io = mine.io[name] = {
          fetch, WebSocket, signal,
          state: { get: () => store.readJson(stateFile(name), null).catch(() => null), set: (s) => store.writeJson(stateFile(name), s) },
          on: (ev) => onEvent(name, backend, ev),
          onWake: (fn) => { wakers.add(fn); return () => wakers.delete(fn); },
          trace: (r) => setStatus({ last: r }),
        };
        return backend.receive(account, io).catch((e) => { if (!signal.aborted) { log(e); setStatus({ last: { method: 'RECEIVE', url: name, status: e.status || 500, statusText: statusText(e.status || 500), detail: e.message } }); } });
      });
      await writeStatus();
      pump();
      await new Promise((resolve) => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve); });
      await Promise.all(jobs);
      clearTimeout(pumpTimer);
      status = { on: false, backends: {} };
      await writeStatus();
    }).catch(log);
    return mine;
  }

  // Changes to the account files come in bursts; they're taken one at a time.
  let changing = Promise.resolve();
  const refresh = (again = false) => {
    changing = changing.then(async () => {
      let accounts;
      try { accounts = await readAccounts(); } catch (e) { log(e); return; }
      const on = Object.keys(accounts).length > 0;
      if (run && !again && JSON.stringify(run.accounts) === JSON.stringify(accounts)) return;
      if (run) { run.stop(); await run.done; run = null; }
      if (on) run = begin(accounts);
    });
    return changing;
  };

  return {
    store,
    start: () => refresh(),
    async stop() { await changing; if (run) { run.stop(); await run.done; run = null; } },
    /** A file changed: is it one of ours? */
    changed(...paths) {
      if (paths.some((p) => Object.keys(backends).some((name) => p === accountFile(name)))) refresh();
      // npm installed or removed something. Was it what we're missing?
      else if (paths.includes(NPM_WORLD) && run && Object.keys(run.missing).length) refresh(true);
      if (paths.includes(PEOPLE)) makeRoom().catch(log);
      if (paths.some((p) => p === CHAT || p === OUTBOX || p?.startsWith(`${OUTBOX}/`) || p === PEOPLE)) pump();
    },
    /** The network is back, or the computer woke up: don't wait for the next try. */
    wake() {
      if (run && Object.keys(run.missing).length) refresh(true);
      tries = new Map(); for (const fn of [...wakers]) fn();
      pump();
    },
  };
}
