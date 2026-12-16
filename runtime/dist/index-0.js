(async () => {
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// os/chat/store.js
function cleanText(text) {
  return String(text).replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
}
function oneLine(text, max = 80) {
  const s = [...cleanText(text).replace(/\s+/g, " ").trim()];
  return s.length > max ? `${s.slice(0, max - 1).join("")}\u2026` : s.join("");
}
function slug(name) {
  const s = String(name);
  return (s.normalize ? s.normalize("NFKD") : s).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "someone";
}
function chatStore(fs2, { lock: lock3 = browserLock } = {}) {
  const missing = (e) => e.status === 404;
  const readJson = async (path, otherwise) => {
    let text;
    try {
      text = await fs2.read(path);
    } catch (e) {
      if (missing(e)) return otherwise;
      throw e;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw problem(500, `${path} isn't valid JSON. Fix it or move it away.`);
    }
  };
  const writeJson = (path, value) => fs2.write(path, `${JSON.stringify(value, null, 2)}
`, { parents: true });
  const list = async (path) => {
    try {
      return await fs2.list(path);
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  };
  const readDay = async (path) => {
    try {
      return await fs2.read(path);
    } catch (e) {
      if (missing(e)) return "";
      throw e;
    }
  };
  const folder = (person) => `${CHAT}/${person.backend}/${person.id}`;
  const days = async (person) => (await list(folder(person))).map((e) => e.name).filter((n) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(n)).sort().reverse();
  const parse2 = (text) => text.split("\n").flatMap((line2) => {
    try {
      const m = JSON.parse(line2);
      return m && typeof m === "object" ? [m] : [];
    } catch {
      return [];
    }
  });
  const join2 = (messages) => messages.map((m) => `${JSON.stringify(m)}
`).join("");
  const same = (a) => (b) => a.id === b.id && a.backend === b.backend;
  const store = {
    readJson,
    writeJson,
    folder,
    lock: lock3,
    people: () => readJson(PEOPLE, []),
    account: (backend) => readJson(accountFile(backend), null),
    saveAccount: (backend, account) => writeJson(accountFile(backend), account),
    status: () => readJson(STATUS2, null).catch(() => null),
    /** Changes people.json. `fn` gets the list and may change it; what it returns is the answer. */
    updatePeople: (fn) => lock3(async () => {
      const people = await store.people();
      const before = JSON.stringify(people);
      const answer = await fn(people);
      if (JSON.stringify(people) !== before) await writeJson(PEOPLE, people);
      return answer;
    }),
    /** An id no one else on this backend has, so each person gets their own folder. */
    freeId(people, name, backend) {
      const base2 = slug(name);
      let id = base2;
      for (let i2 = 2; people.some((p) => p.id === id && p.backend === backend); i2++) id = `${base2}-${i2}`;
      return id;
    },
    /** Adds someone by address, or accepts them if they were already waiting. `parsed` is the backend's parse(address). */
    async add(backend, parsed, name) {
      const mine = (p) => p.backend === backend && p.key === parsed.key;
      const known = (await store.people()).find(mine);
      if (known && known.state === "request") return store.accept(known, name, parsed.address);
      return store.updatePeople((people) => {
        const there = people.find(mine);
        if (there) throw problem(409, there.state === "blocked" ? `You blocked this address, as ${there.name}. Unblock it first.` : `You already have this address, as ${there.name}.`);
        const clean3 = oneLine(name || "") || parsed.short;
        const person = { id: store.freeId(people, clean3, backend), name: clean3, backend, key: parsed.key, address: parsed.address, state: "accepted", checked: false, unread: 0 };
        people.push(person);
        return person;
      });
    },
    /** Lets a stranger in under the name you give them. Their folder is renamed to match. */
    accept: (person, name, address) => store.updatePeople(async (people) => {
      const p = people.find(same(person));
      if (!p) throw problem(404, "They are no longer waiting.");
      const clean3 = oneLine(name || "") || p.name;
      const id = store.freeId(people.filter((x) => x !== p), clean3, p.backend);
      if (id !== p.id) {
        try {
          await fs2.move(folder(p), folder({ ...p, id }));
        } catch (e) {
          if (!missing(e)) throw e;
        }
      }
      Object.assign(p, { id, name: clean3, state: "accepted" }, address ? { address } : {});
      delete p.waiting;
      return p;
    }),
    /** Forgets someone, and what was said. If they write again they are a stranger again. */
    forget: (person) => store.updatePeople(async (people) => {
      const i2 = people.findIndex(same(person));
      if (i2 < 0) return;
      try {
        await fs2.rm(folder(person), { recursive: true });
      } catch (e) {
        if (!missing(e)) throw e;
      }
      people.splice(i2, 1);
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
        out = [...parse2(await readDay(`${folder(person)}/${day}`)), ...out];
        if (out.length >= count) break;
      }
      return out.map((m, i2) => [m, i2]).sort(([a, i2], [b, j]) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || i2 - j).map(([m]) => m).slice(-count);
    },
    /** Writes a message to its day. Answers false if that day already has it. Call this holding the lock. */
    async append(person, message) {
      const path = `${folder(person)}/${dayOf(message.at)}.jsonl`;
      const text = await readDay(path);
      if (parse2(text).some((m) => m.id === message.id)) return false;
      await fs2.write(path, (text && !text.endsWith("\n") ? `${text}
` : text) + join2([message]), { parents: true });
      return true;
    },
    /** Changes a message already written, found by the backend's `ref`: a delivery report, say. */
    amend: (person, ref, patch) => lock3(async () => {
      for (const day of (await days(person)).slice(0, 14)) {
        const path = `${folder(person)}/${day}`;
        const messages = parse2(await readDay(path));
        const m = messages.find((x) => x.ref === ref);
        if (!m) continue;
        Object.assign(m, patch);
        await fs2.write(path, join2(messages));
        return true;
      }
      return false;
    }),
    /** Someone by name, id or address; `nostr/ada` picks one backend's. 404 if nobody, 300 if more than one. */
    async find(name) {
      const said = String(name).trim();
      const want = said.toLowerCase();
      const hits = (await store.people()).filter((p) => p.state !== "request" && (`${p.backend}/${p.id}` === want || p.id === want || p.name.toLowerCase() === want || p.address === said));
      if (!hits.length) throw problem(404, `Nobody called "${oneLine(said)}" in Chat.`);
      if (hits.length > 1) throw problem(300, `More than one fits: ${hits.map((p) => `${p.backend}/${p.id}`).join(", ")}. Say which.`);
      return hits[0];
    },
    /** Queues a message. The service sends it, now or as soon as it can. */
    async queue(person, text) {
      const clean3 = cleanText(text).trimEnd();
      if (!clean3.trim()) throw problem(400, "There is nothing to send.");
      if (person.state !== "accepted") throw problem(403, person.state === "blocked" ? `You blocked ${person.name}.` : `Accept ${person.name} first.`);
      const item = { to: `${person.backend}/${person.id}`, text: clean3, at: (/* @__PURE__ */ new Date()).toISOString(), state: "waiting" };
      const id = newId();
      await writeJson(`${OUTBOX}/${id}.json`, item);
      return { id, ...item };
    },
    /** What's waiting, oldest first. A file that can't be read is listed as failed rather than skipped. */
    async outbox() {
      const out = [];
      for (const e of (await list(OUTBOX)).filter((x) => x.type === "file" && x.name.endsWith(".json")).sort((a, b) => a.name < b.name ? -1 : 1)) {
        let item;
        try {
          item = await readJson(`${OUTBOX}/${e.name}`, null);
        } catch {
          item = { state: "failed", status: 400 };
        }
        if (item && typeof item === "object") out.push({ ...item, text: String(item.text ?? ""), to: String(item.to ?? ""), id: e.name.slice(0, -5) });
      }
      return out;
    },
    /** Only if it's still there: you may have taken the message back while it was being tried. */
    async saveOutbox({ id, ...item }) {
      const path = `${OUTBOX}/${id}.json`;
      if (await fs2.exists(path)) await writeJson(path, item);
    },
    async unqueue(id) {
      try {
        await fs2.rm(`${OUTBOX}/${id}.json`);
      } catch (e) {
        if (!missing(e)) throw e;
      }
    },
    async retry(id) {
      const item = (await store.outbox()).find((x) => x.id === id);
      if (item) await store.saveOutbox({ id, to: item.to, text: item.text, at: item.at, state: "waiting" });
    }
  };
  return store;
}
var CHAT, OUTBOX, STATUS2, CONFIG, PEOPLE, accountFile, stateFile, MAX_REQUESTS, MAX_REQUEST_MESSAGES, TEXTS, statusText, problem, two, dayOf, newId, browserLock;
var init_store = __esm({
  "os/chat/store.js"() {
    CHAT = "/home/user/Chat";
    OUTBOX = `${CHAT}/.outbox`;
    STATUS2 = `${CHAT}/.status.json`;
    CONFIG = "/home/user/.config/chat";
    PEOPLE = `${CONFIG}/people.json`;
    accountFile = (backend) => `${CONFIG}/${backend}.json`;
    stateFile = (backend) => `${CHAT}/.state/${backend}.json`;
    MAX_REQUESTS = 20;
    MAX_REQUEST_MESSAGES = 20;
    TEXTS = {
      0: "Connecting",
      101: "Switching Protocols",
      200: "OK",
      201: "Created",
      202: "Accepted",
      300: "Multiple Choices",
      400: "Bad Request",
      401: "Unauthorized",
      403: "Forbidden",
      404: "Not Found",
      409: "Conflict",
      413: "Content Too Large",
      415: "Unsupported Media Type",
      428: "Precondition Required",
      429: "Too Many Requests",
      500: "Internal Server Error",
      502: "Bad Gateway",
      503: "Service Unavailable",
      504: "Gateway Timeout",
      507: "Insufficient Storage"
    };
    statusText = (status) => TEXTS[status] || "Unknown";
    problem = (status, message) => Object.assign(new Error(message), { status, statusText: statusText(status) });
    two = (n) => String(n).padStart(2, "0");
    dayOf = (at) => {
      const d = new Date(at);
      return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    };
    newId = () => `${Date.now()}-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    browserLock = (fn) => navigator.locks.request("wors-chat-files", fn);
  }
});

// os/chat.js
var chat_exports = {};
__export(chat_exports, {
  createChat: () => createChat
});
function createChat({ fs: fs2, backends, WebSocket: WebSocket2, fetch: fetch2, notify: notify2 = () => {
}, isLocked = () => false, isWatching = () => false, lock: lock3, turn = browserTurn, retryMs = 8e3, log = () => {
} }) {
  const store = chatStore(fs2, { lock: lock3 });
  const wakers = /* @__PURE__ */ new Set();
  let run2 = null;
  let status = null, statusTimer = null;
  let tries = /* @__PURE__ */ new Map();
  function setStatus(patch) {
    status = { ...status, ...patch };
    statusTimer ||= setTimeout(writeStatus, 150);
  }
  async function writeStatus() {
    clearTimeout(statusTimer);
    statusTimer = null;
    try {
      await store.writeJson(STATUS2, status);
    } catch (e) {
      log(e);
    }
  }
  async function received(name, backend, ev) {
    let news = null;
    const kept = await store.updatePeople(async (people) => {
      let p = people.find((x) => x.backend === name && x.key === ev.from);
      if (p?.state === "blocked") return true;
      if (!p) {
        const accepts = backend.describe(run2?.accounts[name], { people: [ev.from] }).accepts;
        if (accepts && people.filter((x) => x.state === "request").length >= MAX_REQUESTS) return false;
        p = { id: store.freeId(people, ev.short, name), name: oneLine(ev.short), backend: name, key: ev.from, address: ev.address, state: accepts ? "request" : "accepted", checked: false, unread: 0, ...accepts ? { waiting: 0 } : {} };
        people.push(p);
        news = p;
      }
      if (p.state === "request" && p.waiting >= MAX_REQUEST_MESSAGES) return false;
      const text = cleanText(ev.text);
      if (!await store.append(p, { id: ev.id, at: ev.at, received: (/* @__PURE__ */ new Date()).toISOString(), from: "them", text, encrypted: !!ev.encrypted })) return true;
      if (p.state === "request") p.waiting++;
      p.unread = (p.unread || 0) + 1;
      p.last = { at: ev.at, from: "them", text: oneLine(text) };
      if (p.state === "accepted") news = p;
      return true;
    });
    if (news) tell(news);
    return kept;
  }
  function tell(person) {
    if (person.state === "request") {
      notify2({ title: "Chat", body: "Someone new wants to chat.", person, kind: "request" });
      return;
    }
    if (isWatching(person)) return;
    notify2({ title: person.name, body: isLocked() ? "Sent you a message." : person.last.text, person, kind: "message" });
  }
  async function onEvent(name, backend, ev) {
    switch (ev.type) {
      case "message":
        return received(name, backend, ev);
      case "state": {
        const p = (await store.people()).find((x) => x.backend === name && x.key === ev.to);
        return p ? store.amend(p, ev.ref, { state: ev.state, status: ev.status, statusText: statusText(ev.status) }) : false;
      }
      case "connection": {
        const was = status?.backends?.[name]?.connected || 0;
        setStatus({ backends: { ...status?.backends, [name]: { connected: ev.connected, total: ev.total, servers: ev.servers } } });
        if (ev.connected && !was) {
          tries = /* @__PURE__ */ new Map();
          pump();
        }
        return true;
      }
      case "refused":
        setStatus({ refused: (status?.refused || 0) + 1, last: { method: "RECEIVE", url: name, status: ev.status, statusText: statusText(ev.status), detail: oneLine(ev.detail) } });
        return true;
      default:
        return true;
    }
  }
  async function deliver(item, current) {
    let person, backend, account, result;
    try {
      person = await store.find(item.to);
      backend = backends[person.backend];
      account = current.accounts[person.backend];
      if (person.state !== "accepted") throw problem(403, `${person.name} is blocked`);
      if (!backend || !account) throw problem(503, `${person.backend} is turned off`);
      if (!item.at || Number.isNaN(Date.parse(item.at))) {
        item.at = (/* @__PURE__ */ new Date()).toISOString();
        await store.saveOutbox(item);
      }
      const text = cleanText(item.text);
      if (!text.trim()) throw problem(400, "there is nothing in it");
      if (!backend.measure(text).fits) throw problem(413, "it is too long to send as one message");
      if (!backend.retrySafe) {
        if (item.state === "sending") result = { state: "unknown", status: 504, detail: "WOrS stopped while it was being sent" };
        else await store.saveOutbox({ ...item, state: "sending" });
      }
      result ||= await backend.send(account, { id: item.id, to: person.address, text, at: item.at }, current.io[person.backend]);
      if (!["waiting", "failed", "unknown"].includes(result.state)) {
        await store.updatePeople(async (people) => {
          const p = people.find((x) => x.id === person.id && x.backend === person.backend);
          if (!p) return;
          const { encrypted } = backend.describe(account, { people: [p.key] });
          await store.append(p, { id: item.id, at: item.at, from: "me", text, encrypted, state: result.state, status: result.status, statusText: statusText(result.status), detail: result.detail, ref: result.ref });
          p.last = { at: item.at, from: "me", text: oneLine(text) };
        });
        await store.unqueue(item.id);
        tries.delete(item.id);
        return true;
      }
    } catch (e) {
      if (current.signal.aborted) return false;
      result = { state: e.status && e.status < 500 ? "failed" : "waiting", status: e.status || 500, detail: e.message };
    }
    if (current.signal.aborted) {
      if (item.state !== "sending" && backend && !backend.retrySafe) await store.saveOutbox({ ...item, state: result.state === "waiting" ? "waiting" : "unknown" });
      return false;
    }
    const next = { ...item, state: result.state, status: result.status, statusText: statusText(result.status), detail: result.detail && oneLine(result.detail, 200) };
    delete next.retry;
    if (result.state === "waiting") {
      const n = (tries.get(item.id)?.n || 0) + 1;
      const due = Date.now() + Math.min(retryMs * 2 ** (n - 1), 3e5);
      next.retry = new Date(due).toISOString();
      tries.set(item.id, { n, due, retry: next.retry });
    }
    await store.saveOutbox(next);
    return false;
  }
  let pumping = false, again = false, pumpTimer = null;
  async function pump() {
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    try {
      do {
        again = false;
        const current = run2;
        if (!current?.io) return;
        let soonest = Infinity;
        const lines = /* @__PURE__ */ new Map();
        for (const item of await store.outbox()) lines.set(item.to, [...lines.get(item.to) || [], item]);
        await Promise.all([...lines.values()].map(async (items) => {
          for (const item of items) {
            if (current.signal.aborted) return;
            if (item.state === "failed" || item.state === "unknown") continue;
            const t = tries.get(item.id);
            if (!(t && t.retry === item.retry && t.due > Date.now())) await deliver(item, current);
            const left = tries.get(item.id);
            if (left) {
              soonest = Math.min(soonest, left.due);
              return;
            }
          }
        }));
        clearTimeout(pumpTimer);
        if (soonest < Infinity && !current.signal.aborted) pumpTimer = setTimeout(pump, Math.max(50, soonest - Date.now()));
      } while (again);
    } catch (e) {
      log(e);
    } finally {
      pumping = false;
    }
  }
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
    const mine = { accounts, signal, io: null, stop: () => controller.abort() };
    mine.done = turn(signal, async () => {
      if (signal.aborted) return;
      status = { on: true, since: (/* @__PURE__ */ new Date()).toISOString(), refused: 0, backends: {} };
      tries = /* @__PURE__ */ new Map();
      mine.io = {};
      const jobs = Object.entries(accounts).map(([name, account]) => {
        const backend = backends[name];
        const io = mine.io[name] = {
          fetch: fetch2,
          WebSocket: WebSocket2,
          signal,
          state: { get: () => store.readJson(stateFile(name), null).catch(() => null), set: (s) => store.writeJson(stateFile(name), s) },
          on: (ev) => onEvent(name, backend, ev),
          onWake: (fn) => {
            wakers.add(fn);
            return () => wakers.delete(fn);
          },
          trace: (r) => setStatus({ last: r })
        };
        return backend.receive(account, io).catch((e) => {
          if (!signal.aborted) {
            log(e);
            setStatus({ last: { method: "RECEIVE", url: name, status: e.status || 500, statusText: statusText(e.status || 500), detail: e.message } });
          }
        });
      });
      await writeStatus();
      pump();
      await new Promise((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", resolve);
      });
      await Promise.all(jobs);
      clearTimeout(pumpTimer);
      status = { on: false, backends: {} };
      await writeStatus();
    }).catch(log);
    return mine;
  }
  let changing = Promise.resolve();
  const refresh = () => {
    changing = changing.then(async () => {
      let accounts;
      try {
        accounts = await readAccounts();
      } catch (e) {
        log(e);
        return;
      }
      const on2 = Object.keys(accounts).length > 0;
      if (run2 && JSON.stringify(run2.accounts) === JSON.stringify(accounts)) return;
      if (run2) {
        run2.stop();
        await run2.done;
        run2 = null;
      }
      if (on2) run2 = begin(accounts);
    });
    return changing;
  };
  return {
    store,
    start: refresh,
    async stop() {
      await changing;
      if (run2) {
        run2.stop();
        await run2.done;
        run2 = null;
      }
    },
    /** A file changed: is it one of ours? */
    changed(...paths) {
      if (paths.some((p) => Object.keys(backends).some((name) => p === accountFile(name)))) refresh();
      if (paths.some((p) => p === CHAT || p === OUTBOX || p?.startsWith(`${OUTBOX}/`) || p === PEOPLE)) pump();
    },
    /** The network is back, or the computer woke up: don't wait for the next try. */
    wake() {
      tries = /* @__PURE__ */ new Map();
      for (const fn of [...wakers]) fn();
      pump();
    }
  };
}
var browserTurn;
var init_chat = __esm({
  "os/chat.js"() {
    init_store();
    browserTurn = (signal, fn) => navigator.locks.request("wors-chat", { signal }, fn).catch((e) => {
      if (e.name !== "AbortError") throw e;
    });
  }
});

// os/chat/vendor/nostr-tools.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function anumber(n, title = "") {
  if (!Number.isSafeInteger(n) || n < 0) {
    const prefix2 = title && `"${title}" `;
    throw new Error(`${prefix2}expected integer >= 0, got ${n}`);
  }
}
function abytes(value, length, title = "") {
  const bytes = isBytes(value);
  const len = value?.length;
  const needsLen = length !== void 0;
  if (!bytes || needsLen && len !== length) {
    const prefix2 = title && `"${title}" `;
    const ofLen = needsLen ? ` of length ${length}` : "";
    const got = bytes ? `length=${len}` : `type=${typeof value}`;
    throw new Error(prefix2 + "expected Uint8Array" + ofLen + ", got " + got);
  }
  return value;
}
function ahash(h2) {
  if (typeof h2 !== "function" || typeof h2.create !== "function")
    throw new Error("Hash must wrapped by utils.createHasher");
  anumber(h2.outputLen);
  anumber(h2.blockLen);
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput(out, instance) {
  abytes(out, void 0, "digestInto() output");
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error('"digestInto() output" expected to be of length >=' + min);
  }
}
function clean(...arrays) {
  for (let i2 = 0; i2 < arrays.length; i2++) {
    arrays[i2].fill(0);
  }
}
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
function bytesToHex(bytes) {
  abytes(bytes);
  if (hasHexBuiltin)
    return bytes.toHex();
  let hex = "";
  for (let i2 = 0; i2 < bytes.length; i2++) {
    hex += hexes[bytes[i2]];
  }
  return hex;
}
function asciiToBase16(ch) {
  if (ch >= asciis._0 && ch <= asciis._9)
    return ch - asciis._0;
  if (ch >= asciis.A && ch <= asciis.F)
    return ch - (asciis.A - 10);
  if (ch >= asciis.a && ch <= asciis.f)
    return ch - (asciis.a - 10);
  return;
}
function hexToBytes(hex) {
  if (typeof hex !== "string")
    throw new Error("hex string expected, got " + typeof hex);
  if (hasHexBuiltin)
    return Uint8Array.fromHex(hex);
  const hl = hex.length;
  const al = hl / 2;
  if (hl % 2)
    throw new Error("hex string expected, got unpadded hex of length " + hl);
  const array = new Uint8Array(al);
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex.charCodeAt(hi));
    const n2 = asciiToBase16(hex.charCodeAt(hi + 1));
    if (n1 === void 0 || n2 === void 0) {
      const char = hex[hi] + hex[hi + 1];
      throw new Error('hex string expected, got non-hex character "' + char + '" at index ' + hi);
    }
    array[ai] = n1 * 16 + n2;
  }
  return array;
}
function concatBytes(...arrays) {
  let sum = 0;
  for (let i2 = 0; i2 < arrays.length; i2++) {
    const a = arrays[i2];
    abytes(a);
    sum += a.length;
  }
  const res = new Uint8Array(sum);
  for (let i2 = 0, pad22 = 0; i2 < arrays.length; i2++) {
    const a = arrays[i2];
    res.set(a, pad22);
    pad22 += a.length;
  }
  return res;
}
function createHasher(hashCons, info = {}) {
  const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
  const tmp = hashCons(void 0);
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = (opts) => hashCons(opts);
  Object.assign(hashC, info);
  return Object.freeze(hashC);
}
function randomBytes(bytesLength = 32) {
  const cr = typeof globalThis === "object" ? globalThis.crypto : null;
  if (typeof cr?.getRandomValues !== "function")
    throw new Error("crypto.getRandomValues must be defined");
  return cr.getRandomValues(new Uint8Array(bytesLength));
}
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
function abool(value, title = "") {
  if (typeof value !== "boolean") {
    const prefix2 = title && `"${title}" `;
    throw new Error(prefix2 + "expected boolean, got type=" + typeof value);
  }
  return value;
}
function abignumber(n) {
  if (typeof n === "bigint") {
    if (!isPosBig(n))
      throw new Error("positive bigint expected, got " + n);
  } else
    anumber(n);
  return n;
}
function numberToHexUnpadded(num2) {
  const hex = abignumber(num2).toString(16);
  return hex.length & 1 ? "0" + hex : hex;
}
function hexToNumber(hex) {
  if (typeof hex !== "string")
    throw new Error("hex string expected, got " + typeof hex);
  return hex === "" ? _0n : BigInt("0x" + hex);
}
function bytesToNumberBE(bytes) {
  return hexToNumber(bytesToHex(bytes));
}
function bytesToNumberLE(bytes) {
  return hexToNumber(bytesToHex(copyBytes(abytes(bytes)).reverse()));
}
function numberToBytesBE(n, len) {
  anumber(len);
  n = abignumber(n);
  const res = hexToBytes(n.toString(16).padStart(len * 2, "0"));
  if (res.length !== len)
    throw new Error("number too large");
  return res;
}
function numberToBytesLE(n, len) {
  return numberToBytesBE(n, len).reverse();
}
function copyBytes(bytes) {
  return Uint8Array.from(bytes);
}
function asciiToBytes(ascii) {
  return Uint8Array.from(ascii, (c, i2) => {
    const charCode = c.charCodeAt(0);
    if (c.length !== 1 || charCode > 127) {
      throw new Error(`string contains non-ASCII character "${ascii[i2]}" with code ${charCode} at position ${i2}`);
    }
    return charCode;
  });
}
function inRange(n, min, max) {
  return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
}
function aInRange(title, n, min, max) {
  if (!inRange(n, min, max))
    throw new Error("expected valid " + title + ": " + min + " <= n < " + max + ", got " + n);
}
function bitLen(n) {
  let len;
  for (len = 0; n > _0n; n >>= _1n, len += 1)
    ;
  return len;
}
function createHmacDrbg(hashLen, qByteLen, hmacFn) {
  anumber(hashLen, "hashLen");
  anumber(qByteLen, "qByteLen");
  if (typeof hmacFn !== "function")
    throw new Error("hmacFn must be a function");
  const u8n = (len) => new Uint8Array(len);
  const NULL = Uint8Array.of();
  const byte0 = Uint8Array.of(0);
  const byte1 = Uint8Array.of(1);
  const _maxDrbgIters = 1e3;
  let v = u8n(hashLen);
  let k = u8n(hashLen);
  let i2 = 0;
  const reset = () => {
    v.fill(1);
    k.fill(0);
    i2 = 0;
  };
  const h2 = (...msgs) => hmacFn(k, concatBytes(v, ...msgs));
  const reseed = (seed = NULL) => {
    k = h2(byte0, seed);
    v = h2();
    if (seed.length === 0)
      return;
    k = h2(byte1, seed);
    v = h2();
  };
  const gen = () => {
    if (i2++ >= _maxDrbgIters)
      throw new Error("drbg: tried max amount of iterations");
    let len = 0;
    const out = [];
    while (len < qByteLen) {
      v = h2();
      const sl = v.slice();
      out.push(sl);
      len += v.length;
    }
    return concatBytes(...out);
  };
  const genUntil = (seed, pred) => {
    reset();
    reseed(seed);
    let res = void 0;
    while (!(res = pred(gen())))
      reseed();
    reset();
    return res;
  };
  return genUntil;
}
function validateObject(object, fields = {}, optFields = {}) {
  if (!object || typeof object !== "object")
    throw new Error("expected valid options object");
  function checkField(fieldName, expectedType, isOpt) {
    const val = object[fieldName];
    if (isOpt && val === void 0)
      return;
    const current = typeof val;
    if (current !== expectedType || val === null)
      throw new Error(`param "${fieldName}" is invalid: expected ${expectedType}, got ${current}`);
  }
  const iter = (f, isOpt) => Object.entries(f).forEach(([k, v]) => checkField(k, v, isOpt));
  iter(fields, false);
  iter(optFields, true);
}
function memoized(fn) {
  const map = /* @__PURE__ */ new WeakMap();
  return (arg, ...args2) => {
    const val = map.get(arg);
    if (val !== void 0)
      return val;
    const computed = fn(arg, ...args2);
    map.set(arg, computed);
    return computed;
  };
}
function mod(a, b) {
  const result = a % b;
  return result >= _0n2 ? result : b + result;
}
function pow2(x, power, modulo) {
  let res = x;
  while (power-- > _0n2) {
    res *= res;
    res %= modulo;
  }
  return res;
}
function invert(number, modulo) {
  if (number === _0n2)
    throw new Error("invert: expected non-zero number");
  if (modulo <= _0n2)
    throw new Error("invert: expected positive modulus, got " + modulo);
  let a = mod(number, modulo);
  let b = modulo;
  let x = _0n2, y = _1n2, u = _1n2, v = _0n2;
  while (a !== _0n2) {
    const q = b / a;
    const r = b % a;
    const m = x - u * q;
    const n = y - v * q;
    b = a, a = r, x = u, y = v, u = m, v = n;
  }
  const gcd2 = b;
  if (gcd2 !== _1n2)
    throw new Error("invert: does not exist");
  return mod(x, modulo);
}
function assertIsSquare(Fp, root, n) {
  if (!Fp.eql(Fp.sqr(root), n))
    throw new Error("Cannot find square root");
}
function sqrt3mod4(Fp, n) {
  const p1div4 = (Fp.ORDER + _1n2) / _4n;
  const root = Fp.pow(n, p1div4);
  assertIsSquare(Fp, root, n);
  return root;
}
function sqrt5mod8(Fp, n) {
  const p5div8 = (Fp.ORDER - _5n) / _8n;
  const n2 = Fp.mul(n, _2n);
  const v = Fp.pow(n2, p5div8);
  const nv = Fp.mul(n, v);
  const i2 = Fp.mul(Fp.mul(nv, _2n), v);
  const root = Fp.mul(nv, Fp.sub(i2, Fp.ONE));
  assertIsSquare(Fp, root, n);
  return root;
}
function sqrt9mod16(P) {
  const Fp_ = Field(P);
  const tn = tonelliShanks(P);
  const c1 = tn(Fp_, Fp_.neg(Fp_.ONE));
  const c2 = tn(Fp_, c1);
  const c3 = tn(Fp_, Fp_.neg(c1));
  const c4 = (P + _7n) / _16n;
  return (Fp, n) => {
    let tv1 = Fp.pow(n, c4);
    let tv2 = Fp.mul(tv1, c1);
    const tv3 = Fp.mul(tv1, c2);
    const tv4 = Fp.mul(tv1, c3);
    const e1 = Fp.eql(Fp.sqr(tv2), n);
    const e2 = Fp.eql(Fp.sqr(tv3), n);
    tv1 = Fp.cmov(tv1, tv2, e1);
    tv2 = Fp.cmov(tv4, tv3, e2);
    const e3 = Fp.eql(Fp.sqr(tv2), n);
    const root = Fp.cmov(tv1, tv2, e3);
    assertIsSquare(Fp, root, n);
    return root;
  };
}
function tonelliShanks(P) {
  if (P < _3n)
    throw new Error("sqrt is not defined for small field");
  let Q = P - _1n2;
  let S = 0;
  while (Q % _2n === _0n2) {
    Q /= _2n;
    S++;
  }
  let Z = _2n;
  const _Fp = Field(P);
  while (FpLegendre(_Fp, Z) === 1) {
    if (Z++ > 1e3)
      throw new Error("Cannot find square root: probably non-prime P");
  }
  if (S === 1)
    return sqrt3mod4;
  let cc = _Fp.pow(Z, Q);
  const Q1div2 = (Q + _1n2) / _2n;
  return function tonelliSlow(Fp, n) {
    if (Fp.is0(n))
      return n;
    if (FpLegendre(Fp, n) !== 1)
      throw new Error("Cannot find square root");
    let M = S;
    let c = Fp.mul(Fp.ONE, cc);
    let t = Fp.pow(n, Q);
    let R = Fp.pow(n, Q1div2);
    while (!Fp.eql(t, Fp.ONE)) {
      if (Fp.is0(t))
        return Fp.ZERO;
      let i2 = 1;
      let t_tmp = Fp.sqr(t);
      while (!Fp.eql(t_tmp, Fp.ONE)) {
        i2++;
        t_tmp = Fp.sqr(t_tmp);
        if (i2 === M)
          throw new Error("Cannot find square root");
      }
      const exponent = _1n2 << BigInt(M - i2 - 1);
      const b = Fp.pow(c, exponent);
      M = i2;
      c = Fp.sqr(b);
      t = Fp.mul(t, c);
      R = Fp.mul(R, b);
    }
    return R;
  };
}
function FpSqrt(P) {
  if (P % _4n === _3n)
    return sqrt3mod4;
  if (P % _8n === _5n)
    return sqrt5mod8;
  if (P % _16n === _9n)
    return sqrt9mod16(P);
  return tonelliShanks(P);
}
function validateField(field) {
  const initial = {
    ORDER: "bigint",
    BYTES: "number",
    BITS: "number"
  };
  const opts = FIELD_FIELDS.reduce((map, val) => {
    map[val] = "function";
    return map;
  }, initial);
  validateObject(field, opts);
  return field;
}
function FpPow(Fp, num2, power) {
  if (power < _0n2)
    throw new Error("invalid exponent, negatives unsupported");
  if (power === _0n2)
    return Fp.ONE;
  if (power === _1n2)
    return num2;
  let p = Fp.ONE;
  let d = num2;
  while (power > _0n2) {
    if (power & _1n2)
      p = Fp.mul(p, d);
    d = Fp.sqr(d);
    power >>= _1n2;
  }
  return p;
}
function FpInvertBatch(Fp, nums, passZero = false) {
  const inverted = new Array(nums.length).fill(passZero ? Fp.ZERO : void 0);
  const multipliedAcc = nums.reduce((acc, num2, i2) => {
    if (Fp.is0(num2))
      return acc;
    inverted[i2] = acc;
    return Fp.mul(acc, num2);
  }, Fp.ONE);
  const invertedAcc = Fp.inv(multipliedAcc);
  nums.reduceRight((acc, num2, i2) => {
    if (Fp.is0(num2))
      return acc;
    inverted[i2] = Fp.mul(acc, inverted[i2]);
    return Fp.mul(acc, num2);
  }, invertedAcc);
  return inverted;
}
function FpLegendre(Fp, n) {
  const p1mod2 = (Fp.ORDER - _1n2) / _2n;
  const powered = Fp.pow(n, p1mod2);
  const yes = Fp.eql(powered, Fp.ONE);
  const zero = Fp.eql(powered, Fp.ZERO);
  const no = Fp.eql(powered, Fp.neg(Fp.ONE));
  if (!yes && !zero && !no)
    throw new Error("invalid Legendre symbol result");
  return yes ? 1 : zero ? 0 : -1;
}
function nLength(n, nBitLength) {
  if (nBitLength !== void 0)
    anumber(nBitLength);
  const _nBitLength = nBitLength !== void 0 ? nBitLength : n.toString(2).length;
  const nByteLength = Math.ceil(_nBitLength / 8);
  return { nBitLength: _nBitLength, nByteLength };
}
function Field(ORDER, opts = {}) {
  return new _Field(ORDER, opts);
}
function getFieldBytesLength(fieldOrder) {
  if (typeof fieldOrder !== "bigint")
    throw new Error("field order must be bigint");
  const bitLength = fieldOrder.toString(2).length;
  return Math.ceil(bitLength / 8);
}
function getMinHashLength(fieldOrder) {
  const length = getFieldBytesLength(fieldOrder);
  return length + Math.ceil(length / 2);
}
function mapHashToField(key, fieldOrder, isLE2 = false) {
  abytes(key);
  const len = key.length;
  const fieldLen = getFieldBytesLength(fieldOrder);
  const minLen = getMinHashLength(fieldOrder);
  if (len < 16 || len < minLen || len > 1024)
    throw new Error("expected " + minLen + "-1024 bytes of input, got " + len);
  const num2 = isLE2 ? bytesToNumberLE(key) : bytesToNumberBE(key);
  const reduced = mod(num2, fieldOrder - _1n2) + _1n2;
  return isLE2 ? numberToBytesLE(reduced, fieldLen) : numberToBytesBE(reduced, fieldLen);
}
function negateCt(condition, item) {
  const neg = item.negate();
  return condition ? neg : item;
}
function normalizeZ(c, points) {
  const invertedZs = FpInvertBatch(c.Fp, points.map((p) => p.Z));
  return points.map((p, i2) => c.fromAffine(p.toAffine(invertedZs[i2])));
}
function validateW(W, bits) {
  if (!Number.isSafeInteger(W) || W <= 0 || W > bits)
    throw new Error("invalid window size, expected [1.." + bits + "], got W=" + W);
}
function calcWOpts(W, scalarBits) {
  validateW(W, scalarBits);
  const windows = Math.ceil(scalarBits / W) + 1;
  const windowSize = 2 ** (W - 1);
  const maxNumber = 2 ** W;
  const mask = bitMask(W);
  const shiftBy = BigInt(W);
  return { windows, windowSize, mask, maxNumber, shiftBy };
}
function calcOffsets(n, window2, wOpts) {
  const { windowSize, mask, maxNumber, shiftBy } = wOpts;
  let wbits = Number(n & mask);
  let nextN = n >> shiftBy;
  if (wbits > windowSize) {
    wbits -= maxNumber;
    nextN += _1n3;
  }
  const offsetStart = window2 * windowSize;
  const offset = offsetStart + Math.abs(wbits) - 1;
  const isZero = wbits === 0;
  const isNeg = wbits < 0;
  const isNegF = window2 % 2 !== 0;
  const offsetF = offsetStart;
  return { nextN, offset, isZero, isNeg, isNegF, offsetF };
}
function getW(P) {
  return pointWindowSizes.get(P) || 1;
}
function assert0(n) {
  if (n !== _0n3)
    throw new Error("invalid wNAF");
}
function mulEndoUnsafe(Point, point, k1, k2) {
  let acc = point;
  let p1 = Point.ZERO;
  let p2 = Point.ZERO;
  while (k1 > _0n3 || k2 > _0n3) {
    if (k1 & _1n3)
      p1 = p1.add(acc);
    if (k2 & _1n3)
      p2 = p2.add(acc);
    acc = acc.double();
    k1 >>= _1n3;
    k2 >>= _1n3;
  }
  return { p1, p2 };
}
function createField(order, field, isLE2) {
  if (field) {
    if (field.ORDER !== order)
      throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
    validateField(field);
    return field;
  } else {
    return Field(order, { isLE: isLE2 });
  }
}
function createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
  if (FpFnLE === void 0)
    FpFnLE = type === "edwards";
  if (!CURVE || typeof CURVE !== "object")
    throw new Error(`expected valid ${type} CURVE object`);
  for (const p of ["p", "n", "h"]) {
    const val = CURVE[p];
    if (!(typeof val === "bigint" && val > _0n3))
      throw new Error(`CURVE.${p} must be positive bigint`);
  }
  const Fp = createField(CURVE.p, curveOpts.Fp, FpFnLE);
  const Fn = createField(CURVE.n, curveOpts.Fn, FpFnLE);
  const _b = type === "weierstrass" ? "b" : "d";
  const params = ["Gx", "Gy", "a", _b];
  for (const p of params) {
    if (!Fp.isValid(CURVE[p]))
      throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
  }
  CURVE = Object.freeze(Object.assign({}, CURVE));
  return { CURVE, Fp, Fn };
}
function createKeygen(randomSecretKey, getPublicKey2) {
  return function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: getPublicKey2(secretKey) };
  };
}
function _splitEndoScalar(k, basis, n) {
  const [[a1, b1], [a2, b2]] = basis;
  const c1 = divNearest(b2 * k, n);
  const c2 = divNearest(-b1 * k, n);
  let k1 = k - c1 * a1 - c2 * a2;
  let k2 = -c1 * b1 - c2 * b2;
  const k1neg = k1 < _0n4;
  const k2neg = k2 < _0n4;
  if (k1neg)
    k1 = -k1;
  if (k2neg)
    k2 = -k2;
  const MAX_NUM = bitMask(Math.ceil(bitLen(n) / 2)) + _1n4;
  if (k1 < _0n4 || k1 >= MAX_NUM || k2 < _0n4 || k2 >= MAX_NUM) {
    throw new Error("splitScalar (endomorphism): failed, k=" + k);
  }
  return { k1neg, k1, k2neg, k2 };
}
function validateSigFormat(format) {
  if (!["compact", "recovered", "der"].includes(format))
    throw new Error('Signature format must be "compact", "recovered", or "der"');
  return format;
}
function validateSigOpts(opts, def) {
  const optsn = {};
  for (let optName of Object.keys(def)) {
    optsn[optName] = opts[optName] === void 0 ? def[optName] : opts[optName];
  }
  abool(optsn.lowS, "lowS");
  abool(optsn.prehash, "prehash");
  if (optsn.format !== void 0)
    validateSigFormat(optsn.format);
  return optsn;
}
function weierstrass(params, extraOpts = {}) {
  const validated = createCurveFields("weierstrass", params, extraOpts);
  const { Fp, Fn } = validated;
  let CURVE = validated.CURVE;
  const { h: cofactor, n: CURVE_ORDER } = CURVE;
  validateObject(extraOpts, {}, {
    allowInfinityPoint: "boolean",
    clearCofactor: "function",
    isTorsionFree: "function",
    fromBytes: "function",
    toBytes: "function",
    endo: "object"
  });
  const { endo } = extraOpts;
  if (endo) {
    if (!Fp.is0(CURVE.a) || typeof endo.beta !== "bigint" || !Array.isArray(endo.basises)) {
      throw new Error('invalid endo: expected "beta": bigint and "basises": array');
    }
  }
  const lengths = getWLengths(Fp, Fn);
  function assertCompressionIsSupported() {
    if (!Fp.isOdd)
      throw new Error("compression is not supported: Field does not have .isOdd()");
  }
  function pointToBytes2(_c, point, isCompressed) {
    const { x, y } = point.toAffine();
    const bx = Fp.toBytes(x);
    abool(isCompressed, "isCompressed");
    if (isCompressed) {
      assertCompressionIsSupported();
      const hasEvenY = !Fp.isOdd(y);
      return concatBytes(pprefix(hasEvenY), bx);
    } else {
      return concatBytes(Uint8Array.of(4), bx, Fp.toBytes(y));
    }
  }
  function pointFromBytes(bytes) {
    abytes(bytes, void 0, "Point");
    const { publicKey: comp, publicKeyUncompressed: uncomp } = lengths;
    const length = bytes.length;
    const head = bytes[0];
    const tail = bytes.subarray(1);
    if (length === comp && (head === 2 || head === 3)) {
      const x = Fp.fromBytes(tail);
      if (!Fp.isValid(x))
        throw new Error("bad point: is not on curve, wrong x");
      const y2 = weierstrassEquation(x);
      let y;
      try {
        y = Fp.sqrt(y2);
      } catch (sqrtError) {
        const err = sqrtError instanceof Error ? ": " + sqrtError.message : "";
        throw new Error("bad point: is not on curve, sqrt error" + err);
      }
      assertCompressionIsSupported();
      const evenY = Fp.isOdd(y);
      const evenH = (head & 1) === 1;
      if (evenH !== evenY)
        y = Fp.neg(y);
      return { x, y };
    } else if (length === uncomp && head === 4) {
      const L = Fp.BYTES;
      const x = Fp.fromBytes(tail.subarray(0, L));
      const y = Fp.fromBytes(tail.subarray(L, L * 2));
      if (!isValidXY(x, y))
        throw new Error("bad point: is not on curve");
      return { x, y };
    } else {
      throw new Error(`bad point: got length ${length}, expected compressed=${comp} or uncompressed=${uncomp}`);
    }
  }
  const encodePoint = extraOpts.toBytes || pointToBytes2;
  const decodePoint = extraOpts.fromBytes || pointFromBytes;
  function weierstrassEquation(x) {
    const x2 = Fp.sqr(x);
    const x3 = Fp.mul(x2, x);
    return Fp.add(Fp.add(x3, Fp.mul(x, CURVE.a)), CURVE.b);
  }
  function isValidXY(x, y) {
    const left = Fp.sqr(y);
    const right = weierstrassEquation(x);
    return Fp.eql(left, right);
  }
  if (!isValidXY(CURVE.Gx, CURVE.Gy))
    throw new Error("bad curve params: generator point");
  const _4a3 = Fp.mul(Fp.pow(CURVE.a, _3n2), _4n2);
  const _27b2 = Fp.mul(Fp.sqr(CURVE.b), BigInt(27));
  if (Fp.is0(Fp.add(_4a3, _27b2)))
    throw new Error("bad curve params: a or b");
  function acoord(title, n, banZero = false) {
    if (!Fp.isValid(n) || banZero && Fp.is0(n))
      throw new Error(`bad point coordinate ${title}`);
    return n;
  }
  function aprjpoint(other) {
    if (!(other instanceof Point))
      throw new Error("Weierstrass Point expected");
  }
  function splitEndoScalarN(k) {
    if (!endo || !endo.basises)
      throw new Error("no endo");
    return _splitEndoScalar(k, endo.basises, Fn.ORDER);
  }
  const toAffineMemo = memoized((p, iz) => {
    const { X, Y, Z } = p;
    if (Fp.eql(Z, Fp.ONE))
      return { x: X, y: Y };
    const is0 = p.is0();
    if (iz == null)
      iz = is0 ? Fp.ONE : Fp.inv(Z);
    const x = Fp.mul(X, iz);
    const y = Fp.mul(Y, iz);
    const zz = Fp.mul(Z, iz);
    if (is0)
      return { x: Fp.ZERO, y: Fp.ZERO };
    if (!Fp.eql(zz, Fp.ONE))
      throw new Error("invZ was invalid");
    return { x, y };
  });
  const assertValidMemo = memoized((p) => {
    if (p.is0()) {
      if (extraOpts.allowInfinityPoint && !Fp.is0(p.Y))
        return;
      throw new Error("bad point: ZERO");
    }
    const { x, y } = p.toAffine();
    if (!Fp.isValid(x) || !Fp.isValid(y))
      throw new Error("bad point: x or y not field elements");
    if (!isValidXY(x, y))
      throw new Error("bad point: equation left != right");
    if (!p.isTorsionFree())
      throw new Error("bad point: not in prime-order subgroup");
    return true;
  });
  function finishEndo(endoBeta, k1p, k2p, k1neg, k2neg) {
    k2p = new Point(Fp.mul(k2p.X, endoBeta), k2p.Y, k2p.Z);
    k1p = negateCt(k1neg, k1p);
    k2p = negateCt(k2neg, k2p);
    return k1p.add(k2p);
  }
  class Point {
    // base / generator point
    static BASE = new Point(CURVE.Gx, CURVE.Gy, Fp.ONE);
    // zero / infinity / identity point
    static ZERO = new Point(Fp.ZERO, Fp.ONE, Fp.ZERO);
    // 0, 1, 0
    // math field
    static Fp = Fp;
    // scalar field
    static Fn = Fn;
    X;
    Y;
    Z;
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    constructor(X, Y, Z) {
      this.X = acoord("x", X);
      this.Y = acoord("y", Y, true);
      this.Z = acoord("z", Z);
      Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    static fromAffine(p) {
      const { x, y } = p || {};
      if (!p || !Fp.isValid(x) || !Fp.isValid(y))
        throw new Error("invalid affine point");
      if (p instanceof Point)
        throw new Error("projective point not allowed");
      if (Fp.is0(x) && Fp.is0(y))
        return Point.ZERO;
      return new Point(x, y, Fp.ONE);
    }
    static fromBytes(bytes) {
      const P = Point.fromAffine(decodePoint(abytes(bytes, void 0, "point")));
      P.assertValidity();
      return P;
    }
    static fromHex(hex) {
      return Point.fromBytes(hexToBytes(hex));
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    /**
     *
     * @param windowSize
     * @param isLazy true will defer table computation until the first multiplication
     * @returns
     */
    precompute(windowSize = 8, isLazy = true) {
      wnaf.createCache(this, windowSize);
      if (!isLazy)
        this.multiply(_3n2);
      return this;
    }
    // TODO: return `this`
    /** A point on curve is valid if it conforms to equation. */
    assertValidity() {
      assertValidMemo(this);
    }
    hasEvenY() {
      const { y } = this.toAffine();
      if (!Fp.isOdd)
        throw new Error("Field doesn't support isOdd");
      return !Fp.isOdd(y);
    }
    /** Compare one point to another. */
    equals(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      const U1 = Fp.eql(Fp.mul(X1, Z2), Fp.mul(X2, Z1));
      const U2 = Fp.eql(Fp.mul(Y1, Z2), Fp.mul(Y2, Z1));
      return U1 && U2;
    }
    /** Flips point to one corresponding to (x, -y) in Affine coordinates. */
    negate() {
      return new Point(this.X, Fp.neg(this.Y), this.Z);
    }
    // Renes-Costello-Batina exception-free doubling formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 3
    // Cost: 8M + 3S + 3*a + 2*b3 + 15add.
    double() {
      const { a, b } = CURVE;
      const b3 = Fp.mul(b, _3n2);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
      let t0 = Fp.mul(X1, X1);
      let t1 = Fp.mul(Y1, Y1);
      let t2 = Fp.mul(Z1, Z1);
      let t3 = Fp.mul(X1, Y1);
      t3 = Fp.add(t3, t3);
      Z3 = Fp.mul(X1, Z1);
      Z3 = Fp.add(Z3, Z3);
      X3 = Fp.mul(a, Z3);
      Y3 = Fp.mul(b3, t2);
      Y3 = Fp.add(X3, Y3);
      X3 = Fp.sub(t1, Y3);
      Y3 = Fp.add(t1, Y3);
      Y3 = Fp.mul(X3, Y3);
      X3 = Fp.mul(t3, X3);
      Z3 = Fp.mul(b3, Z3);
      t2 = Fp.mul(a, t2);
      t3 = Fp.sub(t0, t2);
      t3 = Fp.mul(a, t3);
      t3 = Fp.add(t3, Z3);
      Z3 = Fp.add(t0, t0);
      t0 = Fp.add(Z3, t0);
      t0 = Fp.add(t0, t2);
      t0 = Fp.mul(t0, t3);
      Y3 = Fp.add(Y3, t0);
      t2 = Fp.mul(Y1, Z1);
      t2 = Fp.add(t2, t2);
      t0 = Fp.mul(t2, t3);
      X3 = Fp.sub(X3, t0);
      Z3 = Fp.mul(t2, t1);
      Z3 = Fp.add(Z3, Z3);
      Z3 = Fp.add(Z3, Z3);
      return new Point(X3, Y3, Z3);
    }
    // Renes-Costello-Batina exception-free addition formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 1
    // Cost: 12M + 0S + 3*a + 3*b3 + 23add.
    add(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
      const a = CURVE.a;
      const b3 = Fp.mul(CURVE.b, _3n2);
      let t0 = Fp.mul(X1, X2);
      let t1 = Fp.mul(Y1, Y2);
      let t2 = Fp.mul(Z1, Z2);
      let t3 = Fp.add(X1, Y1);
      let t4 = Fp.add(X2, Y2);
      t3 = Fp.mul(t3, t4);
      t4 = Fp.add(t0, t1);
      t3 = Fp.sub(t3, t4);
      t4 = Fp.add(X1, Z1);
      let t5 = Fp.add(X2, Z2);
      t4 = Fp.mul(t4, t5);
      t5 = Fp.add(t0, t2);
      t4 = Fp.sub(t4, t5);
      t5 = Fp.add(Y1, Z1);
      X3 = Fp.add(Y2, Z2);
      t5 = Fp.mul(t5, X3);
      X3 = Fp.add(t1, t2);
      t5 = Fp.sub(t5, X3);
      Z3 = Fp.mul(a, t4);
      X3 = Fp.mul(b3, t2);
      Z3 = Fp.add(X3, Z3);
      X3 = Fp.sub(t1, Z3);
      Z3 = Fp.add(t1, Z3);
      Y3 = Fp.mul(X3, Z3);
      t1 = Fp.add(t0, t0);
      t1 = Fp.add(t1, t0);
      t2 = Fp.mul(a, t2);
      t4 = Fp.mul(b3, t4);
      t1 = Fp.add(t1, t2);
      t2 = Fp.sub(t0, t2);
      t2 = Fp.mul(a, t2);
      t4 = Fp.add(t4, t2);
      t0 = Fp.mul(t1, t4);
      Y3 = Fp.add(Y3, t0);
      t0 = Fp.mul(t5, t4);
      X3 = Fp.mul(t3, X3);
      X3 = Fp.sub(X3, t0);
      t0 = Fp.mul(t3, t1);
      Z3 = Fp.mul(t5, Z3);
      Z3 = Fp.add(Z3, t0);
      return new Point(X3, Y3, Z3);
    }
    subtract(other) {
      return this.add(other.negate());
    }
    is0() {
      return this.equals(Point.ZERO);
    }
    /**
     * Constant time multiplication.
     * Uses wNAF method. Windowed method may be 10% faster,
     * but takes 2x longer to generate and consumes 2x memory.
     * Uses precomputes when available.
     * Uses endomorphism for Koblitz curves.
     * @param scalar by which the point would be multiplied
     * @returns New point
     */
    multiply(scalar) {
      const { endo: endo2 } = extraOpts;
      if (!Fn.isValidNot0(scalar))
        throw new Error("invalid scalar: out of range");
      let point, fake;
      const mul = (n) => wnaf.cached(this, n, (p) => normalizeZ(Point, p));
      if (endo2) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(scalar);
        const { p: k1p, f: k1f } = mul(k1);
        const { p: k2p, f: k2f } = mul(k2);
        fake = k1f.add(k2f);
        point = finishEndo(endo2.beta, k1p, k2p, k1neg, k2neg);
      } else {
        const { p, f } = mul(scalar);
        point = p;
        fake = f;
      }
      return normalizeZ(Point, [point, fake])[0];
    }
    /**
     * Non-constant-time multiplication. Uses double-and-add algorithm.
     * It's faster, but should only be used when you don't care about
     * an exposed secret key e.g. sig verification, which works over *public* keys.
     */
    multiplyUnsafe(sc) {
      const { endo: endo2 } = extraOpts;
      const p = this;
      if (!Fn.isValid(sc))
        throw new Error("invalid scalar: out of range");
      if (sc === _0n4 || p.is0())
        return Point.ZERO;
      if (sc === _1n4)
        return p;
      if (wnaf.hasCache(this))
        return this.multiply(sc);
      if (endo2) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(sc);
        const { p1, p2 } = mulEndoUnsafe(Point, p, k1, k2);
        return finishEndo(endo2.beta, p1, p2, k1neg, k2neg);
      } else {
        return wnaf.unsafe(p, sc);
      }
    }
    /**
     * Converts Projective point to affine (x, y) coordinates.
     * @param invertedZ Z^-1 (inverted zero) - optional, precomputation is useful for invertBatch
     */
    toAffine(invertedZ) {
      return toAffineMemo(this, invertedZ);
    }
    /**
     * Checks whether Point is free of torsion elements (is in prime subgroup).
     * Always torsion-free for cofactor=1 curves.
     */
    isTorsionFree() {
      const { isTorsionFree } = extraOpts;
      if (cofactor === _1n4)
        return true;
      if (isTorsionFree)
        return isTorsionFree(Point, this);
      return wnaf.unsafe(this, CURVE_ORDER).is0();
    }
    clearCofactor() {
      const { clearCofactor } = extraOpts;
      if (cofactor === _1n4)
        return this;
      if (clearCofactor)
        return clearCofactor(Point, this);
      return this.multiplyUnsafe(cofactor);
    }
    isSmallOrder() {
      return this.multiplyUnsafe(cofactor).is0();
    }
    toBytes(isCompressed = true) {
      abool(isCompressed, "isCompressed");
      this.assertValidity();
      return encodePoint(Point, this, isCompressed);
    }
    toHex(isCompressed = true) {
      return bytesToHex(this.toBytes(isCompressed));
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
  }
  const bits = Fn.BITS;
  const wnaf = new wNAF(Point, extraOpts.endo ? Math.ceil(bits / 2) : bits);
  Point.BASE.precompute(8);
  return Point;
}
function pprefix(hasEvenY) {
  return Uint8Array.of(hasEvenY ? 2 : 3);
}
function getWLengths(Fp, Fn) {
  return {
    secretKey: Fn.BYTES,
    publicKey: 1 + Fp.BYTES,
    publicKeyUncompressed: 1 + 2 * Fp.BYTES,
    publicKeyHasPrefix: true,
    signature: 2 * Fn.BYTES
  };
}
function ecdh(Point, ecdhOpts = {}) {
  const { Fn } = Point;
  const randomBytes_ = ecdhOpts.randomBytes || randomBytes;
  const lengths = Object.assign(getWLengths(Point.Fp, Fn), { seed: getMinHashLength(Fn.ORDER) });
  function isValidSecretKey(secretKey) {
    try {
      const num2 = Fn.fromBytes(secretKey);
      return Fn.isValidNot0(num2);
    } catch (error) {
      return false;
    }
  }
  function isValidPublicKey(publicKey, isCompressed) {
    const { publicKey: comp, publicKeyUncompressed } = lengths;
    try {
      const l = publicKey.length;
      if (isCompressed === true && l !== comp)
        return false;
      if (isCompressed === false && l !== publicKeyUncompressed)
        return false;
      return !!Point.fromBytes(publicKey);
    } catch (error) {
      return false;
    }
  }
  function randomSecretKey(seed = randomBytes_(lengths.seed)) {
    return mapHashToField(abytes(seed, lengths.seed, "seed"), Fn.ORDER);
  }
  function getPublicKey2(secretKey, isCompressed = true) {
    return Point.BASE.multiply(Fn.fromBytes(secretKey)).toBytes(isCompressed);
  }
  function isProbPub(item) {
    const { secretKey, publicKey, publicKeyUncompressed } = lengths;
    if (!isBytes(item))
      return void 0;
    if ("_lengths" in Fn && Fn._lengths || secretKey === publicKey)
      return void 0;
    const l = abytes(item, void 0, "key").length;
    return l === publicKey || l === publicKeyUncompressed;
  }
  function getSharedSecret(secretKeyA, publicKeyB, isCompressed = true) {
    if (isProbPub(secretKeyA) === true)
      throw new Error("first arg must be private key");
    if (isProbPub(publicKeyB) === false)
      throw new Error("second arg must be public key");
    const s = Fn.fromBytes(secretKeyA);
    const b = Point.fromBytes(publicKeyB);
    return b.multiply(s).toBytes(isCompressed);
  }
  const utils = {
    isValidSecretKey,
    isValidPublicKey,
    randomSecretKey
  };
  const keygen = createKeygen(randomSecretKey, getPublicKey2);
  return Object.freeze({ getPublicKey: getPublicKey2, getSharedSecret, keygen, Point, utils, lengths });
}
function ecdsa(Point, hash, ecdsaOpts = {}) {
  ahash(hash);
  validateObject(ecdsaOpts, {}, {
    hmac: "function",
    lowS: "boolean",
    randomBytes: "function",
    bits2int: "function",
    bits2int_modN: "function"
  });
  ecdsaOpts = Object.assign({}, ecdsaOpts);
  const randomBytes3 = ecdsaOpts.randomBytes || randomBytes;
  const hmac2 = ecdsaOpts.hmac || ((key, msg) => hmac(hash, key, msg));
  const { Fp, Fn } = Point;
  const { ORDER: CURVE_ORDER, BITS: fnBits } = Fn;
  const { keygen, getPublicKey: getPublicKey2, getSharedSecret, utils, lengths } = ecdh(Point, ecdsaOpts);
  const defaultSigOpts = {
    prehash: true,
    lowS: typeof ecdsaOpts.lowS === "boolean" ? ecdsaOpts.lowS : true,
    format: "compact",
    extraEntropy: false
  };
  const hasLargeCofactor = CURVE_ORDER * _2n2 < Fp.ORDER;
  function isBiggerThanHalfOrder(number) {
    const HALF = CURVE_ORDER >> _1n4;
    return number > HALF;
  }
  function validateRS(title, num2) {
    if (!Fn.isValidNot0(num2))
      throw new Error(`invalid signature ${title}: out of range 1..Point.Fn.ORDER`);
    return num2;
  }
  function assertSmallCofactor() {
    if (hasLargeCofactor)
      throw new Error('"recovered" sig type is not supported for cofactor >2 curves');
  }
  function validateSigLength(bytes, format) {
    validateSigFormat(format);
    const size = lengths.signature;
    const sizer = format === "compact" ? size : format === "recovered" ? size + 1 : void 0;
    return abytes(bytes, sizer);
  }
  class Signature {
    r;
    s;
    recovery;
    constructor(r, s, recovery) {
      this.r = validateRS("r", r);
      this.s = validateRS("s", s);
      if (recovery != null) {
        assertSmallCofactor();
        if (![0, 1, 2, 3].includes(recovery))
          throw new Error("invalid recovery id");
        this.recovery = recovery;
      }
      Object.freeze(this);
    }
    static fromBytes(bytes, format = defaultSigOpts.format) {
      validateSigLength(bytes, format);
      let recid;
      if (format === "der") {
        const { r: r2, s: s2 } = DER.toSig(abytes(bytes));
        return new Signature(r2, s2);
      }
      if (format === "recovered") {
        recid = bytes[0];
        format = "compact";
        bytes = bytes.subarray(1);
      }
      const L = lengths.signature / 2;
      const r = bytes.subarray(0, L);
      const s = bytes.subarray(L, L * 2);
      return new Signature(Fn.fromBytes(r), Fn.fromBytes(s), recid);
    }
    static fromHex(hex, format) {
      return this.fromBytes(hexToBytes(hex), format);
    }
    assertRecovery() {
      const { recovery } = this;
      if (recovery == null)
        throw new Error("invalid recovery id: must be present");
      return recovery;
    }
    addRecoveryBit(recovery) {
      return new Signature(this.r, this.s, recovery);
    }
    recoverPublicKey(messageHash) {
      const { r, s } = this;
      const recovery = this.assertRecovery();
      const radj = recovery === 2 || recovery === 3 ? r + CURVE_ORDER : r;
      if (!Fp.isValid(radj))
        throw new Error("invalid recovery id: sig.r+curve.n != R.x");
      const x = Fp.toBytes(radj);
      const R = Point.fromBytes(concatBytes(pprefix((recovery & 1) === 0), x));
      const ir = Fn.inv(radj);
      const h2 = bits2int_modN(abytes(messageHash, void 0, "msgHash"));
      const u1 = Fn.create(-h2 * ir);
      const u2 = Fn.create(s * ir);
      const Q = Point.BASE.multiplyUnsafe(u1).add(R.multiplyUnsafe(u2));
      if (Q.is0())
        throw new Error("invalid recovery: point at infinify");
      Q.assertValidity();
      return Q;
    }
    // Signatures should be low-s, to prevent malleability.
    hasHighS() {
      return isBiggerThanHalfOrder(this.s);
    }
    toBytes(format = defaultSigOpts.format) {
      validateSigFormat(format);
      if (format === "der")
        return hexToBytes(DER.hexFromSig(this));
      const { r, s } = this;
      const rb = Fn.toBytes(r);
      const sb = Fn.toBytes(s);
      if (format === "recovered") {
        assertSmallCofactor();
        return concatBytes(Uint8Array.of(this.assertRecovery()), rb, sb);
      }
      return concatBytes(rb, sb);
    }
    toHex(format) {
      return bytesToHex(this.toBytes(format));
    }
  }
  const bits2int = ecdsaOpts.bits2int || function bits2int_def(bytes) {
    if (bytes.length > 8192)
      throw new Error("input is too large");
    const num2 = bytesToNumberBE(bytes);
    const delta = bytes.length * 8 - fnBits;
    return delta > 0 ? num2 >> BigInt(delta) : num2;
  };
  const bits2int_modN = ecdsaOpts.bits2int_modN || function bits2int_modN_def(bytes) {
    return Fn.create(bits2int(bytes));
  };
  const ORDER_MASK = bitMask(fnBits);
  function int2octets(num2) {
    aInRange("num < 2^" + fnBits, num2, _0n4, ORDER_MASK);
    return Fn.toBytes(num2);
  }
  function validateMsgAndHash(message, prehash) {
    abytes(message, void 0, "message");
    return prehash ? abytes(hash(message), void 0, "prehashed message") : message;
  }
  function prepSig(message, secretKey, opts) {
    const { lowS, prehash, extraEntropy } = validateSigOpts(opts, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    const h1int = bits2int_modN(message);
    const d = Fn.fromBytes(secretKey);
    if (!Fn.isValidNot0(d))
      throw new Error("invalid private key");
    const seedArgs = [int2octets(d), int2octets(h1int)];
    if (extraEntropy != null && extraEntropy !== false) {
      const e = extraEntropy === true ? randomBytes3(lengths.secretKey) : extraEntropy;
      seedArgs.push(abytes(e, void 0, "extraEntropy"));
    }
    const seed = concatBytes(...seedArgs);
    const m = h1int;
    function k2sig(kBytes) {
      const k = bits2int(kBytes);
      if (!Fn.isValidNot0(k))
        return;
      const ik = Fn.inv(k);
      const q = Point.BASE.multiply(k).toAffine();
      const r = Fn.create(q.x);
      if (r === _0n4)
        return;
      const s = Fn.create(ik * Fn.create(m + r * d));
      if (s === _0n4)
        return;
      let recovery = (q.x === r ? 0 : 2) | Number(q.y & _1n4);
      let normS = s;
      if (lowS && isBiggerThanHalfOrder(s)) {
        normS = Fn.neg(s);
        recovery ^= 1;
      }
      return new Signature(r, normS, hasLargeCofactor ? void 0 : recovery);
    }
    return { seed, k2sig };
  }
  function sign(message, secretKey, opts = {}) {
    const { seed, k2sig } = prepSig(message, secretKey, opts);
    const drbg = createHmacDrbg(hash.outputLen, Fn.BYTES, hmac2);
    const sig = drbg(seed, k2sig);
    return sig.toBytes(opts.format);
  }
  function verify2(signature, message, publicKey, opts = {}) {
    const { lowS, prehash, format } = validateSigOpts(opts, defaultSigOpts);
    publicKey = abytes(publicKey, void 0, "publicKey");
    message = validateMsgAndHash(message, prehash);
    if (!isBytes(signature)) {
      const end = signature instanceof Signature ? ", use sig.toBytes()" : "";
      throw new Error("verify expects Uint8Array signature" + end);
    }
    validateSigLength(signature, format);
    try {
      const sig = Signature.fromBytes(signature, format);
      const P = Point.fromBytes(publicKey);
      if (lowS && sig.hasHighS())
        return false;
      const { r, s } = sig;
      const h2 = bits2int_modN(message);
      const is = Fn.inv(s);
      const u1 = Fn.create(h2 * is);
      const u2 = Fn.create(r * is);
      const R = Point.BASE.multiplyUnsafe(u1).add(P.multiplyUnsafe(u2));
      if (R.is0())
        return false;
      const v = Fn.create(R.x);
      return v === r;
    } catch (e) {
      return false;
    }
  }
  function recoverPublicKey(signature, message, opts = {}) {
    const { prehash } = validateSigOpts(opts, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    return Signature.fromBytes(signature, "recovered").recoverPublicKey(message).toBytes();
  }
  return Object.freeze({
    keygen,
    getPublicKey: getPublicKey2,
    getSharedSecret,
    utils,
    lengths,
    Point,
    sign,
    verify: verify2,
    recoverPublicKey,
    Signature,
    hash
  });
}
function sqrtMod(y) {
  const P = secp256k1_CURVE.p;
  const _3n3 = BigInt(3), _6n = BigInt(6), _11n = BigInt(11), _22n = BigInt(22);
  const _23n = BigInt(23), _44n = BigInt(44), _88n = BigInt(88);
  const b2 = y * y * y % P;
  const b3 = b2 * b2 * y % P;
  const b6 = pow2(b3, _3n3, P) * b3 % P;
  const b9 = pow2(b6, _3n3, P) * b3 % P;
  const b11 = pow2(b9, _2n3, P) * b2 % P;
  const b22 = pow2(b11, _11n, P) * b11 % P;
  const b44 = pow2(b22, _22n, P) * b22 % P;
  const b88 = pow2(b44, _44n, P) * b44 % P;
  const b176 = pow2(b88, _88n, P) * b88 % P;
  const b220 = pow2(b176, _44n, P) * b44 % P;
  const b223 = pow2(b220, _3n3, P) * b3 % P;
  const t1 = pow2(b223, _23n, P) * b22 % P;
  const t2 = pow2(t1, _6n, P) * b2 % P;
  const root = pow2(t2, _2n3, P);
  if (!Fpk1.eql(Fpk1.sqr(root), y))
    throw new Error("Cannot find square root");
  return root;
}
function taggedHash(tag, ...messages) {
  let tagP = TAGGED_HASH_PREFIXES[tag];
  if (tagP === void 0) {
    const tagH = sha2562(asciiToBytes(tag));
    tagP = concatBytes(tagH, tagH);
    TAGGED_HASH_PREFIXES[tag] = tagP;
  }
  return sha2562(concatBytes(tagP, ...messages));
}
function schnorrGetExtPubKey(priv) {
  const { Fn, BASE } = Pointk1;
  const d_ = Fn.fromBytes(priv);
  const p = BASE.multiply(d_);
  const scalar = hasEven(p.y) ? d_ : Fn.neg(d_);
  return { scalar, bytes: pointToBytes(p) };
}
function lift_x(x) {
  const Fp = Fpk1;
  if (!Fp.isValidNot0(x))
    throw new Error("invalid x: Fail if x \u2265 p");
  const xx = Fp.create(x * x);
  const c = Fp.create(xx * x + BigInt(7));
  let y = Fp.sqrt(c);
  if (!hasEven(y))
    y = Fp.neg(y);
  const p = Pointk1.fromAffine({ x, y });
  p.assertValidity();
  return p;
}
function challenge(...args2) {
  return Pointk1.Fn.create(num(taggedHash("BIP0340/challenge", ...args2)));
}
function schnorrGetPublicKey(secretKey) {
  return schnorrGetExtPubKey(secretKey).bytes;
}
function schnorrSign(message, secretKey, auxRand = randomBytes(32)) {
  const { Fn } = Pointk1;
  const m = abytes(message, void 0, "message");
  const { bytes: px, scalar: d } = schnorrGetExtPubKey(secretKey);
  const a = abytes(auxRand, 32, "auxRand");
  const t = Fn.toBytes(d ^ num(taggedHash("BIP0340/aux", a)));
  const rand = taggedHash("BIP0340/nonce", t, px, m);
  const { bytes: rx, scalar: k } = schnorrGetExtPubKey(rand);
  const e = challenge(rx, px, m);
  const sig = new Uint8Array(64);
  sig.set(rx, 0);
  sig.set(Fn.toBytes(Fn.create(k + e * d)), 32);
  if (!schnorrVerify(sig, m, px))
    throw new Error("sign: Invalid signature produced");
  return sig;
}
function schnorrVerify(signature, message, publicKey) {
  const { Fp, Fn, BASE } = Pointk1;
  const sig = abytes(signature, 64, "signature");
  const m = abytes(message, void 0, "message");
  const pub = abytes(publicKey, 32, "publicKey");
  try {
    const P = lift_x(num(pub));
    const r = num(sig.subarray(0, 32));
    if (!Fp.isValidNot0(r))
      return false;
    const s = num(sig.subarray(32, 64));
    if (!Fn.isValidNot0(s))
      return false;
    const e = challenge(Fn.toBytes(r), pointToBytes(P), m);
    const R = BASE.multiplyUnsafe(s).add(P.multiplyUnsafe(Fn.neg(e)));
    const { x, y } = R.toAffine();
    if (R.is0() || !hasEven(y) || x !== r)
      return false;
    return true;
  } catch (error) {
    return false;
  }
}
function isHex32(input) {
  if (input.length !== 64)
    return false;
  for (let i2 = 0; i2 < 64; i2++) {
    let cc = input.charCodeAt(i2);
    if (isNaN(cc) || cc < 48 || cc > 102 || cc > 57 && cc < 97) {
      return false;
    }
  }
  return true;
}
function validateEvent(event) {
  if (!isRecord(event))
    return false;
  if (typeof event.kind !== "number")
    return false;
  if (typeof event.content !== "string")
    return false;
  if (typeof event.created_at !== "number")
    return false;
  if (typeof event.pubkey !== "string")
    return false;
  if (!isHex32(event.pubkey))
    return false;
  if (!Array.isArray(event.tags))
    return false;
  for (let i2 = 0; i2 < event.tags.length; i2++) {
    let tag = event.tags[i2];
    if (!Array.isArray(tag))
      return false;
    for (let j = 0; j < tag.length; j++) {
      if (typeof tag[j] !== "string")
        return false;
    }
  }
  return true;
}
function serializeEvent(evt) {
  if (!validateEvent(evt))
    throw new Error("can't serialize event with wrong or missing properties");
  return JSON.stringify([0, evt.pubkey, evt.created_at, evt.kind, evt.tags, evt.content]);
}
function getEventHash(event) {
  let eventHash = sha2562(utf8Encoder.encode(serializeEvent(event)));
  return bytesToHex(eventHash);
}
function isBytes2(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function abool2(b) {
  if (typeof b !== "boolean")
    throw new Error(`boolean expected, not ${b}`);
}
function anumber2(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("positive integer expected, got " + n);
}
function abytes2(value, length, title = "") {
  const bytes = isBytes2(value);
  const len = value?.length;
  const needsLen = length !== void 0;
  if (!bytes || needsLen && len !== length) {
    const prefix2 = title && `"${title}" `;
    const ofLen = needsLen ? ` of length ${length}` : "";
    const got = bytes ? `length=${len}` : `type=${typeof value}`;
    throw new Error(prefix2 + "expected Uint8Array" + ofLen + ", got " + got);
  }
  return value;
}
function aexists2(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput2(out, instance) {
  abytes2(out, void 0, "output");
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
function u32(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
function clean2(...arrays) {
  for (let i2 = 0; i2 < arrays.length; i2++) {
    arrays[i2].fill(0);
  }
}
function createView2(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
function checkOpts(defaults2, opts) {
  if (opts == null || typeof opts !== "object")
    throw new Error("options must be defined");
  const merged = Object.assign(defaults2, opts);
  return merged;
}
function equalBytes(a, b) {
  if (a.length !== b.length)
    return false;
  let diff = 0;
  for (let i2 = 0; i2 < a.length; i2++)
    diff |= a[i2] ^ b[i2];
  return diff === 0;
}
function getOutput(expectedLength, out, onlyAligned = true) {
  if (out === void 0)
    return new Uint8Array(expectedLength);
  if (out.length !== expectedLength)
    throw new Error('"output" expected Uint8Array of length ' + expectedLength + ", got: " + out.length);
  if (onlyAligned && !isAligned32(out))
    throw new Error("invalid output, must be aligned");
  return out;
}
function u64Lengths(dataLength, aadLength, isLE2) {
  abool2(isLE2);
  const num2 = new Uint8Array(16);
  const view = createView2(num2);
  view.setBigUint64(0, BigInt(aadLength), isLE2);
  view.setBigUint64(8, BigInt(dataLength), isLE2);
  return num2;
}
function isAligned32(bytes) {
  return bytes.byteOffset % 4 === 0;
}
function copyBytes2(bytes) {
  return Uint8Array.from(bytes);
}
function rotl(a, b) {
  return a << b | a >>> 32 - b;
}
function isAligned322(b) {
  return b.byteOffset % 4 === 0;
}
function runCipher(core, sigma, key, nonce, data, output, counter, rounds) {
  const len = data.length;
  const block = new Uint8Array(BLOCK_LEN);
  const b32 = u32(block);
  const isAligned = isAligned322(data) && isAligned322(output);
  const d32 = isAligned ? u32(data) : U32_EMPTY;
  const o32 = isAligned ? u32(output) : U32_EMPTY;
  for (let pos = 0; pos < len; counter++) {
    core(sigma, key, nonce, b32, counter, rounds);
    if (counter >= MAX_COUNTER)
      throw new Error("arx: counter overflow");
    const take = Math.min(BLOCK_LEN, len - pos);
    if (isAligned && take === BLOCK_LEN) {
      const pos32 = pos / 4;
      if (pos % 4 !== 0)
        throw new Error("arx: invalid block position");
      for (let j = 0, posj; j < BLOCK_LEN32; j++) {
        posj = pos32 + j;
        o32[posj] = d32[posj] ^ b32[j];
      }
      pos += BLOCK_LEN;
      continue;
    }
    for (let j = 0, posj; j < take; j++) {
      posj = pos + j;
      output[posj] = data[posj] ^ block[j];
    }
    pos += take;
  }
}
function createCipher(core, opts) {
  const { allowShortKeys, extendNonceFn, counterLength, counterRight, rounds } = checkOpts({ allowShortKeys: false, counterLength: 8, counterRight: false, rounds: 20 }, opts);
  if (typeof core !== "function")
    throw new Error("core must be a function");
  anumber2(counterLength);
  anumber2(rounds);
  abool2(counterRight);
  abool2(allowShortKeys);
  return (key, nonce, data, output, counter = 0) => {
    abytes2(key, void 0, "key");
    abytes2(nonce, void 0, "nonce");
    abytes2(data, void 0, "data");
    const len = data.length;
    if (output === void 0)
      output = new Uint8Array(len);
    abytes2(output, void 0, "output");
    anumber2(counter);
    if (counter < 0 || counter >= MAX_COUNTER)
      throw new Error("arx: counter overflow");
    if (output.length < len)
      throw new Error(`arx: output (${output.length}) is shorter than data (${len})`);
    const toClean = [];
    let l = key.length;
    let k;
    let sigma;
    if (l === 32) {
      toClean.push(k = copyBytes2(key));
      sigma = sigma32_32;
    } else if (l === 16 && allowShortKeys) {
      k = new Uint8Array(32);
      k.set(key);
      k.set(key, 16);
      sigma = sigma16_32;
      toClean.push(k);
    } else {
      abytes2(key, 32, "arx key");
      throw new Error("invalid key size");
    }
    if (!isAligned322(nonce))
      toClean.push(nonce = copyBytes2(nonce));
    const k32 = u32(k);
    if (extendNonceFn) {
      if (nonce.length !== 24)
        throw new Error(`arx: extended nonce must be 24 bytes`);
      extendNonceFn(sigma, k32, u32(nonce.subarray(0, 16)), k32);
      nonce = nonce.subarray(16);
    }
    const nonceNcLen = 16 - counterLength;
    if (nonceNcLen !== nonce.length)
      throw new Error(`arx: nonce must be ${nonceNcLen} or 16 bytes`);
    if (nonceNcLen !== 12) {
      const nc = new Uint8Array(12);
      nc.set(nonce, counterRight ? 0 : 12 - nonce.length);
      nonce = nc;
      toClean.push(nonce);
    }
    const n32 = u32(nonce);
    runCipher(core, sigma, k32, n32, data, output, counter, rounds);
    clean2(...toClean);
    return output;
  };
}
function u8to16(a, i2) {
  return a[i2++] & 255 | (a[i2++] & 255) << 8;
}
function wrapConstructorWithKey(hashCons) {
  const hashC = (msg, key) => hashCons(key).update(msg).digest();
  const tmp = hashCons(new Uint8Array(32));
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = (key) => hashCons(key);
  return hashC;
}
function chachaCore(s, k, n, out, cnt, rounds = 20) {
  let y00 = s[0], y01 = s[1], y02 = s[2], y03 = s[3], y04 = k[0], y05 = k[1], y06 = k[2], y07 = k[3], y08 = k[4], y09 = k[5], y10 = k[6], y11 = k[7], y12 = cnt, y13 = n[0], y14 = n[1], y15 = n[2];
  let x00 = y00, x01 = y01, x02 = y02, x03 = y03, x04 = y04, x05 = y05, x06 = y06, x07 = y07, x08 = y08, x09 = y09, x10 = y10, x11 = y11, x12 = y12, x13 = y13, x14 = y14, x15 = y15;
  for (let r = 0; r < rounds; r += 2) {
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 16);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 12);
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 8);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 7);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 16);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 12);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 8);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 7);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 16);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 12);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 8);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 7);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 16);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 12);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 8);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 7);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 16);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 12);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 8);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 7);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 16);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 12);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 8);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 7);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 16);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 12);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 8);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 7);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 16);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 12);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 8);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 7);
  }
  let oi = 0;
  out[oi++] = y00 + x00 | 0;
  out[oi++] = y01 + x01 | 0;
  out[oi++] = y02 + x02 | 0;
  out[oi++] = y03 + x03 | 0;
  out[oi++] = y04 + x04 | 0;
  out[oi++] = y05 + x05 | 0;
  out[oi++] = y06 + x06 | 0;
  out[oi++] = y07 + x07 | 0;
  out[oi++] = y08 + x08 | 0;
  out[oi++] = y09 + x09 | 0;
  out[oi++] = y10 + x10 | 0;
  out[oi++] = y11 + x11 | 0;
  out[oi++] = y12 + x12 | 0;
  out[oi++] = y13 + x13 | 0;
  out[oi++] = y14 + x14 | 0;
  out[oi++] = y15 + x15 | 0;
}
function hchacha(s, k, i2, out) {
  let x00 = s[0], x01 = s[1], x02 = s[2], x03 = s[3], x04 = k[0], x05 = k[1], x06 = k[2], x07 = k[3], x08 = k[4], x09 = k[5], x10 = k[6], x11 = k[7], x12 = i2[0], x13 = i2[1], x14 = i2[2], x15 = i2[3];
  for (let r = 0; r < 20; r += 2) {
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 16);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 12);
    x00 = x00 + x04 | 0;
    x12 = rotl(x12 ^ x00, 8);
    x08 = x08 + x12 | 0;
    x04 = rotl(x04 ^ x08, 7);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 16);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 12);
    x01 = x01 + x05 | 0;
    x13 = rotl(x13 ^ x01, 8);
    x09 = x09 + x13 | 0;
    x05 = rotl(x05 ^ x09, 7);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 16);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 12);
    x02 = x02 + x06 | 0;
    x14 = rotl(x14 ^ x02, 8);
    x10 = x10 + x14 | 0;
    x06 = rotl(x06 ^ x10, 7);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 16);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 12);
    x03 = x03 + x07 | 0;
    x15 = rotl(x15 ^ x03, 8);
    x11 = x11 + x15 | 0;
    x07 = rotl(x07 ^ x11, 7);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 16);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 12);
    x00 = x00 + x05 | 0;
    x15 = rotl(x15 ^ x00, 8);
    x10 = x10 + x15 | 0;
    x05 = rotl(x05 ^ x10, 7);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 16);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 12);
    x01 = x01 + x06 | 0;
    x12 = rotl(x12 ^ x01, 8);
    x11 = x11 + x12 | 0;
    x06 = rotl(x06 ^ x11, 7);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 16);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 12);
    x02 = x02 + x07 | 0;
    x13 = rotl(x13 ^ x02, 8);
    x08 = x08 + x13 | 0;
    x07 = rotl(x07 ^ x08, 7);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 16);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 12);
    x03 = x03 + x04 | 0;
    x14 = rotl(x14 ^ x03, 8);
    x09 = x09 + x14 | 0;
    x04 = rotl(x04 ^ x09, 7);
  }
  let oi = 0;
  out[oi++] = x00;
  out[oi++] = x01;
  out[oi++] = x02;
  out[oi++] = x03;
  out[oi++] = x12;
  out[oi++] = x13;
  out[oi++] = x14;
  out[oi++] = x15;
}
function computeTag(fn, key, nonce, ciphertext, AAD) {
  if (AAD !== void 0)
    abytes2(AAD, void 0, "AAD");
  const authKey = fn(key, nonce, ZEROS32);
  const lengths = u64Lengths(ciphertext.length, AAD ? AAD.length : 0, true);
  const h2 = poly1305.create(authKey);
  if (AAD)
    updatePadded(h2, AAD);
  updatePadded(h2, ciphertext);
  h2.update(lengths);
  const res = h2.digest();
  clean2(authKey, lengths);
  return res;
}
function extract(hash, ikm, salt) {
  ahash(hash);
  if (salt === void 0)
    salt = new Uint8Array(hash.outputLen);
  return hmac(hash, salt, ikm);
}
function expand(hash, prk, info, length = 32) {
  ahash(hash);
  anumber(length, "length");
  const olen = hash.outputLen;
  if (length > 255 * olen)
    throw new Error("Length must be <= 255*HashLen");
  const blocks = Math.ceil(length / olen);
  if (info === void 0)
    info = EMPTY_BUFFER;
  else
    abytes(info, void 0, "info");
  const okm = new Uint8Array(blocks * olen);
  const HMAC = hmac.create(hash, prk);
  const HMACTmp = HMAC._cloneInto();
  const T = new Uint8Array(HMAC.outputLen);
  for (let counter = 0; counter < blocks; counter++) {
    HKDF_COUNTER[0] = counter + 1;
    HMACTmp.update(counter === 0 ? EMPTY_BUFFER : T).update(info).update(HKDF_COUNTER).digestInto(T);
    okm.set(T, olen * counter);
    HMAC._cloneInto(HMACTmp);
  }
  HMAC.destroy();
  HMACTmp.destroy();
  clean(T, HKDF_COUNTER);
  return okm.slice(0, length);
}
function isBytes3(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function abytes3(b) {
  if (!isBytes3(b))
    throw new Error("Uint8Array expected");
}
function isArrayOf(isString, arr) {
  if (!Array.isArray(arr))
    return false;
  if (arr.length === 0)
    return true;
  if (isString) {
    return arr.every((item) => typeof item === "string");
  } else {
    return arr.every((item) => Number.isSafeInteger(item));
  }
}
function afn(input) {
  if (typeof input !== "function")
    throw new Error("function expected");
  return true;
}
function astr(label, input) {
  if (typeof input !== "string")
    throw new Error(`${label}: string expected`);
  return true;
}
function anumber3(n) {
  if (!Number.isSafeInteger(n))
    throw new Error(`invalid integer: ${n}`);
}
function aArr(input) {
  if (!Array.isArray(input))
    throw new Error("array expected");
}
function astrArr(label, input) {
  if (!isArrayOf(true, input))
    throw new Error(`${label}: array of strings expected`);
}
function anumArr(label, input) {
  if (!isArrayOf(false, input))
    throw new Error(`${label}: array of numbers expected`);
}
// @__NO_SIDE_EFFECTS__
function chain(...args2) {
  const id = (a) => a;
  const wrap2 = (a, b) => (c) => a(b(c));
  const encode = args2.map((x) => x.encode).reduceRight(wrap2, id);
  const decode22 = args2.map((x) => x.decode).reduce(wrap2, id);
  return { encode, decode: decode22 };
}
// @__NO_SIDE_EFFECTS__
function alphabet(letters) {
  const lettersA = typeof letters === "string" ? letters.split("") : letters;
  const len = lettersA.length;
  astrArr("alphabet", lettersA);
  const indexes = new Map(lettersA.map((l, i2) => [l, i2]));
  return {
    encode: (digits) => {
      aArr(digits);
      return digits.map((i2) => {
        if (!Number.isSafeInteger(i2) || i2 < 0 || i2 >= len)
          throw new Error(`alphabet.encode: digit index outside alphabet "${i2}". Allowed: ${letters}`);
        return lettersA[i2];
      });
    },
    decode: (input) => {
      aArr(input);
      return input.map((letter) => {
        astr("alphabet.decode", letter);
        const i2 = indexes.get(letter);
        if (i2 === void 0)
          throw new Error(`Unknown letter: "${letter}". Allowed: ${letters}`);
        return i2;
      });
    }
  };
}
// @__NO_SIDE_EFFECTS__
function join(separator = "") {
  astr("join", separator);
  return {
    encode: (from) => {
      astrArr("join.decode", from);
      return from.join(separator);
    },
    decode: (to) => {
      astr("join.decode", to);
      return to.split(separator);
    }
  };
}
// @__NO_SIDE_EFFECTS__
function padding(bits, chr = "=") {
  anumber3(bits);
  astr("padding", chr);
  return {
    encode(data) {
      astrArr("padding.encode", data);
      while (data.length * bits % 8)
        data.push(chr);
      return data;
    },
    decode(input) {
      astrArr("padding.decode", input);
      let end = input.length;
      if (end * bits % 8)
        throw new Error("padding: invalid, string should have whole number of bytes");
      for (; end > 0 && input[end - 1] === chr; end--) {
        const last = end - 1;
        const byte = last * bits;
        if (byte % 8 === 0)
          throw new Error("padding: invalid, string has too much padding");
      }
      return input.slice(0, end);
    }
  };
}
function convertRadix2(data, from, to, padding2) {
  aArr(data);
  if (from <= 0 || from > 32)
    throw new Error(`convertRadix2: wrong from=${from}`);
  if (to <= 0 || to > 32)
    throw new Error(`convertRadix2: wrong to=${to}`);
  if (/* @__PURE__ */ radix2carry(from, to) > 32) {
    throw new Error(`convertRadix2: carry overflow from=${from} to=${to} carryBits=${/* @__PURE__ */ radix2carry(from, to)}`);
  }
  let carry = 0;
  let pos = 0;
  const max = powers[from];
  const mask = powers[to] - 1;
  const res = [];
  for (const n of data) {
    anumber3(n);
    if (n >= max)
      throw new Error(`convertRadix2: invalid data word=${n} from=${from}`);
    carry = carry << from | n;
    if (pos + from > 32)
      throw new Error(`convertRadix2: carry overflow pos=${pos} from=${from}`);
    pos += from;
    for (; pos >= to; pos -= to)
      res.push((carry >> pos - to & mask) >>> 0);
    const pow = powers[pos];
    if (pow === void 0)
      throw new Error("invalid carry");
    carry &= pow - 1;
  }
  carry = carry << to - pos & mask;
  if (!padding2 && pos >= from)
    throw new Error("Excess padding");
  if (!padding2 && carry > 0)
    throw new Error(`Non-zero padding: ${carry}`);
  if (padding2 && pos > 0)
    res.push(carry >>> 0);
  return res;
}
// @__NO_SIDE_EFFECTS__
function radix2(bits, revPadding = false) {
  anumber3(bits);
  if (bits <= 0 || bits > 32)
    throw new Error("radix2: bits should be in (0..32]");
  if (/* @__PURE__ */ radix2carry(8, bits) > 32 || /* @__PURE__ */ radix2carry(bits, 8) > 32)
    throw new Error("radix2: carry overflow");
  return {
    encode: (bytes) => {
      if (!isBytes3(bytes))
        throw new Error("radix2.encode input should be Uint8Array");
      return convertRadix2(Array.from(bytes), 8, bits, !revPadding);
    },
    decode: (digits) => {
      anumArr("radix2.decode", digits);
      return Uint8Array.from(convertRadix2(digits, bits, 8, revPadding));
    }
  };
}
function unsafeWrapper(fn) {
  afn(fn);
  return function(...args2) {
    try {
      return fn.apply(null, args2);
    } catch (e) {
    }
  };
}
function bech32Polymod(pre) {
  const b = pre >> 25;
  let chk = (pre & 33554431) << 5;
  for (let i2 = 0; i2 < POLYMOD_GENERATORS.length; i2++) {
    if ((b >> i2 & 1) === 1)
      chk ^= POLYMOD_GENERATORS[i2];
  }
  return chk;
}
function bechChecksum(prefix2, words, encodingConst = 1) {
  const len = prefix2.length;
  let chk = 1;
  for (let i2 = 0; i2 < len; i2++) {
    const c = prefix2.charCodeAt(i2);
    if (c < 33 || c > 126)
      throw new Error(`Invalid prefix (${prefix2})`);
    chk = bech32Polymod(chk) ^ c >> 5;
  }
  chk = bech32Polymod(chk);
  for (let i2 = 0; i2 < len; i2++)
    chk = bech32Polymod(chk) ^ prefix2.charCodeAt(i2) & 31;
  for (let v of words)
    chk = bech32Polymod(chk) ^ v;
  for (let i2 = 0; i2 < 6; i2++)
    chk = bech32Polymod(chk);
  chk ^= encodingConst;
  return BECH_ALPHABET.encode(convertRadix2([chk % powers[30]], 30, 5, false));
}
// @__NO_SIDE_EFFECTS__
function genBech32(encoding) {
  const ENCODING_CONST = encoding === "bech32" ? 1 : 734539939;
  const _words = /* @__PURE__ */ radix2(5);
  const fromWords = _words.decode;
  const toWords = _words.encode;
  const fromWordsUnsafe = unsafeWrapper(fromWords);
  function encode(prefix2, words, limit = 90) {
    astr("bech32.encode prefix", prefix2);
    if (isBytes3(words))
      words = Array.from(words);
    anumArr("bech32.encode", words);
    const plen = prefix2.length;
    if (plen === 0)
      throw new TypeError(`Invalid prefix length ${plen}`);
    const actualLength = plen + 7 + words.length;
    if (limit !== false && actualLength > limit)
      throw new TypeError(`Length ${actualLength} exceeds limit ${limit}`);
    const lowered = prefix2.toLowerCase();
    const sum = bechChecksum(lowered, words, ENCODING_CONST);
    return `${lowered}1${BECH_ALPHABET.encode(words)}${sum}`;
  }
  function decode22(str, limit = 90) {
    astr("bech32.decode input", str);
    const slen = str.length;
    if (slen < 8 || limit !== false && slen > limit)
      throw new TypeError(`invalid string length: ${slen} (${str}). Expected (8..${limit})`);
    const lowered = str.toLowerCase();
    if (str !== lowered && str !== str.toUpperCase())
      throw new Error(`String must be lowercase or uppercase`);
    const sepIndex = lowered.lastIndexOf("1");
    if (sepIndex === 0 || sepIndex === -1)
      throw new Error(`Letter "1" must be present between prefix and data only`);
    const prefix2 = lowered.slice(0, sepIndex);
    const data = lowered.slice(sepIndex + 1);
    if (data.length < 6)
      throw new Error("Data must be at least 6 characters long");
    const words = BECH_ALPHABET.decode(data).slice(0, -6);
    const sum = bechChecksum(prefix2, words, ENCODING_CONST);
    if (!data.endsWith(sum))
      throw new Error(`Invalid checksum in ${str}: expected "${sum}"`);
    return { prefix: prefix2, words };
  }
  const decodeUnsafe = unsafeWrapper(decode22);
  function decodeToBytes(str) {
    const { prefix: prefix2, words } = decode22(str, false);
    return { prefix: prefix2, words, bytes: fromWords(words) };
  }
  function encodeFromBytes(prefix2, bytes) {
    return encode(prefix2, toWords(bytes));
  }
  return {
    encode,
    decode: decode22,
    encodeFromBytes,
    decodeToBytes,
    decodeUnsafe,
    fromWords,
    fromWordsUnsafe,
    toWords
  };
}
function getConversationKey(privkeyA, pubkeyB) {
  const sharedX = secp256k1.getSharedSecret(privkeyA, hexToBytes("02" + pubkeyB)).subarray(1, 33);
  return extract(sha2562, sharedX, utf8Encoder2.encode("nip44-v2"));
}
function getMessageKeys(conversationKey, nonce) {
  const keys = expand(sha2562, conversationKey, nonce, 76);
  return {
    chacha_key: keys.subarray(0, 32),
    chacha_nonce: keys.subarray(32, 44),
    hmac_key: keys.subarray(44, 76)
  };
}
function calcPaddedLen(len) {
  if (!Number.isSafeInteger(len) || len < 1)
    throw new Error("expected positive integer");
  if (len <= 32)
    return 32;
  const nextPower = 2 ** (Math.floor(Math.log2(len - 1)) + 1);
  const chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((len - 1) / chunk) + 1);
}
function writeU16BE(num2) {
  if (!Number.isSafeInteger(num2) || num2 < minPlaintextSize || num2 > 65535)
    throw new Error("invalid plaintext size: must be between 1 and 65535 bytes");
  const arr = new Uint8Array(2);
  new DataView(arr.buffer).setUint16(0, num2, false);
  return arr;
}
function writeU32BE(num2) {
  if (!Number.isSafeInteger(num2) || num2 < extendedPrefixThreshold || num2 > maxPlaintextSize)
    throw new Error("invalid plaintext size: must be between 65536 and 4294967295 bytes");
  const arr = new Uint8Array(4);
  new DataView(arr.buffer).setUint32(0, num2, false);
  return arr;
}
function pad2(plaintext) {
  const unpadded = utf8Encoder2.encode(plaintext);
  const unpaddedLen = unpadded.length;
  if (unpaddedLen < minPlaintextSize || unpaddedLen > maxPlaintextSize)
    throw new Error("invalid plaintext size: must be between 1 and 4294967295 bytes");
  const prefix2 = unpaddedLen >= extendedPrefixThreshold ? concatBytes(new Uint8Array([0, 0]), writeU32BE(unpaddedLen)) : writeU16BE(unpaddedLen);
  const suffix = new Uint8Array(calcPaddedLen(unpaddedLen) - unpaddedLen);
  return concatBytes(prefix2, unpadded, suffix);
}
function unpad(padded) {
  const dv = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const firstTwo = dv.getUint16(0);
  let unpaddedLen;
  let prefixLen;
  if (firstTwo === 0) {
    unpaddedLen = dv.getUint32(2);
    if (unpaddedLen < extendedPrefixThreshold)
      throw new Error("invalid padding");
    prefixLen = 6;
  } else {
    unpaddedLen = firstTwo;
    prefixLen = 2;
  }
  const unpadded = padded.subarray(prefixLen, prefixLen + unpaddedLen);
  if (unpaddedLen < minPlaintextSize || unpaddedLen > maxPlaintextSize || unpadded.length !== unpaddedLen || padded.length !== prefixLen + calcPaddedLen(unpaddedLen))
    throw new Error("invalid padding");
  return utf8Decoder2.decode(unpadded);
}
function hmacAad(key, message, aad) {
  if (aad.length !== 32)
    throw new Error("AAD associated data must be 32 bytes");
  const combined = concatBytes(aad, message);
  return hmac(sha2562, key, combined);
}
function decodePayload(payload) {
  if (typeof payload !== "string")
    throw new Error("payload must be a valid string");
  const plen = payload.length;
  if (plen < 132)
    throw new Error("invalid payload length: " + plen);
  if (payload[0] === "#")
    throw new Error("unknown encryption version");
  let data;
  try {
    data = base64.decode(payload);
  } catch (error) {
    throw new Error("invalid base64: " + error.message);
  }
  const dlen = data.length;
  if (dlen < 99)
    throw new Error("invalid data length: " + dlen);
  const vers = data[0];
  if (vers !== 2)
    throw new Error("unknown encryption version " + vers);
  return {
    nonce: data.subarray(1, 33),
    ciphertext: data.subarray(33, -32),
    mac: data.subarray(-32)
  };
}
function encrypt(plaintext, conversationKey, nonce = randomBytes(32)) {
  const { chacha_key, chacha_nonce, hmac_key } = getMessageKeys(conversationKey, nonce);
  const padded = pad2(plaintext);
  const ciphertext = chacha20(chacha_key, chacha_nonce, padded);
  const mac = hmacAad(hmac_key, ciphertext, nonce);
  return base64.encode(concatBytes(new Uint8Array([2]), nonce, ciphertext, mac));
}
function decrypt(payload, conversationKey) {
  const { nonce, ciphertext, mac } = decodePayload(payload);
  const { chacha_key, chacha_nonce, hmac_key } = getMessageKeys(conversationKey, nonce);
  const calculatedMac = hmacAad(hmac_key, ciphertext, nonce);
  if (!equalBytes(calculatedMac, mac))
    throw new Error("invalid MAC");
  const padded = chacha20(chacha_key, chacha_nonce, ciphertext);
  return unpad(padded);
}
function integerToUint8Array(number) {
  const uint8Array = new Uint8Array(4);
  uint8Array[0] = number >> 24 & 255;
  uint8Array[1] = number >> 16 & 255;
  uint8Array[2] = number >> 8 & 255;
  uint8Array[3] = number & 255;
  return uint8Array;
}
function decodeNostrURI(nip19code) {
  try {
    if (nip19code.startsWith("nostr:"))
      nip19code = nip19code.substring(6);
    return decode(nip19code);
  } catch (_err) {
    return { type: "invalid", data: null };
  }
}
function decode(code) {
  let { prefix: prefix2, words } = bech32.decode(code, Bech32MaxSize);
  let data = new Uint8Array(bech32.fromWords(words));
  switch (prefix2) {
    case "nprofile": {
      let tlv = parseTLV(data);
      if (!tlv[0]?.[0])
        throw new Error("missing TLV 0 for nprofile");
      if (tlv[0][0].length !== 32)
        throw new Error("TLV 0 should be 32 bytes");
      return {
        type: "nprofile",
        data: {
          pubkey: bytesToHex(tlv[0][0]),
          relays: tlv[1] ? tlv[1].map((d) => utf8Decoder3.decode(d)) : []
        }
      };
    }
    case "nevent": {
      let tlv = parseTLV(data);
      if (!tlv[0]?.[0])
        throw new Error("missing TLV 0 for nevent");
      if (tlv[0][0].length !== 32)
        throw new Error("TLV 0 should be 32 bytes");
      if (tlv[2] && tlv[2][0].length !== 32)
        throw new Error("TLV 2 should be 32 bytes");
      if (tlv[3] && tlv[3][0].length !== 4)
        throw new Error("TLV 3 should be 4 bytes");
      return {
        type: "nevent",
        data: {
          id: bytesToHex(tlv[0][0]),
          relays: tlv[1] ? tlv[1].map((d) => utf8Decoder3.decode(d)) : [],
          author: tlv[2]?.[0] ? bytesToHex(tlv[2][0]) : void 0,
          kind: tlv[3]?.[0] ? parseInt(bytesToHex(tlv[3][0]), 16) : void 0
        }
      };
    }
    case "naddr": {
      let tlv = parseTLV(data);
      if (!tlv[0]?.[0])
        throw new Error("missing TLV 0 for naddr");
      if (!tlv[2]?.[0])
        throw new Error("missing TLV 2 for naddr");
      if (tlv[2][0].length !== 32)
        throw new Error("TLV 2 should be 32 bytes");
      if (!tlv[3]?.[0])
        throw new Error("missing TLV 3 for naddr");
      if (tlv[3][0].length !== 4)
        throw new Error("TLV 3 should be 4 bytes");
      return {
        type: "naddr",
        data: {
          identifier: utf8Decoder3.decode(tlv[0][0]),
          pubkey: bytesToHex(tlv[2][0]),
          kind: parseInt(bytesToHex(tlv[3][0]), 16),
          relays: tlv[1] ? tlv[1].map((d) => utf8Decoder3.decode(d)) : []
        }
      };
    }
    case "nsec":
      return { type: prefix2, data };
    case "npub":
    case "note":
      return { type: prefix2, data: bytesToHex(data) };
    default:
      throw new Error(`unknown prefix ${prefix2}`);
  }
}
function parseTLV(data) {
  let result = {};
  let rest = data;
  while (rest.length > 0) {
    if (rest.length < 2)
      throw new Error("not enough data to read TLV");
    let t = rest[0];
    let l = rest[1];
    let v = rest.slice(2, 2 + l);
    rest = rest.slice(2 + l);
    if (v.length < l)
      throw new Error(`not enough data to read on TLV ${t}`);
    result[t] = result[t] || [];
    result[t].push(v);
  }
  return result;
}
function nsecEncode(key) {
  return encodeBytes("nsec", key);
}
function npubEncode(hex) {
  return encodeBytes("npub", hexToBytes(hex));
}
function noteEncode(hex) {
  return encodeBytes("note", hexToBytes(hex));
}
function encodeBech32(prefix2, data) {
  let words = bech32.toWords(data);
  return bech32.encode(prefix2, words, Bech32MaxSize);
}
function encodeBytes(prefix2, bytes) {
  return encodeBech32(prefix2, bytes);
}
function nprofileEncode(profile) {
  let data = encodeTLV({
    0: [hexToBytes(profile.pubkey)],
    1: (profile.relays || []).map((url2) => utf8Encoder3.encode(url2))
  });
  return encodeBech32("nprofile", data);
}
function neventEncode(event) {
  let kindArray;
  if (event.kind !== void 0) {
    kindArray = integerToUint8Array(event.kind);
  }
  let data = encodeTLV({
    0: [hexToBytes(event.id)],
    1: (event.relays || []).map((url2) => utf8Encoder3.encode(url2)),
    2: event.author ? [hexToBytes(event.author)] : [],
    3: kindArray ? [new Uint8Array(kindArray)] : []
  });
  return encodeBech32("nevent", data);
}
function naddrEncode(addr) {
  let kind = new ArrayBuffer(4);
  new DataView(kind).setUint32(0, addr.kind, false);
  let data = encodeTLV({
    0: [utf8Encoder3.encode(addr.identifier)],
    1: (addr.relays || []).map((url2) => utf8Encoder3.encode(url2)),
    2: [hexToBytes(addr.pubkey)],
    3: [new Uint8Array(kind)]
  });
  return encodeBech32("naddr", data);
}
function encodeTLV(tlv) {
  let entries = [];
  Object.entries(tlv).reverse().forEach(([t, vs]) => {
    vs.forEach((v) => {
      if (v.length > 255)
        throw new Error(`TLV ${t} value is too long (${v.length} bytes, max 255)`);
      let entry = new Uint8Array(v.length + 2);
      entry.set([parseInt(t)], 0);
      entry.set([v.length], 1);
      entry.set(v, 2);
      entries.push(entry);
    });
  });
  return concatBytes(...entries);
}
var __defProp2, __export2, hasHexBuiltin, hexes, asciis, oidNist, HashMD, SHA256_IV, SHA256_K, SHA256_W, SHA2_32B, _SHA256, sha2562, _0n, _1n, isPosBig, bitMask, _0n2, _1n2, _2n, _3n, _4n, _5n, _7n, _8n, _9n, _16n, FIELD_FIELDS, _Field, _0n3, _1n3, pointPrecomputes, pointWindowSizes, wNAF, _HMAC, hmac, divNearest, DERErr, DER, _0n4, _1n4, _2n2, _3n2, _4n2, secp256k1_CURVE, secp256k1_ENDO, _0n5, _2n3, Fpk1, Pointk1, secp256k1, TAGGED_HASH_PREFIXES, pointToBytes, hasEven, num, schnorr, utf8Decoder, utf8Encoder, verifiedSymbol, isRecord, JS, i, generateSecretKey, getPublicKey, finalizeEvent, verifyEvent, nip44_exports, isLE, wrapCipher, encodeStr, sigma16, sigma32, sigma16_32, sigma32_32, BLOCK_LEN, BLOCK_LEN32, MAX_COUNTER, U32_EMPTY, Poly1305, poly1305, chacha20, xchacha20, ZEROS16, updatePadded, ZEROS32, _poly1305_aead, chacha20poly1305, xchacha20poly1305, HKDF_COUNTER, EMPTY_BUFFER, gcd, radix2carry, powers, hasBase64Builtin, decodeBase64Builtin, base64, BECH_ALPHABET, POLYMOD_GENERATORS, bech32, utf8Decoder2, utf8Encoder2, minPlaintextSize, maxPlaintextSize, extendedPrefixThreshold, v2, nip19_exports, utf8Decoder3, utf8Encoder3, NostrTypeGuard, Bech32MaxSize, BECH32_REGEX;
var init_nostr_tools = __esm({
  "os/chat/vendor/nostr-tools.js"() {
    __defProp2 = Object.defineProperty;
    __export2 = (target, all) => {
      for (var name in all)
        __defProp2(target, name, { get: all[name], enumerable: true });
    };
    hasHexBuiltin = /* @__PURE__ */ (() => (
      // @ts-ignore
      typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
    ))();
    hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i2) => i2.toString(16).padStart(2, "0"));
    asciis = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
    oidNist = (suffix) => ({
      oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
    });
    HashMD = class {
      blockLen;
      outputLen;
      padOffset;
      isLE;
      // For partial updates less than block size
      buffer;
      view;
      finished = false;
      length = 0;
      pos = 0;
      destroyed = false;
      constructor(blockLen, outputLen, padOffset, isLE2) {
        this.blockLen = blockLen;
        this.outputLen = outputLen;
        this.padOffset = padOffset;
        this.isLE = isLE2;
        this.buffer = new Uint8Array(blockLen);
        this.view = createView(this.buffer);
      }
      update(data) {
        aexists(this);
        abytes(data);
        const { view, buffer, blockLen } = this;
        const len = data.length;
        for (let pos = 0; pos < len; ) {
          const take = Math.min(blockLen - this.pos, len - pos);
          if (take === blockLen) {
            const dataView = createView(data);
            for (; blockLen <= len - pos; pos += blockLen)
              this.process(dataView, pos);
            continue;
          }
          buffer.set(data.subarray(pos, pos + take), this.pos);
          this.pos += take;
          pos += take;
          if (this.pos === blockLen) {
            this.process(view, 0);
            this.pos = 0;
          }
        }
        this.length += data.length;
        this.roundClean();
        return this;
      }
      digestInto(out) {
        aexists(this);
        aoutput(out, this);
        this.finished = true;
        const { buffer, view, blockLen, isLE: isLE2 } = this;
        let { pos } = this;
        buffer[pos++] = 128;
        clean(this.buffer.subarray(pos));
        if (this.padOffset > blockLen - pos) {
          this.process(view, 0);
          pos = 0;
        }
        for (let i2 = pos; i2 < blockLen; i2++)
          buffer[i2] = 0;
        view.setBigUint64(blockLen - 8, BigInt(this.length * 8), isLE2);
        this.process(view, 0);
        const oview = createView(out);
        const len = this.outputLen;
        if (len % 4)
          throw new Error("_sha2: outputLen must be aligned to 32bit");
        const outLen = len / 4;
        const state = this.get();
        if (outLen > state.length)
          throw new Error("_sha2: outputLen bigger than state");
        for (let i2 = 0; i2 < outLen; i2++)
          oview.setUint32(4 * i2, state[i2], isLE2);
      }
      digest() {
        const { buffer, outputLen } = this;
        this.digestInto(buffer);
        const res = buffer.slice(0, outputLen);
        this.destroy();
        return res;
      }
      _cloneInto(to) {
        to ||= new this.constructor();
        to.set(...this.get());
        const { blockLen, buffer, length, finished, destroyed, pos } = this;
        to.destroyed = destroyed;
        to.finished = finished;
        to.length = length;
        to.pos = pos;
        if (length % blockLen)
          to.buffer.set(buffer);
        return to;
      }
      clone() {
        return this._cloneInto();
      }
    };
    SHA256_IV = /* @__PURE__ */ Uint32Array.from([
      1779033703,
      3144134277,
      1013904242,
      2773480762,
      1359893119,
      2600822924,
      528734635,
      1541459225
    ]);
    SHA256_K = /* @__PURE__ */ Uint32Array.from([
      1116352408,
      1899447441,
      3049323471,
      3921009573,
      961987163,
      1508970993,
      2453635748,
      2870763221,
      3624381080,
      310598401,
      607225278,
      1426881987,
      1925078388,
      2162078206,
      2614888103,
      3248222580,
      3835390401,
      4022224774,
      264347078,
      604807628,
      770255983,
      1249150122,
      1555081692,
      1996064986,
      2554220882,
      2821834349,
      2952996808,
      3210313671,
      3336571891,
      3584528711,
      113926993,
      338241895,
      666307205,
      773529912,
      1294757372,
      1396182291,
      1695183700,
      1986661051,
      2177026350,
      2456956037,
      2730485921,
      2820302411,
      3259730800,
      3345764771,
      3516065817,
      3600352804,
      4094571909,
      275423344,
      430227734,
      506948616,
      659060556,
      883997877,
      958139571,
      1322822218,
      1537002063,
      1747873779,
      1955562222,
      2024104815,
      2227730452,
      2361852424,
      2428436474,
      2756734187,
      3204031479,
      3329325298
    ]);
    SHA256_W = /* @__PURE__ */ new Uint32Array(64);
    SHA2_32B = class extends HashMD {
      constructor(outputLen) {
        super(64, outputLen, 8, false);
      }
      get() {
        const { A, B, C, D, E, F, G, H } = this;
        return [A, B, C, D, E, F, G, H];
      }
      // prettier-ignore
      set(A, B, C, D, E, F, G, H) {
        this.A = A | 0;
        this.B = B | 0;
        this.C = C | 0;
        this.D = D | 0;
        this.E = E | 0;
        this.F = F | 0;
        this.G = G | 0;
        this.H = H | 0;
      }
      process(view, offset) {
        for (let i2 = 0; i2 < 16; i2++, offset += 4)
          SHA256_W[i2] = view.getUint32(offset, false);
        for (let i2 = 16; i2 < 64; i2++) {
          const W15 = SHA256_W[i2 - 15];
          const W2 = SHA256_W[i2 - 2];
          const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
          const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
          SHA256_W[i2] = s1 + SHA256_W[i2 - 7] + s0 + SHA256_W[i2 - 16] | 0;
        }
        let { A, B, C, D, E, F, G, H } = this;
        for (let i2 = 0; i2 < 64; i2++) {
          const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
          const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i2] + SHA256_W[i2] | 0;
          const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
          const T2 = sigma0 + Maj(A, B, C) | 0;
          H = G;
          G = F;
          F = E;
          E = D + T1 | 0;
          D = C;
          C = B;
          B = A;
          A = T1 + T2 | 0;
        }
        A = A + this.A | 0;
        B = B + this.B | 0;
        C = C + this.C | 0;
        D = D + this.D | 0;
        E = E + this.E | 0;
        F = F + this.F | 0;
        G = G + this.G | 0;
        H = H + this.H | 0;
        this.set(A, B, C, D, E, F, G, H);
      }
      roundClean() {
        clean(SHA256_W);
      }
      destroy() {
        this.set(0, 0, 0, 0, 0, 0, 0, 0);
        clean(this.buffer);
      }
    };
    _SHA256 = class extends SHA2_32B {
      // We cannot use array here since array allows indexing by variable
      // which means optimizer/compiler cannot use registers.
      A = SHA256_IV[0] | 0;
      B = SHA256_IV[1] | 0;
      C = SHA256_IV[2] | 0;
      D = SHA256_IV[3] | 0;
      E = SHA256_IV[4] | 0;
      F = SHA256_IV[5] | 0;
      G = SHA256_IV[6] | 0;
      H = SHA256_IV[7] | 0;
      constructor() {
        super(32);
      }
    };
    sha2562 = /* @__PURE__ */ createHasher(
      () => new _SHA256(),
      /* @__PURE__ */ oidNist(1)
    );
    _0n = /* @__PURE__ */ BigInt(0);
    _1n = /* @__PURE__ */ BigInt(1);
    isPosBig = (n) => typeof n === "bigint" && _0n <= n;
    bitMask = (n) => (_1n << BigInt(n)) - _1n;
    _0n2 = /* @__PURE__ */ BigInt(0);
    _1n2 = /* @__PURE__ */ BigInt(1);
    _2n = /* @__PURE__ */ BigInt(2);
    _3n = /* @__PURE__ */ BigInt(3);
    _4n = /* @__PURE__ */ BigInt(4);
    _5n = /* @__PURE__ */ BigInt(5);
    _7n = /* @__PURE__ */ BigInt(7);
    _8n = /* @__PURE__ */ BigInt(8);
    _9n = /* @__PURE__ */ BigInt(9);
    _16n = /* @__PURE__ */ BigInt(16);
    FIELD_FIELDS = [
      "create",
      "isValid",
      "is0",
      "neg",
      "inv",
      "sqrt",
      "sqr",
      "eql",
      "add",
      "sub",
      "mul",
      "pow",
      "div",
      "addN",
      "subN",
      "mulN",
      "sqrN"
    ];
    _Field = class {
      ORDER;
      BITS;
      BYTES;
      isLE;
      ZERO = _0n2;
      ONE = _1n2;
      _lengths;
      _sqrt;
      // cached sqrt
      _mod;
      constructor(ORDER, opts = {}) {
        if (ORDER <= _0n2)
          throw new Error("invalid field: expected ORDER > 0, got " + ORDER);
        let _nbitLength = void 0;
        this.isLE = false;
        if (opts != null && typeof opts === "object") {
          if (typeof opts.BITS === "number")
            _nbitLength = opts.BITS;
          if (typeof opts.sqrt === "function")
            this.sqrt = opts.sqrt;
          if (typeof opts.isLE === "boolean")
            this.isLE = opts.isLE;
          if (opts.allowedLengths)
            this._lengths = opts.allowedLengths?.slice();
          if (typeof opts.modFromBytes === "boolean")
            this._mod = opts.modFromBytes;
        }
        const { nBitLength, nByteLength } = nLength(ORDER, _nbitLength);
        if (nByteLength > 2048)
          throw new Error("invalid field: expected ORDER of <= 2048 bytes");
        this.ORDER = ORDER;
        this.BITS = nBitLength;
        this.BYTES = nByteLength;
        this._sqrt = void 0;
        Object.preventExtensions(this);
      }
      create(num2) {
        return mod(num2, this.ORDER);
      }
      isValid(num2) {
        if (typeof num2 !== "bigint")
          throw new Error("invalid field element: expected bigint, got " + typeof num2);
        return _0n2 <= num2 && num2 < this.ORDER;
      }
      is0(num2) {
        return num2 === _0n2;
      }
      // is valid and invertible
      isValidNot0(num2) {
        return !this.is0(num2) && this.isValid(num2);
      }
      isOdd(num2) {
        return (num2 & _1n2) === _1n2;
      }
      neg(num2) {
        return mod(-num2, this.ORDER);
      }
      eql(lhs, rhs) {
        return lhs === rhs;
      }
      sqr(num2) {
        return mod(num2 * num2, this.ORDER);
      }
      add(lhs, rhs) {
        return mod(lhs + rhs, this.ORDER);
      }
      sub(lhs, rhs) {
        return mod(lhs - rhs, this.ORDER);
      }
      mul(lhs, rhs) {
        return mod(lhs * rhs, this.ORDER);
      }
      pow(num2, power) {
        return FpPow(this, num2, power);
      }
      div(lhs, rhs) {
        return mod(lhs * invert(rhs, this.ORDER), this.ORDER);
      }
      // Same as above, but doesn't normalize
      sqrN(num2) {
        return num2 * num2;
      }
      addN(lhs, rhs) {
        return lhs + rhs;
      }
      subN(lhs, rhs) {
        return lhs - rhs;
      }
      mulN(lhs, rhs) {
        return lhs * rhs;
      }
      inv(num2) {
        return invert(num2, this.ORDER);
      }
      sqrt(num2) {
        if (!this._sqrt)
          this._sqrt = FpSqrt(this.ORDER);
        return this._sqrt(this, num2);
      }
      toBytes(num2) {
        return this.isLE ? numberToBytesLE(num2, this.BYTES) : numberToBytesBE(num2, this.BYTES);
      }
      fromBytes(bytes, skipValidation = false) {
        abytes(bytes);
        const { _lengths: allowedLengths, BYTES, isLE: isLE2, ORDER, _mod: modFromBytes } = this;
        if (allowedLengths) {
          if (!allowedLengths.includes(bytes.length) || bytes.length > BYTES) {
            throw new Error("Field.fromBytes: expected " + allowedLengths + " bytes, got " + bytes.length);
          }
          const padded = new Uint8Array(BYTES);
          padded.set(bytes, isLE2 ? 0 : padded.length - bytes.length);
          bytes = padded;
        }
        if (bytes.length !== BYTES)
          throw new Error("Field.fromBytes: expected " + BYTES + " bytes, got " + bytes.length);
        let scalar = isLE2 ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
        if (modFromBytes)
          scalar = mod(scalar, ORDER);
        if (!skipValidation) {
          if (!this.isValid(scalar))
            throw new Error("invalid field element: outside of range 0..ORDER");
        }
        return scalar;
      }
      // TODO: we don't need it here, move out to separate fn
      invertBatch(lst) {
        return FpInvertBatch(this, lst);
      }
      // We can't move this out because Fp6, Fp12 implement it
      // and it's unclear what to return in there.
      cmov(a, b, condition) {
        return condition ? b : a;
      }
    };
    _0n3 = /* @__PURE__ */ BigInt(0);
    _1n3 = /* @__PURE__ */ BigInt(1);
    pointPrecomputes = /* @__PURE__ */ new WeakMap();
    pointWindowSizes = /* @__PURE__ */ new WeakMap();
    wNAF = class {
      BASE;
      ZERO;
      Fn;
      bits;
      // Parametrized with a given Point class (not individual point)
      constructor(Point, bits) {
        this.BASE = Point.BASE;
        this.ZERO = Point.ZERO;
        this.Fn = Point.Fn;
        this.bits = bits;
      }
      // non-const time multiplication ladder
      _unsafeLadder(elm, n, p = this.ZERO) {
        let d = elm;
        while (n > _0n3) {
          if (n & _1n3)
            p = p.add(d);
          d = d.double();
          n >>= _1n3;
        }
        return p;
      }
      /**
       * Creates a wNAF precomputation window. Used for caching.
       * Default window size is set by `utils.precompute()` and is equal to 8.
       * Number of precomputed points depends on the curve size:
       * 2^(𝑊−1) * (Math.ceil(𝑛 / 𝑊) + 1), where:
       * - 𝑊 is the window size
       * - 𝑛 is the bitlength of the curve order.
       * For a 256-bit curve and window size 8, the number of precomputed points is 128 * 33 = 4224.
       * @param point Point instance
       * @param W window size
       * @returns precomputed point tables flattened to a single array
       */
      precomputeWindow(point, W) {
        const { windows, windowSize } = calcWOpts(W, this.bits);
        const points = [];
        let p = point;
        let base2 = p;
        for (let window2 = 0; window2 < windows; window2++) {
          base2 = p;
          points.push(base2);
          for (let i2 = 1; i2 < windowSize; i2++) {
            base2 = base2.add(p);
            points.push(base2);
          }
          p = base2.double();
        }
        return points;
      }
      /**
       * Implements ec multiplication using precomputed tables and w-ary non-adjacent form.
       * More compact implementation:
       * https://github.com/paulmillr/noble-secp256k1/blob/47cb1669b6e506ad66b35fe7d76132ae97465da2/index.ts#L502-L541
       * @returns real and fake (for const-time) points
       */
      wNAF(W, precomputes, n) {
        if (!this.Fn.isValid(n))
          throw new Error("invalid scalar");
        let p = this.ZERO;
        let f = this.BASE;
        const wo = calcWOpts(W, this.bits);
        for (let window2 = 0; window2 < wo.windows; window2++) {
          const { nextN, offset, isZero, isNeg, isNegF, offsetF } = calcOffsets(n, window2, wo);
          n = nextN;
          if (isZero) {
            f = f.add(negateCt(isNegF, precomputes[offsetF]));
          } else {
            p = p.add(negateCt(isNeg, precomputes[offset]));
          }
        }
        assert0(n);
        return { p, f };
      }
      /**
       * Implements ec unsafe (non const-time) multiplication using precomputed tables and w-ary non-adjacent form.
       * @param acc accumulator point to add result of multiplication
       * @returns point
       */
      wNAFUnsafe(W, precomputes, n, acc = this.ZERO) {
        const wo = calcWOpts(W, this.bits);
        for (let window2 = 0; window2 < wo.windows; window2++) {
          if (n === _0n3)
            break;
          const { nextN, offset, isZero, isNeg } = calcOffsets(n, window2, wo);
          n = nextN;
          if (isZero) {
            continue;
          } else {
            const item = precomputes[offset];
            acc = acc.add(isNeg ? item.negate() : item);
          }
        }
        assert0(n);
        return acc;
      }
      getPrecomputes(W, point, transform) {
        let comp = pointPrecomputes.get(point);
        if (!comp) {
          comp = this.precomputeWindow(point, W);
          if (W !== 1) {
            if (typeof transform === "function")
              comp = transform(comp);
            pointPrecomputes.set(point, comp);
          }
        }
        return comp;
      }
      cached(point, scalar, transform) {
        const W = getW(point);
        return this.wNAF(W, this.getPrecomputes(W, point, transform), scalar);
      }
      unsafe(point, scalar, transform, prev) {
        const W = getW(point);
        if (W === 1)
          return this._unsafeLadder(point, scalar, prev);
        return this.wNAFUnsafe(W, this.getPrecomputes(W, point, transform), scalar, prev);
      }
      // We calculate precomputes for elliptic curve point multiplication
      // using windowed method. This specifies window size and
      // stores precomputed values. Usually only base point would be precomputed.
      createCache(P, W) {
        validateW(W, this.bits);
        pointWindowSizes.set(P, W);
        pointPrecomputes.delete(P);
      }
      hasCache(elm) {
        return getW(elm) !== 1;
      }
    };
    _HMAC = class {
      oHash;
      iHash;
      blockLen;
      outputLen;
      finished = false;
      destroyed = false;
      constructor(hash, key) {
        ahash(hash);
        abytes(key, void 0, "key");
        this.iHash = hash.create();
        if (typeof this.iHash.update !== "function")
          throw new Error("Expected instance of class which extends utils.Hash");
        this.blockLen = this.iHash.blockLen;
        this.outputLen = this.iHash.outputLen;
        const blockLen = this.blockLen;
        const pad22 = new Uint8Array(blockLen);
        pad22.set(key.length > blockLen ? hash.create().update(key).digest() : key);
        for (let i2 = 0; i2 < pad22.length; i2++)
          pad22[i2] ^= 54;
        this.iHash.update(pad22);
        this.oHash = hash.create();
        for (let i2 = 0; i2 < pad22.length; i2++)
          pad22[i2] ^= 54 ^ 92;
        this.oHash.update(pad22);
        clean(pad22);
      }
      update(buf) {
        aexists(this);
        this.iHash.update(buf);
        return this;
      }
      digestInto(out) {
        aexists(this);
        abytes(out, this.outputLen, "output");
        this.finished = true;
        this.iHash.digestInto(out);
        this.oHash.update(out);
        this.oHash.digestInto(out);
        this.destroy();
      }
      digest() {
        const out = new Uint8Array(this.oHash.outputLen);
        this.digestInto(out);
        return out;
      }
      _cloneInto(to) {
        to ||= Object.create(Object.getPrototypeOf(this), {});
        const { oHash, iHash, finished, destroyed, blockLen, outputLen } = this;
        to = to;
        to.finished = finished;
        to.destroyed = destroyed;
        to.blockLen = blockLen;
        to.outputLen = outputLen;
        to.oHash = oHash._cloneInto(to.oHash);
        to.iHash = iHash._cloneInto(to.iHash);
        return to;
      }
      clone() {
        return this._cloneInto();
      }
      destroy() {
        this.destroyed = true;
        this.oHash.destroy();
        this.iHash.destroy();
      }
    };
    hmac = (hash, key, message) => new _HMAC(hash, key).update(message).digest();
    hmac.create = (hash, key) => new _HMAC(hash, key);
    divNearest = (num2, den) => (num2 + (num2 >= 0 ? den : -den) / _2n2) / den;
    DERErr = class extends Error {
      constructor(m = "") {
        super(m);
      }
    };
    DER = {
      // asn.1 DER encoding utils
      Err: DERErr,
      // Basic building block is TLV (Tag-Length-Value)
      _tlv: {
        encode: (tag, data) => {
          const { Err: E } = DER;
          if (tag < 0 || tag > 256)
            throw new E("tlv.encode: wrong tag");
          if (data.length & 1)
            throw new E("tlv.encode: unpadded data");
          const dataLen = data.length / 2;
          const len = numberToHexUnpadded(dataLen);
          if (len.length / 2 & 128)
            throw new E("tlv.encode: long form length too big");
          const lenLen = dataLen > 127 ? numberToHexUnpadded(len.length / 2 | 128) : "";
          const t = numberToHexUnpadded(tag);
          return t + lenLen + len + data;
        },
        // v - value, l - left bytes (unparsed)
        decode(tag, data) {
          const { Err: E } = DER;
          let pos = 0;
          if (tag < 0 || tag > 256)
            throw new E("tlv.encode: wrong tag");
          if (data.length < 2 || data[pos++] !== tag)
            throw new E("tlv.decode: wrong tlv");
          const first = data[pos++];
          const isLong = !!(first & 128);
          let length = 0;
          if (!isLong)
            length = first;
          else {
            const lenLen = first & 127;
            if (!lenLen)
              throw new E("tlv.decode(long): indefinite length not supported");
            if (lenLen > 4)
              throw new E("tlv.decode(long): byte length is too big");
            const lengthBytes = data.subarray(pos, pos + lenLen);
            if (lengthBytes.length !== lenLen)
              throw new E("tlv.decode: length bytes not complete");
            if (lengthBytes[0] === 0)
              throw new E("tlv.decode(long): zero leftmost byte");
            for (const b of lengthBytes)
              length = length << 8 | b;
            pos += lenLen;
            if (length < 128)
              throw new E("tlv.decode(long): not minimal encoding");
          }
          const v = data.subarray(pos, pos + length);
          if (v.length !== length)
            throw new E("tlv.decode: wrong value length");
          return { v, l: data.subarray(pos + length) };
        }
      },
      // https://crypto.stackexchange.com/a/57734 Leftmost bit of first byte is 'negative' flag,
      // since we always use positive integers here. It must always be empty:
      // - add zero byte if exists
      // - if next byte doesn't have a flag, leading zero is not allowed (minimal encoding)
      _int: {
        encode(num2) {
          const { Err: E } = DER;
          if (num2 < _0n4)
            throw new E("integer: negative integers are not allowed");
          let hex = numberToHexUnpadded(num2);
          if (Number.parseInt(hex[0], 16) & 8)
            hex = "00" + hex;
          if (hex.length & 1)
            throw new E("unexpected DER parsing assertion: unpadded hex");
          return hex;
        },
        decode(data) {
          const { Err: E } = DER;
          if (data[0] & 128)
            throw new E("invalid signature integer: negative");
          if (data[0] === 0 && !(data[1] & 128))
            throw new E("invalid signature integer: unnecessary leading zero");
          return bytesToNumberBE(data);
        }
      },
      toSig(bytes) {
        const { Err: E, _int: int, _tlv: tlv } = DER;
        const data = abytes(bytes, void 0, "signature");
        const { v: seqBytes, l: seqLeftBytes } = tlv.decode(48, data);
        if (seqLeftBytes.length)
          throw new E("invalid signature: left bytes after parsing");
        const { v: rBytes, l: rLeftBytes } = tlv.decode(2, seqBytes);
        const { v: sBytes, l: sLeftBytes } = tlv.decode(2, rLeftBytes);
        if (sLeftBytes.length)
          throw new E("invalid signature: left bytes after parsing");
        return { r: int.decode(rBytes), s: int.decode(sBytes) };
      },
      hexFromSig(sig) {
        const { _tlv: tlv, _int: int } = DER;
        const rs = tlv.encode(2, int.encode(sig.r));
        const ss = tlv.encode(2, int.encode(sig.s));
        const seq = rs + ss;
        return tlv.encode(48, seq);
      }
    };
    _0n4 = BigInt(0);
    _1n4 = BigInt(1);
    _2n2 = BigInt(2);
    _3n2 = BigInt(3);
    _4n2 = BigInt(4);
    secp256k1_CURVE = {
      p: BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f"),
      n: BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"),
      h: BigInt(1),
      a: BigInt(0),
      b: BigInt(7),
      Gx: BigInt("0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
      Gy: BigInt("0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8")
    };
    secp256k1_ENDO = {
      beta: BigInt("0x7ae96a2b657c07106e64479eac3434e99cf0497512f58995c1396c28719501ee"),
      basises: [
        [BigInt("0x3086d221a7d46bcde86c90e49284eb15"), -BigInt("0xe4437ed6010e88286f547fa90abfe4c3")],
        [BigInt("0x114ca50f7a8e2f3f657c1108d9d44cfd8"), BigInt("0x3086d221a7d46bcde86c90e49284eb15")]
      ]
    };
    _0n5 = /* @__PURE__ */ BigInt(0);
    _2n3 = /* @__PURE__ */ BigInt(2);
    Fpk1 = Field(secp256k1_CURVE.p, { sqrt: sqrtMod });
    Pointk1 = /* @__PURE__ */ weierstrass(secp256k1_CURVE, {
      Fp: Fpk1,
      endo: secp256k1_ENDO
    });
    secp256k1 = /* @__PURE__ */ ecdsa(Pointk1, sha2562);
    TAGGED_HASH_PREFIXES = {};
    pointToBytes = (point) => point.toBytes(true).slice(1);
    hasEven = (y) => y % _2n3 === _0n5;
    num = bytesToNumberBE;
    schnorr = /* @__PURE__ */ (() => {
      const size = 32;
      const seedLength = 48;
      const randomSecretKey = (seed = randomBytes(seedLength)) => {
        return mapHashToField(seed, secp256k1_CURVE.n);
      };
      return {
        keygen: createKeygen(randomSecretKey, schnorrGetPublicKey),
        getPublicKey: schnorrGetPublicKey,
        sign: schnorrSign,
        verify: schnorrVerify,
        Point: Pointk1,
        utils: {
          randomSecretKey,
          taggedHash,
          lift_x,
          pointToBytes
        },
        lengths: {
          secretKey: size,
          publicKey: size,
          publicKeyHasPrefix: false,
          signature: size * 2,
          seed: seedLength
        }
      };
    })();
    utf8Decoder = new TextDecoder("utf-8");
    utf8Encoder = new TextEncoder();
    verifiedSymbol = /* @__PURE__ */ Symbol("verified");
    isRecord = (obj) => obj instanceof Object;
    JS = class {
      generateSecretKey() {
        return schnorr.utils.randomSecretKey();
      }
      getPublicKey(secretKey) {
        return bytesToHex(schnorr.getPublicKey(secretKey));
      }
      finalizeEvent(t, secretKey) {
        const event = t;
        event.pubkey = bytesToHex(schnorr.getPublicKey(secretKey));
        event.id = getEventHash(event);
        event.sig = bytesToHex(schnorr.sign(hexToBytes(getEventHash(event)), secretKey));
        event[verifiedSymbol] = true;
        return event;
      }
      verifyEvent(event) {
        if (typeof event[verifiedSymbol] === "boolean")
          return event[verifiedSymbol];
        try {
          const hash = getEventHash(event);
          if (hash !== event.id) {
            event[verifiedSymbol] = false;
            return false;
          }
          const valid = schnorr.verify(hexToBytes(event.sig), hexToBytes(hash), hexToBytes(event.pubkey));
          event[verifiedSymbol] = valid;
          return valid;
        } catch (err) {
          event[verifiedSymbol] = false;
          return false;
        }
      }
    };
    i = new JS();
    generateSecretKey = i.generateSecretKey;
    getPublicKey = i.getPublicKey;
    finalizeEvent = i.finalizeEvent;
    verifyEvent = i.verifyEvent;
    nip44_exports = {};
    __export2(nip44_exports, {
      decrypt: () => decrypt,
      encrypt: () => encrypt,
      getConversationKey: () => getConversationKey,
      v2: () => v2
    });
    isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
    wrapCipher = /* @__NO_SIDE_EFFECTS__ */ (params, constructor) => {
      function wrappedCipher(key, ...args2) {
        abytes2(key, void 0, "key");
        if (!isLE)
          throw new Error("Non little-endian hardware is not yet supported");
        if (params.nonceLength !== void 0) {
          const nonce = args2[0];
          abytes2(nonce, params.varSizeNonce ? void 0 : params.nonceLength, "nonce");
        }
        const tagl = params.tagLength;
        if (tagl && args2[1] !== void 0)
          abytes2(args2[1], void 0, "AAD");
        const cipher = constructor(key, ...args2);
        const checkOutput = (fnLength, output) => {
          if (output !== void 0) {
            if (fnLength !== 2)
              throw new Error("cipher output not supported");
            abytes2(output, void 0, "output");
          }
        };
        let called = false;
        const wrCipher = {
          encrypt(data, output) {
            if (called)
              throw new Error("cannot encrypt() twice with same key + nonce");
            called = true;
            abytes2(data);
            checkOutput(cipher.encrypt.length, output);
            return cipher.encrypt(data, output);
          },
          decrypt(data, output) {
            abytes2(data);
            if (tagl && data.length < tagl)
              throw new Error('"ciphertext" expected length bigger than tagLength=' + tagl);
            checkOutput(cipher.decrypt.length, output);
            return cipher.decrypt(data, output);
          }
        };
        return wrCipher;
      }
      Object.assign(wrappedCipher, params);
      return wrappedCipher;
    };
    encodeStr = (str) => Uint8Array.from(str.split(""), (c) => c.charCodeAt(0));
    sigma16 = encodeStr("expand 16-byte k");
    sigma32 = encodeStr("expand 32-byte k");
    sigma16_32 = u32(sigma16);
    sigma32_32 = u32(sigma32);
    BLOCK_LEN = 64;
    BLOCK_LEN32 = 16;
    MAX_COUNTER = 2 ** 32 - 1;
    U32_EMPTY = Uint32Array.of();
    Poly1305 = class {
      blockLen = 16;
      outputLen = 16;
      buffer = new Uint8Array(16);
      r = new Uint16Array(10);
      // Allocating 1 array with .subarray() here is slower than 3
      h = new Uint16Array(10);
      pad = new Uint16Array(8);
      pos = 0;
      finished = false;
      // Can be speed-up using BigUint64Array, at the cost of complexity
      constructor(key) {
        key = copyBytes2(abytes2(key, 32, "key"));
        const t0 = u8to16(key, 0);
        const t1 = u8to16(key, 2);
        const t2 = u8to16(key, 4);
        const t3 = u8to16(key, 6);
        const t4 = u8to16(key, 8);
        const t5 = u8to16(key, 10);
        const t6 = u8to16(key, 12);
        const t7 = u8to16(key, 14);
        this.r[0] = t0 & 8191;
        this.r[1] = (t0 >>> 13 | t1 << 3) & 8191;
        this.r[2] = (t1 >>> 10 | t2 << 6) & 7939;
        this.r[3] = (t2 >>> 7 | t3 << 9) & 8191;
        this.r[4] = (t3 >>> 4 | t4 << 12) & 255;
        this.r[5] = t4 >>> 1 & 8190;
        this.r[6] = (t4 >>> 14 | t5 << 2) & 8191;
        this.r[7] = (t5 >>> 11 | t6 << 5) & 8065;
        this.r[8] = (t6 >>> 8 | t7 << 8) & 8191;
        this.r[9] = t7 >>> 5 & 127;
        for (let i2 = 0; i2 < 8; i2++)
          this.pad[i2] = u8to16(key, 16 + 2 * i2);
      }
      process(data, offset, isLast = false) {
        const hibit = isLast ? 0 : 1 << 11;
        const { h: h2, r } = this;
        const r0 = r[0];
        const r1 = r[1];
        const r2 = r[2];
        const r3 = r[3];
        const r4 = r[4];
        const r5 = r[5];
        const r6 = r[6];
        const r7 = r[7];
        const r8 = r[8];
        const r9 = r[9];
        const t0 = u8to16(data, offset + 0);
        const t1 = u8to16(data, offset + 2);
        const t2 = u8to16(data, offset + 4);
        const t3 = u8to16(data, offset + 6);
        const t4 = u8to16(data, offset + 8);
        const t5 = u8to16(data, offset + 10);
        const t6 = u8to16(data, offset + 12);
        const t7 = u8to16(data, offset + 14);
        let h0 = h2[0] + (t0 & 8191);
        let h1 = h2[1] + ((t0 >>> 13 | t1 << 3) & 8191);
        let h22 = h2[2] + ((t1 >>> 10 | t2 << 6) & 8191);
        let h3 = h2[3] + ((t2 >>> 7 | t3 << 9) & 8191);
        let h4 = h2[4] + ((t3 >>> 4 | t4 << 12) & 8191);
        let h5 = h2[5] + (t4 >>> 1 & 8191);
        let h6 = h2[6] + ((t4 >>> 14 | t5 << 2) & 8191);
        let h7 = h2[7] + ((t5 >>> 11 | t6 << 5) & 8191);
        let h8 = h2[8] + ((t6 >>> 8 | t7 << 8) & 8191);
        let h9 = h2[9] + (t7 >>> 5 | hibit);
        let c = 0;
        let d0 = c + h0 * r0 + h1 * (5 * r9) + h22 * (5 * r8) + h3 * (5 * r7) + h4 * (5 * r6);
        c = d0 >>> 13;
        d0 &= 8191;
        d0 += h5 * (5 * r5) + h6 * (5 * r4) + h7 * (5 * r3) + h8 * (5 * r2) + h9 * (5 * r1);
        c += d0 >>> 13;
        d0 &= 8191;
        let d1 = c + h0 * r1 + h1 * r0 + h22 * (5 * r9) + h3 * (5 * r8) + h4 * (5 * r7);
        c = d1 >>> 13;
        d1 &= 8191;
        d1 += h5 * (5 * r6) + h6 * (5 * r5) + h7 * (5 * r4) + h8 * (5 * r3) + h9 * (5 * r2);
        c += d1 >>> 13;
        d1 &= 8191;
        let d2 = c + h0 * r2 + h1 * r1 + h22 * r0 + h3 * (5 * r9) + h4 * (5 * r8);
        c = d2 >>> 13;
        d2 &= 8191;
        d2 += h5 * (5 * r7) + h6 * (5 * r6) + h7 * (5 * r5) + h8 * (5 * r4) + h9 * (5 * r3);
        c += d2 >>> 13;
        d2 &= 8191;
        let d3 = c + h0 * r3 + h1 * r2 + h22 * r1 + h3 * r0 + h4 * (5 * r9);
        c = d3 >>> 13;
        d3 &= 8191;
        d3 += h5 * (5 * r8) + h6 * (5 * r7) + h7 * (5 * r6) + h8 * (5 * r5) + h9 * (5 * r4);
        c += d3 >>> 13;
        d3 &= 8191;
        let d4 = c + h0 * r4 + h1 * r3 + h22 * r2 + h3 * r1 + h4 * r0;
        c = d4 >>> 13;
        d4 &= 8191;
        d4 += h5 * (5 * r9) + h6 * (5 * r8) + h7 * (5 * r7) + h8 * (5 * r6) + h9 * (5 * r5);
        c += d4 >>> 13;
        d4 &= 8191;
        let d5 = c + h0 * r5 + h1 * r4 + h22 * r3 + h3 * r2 + h4 * r1;
        c = d5 >>> 13;
        d5 &= 8191;
        d5 += h5 * r0 + h6 * (5 * r9) + h7 * (5 * r8) + h8 * (5 * r7) + h9 * (5 * r6);
        c += d5 >>> 13;
        d5 &= 8191;
        let d6 = c + h0 * r6 + h1 * r5 + h22 * r4 + h3 * r3 + h4 * r2;
        c = d6 >>> 13;
        d6 &= 8191;
        d6 += h5 * r1 + h6 * r0 + h7 * (5 * r9) + h8 * (5 * r8) + h9 * (5 * r7);
        c += d6 >>> 13;
        d6 &= 8191;
        let d7 = c + h0 * r7 + h1 * r6 + h22 * r5 + h3 * r4 + h4 * r3;
        c = d7 >>> 13;
        d7 &= 8191;
        d7 += h5 * r2 + h6 * r1 + h7 * r0 + h8 * (5 * r9) + h9 * (5 * r8);
        c += d7 >>> 13;
        d7 &= 8191;
        let d8 = c + h0 * r8 + h1 * r7 + h22 * r6 + h3 * r5 + h4 * r4;
        c = d8 >>> 13;
        d8 &= 8191;
        d8 += h5 * r3 + h6 * r2 + h7 * r1 + h8 * r0 + h9 * (5 * r9);
        c += d8 >>> 13;
        d8 &= 8191;
        let d9 = c + h0 * r9 + h1 * r8 + h22 * r7 + h3 * r6 + h4 * r5;
        c = d9 >>> 13;
        d9 &= 8191;
        d9 += h5 * r4 + h6 * r3 + h7 * r2 + h8 * r1 + h9 * r0;
        c += d9 >>> 13;
        d9 &= 8191;
        c = (c << 2) + c | 0;
        c = c + d0 | 0;
        d0 = c & 8191;
        c = c >>> 13;
        d1 += c;
        h2[0] = d0;
        h2[1] = d1;
        h2[2] = d2;
        h2[3] = d3;
        h2[4] = d4;
        h2[5] = d5;
        h2[6] = d6;
        h2[7] = d7;
        h2[8] = d8;
        h2[9] = d9;
      }
      finalize() {
        const { h: h2, pad: pad22 } = this;
        const g = new Uint16Array(10);
        let c = h2[1] >>> 13;
        h2[1] &= 8191;
        for (let i2 = 2; i2 < 10; i2++) {
          h2[i2] += c;
          c = h2[i2] >>> 13;
          h2[i2] &= 8191;
        }
        h2[0] += c * 5;
        c = h2[0] >>> 13;
        h2[0] &= 8191;
        h2[1] += c;
        c = h2[1] >>> 13;
        h2[1] &= 8191;
        h2[2] += c;
        g[0] = h2[0] + 5;
        c = g[0] >>> 13;
        g[0] &= 8191;
        for (let i2 = 1; i2 < 10; i2++) {
          g[i2] = h2[i2] + c;
          c = g[i2] >>> 13;
          g[i2] &= 8191;
        }
        g[9] -= 1 << 13;
        let mask = (c ^ 1) - 1;
        for (let i2 = 0; i2 < 10; i2++)
          g[i2] &= mask;
        mask = ~mask;
        for (let i2 = 0; i2 < 10; i2++)
          h2[i2] = h2[i2] & mask | g[i2];
        h2[0] = (h2[0] | h2[1] << 13) & 65535;
        h2[1] = (h2[1] >>> 3 | h2[2] << 10) & 65535;
        h2[2] = (h2[2] >>> 6 | h2[3] << 7) & 65535;
        h2[3] = (h2[3] >>> 9 | h2[4] << 4) & 65535;
        h2[4] = (h2[4] >>> 12 | h2[5] << 1 | h2[6] << 14) & 65535;
        h2[5] = (h2[6] >>> 2 | h2[7] << 11) & 65535;
        h2[6] = (h2[7] >>> 5 | h2[8] << 8) & 65535;
        h2[7] = (h2[8] >>> 8 | h2[9] << 5) & 65535;
        let f = h2[0] + pad22[0];
        h2[0] = f & 65535;
        for (let i2 = 1; i2 < 8; i2++) {
          f = (h2[i2] + pad22[i2] | 0) + (f >>> 16) | 0;
          h2[i2] = f & 65535;
        }
        clean2(g);
      }
      update(data) {
        aexists2(this);
        abytes2(data);
        data = copyBytes2(data);
        const { buffer, blockLen } = this;
        const len = data.length;
        for (let pos = 0; pos < len; ) {
          const take = Math.min(blockLen - this.pos, len - pos);
          if (take === blockLen) {
            for (; blockLen <= len - pos; pos += blockLen)
              this.process(data, pos);
            continue;
          }
          buffer.set(data.subarray(pos, pos + take), this.pos);
          this.pos += take;
          pos += take;
          if (this.pos === blockLen) {
            this.process(buffer, 0, false);
            this.pos = 0;
          }
        }
        return this;
      }
      destroy() {
        clean2(this.h, this.r, this.buffer, this.pad);
      }
      digestInto(out) {
        aexists2(this);
        aoutput2(out, this);
        this.finished = true;
        const { buffer, h: h2 } = this;
        let { pos } = this;
        if (pos) {
          buffer[pos++] = 1;
          for (; pos < 16; pos++)
            buffer[pos] = 0;
          this.process(buffer, 0, true);
        }
        this.finalize();
        let opos = 0;
        for (let i2 = 0; i2 < 8; i2++) {
          out[opos++] = h2[i2] >>> 0;
          out[opos++] = h2[i2] >>> 8;
        }
        return out;
      }
      digest() {
        const { buffer, outputLen } = this;
        this.digestInto(buffer);
        const res = buffer.slice(0, outputLen);
        this.destroy();
        return res;
      }
    };
    poly1305 = /* @__PURE__ */ (() => wrapConstructorWithKey((key) => new Poly1305(key)))();
    chacha20 = /* @__PURE__ */ createCipher(chachaCore, {
      counterRight: false,
      counterLength: 4,
      allowShortKeys: false
    });
    xchacha20 = /* @__PURE__ */ createCipher(chachaCore, {
      counterRight: false,
      counterLength: 8,
      extendNonceFn: hchacha,
      allowShortKeys: false
    });
    ZEROS16 = /* @__PURE__ */ new Uint8Array(16);
    updatePadded = (h2, msg) => {
      h2.update(msg);
      const leftover = msg.length % 16;
      if (leftover)
        h2.update(ZEROS16.subarray(leftover));
    };
    ZEROS32 = /* @__PURE__ */ new Uint8Array(32);
    _poly1305_aead = (xorStream) => (key, nonce, AAD) => {
      const tagLength = 16;
      return {
        encrypt(plaintext, output) {
          const plength = plaintext.length;
          output = getOutput(plength + tagLength, output, false);
          output.set(plaintext);
          const oPlain = output.subarray(0, -tagLength);
          xorStream(key, nonce, oPlain, oPlain, 1);
          const tag = computeTag(xorStream, key, nonce, oPlain, AAD);
          output.set(tag, plength);
          clean2(tag);
          return output;
        },
        decrypt(ciphertext, output) {
          output = getOutput(ciphertext.length - tagLength, output, false);
          const data = ciphertext.subarray(0, -tagLength);
          const passedTag = ciphertext.subarray(-tagLength);
          const tag = computeTag(xorStream, key, nonce, data, AAD);
          if (!equalBytes(passedTag, tag))
            throw new Error("invalid tag");
          output.set(ciphertext.subarray(0, -tagLength));
          xorStream(key, nonce, output, output, 1);
          clean2(tag);
          return output;
        }
      };
    };
    chacha20poly1305 = /* @__PURE__ */ wrapCipher({ blockSize: 64, nonceLength: 12, tagLength: 16 }, _poly1305_aead(chacha20));
    xchacha20poly1305 = /* @__PURE__ */ wrapCipher({ blockSize: 64, nonceLength: 24, tagLength: 16 }, _poly1305_aead(xchacha20));
    HKDF_COUNTER = /* @__PURE__ */ Uint8Array.of(0);
    EMPTY_BUFFER = /* @__PURE__ */ Uint8Array.of();
    gcd = (a, b) => b === 0 ? a : gcd(b, a % b);
    radix2carry = /* @__NO_SIDE_EFFECTS__ */ (from, to) => from + (to - gcd(from, to));
    powers = /* @__PURE__ */ (() => {
      let res = [];
      for (let i2 = 0; i2 < 40; i2++)
        res.push(2 ** i2);
      return res;
    })();
    hasBase64Builtin = /* @__PURE__ */ (() => typeof Uint8Array.from([]).toBase64 === "function" && typeof Uint8Array.fromBase64 === "function")();
    decodeBase64Builtin = (s, isUrl) => {
      astr("base64", s);
      const re = isUrl ? /^[A-Za-z0-9=_-]+$/ : /^[A-Za-z0-9=+/]+$/;
      const alphabet2 = isUrl ? "base64url" : "base64";
      if (s.length > 0 && !re.test(s))
        throw new Error("invalid base64");
      return Uint8Array.fromBase64(s, { alphabet: alphabet2, lastChunkHandling: "strict" });
    };
    base64 = hasBase64Builtin ? {
      encode(b) {
        abytes3(b);
        return b.toBase64();
      },
      decode(s) {
        return decodeBase64Builtin(s, false);
      }
    } : /* @__PURE__ */ chain(/* @__PURE__ */ radix2(6), /* @__PURE__ */ alphabet("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"), /* @__PURE__ */ padding(6), /* @__PURE__ */ join(""));
    BECH_ALPHABET = /* @__PURE__ */ chain(/* @__PURE__ */ alphabet("qpzry9x8gf2tvdw0s3jn54khce6mua7l"), /* @__PURE__ */ join(""));
    POLYMOD_GENERATORS = [996825010, 642813549, 513874426, 1027748829, 705979059];
    bech32 = /* @__PURE__ */ genBech32("bech32");
    utf8Decoder2 = new TextDecoder("utf-8");
    utf8Encoder2 = new TextEncoder();
    minPlaintextSize = 1;
    maxPlaintextSize = 4294967295;
    extendedPrefixThreshold = 65536;
    v2 = {
      utils: {
        getConversationKey,
        calcPaddedLen,
        pad: pad2,
        unpad
      },
      encrypt,
      decrypt
    };
    nip19_exports = {};
    __export2(nip19_exports, {
      BECH32_REGEX: () => BECH32_REGEX,
      Bech32MaxSize: () => Bech32MaxSize,
      NostrTypeGuard: () => NostrTypeGuard,
      decode: () => decode,
      decodeNostrURI: () => decodeNostrURI,
      encodeBytes: () => encodeBytes,
      naddrEncode: () => naddrEncode,
      neventEncode: () => neventEncode,
      noteEncode: () => noteEncode,
      nprofileEncode: () => nprofileEncode,
      npubEncode: () => npubEncode,
      nsecEncode: () => nsecEncode
    });
    utf8Decoder3 = new TextDecoder("utf-8");
    utf8Encoder3 = new TextEncoder();
    NostrTypeGuard = {
      isNProfile: (value) => /^nprofile1[a-z\d]+$/.test(value || ""),
      isNEvent: (value) => /^nevent1[a-z\d]+$/.test(value || ""),
      isNAddr: (value) => /^naddr1[a-z\d]+$/.test(value || ""),
      isNSec: (value) => /^nsec1[a-z\d]{58}$/.test(value || ""),
      isNPub: (value) => /^npub1[a-z\d]{58}$/.test(value || ""),
      isNote: (value) => /^note1[a-z\d]+$/.test(value || ""),
      isNcryptsec: (value) => /^ncryptsec1[a-z\d]+$/.test(value || "")
    };
    Bech32MaxSize = 5e3;
    BECH32_REGEX = /[\x21-\x7E]{1,83}1[023456789acdefghjklmnpqrstuvwxyz]{6,}/;
  }
});

// os/chat/nostr.js
function relayUrl(text) {
  const s = String(text).trim();
  let u;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `wss://${s}`);
  } catch {
    return null;
  }
  if (u.username || u.password || !u.hostname) return null;
  if (u.protocol !== "wss:" && !(u.protocol === "ws:" && LOOPBACK.test(u.hostname))) return null;
  u.hash = "";
  return u.href.replace(/\/$/, "");
}
function theirRelays(list, mine = []) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const url2 = relayUrl(raw);
    if (!url2 || out.includes(url2)) continue;
    const { hostname: host, protocol } = new URL(url2);
    const isPublic = protocol === "wss:" && host.includes(".") && !/^[\d.]+$/.test(host) && !host.startsWith("[") && !/\.(local|localhost|internal|lan|home|arpa|test)\.?$/.test(host);
    if (mine.includes(url2) || isPublic) out.push(url2);
    if (out.length === MAX_THEIR_RELAYS) break;
  }
  return out;
}
function decode2(address) {
  const bare = String(address).trim().replace(/^(web\+)?nostr:/i, "");
  if (/^nsec1/i.test(bare)) throw problem(400, "That's a secret key, not an address. Never share it. An address starts with nprofile1 or npub1.");
  let d;
  try {
    d = nip19_exports.decode(bare.toLowerCase());
  } catch {
    throw problem(400, "That isn't a Nostr address. One starts with nostr:nprofile1 or npub1.");
  }
  if (d.type === "npub") return { key: d.data, relays: [] };
  if (d.type === "nprofile") return { key: d.data.pubkey, relays: d.data.relays || [] };
  throw problem(400, "That's a Nostr address, but not a person's.");
}
function wrap(secret, to, { id, text, at }) {
  const rumor = { kind: MESSAGE, pubkey: getPublicKey(secret), created_at: Math.floor(Date.parse(at) / 1e3), tags: [["p", to], ["id", String(id)], ["ms", String(Date.parse(at) % 1e3)]], content: text };
  rumor.id = getEventHash(rumor);
  const seal = finalizeEvent({ kind: SEAL, created_at: blurred(), tags: [], content: lock(JSON.stringify(rumor), secret, to) }, secret);
  const once = generateSecretKey();
  return { ref: rumor.id, event: finalizeEvent({ kind: WRAP, created_at: blurred(), tags: [["p", to]], content: lock(JSON.stringify(seal), once, to) }, once) };
}
function unwrap(secret, event) {
  const me = getPublicKey(secret);
  const seal = JSON.parse(unlock(event.content, secret, event.pubkey));
  if (seal.kind !== SEAL || !verifyEvent(seal)) throw problem(400, "the seal isn't signed by who it says");
  const rumor = JSON.parse(unlock(seal.content, secret, seal.pubkey));
  if (rumor.pubkey !== seal.pubkey) throw problem(403, "it claims to be from someone else");
  if (typeof rumor.content !== "string" || !Number.isInteger(rumor.created_at) || rumor.created_at < 0 || !Array.isArray(rumor.tags)) throw problem(400, "it is malformed");
  const id = getEventHash(rumor);
  if (rumor.id && rumor.id !== id) throw problem(400, "its id is wrong");
  const others = rumor.tags.filter((t) => Array.isArray(t) && t[0] === "p" && t[1] !== me && t[1] !== rumor.pubkey);
  const ms = /^\d{1,3}$/.exec(rumor.tags.find((t) => Array.isArray(t) && t[0] === "ms")?.[1])?.[0] ?? 999;
  return { id, kind: rumor.kind, from: rumor.pubkey, text: rumor.content, created: rumor.created_at * 1e3 + Number(ms), mine: rumor.pubkey === me, group: others.length > 0 };
}
function refusal(message) {
  const word = /^([a-z-]+):/.exec(String(message))?.[1];
  return { pow: 428, blocked: 403, mute: 403, restricted: 403, "rate-limited": 429, invalid: 400, "auth-required": 401 }[word] || 502;
}
function sender(io) {
  let s = senders.get(io);
  if (s) return s;
  s = { pool: /* @__PURE__ */ new Map(), lists: /* @__PURE__ */ new Map(), made: /* @__PURE__ */ new Map() };
  senders.set(io, s);
  io.signal.addEventListener("abort", () => {
    for (const c of s.pool.values()) {
      clearTimeout(c.timer);
      c.relay.close();
    }
    s.pool.clear();
  });
  return s;
}
function outgoing(url2, io) {
  const { pool } = sender(io);
  let c = pool.get(url2);
  if (!c || c.relay.closed) {
    clearTimeout(c?.timer);
    c = { relay: new Relay(url2, io, generateSecretKey()) };
    pool.set(url2, c);
  }
  clearTimeout(c.timer);
  c.timer = setTimeout(() => {
    c.relay.close();
    if (pool.get(url2) === c) pool.delete(url2);
  }, IDLE_MS);
  return c.relay;
}
async function inboxOf(key, hints, account, io) {
  const { lists } = sender(io);
  const had = lists.get(key);
  if (had && Date.now() - had.at < 36e5) return had.relays;
  let best = null;
  await Promise.all([.../* @__PURE__ */ new Set([...hints, ...account.relays])].slice(0, 6).map(async (url2) => {
    try {
      await outgoing(url2, io).ask({ kinds: [RELAY_LIST], authors: [key], limit: 1 }, (e) => {
        if (e && e.kind === RELAY_LIST && e.pubkey === key && Array.isArray(e.tags) && (!best || e.created_at > best.created_at) && verifyEvent(e)) best = e;
      });
    } catch {
    }
  }));
  const relays = best ? theirRelays(best.tags.filter((t) => t[0] === "relay").map((t) => t[1]), account.relays) : [];
  if (relays.length) lists.set(key, { at: Date.now(), relays });
  return relays;
}
var SEAL, MESSAGE, FILE, WRAP, RELAY_LIST, AUTH, DAY, LOOK_BACK, MAX_BYTES, MAX_THEIR_RELAYS, MAX_PAGES, ANSWER_MS, IDLE_MS, seconds, random, blurred, isHex, LOOPBACK, addressOf, short, lock, unlock, Relay, senders, nostr_default;
var init_nostr = __esm({
  "os/chat/nostr.js"() {
    init_nostr_tools();
    init_store();
    SEAL = 13;
    MESSAGE = 14;
    FILE = 15;
    WRAP = 1059;
    RELAY_LIST = 10050;
    AUTH = 22242;
    DAY = 86400;
    LOOK_BACK = 3 * DAY;
    MAX_BYTES = 1e4;
    MAX_THEIR_RELAYS = 4;
    MAX_PAGES = 20;
    ANSWER_MS = 1e4;
    IDLE_MS = 2e4;
    seconds = () => Math.floor(Date.now() / 1e3);
    random = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
    blurred = () => seconds() - random(2 * DAY);
    isHex = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
    LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;
    addressOf = (key, relays = []) => `nostr:${nip19_exports.nprofileEncode({ pubkey: key, relays })}`;
    short = (key) => {
      const n = nip19_exports.npubEncode(key);
      return `${n.slice(0, 10)}\u2026${n.slice(-4)}`;
    };
    lock = (text, secret, key) => nip44_exports.v2.encrypt(text, nip44_exports.v2.utils.getConversationKey(secret, key));
    unlock = (text, secret, key) => nip44_exports.v2.decrypt(text, nip44_exports.v2.utils.getConversationKey(secret, key));
    Relay = class {
      constructor(url2, io, secret) {
        this.url = url2;
        this.io = io;
        this.secret = secret;
        this.subs = /* @__PURE__ */ new Map();
        this.offers = /* @__PURE__ */ new Map();
        this.challenge = null;
        this.authed = null;
        this.closed = false;
        this.count = 0;
        this.gone = new Promise((resolve) => {
          this.leave = resolve;
        });
        this.opened = new Promise((resolve, reject) => {
          this.fail = (status, why) => {
            clearTimeout(this.timer);
            reject(problem(status, why));
            this.lost();
          };
          this.timer = setTimeout(() => {
            this.fail(504, "it didn't answer");
            this.shut();
          }, ANSWER_MS);
          try {
            this.socket = new io.WebSocket(url2);
          } catch (e) {
            this.fail(400, e.message);
            return;
          }
          this.socket.onopen = () => {
            clearTimeout(this.timer);
            resolve(this);
          };
          this.socket.onmessage = (e) => {
            let m;
            try {
              m = JSON.parse(e.data);
            } catch {
              return;
            }
            this.hear(m);
          };
          this.socket.onerror = () => this.fail(503, "it couldn't be reached");
          this.socket.onclose = () => this.fail(503, "it closed the connection");
        });
        this.opened.catch(() => {
        });
      }
      lost() {
        if (this.closed) return;
        this.closed = true;
        for (const answer of [...this.offers.values()]) answer({ ok: false, status: 503, message: "the connection closed" });
        for (const s of [...this.subs.values()]) s.done({ ok: false, status: 503 });
        this.subs.clear();
        this.leave();
      }
      shut() {
        try {
          this.socket?.close();
        } catch {
        }
      }
      close() {
        this.fail(503, "closed");
        this.shut();
      }
      say(...message) {
        this.socket.send(JSON.stringify(message));
      }
      hear(m) {
        if (!Array.isArray(m)) return;
        const [type, id] = m;
        const sub = this.subs.get(id);
        if (type === "EVENT") sub?.event(m[2]);
        else if (type === "EOSE") sub?.done({ ok: true });
        else if (type === "CLOSED" && sub) {
          this.subs.delete(id);
          if (sub.live) sub.ended();
          else sub.done({ ok: false, status: refusal(m[2]), message: m[2] });
        } else if (type === "OK") this.offers.get(id)?.(m[2] ? { ok: true, status: /^duplicate:/.test(m[3]) ? 200 : 201 } : { ok: false, status: refusal(m[3]), message: String(m[3] || "it said no") });
        else if (type === "AUTH") {
          this.challenge = String(id);
          this.authed = null;
          this.challenged?.();
        }
      }
      /** Proves who is asking, once per challenge. */
      async auth() {
        if (!this.challenge) await new Promise((resolve) => {
          this.challenged = resolve;
          setTimeout(resolve, 2e3);
        });
        if (!this.challenge) return false;
        this.authed ||= this.offer(finalizeEvent({ kind: AUTH, created_at: seconds(), tags: [["relay", this.url], ["challenge", this.challenge]], content: "" }, this.secret), "AUTH");
        return (await this.authed).ok;
      }
      offer(event, verb = "EVENT") {
        return new Promise((resolve) => {
          const answer = (r) => {
            clearTimeout(timer);
            this.offers.delete(event.id);
            resolve(r);
          };
          const timer = setTimeout(() => answer({ ok: false, status: 504, message: "it didn't answer" }), ANSWER_MS);
          this.offers.set(event.id, answer);
          try {
            this.say(verb, event);
          } catch {
            answer({ ok: false, status: 503, message: "the connection closed" });
          }
        });
      }
      async publish(event) {
        await this.opened;
        let r = await this.offer(event);
        if (r.status === 401 && await this.auth()) r = await this.offer(event);
        this.io.trace?.({ method: "EVENT", url: this.url, status: r.status, statusText: statusText(r.status) });
        return r;
      }
      /** Asks a question. Resolves once the stored answers are in; with `live`, new ones keep coming until `ended`. */
      async ask(filter, onEvent, { live = false, ended = () => {
      } } = {}) {
        await this.opened;
        const once = () => new Promise((resolve) => {
          const id = `c${++this.count}`;
          const sub = { event: onEvent, ended, live: false };
          sub.done = (r2) => {
            clearTimeout(timer);
            if (live && r2.ok) sub.live = true;
            else if (this.subs.delete(id) && !this.closed) try {
              this.say("CLOSE", id);
            } catch {
            }
            resolve(r2);
          };
          const timer = setTimeout(() => sub.done({ ok: false, status: 504 }), ANSWER_MS);
          this.subs.set(id, sub);
          try {
            this.say("REQ", id, filter);
          } catch {
            sub.done({ ok: false, status: 503 });
          }
        });
        let r = await once();
        if (r.status === 401 && await this.auth()) r = await once();
        const status = r.ok ? 200 : r.status;
        this.io.trace?.({ method: "REQ", url: this.url, status, statusText: statusText(status) });
        return r;
      }
    };
    senders = /* @__PURE__ */ new WeakMap();
    nostr_default = {
      name: "Nostr",
      schemes: ["nostr:"],
      /** Nostr recognises a repeat by its id, so sending the same message again is harmless. */
      retrySafe: true,
      available() {
        return { ok: true };
      },
      /** -> {key, address, short}. The key is what makes two addresses the same person. */
      parse(address) {
        const { key, relays } = decode2(address);
        return { key, address: addressOf(key, relays.map(relayUrl).filter(Boolean).slice(0, MAX_THEIR_RELAYS)), short: short(key) };
      },
      /** answers: {relays, secret?: a key from a backup}. Contacts nobody. */
      setUp(answers) {
        const relays = [...new Set((answers.relays || []).map((r) => {
          const url2 = relayUrl(r);
          if (!url2) throw problem(400, `"${r}" isn't a relay's address. One looks like wss://relay.example.org`);
          return url2;
        }))];
        if (relays.length < 2) throw problem(400, "Pick at least two relays. Any one of them can lose messages or disappear.");
        if (answers.secret && !isHex(answers.secret)) throw problem(400, "The key in that backup isn't a Nostr key.");
        return { secret: answers.secret || bytesToHex(generateSecretKey()), relays, created: (/* @__PURE__ */ new Date()).toISOString() };
      },
      address: (account) => addressOf(getPublicKey(hexToBytes(account.secret)), account.relays),
      describe() {
        return { encrypted: true, accepts: true, receipts: false, seenBy: "Relays can see that a key receives messages, when, and how big they are. On many relays, so can anyone else." };
      },
      measure(text) {
        const bytes = new TextEncoder().encode(text).length;
        return { fits: bytes > 0 && bytes <= MAX_BYTES, parts: 1 };
      },
      /** The same 24 digits for both people, to compare over the phone. */
      code(account, address) {
        const keys = [getPublicKey(hexToBytes(account.secret)), decode2(address).key].sort();
        const hash = sha2562(new TextEncoder().encode(`wors-chat-code-1:${keys.join(":")}`));
        const digits = (i2) => (hash[i2] * 2 ** 24 + hash[i2 + 1] * 2 ** 16 + hash[i2 + 2] * 2 ** 8 + hash[i2 + 3]) % 1e4;
        return [0, 4, 8, 12, 16, 20].map((i2) => String(digits(i2)).padStart(4, "0")).join(" ");
      },
      async send(account, message, io) {
        const { key, relays: hints } = decode2(message.to);
        const known = theirRelays(hints, account.relays);
        const inbox = await inboxOf(key, known, account, io);
        const relays = inbox.length ? inbox : known;
        if (!relays.length) return { state: "waiting", status: 404, detail: "their address doesn't say which relays they use, and your relays don't know" };
        const { made } = sender(io);
        if (!made.has(message.id)) made.set(message.id, wrap(hexToBytes(account.secret), key, message));
        const { ref, event } = made.get(message.id);
        const answers = await Promise.all(relays.map(async (url2) => {
          try {
            return await outgoing(url2, io).publish(event);
          } catch (e) {
            const status2 = e.status || 503;
            io.trace?.({ method: "EVENT", url: url2, status: status2, statusText: statusText(status2) });
            return { ok: false, status: status2, message: e.message };
          }
        }));
        const took = answers.filter((a) => a.ok);
        if (took.length) {
          made.delete(message.id);
          return { state: "sent", status: took.some((a) => a.status === 201) ? 201 : 200, ref, detail: `${took.length} of ${relays.length} relays took it` };
        }
        const soon = answers.find((a) => a.status === 429 || a.status >= 500);
        const { status, message: detail } = soon || answers[0];
        return { state: soon ? "waiting" : "failed", status, ref, detail };
      },
      /** Reads your relays until io.signal stops it, telling io.on() about messages, refusals and connections. */
      async receive(account, io) {
        const secret = hexToBytes(account.secret);
        const me = getPublicKey(secret);
        const saved = await io.state.get() || {};
        const synced = { ...saved.synced };
        const seen = new Map(Object.entries(saved.seen || {}));
        const servers = new Map(account.relays.map((url2) => [url2, { url: url2, status: 0, statusText: statusText(0) }]));
        let unsaved = 0;
        const report = (url2, status) => {
          servers.set(url2, { url: url2, status, statusText: statusText(status) });
          const all = [...servers.values()];
          io.on({ type: "connection", connected: all.filter((s) => s.status === 101).length, total: all.length, servers: all });
        };
        let saving = null;
        async function save() {
          clearTimeout(saving);
          saving = null;
          const oldest = Math.max(0, ...Object.values(synced)) - 30 * DAY;
          for (const [id, at] of seen) if (at < oldest) seen.delete(id);
          try {
            await io.state.set({ synced, seen: Object.fromEntries(seen) });
          } catch {
          }
        }
        const remember = (id, event) => {
          seen.set(id, Math.min(event.created_at, seconds()));
          saving ||= setTimeout(save, 500);
        };
        const refuse = (status, detail) => io.on({ type: "refused", status, detail });
        async function take(event) {
          if (!event || event.kind !== WRAP || !isHex(event.id) || seen.has(event.id)) return;
          if (!Array.isArray(event.tags) || !event.tags.some((t) => t[0] === "p" && t[1] === me)) return;
          if (!verifyEvent(event)) {
            await refuse(400, "a relay changed it");
            return;
          }
          let m;
          try {
            m = unwrap(secret, event);
          } catch (e) {
            remember(event.id, event);
            await refuse(e.status || 400, e.status ? e.message : "it couldn't be decrypted");
            return;
          }
          if (m.group) await refuse(415, "it's for a group, which Chat can't show yet");
          else if (!m.mine && [MESSAGE, FILE].includes(m.kind) && !seen.has(m.id)) {
            const kept = await io.on({
              type: "message",
              id: m.id,
              from: m.from,
              address: addressOf(m.from),
              short: short(m.from),
              encrypted: true,
              at: new Date(Math.min(m.created, Date.now())).toISOString(),
              text: m.kind === FILE ? "[A file, which Chat can't receive yet]" : m.text
            });
            if (kept === false) return;
          }
          remember(event.id, event);
          remember(m.id, event);
        }
        let line2 = Promise.resolve();
        const queue = (event) => {
          line2 = line2.then(() => take(event)).catch((e) => {
            unsaved++;
            return refuse(507, `it couldn't be saved: ${e.message}`);
          }).catch(() => {
          });
          return line2;
        };
        const announce = finalizeEvent({ kind: RELAY_LIST, created_at: Math.floor(Date.parse(account.created) / 1e3), tags: account.relays.map((r) => ["relay", r]), content: "" }, secret);
        async function listen(url2) {
          let wait = 1e3;
          while (!io.signal.aborted) {
            const relay = new Relay(url2, io, secret);
            const stop = () => relay.close();
            io.signal.addEventListener("abort", stop);
            let status = 503;
            try {
              await relay.opened;
              const began = seconds(), before = unsaved;
              const filter = { kinds: [WRAP], "#p": [me], ...synced[url2] ? { since: synced[url2] - LOOK_BACK } : {} };
              let batch = [], reading = true;
              const live = await relay.ask({ ...filter, limit: 500 }, (e) => {
                if (reading) batch.push(e);
                else queue(e);
              }, { live: true, ended: () => relay.close() });
              reading = false;
              if (!live.ok) throw problem(live.status, "it won't let us read");
              report(url2, 101);
              wait = 1e3;
              for (let n = 0; batch.length && n < MAX_PAGES; n++) {
                const fresh = batch.some((e) => e && !seen.has(e.id));
                const until = Math.min(...batch.map((e) => Number(e?.created_at) || Infinity));
                for (const e of batch.reverse()) queue(e);
                await line2;
                if (!fresh || !Number.isFinite(until)) break;
                const older = [], had = new Set(batch.map((e) => e?.id));
                const r = await relay.ask({ ...filter, until, limit: 500 }, (e) => older.push(e));
                if (!r.ok) throw problem(r.status, "it stopped answering");
                batch = older.filter((e) => e && !had.has(e.id));
              }
              if (unsaved === before) {
                synced[url2] = began;
                await save();
              }
              relay.publish(announce).catch(() => {
              });
              await relay.gone;
            } catch (e) {
              status = e.status || status;
            }
            io.signal.removeEventListener("abort", stop);
            relay.close();
            if (io.signal.aborted) break;
            report(url2, status);
            await new Promise((resolve) => {
              let off = () => {
              };
              const go = () => {
                clearTimeout(timer);
                io.signal.removeEventListener("abort", go);
                off();
                resolve();
              };
              const timer = setTimeout(go, wait + random(500));
              io.signal.addEventListener("abort", go);
              if (io.onWake) off = io.onWake(go);
            });
            wait = Math.min(wait * 2, 3e5);
          }
        }
        await Promise.all(account.relays.map(listen));
        await line2;
        if (saving) await save();
      }
    };
  }
});

// os/chat/backends.js
var backends_exports = {};
__export(backends_exports, {
  default: () => backends_default
});
var backends_default;
var init_backends = __esm({
  "os/chat/backends.js"() {
    init_nostr();
    backends_default = { nostr: nostr_default };
  }
});

// os/npm.js
var WORLD = "/var/lib/npm/world.json";
var ROOT = "/node_modules";
var DEFAULT_REGISTRY = "https://registry.npmjs.org/";
var STATUS = { 400: "Bad Request", 404: "Not Found", 409: "Conflict", 416: "Range Not Satisfiable", 422: "Unprocessable Content", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable" };
var fail = (status, message) => Object.assign(new Error(message), { status, statusText: STATUS[status] || "" });
var FULL = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
var PARTIAL = /^v?(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
var ver = (major, minor, patch, pre = []) => ({ major, minor, patch, pre });
function parse(v) {
  const m = FULL.exec(String(v).trim());
  return m && ver(+m[1], +m[2], +m[3], m[4] ? m[4].split(".") : []);
}
function partial(s) {
  const m = PARTIAL.exec(s);
  if (!m) return null;
  const n = (x) => x === void 0 || /^[xX*]$/.test(x) ? null : +x;
  return ver(n(m[1]), n(m[2]), n(m[3]), m[4] ? m[4].split(".") : []);
}
var fill = (p) => ver(p.major ?? 0, p.minor ?? 0, p.patch ?? 0, p.pre);
function compare(a, b) {
  if (typeof a === "string") a = parse(a);
  if (typeof b === "string") b = parse(b);
  for (const k of ["major", "minor", "patch"]) if (a[k] !== b[k]) return a[k] - b[k];
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i2 = 0; ; i2++) {
    const x = a.pre[i2], y = b.pre[i2];
    if (x === void 0 && y === void 0) return 0;
    if (x === void 0) return -1;
    if (y === void 0) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return +x - +y;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
}
function comparators(range) {
  const out = [];
  const hyphen = /^\s*(\S+)\s+-\s+(\S+)\s*$/.exec(range);
  if (hyphen) {
    const lo = partial(hyphen[1]), hi = partial(hyphen[2]);
    if (!lo || !hi) throw fail(400, `invalid range: ${range}`);
    out.push([">=", fill(lo)]);
    if (hi.major === null) return out;
    if (hi.minor === null) out.push(["<", ver(hi.major + 1, 0, 0)]);
    else if (hi.patch === null) out.push(["<", ver(hi.major, hi.minor + 1, 0)]);
    else out.push(["<=", hi]);
    return out;
  }
  for (const token of range.replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, "$1").split(/\s+/).filter(Boolean)) {
    const m = /^(>=|<=|>|<|=|\^|~>?|)(.*)$/.exec(token);
    const op = m[1], p = partial(m[2]);
    if (!p) throw fail(400, `invalid range: ${range}`);
    if (p.major === null) {
      if (op === "<" || op === ">") out.push(["<", ver(0, 0, 0)]);
      continue;
    }
    const full = p.minor !== null && p.patch !== null;
    const next = p.minor === null ? ver(p.major + 1, 0, 0) : ver(p.major, p.minor + 1, 0);
    if (op === "^") {
      const hi = p.major > 0 || p.minor === null ? ver(p.major + 1, 0, 0) : p.minor > 0 || p.patch === null ? ver(0, p.minor + 1, 0) : ver(0, 0, p.patch + 1);
      out.push([">=", fill(p)], ["<", hi]);
    } else if (op === "~" || op === "~>") out.push([">=", fill(p)], ["<", next]);
    else if (op === ">") out.push(full ? [">", p] : [">=", next]);
    else if (op === ">=") out.push([">=", fill(p)]);
    else if (op === "<") out.push(["<", fill(p)]);
    else if (op === "<=") out.push(full ? ["<=", p] : ["<", next]);
    else out.push(...full ? [["=", p]] : [[">=", fill(p)], ["<", next]]);
  }
  return out;
}
function satisfies(version, range = "*") {
  const v = parse(version);
  if (!v) return false;
  return String(range).split("||").some((part) => {
    const cs = comparators(part.trim() || "*");
    if (v.pre.length && !cs.some(([, c]) => c.pre.length && c.major === v.major && c.minor === v.minor && c.patch === v.patch)) return false;
    return cs.every(([op, c]) => {
      const d = compare(v, c);
      return op === ">=" ? d >= 0 : op === ">" ? d > 0 : op === "<" ? d < 0 : op === "<=" ? d <= 0 : d === 0;
    });
  });
}
var NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
function parseSpec(spec) {
  spec = String(spec).trim();
  const at = spec.lastIndexOf("@");
  const name = at > 0 ? spec.slice(0, at) : spec;
  const range = at > 0 ? spec.slice(at + 1) || "latest" : "latest";
  if (!NAME.test(name)) {
    if (/^(https?:|git[+:]|github:|file:|\.{0,2}\/)/.test(spec)) throw fail(501, `${spec}: WOrS installs from the registry only. (It has fetch(), not git.)`);
    throw fail(400, `${spec}: not a valid package name`);
  }
  if (/^(https?:|git[+:]|github:|file:|npm:)/.test(range)) throw fail(501, `${spec}: WOrS installs from the registry only`);
  return { name, range };
}
async function registry() {
  try {
    const m = /^\s*registry\s*=\s*(\S+)/m.exec(await fs.read("/etc/npmrc"));
    if (m) return m[1].endsWith("/") ? m[1] : m[1] + "/";
  } catch {
  }
  return DEFAULT_REGISTRY;
}
async function get(url2, what, init = {}) {
  let r;
  for (let attempt = 0; ; attempt++) {
    try {
      r = await fetch(url2, { cache: "no-store", ...init });
      if (r.status !== 429 && r.status < 500 || attempt >= 4) break;
    } catch (e) {
      if (attempt >= 4) throw fail(503, `${what}: the registry is unreachable (${e.message})`);
    }
    await new Promise((ok) => setTimeout(ok, 500 * 2 ** attempt));
  }
  if (r.status === 404) throw fail(404, `${what} is not in the npm registry. (Typo? Squatter? Left-pad incident?)`);
  if (!r.ok) throw fail(502, `${what}: the registry answered ${r.status} ${r.statusText}`);
  return r;
}
async function packument(ctx, name) {
  if (!ctx.packuments.has(name)) {
    const url2 = ctx.registry + name.replace("/", "%2f");
    ctx.packuments.set(name, get(url2, `'${name}'`, { headers: { Accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8" } }).then((r) => r.json()));
  }
  return ctx.packuments.get(name);
}
function pickVersion(doc, range) {
  const tags = doc["dist-tags"] || {};
  const versions = doc.versions || {};
  if (tags[range] && versions[tags[range]]) return versions[tags[range]];
  if (versions[range]) return versions[range];
  if (tags.latest && versions[tags.latest] && satisfies(tags.latest, range)) return versions[tags.latest];
  const best = Object.keys(versions).filter((v) => satisfies(v, range)).sort(compare).pop();
  if (!best) throw fail(416, `no version of ${doc.name} satisfies '${range}' (latest is ${tags.latest || "nothing"})`);
  return versions[best];
}
var td = new TextDecoder();
async function untgz(tgz) {
  const tar = await new Response(tgz.stream().pipeThrough(new DecompressionStream("gzip"))).blob();
  const files2 = [];
  let off = 0, longName = null, paxPath = null;
  while (off + 512 <= tar.size) {
    const h2 = new Uint8Array(await tar.slice(off, off + 512).arrayBuffer());
    if (h2.every((b) => b === 0)) break;
    const str = (a, b) => {
      const s = td.decode(h2.subarray(a, b));
      const z = s.indexOf("\0");
      return z < 0 ? s : s.slice(0, z);
    };
    const size = parseInt(str(124, 136).trim() || "0", 8) || 0;
    const type = h2[156];
    const data = off + 512;
    off = data + Math.ceil(size / 512) * 512;
    if (type === 76) {
      longName = (await tar.slice(data, data + size).text()).replace(/\0[\s\S]*$/, "");
      continue;
    }
    if (type === 120) {
      const m = /\d+ path=([^\n]*)\n/.exec(await tar.slice(data, data + size).text());
      paxPath = m ? m[1] : null;
      continue;
    }
    if (type === 103) continue;
    let name = str(0, 100);
    const ustarPrefix = str(345, 500);
    if (ustarPrefix) name = `${ustarPrefix}/${name}`;
    if (paxPath) name = paxPath;
    else if (longName) name = longName;
    paxPath = longName = null;
    if (type !== 0 && type !== 48 && type !== 55) continue;
    files2.push({ name, blob: tar.slice(data, data + size) });
  }
  return files2;
}
async function verify(blob, dist, name) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  const sri = String(dist.integrity || "").split(/\s+/).find((s) => s.startsWith("sha512-"));
  if (!subtle) return "unchecked (no SubtleCrypto here: not a secure context)";
  if (!sri && !dist.shasum) return "unchecked (the registry sent no checksum)";
  const algo = sri ? "SHA-512" : "SHA-1";
  const digest = new Uint8Array(await blob.arrayBuffer().then(subtle.digest.bind(subtle, algo)));
  let ok;
  if (sri) ok = btoa(String.fromCharCode(...digest)) === sri.slice(7);
  else ok = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("") === dist.shasum;
  if (!ok) throw fail(422, `${name}: integrity check failed. The tarball is not what the registry promised. Not installing it.`);
  return algo.toLowerCase();
}
async function readPkg(dir) {
  try {
    return JSON.parse(await fs.read(`${dir}/package.json`));
  } catch {
    return null;
  }
}
async function readWorld() {
  try {
    return { explicit: {}, added: {}, ...JSON.parse(await fs.read(WORLD)) };
  } catch {
    return { explicit: {}, added: {} };
  }
}
var writeWorld = (w) => fs.write(WORLD, JSON.stringify(w, null, 2), { parents: true });
var unalias = (range) => String(range).startsWith("npm:") ? parseSpec(range.slice(4)) : null;
async function writeHard(path, blob) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.write(path, blob, { parents: true });
    } catch (e) {
      if (e.status || attempt >= 3) throw e;
      await new Promise((ok) => setTimeout(ok, 300 * 2 ** attempt));
    }
  }
}
async function place(ctx, name, range, root, top) {
  const dir = `${root}/${name}`;
  const alias = unalias(range);
  if (alias) range = alias.range;
  const doc = await packument(ctx, alias ? alias.name : name);
  const v = pickVersion(doc, range);
  const existing = await readPkg(dir);
  if (existing && (existing.version === v.version || !top && satisfies(existing.version, range))) {
    ctx.claimed.set(dir, existing.version);
    return { name, version: existing.version, dir, pkg: existing, fresh: false };
  }
  ctx.claimed.set(dir, v.version);
  const dist = v.dist || {};
  if (!dist.tarball) throw fail(502, `${name}@${v.version} has no tarball`);
  ctx.log(`GET ${dist.tarball}`);
  const tgz = await (await get(dist.tarball, `${name}@${v.version}`)).blob();
  const checked = await verify(tgz, dist, `${name}@${v.version}`);
  const files2 = await untgz(tgz);
  if (existing) await fs.rm(dir, { recursive: true });
  let pkg = null;
  for (const f of files2) {
    const rel = f.name.replace(/^\/*[^/]+\//, "");
    if (!rel || rel.split("/").includes("..")) continue;
    await writeHard(`${dir}/${rel}`, f.blob);
    if (rel === "package.json") pkg = JSON.parse(await f.blob.text());
  }
  pkg = pkg || { name, version: v.version };
  ctx.added.push({ name, version: v.version, dir, size: tgz.size, integrity: checked });
  ctx.log(`+ ${name}@${v.version}  ${fmtBytes(tgz.size)}  integrity: ${checked}${v.deprecated ? `  (deprecated: ${v.deprecated})` : ""}`);
  const rels = new Set(files2.map((f) => f.name.replace(/^\/*[^/]+\//, "")));
  const built = top && !pkg.wors && !rels.has("index.html") && APP_DIRS.slice(1).some((d) => d !== "public/" && rels.has(`${d}index.html`));
  if (built && (Object.keys(v.dependencies || {}).length || Object.keys(v.peerDependencies || {}).length)) {
    ctx.log(`  ${name} ships a built site, with its dependencies bundled in: not installing them`);
    return { name, version: v.version, dir, pkg, fresh: true };
  }
  const optionalPeer = (d) => v.peerDependenciesMeta && v.peerDependenciesMeta[d] && v.peerDependenciesMeta[d].optional;
  const peers = Object.entries(v.peerDependencies || {}).filter(([d]) => !optionalPeer(d) && !(v.dependencies && d in v.dependencies));
  for (const [dep, depRange] of [...Object.entries(v.dependencies || {}), ...peers]) {
    const topDir = `${ctx.root}/${dep}`;
    const claimed = ctx.claimed.get(topDir) || (await readPkg(topDir))?.version;
    if (claimed && satisfies(claimed, unalias(depRange)?.range || depRange)) continue;
    await place(ctx, dep, depRange, claimed ? `${dir}/node_modules` : ctx.root, false);
  }
  return { name, version: v.version, dir, pkg, fresh: true };
}
var slugOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
async function rootRelative(file) {
  const html = await fs.read(file);
  const here = file.slice(0, file.lastIndexOf("/"));
  const refs = /* @__PURE__ */ new Set();
  for (const m of html.matchAll(/\b(?:src|href|content)=["'](\/(?!\/)[^"'?#]*)/gi)) refs.add(m[1]);
  const ours = /* @__PURE__ */ new Set();
  for (const ref of refs) if (ref !== "/" && await fs.exists(here + ref)) ours.add(ref);
  const out = html.replace(/\b((?:src|href|content)=["'])(\/(?!\/)[^"'?#]*)/gi, (m, attr, ref) => ours.has(ref) ? `${attr}.${ref}` : m);
  if (out !== html) await fs.write(file, out);
}
async function appFor(name) {
  for (const e of await fs.list("/apps").catch(() => [])) {
    if (!e.name.endsWith(".wapp")) continue;
    try {
      const w = await fs.readJson(`/apps/${e.name}`);
      if (w.npm && w.npm.replace(/@[^@]*$/, "") === name) return `/apps/${e.name}`;
    } catch {
    }
  }
  return null;
}
var APP_DIRS = ["", "dist/", "build/", "public/", "www/", "app/", "site/", "out/"];
function appEntryIn(paths) {
  const have = new Set([...paths].map((p) => String(p).replace(/^\/+/, "")));
  for (const d of APP_DIRS) if (have.has(`${d}index.html`)) return `${d}index.html`;
  return null;
}
var UNBUILT = /%PUBLIC_URL%|<script[^>]+src=["'][^"']*\.(tsx?|jsx|vue|svelte)["']|<script[^>]+src=["']\/?src\/main\.[jt]s["']/i;
async function makeApp(pkg, dir) {
  let w = pkg.wors;
  if (w === true) w = {};
  if (typeof w === "string") w = { entry: w };
  if (!w || typeof w !== "object") {
    let found = null;
    for (const d of APP_DIRS) {
      const p = `${dir}/${d}index.html`;
      if (await fs.exists(p) && !UNBUILT.test(await fs.read(p))) {
        found = `${d}index.html`;
        break;
      }
    }
    if (!found) return null;
    w = { entry: found };
  }
  const entry = String(w.entry || "index.html").replace(/^\.?\/+/, "");
  if (!await fs.exists(`${dir}/${entry}`)) throw fail(422, `${pkg.name}'s package.json says its WOrS entry is ${entry}, and the package has no such file`);
  if (/\.html?$/i.test(entry)) await rootRelative(`${dir}/${entry}`);
  const appName = String(w.name || pkg.name);
  const path = await appFor(pkg.name) || `/apps/${slugOf(appName)}.wapp`;
  const other = await fs.readJson(path).catch(() => null);
  if (other && !other.npm) throw fail(409, `${path} already exists and wasn't installed by npm. Uninstall ${other.name} first.`);
  const deps = Object.keys(pkg.dependencies || {});
  if (deps.length && /\.html?$/i.test(entry)) {
    const file = `${dir}/${entry}`;
    const html = await fs.read(file);
    if (!/type=["']?importmap/i.test(html)) {
      const tag = `<script type="importmap">${JSON.stringify(await importMap())}<\/script>`;
      await fs.write(file, /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}
${tag}`) : tag + "\n" + html);
    }
  }
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read("/etc/kernel.css").catch(() => ""));
  const wapp = {
    name: appName,
    icon: String(w.icon || "\u{1F4E6}"),
    entry: `fs:${dir}/${entry}`,
    bundled,
    size: bundled ? "2.4 GB (node_modules not included)" : "see node_modules",
    npm: `${pkg.name}@${pkg.version}`,
    description: pkg.description || "",
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(path, JSON.stringify(wapp, null, 2));
  return path;
}
async function install(specs, { log = () => {
} } = {}) {
  if (typeof specs === "string") specs = [specs];
  if (!specs.length) throw fail(400, "usage: npm install <package>[@version] ...");
  const t0 = performance.now();
  const ctx = { registry: await registry(), packuments: /* @__PURE__ */ new Map(), claimed: /* @__PURE__ */ new Map(), added: [], log, root: ROOT };
  const world = await readWorld();
  const packages = [];
  for (const spec of specs) {
    const { name, range } = parseSpec(spec);
    const placed = await place(ctx, name, range, ROOT, true);
    const app = await makeApp(placed.pkg, placed.dir);
    world.explicit[name] = { version: placed.version, range: range === "latest" ? `^${placed.version}` : range, ...app ? { app } : {} };
    packages.push({ name, version: placed.version, dir: placed.dir, app, fresh: placed.fresh });
  }
  for (const a of ctx.added) if (a.dir.split("/node_modules/").length === 2) world.added[a.name] = a.version;
  await writeWorld(world);
  const secs = ((performance.now() - t0) / 1e3).toFixed(1);
  log(ctx.added.length ? `added ${ctx.added.length} package${ctx.added.length === 1 ? "" : "s"} in ${secs}s` : `up to date in ${secs}s`);
  return { added: ctx.added, packages };
}
async function installProject(dir, { log = () => {
}, dev = true } = {}) {
  const pkg = await readPkg(dir);
  if (!pkg) throw fail(404, `no package.json in ${dir}. Name a package to install it for everyone: npm install <pkg>`);
  const t0 = performance.now();
  const root = `${dir}/node_modules`;
  const ctx = { registry: await registry(), packuments: /* @__PURE__ */ new Map(), claimed: /* @__PURE__ */ new Map(), added: [], log, root };
  const wanted = { ...pkg.dependencies || {}, ...dev ? pkg.devDependencies || {} : {} };
  const packages = [];
  for (const [name, range] of Object.entries(wanted)) {
    const placed = await place(ctx, name, range, root, true);
    packages.push({ name, version: placed.version, dir: placed.dir, fresh: placed.fresh });
  }
  const secs = ((performance.now() - t0) / 1e3).toFixed(1);
  log(ctx.added.length ? `added ${ctx.added.length} package${ctx.added.length === 1 ? "" : "s"} to ${root} in ${secs}s` : `up to date in ${secs}s`);
  return { added: ctx.added, packages };
}
async function ls() {
  const world = await readWorld();
  const out = [];
  const names = [];
  for (const e of await fs.list(ROOT).catch(() => [])) {
    if (e.type !== "dir" || e.name.startsWith(".")) continue;
    if (e.name.startsWith("@")) for (const s of await fs.list(`${ROOT}/${e.name}`).catch(() => [])) names.push(`${e.name}/${s.name}`);
    else names.push(e.name);
  }
  for (const name of names) {
    const pkg = await readPkg(`${ROOT}/${name}`);
    if (!pkg) continue;
    out.push({ name, version: pkg.version, description: pkg.description || "", explicit: !!world.explicit[name], app: world.explicit[name]?.app || null, dependencies: pkg.dependencies || {} });
  }
  return out;
}
async function uninstall(names, { log = () => {
} } = {}) {
  if (typeof names === "string") names = [names];
  if (!names.length) throw fail(400, "usage: npm uninstall <package> ...");
  const world = await readWorld();
  const removed = [];
  for (const name of names) {
    const { name: n } = parseSpec(name);
    if (!await fs.exists(`${ROOT}/${n}`)) throw fail(404, `${n} is not installed`);
    const app = world.explicit[n]?.app || await appFor(n);
    if (app) await fs.rm(app).catch(() => {
    });
    await fs.rm(`${ROOT}/${n}`, { recursive: true });
    delete world.explicit[n];
    delete world.added[n];
    removed.push(n);
    log(`- ${n}${app ? ` (and ${app})` : ""}`);
  }
  const needed = /* @__PURE__ */ new Set();
  const queue = Object.keys(world.explicit);
  while (queue.length) {
    const n = queue.pop();
    if (needed.has(n)) continue;
    needed.add(n);
    const pkg = await readPkg(`${ROOT}/${n}`);
    queue.push(...Object.keys(pkg?.dependencies || {}));
  }
  for (const n of Object.keys(world.added)) {
    if (needed.has(n)) continue;
    await fs.rm(`${ROOT}/${n}`, { recursive: true }).catch(() => {
    });
    delete world.added[n];
    removed.push(n);
    log(`- ${n} (nothing needs it now)`);
  }
  await writeWorld(world);
  log(`removed ${removed.length} package${removed.length === 1 ? "" : "s"}`);
  return { removed };
}
async function search(text, { size = 20 } = {}) {
  if (!String(text || "").trim()) throw fail(400, "usage: npm search <words>");
  const r = await get(`${await registry()}-/v1/search?text=${encodeURIComponent(text)}&size=${size}`, `search '${text}'`);
  return ((await r.json()).objects || []).map((o) => ({
    name: o.package.name,
    version: o.package.version,
    description: o.package.description || "",
    keywords: o.package.keywords || []
  }));
}
var KNOWN_APPS = [
  // Checked by scripts/npm-survey.mjs --apps: installs, opens, works from /node_modules.
  { name: "@jeremyckahn/farmhand", title: "Farmhand", icon: "\u{1F9D1}\u200D\u{1F33E}", note: "A farming game. Plant, harvest, sell, repeat." }
];
var LISTING = "https://data.jsdelivr.com/v1/packages/npm/";
async function files(name, version = "latest") {
  const r = await get(`${LISTING}${name}@${version}?structure=flat`, `jsDelivr's list of ${name}'s files`);
  return ((await r.json()).files || []).map((f) => f.name);
}
async function discover(text = "", { size = 40, onProgress = () => {
} } = {}) {
  const words = String(text || "").trim();
  const reg = await registry();
  if (reg !== DEFAULT_REGISTRY) throw fail(501, `finding apps reads jsDelivr's copy of the public registry, and /etc/npmrc points at ${reg}. Use npm search.`);
  const known = new Map(KNOWN_APPS.map((k) => [k.name, k]));
  const hits = [];
  const add = (h2) => {
    if (!hits.some((x) => x.name === h2.name)) hits.push(h2);
  };
  for (const h2 of await search(words ? `${words} keywords:wors-app` : "keywords:wors-app", { size })) add(h2);
  if (!words) for (const k of KNOWN_APPS) add({ name: k.name, version: "latest", description: k.note, keywords: [] });
  else for (const h2 of await search(words, { size })) add(h2);
  const out = [];
  let checked = 0;
  const queue = [...hits];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let h2 = queue.shift(); h2; h2 = queue.shift()) {
      const k = known.get(h2.name);
      const made = h2.keywords.includes("wors-app");
      let entry = null;
      try {
        entry = appEntryIn(await files(h2.name, h2.version));
      } catch {
      }
      onProgress(++checked, hits.length);
      if (!entry && !made) continue;
      out.push({ name: h2.name, version: h2.version, description: h2.description, entry, why: made ? "wors" : k ? "checked" : "page", title: k?.title, icon: k?.icon });
    }
  }));
  const rank = { wors: 0, checked: 1, page: 2 };
  return out.sort((a, b) => rank[a.why] - rank[b.why] || hits.indexOf(hits.find((h2) => h2.name === a.name)) - hits.indexOf(hits.find((h2) => h2.name === b.name)));
}
var url = (spec) => `${prefix}node_modules/${spec}`;
async function importMap() {
  const imports = {};
  const scopes = {};
  for (const p of await ls()) {
    imports[p.name] = url(p.name);
    imports[p.name + "/"] = url(p.name) + "/";
  }
  const scope = (dir) => scopes[`${prefix}fs${dir}/`] ||= {};
  const walk2 = async (root, at) => {
    for (const e of await fs.list(root).catch(() => [])) {
      if (e.type !== "dir" || e.name.startsWith(".")) continue;
      const names = e.name.startsWith("@") ? (await fs.list(`${root}/${e.name}`).catch(() => [])).map((x) => `${e.name}/${x.name}`) : [e.name];
      for (const name of names) {
        const dir = `${root}/${name}`;
        const pkg = await readPkg(dir);
        if (!pkg) continue;
        const route = `${at}${name}`;
        if (root !== ROOT) {
          const s = scope(root.slice(0, -"/node_modules".length));
          s[name] = url(route);
          s[name + "/"] = url(route) + "/";
        }
        if (pkg.imports && typeof pkg.imports === "object") {
          for (const k of Object.keys(pkg.imports)) if (k.startsWith("#") && !k.includes("*")) scope(dir)[k] = url(`${route}/%23${k.slice(1)}`);
        }
        await walk2(`${dir}/node_modules`, `${route}/node_modules/`);
      }
    }
  };
  await walk2(ROOT, "");
  return Object.keys(scopes).length ? { imports, scopes } : { imports };
}
var npm = { install, installProject, uninstall, ls, search, discover, files, appEntryIn, KNOWN_APPS, APP_DIRS, url, importMap, parseSpec, satisfies, compare, pickVersion, untgz, registry, ROOT, WORLD };

// os/prefs.js
var varRe = (name) => new RegExp(`(--${name}\\s*:\\s*)([^;]*)(;)`);
function setCssVar(css, name, value, comment = "") {
  let t = String(css || "");
  if (varRe(name).test(t)) return t.replace(varRe(name), (_, a, __, c) => `${a}${value}${c}`);
  const line2 = `${comment ? `  /* ${comment} */
` : ""}  --${name}: ${value};
`;
  if (/:root\s*\{/.test(t)) return t.replace(/:root\s*\{\n?/, (m) => `${m.endsWith("\n") ? m : m + "\n"}${line2}`);
  return `${t}${t && !t.endsWith("\n") ? "\n" : ""}:root {
${line2}}
`;
}
var blockRe = (tag) => new RegExp(`/\\* wors:${tag} \\*/[\\s\\S]*?/\\* /wors:${tag} \\*/\\n?`);
function getBlock(css, tag) {
  const m = String(css || "").match(blockRe(tag));
  return m ? m[0] : null;
}
function setBlock(css, tag, body, { before = [] } = {}) {
  let t = String(css || "");
  const block = body ? `/* wors:${tag} */
${body.replace(/\n?$/, "\n")}/* /wors:${tag} */
` : "";
  if (blockRe(tag).test(t)) return t.replace(blockRe(tag), block);
  if (!block) return t;
  for (const b of before) {
    const m = t.match(blockRe(b));
    if (m) return t.slice(0, m.index) + block + t.slice(m.index);
  }
  return t + (t && !t.endsWith("\n") ? "\n" : "") + block;
}
function blockSettings(css, tag) {
  const b = getBlock(css, tag);
  const m = b && b.match(/^\/\* wors:[a-z0-9-]+ \*\/\n\/\* (\{.*\}) \*\//);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}
var ACCENTS = [
  ["Periwinkle", "#7c7cff"],
  ["Ocean", "#2f80ed"],
  ["Teal", "#14a3a3"],
  ["Leaf", "#2fa84f"],
  ["Amber", "#e8a317"],
  ["Coral", "#f0644b"],
  ["Rose", "#e0457b"],
  ["Grape", "#9b51e0"],
  ["Graphite", "#6b7280"]
];
var LIGHT = `--wors-bg: radial-gradient(1200px 700px at 20% 10%, #c9cdfb 0%, transparent 60%), radial-gradient(900px 600px at 90% 90%, #f3c8e6 0%, transparent 60%), #eef0f8;
  --wors-fg: #1b1d30; --wors-muted: #5b5e78; --wors-surface: #f7f8fc; --wors-surface-2: #eceef6; --wors-border: rgba(24, 26, 56, .14);
  --wors-window-bg: #fcfcff; --wors-titlebar-bg: #e3e6f3; --wors-titlebar-fg: #1b1d30; --wors-titlebar-inactive-bg: #f0f1f8;
  --wors-taskbar-bg: rgba(246, 247, 252, .86); --wors-statusbar-bg: rgba(246, 247, 252, .7); --wors-navbar-bg: rgba(246, 247, 252, .92);
  --wors-hover: rgba(24, 26, 56, .06); --wors-pressed: rgba(24, 26, 56, .12); --wors-input-bg: #fff; --wors-scrim: rgba(30, 32, 60, .25);
  --wors-shadow: 0 18px 50px rgba(30, 32, 70, .18), 0 2px 8px rgba(30, 32, 70, .12); --wors-ok: #1f9d55; --wors-danger: #d93a4a;
  --wors-icon-label-fg: #1b1d30; --wors-icon-label-shadow: 0 1px 2px rgba(255, 255, 255, .8);
  color-scheme: light;`;
function themeCss({ mode = "dark", accent = "" } = {}) {
  const lines = [`/* ${JSON.stringify({ mode, accent })} */`];
  if (mode === "light") lines.push(`:root {
  ${LIGHT}
}`);
  if (mode === "auto") lines.push(`@media (prefers-color-scheme: light) {
  :root {
  ${LIGHT}
  }
}`);
  if (accent) lines.push(`:root { --wors-accent: ${accent}; }`);
  return lines.join("\n");
}
function readTheme(css) {
  const s = blockSettings(css, "theme") || {};
  return { mode: ["light", "dark", "auto"].includes(s.mode) ? s.mode : "dark", accent: s.accent || "" };
}
var setTheme = (css, opts) => setBlock(css, "theme", themeCss(opts), { before: ["a11y", "wallpaper"] });
var TEXT_SIZES = [[0.9, "Small"], [1, "Default"], [1.15, "Large"], [1.3, "Larger"], [1.5, "Largest"]];
function a11yCss({ scale = 1, contrast = false, motion = true } = {}) {
  scale = Math.min(2, Math.max(0.75, Number(scale) || 1));
  const out = [];
  if (scale !== 1) {
    out.push(
      `:root { --wors-text-scale: ${scale}; --wors-taskbar-height: ${Math.round(46 * scale)}px; }`,
      `body.wors-app, .wors-taskbar > *, .wors-menu, .wors-context, .wors-toasts, .wors-panel, .wors-icons, .wors-switcher, .wors-statusbar, .wors-lock, .wors-dialog { zoom: ${scale}; }`
    );
  }
  if (contrast) {
    out.push(`:root {
  --wors-bg: #000; --wors-fg: #fff; --wors-muted: #e6e6e6; --wors-accent: #ffd400; --wors-accent-fg: #000;
  --wors-surface: #000; --wors-surface-2: #111; --wors-border: #fff; --wors-window-bg: #000;
  --wors-titlebar-bg: #1a1a1a; --wors-titlebar-inactive-bg: #000; --wors-titlebar-fg: #fff; --wors-taskbar-bg: #000;
  --wors-hover: rgba(255, 212, 0, .25); --wors-pressed: rgba(255, 212, 0, .4); --wors-input-bg: #000;
  --wors-danger: #ff6b6b; --wors-ok: #6bff8f; --wors-shadow: none; --wors-focus-ring: 3px solid #ffd400;
  --wors-icon-label-fg: #fff; --wors-icon-label-shadow: 0 0 2px #000, 0 0 4px #000; --wors-selected: rgba(255, 212, 0, .3);
  --wors-statusbar-bg: #000; --wors-navbar-bg: #000; --wors-scrim: rgba(0, 0, 0, .7);
  color-scheme: dark;
}
.wors-window, .wors-menu, .wors-context, .wors-panel, .wors-toast { border: 2px solid #fff !important; }
.wors-focused { outline: 3px solid var(--wors-accent); }
a { color: #ffd400 !important; text-decoration: underline !important; }`);
  }
  if (!motion) out.push("*, *::before, *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; scroll-behavior: auto !important; }");
  if (!out.length) return "";
  return [`/* ${JSON.stringify({ scale, contrast: !!contrast, motion: !!motion })} */`, ...out].join("\n");
}
function readA11y(css) {
  const s = blockSettings(css, "a11y") || {};
  return { scale: Number(s.scale) || 1, contrast: !!s.contrast, motion: s.motion !== false };
}
var setA11y = (css, opts) => setBlock(css, "a11y", a11yCss(opts), { before: ["wallpaper"] });
var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
var pad = (n) => String(n).padStart(2, "0");
function formatTime(d, { hour12 = false, seconds: seconds2 = false } = {}) {
  let h2 = d.getHours();
  let suffix = "";
  if (hour12) {
    suffix = h2 < 12 ? " AM" : " PM";
    h2 = h2 % 12 || 12;
  }
  return `${hour12 ? h2 : pad(h2)}:${pad(d.getMinutes())}${seconds2 ? ":" + pad(d.getSeconds()) : ""}${suffix}`;
}
function formatDate(d, { long = false } = {}) {
  if (long) return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return `${DAYS[d.getDay()].slice(0, 3)} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
}
function ago(then, now = Date.now()) {
  const s = Math.max(0, Math.round((now - then) / 1e3));
  if (s < 45) return "now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
function wav(tones, rate = 22050) {
  const samples = tones.reduce((n, t) => n + Math.round(rate * t.ms / 1e3), 0);
  const buf = new Uint8Array(44 + samples * 2);
  const dv = new DataView(buf.buffer);
  const str = (o2, s) => {
    for (let i2 = 0; i2 < s.length; i2++) buf[o2 + i2] = s.charCodeAt(i2);
  };
  str(0, "RIFF");
  dv.setUint32(4, 36 + samples * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  str(36, "data");
  dv.setUint32(40, samples * 2, true);
  let o = 44;
  for (const t of tones) {
    const n = Math.round(rate * t.ms / 1e3);
    const attack = Math.min(n, Math.round(rate * 6e-3));
    for (let i2 = 0; i2 < n; i2++) {
      const env = (i2 < attack ? i2 / attack : 1) * Math.exp(-4 * i2 / n);
      const v = t.hz ? Math.sin(2 * Math.PI * t.hz * i2 / rate) * env * (t.gain ?? 0.5) : 0;
      dv.setInt16(o, Math.max(-1, Math.min(1, v)) * 32767, true);
      o += 2;
    }
  }
  return buf;
}
var SOUNDS = {
  notify: [{ hz: 880, ms: 90, gain: 0.35 }, { hz: 1318.5, ms: 180, gain: 0.3 }],
  error: [{ hz: 311, ms: 120, gain: 0.4 }, { hz: 233, ms: 200, gain: 0.4 }],
  startup: [{ hz: 523.25, ms: 110, gain: 0.3 }, { hz: 659.25, ms: 110, gain: 0.3 }, { hz: 783.99, ms: 110, gain: 0.3 }, { hz: 1046.5, ms: 320, gain: 0.3 }],
  lock: [{ hz: 659.25, ms: 80, gain: 0.3 }, { hz: 440, ms: 160, gain: 0.3 }],
  unlock: [{ hz: 440, ms: 80, gain: 0.3 }, { hz: 659.25, ms: 160, gain: 0.3 }],
  tap: [{ hz: 1760, ms: 30, gain: 0.15 }]
};
var SHORTCUTS = [
  ["General", [
    ["Ctrl+Space", "Open the start menu and search"],
    ["Alt+/", "Show this list of shortcuts"],
    ["Alt+N", "Notifications and quick settings"],
    ["Alt+L", "Lock the screen"],
    ["Alt+A", "Assistant"],
    ["Alt+T", "New Terminal"],
    ["Alt+E", "Files"],
    ["Esc", "Close a menu, panel or dialog"]
  ]],
  ["Windows", [
    ["Alt+`", "Switch windows (hold Alt, press ` again to move on)"],
    ["Alt+Shift+`", "Switch windows, backwards"],
    ["Alt+Q", "Close the window"],
    ["Alt+\u2191", "Maximize or restore"],
    ["Alt+\u2193", "Minimize"],
    ["Alt+\u2190 / Alt+\u2192", "Snap to the left or right half"],
    ["Drag to an edge", "Snap to a half; to a corner, a quarter; to the top, maximize"],
    ["Double-click a title bar", "Maximize or restore"]
  ]],
  ["Desktop and Files", [
    ["Enter", "Open the selected item"],
    ["F2", "Rename (Files)"],
    ["Delete", "Move to the Trash (Files)"],
    ["Alt+Enter", "Properties (Files)"],
    ["Right-click / long-press", "More actions"]
  ]]
];
function snapZone(x, y, w, h2, edge = 6, corner = 48) {
  const left = x <= edge, right = x >= w - edge, top = y <= edge, bottom = y >= h2 - edge;
  const nearTop = y <= corner, nearBottom = y >= h2 - corner, nearLeft = x <= corner, nearRight = x >= w - corner;
  if (left && nearTop || top && nearLeft) return "top-left";
  if (right && nearTop || top && nearRight) return "top-right";
  if (left && nearBottom || bottom && nearLeft) return "bottom-left";
  if (right && nearBottom || bottom && nearRight) return "bottom-right";
  if (left) return "left";
  if (right) return "right";
  if (top) return "top";
  return null;
}
function snapRect(zone, w, h2) {
  const hw = Math.floor(w / 2), hh = Math.floor(h2 / 2);
  switch (zone) {
    case "left":
      return { left: 0, top: 0, width: hw, height: h2 };
    case "right":
      return { left: w - hw, top: 0, width: hw, height: h2 };
    case "top-left":
      return { left: 0, top: 0, width: hw, height: hh };
    case "top-right":
      return { left: w - hw, top: 0, width: hw, height: hh };
    case "bottom-left":
      return { left: 0, top: h2 - hh, width: hw, height: hh };
    case "bottom-right":
      return { left: w - hw, top: h2 - hh, width: hw, height: hh };
    default:
      return { left: 0, top: 0, width: w, height: h2 };
  }
}
var extOf = (p) => ((String(p).split("/").pop().match(/\.([^.]+)$/) || [])[1] || "").toLowerCase();
function preferHandler(handlers2, defaults2, p) {
  const want = defaults2 && defaults2[extOf(p)];
  if (!want) return handlers2;
  const i2 = handlers2.findIndex(([n]) => n === want);
  return i2 <= 0 ? handlers2 : [handlers2[i2], ...handlers2.slice(0, i2), ...handlers2.slice(i2 + 1)];
}
var THEMES_DIR = "/etc/themes";
var SNIPPETS_DIR = "/etc/user.d";
var SCRIPTS_FILE = "/etc/user.d/scripts.json";
var SHORTCUTS_FILE = "/etc/shortcuts.json";
var STARTUP_FILE = "/etc/startup.json";
function themeSlug(name) {
  return String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "theme";
}
var themePath = (slug3) => `${THEMES_DIR}/${slug3}.css`;
var activeRe = /\/\* wors:active-theme \*\/\n?@import url\("themes\/([a-z0-9-]+)\.css"\);\n?\/\* \/wors:active-theme \*\/\n?/;
function activeTheme(userCss) {
  const m = String(userCss || "").match(activeRe);
  return m ? m[1] : "";
}
function setActiveTheme(userCss, slug3) {
  const t = String(userCss || "").replace(activeRe, "");
  return slug3 ? `/* wors:active-theme */
@import url("themes/${themeSlug(slug3)}.css");
/* /wors:active-theme */
${t}` : t;
}
function themeMeta(css, slug3 = "") {
  const m = String(css || "").match(/^\s*\/\* wors-theme (\{.*?\}) \*\//);
  let meta = {};
  if (m) {
    try {
      meta = JSON.parse(m[1]);
    } catch {
      meta = {};
    }
  }
  return { ...meta, name: String(meta.name || slug3 || "Untitled") };
}
function setThemeMeta(css, meta) {
  const body = String(css || "").replace(/^\s*\/\* wors-theme \{.*?\} \*\/\n?/, "");
  return `/* wors-theme ${JSON.stringify(meta)} */
${body}`;
}
function makeTheme(name, css = "", { mode = "dark", accent = "" } = {}) {
  return setTheme(setThemeMeta(`${css}`.replace(/\n?$/, "\n"), { name }), { mode, accent });
}
function splitLegacy(userCss) {
  let rest = String(userCss || "").replace(activeRe, "");
  const theme = readTheme(rest);
  const keep = ["a11y", "wallpaper", "shell"].map((t) => getBlock(rest, t)).filter(Boolean);
  for (const t of ["theme", "a11y", "wallpaper", "shell"]) rest = setBlock(rest, t, "");
  const own = rest.replace(/^\/\*[\s\S]*?\*\/\n*/, "").trim();
  return { css: own, mode: theme.mode, accent: theme.accent, user: `/* /etc/user.css: your own rules. They load after the theme, everywhere. */
${keep.length ? "\n" + keep.join("") : ""}` };
}
function titleButtons(value) {
  const known = ["minimize", "maximize", "close"];
  const list = String(value || "").replace(/["']/g, "").split(/[\s,]+/).filter((b) => known.includes(b));
  const out = [...new Set(list)];
  return out.length ? out : ["minimize", "maximize", "close"];
}
function assetValue(value) {
  const v = String(value || "").trim().replace(/^["']|["']$/g, "");
  if (!v) return null;
  if (v === "none") return { none: true };
  if (v.startsWith("/")) return { path: v };
  return { text: v };
}
function comboName(e) {
  const code = e.code || "";
  let key = code.startsWith("Key") ? code.slice(3) : code.startsWith("Digit") ? code.slice(5) : { Space: "Space", Backquote: "`", Slash: "/", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Enter", Escape: "Esc", Backspace: "Backspace", Delete: "Delete", Tab: "Tab" }[code] || (/^F\d+$/.test(code) ? code : "");
  if (!key) return "";
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta"].filter(Boolean);
  return [...mods, key].join("+");
}
function normalizeCombo(s) {
  const parts = String(s).split("+").map((p) => p.trim()).filter(Boolean);
  const order = ["Ctrl", "Alt", "Shift", "Meta"];
  const mods = [];
  let key = "";
  for (const p of parts) {
    const c = p[0].toUpperCase() + p.slice(1).toLowerCase();
    const m = { Control: "Ctrl", Option: "Alt", Cmd: "Meta", Win: "Meta", Super: "Meta" }[c] || c;
    if (order.includes(m)) mods.push(m);
    else key = p.length === 1 ? p.toUpperCase() : { up: "Up", down: "Down", left: "Left", right: "Right", escape: "Esc", esc: "Esc", space: "Space" }[p.toLowerCase()] || c;
  }
  return [...order.filter((m) => mods.includes(m)), key].join("+");
}
function parseShortcuts(text) {
  let j = {};
  try {
    j = JSON.parse(text || "{}");
  } catch {
    return {};
  }
  const out = {};
  if (j && typeof j === "object" && !Array.isArray(j)) {
    for (const [k, v] of Object.entries(j)) if (typeof v === "string") out[normalizeCombo(k)] = v.trim();
  }
  return out;
}
function parseStartup(text) {
  try {
    const j = JSON.parse(text || "[]");
    return Array.isArray(j) ? j.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()).slice(0, 12) : [];
  } catch {
    return [];
  }
}
async function sha256(text, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  const buf = await subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// os/sdk.js
var VERSION = "0.5.0";
var base = new URL("../", globalThis.__worsSdkURL).href;
var qs = new URLSearchParams(location.search);
var machine = (qs.get("m") || "main").toLowerCase().replace(/[^a-z0-9-]/g, "") || "main";
var pid = parseInt(qs.get("pid") || "0", 10) || null;
var args = {};
try {
  args = JSON.parse(qs.get("args") || "{}");
} catch {
  args = {};
}
var prefix = base + (machine === "main" ? "" : `vm/${machine}/`);
var enc = (p) => p.split("/").map(encodeURIComponent).join("/");
var traceListeners = /* @__PURE__ */ new Set();
function onTrace(fn) {
  traceListeners.add(fn);
  return () => traceListeners.delete(fn);
}
var sudoNext = false;
function sudo(on2 = true) {
  sudoNext = on2;
}
var SysError = class extends Error {
  constructor(r, message) {
    super(message);
    this.status = r.status;
    this.statusText = r.statusText;
    this.response = r;
  }
};
async function req(method, path, { body, headers = {} } = {}) {
  const h2 = { ...headers };
  let b = body;
  if (b !== void 0 && b !== null && typeof b === "object" && !(b instanceof Blob) && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b) && !(b instanceof FormData)) {
    b = JSON.stringify(b);
    h2["Content-Type"] = h2["Content-Type"] || "application/json";
  }
  if (sudoNext) h2["X-WOrS-Sudo"] = "please";
  const url2 = /^[a-z]+:/i.test(path) ? path : prefix + path.replace(/^\//, "");
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(url2, { method, body: b, headers: h2, cache: "no-store" });
  } catch (e) {
    const r2 = { status: 0, statusText: "Network Error", ok: false, method, url: url2, ms: performance.now() - t0, error: e };
    traceListeners.forEach((fn) => fn(r2));
    throw new SysError(r2, `${method} ${url2}: ${e.message}`);
  }
  const blob = await res.blob();
  const r = {
    status: res.status,
    statusText: res.statusText,
    ok: res.ok,
    method,
    url: url2,
    path: url2.startsWith(prefix) ? "/" + url2.slice(prefix.length) : url2,
    ms: performance.now() - t0,
    headers: res.headers,
    blob,
    text: () => blob.text(),
    json: async () => JSON.parse(await blob.text())
  };
  traceListeners.forEach((fn) => fn(r));
  return r;
}
async function errorMessage(r) {
  try {
    const j = await r.json();
    if (j && j.error) return j.error;
  } catch {
  }
  return `${r.status} ${r.statusText}`;
}
async function must(promise) {
  const r = await promise;
  if (!r.ok) throw new SysError(r, await errorMessage(r));
  return r;
}
var fs = {
  url: (p) => prefix + "fs" + enc(norm(p)),
  async stat(p) {
    const r = await req("HEAD", "fs" + enc(norm(p)));
    if (!r.ok) return null;
    return { type: r.headers.get("X-WOrS-Type") || "file", size: +(r.headers.get("Content-Length") || 0), mtime: r.headers.get("Last-Modified") };
  },
  async list(p) {
    return (await must(req("GET", "fs" + enc(norm(p)), { headers: { Accept: "application/json" } }))).json();
  },
  async read(p) {
    return (await must(req("GET", "fs" + enc(norm(p))))).text();
  },
  async readBlob(p) {
    return (await must(req("GET", "fs" + enc(norm(p))))).blob;
  },
  async readJson(p) {
    return JSON.parse(await fs.read(p));
  },
  async write(p, data, { parents = false } = {}) {
    const headers = {};
    if (parents) headers["X-WOrS-Parents"] = "1";
    if (typeof data === "string") headers["Content-Type"] = "text/plain; charset=utf-8";
    return must(req("PUT", "fs" + enc(norm(p)), { body: data instanceof Blob || typeof data === "string" || data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : JSON.stringify(data, null, 2), headers }));
  },
  async mkdir(p, { parents = false } = {}) {
    return must(req("MKCOL", "fs" + enc(norm(p)), { headers: parents ? { "X-WOrS-Parents": "1" } : {} }));
  },
  async rm(p, { recursive = false } = {}) {
    return must(req("DELETE", "fs" + enc(norm(p)), { headers: recursive ? { Depth: "infinity" } : {} }));
  },
  async move(from, to) {
    return must(req("MOVE", "fs" + enc(norm(from)), { headers: { Destination: fs.url(to) } }));
  },
  async copy(from, to) {
    return must(req("COPY", "fs" + enc(norm(from)), { headers: { Destination: fs.url(to) } }));
  },
  async exists(p) {
    return !!await fs.stat(p);
  }
};
function norm(p, cwd = "/") {
  const parts = [];
  const full = (p || "").startsWith("/") ? p : cwd + "/" + (p || "");
  for (const s of full.replace(/^~(?=\/|$)/, "/home/user").split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") parts.pop();
    else parts.push(s);
  }
  return "/" + parts.join("/");
}
var proc = {
  async list() {
    return (await must(req("GET", "sys/proc"))).json();
  },
  async get(p) {
    return (await must(req("GET", `sys/proc/${p}`))).json();
  },
  async spawn(spec) {
    return (await must(req("POST", "sys/proc", { body: { ppid: pid || 1, ...spec } }))).json();
  },
  async kill(p, signal = "TERM") {
    return (await must(req("DELETE", `sys/proc/${p}?signal=${encodeURIComponent(signal)}`))).json();
  },
  async update(p, patch) {
    return (await must(req("PATCH", `sys/proc/${p}`, { body: patch }))).json();
  }
};
async function setTitle(title) {
  if (pid) await proc.update(pid, { title });
  document.title = title;
}
async function exit() {
  if (pid) await proc.kill(pid, "TERM").catch(() => {
  });
}
var TEXT_EXT = /\.(txt|md|css|js|mjs|json|wapp|html?|xml|csv|log|svg|sh|ts|py|rs|toml|ya?ml|ini|conf|ics|vcf)$/i;
async function launch(wappPath, extra = {}) {
  const w = await fs.readJson(wappPath);
  return proc.spawn({ name: w.name, title: w.name, icon: w.icon, entry: w.entry, bundled: !!w.bundled, ...extra });
}
var SYSTEM = {
  terminal: { name: "Terminal", icon: "\u{1F5A5}\uFE0F", entry: "apps/terminal/index.html" },
  files: { name: "Files", icon: "\u{1F4C1}", entry: "apps/files/index.html" },
  notepad: { name: "Notepad", icon: "\u{1F4DD}", entry: "apps/notepad/index.html" },
  code: { name: "Code", icon: "\u{1F9D1}\u200D\u{1F4BB}", entry: "apps/code/index.html" },
  browser: { name: "Browser", icon: "\u{1F310}", entry: "apps/browser/index.html" },
  taskmgr: { name: "Task Manager", icon: "\u{1F4CA}", entry: "apps/taskmgr/index.html" },
  settings: { name: "Settings", icon: "\u2699\uFE0F", entry: "apps/settings/index.html" },
  photos: { name: "Photos", icon: "\u{1F5BC}\uFE0F", entry: "apps/photos/index.html" },
  media: { name: "Media Player", icon: "\u{1F3B5}", entry: "apps/media/index.html" },
  store: { name: "App Store", icon: "\u{1F6CD}\uFE0F", entry: "apps/store/index.html" },
  assistant: { name: "Assistant", icon: "\u{1F916}", entry: "apps/assistant/index.html" },
  calendar: { name: "Calendar", icon: "\u{1F4C5}", entry: "apps/calendar/index.html" },
  clock: { name: "Clock", icon: "\u23F0", entry: "apps/clock/index.html" },
  weather: { name: "Weather", icon: "\u{1F326}\uFE0F", entry: "apps/weather/index.html" },
  contacts: { name: "Contacts", icon: "\u{1F4C7}", entry: "apps/contacts/index.html" },
  chat: { name: "Chat", icon: "\u{1F4AC}", entry: "apps/chat/index.html" },
  writer: { name: "Writer", icon: "\u{1F4D8}", entry: "apps/writer/index.html" },
  sheets: { name: "Sheets", icon: "\u{1F4D7}", entry: "apps/sheets/index.html" },
  slides: { name: "Slides", icon: "\u{1F4D9}", entry: "apps/slides/index.html" }
};
function run(app, a = {}) {
  const s = SYSTEM[app];
  if (!s) throw new Error(`no such system app: ${app}`);
  return proc.spawn({ ...s, title: s.name, args: a });
}
var IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
var CODE_EXT = /\.(js|mjs|cjs|ts|css|json|wapp|html?|svg|xml|py|sh|ya?ml|toml|diff|patch)$|(^|\/)(Makefile|Dockerfile|\.gitignore|\.gitattributes)$/i;
var DOC_EXT = /\.(docx|odt)$/i;
var SHEET_EXT = /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i;
var SLIDE_EXT = /\.(pptx|wslides)$/i;
var MEDIA_EXT = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|mp4|webm|ogv|mov|mkv)$/i;
function handlersFor(p) {
  const list = [];
  if (/\.(elf|arm)$/i.test(p)) list.push(["ARM Linux executable", () => run("terminal", { run: "arm " + shellPath(p) })]);
  if (/\.wasm$/i.test(p)) list.push(["WebAssembly program (WASI)", () => run("terminal", { run: "wasm " + shellPath(p) })]);
  if (/\.wapp$/i.test(p)) list.push(["Launch", () => launch(p)]);
  if (IMAGE_EXT.test(p)) list.push(["Photos", () => run("photos", { path: p })]);
  if (MEDIA_EXT.test(p)) list.push(["Media Player", () => run("media", { path: p })]);
  if (/\.ics$/i.test(p)) list.push(["Calendar", () => run("calendar", { path: p })]);
  if (/\.vcf$/i.test(p)) list.push(["Contacts", () => run("contacts", { path: p })]);
  if (DOC_EXT.test(p)) list.push(["Writer", () => run("writer", { path: p })]);
  if (SHEET_EXT.test(p)) list.push(["Sheets", () => run("sheets", { path: p })]);
  if (SLIDE_EXT.test(p)) list.push(["Slides", () => run("slides", { path: p })]);
  if (/\.zip$/i.test(p)) list.push(["Files (extract)", () => run("files", { path: p.slice(0, p.lastIndexOf("/")) || "/", extract: p })]);
  if (/\.(html?|pdf)$/i.test(p)) list.push(["Browser", () => run("browser", { url: fs.url(p) })]);
  if (CODE_EXT.test(p)) list.push(["Code", () => run("code", { path: p })]);
  if (TEXT_EXT.test(p) || !list.length) list.push(["Notepad", () => run("notepad", { path: p })]);
  if (!list.some(([n]) => n === "Browser")) list.push(["Browser", () => run("browser", { url: fs.url(p) })]);
  if (!list.some(([n]) => n === "Notepad")) list.push(["Notepad", () => run("notepad", { path: p })]);
  if (TEXT_EXT.test(p) && !list.some(([n]) => n === "Code")) list.push(["Code", () => run("code", { path: p })]);
  if (/\.(html?|md|markdown|txt)$/i.test(p)) list.push(["Writer", () => run("writer", { path: p })]);
  return list;
}
var DEFAULTS_FILE = "/etc/defaults.json";
var defaultsCache = null;
var defaultsAt = 0;
var defaults = {
  async get() {
    if (defaultsCache && Date.now() - defaultsAt < 2e3) return defaultsCache;
    try {
      defaultsCache = await fs.readJson(DEFAULTS_FILE);
    } catch {
      defaultsCache = {};
    }
    defaultsAt = Date.now();
    return defaultsCache;
  },
  /** Make `app` (a handler name, as handlersFor gives it) the default for this path's type. Pass '' to go back to the built-in choice. */
  async set(p, app) {
    const ext = extOf(p);
    if (!ext) throw new Error("files without an extension have no type to set a default for");
    const d = { ...await defaults.get() };
    if (app) d[ext] = app;
    else delete d[ext];
    await fs.write(DEFAULTS_FILE, JSON.stringify(d, null, 2), { parents: true });
    defaultsCache = d;
    defaultsAt = Date.now();
    return d;
  }
};
async function handlersForPreferred(p) {
  return preferHandler(handlersFor(p), await defaults.get(), p);
}
function lookChange(m) {
  const paths = [m.path, m.to].filter(Boolean);
  if (paths.some((p) => p === "/etc/user.css" || p === THEMES_DIR || p.startsWith(THEMES_DIR + "/"))) return "theme";
  if (paths.some((p) => p === SNIPPETS_DIR || p.startsWith(SNIPPETS_DIR + "/"))) return "snippets";
  return "";
}
var snippetLoads = 0;
async function loadSnippets(doc = document) {
  const mine = ++snippetLoads;
  const has = (await fs.list("/etc").catch(() => [])).some((e) => e.name === "user.d");
  const files2 = (has ? await fs.list(SNIPPETS_DIR).catch(() => []) : []).filter((e) => e.type !== "dir" && /\.css$/.test(e.name)).map((e) => e.name).sort();
  if (mine !== snippetLoads) return;
  const old = [...doc.querySelectorAll("link.wors-snippet")];
  const t = Date.now();
  let after = doc.getElementById("wors-user-css");
  for (const name of files2) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.className = "wors-snippet";
    link.dataset.snippet = name;
    link.href = fs.url(`${SNIPPETS_DIR}/${name}`) + "?t=" + t;
    if (after) after.after(link);
    else doc.head.append(link);
    after = link;
  }
  setTimeout(() => old.forEach((l) => l.remove()), 300);
}
var themes = {
  dir: THEMES_DIR,
  path: themePath,
  async list() {
    const out = [];
    for (const e of await fs.list(THEMES_DIR).catch(() => [])) {
      if (e.type === "dir" || !e.name.endsWith(".css")) continue;
      const slug3 = e.name.slice(0, -4);
      out.push({ slug: slug3, path: themePath(slug3), ...themeMeta(await fs.read(themePath(slug3)).catch(() => ""), slug3) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
  async active() {
    return activeTheme(await fs.read("/etc/user.css").catch(() => ""));
  },
  /** The file the mode and accent live in: the active theme's, or user.css when no theme is active. */
  async lookFile() {
    const a = await themes.active();
    return a && await fs.exists(themePath(a)) ? themePath(a) : "/etc/user.css";
  },
  /** A slug for `name` that isn't taken yet. */
  async freeSlug(name) {
    const base2 = themeSlug(name);
    let slug3 = base2;
    for (let i2 = 2; await fs.exists(themePath(slug3)); i2++) slug3 = `${base2}-${i2}`;
    return slug3;
  },
  /**
   * Make `slug` the active theme ('' for none). The first switch moves what
   * user.css had before themes (a preset, your own rules, the mode) into a
   * theme called "My look", so nothing is lost. Returns the previous user.css,
   * for Undo.
   */
  async switch(slug3) {
    const before = await fs.read("/etc/user.css").catch(() => "");
    if (slug3 && !await fs.exists(themePath(slug3))) throw new SysError({ status: 404, statusText: "Not Found" }, `no theme ${themePath(slug3)}`);
    let css = before;
    if (!activeTheme(before)) {
      const legacy = splitLegacy(before);
      if (legacy.css || legacy.mode !== "dark" || legacy.accent) {
        const mine = await themes.freeSlug("My look");
        await fs.write(themePath(mine), makeTheme("My look", legacy.css, legacy), { parents: true });
      }
      css = legacy.user;
    }
    const next = setActiveTheme(css, slug3);
    if (next !== before) await fs.write("/etc/user.css", next);
    return before;
  }
};
var shellPath = (path) => path.replace(/([\s\\'"|>])/g, "\\$1");
async function open(target) {
  if (/^https?:\/\//i.test(target)) return run("browser", { url: target });
  const p = norm(target);
  const st = await fs.stat(p);
  if (!st) throw new Error(`404: ${p}: no such file or directory`);
  if (st.type === "dir") return run("files", { path: p });
  if (!TEXT_EXT.test(p) && !IMAGE_EXT.test(p) && !MEDIA_EXT.test(p)) {
    const signature = new Uint8Array(await (await fs.readBlob(p)).slice(0, 4).arrayBuffer());
    if (signature[0] === 127 && signature[1] === 69 && signature[2] === 76 && signature[3] === 70) return run("terminal", { run: "arm " + shellPath(p) });
    if (signature[0] === 0 && signature[1] === 97 && signature[2] === 115 && signature[3] === 109) return run("terminal", { run: "wasm " + shellPath(p) });
  }
  return (await handlersForPreferred(p))[0][1]();
}
async function notify(title, body = "", icon = "\u{1F514}") {
  return req("POST", "sys/notify", { body: { title, body, icon } });
}
var TRASH = "/home/user/.Trash";
var TRASH_INFO = `${TRASH}/.trashinfo.json`;
async function trashInfo() {
  try {
    return await fs.readJson(TRASH_INFO);
  } catch {
    return {};
  }
}
async function trash(p) {
  p = norm(p);
  if (p === TRASH || p.startsWith(TRASH + "/")) return fs.rm(p, { recursive: true });
  if (!await fs.exists(TRASH)) await fs.mkdir(TRASH, { parents: true });
  const base_ = p.split("/").pop();
  let name = base_;
  for (let i2 = 2; await fs.exists(`${TRASH}/${name}`); i2++) name = `${base_} (${i2})`;
  await fs.move(p, `${TRASH}/${name}`);
  const info = await trashInfo();
  info[name] = { from: p, deleted: (/* @__PURE__ */ new Date()).toISOString() };
  await fs.write(TRASH_INFO, JSON.stringify(info, null, 2));
  return name;
}
async function restoreFromTrash(name) {
  const info = await trashInfo();
  const to = info[name] && info[name].from || `/home/user/${name}`;
  const parent = to.slice(0, to.lastIndexOf("/")) || "/";
  if (!await fs.exists(parent)) await fs.mkdir(parent, { parents: true });
  await fs.move(`${TRASH}/${name}`, to);
  delete info[name];
  await fs.write(TRASH_INFO, JSON.stringify(info, null, 2));
  return to;
}
async function emptyTrash() {
  for (const e of await fs.list(TRASH).catch(() => [])) await fs.rm(`${TRASH}/${e.name}`, { recursive: true });
}
async function walk(dir, { maxDepth = 12, includeDirs = false, skipHidden = false } = {}) {
  const out = [];
  async function go(d, depth) {
    let list;
    try {
      list = await fs.list(d);
    } catch {
      return;
    }
    for (const e of list) {
      if (skipHidden && e.name.startsWith(".")) continue;
      const p = d === "/" ? "/" + e.name : `${d}/${e.name}`;
      if (e.type === "dir") {
        if (includeDirs) out.push({ path: p, type: "dir", size: 0 });
        if (depth < maxDepth) await go(p, depth + 1);
      } else out.push({ path: p, type: "file", size: e.size, mtime: e.mtime });
    }
  }
  await go(norm(dir), 0);
  return out;
}
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
}
var handlers = /* @__PURE__ */ new Set();
function on(fn) {
  handlers.add(fn);
  return () => handlers.delete(fn);
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || !msg.wors) return;
    handlers.forEach((fn) => fn(msg));
  });
  navigator.serviceWorker.startMessages();
}
function applyTheme(appName) {
  if (appName) document.body.dataset.app = appName;
  document.body.classList.add("wors-app");
  let link = document.getElementById("wors-user-css");
  if (!link) {
    link = document.createElement("link");
    link.rel = "stylesheet";
    link.id = "wors-user-css";
    document.head.appendChild(link);
  }
  const reload = () => {
    link.href = fs.url("/etc/user.css") + "?t=" + Date.now();
  };
  reload();
  loadSnippets(document);
  on((m) => {
    if (m.type !== "fs-change" || m.machine !== machine) return;
    const kind = lookChange(m);
    if (kind === "theme") reload();
    if (kind === "snippets") loadSnippets(document);
  });
  on((m) => {
    if (m.type === "signal" && m.machine === machine && m.pid === pid) window.dispatchEvent(new CustomEvent("wors-signal", { detail: m.signal }));
  });
  forwardHotkeys();
  document.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, [contenteditable=""], [contenteditable="true"], a[href], img, video, audio, canvas, iframe')) return;
    const sel = document.getSelection && document.getSelection();
    if (sel && String(sel).trim()) return;
    e.preventDefault();
  });
}
function fmtBytes(n) {
  if (n < 1024) return n + " B";
  const u = ["KB", "MB", "GB", "TB"];
  let i2 = -1;
  do {
    n /= 1024;
    i2++;
  } while (n >= 1024 && i2 < u.length - 1);
  return n.toFixed(n < 10 ? 1 : 0) + " " + u[i2];
}
var esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
async function unzip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i2 = buf.length - 22; i2 >= Math.max(0, buf.length - 65557); i2--) {
    if (dv.getUint32(i2, true) === 101010256) {
      eocd = i2;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const out = [];
  const td2 = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 33639248) throw new Error("bad zip central directory");
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = td2.decode(buf.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + csize);
    let bytes;
    if (method === 0) bytes = data;
    else if (method === 8) bytes = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    else throw new Error(`unsupported zip compression method ${method} in ${name}`);
    out.push({ name, blob: new Blob([bytes]) });
  }
  return out;
}
var CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 4294967295;
  for (let i2 = 0; i2 < buf.length; i2++) c = CRC_TABLE[(c ^ buf[i2]) & 255] ^ c >>> 8;
  return (c ^ 4294967295) >>> 0;
}
async function zip(files2) {
  const te = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files2) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const crc = crc32(data);
    let comp = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    let method = 8;
    if (comp.length >= data.length) {
      comp = data;
      method = 0;
    }
    const name = te.encode(f.name);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 67324752, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 2048, true);
    lh.setUint16(8, method, true);
    lh.setUint16(10, 0, true);
    lh.setUint16(12, 33, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, comp.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, comp);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 33639248, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 2048, true);
    ch.setUint16(10, method, true);
    ch.setUint16(12, 0, true);
    ch.setUint16(14, 33, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, comp.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 101010256, true);
  end.setUint16(8, files2.length, true);
  end.setUint16(10, files2.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}
var userKeys = {};
var loadKeys = () => fs.list("/etc").then((l) => l.some((e) => e.name === "shortcuts.json") ? fs.read(SHORTCUTS_FILE) : "{}").then((t) => {
  userKeys = parseShortcuts(t);
}, () => {
  userKeys = {};
});
loadKeys();
on((m) => {
  if (m.type === "fs-change" && m.machine === machine && [m.path, m.to].includes(SHORTCUTS_FILE)) loadKeys();
});
function hotkeyName(e) {
  return keyAction(comboName(e), builtinHotkey(e));
}
function keyAction(combo, builtin) {
  if (combo && userKeys[combo]) return userKeys[combo] === "none" ? null : userKeys[combo];
  return builtin || null;
}
function builtinHotkey(e) {
  if (e.ctrlKey && e.code === "Space") return "launcher";
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.code === "Backquote") return e.shiftKey ? "cycle-back" : "cycle";
  return { KeyQ: "close", ArrowUp: "maximize", ArrowDown: "minimize", ArrowLeft: "snap-left", ArrowRight: "snap-right", KeyT: "terminal", KeyE: "files", KeyA: "assistant", Slash: "shortcuts", KeyN: "notifications", KeyL: "lock" }[e.code] || null;
}
function forwardHotkeys() {
  if (window.parent === window) return;
  document.addEventListener("keydown", (e) => {
    let name;
    try {
      name = window.parent.wors && window.parent.wors.keyAction ? window.parent.wors.keyAction(comboName(e), builtinHotkey(e)) : hotkeyName(e);
    } catch {
      name = hotkeyName(e);
    }
    if (!name) return;
    try {
      if (window.parent.wors && window.parent.wors.hotkey && window.parent.wors.hotkey(name, pid)) {
        e.preventDefault();
        e.stopPropagation();
      }
    } catch {
    }
  }, true);
  document.addEventListener("keyup", (e) => {
    if (e.key !== "Alt") return;
    try {
      if (window.parent.wors && window.parent.wors.altUp) window.parent.wors.altUp();
    } catch {
    }
  }, true);
}
async function installFiles(appName, files2, { icon = "\u{1F4E6}", bundled = true } = {}) {
  const slug3 = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const names = files2.map((f) => f.name.replace(/^\/+/, ""));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  let strip = "";
  if (tops.size === 1 && names.every((n) => n.includes("/"))) strip = [...tops][0] + "/";
  const rel = files2.map((f, i2) => ({ path: names[i2].slice(strip.length), blob: f.blob }));
  const index = rel.find((f) => f.path.toLowerCase() === "index.html") || rel.find((f) => /(^|\/)index\.html$/i.test(f.path));
  if (!index) throw new Error("no index.html found: a web app needs one");
  const root = `/apps/${slug3}`;
  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  for (const f of rel) await fs.write(`${root}/${f.path}`, f.blob, { parents: true });
  const totalBytes = rel.reduce((a, f) => a + f.blob.size, 0);
  const wapp = {
    name: appName,
    icon,
    entry: `fs:${root}/${index.path}`,
    bundled,
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(`/apps/${slug3}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug3}.wapp`;
}
async function installUrl(appName, url2, { icon = "\u{1F30D}", bundled = true } = {}) {
  const slug3 = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const wapp = { name: appName, icon, entry: url2, bundled, size: bundled ? "2.4 GB" : "0 B (it lives on someone else's computer)", installed: (/* @__PURE__ */ new Date()).toISOString() };
  await fs.write(`/apps/${slug3}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug3}.wapp`;
}
var update = {
  async check() {
    const r = await req("GET", "sys/update");
    const j = await r.json().catch(() => ({}));
    if (r.status === 426 || r.ok) return j;
    throw new SysError(r, j.error || `update check failed: ${r.status} ${r.statusText}`);
  },
  async install(tag) {
    sudo(true);
    try {
      const r = await req("POST", "sys/update", { body: tag ? { tag } : {} });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new SysError(r, j.error || `update failed: ${r.status} ${r.statusText}`);
      return j;
    } finally {
      sudo(false);
    }
  }
};
function ask(message, value = "") {
  return new Promise((resolve) => {
    if (!document.getElementById("wors-ask-style")) {
      const style = document.createElement("style");
      style.id = "wors-ask-style";
      style.textContent = `
:where(.wors-ask) { border: 1px solid var(--wors-border, rgba(255,255,255,.15)); border-radius: 14px; padding: 18px; min-width: min(380px, 90vw);
  background: var(--wors-surface, #1e1f33); color: var(--wors-fg, #e8e8f0); font: 14px system-ui, sans-serif; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
:where(.wors-ask)::backdrop { background: rgba(0,0,0,.35); }
:where(.wors-ask-message) { display: block; white-space: pre-line; margin-bottom: 10px; }
:where(.wors-ask-input) { box-sizing: border-box; width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2));
  background: var(--wors-input-bg, #12131f); color: inherit; font: inherit; }
:where(.wors-ask-buttons) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
:where(.wors-ask button) { padding: 6px 16px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2)); background: var(--wors-surface-2, #2b2d48); color: inherit; font: inherit; cursor: pointer; }
:where(.wors-ask .wors-ask-ok) { background: var(--wors-accent, #6c5ce7); border-color: transparent; color: var(--wors-accent-fg, #fff); }`;
      document.head.append(style);
    }
    const dialog = document.createElement("dialog");
    dialog.className = "wors-ask";
    dialog.innerHTML = '<form method="dialog"><label><span class="wors-ask-message"></span><input class="wors-ask-input" spellcheck="false"></label><div class="wors-ask-buttons"><button type="button" class="wors-ask-cancel">Cancel</button><button value="ok" class="wors-ask-ok">OK</button></div></form>';
    dialog.querySelector(".wors-ask-message").textContent = message;
    const input = dialog.querySelector(".wors-ask-input");
    input.value = value;
    dialog.querySelector(".wors-ask-cancel").addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      const ok = dialog.returnValue === "ok";
      dialog.remove();
      resolve(ok ? input.value : null);
    });
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}
function confirmDialog(message, { title = "", ok = "OK", cancel = "Cancel", danger = false } = {}) {
  ensureDialogStyle();
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "wors-dialog wors-confirm";
    dialog.innerHTML = '<form method="dialog"><h2 class="wors-dialog-title"></h2><p class="wors-dialog-message"></p><div class="wors-dialog-buttons"><button type="button" class="wors-dialog-cancel"></button><button value="ok" class="wors-dialog-ok"></button></div></form>';
    const t = dialog.querySelector(".wors-dialog-title");
    if (title) t.textContent = title;
    else t.remove();
    dialog.querySelector(".wors-dialog-message").textContent = message;
    dialog.querySelector(".wors-dialog-cancel").textContent = cancel;
    const okBtn = dialog.querySelector(".wors-dialog-ok");
    okBtn.textContent = ok;
    if (danger) okBtn.classList.add("wors-dialog-danger");
    dialog.querySelector(".wors-dialog-cancel").addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      const yes = dialog.returnValue === "ok";
      dialog.remove();
      resolve(yes);
    });
    document.body.append(dialog);
    dialog.showModal();
    (danger ? dialog.querySelector(".wors-dialog-cancel") : okBtn).focus();
  });
}
function toast(message, { title = "", error = false, actions = [] } = {}) {
  try {
    const wm = window.top.wors;
    if (wm && wm.toast) return wm.toast(message, error ? "wors-toast-error" : "", title, { actions });
  } catch {
  }
  return notify(title || "WOrS", message);
}
var KIND = [
  [/\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i, "Image"],
  [/\.(mp3|wav|ogg|oga|flac|m4a|aac|opus)$/i, "Audio"],
  [/\.(mp4|webm|ogv|mov|mkv)$/i, "Video"],
  [/\.(docx|odt)$/i, "Document"],
  [/\.(xlsx|xlsm|xls|ods|csv|tsv)$/i, "Spreadsheet"],
  [/\.(pptx|wslides)$/i, "Presentation"],
  [/\.(zip)$/i, "Zip archive"],
  [/\.wapp$/i, "WOrS app"],
  [/\.(md|txt|log)$/i, "Text"],
  [/\.(js|mjs|ts|css|json|html?|py|sh)$/i, "Code"],
  [/\.(elf|arm)$/i, "ARM executable"],
  [/\.pdf$/i, "PDF"]
];
function kindOf(p, type = "file") {
  if (type === "dir") return "Folder";
  const k = KIND.find(([re]) => re.test(p));
  const ext = extOf(p);
  return k ? `${k[1]} (.${ext})` : ext ? `${ext.toUpperCase()} file` : "File";
}
async function properties(target) {
  const p = norm(target);
  const st = await fs.stat(p);
  if (!st) throw new Error(`404: ${p}: no such file or directory`);
  ensureDialogStyle();
  const dialog = document.createElement("dialog");
  dialog.className = "wors-dialog wors-properties";
  dialog.setAttribute("aria-label", `Properties of ${p.split("/").pop() || "/"}`);
  const name = p.split("/").pop() || "/";
  const icon = st.type === "dir" ? "\u{1F4C1}" : IMAGE_EXT.test(p) ? "\u{1F5BC}\uFE0F" : MEDIA_EXT.test(p) ? "\u{1F3B5}" : "\u{1F4C4}";
  dialog.innerHTML = '<form method="dialog"><div class="wors-dialog-head"><span class="wors-dialog-icon" aria-hidden="true"></span><h2 class="wors-dialog-title"></h2></div><dl class="wors-props"></dl><div class="wors-dialog-buttons"><button value="ok" class="wors-dialog-ok">Close</button></div></form>';
  dialog.querySelector(".wors-dialog-icon").textContent = icon;
  dialog.querySelector(".wors-dialog-title").textContent = name;
  const dl = dialog.querySelector(".wors-props");
  const row = (label, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    if (typeof value === "string") dd.textContent = value;
    else dd.append(value);
    dl.append(dt, dd);
    return dd;
  };
  row("Kind", kindOf(p, st.type));
  row("Location", p.slice(0, p.lastIndexOf("/")) || "/");
  const size = row("Size", st.type === "dir" ? "Counting\u2026" : `${fmtBytes(st.size)} (${st.size.toLocaleString()} bytes)`);
  if (st.mtime) {
    const d = new Date(st.mtime);
    row("Modified", isNaN(d) ? st.mtime : `${formatDate(d, { long: true })}, ${formatTime(d)}`);
  }
  row("URL", fs.url(p)).classList.add("wors-props-mono");
  if (st.type === "file") {
    const ext = extOf(p);
    const handlers2 = handlersFor(p).map(([n]) => n);
    const select = document.createElement("select");
    select.className = "wors-props-opens";
    select.setAttribute("aria-label", "Opens with");
    const current = (await defaults.get())[ext] || "";
    const optAuto = document.createElement("option");
    optAuto.value = "";
    optAuto.textContent = `${handlers2[0]} (automatic)`;
    select.append(optAuto);
    for (const n of handlers2) {
      const o = document.createElement("option");
      o.value = n;
      o.textContent = n;
      o.selected = n === current;
      select.append(o);
    }
    if (!ext) select.disabled = true;
    select.addEventListener("change", () => defaults.set(p, select.value).catch((e) => alert(e.message)));
    const dd = row("Opens with", select);
    if (ext) {
      const s = document.createElement("small");
      s.textContent = `for every .${ext} file`;
      dd.append(s);
    }
  }
  document.body.append(dialog);
  dialog.showModal();
  if (st.type === "dir") {
    walk(p, { includeDirs: true }).then((all) => {
      const files2 = all.filter((x) => x.type === "file");
      const bytes = files2.reduce((n, x) => n + (x.size || 0), 0);
      size.textContent = `${fmtBytes(bytes)} in ${files2.length} file${files2.length === 1 ? "" : "s"}, ${all.length - files2.length} folder${all.length - files2.length === 1 ? "" : "s"}`;
    }, () => {
      size.textContent = "Unknown";
    });
  }
  return new Promise((resolve) => dialog.addEventListener("close", () => {
    dialog.remove();
    resolve();
  }));
}
function ensureDialogStyle() {
  if (document.getElementById("wors-dialog-style")) return;
  const style = document.createElement("style");
  style.id = "wors-dialog-style";
  style.textContent = `
:where(.wors-dialog) { border: 1px solid var(--wors-border, rgba(255,255,255,.15)); border-radius: 14px; padding: 18px 20px; width: min(440px, 92vw);
  background: var(--wors-surface, #1e1f33); color: var(--wors-fg, #e8e8f0); font: 14px var(--wors-font, system-ui, sans-serif); box-shadow: var(--wors-shadow, 0 20px 60px rgba(0,0,0,.5)); }
:where(.wors-dialog)::backdrop { background: rgba(0,0,0,.35); }
:where(.wors-dialog-head) { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
:where(.wors-dialog-icon) { font-size: 34px; line-height: 1; }
:where(.wors-dialog-title) { margin: 0; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
:where(.wors-props) { display: grid; grid-template-columns: max-content 1fr; gap: 8px 14px; margin: 0; font-size: 13px; }
:where(.wors-props dt) { color: var(--wors-muted, #9a9cb8); }
:where(.wors-props dd) { margin: 0; min-width: 0; overflow-wrap: anywhere; user-select: text; }
:where(.wors-props dd small) { display: block; color: var(--wors-muted, #9a9cb8); margin-top: 2px; }
:where(.wors-props-mono) { font: 12px var(--wors-mono, monospace); }
:where(.wors-dialog-buttons) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
:where(.wors-dialog-message) { margin: 0; white-space: pre-line; line-height: 1.45; color: var(--wors-fg, #e8e8f0); }
:where(.wors-confirm .wors-dialog-title) { margin-bottom: 8px; }
:where(.wors-dialog-buttons button) { min-height: 32px; padding: 0 16px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2));
  background: var(--wors-surface-2, #2b2d48); color: inherit; font: 600 13px var(--wors-font, system-ui, sans-serif); cursor: pointer; }
:where(.wors-dialog-ok) { background: var(--wors-accent, #6c5ce7) !important; border-color: transparent !important; color: var(--wors-accent-fg, #fff) !important; }
:where(.wors-dialog-ok.wors-dialog-danger) { background: var(--wors-danger, #ff5d6c) !important; color: #fff !important; }
:where(.wors-dialog select) { font: inherit; color: inherit; background: var(--wors-input-bg, #12131f); border: 1px solid var(--wors-border, rgba(255,255,255,.2)); border-radius: 6px; padding: 4px 8px; max-width: 100%; }
:where(.wors-dialog[open]) { animation: wors-dialog-in .16s cubic-bezier(.2,.8,.2,1); }
@keyframes wors-dialog-in { from { opacity: 0; transform: scale(.97); } }
@media (prefers-reduced-motion: reduce) { :where(.wors-dialog[open]) { animation: none; } }`;
  document.head.append(style);
}
var WOrS = {
  VERSION,
  base,
  machine,
  pid,
  args,
  prefix,
  req,
  fs,
  proc,
  norm,
  run,
  open,
  launch,
  handlersFor,
  on,
  onTrace,
  sudo,
  setTitle,
  exit,
  applyTheme,
  fmtBytes,
  esc,
  unzip,
  zip,
  installFiles,
  installUrl,
  SysError,
  enc,
  notify,
  trash,
  restoreFromTrash,
  emptyTrash,
  TRASH,
  walk,
  download,
  hotkeyName,
  IMAGE_EXT,
  MEDIA_EXT,
  CODE_EXT,
  DOC_EXT,
  SHEET_EXT,
  SLIDE_EXT,
  update,
  ask,
  npm,
  defaults,
  handlersForPreferred,
  toast,
  properties,
  kindOf,
  confirm: confirmDialog,
  themes,
  loadSnippets,
  lookChange,
  keyAction
};
globalThis.WOrS = WOrS;
var sdk_default = WOrS;

// os/host.js
var HostError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
async function hostCall(method, path, body) {
  let r;
  try {
    r = await req(method, `_host/${path}`, { body, headers: { "X-WOrS-Host": "1" } });
  } catch (e) {
    throw new HostError(0, `the host didn't answer: ${e.message}`);
  }
  let j = null;
  if ((r.headers.get("content-type") || "").includes("json")) {
    try {
      j = await r.json();
    } catch {
    }
  }
  if (!r.ok || !j) throw new HostError(r.status, j && j.error || `HTTP ${r.status} ${r.statusText}`);
  return j;
}
var infoPromise = null;
function hostInfo() {
  infoPromise ||= hostCall("GET", "info").catch(() => null);
  return infoPromise;
}
async function hostCan(feature) {
  const info = await hostInfo();
  return !!(info && info[feature]);
}
function describeNetwork(s) {
  if (!s) return "Network status unknown.";
  const internet = s.internet ? "" : s.connectivity === "portal" ? " Sign in to the network in the Browser to reach the internet." : " No internet, though.";
  if (s.state === "wired") return `Wired (${s.wired.device}).${internet}`;
  if (s.state === "wifi") return `Wi-Fi: ${s.wifi.ssid || "connected"}${s.wifi.signal != null ? `, signal ${s.wifi.signal}%` : ""}.${internet}`;
  return s.wifi ? "Offline. Pick a Wi-Fi network in Settings > Network." : "Offline, and this computer has no Wi-Fi. Plug in a cable.";
}
function networkGlyph(s) {
  if (!s) return "\u2754";
  return s.state === "wired" ? "\u{1F50C}" : s.state === "wifi" ? "\u{1F4F6}" : "\u{1F6AB}";
}
async function watchNetwork(el, { onClick, onUpdate, every = 15e3 } = {}) {
  if (!await hostCan("network")) return false;
  el.classList.add("wors-tray-host-net");
  if (onClick) {
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onClick();
      }
    });
  }
  const update2 = async () => {
    let s = null;
    try {
      s = await hostCall("GET", "network");
    } catch {
    }
    el.textContent = networkGlyph(s);
    el.title = `${describeNetwork(s)} Click for network settings.`;
    el.dataset.state = s ? s.state : "unknown";
    if (s && s.state === "wifi" && s.wifi.signal != null) el.dataset.signal = String(s.wifi.signal);
    else delete el.dataset.signal;
    if (onUpdate) onUpdate(s);
  };
  await update2();
  setInterval(update2, every);
  addEventListener("online", update2);
  addEventListener("offline", update2);
  addEventListener("wors-network-changed", update2);
  return true;
}
async function storageNotice(toast3) {
  if (!await hostCan("storage")) return;
  let s;
  try {
    s = await hostCall("GET", "storage");
  } catch {
    return;
  }
  if (!s.live || s.persistent) return;
  if (s.pending) {
    toast3(`Reboot to start keeping your files on ${s.pending.device}.`, "", "Almost there");
    return;
  }
  const stick = s.options.find((o) => o.mode === "free-space");
  toast3(
    stick ? `Your files live in memory and vanish when you power off. Settings > Storage can keep them in the ${fmtBytes(stick.free)} of free space on this USB stick.` : "Your files live in memory and vanish when you power off. Settings > Storage shows where they could be kept.",
    "",
    "507 Insufficient Storage"
  );
}

// os/wm.js
var qs2 = new URLSearchParams(location.search);
var KIOSK = qs2.get("kiosk");
var KIOSK_TITLE = qs2.get("title") || "App";
var NESTED = window.top !== window;
var SESSION_FILE = "/var/lib/session.json";
var DESKTOP_DIR = "/home/user/Desktop";
var HOST = null;
var ELECTRON = () => !!HOST && HOST.kind === "electron";
var hostLabel = () => !HOST ? "" : ELECTRON() ? "Electron" : "bare metal";
var $ = (sel, root = document) => root.querySelector(sel);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === void 0 || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== void 0 && kid !== false) el.append(kid);
  return el;
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var slug2 = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
var kernelVar = (name, fallback = "") => getComputedStyle(document.documentElement).getPropertyValue(name).trim().replace(/^["']|["']$/g, "") || fallback;
function cssMs(name, fallback) {
  const v = kernelVar(name);
  const m = v.match(/^([\d.]+)\s*(ms|s)?$/);
  if (!m) return fallback;
  const n = parseFloat(m[1]) * (m[2] === "s" ? 1e3 : 1);
  return Math.max(50, n || fallback);
}
function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}
var bootEl = $("#wors-boot");
var fastBoot = !!qs2.get("code") || KIOSK !== null || sessionStorage.getItem("wors-fastboot") === "1";
sessionStorage.removeItem("wors-fastboot");
var skipBoot = () => {
  fastBoot = true;
};
addEventListener("keydown", skipBoot, { once: true });
addEventListener("pointerdown", skipBoot, { once: true });
async function line(text, cls = "") {
  const d = h("div", { class: `wors-boot-line ${cls}` }, text);
  bootEl.append(d);
  bootEl.scrollTop = bootEl.scrollHeight;
  if (!fastBoot) await sleep(90 + Math.random() * 120);
  return d;
}
async function step(text, fn) {
  const d = await line(text + " ... ");
  try {
    const r = await fn();
    d.append(h("span", { class: "wors-boot-ok" }, "[  OK  ]"));
    return r;
  } catch (e) {
    d.append(h("span", { class: "wors-boot-fail" }, "[FAILED]"));
    await line(String(e && e.message ? e.message : e), "wors-boot-error");
    throw e;
  }
}
function loadCss(id, path) {
  return new Promise((resolve) => {
    let link = document.getElementById(id);
    if (!link) {
      link = h("link", { rel: "stylesheet", id });
      document.head.append(link);
    }
    link.onload = () => resolve(true);
    link.onerror = () => resolve(false);
    link.href = fs.url(path) + "?t=" + Date.now();
  });
}
async function boot() {
  document.body.dataset.machine = machine;
  if (KIOSK) document.body.classList.add("wors-kiosk");
  await line(`WOrS BIOS v${VERSION}  (c) ${(/* @__PURE__ */ new Date()).getFullYear()} Elf Lord Studios`, "wors-boot-title");
  await line("JavaScript inception: WOrS \u2192 QuickJS \u2192 WebAssembly \u2192 browser", "wors-boot-title");
  await line(`Detecting hardware: 1 x browser tab, ${navigator.hardwareConcurrency || "?"} x CPU core (borrowed), ${screen.width}x${screen.height} display`);
  if (!KIOSK && !NESTED) {
    try {
      const r = await fetch(base + "_host/info", { headers: { "X-WOrS-Host": "1" }, cache: "no-store" });
      if (r.ok && (r.headers.get("content-type") || "").includes("json")) HOST = await r.json();
    } catch {
    }
    await line(!HOST ? "Probing for bare metal: none found. Running in a browser tab, as nature intended." : ELECTRON() ? `Probing for bare metal: found ${HOST.name || "Electron"} (Electron ${HOST.electron || "?"}). WOrS now ships its own copy of Chromium, like every respectable app.` : `Probing for bare metal: found ${HOST.name || "a real computer"}. WOrS is your actual operating system now. Condolences.`);
    if (HOST) document.body.classList.add(ELECTRON() ? "wors-electron" : "wors-bare-metal");
  }
  if (KIOSK) {
    await step(`Unpacking bundled copy of WOrS ${VERSION} for "${KIOSK_TITLE}" (2.4 GB)`, () => sleep(fastBoot ? 0 : 300));
  }
  if (!("serviceWorker" in navigator)) {
    await line("FATAL: this browser has no service workers, so WOrS has no kernel. Try a newer browser, or a non-private window.", "wors-boot-error");
    return;
  }
  const hostedBy = NESTED && navigator.serviceWorker.controller ? await fetch(base + "sys/", { cache: "no-store" }).then((r) => r.headers.get("X-WOrS-Hosted-By"), () => null) : null;
  if (hostedBy) {
    await step(`Loading this machine's kernel from IndexedDB, hosted by ${hostedBy}`, async () => {
    });
  } else await step("Loading kernel /sw.js (service worker)", async () => {
    const reg = await navigator.serviceWorker.register(base + "sw.js", { scope: base });
    reg.update().catch(() => {
    });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => {
        navigator.serviceWorker.addEventListener("controllerchange", r, { once: true });
        setTimeout(r, 4e3);
      });
    }
    if (!navigator.serviceWorker.controller) throw new Error("kernel did not take control of this tab; rebooting");
    const alive = await fetch(base + "sys/", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then((j) => !!(j && j.kernel), () => false);
    if (!alive) {
      console.warn("WOrS: the kernel service worker is registered but not answering; reinstalling it");
      await reg.unregister();
      throw new Error("kernel is registered but not answering; reinstalling it");
    }
  }).catch(async () => {
    if (!sessionStorage.getItem("wors-reloaded-twice")) {
      sessionStorage.setItem("wors-reloaded-twice", "1");
      await sleep(600);
      location.reload();
    }
    throw new Error("halt");
  });
  sessionStorage.removeItem("wors-reloaded-twice");
  await step(`Mounting / (IndexedDB) on machine "${machine}"`, async () => {
    const r = await req("POST", "sys/boot", { body: { kiosk: !!KIOSK } });
    if (!r.ok) throw new Error(`POST /sys/boot -> ${r.status} ${r.statusText}`);
  });
  await step("Applying /etc/kernel.css", () => loadCss("wors-kernel-css", "/etc/kernel.css"));
  await step("Applying /etc/user.css and its theme", () => loadCss("wors-user-css", "/etc/user.css"));
  await step("Applying /etc/user.d/*.css", () => sdk_default.loadSnippets(document));
  await step("Synchronising clock via GET /sys/time", async () => (await req("GET", "sys/time")).json());
  await step("Starting init (pid 1)", () => sleep(fastBoot ? 0 : 150));
  if (!fastBoot) await sleep(400);
  if (KIOSK) return desktop();
  return login();
}
var TOKEN_KEY = "wors-oauth-token";
async function login() {
  const code = qs2.get("code");
  if (code) {
    const state = qs2.get("state");
    const expected = sessionStorage.getItem("wors-oauth-state");
    const clean3 = new URL(location.href);
    ["code", "state"].forEach((k) => clean3.searchParams.delete(k));
    history.replaceState(null, "", clean3.href);
    if (state && state === expected) {
      await step("Exchanging OAuth authorization code via POST /sys/oauth/token", async () => {
        const r = await req("POST", "sys/oauth/token", { body: { code, scope: "fs proc soul" } });
        const j = await r.json();
        localStorage.setItem(TOKEN_KEY, j.access_token);
      });
    }
  }
  if (localStorage.getItem(TOKEN_KEY)) return desktop();
  bootEl.remove();
  const btn = h("button", { class: "wors-login-button", type: "button" }, h("span", { class: "wors-login-button-logo" }, "W"), "Sign in with WOrS");
  btn.addEventListener("click", () => {
    const state = Math.random().toString(36).slice(2);
    sessionStorage.setItem("wors-oauth-state", state);
    const u = new URL("os/oauth.html", base);
    u.searchParams.set("client_id", "wors-desktop");
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", "fs proc soul");
    u.searchParams.set("state", state);
    u.searchParams.set("redirect_uri", location.href);
    location.href = u.href;
  });
  document.body.append(h(
    "div",
    { class: "wors-login" },
    h(
      "div",
      { class: "wors-login-card" },
      h("div", { class: "wors-login-avatar" }, "\u{1F464}"),
      h("div", { class: "wors-login-user" }, "user"),
      btn,
      h("div", { class: "wors-login-fineprint" }, "Single sign-on for your own computer, powered by OAuth 2.0.")
    )
  ));
  btn.focus();
}
var iconsEl;
var windowsEl;
var tasksEl;
var clockEl;
var menuEl;
var procTableEl;
var toastsEl;
var snapEl;
var netEl;
var battEl;
var trayEl;
var kernelTrayEl;
var bellEl;
var volEl;
var statusBtnEl;
var panelEl;
var dimEl;
var phoneBellEl;
var startBtnEl;
var hostNetStatus = null;
var battery = null;
var ctxEl = null;
var wins = /* @__PURE__ */ new Map();
var zTop = 10;
var cascade = 0;
var apps = [];
var deskFiles = [];
var shuttingDown = false;
function toast2(msg, cls = "", title = "", { actions = [], notification = false, icon = "" } = {}) {
  if (!toastsEl) return;
  if (notification) addNotification({ title: notification.title || title || "Notification", body: msg, icon: notification.icon || icon || "\u{1F514}" });
  if (notification && (pref("do-not-disturb", "off") === "on" || panelEl && !panelEl.hidden)) return;
  if (cls.includes("wors-toast-error")) playSound("error");
  else if (notification) playSound("notify");
  const close = h("button", { class: "wors-toast-close", type: "button", "aria-label": "Dismiss", title: "Dismiss" }, "\xD7");
  const buttons = (actions || []).filter((a) => a && a.label).map((a) => {
    const b = h("button", { class: "wors-toast-action", type: "button" }, a.label);
    b.addEventListener("click", () => {
      dismiss();
      Promise.resolve().then(() => a.action && a.action()).catch((e) => toast2(e.message, "wors-toast-error"));
    });
    return b;
  });
  const t = h(
    "div",
    { class: `wors-toast ${cls}`, role: cls.includes("error") ? "alert" : "status" },
    h(
      "div",
      { class: "wors-toast-main" },
      title ? h("div", { class: "wors-toast-title" }, title) : null,
      h("div", { class: "wors-toast-body" }, msg),
      buttons.length ? h("div", { class: "wors-toast-actions" }, buttons) : null
    ),
    close
  );
  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    t.classList.add("wors-toast-out");
    setTimeout(() => t.remove(), 260);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(dismiss, buttons.length ? 8e3 : 5e3);
  };
  close.addEventListener("click", dismiss);
  t.addEventListener("pointerenter", () => clearTimeout(timer));
  t.addEventListener("pointerleave", arm);
  toastsEl.append(t);
  while (toastsEl.children.length > 4) toastsEl.firstChild.remove();
  arm();
}
var prefOverride = {};
function pref(name, fallback) {
  return prefOverride[name] !== void 0 ? prefOverride[name] : kernelVar("--" + name, fallback);
}
async function setPref(name, value, comment = "") {
  prefOverride[name] = String(value);
  const css = await fs.read("/etc/kernel.css").catch(() => ":root {\n}\n");
  await fs.write("/etc/kernel.css", setCssVar(css, name, value, comment));
}
async function editUserCss(fn) {
  const css = await fs.read("/etc/user.css").catch(() => "");
  const next = fn(css);
  if (next !== css) await fs.write("/etc/user.css", next);
  return next;
}
var soundUrls = {};
var lastSound = 0;
function playSound(name) {
  if (pref("system-sounds", "on") === "off") return;
  const vol = Math.max(0, Math.min(100, parseFloat(pref("volume", "60")) || 0)) / 100;
  const own = assetValue(kernelVar(`--wors-sound-${name}`));
  if (own && own.none) return;
  if (!vol || !SOUNDS[name] || Date.now() - lastSound < 120) return;
  lastSound = Date.now();
  try {
    if (!soundUrls[name]) soundUrls[name] = URL.createObjectURL(new Blob([wav(SOUNDS[name])], { type: "audio/wav" }));
    const a = document.createElement("audio");
    a.src = own && own.path ? fs.url(own.path) : soundUrls[name];
    a.volume = vol;
    const p = a.play();
    if (p && p.catch) p.catch(() => {
    });
  } catch {
  }
}
var NOTES_KEY = `wors-notifications-${machine}`;
var notes = [];
try {
  notes = JSON.parse(localStorage.getItem(NOTES_KEY) || "[]");
} catch {
  notes = [];
}
var unread = 0;
function saveNotes() {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes.slice(0, 50)));
  } catch {
  }
}
function addNotification(n) {
  notes.unshift({ id: Date.now() + Math.random(), at: Date.now(), ...n });
  notes = notes.slice(0, 50);
  saveNotes();
  if (!panelEl || panelEl.hidden) unread++;
  updateBadge();
  if (panelEl && !panelEl.hidden) renderPanel();
}
function updateBadge() {
  if (!bellEl) return;
  bellEl.dataset.count = unread > 9 ? "9+" : String(unread);
  bellEl.classList.toggle("wors-has-unread", unread > 0);
  bellEl.setAttribute("aria-label", unread ? `Notifications and quick settings, ${unread} new` : "Notifications and quick settings");
  if (phoneBellEl) phoneBellEl.hidden = !unread;
}
async function desktop() {
  bootEl.remove();
  document.body.classList.add("wors-booted");
  iconsEl = h("div", { class: "wors-icons", role: "list" });
  windowsEl = h("div", { class: "wors-windows" });
  snapEl = h("div", { class: "wors-snap-preview", hidden: true });
  const desk = h("div", { id: "wors-desktop", class: "wors-desktop" }, phoneHomeHeader(), iconsEl, windowsEl, snapEl);
  desk.addEventListener("pointerdown", (e) => {
    if (e.target === desk || e.target === iconsEl) {
      closeMenu();
      document.querySelectorAll(".wors-icon.wors-selected").forEach((x) => x.classList.remove("wors-selected"));
    }
  });
  desk.addEventListener("contextmenu", (e) => {
    if (e.target !== desk && e.target !== iconsEl && e.target !== windowsEl) return;
    e.preventDefault();
    desktopMenu(e.clientX, e.clientY);
  });
  desk.addEventListener("dragover", (e) => {
    const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
    if (types.includes("Files") || types.includes("application/x-wors-path")) {
      e.preventDefault();
      desk.classList.add("wors-drop");
    }
  });
  desk.addEventListener("dragleave", (e) => {
    if (e.target === desk || e.target === iconsEl) desk.classList.remove("wors-drop");
  });
  desk.addEventListener("drop", async (e) => {
    e.preventDefault();
    desk.classList.remove("wors-drop");
    const from = e.dataTransfer && e.dataTransfer.getData("application/x-wors-path");
    if (from) {
      const name = from.split("/").pop();
      if (from.slice(0, from.lastIndexOf("/")) === DESKTOP_DIR) return;
      try {
        if (await fs.exists(`${DESKTOP_DIR}/${name}`)) throw new Error(`${name} is already on the Desktop`);
        await (e.ctrlKey ? fs.copy(from, `${DESKTOP_DIR}/${name}`) : fs.move(from, `${DESKTOP_DIR}/${name}`));
      } catch (err) {
        toast2(err.message, "wors-toast-error");
      }
      return;
    }
    const files2 = [...e.dataTransfer ? e.dataTransfer.files : []];
    for (const f of files2) {
      try {
        await fs.write(`${DESKTOP_DIR}/${f.name}`, f, { parents: true });
      } catch (err) {
        toast2(`${f.name}: ${err.status || ""} ${err.message}`, "wors-toast-error");
      }
    }
    if (files2.length) toast2(`Uploaded ${files2.length} file${files2.length > 1 ? "s" : ""} to the Desktop via PUT.`);
  });
  const startBtn = h("button", { class: "wors-start", type: "button", "aria-haspopup": "menu", "aria-label": "Start", title: "Start (Ctrl+Space)" }, h("span", { class: "wors-start-logo", "aria-hidden": "true" }, "W"), h("span", { class: "wors-start-label" }, "WOrS"));
  startBtnEl = startBtn;
  startBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  tasksEl = h("div", { class: "wors-tasks", role: "group", "aria-label": "Running apps" });
  clockEl = h("button", { class: "wors-clock", type: "button", title: "GET /sys/time", "aria-label": "Clock and calendar" }, "--:--");
  clockEl.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePanel();
  });
  netEl = h("span", { class: "wors-tray-net", title: "" });
  battEl = h("span", { class: "wors-tray-battery", hidden: true });
  volEl = h("span", { class: "wors-tray-volume", "aria-hidden": "true" });
  statusBtnEl = h("button", { class: "wors-tray-status", type: "button", "aria-label": "Quick settings", title: "Quick settings (Alt+N)" }, netEl, volEl, battEl);
  statusBtnEl.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePanel();
  });
  bellEl = h("button", { class: "wors-tray-bell", type: "button", "aria-label": "Notifications and quick settings", title: "Notifications (Alt+N)", "data-count": "0" }, h("span", { "aria-hidden": "true" }, "\u{1F514}"));
  bellEl.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePanel();
  });
  kernelTrayEl = h("span", { class: "wors-tray-kernel", title: `Kernel ${VERSION}, machine "${machine}"${HOST ? `, on ${hostLabel()}` : ""}` }, machine === "main" ? "\u{1F9E0}" : "\u{1F4E6}");
  trayEl = h("div", { class: "wors-tray" }, statusBtnEl, kernelTrayEl, clockEl, bellEl);
  const taskbar = h("div", { class: "wors-taskbar", role: "toolbar", "aria-label": "Taskbar" }, startBtn, tasksEl, trayEl);
  taskbar.addEventListener("contextmenu", (e) => {
    if (e.target === taskbar || e.target === tasksEl) {
      e.preventDefault();
      taskbarMenu(e.clientX, e.clientY);
    }
  });
  menuEl = h("div", { class: "wors-menu", role: "dialog", "aria-label": "Start", hidden: true });
  panelEl = h("div", { class: "wors-panel", role: "dialog", "aria-label": "Notifications and quick settings", hidden: true });
  dimEl = h("div", { class: "wors-dim", "aria-hidden": "true" });
  procTableEl = h(
    "div",
    { id: "wors-proctable", class: "wors-proctable", "aria-hidden": "true" },
    h("div", { class: "process", "data-pid": "1", "data-name": "init" }, "init")
  );
  toastsEl = h("div", { class: "wors-toasts", "aria-live": "polite" });
  document.body.append(desk, taskbar, ...phoneChrome(), menuEl, panelEl, procTableEl, toastsEl, dimEl);
  document.addEventListener("pointerdown", (e) => {
    if (!menuEl.contains(e.target) && !startBtn.contains(e.target) && !e.target.closest(".wors-phone-search") && !(ctxEl && ctxEl.contains(e.target))) closeMenu();
    if (ctxEl && !ctxEl.contains(e.target)) closeCtx();
    if (!panelEl.hidden && !panelEl.contains(e.target) && !e.target.closest(".wors-tray, .wors-statusbar") && !(ctxEl && ctxEl.contains(e.target))) closePanel();
    if (switcher && !switcher.el.contains(e.target)) closeSwitcher(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (switcher) closeSwitcher(false);
      else if (ctxEl) closeCtx();
      else {
        closeMenu();
        closePanel();
        closeRecents();
        closeOverlay();
      }
    }
    if (locked) return;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.target.closest && e.target.closest(".wors-menu, .wors-context, .wors-panel")) moveFocus(e);
    const name = hotkeyName(e);
    if (name && hotkey(name)) e.preventDefault();
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === "Alt") altUp();
  });
  document.addEventListener("contextmenu", (e) => {
    if (!e.defaultPrevented && !(e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]'))) e.preventDefault();
  });
  applyBrightness();
  sdk_default.on(onKernelMessage);
  window.addEventListener("blur", () => setTimeout(() => {
    const a = document.activeElement;
    if (a && a.tagName === "IFRAME") {
      const w = a.closest(".wors-window");
      if (w) focusWin(+w.dataset.pid);
    }
  }));
  window.addEventListener("beforeunload", (e) => {
    if (!shuttingDown && !NESTED && !HOST && wins.size > 0) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  window.addEventListener("resize", debounce(() => {
    if (!phone) for (const [, w] of wins) clampToScreen(w.el);
  }, 150));
  watchPhoneMode();
  applyShell();
  tick();
  schedule();
  trayStatus();
  updateBadge();
  loadThemeState();
  if (!KIOSK && sessionStorage.getItem("wors-locked") === "1") lock2(true);
  if (KIOSK) {
    await proc.spawn({ name: KIOSK_TITLE, title: KIOSK_TITLE, entry: KIOSK, icon: "\u{1F4E6}" });
    return;
  }
  await refreshApps();
  await refreshDesktopFiles();
  if (!NESTED && machine === "main" && !localStorage.getItem("wors-setup-done") && !localStorage.getItem("wors-welcomed")) await firstRunSetup();
  else if (!locked) playSound("startup");
  const restored = await restoreSession();
  if (HOST) storageNotice(toast2);
  if (!locked) {
    await startupItems();
    runScripts();
  }
  if (kernelVar("--wapp-mode") === "shared") {
    toast2("Shared kernel mode is on. Apps will share one copy of WOrS. This is efficient, sensible, and not the WOrS way.");
  }
  if (!localStorage.getItem("wors-welcomed")) {
    localStorage.setItem("wors-welcomed", "1");
    if (!restored) sdk_default.open("/home/user/README.md").catch(() => {
    });
  }
  if (!NESTED && machine === "main") {
    setTimeout(autoUpdate, 2e4);
    setInterval(autoUpdate, 24 * 3600 * 1e3);
    startChat();
  }
}
var CHAT_ENTRY = "apps/chat/index.html";
var chat = null;
var chatStarting = null;
function startChat() {
  if (KIOSK || NESTED || machine !== "main") return null;
  return chatStarting ||= (async () => {
    for (const [dir, name] of [["/home/user", ".config"], ["/home/user/.config", "chat"]]) {
      if (!(await fs.list(dir)).some((e) => e.name === name)) {
        chatStarting = null;
        return;
      }
    }
    const [{ createChat: createChat2 }, { default: backends }] = await Promise.all([Promise.resolve().then(() => (init_chat(), chat_exports)), Promise.resolve().then(() => (init_backends(), backends_exports))]);
    chat = createChat2({
      fs,
      backends,
      WebSocket,
      fetch,
      log: (e) => console.error("chat:", e),
      isLocked: () => locked,
      isWatching: (person) => !document.hidden && !locked && [...wins.values()].some((w) => w.proc.entry === CHAT_ENTRY && w.el.classList.contains("wors-focused") && w.titleText.textContent === `Chat: ${person.name}`),
      notify: ({ title, body, person }) => toast2(body, "wors-toast-chat", title, { notification: { title, icon: "\u{1F4AC}" }, icon: "\u{1F4AC}", actions: locked ? [] : [{ label: "Open", action: () => openChat(person) }] })
    });
    addEventListener("online", () => chat.wake());
    await chat.start();
  })().catch((e) => {
    chatStarting = null;
    console.error("chat:", e);
  });
}
async function openChat(person) {
  const open2 = [...wins].find(([, w]) => w.proc.entry === CHAT_ENTRY);
  if (!open2) {
    await sdk_default.run("chat", { person: person.key });
    return;
  }
  restore(open2[0]);
  focusWin(open2[0]);
  open2[1].el.querySelector("iframe").contentWindow.postMessage({ wors: "chat-open", person: person.key }, location.origin);
}
async function autoUpdate() {
  const policy = kernelVar("--auto-update", "notify");
  if (policy === "off") return;
  let u;
  try {
    u = await sdk_default.update.check();
  } catch {
    return;
  }
  if (!u.available) return;
  const tag = u.latest.tag;
  if (policy === "install" && u.canInstall) {
    if (localStorage.getItem("wors-update-installed") === tag) return;
    try {
      await sdk_default.update.install(tag);
      localStorage.setItem("wors-update-installed", tag);
    } catch (e) {
      toast2(`Couldn't install WOrS ${tag}: ${e.message}`, "wors-toast-error", "Update failed");
    }
    return;
  }
  if (localStorage.getItem("wors-update-notified") === tag) return;
  localStorage.setItem("wors-update-notified", tag);
  toast2(`WOrS ${tag} is out (you have ${u.current}). Open Settings > Updates to install it.`, "", "426 Upgrade Required");
}
async function trayStatus() {
  let hostNet = false;
  if (HOST) watchNetwork(netEl, { onUpdate: (s) => {
    hostNetStatus = s;
  } }).then((ok) => {
    hostNet = ok;
  });
  const net = () => {
    if (hostNet) return;
    netEl.textContent = navigator.onLine ? "\u{1F4F6}" : "\u{1F6AB}";
    netEl.title = navigator.onLine ? "Online. The OS works offline too, apart from the internet." : "Offline. Your OS still works; the internet doesn't.";
    if (panelEl && !panelEl.hidden) renderPanel();
  };
  net();
  volumeIcon();
  addEventListener("online", () => {
    net();
    toast2("Back online.");
  });
  addEventListener("offline", () => {
    net();
    toast2("You are offline. WOrS keeps running: the kernel is local.");
  });
  if (navigator.getBattery) {
    try {
      const b = await navigator.getBattery();
      battery = b;
      const upd = () => {
        const pct = Math.round(b.level * 100);
        battEl.hidden = b.charging && pct === 100 && !HOST;
        battEl.textContent = `${b.charging ? "\u26A1" : pct <= 15 ? "\u{1FAAB}" : "\u{1F50B}"}${pct}%`;
        battEl.title = `Battery ${pct}%${b.charging ? ", charging" : ""} (navigator.getBattery())`;
        if (panelEl && !panelEl.hidden) renderPanel();
      };
      upd();
      b.addEventListener("levelchange", upd);
      b.addEventListener("chargingchange", upd);
    } catch {
    }
  }
}
function volumeIcon() {
  if (!volEl) return;
  const v = parseFloat(pref("volume", "60")) || 0;
  volEl.textContent = pref("system-sounds", "on") === "off" || !v ? "\u{1F507}" : v < 40 ? "\u{1F508}" : v < 75 ? "\u{1F509}" : "\u{1F50A}";
}
function brightness() {
  return Math.max(20, Math.min(100, parseFloat(localStorage.getItem("wors-brightness") || "100") || 100));
}
function applyBrightness() {
  if (!dimEl) return;
  dimEl.style.opacity = String((100 - brightness()) / 100 * 0.85);
}
async function refreshApps() {
  let entries = [];
  try {
    entries = await fs.list("/apps");
  } catch {
    entries = [];
  }
  const loaded = [];
  for (const e of entries) {
    if (e.type !== "file" || !e.name.endsWith(".wapp")) continue;
    try {
      loaded.push({ path: `/apps/${e.name}`, ...await fs.readJson(`/apps/${e.name}`) });
    } catch {
    }
  }
  const order = ["Files", "Terminal", "Browser", "App Store", "Notepad", "Code", "Photos", "Media Player", "Task Manager", "Settings", "Assistant"];
  loaded.sort((a, b) => {
    const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name);
  });
  apps = loaded;
  renderIcons();
}
async function refreshDesktopFiles() {
  try {
    deskFiles = (await fs.list(DESKTOP_DIR)).filter((e) => !e.name.startsWith("."));
  } catch {
    deskFiles = [];
  }
  renderIcons();
}
var FILE_ICONS = { dir: "\u{1F4C1}", wapp: "\u{1F680}", txt: "\u{1F4C4}", md: "\u{1F4C4}", css: "\u{1F3A8}", js: "\u{1F4DC}", json: "\u{1F9FE}", html: "\u{1F310}", png: "\u{1F5BC}\uFE0F", jpg: "\u{1F5BC}\uFE0F", jpeg: "\u{1F5BC}\uFE0F", gif: "\u{1F5BC}\uFE0F", svg: "\u{1F5BC}\uFE0F", webp: "\u{1F5BC}\uFE0F", mp3: "\u{1F3B5}", wav: "\u{1F3B5}", ogg: "\u{1F3B5}", flac: "\u{1F3B5}", m4a: "\u{1F3B5}", mp4: "\u{1F3AC}", webm: "\u{1F3AC}", mov: "\u{1F3AC}", zip: "\u{1F5DC}\uFE0F", pdf: "\u{1F4D5}" };
function appGlyph(name, fallback = "\u{1F5D4}") {
  const v = assetValue(kernelVar(`--wors-icon-${slug2(name)}`));
  if (!v || v.none) return fallback;
  if (v.path) return h("img", { class: "wors-icon-img", src: fs.url(v.path), alt: "" });
  return v.text;
}
function applyShell() {
  const b = document.body.dataset;
  b.taskbar = kernelVar("--wors-taskbar-position", "bottom") === "top" ? "top" : "bottom";
  b.start = kernelVar("--wors-start-style", "list") === "grid" ? "grid" : "list";
  b.titleButtonsSide = kernelVar("--wors-title-buttons-side", "right") === "left" ? "left" : "right";
  b.desktopIcons = kernelVar("--wors-desktop-icons", "show") === "hide" ? "hide" : "show";
  for (const [, w] of wins) orderButtons(w.el);
  renderIcons();
  for (const [, w] of wins) {
    w.el.querySelector(".wors-title-icon").replaceChildren(appGlyph(w.proc.name, w.proc.icon || "\u{1F5D4}"));
    w.task.querySelector(".wors-task-icon").replaceChildren(appGlyph(w.proc.name, w.proc.icon || "\u{1F5D4}"));
  }
}
function orderButtons(el) {
  const list = titleButtons(kernelVar("--wors-title-buttons"));
  for (const name of ["minimize", "maximize", "close"]) {
    const btn = el.querySelector(`.wors-win-${name === "minimize" ? "min" : name === "maximize" ? "max" : "close"}`);
    if (!btn) continue;
    const i2 = list.indexOf(name);
    btn.hidden = i2 < 0;
    btn.style.order = String(i2);
  }
}
async function startupItems() {
  const items = parseStartup(await fs.read(STARTUP_FILE).catch(() => ""));
  for (const it of items) {
    const a = apps.find((x) => x.name.toLowerCase() === it.toLowerCase() || slug2(x.name) === slug2(it));
    try {
      if (a) launchApp(a);
      else await sdk_default.open(it);
    } catch (e) {
      toast2(`${STARTUP_FILE}: ${it}: ${e.message}`, "wors-toast-error");
    }
  }
}
var ranScripts = /* @__PURE__ */ new Set();
async function runScripts() {
  let approved = {};
  try {
    approved = await fs.readJson(SCRIPTS_FILE);
  } catch {
    return;
  }
  for (const [file, hash] of Object.entries(approved || {})) {
    if (!/^[\w.-]+\.js$/.test(file) || ranScripts.has(`${file}:${hash}`)) continue;
    const text = await fs.read(`${SNIPPETS_DIR}/${file}`).catch(() => null);
    if (text === null) continue;
    if (await sha256(text) !== hash) {
      toast2(`${SNIPPETS_DIR}/${file} changed since you turned it on, so it didn't run. Turn it on again in Settings.`, "wors-toast-error");
      continue;
    }
    ranScripts.add(`${file}:${hash}`);
    try {
      (0, eval)(`(async () => {
${text}
})().catch((e) => console.error('${file}:', e));
//# sourceURL=${file}`);
    } catch (e) {
      toast2(`${file}: ${e.message}`, "wors-toast-error");
    }
  }
}
function iconButton({ glyph, label, title, dataApp, open: open2, menu }) {
  const b = h(
    "button",
    { class: "wors-icon", type: "button", role: "listitem", "data-app": dataApp, title },
    h("span", { class: "wors-icon-glyph" }, glyph),
    h("span", { class: "wors-icon-label" }, label)
  );
  let menuAt = 0;
  const showMenu = (x, y) => {
    if (Date.now() - menuAt < 700) return;
    menuAt = Date.now();
    select();
    contextMenu(x, y, menu());
  };
  const select = () => {
    document.querySelectorAll(".wors-icon.wors-selected").forEach((x) => x.classList.remove("wors-selected"));
    b.classList.add("wors-selected");
  };
  b.addEventListener("click", () => {
    if (!phone) return select();
    if (Date.now() - menuAt < 700) return;
    open2();
  });
  b.addEventListener("dblclick", () => {
    if (!phone) open2();
  });
  b.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      open2();
    }
  });
  b.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY);
  });
  longPress(b, (x, y) => showMenu(x, y));
  return b;
}
function draggablePath(p, el) {
  if (phone) return el;
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("application/x-wors-path", p);
    e.dataTransfer.setData("text/plain", p);
    e.dataTransfer.effectAllowed = "copyMove";
  });
  return el;
}
function longPress(el, fn) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.pointerType === "mouse" && !phone) return;
    const sx = e.clientX, sy = e.clientY;
    const done = () => {
      clearTimeout(timer);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", done);
      el.removeEventListener("pointercancel", done);
      el.removeEventListener("pointerleave", done);
    };
    const move = (ev) => {
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 10) done();
    };
    const timer = setTimeout(() => {
      done();
      fn(sx, sy);
    }, 500);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", done);
    el.addEventListener("pointercancel", done);
    el.addEventListener("pointerleave", done);
  });
}
function renderIcons() {
  if (!iconsEl) return;
  const appIcons = apps.map((a) => iconButton({
    glyph: appGlyph(a.name, a.icon || "\u{1F5D4}"),
    label: a.name,
    dataApp: slug2(a.name),
    title: `${a.name}${a.bundled ? " (bundles its own WOrS, " + (a.size || "2.4 GB") + ")" : ""}`,
    open: () => launchApp(a),
    menu: () => [
      { label: "Open", icon: "\u25B6\uFE0F", action: () => launchApp(a) },
      { label: a.bundled ? "Open with the shared kernel" : "Open", icon: "\u{1F9E0}", action: () => sdk_default.launch(a.path, { bundled: false }), hidden: !a.bundled },
      "-",
      { label: "Show .wapp file", icon: "\u{1F9FE}", action: () => sdk_default.run("notepad", { path: a.path }) },
      { label: a.system ? "Uninstall (system app)" : "Uninstall", icon: "\u{1F5D1}\uFE0F", disabled: !!a.system, action: () => uninstall2(a) }
    ]
  }));
  const fileIcons = deskFiles.map((e) => {
    const p = `${DESKTOP_DIR}/${e.name}`;
    const ext = (e.name.split(".").pop() || "").toLowerCase();
    return draggablePath(p, iconButton({
      glyph: e.type === "dir" ? FILE_ICONS.dir : FILE_ICONS[ext] || "\u{1F4C4}",
      label: e.name,
      dataApp: "file",
      title: e.type === "dir" ? e.name : `${e.name}
${sdk_default.fmtBytes(e.size)}`,
      open: () => sdk_default.open(p).catch((err) => toast2(err.message, "wors-toast-error")),
      menu: () => [
        { label: "Open", icon: "\u25B6\uFE0F", action: () => sdk_default.open(p) },
        ...e.type === "file" ? sdk_default.handlersFor(p).map(([n, fn]) => ({ label: `Open with ${n}`, icon: "\u21AA\uFE0F", action: fn })) : [],
        ...e.type === "file" && sdk_default.IMAGE_EXT.test(p) ? [{ label: "Set as wallpaper", icon: "\u{1F5BC}\uFE0F", action: () => setWallpaper(p) }] : [],
        "-",
        { label: "Rename\u2026", icon: "\u270F\uFE0F", action: async () => {
          const n = await sdk_default.ask("New name:", e.name);
          if (n && n !== e.name) await fs.move(p, `${DESKTOP_DIR}/${n}`).catch((err) => toast2(err.message, "wors-toast-error"));
        } },
        { label: "Move to Trash", icon: "\u{1F5D1}\uFE0F", action: () => trashWithUndo(p) },
        "-",
        { label: "Properties", icon: "\u2139\uFE0F", action: () => sdk_default.properties(p) }
      ]
    }));
  });
  const trashIcon = iconButton({
    glyph: "\u{1F5D1}\uFE0F",
    label: "Trash",
    dataApp: "trash",
    title: "Trash (a folder: /home/user/.Trash)",
    open: () => sdk_default.run("files", { path: sdk_default.TRASH }),
    menu: () => [
      { label: "Open", icon: "\u25B6\uFE0F", action: () => sdk_default.run("files", { path: sdk_default.TRASH }) },
      { label: "Empty Trash", icon: "\u{1F525}", action: async () => {
        if (await sdk_default.confirm("Permanently delete everything in the Trash? This cannot be undone.", { title: "Empty Trash", ok: "Empty Trash", danger: true })) {
          await sdk_default.emptyTrash();
          toast2("Trash emptied with a series of DELETE requests.");
        }
      } }
    ]
  });
  iconsEl.replaceChildren(...appIcons, trashIcon, ...fileIcons);
}
function launchApp(a, extra = {}) {
  closeMenu();
  if (phone && !Object.keys(extra).length) {
    const running = [...wins.values()].filter((w) => w.proc.name === a.name).sort((x, y) => (+y.el.style.zIndex || 0) - (+x.el.style.zIndex || 0))[0];
    if (running) {
      phoneStack = [...phoneStack.filter((x) => x !== running.proc.pid), running.proc.pid];
      return showApp(running.proc.pid);
    }
  }
  if (wins.size >= cssMs("--max-processes", 64)) {
    toast2("429 Too Many Requests: --max-processes reached. Edit /etc/kernel.css if you disagree.", "wors-toast-error");
    return;
  }
  sdk_default.launch(a.path, extra).catch((e) => toast2(`${e.status || ""} ${e.message}`, "wors-toast-error"));
}
async function trashWithUndo(p) {
  const name = p.split("/").pop();
  const inTrash = await sdk_default.trash(p);
  toast2(`Moved "${name}" to the Trash.`, "", "", { actions: [{ label: "Undo", action: async () => {
    await sdk_default.restoreFromTrash(inTrash);
  } }] });
}
async function uninstall2(a) {
  if (a.system) return;
  if (!await sdk_default.confirm(`Uninstall ${a.name}? Its files in /apps go too. Your documents stay.`, { title: "Uninstall", ok: "Uninstall", danger: true })) return;
  try {
    await fs.rm(a.path);
    if (a.entry && a.entry.startsWith("fs:/apps/")) await fs.rm("/apps/" + a.entry.slice(9).split("/")[0], { recursive: true }).catch(() => {
    });
    toast2(`${a.name} uninstalled. ${a.bundled ? "2.4 GB freed. (Not really.)" : ""}`);
  } catch (e) {
    toast2(e.message, "wors-toast-error");
  }
}
async function setWallpaper(p) {
  let css = await fs.read("/etc/user.css").catch(() => "");
  css = css.replace(/\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/, "");
  css += `/* wors:wallpaper */
:root { --wors-bg: url("${fs.url(p)}") center / cover no-repeat, #111; }
/* /wors:wallpaper */
`;
  await fs.write("/etc/user.css", css);
  toast2("Wallpaper set. It's a line in /etc/user.css.");
}
function closeCtx() {
  if (ctxEl) {
    ctxEl.remove();
    ctxEl = null;
  }
}
function contextMenu(x, y, items, { above = false, alignRight = false } = {}) {
  closeCtx();
  if (!above) closeMenu();
  const m = h("div", { class: "wors-context", role: "menu" });
  for (const it of items) {
    if (it === "-") {
      m.append(h("div", { class: "wors-menu-sep", role: "separator" }));
      continue;
    }
    if (!it || it.hidden) continue;
    const b = h(
      "button",
      { class: "wors-menu-item" + (it.danger ? " wors-menu-danger" : ""), type: "button", role: "menuitem", disabled: !!it.disabled },
      h("span", { class: "wors-menu-icon", "aria-hidden": "true" }, it.icon || ""),
      h("span", { class: "wors-menu-label" }, it.label),
      it.hint ? h("span", { class: "wors-menu-hint" }, it.hint) : null
    );
    b.addEventListener("click", () => {
      closeCtx();
      Promise.resolve(it.action()).catch((e) => toast2(e.message, "wors-toast-error"));
    });
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  const left = alignRight ? x - r.width : x;
  const top = above ? y - r.height : y;
  m.style.left = Math.max(6, Math.min(left, innerWidth - r.width - 6)) + "px";
  m.style.top = Math.max(6, Math.min(top, innerHeight - r.height - 6)) + "px";
  ctxEl = m;
  const first = m.querySelector(".wors-menu-item:not(:disabled)");
  if (first) first.focus({ preventScroll: true });
}
function desktopMenu(x, y) {
  contextMenu(x, y, [
    { label: "Open Terminal", icon: "\u{1F5A5}\uFE0F", action: () => sdk_default.run("terminal", { cwd: DESKTOP_DIR }) },
    { label: "Open Files", icon: "\u{1F4C1}", action: () => sdk_default.run("files", { path: DESKTOP_DIR }) },
    "-",
    { label: "New folder", icon: "\u{1F4C1}", action: async () => {
      const n = await sdk_default.ask("Folder name:", "New folder");
      if (n) await fs.mkdir(`${DESKTOP_DIR}/${n}`, { parents: true });
    } },
    { label: "New text file", icon: "\u{1F4DD}", action: async () => {
      const n = await sdk_default.ask("File name:", "note.txt");
      if (n) {
        await fs.write(`${DESKTOP_DIR}/${n}`, "", { parents: true });
        sdk_default.run("notepad", { path: `${DESKTOP_DIR}/${n}` });
      }
    } },
    "-",
    { label: "Get more apps", icon: "\u{1F6CD}\uFE0F", action: () => sdk_default.run("store") },
    { label: "Change wallpaper\u2026", icon: "\u{1F5BC}\uFE0F", action: () => sdk_default.run("settings", { tab: "appearance" }) },
    { label: "Edit /etc/user.css", icon: "\u{1F3A8}", action: () => sdk_default.run("notepad", { path: "/etc/user.css" }) },
    { label: "Settings", icon: "\u2699\uFE0F", action: () => sdk_default.run("settings") }
  ]);
}
function taskbarMenu(x, y) {
  contextMenu(x, y, [
    { label: "Task Manager", icon: "\u{1F4CA}", action: () => sdk_default.run("taskmgr") },
    { label: "Notifications and quick settings", icon: "\u{1F514}", hint: "Alt+N", action: openPanel },
    { label: "Keyboard shortcuts", icon: "\u2328\uFE0F", hint: "Alt+/", action: showShortcuts },
    "-",
    { label: "Show desktop", icon: "\u{1F5A5}\uFE0F", action: () => {
      for (const pid2 of wins.keys()) minimize(pid2);
    } },
    { label: "Close all windows", icon: "\u2716\uFE0F", action: () => {
      for (const pid2 of [...wins.keys()]) closeWin(pid2);
    } }
  ]);
}
var fileIndex = null;
var fileIndexAt = 0;
async function getFileIndex() {
  if (fileIndex && Date.now() - fileIndexAt < 15e3) return fileIndex;
  fileIndex = await sdk_default.walk("/home/user", { maxDepth: 6, includeDirs: true, skipHidden: true });
  fileIndexAt = Date.now();
  return fileIndex;
}
function closeMenu() {
  if (!menuEl || menuEl.hidden) return;
  menuEl.hidden = true;
  if (startBtnEl) startBtnEl.setAttribute("aria-expanded", "false");
}
var SETTINGS_PAGES = [
  ["Appearance", "appearance", "\u{1F3A8}", "theme dark light mode accent colour color wallpaper background presets user.css"],
  ["Accessibility", "accessibility", "\u267F", "text size font scale zoom bigger high contrast reduced motion animation screen reader"],
  ["Date & time", "datetime", "\u{1F552}", "clock 24-hour 12-hour seconds date format time"],
  ["Sound & notifications", "sound", "\u{1F514}", "volume sounds mute audio do not disturb dnd notifications"],
  ["Default apps", "defaults", "\u21AA\uFE0F", "open with default apps file types associations"],
  ["Kernel", "kernel", "\u{1F9E0}", "kernel.css phone mode bundled shared processes"],
  ["Storage", "storage", "\u{1F4BE}", "disk space backup restore factory reset"],
  ["Updates", "updates", "\u2B06\uFE0F", "update upgrade version release"],
  ["About this system", "about", "\u2139\uFE0F", "about version system information hardware browser"]
];
function systemActions() {
  return [
    ["Lock", "\u{1F512}", () => lock2(), "lock screen away"],
    ["Sleep", "\u{1F319}", sleepNow, "sleep suspend standby"],
    ["Restart", "\u{1F504}", reboot, "restart reboot"],
    ["Shut down", "\u23FB", shutdown, "shut down shutdown power off turn off"],
    ["Sign out", "\u{1F6AA}", signOut, "sign out log out logout log off"],
    ["Keyboard shortcuts", "\u2328\uFE0F", showShortcuts, "keyboard shortcuts hotkeys keys help"],
    [isDark() ? "Switch to light mode" : "Switch to dark mode", "\u{1F313}", toggleDark, "dark mode light mode theme night"],
    [pref("do-not-disturb", "off") === "on" ? "Turn off Do not disturb" : "Turn on Do not disturb", "\u{1F515}", toggleDnd, "do not disturb dnd quiet focus notifications"],
    ["Notifications and quick settings", "\u{1F514}", openPanel, "notifications quick settings volume brightness wifi battery calendar"]
  ];
}
var matches = (q, text) => q.split(/\s+/).every((w) => text.includes(w));
function toggleMenu() {
  if (!menuEl.hidden) return closeMenu();
  closeCtx();
  closePanel();
  const item = (label, icon, fn, cls = "", sub = "") => {
    const b = h(
      "button",
      { class: `wors-menu-item ${cls}`, type: "button" },
      h("span", { class: "wors-menu-icon", "aria-hidden": "true" }, icon),
      h("span", { class: "wors-menu-label" }, label, sub ? h("small", { class: "wors-menu-sub" }, sub) : null)
    );
    b.addEventListener("click", () => {
      closeMenu();
      Promise.resolve(fn()).catch((e) => toast2(e.message, "wors-toast-error"));
    });
    return b;
  };
  const search2 = h("input", { class: "wors-menu-search", type: "search", placeholder: "Search apps, files, settings, the web\u2026", "aria-label": "Search", spellcheck: "false", autocomplete: "off" });
  const results = h("div", { class: "wors-menu-apps", role: "group", "aria-label": "Apps" });
  const extras = h(
    "div",
    { class: "wors-menu-extras" },
    item("Run\u2026", "\u25B6\uFE0F", async () => {
      const t = await sdk_default.ask("Open a path, an app name, or a URL:", "/home/user");
      if (!t) return;
      const a = apps.find((x) => x.name.toLowerCase() === t.toLowerCase());
      if (a) return launchApp(a);
      return sdk_default.open(t);
    }),
    item("Kernel panic", "\u{1FAD6}", () => req("POST", "sys/panic", { body: { reason: 'User clicked "Kernel panic" in the start menu. On purpose.' } }))
  );
  const account = h(
    "button",
    { class: "wors-menu-account", type: "button", "aria-haspopup": "menu", title: "Account" },
    h("span", { class: "wors-avatar", "aria-hidden": "true" }, "\u{1F464}"),
    h("span", {}, "user")
  );
  account.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = account.getBoundingClientRect();
    contextMenu(r.left, r.top - 4, [
      { label: "Lock", icon: "\u{1F512}", hint: "Alt+L", action: () => {
        closeMenu();
        lock2();
      } },
      { label: "Sign out", icon: "\u{1F6AA}", action: () => {
        closeMenu();
        signOut();
      } },
      "-",
      { label: "Settings", icon: "\u2699\uFE0F", action: () => {
        closeMenu();
        sdk_default.run("settings");
      } },
      { label: "Keyboard shortcuts", icon: "\u2328\uFE0F", hint: "Alt+/", action: () => {
        closeMenu();
        showShortcuts();
      } },
      { label: "About this system", icon: "\u2139\uFE0F", action: () => {
        closeMenu();
        sdk_default.run("settings", { tab: "about" });
      } }
    ], { above: true });
  });
  const settingsBtn = h("button", { class: "wors-menu-round", type: "button", "aria-label": "Settings", title: "Settings" }, "\u2699\uFE0F");
  settingsBtn.addEventListener("click", () => {
    closeMenu();
    sdk_default.run("settings");
  });
  const power = h("button", { class: "wors-menu-round wors-menu-power-btn", type: "button", "aria-label": "Power", "aria-haspopup": "menu", title: "Power" }, "\u23FB");
  power.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = power.getBoundingClientRect();
    powerMenu(r.right, r.top - 4);
  });
  const footer = h("div", { class: "wors-menu-footer" }, account, h("span", { class: "wors-grow" }), settingsBtn, power);
  const renderApps = () => results.replaceChildren(...apps.map((a) => item(a.name, appGlyph(a.name, a.icon || "\u{1F5D4}"), () => launchApp(a))));
  const doSearch = debounce(async () => {
    const raw = search2.value.trim();
    const q = raw.toLowerCase();
    if (!q) return renderApps();
    const hits = [];
    const named = apps.filter((a) => matches(q, a.name.toLowerCase()));
    named.sort((a, b) => b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q) || a.name.localeCompare(b.name));
    for (const a of named) hits.push(item(a.name, appGlyph(a.name, a.icon || "\u{1F5D4}"), () => launchApp(a), "", "App"));
    for (const [label, tab, icon, words] of SETTINGS_PAGES) {
      if (matches(q, `${label} ${words} settings`.toLowerCase())) hits.push(item(label, icon, () => sdk_default.run("settings", { tab }), "", "Settings"));
    }
    for (const [label, icon, fn, words] of systemActions()) {
      if (matches(q, `${label} ${words}`.toLowerCase())) hits.push(item(label, icon, fn, "", "System"));
    }
    const idx = await getFileIndex().catch(() => []);
    for (const f of idx.filter((x) => matches(q, x.path.split("/").pop().toLowerCase())).slice(0, 8)) {
      hits.push(item(f.path.split("/").pop(), f.type === "dir" ? "\u{1F4C1}" : "\u{1F4C4}", () => sdk_default.open(f.path), "", f.path));
    }
    hits.push(item(`Search the web for "${raw}"`, "\u{1F50E}", () => sdk_default.run("browser", { url: raw })));
    hits.push(item(`Run "${raw}" in Terminal`, "\u{1F5A5}\uFE0F", () => sdk_default.run("terminal", { run: raw })));
    if (search2.value.trim() !== raw) return;
    hits[0].classList.add("wors-menu-first");
    results.replaceChildren(...hits);
  }, 120);
  search2.addEventListener("input", doSearch);
  search2.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = results.querySelector(".wors-menu-item");
      if (first) first.click();
    }
  });
  menuEl.replaceChildren(
    h("div", { class: "wors-menu-header" }, h("span", { class: "wors-menu-title" }, "Start"), h("span", { class: "wors-menu-version" }, `WOrS ${VERSION}${HOST ? ` \xB7 ${hostLabel()}` : ""}`)),
    search2,
    results,
    h("div", { class: "wors-menu-sep" }),
    extras,
    h("div", { class: "wors-menu-sep" }),
    footer
  );
  renderApps();
  menuEl.hidden = false;
  if (startBtnEl) startBtnEl.setAttribute("aria-expanded", "true");
  search2.focus();
  getFileIndex().catch(() => {
  });
}
function moveFocus(e) {
  if (e.target.matches && e.target.matches("input[type=range], select, textarea")) return;
  const root = e.target.closest(".wors-menu, .wors-context");
  if (!root) return;
  const items = [...root.querySelectorAll(".wors-menu-search, .wors-menu-item:not(:disabled), .wors-menu-account, .wors-menu-round")].filter((x) => x.offsetParent !== null);
  if (!items.length) return;
  e.preventDefault();
  const i2 = items.indexOf(document.activeElement);
  const next = e.key === "ArrowDown" ? (i2 + 1) % items.length : i2 <= 0 ? items.length - 1 : i2 - 1;
  items[next].focus();
}
function powerMenu(x, y) {
  contextMenu(x, y, [
    { label: "Lock", icon: "\u{1F512}", hint: "Alt+L", action: () => {
      closeMenu();
      lock2();
    } },
    { label: "Sleep", icon: "\u{1F319}", action: () => {
      closeMenu();
      sleepNow();
    } },
    { label: "Sign out", icon: "\u{1F6AA}", action: () => {
      closeMenu();
      signOut();
    } },
    "-",
    { label: "Restart", icon: "\u{1F504}", action: () => {
      closeMenu();
      reboot();
    } },
    { label: "Shut down", icon: "\u23FB", danger: true, action: () => {
      closeMenu();
      shutdown();
    } }
  ], { above: true, alignRight: true });
}
async function reboot() {
  shuttingDown = true;
  await saveSessionNow();
  if (HOST) {
    hostPower("reboot");
    return;
  }
  sessionStorage.setItem("wors-fastboot", "1");
  location.reload();
}
function signOut() {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem("wors-locked");
  reboot();
}
async function hostPower(action) {
  try {
    await fetch(base + `_host/${action}`, { method: "POST", headers: { "X-WOrS-Host": "1" } });
  } catch {
  }
}
async function shutdown() {
  shuttingDown = true;
  sessionStorage.removeItem("wors-locked");
  await saveSessionNow();
  await Promise.all([...wins.keys()].map((pid2) => proc.kill(pid2).catch(() => {
  })));
  document.body.replaceChildren(h(
    "div",
    { class: "wors-shutdown" },
    h("div", { class: "wors-shutdown-text" }, HOST ? "Shutting down\u2026" : "It is now safe to close your tab."),
    HOST ? null : h("button", { class: "wors-shutdown-button", type: "button", onclick: () => location.reload() }, "Turn on")
  ));
  if (HOST) {
    await sleep(800);
    hostPower("poweroff");
  }
}
var locked = false;
var lockEl = null;
var lockTimer = null;
var inerted = [];
function lock2(silent = false) {
  if (locked || KIOSK || !trayEl) return;
  locked = true;
  sessionStorage.setItem("wors-locked", "1");
  if (!sessionStorage.getItem("wors-locked-at")) sessionStorage.setItem("wors-locked-at", String(Date.now()));
  closeMenu();
  closeCtx();
  closePanel();
  closeRecents();
  closeSwitcher(false);
  closeOverlay();
  inerted = [...document.body.children].filter((x) => !x.inert && x !== dimEl);
  inerted.forEach((x) => {
    x.inert = true;
  });
  const time = h("div", { class: "wors-lock-time" });
  const date = h("div", { class: "wors-lock-date" });
  const since = +sessionStorage.getItem("wors-locked-at") || Date.now();
  const waiting = h("div", { class: "wors-lock-hint" });
  const update2 = () => {
    const d = /* @__PURE__ */ new Date();
    time.textContent = formatTime(d, { hour12: pref("clock-format", "24h") === "12h" });
    date.textContent = formatDate(d, { long: true });
    const n = notes.filter((x) => x.at >= since).length;
    waiting.textContent = n ? `${n} new notification${n > 1 ? "s" : ""}` : "";
  };
  update2();
  lockTimer = setInterval(update2, 1e3);
  const unlockBtn = h("button", { class: "wors-lock-unlock", type: "button" }, "Unlock");
  unlockBtn.addEventListener("click", unlock2);
  lockEl = h(
    "div",
    { class: "wors-lock", role: "dialog", "aria-modal": "true", "aria-label": "Locked" },
    h("div", { class: "wors-lock-clock" }, time, date),
    h(
      "div",
      { class: "wors-lock-user" },
      h("div", { class: "wors-lock-avatar", "aria-hidden": "true" }, "\u{1F464}"),
      h("div", { class: "wors-lock-name" }, "user"),
      unlockBtn,
      h("div", { class: "wors-lock-hint" }, phone ? "Swipe up or tap Unlock" : "Press Enter or click Unlock"),
      waiting
    )
  );
  let sy = null;
  lockEl.addEventListener("pointerdown", (e) => {
    sy = e.clientY;
  });
  lockEl.addEventListener("pointerup", (e) => {
    if (sy !== null && e.clientY - sy < -60) unlock2();
    sy = null;
  });
  document.body.append(lockEl);
  if (dimEl) document.body.append(dimEl);
  unlockBtn.focus();
  if (!silent) playSound("lock");
}
function unlock2() {
  if (!locked) return;
  locked = false;
  sessionStorage.removeItem("wors-locked");
  sessionStorage.removeItem("wors-locked-at");
  clearInterval(lockTimer);
  inerted.forEach((x) => {
    x.inert = false;
  });
  inerted = [];
  const el = lockEl;
  lockEl = null;
  el.classList.add("wors-lock-out");
  setTimeout(() => el.remove(), 260);
  playSound("unlock");
}
function sleepNow() {
  if (KIOSK) return;
  lock2(true);
  const z = h("div", { class: "wors-sleep", role: "dialog", "aria-modal": "true", "aria-label": "Asleep. Press a key to wake." });
  document.body.append(z);
  let armed = false;
  setTimeout(() => {
    armed = true;
  }, 600);
  const wake = (e) => {
    if (!armed) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    document.removeEventListener("keydown", wake, true);
    document.removeEventListener("pointerdown", wake, true);
    z.classList.add("wors-sleep-out");
    setTimeout(() => z.remove(), 300);
    if (lockEl) lockEl.querySelector(".wors-lock-unlock").focus();
  };
  document.addEventListener("keydown", wake, true);
  document.addEventListener("pointerdown", wake, true);
}
var overlayEl = null;
function closeOverlay() {
  if (overlayEl) {
    overlayEl.remove();
    overlayEl = null;
  }
}
function overlay(cls, label, ...content) {
  closeOverlay();
  closeMenu();
  closeCtx();
  closePanel();
  const close = h("button", { class: "wors-overlay-close", type: "button", "aria-label": "Close" }, "\xD7");
  close.addEventListener("click", closeOverlay);
  const card = h("div", { class: `wors-overlay-card ${cls}`, role: "dialog", "aria-modal": "true", "aria-label": label }, close, ...content);
  overlayEl = h("div", { class: "wors-overlay" }, card);
  overlayEl.addEventListener("pointerdown", (e) => {
    if (e.target === overlayEl) closeOverlay();
  });
  document.body.append(overlayEl);
  return { card, close };
}
var keyCaps = (keys) => keys.split(" / ").map((alt, i2) => [i2 ? " / " : null, alt.split(/\+(?=.)/).map((k, j) => [j ? "+" : null, h("kbd", {}, k)])]);
function showShortcuts() {
  const { close } = overlay(
    "wors-shortcuts",
    "Keyboard shortcuts",
    h("h2", { class: "wors-overlay-title" }, "Keyboard shortcuts"),
    h("div", { class: "wors-shortcuts-cols" }, SHORTCUTS.map(([group, rows]) => h(
      "section",
      { class: "wors-shortcuts-group" },
      h("h3", {}, group),
      h("dl", {}, rows.map(([keys, what]) => [h("dt", {}, /^[A-Z][a-z-]+ /.test(keys) && !keys.includes("+") ? keys : keyCaps(keys)), h("dd", {}, what)]))
    ))),
    h("p", { class: "wors-overlay-note" }, "Alt+Tab belongs to your real operating system, so WOrS switches windows with Alt+` instead.")
  );
  close.focus();
}
var switcher = null;
function zOrder() {
  return [...wins.values()].sort((a, b) => (+b.el.style.zIndex || 0) - (+a.el.style.zIndex || 0));
}
function cycleWindows(dir) {
  if (phone) {
    if (recentsEl.hidden) openRecents();
    else closeRecents();
    return;
  }
  if (!switcher) {
    const order = zOrder();
    if (!order.length) return;
    if (order.length === 1) {
      pickWindow(order[0]);
      return;
    }
    closeMenu();
    closeCtx();
    closePanel();
    const el = h("div", { class: "wors-switcher", role: "listbox", "aria-label": "Switch windows", tabindex: "-1" });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        closeSwitcher(true);
      }
    });
    switcher = { el, order, i: 0 };
    document.body.append(el);
    el.focus();
  }
  const n = switcher.order.length;
  switcher.i = (switcher.i + dir + n) % n;
  renderSwitcher();
}
function renderSwitcher() {
  const { el, order, i: i2 } = switcher;
  el.replaceChildren(h("div", { class: "wors-switcher-list" }, order.map((w, k) => {
    const b = h(
      "div",
      { class: "wors-switcher-item" + (k === i2 ? " wors-switcher-current" : "") + (w.minimized ? " wors-switcher-min" : ""), role: "option", "aria-selected": String(k === i2), "data-pid": w.proc.pid },
      h("span", { class: "wors-switcher-glyph", "aria-hidden": "true" }, w.proc.icon || "\u{1F5D4}"),
      h("span", { class: "wors-switcher-title" }, w.proc.title || w.proc.name)
    );
    b.addEventListener("click", () => {
      switcher.i = k;
      closeSwitcher(true);
    });
    return b;
  })));
}
function closeSwitcher(commit) {
  if (!switcher) return;
  const w = switcher.order[switcher.i];
  switcher.el.remove();
  switcher = null;
  if (commit && w && wins.has(w.proc.pid)) pickWindow(w);
}
function pickWindow(w) {
  restore(w.proc.pid);
  focusWin(w.proc.pid);
  try {
    w.frame.focus();
  } catch {
  }
}
function altUp() {
  if (switcher) closeSwitcher(true);
}
var themeMode = "dark";
async function loadThemeState() {
  themeMode = readTheme(await fs.read(await sdk_default.themes.lookFile()).catch(() => "")).mode;
  if (panelEl && !panelEl.hidden) renderPanel();
}
var isDark = () => themeMode === "auto" ? !matchMedia("(prefers-color-scheme: light)").matches : themeMode !== "light";
async function toggleDark() {
  themeMode = isDark() ? "light" : "dark";
  const file = await sdk_default.themes.lookFile();
  const css = await fs.read(file).catch(() => "");
  const next = setTheme(css, { mode: themeMode, accent: readTheme(css).accent });
  if (next !== css) await fs.write(file, next);
  if (panelEl && !panelEl.hidden) renderPanel();
}
async function toggleDnd() {
  const on2 = pref("do-not-disturb", "off") !== "on";
  await setPref("do-not-disturb", on2 ? "on" : "off", "Do not disturb: notifications wait in the notification center. on | off");
  if (panelEl && !panelEl.hidden) renderPanel();
  else toast2(on2 ? "Do not disturb is on. Notifications wait quietly in the notification center." : "Do not disturb is off.");
}
async function toggleSounds() {
  const on2 = pref("system-sounds", "on") === "off";
  await setPref("system-sounds", on2 ? "on" : "off", "System sounds: on | off");
  volumeIcon();
  if (on2) playSound("tap");
  if (panelEl && !panelEl.hidden) renderPanel();
}
function togglePanel() {
  if (panelEl.hidden) openPanel();
  else closePanel();
}
var panelMonth = null;
function openPanel() {
  if (locked) return;
  closeMenu();
  closeCtx();
  closeRecents();
  closeSwitcher(false);
  panelMonth = null;
  unread = 0;
  updateBadge();
  panelEl.hidden = false;
  renderPanel();
  const first = panelEl.querySelector(".wors-qs-tile:not(.wors-qs-static)");
  if (first) first.focus({ preventScroll: true });
}
function closePanel() {
  if (panelEl && !panelEl.hidden) panelEl.hidden = true;
}
var saveVolume = debounce((v) => setPref("volume", String(v), "System sound volume, 0-100").catch(() => {
}), 400);
function renderPanel() {
  const tile = (icon, label, sub, on2, fn) => {
    const b = h(
      "button",
      { class: "wors-qs-tile" + (on2 ? " wors-qs-on" : ""), type: "button", "aria-pressed": on2 === null ? null : String(!!on2) },
      h("span", { class: "wors-qs-icon", "aria-hidden": "true" }, icon),
      h("span", { class: "wors-qs-label" }, label),
      sub ? h("span", { class: "wors-qs-sub" }, sub) : null
    );
    b.addEventListener("click", () => Promise.resolve(fn()).catch((e) => toast2(e.message, "wors-toast-error")));
    return b;
  };
  const online = navigator.onLine;
  const dnd = pref("do-not-disturb", "off") === "on";
  const sounds = pref("system-sounds", "on") !== "off";
  const hs = hostNetStatus;
  const net = hs ? tile(
    networkGlyph(hs),
    hs.state === "wired" ? "Wired" : hs.state === "wifi" ? hs.wifi.ssid || "Wi-Fi" : "Offline",
    hs.state === "offline" ? hs.wifi ? "Pick a network" : "No Wi-Fi" : hs.internet ? "Connected" : "No internet",
    hs.state !== "offline",
    () => {
      closePanel();
      sdk_default.run("settings", { tab: "network" });
    }
  ) : h(
    "div",
    { class: "wors-qs-tile wors-qs-static" + (online ? " wors-qs-on" : ""), role: "status", "aria-label": online ? "Network: online" : "Network: offline" },
    h("span", { class: "wors-qs-icon", "aria-hidden": "true" }, online ? "\u{1F4F6}" : "\u{1F6AB}"),
    h("span", { class: "wors-qs-label" }, online ? "Online" : "Offline"),
    h("span", { class: "wors-qs-sub" }, online ? "Connected" : "No internet")
  );
  if (hs) net.title = describeNetwork(hs);
  const tiles = h(
    "div",
    { class: "wors-qs-tiles" },
    net,
    tile(isDark() ? "\u{1F319}" : "\u2600\uFE0F", "Dark mode", themeMode === "auto" ? "Automatic" : isDark() ? "On" : "Off", isDark(), toggleDark),
    tile("\u{1F515}", "Do not disturb", dnd ? "On" : "Off", dnd, toggleDnd),
    tile(sounds ? "\u{1F50A}" : "\u{1F507}", "Sounds", sounds ? "On" : "Muted", sounds, toggleSounds),
    tile("\u{1F512}", "Lock", "Alt+L", null, () => {
      closePanel();
      lock2();
    }),
    tile("\u2699\uFE0F", "Settings", "All settings", null, () => {
      closePanel();
      sdk_default.run("settings");
    })
  );
  const slider = (icon, label, min, value, oninput, onchange) => {
    const r = h("input", { class: "wors-qs-range", type: "range", min: String(min), max: "100", step: "1", value: String(value), "aria-label": label });
    r.addEventListener("input", () => oninput(+r.value));
    if (onchange) r.addEventListener("change", () => onchange(+r.value));
    return h("label", { class: "wors-qs-slider", title: label }, h("span", { class: "wors-qs-slider-icon", "aria-hidden": "true" }, icon), r);
  };
  const sliders = h(
    "div",
    { class: "wors-qs-sliders" },
    slider(
      "\u{1F50A}",
      "Volume",
      0,
      parseFloat(pref("volume", "60")) || 0,
      (v) => {
        prefOverride.volume = String(v);
        volumeIcon();
        saveVolume(v);
      },
      () => playSound("tap")
    ),
    slider(
      "\u2600\uFE0F",
      "Brightness",
      20,
      brightness(),
      (v) => {
        localStorage.setItem("wors-brightness", String(v));
        applyBrightness();
      }
    )
  );
  let batt = null;
  if (battery) {
    const pct = Math.round(battery.level * 100);
    batt = h("div", { class: "wors-qs-battery" }, `${battery.charging ? "\u26A1" : "\u{1F50B}"} Battery ${pct}%${battery.charging ? ", charging" : ""}`);
  }
  const head = h("div", { class: "wors-notes-head" }, h("span", { class: "wors-notes-title" }, "Notifications"));
  if (notes.length) {
    const clear = h("button", { class: "wors-link-btn", type: "button" }, "Clear all");
    clear.addEventListener("click", () => {
      notes = [];
      saveNotes();
      renderPanel();
    });
    head.append(clear);
  }
  const list = notes.length ? h("div", { class: "wors-notes", role: "list" }, notes.map((n) => {
    const x = h("button", { class: "wors-note-close", type: "button", "aria-label": `Dismiss ${n.title}`, title: "Dismiss" }, "\xD7");
    x.addEventListener("click", () => {
      notes = notes.filter((m) => m.id !== n.id);
      saveNotes();
      renderPanel();
    });
    return h(
      "div",
      { class: "wors-note", role: "listitem" },
      h("span", { class: "wors-note-icon", "aria-hidden": "true" }, n.icon || "\u{1F514}"),
      h(
        "div",
        { class: "wors-note-main" },
        h("div", { class: "wors-note-top" }, h("span", { class: "wors-note-title" }, n.title), h("span", { class: "wors-note-time" }, ago(n.at))),
        n.body ? h("div", { class: "wors-note-body" }, n.body) : null
      ),
      x
    );
  })) : h(
    "div",
    { class: "wors-empty" },
    h("div", { class: "wors-empty-icon", "aria-hidden": "true" }, dnd ? "\u{1F515}" : "\u{1F514}"),
    h("div", { class: "wors-empty-title" }, "No notifications"),
    h("div", { class: "wors-empty-text" }, dnd ? "Do not disturb is on. Anything new waits here." : "When an app has something to tell you, it shows up here.")
  );
  panelEl.replaceChildren(tiles, sliders, batt || "", h("div", { class: "wors-panel-sep" }), calendar(), h("div", { class: "wors-panel-sep" }), head, list);
}
function calendar() {
  const now = /* @__PURE__ */ new Date();
  const m = panelMonth || { y: now.getFullYear(), m: now.getMonth() };
  const start = (new Date(m.y, m.m, 1).getDay() + 6) % 7;
  const days = new Date(m.y, m.m + 1, 0).getDate();
  const go = (d) => {
    const t = new Date(m.y, m.m + d, 1);
    panelMonth = { y: t.getFullYear(), m: t.getMonth() };
    renderPanel();
  };
  const prev = h("button", { class: "wors-cal-nav", type: "button", "aria-label": "Previous month" }, "\u2039");
  const next = h("button", { class: "wors-cal-nav", type: "button", "aria-label": "Next month" }, "\u203A");
  prev.addEventListener("click", () => go(-1));
  next.addEventListener("click", () => go(1));
  const title = h("button", { class: "wors-cal-title", type: "button", title: "Open Calendar" }, `${MONTHS[m.m]} ${m.y}`);
  title.addEventListener("click", () => {
    closePanel();
    sdk_default.run("calendar");
  });
  const cells = [];
  for (const d of ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]) cells.push(h("span", { class: "wors-cal-dow", "aria-hidden": "true" }, d));
  for (let i2 = 0; i2 < start; i2++) cells.push(h("span", {}));
  for (let d = 1; d <= days; d++) {
    const today = d === now.getDate() && m.m === now.getMonth() && m.y === now.getFullYear();
    cells.push(h("span", { class: "wors-cal-day" + (today ? " wors-cal-today" : ""), "aria-current": today ? "date" : null }, String(d)));
  }
  return h(
    "div",
    { class: "wors-cal" },
    h("div", { class: "wors-cal-head" }, h("div", { class: "wors-cal-date" }, formatDate(now, { long: true }))),
    h("div", { class: "wors-cal-month" }, prev, title, next),
    h("div", { class: "wors-cal-grid" }, cells)
  );
}
function firstRunSetup() {
  return new Promise((resolve) => {
    let mode = "dark", accent = "", scale = 1, sounds = true;
    const apply = () => editUserCss((css) => setA11y(setTheme(css, { mode, accent }), { ...readA11y(css), scale }));
    const preview = debounce(() => apply().catch(() => {
    }), 150);
    const looks = h("div", { class: "wors-setup-choices", role: "group", "aria-label": "Appearance" });
    for (const [value, label, icon] of [["dark", "Dark", "\u{1F319}"], ["light", "Light", "\u2600\uFE0F"], ["auto", "Automatic", "\u{1F313}"]]) {
      const b = h("button", { class: "wors-setup-choice", type: "button", "aria-pressed": String(value === mode) }, h("span", { class: "wors-setup-choice-icon", "aria-hidden": "true" }, icon), label);
      b.addEventListener("click", () => {
        looks.querySelectorAll("[aria-pressed]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        mode = value;
        preview();
      });
      looks.append(b);
    }
    const swatches = h("div", { class: "wors-setup-swatches", role: "group", "aria-label": "Accent colour" });
    ACCENTS.forEach(([name, color], i2) => {
      const s = h("button", { class: "wors-swatch", type: "button", "aria-label": name, title: name, "aria-pressed": String(i2 === 0) });
      s.style.background = color;
      s.addEventListener("click", () => {
        swatches.querySelectorAll(".wors-swatch").forEach((x) => x.setAttribute("aria-pressed", String(x === s)));
        accent = i2 === 0 ? "" : color;
        preview();
      });
      swatches.append(s);
    });
    const size = h("select", { class: "wors-setup-select", "aria-label": "Text size" }, TEXT_SIZES.map(([v, l]) => h("option", { value: String(v), selected: v === 1 }, l)));
    size.addEventListener("change", () => {
      scale = +size.value;
      preview();
    });
    const snd = h("input", { type: "checkbox", checked: true });
    snd.addEventListener("change", () => {
      sounds = snd.checked;
    });
    const skip = h("button", { class: "wors-btn", type: "button" }, "Skip");
    const go = h("button", { class: "wors-btn wors-btn-primary", type: "button" }, "Get started");
    const card = h(
      "div",
      { class: "wors-setup", role: "dialog", "aria-modal": "true", "aria-labelledby": "wors-setup-title" },
      h("div", { class: "wors-setup-logo", "aria-hidden": "true" }, "W"),
      h("h2", { id: "wors-setup-title", class: "wors-setup-title" }, "Welcome to WOrS"),
      h("p", { class: "wors-setup-sub" }, "A few choices to make it yours. Settings can change any of them later."),
      h("div", { class: "wors-setup-label" }, "Appearance"),
      looks,
      h("div", { class: "wors-setup-label" }, "Accent colour"),
      swatches,
      h(
        "div",
        { class: "wors-setup-row" },
        h("label", { class: "wors-setup-field" }, h("span", { class: "wors-setup-label" }, "Text size"), size),
        h("label", { class: "wors-setup-check" }, snd, h("span", {}, "Play system sounds"))
      ),
      h("div", { class: "wors-setup-buttons" }, skip, go)
    );
    const wrap2 = h("div", { class: "wors-overlay wors-setup-overlay" }, card);
    const finish = async (keep) => {
      wrap2.classList.add("wors-overlay-out");
      localStorage.setItem("wors-setup-done", "1");
      if (!keep) {
        mode = "dark";
        accent = "";
        scale = 1;
      }
      try {
        await apply();
        if (keep && !sounds) await setPref("system-sounds", "off", "System sounds: on | off");
      } catch {
      }
      themeMode = mode;
      setTimeout(() => wrap2.remove(), 220);
      if (keep && sounds) playSound("startup");
      resolve();
    };
    skip.addEventListener("click", () => finish(false));
    go.addEventListener("click", () => finish(true));
    document.body.append(wrap2);
    go.focus();
  });
}
var PHONE_QUERY = "(pointer: coarse) and (max-width: 700px), (pointer: coarse) and (max-height: 500px)";
var phone = false;
var phoneMq = null;
var phoneStack = [];
var statusTitleEl;
var statusLeftEl;
var statusRightEl;
var recentsEl;
var homeClockEl;
var homeDateEl;
var phoneTime = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
var phoneDate = (d) => `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getDay()]}, ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][d.getMonth()]} ${d.getDate()}`;
function phoneWanted() {
  if (KIOSK) return false;
  const p = (qs2.get("mobile") || "").toLowerCase();
  if (["1", "on", "true", "yes"].includes(p)) return true;
  if (["0", "off", "false", "no"].includes(p)) return false;
  const v = kernelVar("--phone-mode", "auto").toLowerCase();
  if (v === "on") return true;
  if (v === "off") return false;
  return !!(phoneMq && phoneMq.matches);
}
function watchPhoneMode() {
  try {
    phoneMq = matchMedia(PHONE_QUERY);
    phoneMq.addEventListener("change", () => applyPhoneMode());
  } catch {
    phoneMq = null;
  }
  applyPhoneMode();
}
function applyPhoneMode() {
  if (!trayEl) return;
  const on2 = phoneWanted();
  if (on2 === phone) return;
  phone = on2;
  closeMenu();
  closeCtx();
  closeRecents();
  closePanel();
  closeSwitcher(false);
  document.body.classList.toggle("wors-phone", on2);
  if (on2) {
    statusLeftEl.append(clockEl);
    statusRightEl.prepend(netEl, battEl);
    const pid2 = focusedPid();
    phoneStack = pid2 ? [pid2] : [];
    if (pid2) restore(pid2);
  } else {
    statusBtnEl.append(netEl, volEl, battEl);
    trayEl.append(statusBtnEl, kernelTrayEl, clockEl, bellEl);
    phoneStack = [];
  }
  phoneState();
}
function phoneHomeHeader() {
  homeClockEl = h("div", { class: "wors-phone-clock", "aria-hidden": "true" }, "--:--");
  homeDateEl = h("div", { class: "wors-phone-date" }, "");
  const search2 = h("button", { class: "wors-phone-search", type: "button", "aria-haspopup": "menu" }, h("span", { "aria-hidden": "true" }, "\u{1F50E}"), "Search apps, files, the web\u2026");
  search2.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  return h("div", { class: "wors-phone-home" }, h("div", {}, homeClockEl, homeDateEl), search2);
}
function phoneChrome() {
  statusLeftEl = h("div", { class: "wors-status-left" });
  statusTitleEl = h("div", { class: "wors-status-title" });
  statusRightEl = h("div", { class: "wors-status-right" });
  phoneBellEl = h("span", { class: "wors-status-dot", hidden: true, title: "New notifications" });
  statusRightEl.append(phoneBellEl);
  const status = h("div", { class: "wors-statusbar", title: "Notifications and quick settings" }, statusLeftEl, statusTitleEl, statusRightEl);
  status.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePanel();
  });
  const nav = (cls, label, fn) => {
    const b = h("button", { class: `wors-nav-btn ${cls}`, type: "button", "aria-label": label, title: label }, h("span", { class: "wors-nav-glyph", "aria-hidden": "true" }));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      fn();
    });
    return b;
  };
  const navbar = h(
    "nav",
    { class: "wors-navbar", "aria-label": "Navigation" },
    nav("wors-nav-back", "Back", phoneBack),
    nav("wors-nav-home", "Home", phoneHome),
    nav("wors-nav-recents", "Recents", () => recentsEl.hidden ? openRecents() : closeRecents())
  );
  recentsEl = h("div", { class: "wors-recents", role: "dialog", "aria-label": "Recent apps", hidden: true });
  return [status, navbar, recentsEl];
}
function phoneState() {
  if (!statusTitleEl) return;
  const pid2 = phone ? focusedPid() : null;
  const w = pid2 && wins.get(pid2);
  document.body.classList.toggle("wors-phone-app-open", !!w);
  statusTitleEl.textContent = w ? w.proc.title || w.proc.name : "";
}
function showApp(pid2) {
  if (!wins.has(pid2)) return;
  closeRecents();
  closeMenu();
  closeCtx();
  restore(pid2);
  focusWin(pid2);
}
function phoneHome() {
  closeRecents();
  closeMenu();
  closeCtx();
  closePanel();
  for (const [, o] of wins) {
    o.el.classList.remove("wors-focused");
    o.task.classList.remove("wors-task-active");
  }
  phoneStack = [];
  phoneState();
}
function phoneBack() {
  if (ctxEl) return closeCtx();
  if (overlayEl) return closeOverlay();
  if (!panelEl.hidden) return closePanel();
  if (!menuEl.hidden) return closeMenu();
  if (!recentsEl.hidden) return closeRecents();
  const pid2 = focusedPid();
  if (!pid2) return;
  phoneStack = phoneStack.filter((x) => x !== pid2);
  phoneBackTo();
}
function phoneBackTo() {
  while (phoneStack.length && !wins.has(phoneStack[phoneStack.length - 1])) phoneStack.pop();
  if (phoneStack.length) showApp(phoneStack[phoneStack.length - 1]);
  else phoneHome();
}
function closeRecents() {
  if (!recentsEl || recentsEl.hidden) return;
  recentsEl.hidden = true;
  recentsEl.replaceChildren();
}
function openRecents() {
  closeMenu();
  closeCtx();
  recentsEl.hidden = false;
  renderRecents();
}
function renderRecents() {
  const current = focusedPid();
  const order = [...wins.values()].sort((a, b) => (+b.el.style.zIndex || 0) - (+a.el.style.zIndex || 0));
  const list = h("div", { class: "wors-recents-list", role: "list" });
  for (const w of order) list.append(recentCard(w, w.proc.pid === current));
  const clear = h("button", { class: "wors-recents-clear", type: "button" }, "Close all");
  clear.addEventListener("click", () => {
    for (const pid2 of [...wins.keys()]) closeWin(pid2);
    phoneHome();
  });
  recentsEl.replaceChildren(
    h(
      "div",
      { class: "wors-recents-head" },
      h("div", { class: "wors-recents-heading" }, "Recent apps"),
      h("div", { class: "wors-recents-hint" }, order.length ? `${order.length} running \xB7 swipe up to close` : "")
    ),
    order.length ? list : h("div", { class: "wors-recents-empty" }, "Nothing is running. This is the most efficient your phone will ever be."),
    order.length ? h("div", { class: "wors-recents-foot" }, clear) : null
  );
  const cur = list.querySelector(".wors-recent-current");
  if (cur) cur.scrollIntoView({ inline: "center", block: "nearest" });
}
function recentCard(w, isCurrent) {
  const pid2 = w.proc.pid;
  const title = w.proc.title || w.proc.name;
  const close = h("button", { class: "wors-recent-close", type: "button", "aria-label": `Close ${title}`, title: `Close (SIGTERM to pid ${pid2})` }, "\xD7");
  const open2 = h(
    "button",
    { class: "wors-recent-open", type: "button", "aria-label": `Open ${title}` },
    h("span", { class: "wors-recent-glyph", "aria-hidden": "true" }, w.proc.icon || "\u{1F5D4}"),
    h("span", { class: "wors-recent-meta" }, `pid ${pid2}${w.proc.bundled ? " \xB7 bundled WOrS, 2.4 GB" : ""}`)
  );
  const card = h(
    "div",
    { class: "wors-recent" + (isCurrent ? " wors-recent-current" : ""), role: "listitem", "data-pid": pid2 },
    h("div", { class: "wors-recent-bar" }, h("span", { "aria-hidden": "true" }, w.proc.icon || "\u{1F5D4}"), h("span", { class: "wors-recent-title" }, title), close),
    open2
  );
  const dismiss = () => {
    card.classList.add("wors-recent-gone");
    setTimeout(() => closeWin(pid2), 180);
  };
  close.addEventListener("click", (e) => {
    e.stopPropagation();
    dismiss();
  });
  let swiped = 0;
  open2.addEventListener("click", () => {
    if (Date.now() - swiped > 400) {
      phoneStack = [pid2];
      showApp(pid2);
    }
  });
  card.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target === close) return;
    const sx = e.clientX, sy = e.clientY;
    let dragging = false, dy = 0;
    const move = (ev) => {
      dy = Math.min(0, ev.clientY - sy);
      if (!dragging) {
        if (Math.abs(ev.clientY - sy) < 10 || Math.abs(ev.clientY - sy) < Math.abs(ev.clientX - sx)) return;
        dragging = true;
        card.classList.add("wors-recent-dragging");
        try {
          card.setPointerCapture(ev.pointerId);
        } catch {
        }
      }
      card.style.transform = `translateY(${dy}px)`;
      card.style.opacity = String(Math.max(0.2, 1 + dy / 300));
    };
    const up = () => {
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerup", up);
      card.removeEventListener("pointercancel", up);
      if (!dragging) return;
      swiped = Date.now();
      card.classList.remove("wors-recent-dragging");
      if (dy < -90) dismiss();
      else {
        card.style.transform = "";
        card.style.opacity = "";
      }
    };
    card.addEventListener("pointermove", move);
    card.addEventListener("pointerup", up);
    card.addEventListener("pointercancel", up);
  });
  return card;
}
function focusedPid() {
  let best = null;
  for (const [pid2, w] of wins) if (w.el.classList.contains("wors-focused")) best = pid2;
  return best;
}
function summonAssistant() {
  const open2 = [...wins.values()].find((w) => /apps\/assistant\/index\.html/.test(w.proc.entry || ""));
  if (!open2) return sdk_default.run("assistant");
  restore(open2.proc.pid);
  focusWin(open2.proc.pid);
  try {
    open2.frame.focus();
    open2.frame.contentWindow.postMessage({ wors: "assistant-focus" }, "*");
  } catch {
  }
}
function hotkey(name, fromPid) {
  if (locked) return true;
  const pid2 = fromPid || focusedPid();
  switch (name) {
    case "launcher":
      toggleMenu();
      return true;
    case "close":
      if (pid2) closeWin(pid2);
      return true;
    case "minimize":
      if (pid2) minimize(pid2);
      return true;
    case "maximize":
      if (pid2) toggleMax(pid2);
      return true;
    case "snap-left":
      if (pid2) snapTo(pid2, "left");
      return true;
    case "snap-right":
      if (pid2) snapTo(pid2, "right");
      return true;
    case "terminal":
      sdk_default.run("terminal");
      return true;
    case "files":
      sdk_default.run("files");
      return true;
    case "assistant":
      summonAssistant();
      return true;
    case "cycle":
      cycleWindows(1);
      return true;
    case "cycle-back":
      cycleWindows(-1);
      return true;
    case "shortcuts":
      if (overlayEl) closeOverlay();
      else showShortcuts();
      return true;
    case "notifications":
      togglePanel();
      return true;
    case "lock":
      lock2();
      return true;
    default: {
      const m = String(name).match(/^(run|open)\s+(.+)$/);
      if (!m) return false;
      const a = m[1] === "run" && apps.find((x) => x.name.toLowerCase() === m[2].toLowerCase() || slug2(x.name) === slug2(m[2]));
      const go = a ? launchApp(a) : m[1] === "run" ? sdk_default.run(m[2]) : sdk_default.open(m[2]);
      Promise.resolve(go).catch((e) => toast2(`${name}: ${e.message}`, "wors-toast-error"));
      return true;
    }
  }
}
function frameSrc(p) {
  let url2;
  if (/^https?:\/\//i.test(p.entry)) url2 = p.entry;
  else if (p.entry.startsWith("fs:")) url2 = prefix + "fs" + enc(p.entry.slice(3));
  else {
    const u = new URL(p.entry, base);
    u.searchParams.set("m", machine);
    u.searchParams.set("pid", p.pid);
    if (p.args && Object.keys(p.args).length) u.searchParams.set("args", JSON.stringify(p.args));
    url2 = u.href;
  }
  if (p.bundled && kernelVar("--wapp-mode", "bundled") !== "shared") {
    const n = new URL("index.html", base);
    n.searchParams.set("m", "bundle-" + slug2(p.name));
    n.searchParams.set("kiosk", url2);
    n.searchParams.set("title", p.name);
    return n.href;
  }
  return url2;
}
var geomKey = (name) => `wors-geom-${machine}-${slug2(name)}`;
function deskSize() {
  return { w: windowsEl.clientWidth || innerWidth, h: windowsEl.clientHeight || innerHeight - 46 };
}
function clampToScreen(el) {
  if (el.classList.contains("wors-maximized") || el.dataset.snap) return;
  const { w, h: H } = deskSize();
  el.style.width = Math.min(el.offsetWidth, w) + "px";
  el.style.height = Math.min(el.offsetHeight, H) + "px";
  el.style.left = Math.max(-el.offsetWidth + 80, Math.min(el.offsetLeft, w - 80)) + "px";
  el.style.top = Math.max(0, Math.min(el.offsetTop, H - 36)) + "px";
}
function saveGeom(w) {
  const el = w.el;
  if (el.classList.contains("wors-maximized") || el.dataset.snap) return;
  localStorage.setItem(geomKey(w.proc.name), JSON.stringify({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }));
  saveSession();
}
function openWindow(p) {
  if (p.headless) return;
  if (p.pid === 1 || wins.has(p.pid)) return;
  if (wins.size >= cssMs("--max-processes", 64)) {
    proc.kill(p.pid).catch(() => {
    });
    toast2("429 Too Many Requests: --max-processes reached.", "wors-toast-error");
    return;
  }
  const bundled = p.bundled && kernelVar("--wapp-mode", "bundled") !== "shared";
  const titleText = h("span", { class: "wors-title-text" }, p.title || p.name);
  const titleMeta = bundled ? h("span", { class: "wors-title-meta" }, ` (bundled WOrS ${VERSION}, 2.4 GB)`) : null;
  const btn = (cls, label, sym, fn) => {
    const b = h("button", { class: `wors-win-btn ${cls}`, type: "button", "aria-label": label, title: label }, sym);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      fn();
    });
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    return b;
  };
  const titlebar = h(
    "div",
    { class: "wors-titlebar" },
    h("span", { class: "wors-title-icon" }, appGlyph(p.name, p.icon || "\u{1F5D4}")),
    h("span", { class: "wors-title" }, titleText, titleMeta),
    h(
      "div",
      { class: "wors-win-controls" },
      btn("wors-win-min", "Minimize (Alt+\u2193)", "\u2013", () => minimize(p.pid)),
      btn("wors-win-max", "Maximize (Alt+\u2191)", "\u25A1", () => toggleMax(p.pid)),
      btn("wors-win-close", "Close (Alt+Q)", "\xD7", () => closeWin(p.pid))
    )
  );
  const frame = h("iframe", {
    class: "wors-frame",
    src: frameSrc(p),
    title: p.title || p.name,
    allow: "clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; display-capture; web-share",
    allowfullscreen: true
  });
  const resize = h("div", { class: "wors-resize", "aria-hidden": "true" });
  const el = h(
    "div",
    { class: "wors-window" + (bundled ? " wors-bundled" : ""), "data-pid": p.pid, "data-app": slug2(p.name), role: "dialog", "aria-label": p.title || p.name },
    titlebar,
    h("div", { class: "wors-body" }, frame),
    resize
  );
  const { w: DW, h: DH } = deskSize();
  let g = null;
  try {
    g = p.args && p.args.geom ? p.args.geom : JSON.parse(localStorage.getItem(geomKey(p.name)) || "null");
  } catch {
    g = null;
  }
  if (g && wins.size && [...wins.values()].some((o) => o.proc.name === p.name)) g = { ...g, left: g.left + 28, top: g.top + 28 };
  if (!g) {
    const W_ = Math.min(p.args && p.args.width ? p.args.width : 820, DW - 24);
    const H_ = Math.min(p.args && p.args.height ? p.args.height : 540, DH - 24);
    const off = cascade++ % 8 * 28;
    g = { left: Math.max(8, (DW - W_) / 2 - 100 + off), top: Math.max(8, (DH - H_) / 2 - 60 + off), width: W_, height: H_ };
  }
  Object.assign(el.style, { left: g.left + "px", top: g.top + "px", width: Math.min(g.width, DW) + "px", height: Math.min(g.height, DH) + "px" });
  const task = h(
    "button",
    { class: "wors-task", type: "button", "data-pid": p.pid, title: p.title || p.name },
    h("span", { class: "wors-task-icon" }, appGlyph(p.name, p.icon || "\u{1F5D4}")),
    h("span", { class: "wors-task-label" }, p.title || p.name)
  );
  task.addEventListener("click", () => {
    const w2 = wins.get(p.pid);
    if (!w2) return;
    if (w2.minimized) {
      restore(p.pid);
      focusWin(p.pid);
    } else if (w2.el.classList.contains("wors-focused")) minimize(p.pid);
    else focusWin(p.pid);
  });
  task.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    contextMenu(e.clientX, e.clientY, [
      { label: wins.get(p.pid)?.minimized ? "Restore" : "Minimize", icon: "\u2013", action: () => wins.get(p.pid).minimized ? (restore(p.pid), focusWin(p.pid)) : minimize(p.pid) },
      { label: "Maximize", icon: "\u25A1", action: () => toggleMax(p.pid) },
      { label: "Snap left", icon: "\u25E7", action: () => snapTo(p.pid, "left") },
      { label: "Snap right", icon: "\u25E8", action: () => snapTo(p.pid, "right") },
      "-",
      { label: `Kill (pid ${p.pid})`, icon: "\u{1F480}", action: () => proc.kill(p.pid, "KILL") },
      { label: "Close", icon: "\xD7", action: () => closeWin(p.pid) }
    ]);
  });
  const procEl = h("div", { class: "process", "data-pid": p.pid, "data-name": p.name, "data-entry": p.entry }, p.title || p.name);
  procTableEl.append(procEl);
  windowsEl.append(el);
  tasksEl.append(task);
  const w = { proc: p, el, frame, task, procEl, titleText, minimized: false, suspended: false, prio: 0 };
  wins.set(p.pid, w);
  el.addEventListener("pointerdown", () => focusWin(p.pid));
  titlebar.addEventListener("dblclick", () => toggleMax(p.pid));
  titlebar.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    task.dispatchEvent(new MouseEvent("contextmenu", { clientX: e.clientX, clientY: e.clientY, bubbles: true }));
  });
  orderButtons(el);
  makeDraggable(w, titlebar);
  makeResizable(w, resize);
  if (KIOSK || p.args && p.args.maximized) el.classList.add("wors-maximized");
  if (phone) {
    closeRecents();
    closeMenu();
    closeCtx();
    phoneStack = [...phoneStack.filter((x) => x !== p.pid), p.pid];
  }
  focusWin(p.pid);
  saveSession();
}
function focusWin(pid2) {
  const w = wins.get(pid2);
  if (!w) return;
  for (const [, o] of wins) {
    o.el.classList.remove("wors-focused");
    o.task.classList.remove("wors-task-active");
  }
  w.el.classList.add("wors-focused");
  w.task.classList.add("wors-task-active");
  w.el.style.zIndex = ++zTop;
  if (phone) {
    if (w.minimized) restore(pid2);
    phoneState();
  }
}
function minimize(pid2) {
  const w = wins.get(pid2);
  if (!w) return;
  w.minimized = true;
  w.el.classList.add("wors-minimized");
  w.el.classList.remove("wors-focused");
  w.task.classList.remove("wors-task-active");
}
function restore(pid2) {
  const w = wins.get(pid2);
  if (!w) return;
  w.minimized = false;
  w.el.classList.remove("wors-minimized");
}
function toggleMax(pid2) {
  const w = wins.get(pid2);
  if (!w) return;
  if (w.el.dataset.snap) unsnap(w);
  w.el.classList.toggle("wors-maximized");
  saveSession();
}
function closeWin(pid2) {
  proc.kill(pid2).catch(() => removeWindow(pid2));
}
function removeWindow(pid2) {
  const w = wins.get(pid2);
  if (!w) return;
  const wasFront = w.el.classList.contains("wors-focused");
  w.el.classList.add("wors-closing");
  w.task.remove();
  w.procEl.remove();
  wins.delete(pid2);
  setTimeout(() => w.el.remove(), 160);
  phoneStack = phoneStack.filter((x) => x !== pid2);
  if (phone) {
    if (wasFront) phoneBackTo();
    if (recentsEl && !recentsEl.hidden) renderRecents();
    phoneState();
  }
  saveSession();
}
function snapRect2(zone) {
  const { w, h: H } = deskSize();
  return snapRect(zone, w, H);
}
function snapTo(pid2, zone) {
  const w = wins.get(pid2);
  if (!w) return;
  if (!w.el.dataset.snap) w.el.dataset.prev = JSON.stringify({ width: w.el.offsetWidth, height: w.el.offsetHeight, left: w.el.offsetLeft, top: w.el.offsetTop });
  w.el.classList.remove("wors-maximized");
  if (zone === "top") {
    delete w.el.dataset.snap;
    w.el.classList.add("wors-maximized");
    saveSession();
    return;
  }
  const r = snapRect2(zone);
  w.el.dataset.snap = zone;
  Object.assign(w.el.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  saveSession();
}
function unsnap(w, cursorX) {
  const prev = w.el.dataset.prev ? JSON.parse(w.el.dataset.prev) : null;
  delete w.el.dataset.snap;
  if (prev) {
    w.el.style.width = prev.width + "px";
    w.el.style.height = prev.height + "px";
    if (cursorX !== void 0) w.el.style.left = Math.max(0, cursorX - prev.width / 2) + "px";
  }
}
function makeDraggable(w, handle) {
  const el = w.el;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    focusWin(w.proc.pid);
    const sx = e.clientX, sy = e.clientY;
    let ox = el.offsetLeft, oy = el.offsetTop;
    let started = false;
    let zone = null;
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (!started) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
        started = true;
        document.body.classList.add("wors-dragging");
        if (el.classList.contains("wors-maximized") || el.dataset.snap) {
          const prev = el.dataset.prev ? JSON.parse(el.dataset.prev) : { width: Math.min(820, el.offsetWidth), height: Math.min(540, el.offsetHeight) };
          if (!el.dataset.prev) el.dataset.prev = JSON.stringify(prev);
          el.classList.remove("wors-maximized");
          unsnap(w, ev.clientX);
          ox = Math.max(0, ev.clientX - prev.width / 2);
          oy = 0;
          el.style.left = ox + "px";
          el.style.top = "0px";
        }
      }
      el.style.left = ox + ev.clientX - sx + "px";
      el.style.top = Math.max(0, oy + ev.clientY - sy) + "px";
      const { w: DW, h: DH } = deskSize();
      zone = snapZone(ev.clientX, ev.clientY, DW, DH);
      if (zone && kernelVar("--window-snapping", "on") !== "off") {
        const r = snapRect2(zone);
        Object.assign(snapEl.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
        snapEl.hidden = false;
      } else snapEl.hidden = true;
    };
    const up = () => {
      document.body.classList.remove("wors-dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      snapEl.hidden = true;
      if (!started) return;
      if (zone && kernelVar("--window-snapping", "on") !== "off") {
        el.dataset.prev = JSON.stringify({ width: el.offsetWidth, height: el.offsetHeight });
        snapTo(w.proc.pid, zone);
      } else saveGeom(w);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
}
function makeResizable(w, handle) {
  const el = w.el;
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (el.dataset.snap) delete el.dataset.snap;
    const sx = e.clientX, sy = e.clientY, ow = el.offsetWidth, oh = el.offsetHeight;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add("wors-dragging");
    const move = (ev) => {
      el.style.width = Math.max(260, ow + ev.clientX - sx) + "px";
      el.style.height = Math.max(160, oh + ev.clientY - sy) + "px";
    };
    const up = () => {
      document.body.classList.remove("wors-dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      saveGeom(w);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
}
function sessionData() {
  const geom = (el) => phone ? { left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0, width: parseFloat(el.style.width) || 820, height: parseFloat(el.style.height) || 540 } : { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
  return [...wins.values()].sort((a, b) => (+a.el.style.zIndex || 0) - (+b.el.style.zIndex || 0)).map((w) => ({
    name: w.proc.name,
    title: w.proc.title,
    icon: w.proc.icon,
    entry: w.proc.entry,
    bundled: !!w.proc.bundled,
    args: { ...w.proc.args || {}, geom: geom(w.el), maximized: w.el.classList.contains("wors-maximized") }
  })).filter((s) => s.name !== "Notepad" || s.args && s.args.path);
}
async function saveSessionNow() {
  if (KIOSK) return;
  try {
    await fs.write(SESSION_FILE, JSON.stringify({ saved: (/* @__PURE__ */ new Date()).toISOString(), windows: sessionData() }, null, 2), { parents: true });
  } catch {
  }
}
var saveSession = debounce(() => {
  if (!shuttingDown) saveSessionNow();
}, 1200);
async function restoreSession() {
  if (kernelVar("--session-restore", "on") === "off") return false;
  let s;
  try {
    s = await fs.readJson(SESSION_FILE);
  } catch {
    return false;
  }
  if (!s || !Array.isArray(s.windows) || !s.windows.length) return false;
  for (const win of s.windows) {
    await proc.spawn({ name: win.name, title: win.title, icon: win.icon, entry: win.entry, bundled: win.bundled, args: win.args || {} }).catch(() => {
    });
  }
  toast2(`Restored ${s.windows.length} window${s.windows.length > 1 ? "s" : ""} from ${SESSION_FILE}.`);
  return true;
}
function onKernelMessage(msg) {
  if (msg.machine !== machine) return;
  switch (msg.type) {
    case "spawn":
      openWindow(msg.proc);
      break;
    case "signal":
      removeWindow(msg.pid);
      break;
    case "proc-update": {
      const w = wins.get(msg.proc.pid);
      if (w) {
        w.proc.args = msg.proc.args || w.proc.args;
        if (msg.proc.title && w.titleText.textContent !== msg.proc.title) {
          w.proc.title = msg.proc.title;
          w.titleText.textContent = msg.proc.title;
          w.task.querySelector(".wors-task-label").textContent = msg.proc.title;
          w.task.title = msg.proc.title;
          if (phone) phoneState();
        }
      }
      break;
    }
    case "fs-change": {
      const paths = [msg.path, msg.to].filter(Boolean);
      if (chat) chat.changed(...paths);
      else if (paths.some((p) => p.startsWith("/home/user/.config/chat/"))) startChat();
      if (paths.some((p) => p === "/apps" || /^\/apps\/[^/]+\.wapp$/.test(p) || p === "/")) refreshApps();
      if (paths.some((p) => p === DESKTOP_DIR || p.startsWith(DESKTOP_DIR + "/") || DESKTOP_DIR.startsWith(p + "/"))) refreshDesktopFiles();
      const look = sdk_default.lookChange(msg);
      if (look === "theme") {
        loadCss("wors-user-css", "/etc/user.css").then(applyShell);
        loadThemeState();
      }
      if (look === "snippets") sdk_default.loadSnippets(document).then(() => setTimeout(applyShell, 350));
      if (paths.includes(SCRIPTS_FILE)) runScripts();
      if (paths.includes("/etc/kernel.css")) {
        loadCss("wors-kernel-css", "/etc/kernel.css").then(() => {
          applyShell();
          for (const k of Object.keys(prefOverride)) delete prefOverride[k];
          applyPhoneMode();
          volumeIcon();
          if (panelEl && !panelEl.hidden) renderPanel();
        });
      }
      if (paths.some((p) => p.startsWith("/home/user"))) fileIndex = null;
      break;
    }
    case "notify":
      toast2(msg.body, "", `${msg.icon || "\u{1F514}"} ${msg.title}`, { notification: { title: msg.title, icon: msg.icon || "\u{1F514}" } });
      break;
    case "panic":
      panic(msg.reason);
      break;
    case "reset":
      shuttingDown = true;
      location.reload();
      break;
    default:
      break;
  }
}
function schedule() {
  for (const [pid2, w] of wins) {
    const cs = getComputedStyle(w.procEl);
    const hidden = cs.display === "none";
    const prio = parseInt(cs.zIndex, 10) || 0;
    if (hidden !== w.suspended) {
      w.suspended = hidden;
      w.el.classList.toggle("wors-suspended", hidden);
      w.el.inert = hidden;
      w.task.classList.toggle("wors-task-suspended", hidden);
      proc.update(pid2, { state: hidden ? "T" : "R" }).catch(() => {
      });
      toast2(`${w.proc.name} (pid ${pid2}) ${hidden ? "suspended" : "resumed"} by a CSS selector`);
    }
    if (prio !== w.prio) {
      w.prio = prio;
      proc.update(pid2, { priority: prio }).catch(() => {
      });
    }
  }
  setTimeout(schedule, cssMs("--scheduler-quantum", 500));
}
async function tick() {
  try {
    const r = await req("GET", "sys/time");
    const j = await r.json();
    const now = new Date(j.now);
    const hour12 = pref("clock-format", "24h") === "12h";
    const t = phone ? hour12 ? formatTime(now, { hour12 }) : phoneTime(now) : formatTime(now, { hour12, seconds: pref("clock-seconds", "off") === "on" });
    const d = !phone && pref("clock-date", "on") !== "off" ? formatDate(now) : "";
    if (clockEl.dataset.shown !== t + d) {
      clockEl.dataset.shown = t + d;
      clockEl.replaceChildren(h("span", { class: "wors-clock-time" }, t), d ? h("span", { class: "wors-clock-date" }, d) : "");
      clockEl.setAttribute("aria-label", `${t}, ${formatDate(now, { long: true })}. Calendar and notifications`);
    }
    clockEl.title = `GET /sys/time -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`;
    if (phone && homeClockEl) {
      if (homeClockEl.textContent !== t) homeClockEl.textContent = t;
      const d2 = phoneDate(now);
      if (homeDateEl.textContent !== d2) homeDateEl.textContent = d2;
    }
  } catch {
    clockEl.textContent = "--:--";
    clockEl.title = "The time API is down, so time has stopped.";
  }
  setTimeout(tick, cssMs("--clock-poll-interval", 1e3));
}
function panic(reason) {
  if ($(".wors-panic")) return;
  shuttingDown = true;
  const text = `Kernel panic - not syncing: ${reason}
CPU: 0 PID: 1 Comm: init Tainted: G        W  JS     ${VERSION} #1
Hardware name: ${navigator.userAgent}
Call Trace:
 <TASK>
 dump_stack+0x64/0x88
 panic+0x101/0x2e3
 onfetch+0x42/0x42 [sw.js]
 respondWith+0x88/0x100
 Promise.prototype.then+0x0/0x0
 microtask_checkpoint+0x1f/0x2a
 </TASK>
---[ end Kernel panic - not syncing: ${reason} ]---

Press any key to reboot.`;
  const el = h("div", { class: "wors-panic", role: "alert" }, h("pre", { class: "wors-panic-text" }, text));
  document.body.append(el);
  const go = () => {
    sessionStorage.setItem("wors-fastboot", "1");
    location.reload();
  };
  setTimeout(() => {
    addEventListener("keydown", go, { once: true });
    el.addEventListener("click", go, { once: true });
  }, 600);
}
window.wors = {
  wins,
  apps: () => apps,
  openWindow,
  focusWin,
  panic,
  toast: toast2,
  shutdown,
  reboot,
  hotkey,
  keyAction: sdk_default.keyAction,
  snapTo,
  contextMenu,
  phone: () => phone,
  home: () => phoneHome(),
  recents: () => openRecents(),
  altUp,
  lock: lock2,
  unlock: unlock2,
  sleep: sleepNow,
  signOut,
  openPanel,
  closePanel,
  shortcuts: showShortcuts,
  locked: () => locked,
  notifications: () => notes
};
if (typeof __publish === "function") __publish(window.wors);
boot().catch((e) => {
  if (e && e.message === "halt") return;
  console.error(e);
  line(`Boot failed: ${e && e.message ? e.message : e}`, "wors-boot-error");
});
/*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) */
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
/*! noble-ciphers - MIT License (c) 2023 Paul Miller (paulmillr.com) */
/*! scure-base - MIT License (c) 2022 Paul Miller (paulmillr.com) */

})().catch(error => console.error('WOrS application failed', error));
