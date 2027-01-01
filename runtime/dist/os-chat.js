(() => {
var __lazy = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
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
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // lazy:os/chat/nostr.js
  var nostr_exports = {};
  __export(nostr_exports, {
    then: () => then
  });
  async function load() {
    const response = await fetch(new URL("runtime/dist/os-chat-nostr.js", globalThis.__worsBase));
    if (!response.ok) throw new Error("Cannot load runtime/dist/os-chat-nostr.js: HTTP " + response.status);
    return (0, eval)(await response.text());
  }
  function then(resolve, reject) {
    loading ||= load().catch((e) => {
      loading = null;
      throw e;
    });
    loading.then(resolve, reject);
  }
  var loading;
  var init_nostr = __esm({
    "lazy:os/chat/nostr.js"() {
    }
  });

  // os/chat.js
  var chat_exports = {};
  __export(chat_exports, {
    chatBackends: () => chatBackends,
    createChat: () => createChat
  });

  // os/chat/store.js
  var CHAT = "/home/user/Chat";
  var OUTBOX = `${CHAT}/.outbox`;
  var STATUS = `${CHAT}/.status.json`;
  var CONFIG = "/home/user/.config/chat";
  var PEOPLE = `${CONFIG}/people.json`;
  var accountFile = (backend) => `${CONFIG}/${backend}.json`;
  var stateFile = (backend) => `${CHAT}/.state/${backend}.json`;
  var MAX_REQUESTS = 20;
  var MAX_REQUEST_MESSAGES = 20;
  var TEXTS = {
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
    422: "Unprocessable Content",
    424: "Failed Dependency",
    426: "Upgrade Required",
    428: "Precondition Required",
    429: "Too Many Requests",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Unavailable",
    504: "Gateway Timeout",
    507: "Insufficient Storage"
  };
  var statusText = (status) => TEXTS[status] || "Unknown";
  var problem = (status, message) => Object.assign(new Error(message), { status, statusText: statusText(status) });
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
  var two = (n) => String(n).padStart(2, "0");
  var dayOf = (at) => {
    const d = new Date(at);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  };
  var newId = () => `${Date.now()}-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  var browserLock = (fn) => navigator.locks.request("wors-chat-files", fn);
  function chatStore(fs, { lock = browserLock } = {}) {
    const missing = (e) => e.status === 404;
    const readJson = async (path, otherwise) => {
      let text;
      try {
        text = await fs.read(path);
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
    const writeJson = (path, value) => fs.write(path, `${JSON.stringify(value, null, 2)}
`, { parents: true });
    const list = async (path) => {
      try {
        return await fs.list(path);
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
    };
    const readDay = async (path) => {
      try {
        return await fs.read(path);
      } catch (e) {
        if (missing(e)) return "";
        throw e;
      }
    };
    const folder = (person) => `${CHAT}/${person.backend}/${person.id}`;
    const days = async (person) => (await list(folder(person))).map((e) => e.name).filter((n) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(n)).sort().reverse();
    const parse = (text) => text.split("\n").flatMap((line) => {
      try {
        const m = JSON.parse(line);
        return m && typeof m === "object" ? [m] : [];
      } catch {
        return [];
      }
    });
    const join = (messages) => messages.map((m) => `${JSON.stringify(m)}
`).join("");
    const same = (a) => (b) => a.id === b.id && a.backend === b.backend;
    const store = {
      readJson,
      writeJson,
      folder,
      lock,
      people: () => readJson(PEOPLE, []),
      account: (backend) => readJson(accountFile(backend), null),
      saveAccount: (backend, account) => fs.write(accountFile(backend), `${JSON.stringify(account, null, 2)}
`, { parents: true, secret: true }),
      // its private key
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
        if (known && known.state === "request") return store.accept(known, name, parsed.address);
        return store.updatePeople((people) => {
          const there = people.find(mine);
          if (there) throw problem(409, there.state === "blocked" ? `You blocked this address, as ${there.name}. Unblock it first.` : `You already have this address, as ${there.name}.`);
          const clean2 = oneLine(name || "") || parsed.short;
          const person = { id: store.freeId(people, clean2, backend), name: clean2, backend, key: parsed.key, address: parsed.address, state: "accepted", checked: false, unread: 0 };
          people.push(person);
          return person;
        });
      },
      /** Lets a stranger in under the name you give them. Their folder is renamed to match. */
      accept: (person, name, address) => store.updatePeople(async (people) => {
        const p = people.find(same(person));
        if (!p) throw problem(404, "They are no longer waiting.");
        const clean2 = oneLine(name || "") || p.name;
        const id = store.freeId(people.filter((x) => x !== p), clean2, p.backend);
        if (id !== p.id) {
          try {
            await fs.move(folder(p), folder({ ...p, id }));
          } catch (e) {
            if (!missing(e)) throw e;
          }
        }
        Object.assign(p, { id, name: clean2, state: "accepted" }, address ? { address } : {});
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
        try {
          await fs.rm(folder(person), { recursive: true });
        } catch (e) {
          if (!missing(e)) throw e;
        }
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
        return out.map((m, i) => [m, i]).sort(([a, i], [b, j]) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || i - j).map(([m]) => m).slice(-count);
      },
      /** Writes a message to its day. Answers false if that day already has it. Call this holding the lock. */
      async append(person, message) {
        const path = `${folder(person)}/${dayOf(message.at)}.jsonl`;
        const text = await readDay(path);
        if (parse(text).some((m) => m.id === message.id)) return false;
        await fs.write(path, (text && !text.endsWith("\n") ? `${text}
` : text) + join([message]), { parents: true });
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
        const hits = (await store.people()).filter((p) => p.state !== "request" && (`${p.backend}/${p.id}` === want || p.id === want || p.name.toLowerCase() === want || p.address === said));
        if (!hits.length) throw problem(404, `Nobody called "${oneLine(said)}" in Chat.`);
        if (hits.length > 1) throw problem(300, `More than one fits: ${hits.map((p) => `${p.backend}/${p.id}`).join(", ")}. Say which.`);
        return hits[0];
      },
      /** Queues a message. The service sends it, now or as soon as it can. */
      async queue(person, text) {
        const clean2 = cleanText(text).trimEnd();
        if (!clean2.trim()) throw problem(400, "There is nothing to send.");
        if (person.state !== "accepted") throw problem(403, person.state === "blocked" ? `You blocked ${person.name}.` : `Accept ${person.name} first.`);
        const item = { to: `${person.backend}/${person.id}`, text: clean2, at: (/* @__PURE__ */ new Date()).toISOString(), state: "waiting" };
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
        if (await fs.exists(path)) await writeJson(path, item);
      },
      async unqueue(id) {
        try {
          await fs.rm(`${OUTBOX}/${id}.json`);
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

  // os/chat/catalog.js
  var catalog_default = {
    nostr: {
      name: "Nostr",
      package: "nostr-tools",
      license: "Unlicense",
      file: "lib/nostr.bundle.js",
      global: "NostrTools",
      versions: [
        {
          version: "2.26.1",
          size: 1138700,
          unpacked: 5587376,
          integrity: "sha512-PMsQ80lMeLhb9t6GiCWG0YkwaOy0GiLZI7Ag1BalG0SqU9g/sqxwvBrnZZpnCEVK7WDcc6rVYV5GmPDeg+g8yA==",
          fileIntegrity: "sha512-FzOzgYNN1qz4+Xb3KdTqomsn6e94H3QnUncYR6pzkpNbr27b3d4Nwvnc9yKWVnkHJwSFaWkwezCY0sPZ+fDCMQ=="
        }
      ]
    }
  };

  // os/chat/backends.js
  var adapters = { nostr: () => Promise.resolve().then(() => (init_nostr(), nostr_exports)) };
  var clean = (e) => e.status ? e : problem(503, `Part of Chat couldn't be loaded (${e.message}). Try again when you're online.`);
  function chatBackends({ fs, npm, entries = catalog_default, parts = adapters }) {
    const dirOf = (e) => `${npm.ROOT}/${e.package}`;
    const entry = (name) => entries[name] || (() => {
      throw problem(404, `There's no way to chat called "${name}".`);
    })();
    const part = async (name) => {
      try {
        return parts[name] ? await parts[name]() : null;
      } catch (e) {
        throw clean(e);
      }
    };
    const loaded = /* @__PURE__ */ new Map();
    async function installed(name) {
      const e = entry(name), dir = dirOf(e);
      let at = "";
      for (const step of `${dir}/${e.file}`.split("/").slice(1)) {
        if (!(await fs.list(at || "/").catch(() => [])).some((x) => x.name === step)) throw problem(424, `${e.package} isn't installed. ${e.name} needs it.`);
        at += `/${step}`;
      }
      let version = null;
      try {
        version = JSON.parse(await fs.read(`${dir}/package.json`)).version;
      } catch {
      }
      const known = e.versions.find((v) => v.version === version);
      if (!known) throw problem(426, `${e.package} ${version || "(no version)"} is installed, and this WOrS works with ${e.versions[0].version}.`);
      const blob = await fs.readBlob(`${dir}/${e.file}`);
      if (await npm.sha512(blob) !== known.fileIntegrity) throw problem(422, `${e.package} ${version} has been changed since WOrS checked it, so it won't be used.`);
      return { version, code: await blob.text() };
    }
    return {
      names: Object.keys(entries),
      /** What turning it on would download, for the person to agree to. */
      async offer(name) {
        const e = entry(name), [{ version, size, unpacked }] = e.versions;
        const there = (await npm.ls()).find((p) => p.name === e.package)?.version;
        return { title: e.name, package: e.package, version, size, unpacked, host: new URL(await npm.registry()).host, replaces: there && there !== version ? there : null };
      },
      /** {ok, version, update, problem}: is it ready to use, and is there a newer one to agree to? */
      async look(name) {
        try {
          const { version } = await installed(name);
          return { ok: true, version, update: version !== entry(name).versions[0].version };
        } catch (e) {
          return { ok: false, problem: e };
        }
      },
      async check(name, answers) {
        const p = await part(name);
        return p?.check ? p.check(answers) : answers;
      },
      /** The backend itself, from local files. Nothing is contacted. */
      async load(name) {
        const { version, code } = await installed(name);
        const id = `${name} ${version}`;
        if (!loaded.has(id)) {
          const p = await part(name);
          const lib = run(code, entry(name).global);
          loaded.set(id, p ? p.default(lib) : lib.default || lib);
        }
        return loaded.get(id);
      },
      /** Downloads it. Only ever call this after someone has agreed to exactly what offer() said. */
      async install(name, { log } = {}) {
        const e = entry(name), [{ version, integrity }] = e.versions;
        await npm.install([`${e.package}@${version}`], { log, pins: { [e.package]: { version, integrity, complete: true } } });
        await installed(name);
        return version;
      }
    };
  }
  function run(code, global) {
    const module = { exports: {} };
    const name = /^[A-Za-z_$][\w$]*$/.test(global || "") ? global : null;
    return new Function("module", "exports", `${code}
;return ${name ? `typeof ${name} !== 'undefined' ? ${name} : ` : ""}module.exports;`)(module, module.exports);
  }

  // os/chat.js
  var NPM_WORLD = "/var/lib/npm/world.json";
  var browserTurn = (signal, fn) => navigator.locks.request("wors-chat", { signal }, fn).catch((e) => {
    if (e.name !== "AbortError") throw e;
  });
  function createChat({ fs, backends, WebSocket, fetch: fetch2, notify = () => {
  }, isLocked = () => false, isWatching = () => false, lock, turn = browserTurn, retryMs = 8e3, log = () => {
  } }) {
    const store = chatStore(fs, { lock });
    const wakers = /* @__PURE__ */ new Set();
    let run2 = null;
    let status = null, statusTimer = null;
    let tries = /* @__PURE__ */ new Map();
    let left = /* @__PURE__ */ new Map();
    function setStatus(patch) {
      status = { ...status, ...patch };
      statusTimer ||= setTimeout(writeStatus, 150);
    }
    async function writeStatus() {
      clearTimeout(statusTimer);
      statusTimer = null;
      try {
        await store.writeJson(STATUS, status);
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
      if (!kept) left.set(`${name}/${ev.from}`, { name, key: ev.from });
      return kept;
    }
    async function makeRoom() {
      if (!left.size) return;
      const people = await store.people();
      const full = people.filter((p) => p.state === "request").length >= MAX_REQUESTS;
      const fits = ({ name, key }) => {
        const p = people.find((x) => x.backend === name && x.key === key);
        return p ? p.state !== "request" : !full;
      };
      if ([...left.values()].some(fits)) {
        left = /* @__PURE__ */ new Map();
        await refresh(true);
      }
    }
    function tell(person) {
      if (person.state === "request") {
        notify({ title: "Chat", body: "Someone new wants to chat.", person, kind: "request" });
        return;
      }
      if (isWatching(person)) return;
      notify({ title: person.name, body: isLocked() ? "Sent you a message." : person.last.text, person, kind: "message" });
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
        backend = current.backends[person.backend];
        account = current.accounts[person.backend];
        if (person.state !== "accepted") throw problem(403, `${person.name} is blocked`);
        if (!account) throw problem(503, `${person.backend} is turned off`);
        if (!backend) {
          const why = current.missing[person.backend] || problem(503, "Chat is starting");
          throw Object.assign(problem(why.status, why.message), { wait: true });
        }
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
        result = { state: e.status && e.status < 500 && !e.wait ? "failed" : "waiting", status: e.status || 500, detail: e.message };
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
              const left2 = tries.get(item.id);
              if (left2) {
                soonest = Math.min(soonest, left2.due);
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
      const mine = { accounts, signal, io: null, backends: {}, missing: {}, stop: () => controller.abort() };
      mine.done = turn(signal, async () => {
        if (signal.aborted) return;
        status = { on: true, since: (/* @__PURE__ */ new Date()).toISOString(), refused: 0, backends: {} };
        tries = /* @__PURE__ */ new Map();
        left = /* @__PURE__ */ new Map();
        await Promise.all(Object.keys(accounts).map(async (name) => {
          try {
            mine.backends[name] = typeof backends[name] === "function" ? await backends[name]() : backends[name];
          } catch (e) {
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
            fetch: fetch2,
            WebSocket,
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
    const refresh = (again2 = false) => {
      changing = changing.then(async () => {
        let accounts;
        try {
          accounts = await readAccounts();
        } catch (e) {
          log(e);
          return;
        }
        const on = Object.keys(accounts).length > 0;
        if (run2 && !again2 && JSON.stringify(run2.accounts) === JSON.stringify(accounts)) return;
        if (run2) {
          run2.stop();
          await run2.done;
          run2 = null;
        }
        if (on) run2 = begin(accounts);
      });
      return changing;
    };
    return {
      store,
      start: () => refresh(),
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
        else if (paths.includes(NPM_WORLD) && run2 && Object.keys(run2.missing).length) refresh(true);
        if (paths.includes(PEOPLE)) makeRoom().catch(log);
        if (paths.some((p) => p === CHAT || p === OUTBOX || p?.startsWith(`${OUTBOX}/`) || p === PEOPLE)) pump();
      },
      /** The network is back, or the computer woke up: don't wait for the next try. */
      wake() {
        if (run2 && Object.keys(run2.missing).length) refresh(true);
        tries = /* @__PURE__ */ new Map();
        for (const fn of [...wakers]) fn();
        pump();
      }
    };
  }
  return __toCommonJS(chat_exports);
})();

return __lazy;
})()
