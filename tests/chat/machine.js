// A WOrS machine as far as chat can tell: a filesystem that announces changes,
// and the real chat service running on it.
import { createChat } from '../../os/chat.js';

const gone = (p) => Object.assign(new Error(`404: ${p}`), { status: 404, statusText: 'Not Found' });

export function memoryFs() {
  const files = new Map();
  const watchers = new Set();
  const told = (...paths) => setTimeout(() => watchers.forEach((fn) => fn(...paths)), 0);
  const under = (p) => [...files.keys()].filter((f) => f === p || f.startsWith(`${p}/`));
  const fs = {
    files, full: false,
    watch: (fn) => { watchers.add(fn); return () => watchers.delete(fn); },
    async read(p) { if (!files.has(p)) throw gone(p); return files.get(p); },
    async write(p, text) { if (fs.full) throw Object.assign(new Error('the disk is full'), { status: 507 }); files.set(p, String(text)); told(p); },
    async exists(p) { return files.has(p); },
    async list(p) {
      if (p === '/') p = '';
      const names = new Map();
      for (const f of under(p)) { const [name, ...rest] = f.slice(p.length + 1).split('/'); names.set(name, rest.length ? 'dir' : 'file'); }
      if (!names.size) throw gone(p);
      return [...names].map(([name, type]) => ({ name, type }));
    },
    async rm(p) { const all = under(p); if (!all.length) throw gone(p); all.forEach((f) => files.delete(f)); told(p); },
    async move(from, to) { const all = under(from); if (!all.length) throw gone(from); for (const f of all) { files.set(to + f.slice(from.length), files.get(f)); files.delete(f); } told(from, to); },
  };
  return fs;
}

/** Everything a test started, so a failed one can't keep the next waiting. */
const running = new Set();
export const cleanUp = async () => { for (const stop of [...running]) { running.delete(stop); await stop(); } };
export const onCleanUp = (stop) => running.add(stop);

export function mutex() { let line = Promise.resolve(); return (fn) => { const p = line.then(fn); line = p.catch(() => {}); return p; }; }

export async function until(check, what = 'it', ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** One person's WOrS. `boot()` starts the service and `quit()` stops it, as closing WOrS would. */
export function machine(backends, { fs = memoryFs(), ...options } = {}) {
  const lock = mutex(), turn = mutex();
  const m = { fs, notes: [], sockets: [], errors: [] };
  class CountedSocket extends WebSocket { constructor(url) { super(url); m.sockets.push(url); } }
  const make = () => createChat({
    fs, backends, WebSocket: CountedSocket, fetch: () => { throw new Error('no fetch in tests'); }, lock, turn: (signal, fn) => turn(fn),
    notify: (n) => m.notes.push(n), retryMs: 100, log: (e) => m.errors.push(e), ...options,
  });
  m.chat = make();
  m.store = m.chat.store;
  let off = null;
  m.boot = async () => { off?.(); m.chat = make(); off = fs.watch((...p) => m.chat.changed(...p)); await m.chat.start(); };
  m.quit = async () => { off?.(); off = null; await m.chat.stop(); };
  m.turnOn = async (name, answers) => { m.account = { on: true, ...backends[name].setUp(answers) }; await m.store.saveAccount(name, m.account); m.address = backends[name].address(m.account); };
  m.texts = async (who) => { const p = (await m.store.people()).find((x) => x.id === who); return p ? (await m.store.messages(p)).map((x) => x.text) : []; };
  m.add = (name, address, as) => m.store.add(name, backends[name].parse(address), as);
  onCleanUp(() => m.quit());
  return m;
}
