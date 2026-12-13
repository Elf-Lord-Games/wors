(async () => {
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
  const url = /^[a-z]+:/i.test(path) ? path : prefix + path.replace(/^\//, "");
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(url, { method, body: b, headers: h2, cache: "no-store" });
  } catch (e) {
    const r2 = { status: 0, statusText: "Network Error", ok: false, method, url, ms: performance.now() - t0, error: e };
    traceListeners.forEach((fn) => fn(r2));
    throw new SysError(r2, `${method} ${url}: ${e.message}`);
  }
  const blob = await res.blob();
  const r = {
    status: res.status,
    statusText: res.statusText,
    ok: res.ok,
    method,
    url,
    path: url.startsWith(prefix) ? "/" + url.slice(prefix.length) : url,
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
  contacts: { name: "Contacts", icon: "\u{1F4C7}", entry: "apps/contacts/index.html" }
};
function run(app, a = {}) {
  const s = SYSTEM[app];
  if (!s) throw new Error(`no such system app: ${app}`);
  return proc.spawn({ ...s, title: s.name, args: a });
}
var IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
var CODE_EXT = /\.(js|mjs|cjs|ts|css|json|wapp|html?|svg|xml|py|sh|ya?ml|toml|diff|patch)$|(^|\/)(Makefile|Dockerfile|\.gitignore|\.gitattributes)$/i;
var MEDIA_EXT = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|mp4|webm|ogv|mov|mkv)$/i;
function handlersFor(p) {
  const list = [];
  if (/\.(elf|arm)$/i.test(p)) list.push(["ARM Linux executable", () => run("terminal", { run: "arm " + shellPath(p) })]);
  if (/\.wapp$/i.test(p)) list.push(["Launch", () => launch(p)]);
  if (IMAGE_EXT.test(p)) list.push(["Photos", () => run("photos", { path: p })]);
  if (MEDIA_EXT.test(p)) list.push(["Media Player", () => run("media", { path: p })]);
  if (/\.ics$/i.test(p)) list.push(["Calendar", () => run("calendar", { path: p })]);
  if (/\.vcf$/i.test(p)) list.push(["Contacts", () => run("contacts", { path: p })]);
  if (/\.zip$/i.test(p)) list.push(["Files (extract)", () => run("files", { path: p.slice(0, p.lastIndexOf("/")) || "/", extract: p })]);
  if (/\.(html?|pdf)$/i.test(p)) list.push(["Browser", () => run("browser", { url: fs.url(p) })]);
  if (CODE_EXT.test(p)) list.push(["Code", () => run("code", { path: p })]);
  if (TEXT_EXT.test(p) || !list.length) list.push(["Notepad", () => run("notepad", { path: p })]);
  if (!list.some(([n]) => n === "Browser")) list.push(["Browser", () => run("browser", { url: fs.url(p) })]);
  if (!list.some(([n]) => n === "Notepad")) list.push(["Notepad", () => run("notepad", { path: p })]);
  if (TEXT_EXT.test(p) && !list.some(([n]) => n === "Code")) list.push(["Code", () => run("code", { path: p })]);
  return list;
}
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
  }
  return handlersFor(p)[0][1]();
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
  for (let i = 2; await fs.exists(`${TRASH}/${name}`); i++) name = `${base_} (${i})`;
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
  on((m) => {
    if (m.type === "fs-change" && m.machine === machine && m.path === "/etc/user.css") reload();
  });
  on((m) => {
    if (m.type === "signal" && m.machine === machine && m.pid === pid) window.dispatchEvent(new CustomEvent("wors-signal", { detail: m.signal }));
  });
  forwardHotkeys();
}
function fmtBytes(n) {
  if (n < 1024) return n + " B";
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n < 10 ? 1 : 0) + " " + u[i];
}
var esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
async function unzip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 101010256) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const out = [];
  const td = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 33639248) throw new Error("bad zip central directory");
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = td.decode(buf.subarray(off + 46, off + 46 + nameLen));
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
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
  return (c ^ 4294967295) >>> 0;
}
async function zip(files) {
  const te = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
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
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}
function hotkeyName(e) {
  if (e.ctrlKey && e.code === "Space") return "launcher";
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  return { KeyQ: "close", Backquote: "cycle", ArrowUp: "maximize", ArrowDown: "minimize", ArrowLeft: "snap-left", ArrowRight: "snap-right", KeyT: "terminal", KeyE: "files", KeyA: "assistant" }[e.code] || null;
}
function forwardHotkeys() {
  if (window.parent === window) return;
  document.addEventListener("keydown", (e) => {
    const name = hotkeyName(e);
    if (!name) return;
    try {
      if (window.parent.wors && window.parent.wors.hotkey && window.parent.wors.hotkey(name, pid)) {
        e.preventDefault();
        e.stopPropagation();
      }
    } catch {
    }
  }, true);
}
async function installFiles(appName, files, { icon = "\u{1F4E6}", bundled: bundled2 = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const names = files.map((f) => f.name.replace(/^\/+/, ""));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  let strip = "";
  if (tops.size === 1 && names.every((n) => n.includes("/"))) strip = [...tops][0] + "/";
  const rel = files.map((f, i) => ({ path: names[i].slice(strip.length), blob: f.blob }));
  const index = rel.find((f) => f.path.toLowerCase() === "index.html") || rel.find((f) => /(^|\/)index\.html$/i.test(f.path));
  if (!index) throw new Error("no index.html found: a web app needs one");
  const root = `/apps/${slug}`;
  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  for (const f of rel) await fs.write(`${root}/${f.path}`, f.blob, { parents: true });
  const totalBytes = rel.reduce((a, f) => a + f.blob.size, 0);
  const wapp = {
    name: appName,
    icon,
    entry: `fs:${root}/${index.path}`,
    bundled: bundled2,
    size: bundled2 ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}
async function installUrl(appName, url, { icon = "\u{1F30D}", bundled: bundled2 = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const wapp = { name: appName, icon, entry: url, bundled: bundled2, size: bundled2 ? "2.4 GB" : "0 B (it lives on someone else's computer)", installed: (/* @__PURE__ */ new Date()).toISOString() };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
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
  return new Promise((resolve2) => {
    if (!document.getElementById("wors-ask-style")) {
      const style = document.createElement("style");
      style.id = "wors-ask-style";
      style.textContent = `
:where(.wors-ask) { border: 1px solid rgba(255,255,255,.15); border-radius: 12px; padding: 18px; min-width: min(380px, 90vw);
  background: #1e1f33; color: #e8e8f0; font: 14px system-ui, sans-serif; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
:where(.wors-ask)::backdrop { background: rgba(0,0,0,.35); }
:where(.wors-ask-message) { display: block; white-space: pre-line; margin-bottom: 10px; }
:where(.wors-ask-input) { box-sizing: border-box; width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.2);
  background: #12131f; color: inherit; font: inherit; }
:where(.wors-ask-buttons) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
:where(.wors-ask button) { padding: 6px 16px; border-radius: 8px; border: 1px solid rgba(255,255,255,.2); background: #2b2d48; color: inherit; font: inherit; cursor: pointer; }
:where(.wors-ask .wors-ask-ok) { background: #6c5ce7; border-color: #6c5ce7; color: #fff; }`;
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
      resolve2(ok ? input.value : null);
    });
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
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
  update,
  ask
};
globalThis.WOrS = WOrS;
var sdk_default = WOrS;

// apps/store/catalog.js
var CATEGORIES = ["Create", "Productivity", "Develop", "Learn", "Listen", "Read", "Computers in computers"];
var CATALOG = [
  { name: "Photopea", icon: "\u{1F3A8}", url: "https://www.photopea.com/", category: "Create", desc: "A full Photoshop-style image editor. Opens PSD, XCF, Sketch and more." },
  { name: "Excalidraw", icon: "\u270F\uFE0F", url: "https://excalidraw.com/", category: "Create", desc: "Hand-drawn style whiteboard for diagrams and sketches." },
  { name: "tldraw", icon: "\u{1F58D}\uFE0F", url: "https://www.tldraw.com/", category: "Create", desc: "A fast, friendly infinite canvas." },
  { name: "JS Paint", icon: "\u{1F58C}\uFE0F", url: "https://jspaint.app/", category: "Create", desc: "The classic paint program, rebuilt for the web, with extras." },
  { name: "Squoosh", icon: "\u{1F5DC}\uFE0F", url: "https://squoosh.app/", category: "Create", desc: "Shrink and convert images, entirely in the browser." },
  { name: "draw.io", icon: "\u{1F4D0}", url: "https://embed.diagrams.net/?embed=0&ui=dark&libraries=1&noSaveBtn=1", category: "Productivity", desc: "Flowcharts, network diagrams and org charts." },
  { name: "StackEdit", icon: "\u{1F4DD}", url: "https://stackedit.io/app", category: "Productivity", desc: "In-browser Markdown editor with live preview." },
  { name: "PairDrop", icon: "\u{1F4E4}", url: "https://pairdrop.net/", category: "Productivity", desc: "Send files between your devices on the same network." },
  { name: "Maps", icon: "\u{1F5FA}\uFE0F", url: "https://www.openstreetmap.org/export/embed.html?bbox=-180,-70,180,80&layer=mapnik", category: "Productivity", desc: "OpenStreetMap. The embeddable view, because the full site says no." },
  { name: "CyberChef", icon: "\u{1F9EA}", url: "https://gchq.github.io/CyberChef/", category: "Develop", desc: "The Cyber Swiss Army Knife: encode, decode, hash, convert, analyse." },
  { name: "p5.js Editor", icon: "\u{1F338}", url: "https://editor.p5js.org/", category: "Develop", desc: "Creative coding sketches, right in the browser." },
  { name: "JSFiddle", icon: "\u{1F3BB}", url: "https://jsfiddle.net/", category: "Develop", desc: "HTML, CSS and JS playground. A web app for making web apps for your web OS." },
  { name: "Desmos", icon: "\u{1F4C8}", url: "https://www.desmos.com/calculator", category: "Learn", desc: "Beautiful graphing calculator." },
  { name: "GeoGebra", icon: "\u{1F4D0}", url: "https://www.geogebra.org/calculator", category: "Learn", desc: "Graphing, geometry, 3D and algebra." },
  { name: "Wikipedia", icon: "\u{1F4DA}", url: "https://en.wikipedia.org/wiki/Main_Page", category: "Learn", desc: "The free encyclopedia." },
  { name: "Webamp", icon: "\u{1F999}", url: "https://webamp.org/", category: "Listen", desc: "A faithful web reimplementation of a famous 90s music player. It really whips." },
  { name: "Radio Garden", icon: "\u{1F4FB}", url: "https://radio.garden/", category: "Listen", desc: "Spin the globe and listen to live radio from anywhere." },
  { name: "Online Sequencer", icon: "\u{1F3B9}", url: "https://onlinesequencer.net/", category: "Listen", desc: "Make music in a piano-roll sequencer." },
  { name: "Song Maker", icon: "\u{1F3B6}", url: "https://musiclab.chromeexperiments.com/Song-Maker/", category: "Listen", desc: "Make a tune in seconds. Chrome Music Lab." },
  { name: "Lobsters", icon: "\u{1F99E}", url: "https://lobste.rs/", category: "Read", desc: "Computing-focused link aggregator and discussion." },
  { name: "NPR Text", icon: "\u{1F4F0}", url: "https://text.npr.org/", category: "Read", desc: "The news, as plain text. Fast on any computer, including this one." },
  { name: "Project Gutenberg", icon: "\u{1F4D6}", url: "https://www.gutenberg.org/", category: "Read", desc: "Over 70,000 free ebooks." },
  { name: "Internet Archive", icon: "\u{1F3DB}\uFE0F", url: "https://archive.org/", category: "Read", desc: "Books, films, software and the Wayback Machine." },
  { name: "Marginalia Search", icon: "\u{1F50E}", url: "https://search.marginalia.nu/", category: "Read", desc: "An independent search engine for the small, weird web. Also the Browser's default." },
  { name: "v86", icon: "\u{1F4BE}", url: "https://copy.sh/v86/", category: "Computers in computers", desc: "An x86 PC emulator. Boot Linux, FreeDOS or an old Windows inside WOrS, inside your browser." },
  { name: "Windows 93", icon: "\u{1FA9F}", url: "https://windows93.net/", category: "Computers in computers", desc: "Another web operating system. Run it inside this one." },
  { name: "WOrS", icon: "\u{1F300}", url: "self", category: "Computers in computers", desc: "WOrS, as an app, inside WOrS. It has its own App Store, which also has WOrS." }
];

// apps/store/installable.js
var INSTALLABLE = [
  // Office
  {
    name: "KeeWeb",
    icon: "\u{1F510}",
    category: "Office",
    license: "MIT",
    size: "8.4 MB",
    desc: "A password manager for KeePass (.kdbx) files. Encrypted, offline, and on plain http it warns you about plain http, which is fair.",
    install: { gh: "keeweb/keeweb", ref: "ddd73ad740ee2a51c8c4bfb7b4617db5e076f3f3" }
  },
  {
    name: "Luckysheet",
    icon: "\u{1F4CA}",
    category: "Office",
    license: "MIT",
    size: "10.6 MB",
    desc: "An Excel-like spreadsheet: formulas, charts, pivot tables, conditional formatting. Opens on a demo workbook; your edits stay in its local cache.",
    install: { npm: "luckysheet", version: "2.1.13", path: "dist" }
  },
  {
    name: "ZenPen",
    icon: "\u{1F58B}\uFE0F",
    category: "Office",
    license: "MIT",
    size: "0.1 MB",
    desc: "A minimalist writing zone. Bold, italics, quotes, a word count, light or dark, and nothing else to distract you, including features.",
    install: { gh: "tholman/zenpen", ref: "b39f57bbf505890bc6371700a1c532c58d1a59c0" }
  },
  // Create
  {
    name: "miniPaint",
    icon: "\u{1F3A8}",
    category: "Create",
    license: "MIT",
    size: "7.2 MB",
    desc: "An image editor with layers, filters, effects and transforms. Photoshop, if Photoshop weighed 7 MB.",
    install: { gh: "viliusle/miniPaint", ref: "586e07065b06894077c3474466dc7f46a28af6c6" }
  },
  {
    name: "JS Paint",
    icon: "\u{1F58C}\uFE0F",
    category: "Create",
    license: "MIT",
    size: "41.7 MB",
    desc: "MS Paint, remade for the web, with extras. Too big for jsDelivr, so it comes straight from GitHub: about 3,000 files.",
    install: { gh: "1j01/jspaint", ref: "53be67ab8c47cc0d2168899e7481bc04839c4c81", exclude: ["cypress/", "discord-activity/", "package-lock.json", "package.json"] }
  },
  {
    name: "Piskel",
    icon: "\u{1F47E}",
    category: "Create",
    license: "Apache-2.0",
    size: "11.6 MB",
    desc: "A pixel-art and sprite animation editor, with onion skinning, layers and GIF export.",
    install: { gh: "piskelapp/piskel", ref: "f8c61cfe0c5487cb5604b18342d5e972f64766dc", exclude: ["dev/", "chromebook_alert/", "chromebook_no_alert/", "transparent_bg_color/"] }
  },
  {
    name: "AudioMass",
    icon: "\u{1F39A}\uFE0F",
    category: "Create",
    license: "MIT",
    size: "16.4 MB",
    desc: "A waveform audio editor: cut, paste, fade, normalise, add effects, record, export.",
    install: { gh: "pkalogiros/AudioMass", ref: "21f5ee1362a47be6f0dbe6e4969a15e43d21b044", path: "src" }
  },
  // Read
  {
    name: "Foliate",
    icon: "\u{1F4DA}",
    category: "Read",
    license: "MIT",
    size: "5.3 MB",
    desc: "An e-book reader for EPUB, MOBI, KF8, FB2 and CBZ. Drop a book on it or pick a file.",
    install: { gh: "johnfactotum/foliate-js", ref: "78914aef4466eb960965702401634c2cb348e9b1", entry: "reader.html", exclude: ["tests/"] }
  },
  // Develop
  {
    name: "CyberChef",
    icon: "\u{1F9EA}",
    category: "Develop",
    license: "Apache-2.0",
    size: "50.2 MB",
    desc: "The Cyber Swiss Army Knife: 500 operations to encode, decode, hash, compress and analyse data. The offline edition of the website version below.",
    install: { gh: "gchq/CyberChef", ref: "925af727ca0e1acda6b0ae7885b3f545be91bf73", exclude: ["BundleAnalyzerReport.html", "sitemap.xml"] }
  },
  // Play
  {
    name: "2048",
    icon: "\u{1F522}",
    category: "Play",
    license: "MIT",
    size: "0.6 MB",
    desc: "Slide the tiles, join the numbers, lose an afternoon.",
    install: { gh: "gabrielecirulli/2048", ref: "478b6ec346e3787f589e4af751378d06ded4cbbc" }
  },
  {
    name: "Tetris",
    icon: "\u{1F9F1}",
    category: "Play",
    license: "MIT",
    size: "70 KB",
    desc: "Falling blocks in one HTML file and a canvas. Press Space.",
    install: { gh: "jakesgordon/javascript-tetris", ref: "e5c0c42f7dac0f3514a55eff656c6e22e95d68ed" }
  },
  {
    name: "A Dark Room",
    icon: "\u{1F525}",
    category: "Play",
    license: "MPL-2.0",
    size: "10.3 MB",
    desc: "A minimalist text adventure. The fire is dead. The room is freezing. It gets much bigger than that.",
    install: { gh: "doublespeakgames/adarkroom", ref: "1fada4620b6c66bd07bf15a3f1eb8223df8bc1d7" }
  },
  {
    name: "Pac-Man",
    icon: "\u{1F7E1}",
    category: "Play",
    license: "GPL-3.0",
    size: "24.8 MB",
    desc: "Pac-Man, Ms. Pac-Man and Cookie-Man, with a mode that teaches how the ghosts think.",
    install: { gh: "masonicGIT/pacman", ref: "7407174c1d6a38be8cd230577489e39e0873145b" }
  },
  {
    name: "Floppy Bird",
    icon: "\u{1F426}",
    category: "Play",
    license: "Apache-2.0",
    size: "0.4 MB",
    desc: "A certain flapping-bird game from 2014, recreated in HTML. Just as unfair as the original.",
    install: { gh: "nebez/floppybird", ref: "efd2c7f740299688e524e57bfa3f635c9b857f82" }
  }
];

// apps/store/install.js
var JSDELIVR = "https://cdn.jsdelivr.net";
var JSDELIVR_DATA = "https://data.jsdelivr.com/v1/packages";
var GITHUB_API = "https://api.github.com";
var GITHUB_RAW = "https://raw.githubusercontent.com";
var ALWAYS_SKIP = [/(^|\/)\.[^/]+/, /(^|\/)node_modules\//, /\.(map|gz|br|zip)$/i];
var InstallError = class extends Error {
  constructor(status, statusText, message) {
    super(`${status} ${statusText}: ${message}`);
    this.status = status;
    this.statusText = statusText;
  }
};
var slugOf = (app) => app.slug || app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
var trimSlashes = (p) => String(p || "").replace(/^\/+|\/+$/g, "");
function sourceId(src) {
  const path = trimSlashes(src.path);
  return src.gh ? `gh:${src.gh}@${src.ref}${path ? "/" + path : ""}` : `npm:${src.npm}@${src.version}${path ? "/" + path : ""}`;
}
function sourceUrl(src) {
  const path = trimSlashes(src.path);
  return src.gh ? `https://github.com/${src.gh}/tree/${src.ref}${path ? "/" + path : ""}` : `https://www.npmjs.com/package/${src.npm}/v/${src.version}`;
}
async function getJson(url, what) {
  let r;
  try {
    r = await fetch(url);
  } catch (e) {
    throw new InstallError(503, "Service Unavailable", `couldn't reach ${new URL(url).host} for ${what} (are you offline?)`);
  }
  const text = await r.text();
  if (!r.ok) {
    let detail = "";
    try {
      detail = JSON.parse(text).message || "";
    } catch {
    }
    throw new InstallError(r.status, r.statusText || "Error", `${what}${detail ? ": " + detail : ""}`);
  }
  return JSON.parse(text);
}
function wanted(rel, src) {
  if (!rel) return false;
  if (ALWAYS_SKIP.some((re) => re.test(rel))) return false;
  for (const x of src.exclude || []) {
    if (x.endsWith("/") ? rel.startsWith(x) : rel === x || rel.startsWith(x + "/")) return false;
  }
  return true;
}
async function listFiles(src) {
  const base2 = trimSlashes(src.path);
  const pre = base2 ? base2 + "/" : "";
  const kind2 = src.gh ? "gh" : "npm";
  const name = src.gh || src.npm;
  const ref = src.gh ? src.ref : src.version;
  const pick = (all) => all.filter((f) => f.path.startsWith(pre)).map((f) => ({ ...f, rel: f.path.slice(pre.length) })).filter((f) => wanted(f.rel, src));
  const jsd = (p) => `${JSDELIVR}/${kind2}/${name}@${ref}/${enc(p)}`;
  const raw = (p) => `${GITHUB_RAW}/${src.gh}/${ref}/${enc(p)}`;
  try {
    const j = await getJson(`${JSDELIVR_DATA}/${kind2}/${name}@${ref}?structure=flat`, `the file list of ${name}@${ref}`);
    const files2 = pick(j.files.map((f) => ({ path: f.name.replace(/^\//, ""), size: f.size })));
    return { via: "jsDelivr", files: files2.map((f) => ({ path: f.rel, size: f.size, urls: src.gh ? [jsd(f.path), raw(f.path)] : [jsd(f.path)] })) };
  } catch (e) {
    if (!src.gh || e.status !== 403) throw e;
  }
  const tree = await getJson(`${GITHUB_API}/repos/${src.gh}/git/trees/${ref}?recursive=1`, `the file tree of ${src.gh}@${ref.slice(0, 12)}`);
  if (tree.truncated) throw new InstallError(507, "Insufficient Storage", `${src.gh} has too many files for GitHub to list in one go`);
  const files = pick(tree.tree.filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size || 0 })));
  return { via: "GitHub", files: files.map((f) => ({ path: f.rel, size: f.size, urls: [raw(f.path)] })) };
}
async function download2(file) {
  let last;
  for (const url of file.urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetch(url);
      } catch (e) {
        last = new InstallError(503, "Service Unavailable", `couldn't download ${file.path}`);
        continue;
      }
      if (r.ok) return r.blob();
      last = new InstallError(r.status, r.statusText || "Error", `couldn't download ${file.path}`);
      if (r.status < 500 && r.status !== 429) break;
    }
  }
  throw last;
}
async function install(app, { bundled: bundled2 = true, onProgress = () => {
}, concurrency = 6 } = {}) {
  const src = app.install;
  const slug = slugOf(app);
  const root = `/apps/${slug}`;
  const entry = trimSlashes(src.entry || "index.html");
  const { via, files } = await listFiles(src);
  if (!files.length) throw new InstallError(404, "Not Found", `no files at ${sourceId(src)}`);
  if (!files.some((f) => f.path === entry)) throw new InstallError(404, "Not Found", `${entry} isn't in ${sourceId(src)}, so there's nothing to open`);
  const totalBytes = files.reduce((a, f) => a + f.size, 0);
  const progress = { done: 0, total: files.length, bytes: 0, totalBytes, file: "", via };
  onProgress({ ...progress });
  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  const queue = files.slice();
  try {
    const worker = async () => {
      while (queue.length) {
        const f = queue.shift();
        const blob = await download2(f);
        await fs.write(`${root}/${f.path}`, blob, { parents: true });
        progress.done++;
        progress.bytes += f.size;
        progress.file = f.path;
        onProgress({ ...progress });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  } catch (e) {
    queue.length = 0;
    await fs.rm(root, { recursive: true }).catch(() => {
    });
    throw e;
  }
  const wapp = {
    name: app.name,
    icon: app.icon || "\u{1F4E6}",
    entry: `fs:${root}/${entry}`,
    bundled: bundled2,
    size: bundled2 ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB (${fmtBytes(totalBytes)} of app, the rest is WOrS)` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString(),
    description: app.desc,
    store: { id: slug, source: sourceId(src), url: sourceUrl(src), license: app.license, via, files: files.length, bytes: totalBytes }
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}
async function uninstall(wappPath) {
  let w = null;
  try {
    w = await fs.readJson(wappPath);
  } catch {
  }
  await fs.rm(wappPath).catch((e) => {
    if (e.status !== 404) throw e;
  });
  if (w && typeof w.entry === "string" && w.entry.startsWith("fs:/apps/")) {
    const dir = "/apps/" + w.entry.slice("fs:/apps/".length).split("/")[0];
    await fs.rm(dir, { recursive: true }).catch(() => {
    });
  }
}
async function installedApps() {
  const out = [];
  for (const e of await fs.list("/apps").catch(() => [])) {
    if (!e.name.endsWith(".wapp")) continue;
    try {
      out.push({ path: `/apps/${e.name}`, wapp: await fs.readJson(`/apps/${e.name}`) });
    } catch {
    }
  }
  return out;
}

// apps/store/device.js
var h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
  return el;
};
function deviceSection(grid, { status, bundled: bundled2 }) {
  let installed2 = /* @__PURE__ */ new Map();
  const busy = /* @__PURE__ */ new Map();
  let filter = () => true;
  async function refresh() {
    installed2 = /* @__PURE__ */ new Map();
    for (const { path, wapp } of await installedApps()) {
      if (wapp.store && wapp.store.id && typeof wapp.entry === "string" && wapp.entry.startsWith("fs:")) installed2.set(wapp.store.id, { path, wapp });
    }
    render2();
  }
  function card(app) {
    const slug = slugOf(app);
    const have = installed2.get(slug);
    const outdated = have && have.wapp.store.source !== sourceId(app.install);
    const progress = busy.get(slug);
    const src = app.install;
    const where = src.gh ? `github.com/${src.gh}` : `npm: ${src.npm}`;
    const bar = h("div", { class: "progress", hidden: !progress }, h("i", { style: `width:${progress ? progress.pct : 0}%` }));
    const actions = h("div", { class: "actions" });
    const btn = (label, cls, fn, attrs = {}) => actions.append(h("button", { type: "button", class: cls, onclick: fn, ...attrs }, label));
    if (progress) {
      actions.append(h("span", { class: "size busy", role: "status" }, progress.text));
    } else if (have) {
      btn("Open", "primary", () => sdk_default.launch(have.path));
      if (outdated) btn("Update", "", () => doInstall(app, "Updated"));
      btn("Uninstall", "danger", () => doUninstall(app, have));
      actions.append(h("span", { class: "size" }, `Installed \xB7 ${fmtBytes(have.wapp.store.bytes || 0)}`));
    } else {
      btn("Install", "primary", () => doInstall(app, "Installed"), { "aria-label": `Install ${app.name}` });
      actions.append(h("span", { class: "size" }, app.size || ""));
    }
    return h(
      "div",
      { class: "card device", "data-slug": slug },
      h("div", { class: "ico" }, app.icon),
      h(
        "div",
        { class: "body" },
        h("div", { class: "cat" }, h("span", { class: "kind kind-device" }, "\u{1F4BE} Installs on your device"), " \xB7 ", app.category),
        h("h3", {}, app.name),
        h("p", {}, app.desc),
        h(
          "div",
          { class: "meta" },
          h("span", { class: "pill", title: `${app.name} is distributed under the ${app.license} license by its authors.` }, app.license),
          " ",
          h("a", { href: "#", title: sourceId(src), onclick: (e) => {
            e.preventDefault();
            sdk_default.run("browser", { url: sourceUrl(src) });
          } }, where)
        ),
        bar,
        actions
      )
    );
  }
  function render2(f) {
    if (f) filter = f;
    const list = INSTALLABLE.filter(filter);
    grid.replaceChildren(...list.map(card));
    if (!list.length) grid.append(h("p", { class: "muted none" }, "No installable apps match."));
  }
  async function doInstall(app, verb) {
    const slug = slugOf(app);
    busy.set(slug, { pct: 0, text: "Asking for the file list\u2026" });
    render2();
    const b = await bundled2();
    try {
      const p = await install(app, {
        bundled: b,
        onProgress: (x) => {
          const pct = x.totalBytes ? x.bytes / x.totalBytes * 100 : x.done / x.total * 100;
          const text = `${x.done}/${x.total} files \xB7 ${fmtBytes(x.bytes)} of ${fmtBytes(x.totalBytes)}`;
          busy.set(slug, { pct, text });
          const el = grid.querySelector(`[data-slug="${slug}"]`);
          if (el) {
            el.querySelector(".progress").hidden = false;
            el.querySelector(".progress i").style.width = pct.toFixed(1) + "%";
            const s = el.querySelector(".busy");
            if (s) s.textContent = text;
          }
          status(`GET ${x.via === "GitHub" ? "raw.githubusercontent.com" : "cdn.jsdelivr.net"} \u2026 PUT fs/apps/${slug}/${x.file}`);
        }
      });
      busy.delete(slug);
      await refresh();
      status(`${verb} ${app.name} to ${p} from ${sourceId(app.install)}${b ? ", with its own copy of WOrS (2.4 GB)" : ""}. It runs from your disk, offline. It's on your desktop.`);
    } catch (e) {
      busy.delete(slug);
      render2();
      status(`${app.name}: ${e.message}`);
    }
  }
  async function doUninstall(app, have) {
    try {
      await uninstall(have.path);
      status(`Uninstalled ${app.name}: DELETE ${have.path} and ${have.wapp.entry.slice(3).split("/").slice(0, 3).join("/")}/.`);
    } catch (e) {
      status(`${e.status || ""} ${e.message}`);
    }
    await refresh();
  }
  sdk_default.on((m) => {
    if (m.type === "fs-change" && m.machine === sdk_default.machine && /^\/apps\/[^/]+\.wapp$/.test(m.path || "") && !busy.size) refresh();
  });
  return { refresh, render: render2 };
}

// apps/store/apps/store/index.html.js
sdk_default.applyTheme("store");
var $ = (id) => document.getElementById(id);
var cat = "All";
var kind = "all";
var installed = /* @__PURE__ */ new Map();
var resolve = (a) => a.url === "self" ? `${base}index.html?m=wors-in-wors` : a.url;
async function loadInstalled() {
  installed = /* @__PURE__ */ new Map();
  for (const e of await fs.list("/apps").catch(() => [])) {
    if (!e.name.endsWith(".wapp")) continue;
    try {
      const w = await fs.readJson(`/apps/${e.name}`);
      installed.set(w.entry, `/apps/${e.name}`);
    } catch {
    }
  }
}
async function bundled() {
  return !/--wapp-mode:\s*shared/.test(await fs.read("/etc/kernel.css").catch(() => ""));
}
function render() {
  const q = $("q").value.trim().toLowerCase();
  device.render((a) => !q || (a.name + " " + a.desc + " " + a.category + " " + a.license).toLowerCase().includes(q));
  $("deviceSection").hidden = kind === "web";
  $("webSection").hidden = kind === "device";
  const list = CATALOG.filter((a) => (cat === "All" || a.category === cat) && (!q || (a.name + " " + a.desc).toLowerCase().includes(q)));
  $("grid").replaceChildren(...list.map((a) => {
    const url = resolve(a);
    const wapp = installed.get(url);
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `<div class="ico"></div><div class="body"><div class="cat"><span class="kind kind-web">\u{1F310} Opens a website</span> \xB7 <span></span></div><h3></h3><p></p><div class="actions"></div></div>`;
    card.querySelector(".ico").textContent = a.icon;
    card.querySelector(".cat span:last-child").textContent = a.category;
    card.querySelector("h3").textContent = a.name;
    card.querySelector("p").textContent = a.desc;
    const actions = card.querySelector(".actions");
    const btn = (label, cls, fn) => {
      const b = document.createElement("button");
      b.textContent = label;
      if (cls) b.className = cls;
      b.onclick = fn;
      actions.append(b);
      return b;
    };
    if (wapp) {
      btn("Open", "primary", () => sdk_default.launch(wapp));
      btn("Uninstall", "danger", async () => {
        await fs.rm(wapp);
        await loadInstalled();
        render();
        $("status").textContent = `Uninstalled ${a.name}.`;
      });
    } else {
      btn("Install", "primary", async () => {
        const b = await bundled();
        const p = await sdk_default.installUrl(a.name, url, { icon: a.icon, bundled: b });
        await loadInstalled();
        render();
        $("status").textContent = `Installed ${a.name} to ${p}${b ? " with its own copy of WOrS (2.4 GB)." : "."} It's on your desktop.`;
      });
      btn("Try", "", () => sdk_default.run("browser", { url }));
    }
    const size = document.createElement("span");
    size.className = "size";
    size.textContent = wapp ? "Installed" : "2.4 GB";
    actions.append(size);
    return card;
  }));
  if (!list.length) $("grid").innerHTML = `<p class="muted" style="padding:0 18px">No apps match. You could build one: it's just a web app.</p>`;
}
for (const c of ["All", ...CATEGORIES]) {
  const b = document.createElement("button");
  b.textContent = c;
  b.classList.toggle("active", c === cat);
  b.onclick = () => {
    cat = c;
    document.querySelectorAll(".filters button").forEach((x) => x.classList.toggle("active", x === b));
    render();
  };
  $("filters").append(b);
}
for (const b of document.querySelectorAll("#kinds [data-kind]")) {
  b.onclick = () => {
    kind = b.dataset.kind;
    document.querySelectorAll("#kinds [data-kind]").forEach((x) => x.classList.toggle("active", x === b));
    render();
  };
}
var device = deviceSection($("device"), { status: (t) => {
  $("status").textContent = t;
}, bundled });
$("q").addEventListener("input", render);
$("ownInstall").onclick = async () => {
  let url = $("ownUrl").value.trim();
  if (!url) return;
  if (!/^https?:\/\//.test(url)) url = "https://" + url;
  let name = $("ownName").value.trim();
  if (!name) {
    try {
      name = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return alert("That is not a URL.");
    }
  }
  const p = await sdk_default.installUrl(name, url, { bundled: await bundled() });
  $("status").textContent = `Installed ${name} (${p}). If it opens blank, that site refuses to be embedded.`;
  $("ownUrl").value = $("ownName").value = "";
};
$("ownFiles").onclick = () => sdk_default.run("files", { path: "/home/user/Downloads" });
sdk_default.on((m) => {
  if (m.type === "fs-change" && m.machine === sdk_default.machine && [m.path, m.to].some((p) => /^\/apps(\/[^/]+\.wapp)?$/.test(p || ""))) loadInstalled().then(render);
});
await loadInstalled();
render();
await device.refresh();

})().catch(error => console.error('WOrS application failed', error));
