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
  async write(p, data2, { parents = false } = {}) {
    const headers = {};
    if (parents) headers["X-WOrS-Parents"] = "1";
    if (typeof data2 === "string") headers["Content-Type"] = "text/plain; charset=utf-8";
    return must(req("PUT", "fs" + enc(norm(p)), { body: data2 instanceof Blob || typeof data2 === "string" || data2 instanceof ArrayBuffer || ArrayBuffer.isView(data2) ? data2 : JSON.stringify(data2, null, 2), headers }));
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
    const data2 = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + csize);
    let bytes;
    if (method === 0) bytes = data2;
    else if (method === 8) bytes = new Uint8Array(await new Response(new Blob([data2]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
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
    const data2 = new Uint8Array(await f.blob.arrayBuffer());
    const crc = crc32(data2);
    let comp = new Uint8Array(await new Response(new Blob([data2]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    let method = 8;
    if (comp.length >= data2.length) {
      comp = data2;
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
    lh.setUint32(22, data2.length, true);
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
    ch.setUint32(24, data2.length, true);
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
async function installFiles(appName, files, { icon = "\u{1F4E6}", bundled = true } = {}) {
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
    bundled,
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}
async function installUrl(appName, url, { icon = "\u{1F30D}", bundled = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const wapp = { name: appName, icon, entry: url, bundled, size: bundled ? "2.4 GB" : "0 B (it lives on someone else's computer)", installed: (/* @__PURE__ */ new Date()).toISOString() };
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
  return new Promise((resolve) => {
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
      resolve(ok ? input.value : null);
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

// apps/weather/weather.js
sdk_default.applyTheme("weather");
var $ = (id) => document.getElementById(id);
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
var GEO = "https://geocoding-api.open-meteo.com/v1/search";
var API = "https://api.open-meteo.com/v1/forecast";
var CONFIG = "/home/user/.config/weather/places.json";
var CACHE = "/home/user/.cache/weather";
var cfg = { places: [], current: 0, unit: "C" };
var data = null;
var WMO = {
  0: ["Clear", "\u2600\uFE0F", "\u{1F319}"],
  1: ["Mostly clear", "\u{1F324}\uFE0F", "\u{1F319}"],
  2: ["Partly cloudy", "\u26C5", "\u2601\uFE0F"],
  3: ["Overcast", "\u2601\uFE0F", "\u2601\uFE0F"],
  45: ["Fog", "\u{1F32B}\uFE0F"],
  48: ["Freezing fog", "\u{1F32B}\uFE0F"],
  51: ["Light drizzle", "\u{1F326}\uFE0F", "\u{1F327}\uFE0F"],
  53: ["Drizzle", "\u{1F326}\uFE0F", "\u{1F327}\uFE0F"],
  55: ["Heavy drizzle", "\u{1F327}\uFE0F"],
  56: ["Freezing drizzle", "\u{1F327}\uFE0F"],
  57: ["Freezing drizzle", "\u{1F327}\uFE0F"],
  61: ["Light rain", "\u{1F326}\uFE0F", "\u{1F327}\uFE0F"],
  63: ["Rain", "\u{1F327}\uFE0F"],
  65: ["Heavy rain", "\u{1F327}\uFE0F"],
  66: ["Freezing rain", "\u{1F327}\uFE0F"],
  67: ["Freezing rain", "\u{1F327}\uFE0F"],
  71: ["Light snow", "\u{1F328}\uFE0F"],
  73: ["Snow", "\u{1F328}\uFE0F"],
  75: ["Heavy snow", "\u2744\uFE0F"],
  77: ["Snow grains", "\u{1F328}\uFE0F"],
  80: ["Showers", "\u{1F326}\uFE0F", "\u{1F327}\uFE0F"],
  81: ["Showers", "\u{1F327}\uFE0F"],
  82: ["Violent showers", "\u26C8\uFE0F"],
  85: ["Snow showers", "\u{1F328}\uFE0F"],
  86: ["Snow showers", "\u{1F328}\uFE0F"],
  95: ["Thunderstorm", "\u26C8\uFE0F"],
  96: ["Thunderstorm, hail", "\u26C8\uFE0F"],
  99: ["Thunderstorm, hail", "\u26C8\uFE0F"]
};
var SKY = { clear: "#f5a623", cloud: "#7d8aa5", rain: "#3d6bfd", snow: "#9ed8ff", storm: "#7b2cbf", fog: "#8a8f99", night: "#24306e" };
var wmo = (code, day = 1) => {
  const w = WMO[code] || ["Weather", "\u{1F321}\uFE0F"];
  return { text: w[0], icon: !day && w[2] || w[1] };
};
var skyFor = (code, day) => !day && code <= 2 ? SKY.night : code <= 1 ? SKY.clear : code <= 3 ? SKY.cloud : code <= 48 ? SKY.fog : code >= 95 ? SKY.storm : code >= 71 && code <= 77 || code >= 85 ? SKY.snow : SKY.rain;
var temp = (c) => c == null ? "\u2013" : `${Math.round(cfg.unit === "F" ? c * 9 / 5 + 32 : c)}\xB0`;
var wind = (kmh) => cfg.unit === "F" ? `${Math.round(kmh / 1.609)} mph` : `${Math.round(kmh)} km/h`;
var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var hourLabel = (iso) => {
  const hh = +iso.slice(11, 13);
  return cfg.unit === "F" ? `${hh % 12 || 12} ${hh < 12 ? "AM" : "PM"}` : `${String(hh).padStart(2, "0")}:00`;
};
var placeName = (p) => [p.name, p.admin && p.admin !== p.name ? p.admin : "", p.country].filter(Boolean).join(", ");
var cacheFile = (p) => `${CACHE}/${p.lat.toFixed(2)},${p.lon.toFixed(2)}.json`;
async function loadCfg() {
  try {
    cfg = { ...cfg, ...await fs.readJson(CONFIG) };
  } catch {
  }
}
var saveCfg = () => fs.write(CONFIG, JSON.stringify(cfg, null, 2), { parents: true }).catch(() => {
});
async function getJson(url) {
  let r;
  try {
    r = await fetch(url);
  } catch {
    throw Object.assign(new Error("503 Service Unavailable: no network, or Open-Meteo is unreachable."), { offline: true });
  }
  if (!r.ok) {
    let reason = "";
    try {
      reason = JSON.parse(await r.text()).reason || "";
    } catch {
    }
    throw new Error(`${r.status} ${r.statusText}${reason ? ": " + reason : ""}`);
  }
  return JSON.parse(await r.text());
}
function renderPlaces() {
  $("place").replaceChildren(...cfg.places.map((p, i) => h("option", { value: String(i), selected: i === cfg.current }, p.name)));
  $("place").hidden = $("remove").hidden = !cfg.places.length;
  $("uC").classList.toggle("active", cfg.unit === "C");
  $("uF").classList.toggle("active", cfg.unit === "F");
}
function addPlace(p) {
  let i = cfg.places.findIndex((x) => Math.abs(x.lat - p.lat) < 0.01 && Math.abs(x.lon - p.lon) < 0.01);
  if (i < 0) {
    cfg.places.push(p);
    i = cfg.places.length - 1;
  }
  cfg.current = i;
  saveCfg();
  renderPlaces();
  refresh();
}
var searchTimer = 0;
async function search() {
  const q = $("q").value.trim();
  if (q.length < 2) {
    $("results").hidden = true;
    return;
  }
  try {
    const j = await getJson(`${GEO}?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
    const list = j.results || [];
    $("results").replaceChildren(...list.length ? list.map((r) => h("button", {
      type: "button",
      onclick: () => {
        $("q").value = "";
        $("results").hidden = true;
        addPlace({ name: r.name, admin: r.admin1 || "", country: r.country || "", lat: r.latitude, lon: r.longitude });
      }
    }, r.name, " ", h("span", { class: "muted" }, [r.admin1, r.country].filter(Boolean).join(", ")))) : [h("div", { class: "muted", style: "padding:8px 10px" }, `404 Not Found: nowhere called "${q}".`)]);
    $("results").hidden = false;
  } catch (e) {
    $("status").textContent = e.message;
  }
}
$("q").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(search, 300);
});
$("q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    clearTimeout(searchTimer);
    search().then(() => $("results").querySelector("button")?.click());
  }
  if (e.key === "Escape") $("results").hidden = true;
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".search")) $("results").hidden = true;
});
$("place").onchange = () => {
  cfg.current = +$("place").value;
  saveCfg();
  refresh();
};
$("remove").onclick = () => {
  const p = cfg.places[cfg.current];
  if (!p || !confirm(`Forget ${p.name}?`)) return;
  cfg.places.splice(cfg.current, 1);
  cfg.current = 0;
  saveCfg();
  renderPlaces();
  refresh();
};
$("locate").onclick = () => {
  if (!navigator.geolocation) {
    $("status").textContent = "501 Not Implemented: this browser has no geolocation.";
    return;
  }
  $("status").textContent = "Asking the browser where you are\u2026";
  navigator.geolocation.getCurrentPosition(
    (pos) => addPlace({ name: "My location", admin: "", country: "", lat: pos.coords.latitude, lon: pos.coords.longitude }),
    (err) => {
      $("status").textContent = err.code === 1 ? "403 Forbidden: location permission was denied. Search for a city instead." : `504 Gateway Timeout: couldn't find you (${err.message}).`;
    },
    { timeout: 15e3, maximumAge: 6e5 }
  );
};
$("uC").onclick = () => {
  cfg.unit = "C";
  saveCfg();
  renderPlaces();
  render();
};
$("uF").onclick = () => {
  cfg.unit = "F";
  saveCfg();
  renderPlaces();
  render();
};
$("refresh").onclick = () => refresh();
async function refresh() {
  const p = cfg.places[cfg.current];
  if (!p) {
    data = null;
    render();
    return;
  }
  try {
    data = await fs.readJson(cacheFile(p));
    render();
  } catch {
    data = null;
    render();
  }
  const url = `${API}?latitude=${p.lat}&longitude=${p.lon}&timezone=auto&forecast_days=7&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day,precipitation&hourly=temperature_2m,weather_code,precipitation_probability,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset`;
  $("status").textContent = `GET ${API.replace("https://", "")} \u2026`;
  try {
    const j = await getJson(url);
    j.fetched = Date.now();
    data = j;
    render();
    $("status").textContent = `200 OK \xB7 updated ${(/* @__PURE__ */ new Date()).toTimeString().slice(0, 5)} \xB7 saved to ${cacheFile(p)}`;
    await fs.write(cacheFile(p), JSON.stringify(j), { parents: true });
  } catch (e) {
    $("status").textContent = data ? `${e.message} Showing the forecast from ${new Date(data.fetched).toString().slice(0, 21)}.` : e.message;
    if (!data) render(e.message);
  }
}
function render(error) {
  const main = $("main");
  const p = cfg.places[cfg.current];
  if (!p) {
    main.replaceChildren(h(
      "div",
      { class: "empty" },
      h("div", { class: "big" }, "\u{1F326}\uFE0F"),
      h("p", {}, "Search for a city, or press \u{1F4CD} to use your location."),
      h("p", { class: "credit" }, "Forecasts from Open-Meteo. Your searches and coordinates go to open-meteo.com, which is the price of knowing whether to bring a coat.")
    ));
    return;
  }
  if (!data) {
    main.replaceChildren(h("div", { class: "empty" }, h("div", { class: "big" }, error ? "\u{1F4E1}" : "\u23F3"), h("p", {}, error || `Asking the sky about ${p.name}\u2026`)));
    return;
  }
  const c = data.current;
  const w = wmo(c.weather_code, c.is_day);
  const d = data.daily;
  main.style.setProperty("--sky", skyFor(c.weather_code, c.is_day));
  const nowHour = c.time.slice(0, 13);
  let start = data.hourly.time.findIndex((t) => t.slice(0, 13) === nowHour);
  if (start < 0) start = 0;
  const hours = [];
  for (let i = start; i < Math.min(start + 24, data.hourly.time.length); i++) {
    const hw = wmo(data.hourly.weather_code[i], data.hourly.is_day[i]);
    const pp = data.hourly.precipitation_probability[i];
    hours.push(h("div", { class: "hour", title: hw.text }, h("div", {}, i === start ? "Now" : hourLabel(data.hourly.time[i])), h("div", { class: "i" }, hw.icon), h("div", { class: "tt" }, temp(data.hourly.temperature_2m[i])), h("div", { class: "p" }, pp >= 10 ? `${pp}%` : "")));
  }
  const lo = Math.min(...d.temperature_2m_min), hi = Math.max(...d.temperature_2m_max);
  const days = d.time.map((t, i) => {
    const dw = wmo(d.weather_code[i]);
    const date = new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10));
    const left = (d.temperature_2m_min[i] - lo) / (hi - lo || 1) * 100;
    const width = (d.temperature_2m_max[i] - d.temperature_2m_min[i]) / (hi - lo || 1) * 100;
    return h(
      "div",
      { class: "day", title: dw.text },
      h("span", {}, i === 0 ? "Today" : DAYS[date.getDay()] + (main.clientWidth > 560 ? ` ${date.getDate()}` : "")),
      h("span", { class: "i" }, dw.icon),
      h("span", { class: "lo" }, temp(d.temperature_2m_min[i])),
      h("div", { class: "bar" }, h("i", { style: `left:${left}%;width:${Math.max(width, 3)}%` })),
      h("span", {}, temp(d.temperature_2m_max[i])),
      h("span", { class: "p" }, d.precipitation_probability_max[i] >= 10 ? `\u{1F4A7}${d.precipitation_probability_max[i]}%` : "")
    );
  });
  const age = Date.now() - (data.fetched || 0);
  main.replaceChildren(
    h(
      "div",
      { class: "now" },
      h("div", { class: "icon", "aria-hidden": "true" }, w.icon),
      h("div", {}, h("div", { class: "temp" }, temp(c.temperature_2m)), h("div", { class: "desc" }, w.text), h("div", { class: "where" }, placeName(p))),
      h(
        "div",
        { class: "facts" },
        h("span", {}, "Feels like"),
        h("span", {}, temp(c.apparent_temperature)),
        h("span", {}, "High / low"),
        h("span", {}, `${temp(d.temperature_2m_max[0])} / ${temp(d.temperature_2m_min[0])}`),
        h("span", {}, "Humidity"),
        h("span", {}, `${c.relative_humidity_2m}%`),
        h("span", {}, "Wind"),
        h("span", {}, wind(c.wind_speed_10m)),
        h("span", {}, "Sunrise"),
        h("span", {}, d.sunrise[0].slice(11)),
        h("span", {}, "Sunset"),
        h("span", {}, d.sunset[0].slice(11))
      )
    ),
    h("section", {}, h("h2", {}, "Next 24 hours"), h("div", { class: "hours" }, hours)),
    h("section", {}, h("h2", {}, "7 days"), h("div", { class: "days" }, days)),
    h(
      "p",
      { class: "credit" },
      age > 3 * 36e5 ? `\u26A0\uFE0F This forecast is ${Math.round(age / 36e5)} hours old. ` : "",
      "Weather data by ",
      h("a", { href: "#", onclick: (e) => {
        e.preventDefault();
        sdk_default.open("https://open-meteo.com/");
      } }, "Open-Meteo.com"),
      " (CC BY 4.0)."
    )
  );
}
await loadCfg();
renderPlaces();
if (sdk_default.args.q) {
  $("q").value = sdk_default.args.q;
  search();
}
await refresh();
setInterval(() => {
  if (cfg.places.length && Date.now() - (data?.fetched || 0) > 30 * 6e4) refresh();
}, 6e4);

})().catch(error => console.error('WOrS application failed', error));
