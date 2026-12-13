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

// apps/clock/clock.js
sdk_default.applyTheme("clock");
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
var pad = (n) => String(n).padStart(2, "0");
var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
var Intl_ = globalThis.Intl;
var CONFIG = "/home/user/.config/clock/clock.json";
var cfg = { h24: false, zones: ["Europe/London", "Asia/Tokyo"], alarms: [], timer: null };
async function loadCfg() {
  try {
    cfg = { ...cfg, ...await fs.readJson(CONFIG) };
  } catch {
  }
}
var saving = Promise.resolve();
function saveCfg() {
  saving = saving.then(() => fs.write(CONFIG, JSON.stringify(cfg, null, 2), { parents: true })).catch((e) => {
    $("status").textContent = `${e.status} ${e.message}`;
  });
  return saving;
}
function fmt(hh, mm, ss) {
  if (cfg.h24) return `${pad(hh)}:${pad(mm)}${ss != null ? ":" + pad(ss) : ""}`;
  return `${hh % 12 || 12}:${pad(mm)}${ss != null ? ":" + pad(ss) : ""}`;
}
var ampm = (hh) => cfg.h24 ? "" : hh < 12 ? "AM" : "PM";
var tab = "clock";
for (const b of document.querySelectorAll("[data-tab]")) {
  b.onclick = () => {
    tab = b.dataset.tab;
    document.querySelectorAll("[data-tab]").forEach((x) => {
      x.classList.toggle("active", x === b);
      x.setAttribute("aria-selected", String(x === b));
    });
    document.querySelectorAll(".pane").forEach((p) => {
      p.hidden = p.id !== tab;
    });
  };
}
function zoneParts(zone, now) {
  const f = new Intl_.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const m = String(f.format(now)).match(/(\d+)\/(\d+)\/(\d+),?\s+(\d+):(\d+)/);
  return m ? { y: +m[3], mo: +m[1], d: +m[2], hh: +m[4] % 24, mm: +m[5] } : null;
}
var cityOf = (zone) => zone.split("/").pop().replace(/_/g, " ");
function renderWorld() {
  const now = Date.now();
  const local = new Date(now);
  const localDay = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  const localMin = local.getHours() * 60 + local.getMinutes();
  const rows = cfg.zones.map((zone) => {
    let p = null;
    try {
      p = Intl_ && zoneParts(zone, now);
    } catch {
      p = null;
    }
    let rel = "Unknown timezone";
    let time = "--:--";
    if (p) {
      const diffMin = Math.round((Date.UTC(p.y, p.mo - 1, p.d) - localDay) / 6e4 + (p.hh * 60 + p.mm) - localMin);
      const hrs = diffMin / 60;
      const dayWord = Date.UTC(p.y, p.mo - 1, p.d) > localDay ? "Tomorrow" : Date.UTC(p.y, p.mo - 1, p.d) < localDay ? "Yesterday" : "Today";
      rel = `${dayWord}, ${hrs === 0 ? "same time" : `${hrs > 0 ? "+" : "\u2212"}${Math.abs(hrs) % 1 ? Math.abs(hrs).toFixed(1) : Math.abs(hrs)} h`}`;
      time = `${fmt(p.hh, p.mm)} ${ampm(p.hh)}`.trim();
    }
    return h(
      "div",
      { class: "item" },
      h("div", { class: "main" }, h("div", { class: "l" }, `${cityOf(zone)} \xB7 ${rel}`), h("div", { class: "t" }, time)),
      h("button", { type: "button", "aria-label": `Remove ${cityOf(zone)}`, title: "Remove", onclick: () => {
        cfg.zones = cfg.zones.filter((z) => z !== zone);
        saveCfg();
        renderWorld();
      } }, "\xD7")
    );
  });
  $("world").replaceChildren(...rows.length ? rows : [h("p", { class: "empty" }, "No other cities. It is the same time everywhere you care about.")]);
}
function tickClock() {
  const d = /* @__PURE__ */ new Date();
  $("now").replaceChildren(fmt(d.getHours(), d.getMinutes(), d.getSeconds()), ampm(d.getHours()) ? h("small", {}, ampm(d.getHours())) : "");
  $("today").textContent = `${LONG_DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  if (d.getSeconds() === 0 || !$("world").childElementCount) renderWorld();
}
$("now").title = "Click to switch between 12- and 24-hour time";
$("now").style.cursor = "pointer";
$("now").onclick = () => {
  cfg.h24 = !cfg.h24;
  saveCfg();
  tickClock();
  renderWorld();
  renderAlarms();
};
var zones = [];
try {
  const list = Intl_.supportedValuesOf("timeZone");
  for (let i = 0; i < list.length; i++) zones.push(String(list[i]));
} catch {
  zones = ["UTC", "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Australia/Sydney"];
}
$("zones").replaceChildren(...zones.map((z) => h("option", { value: z }, cityOf(z))));
function addZone() {
  const q = $("zone").value.trim();
  if (!q) return;
  const want = q.toLowerCase().replace(/\s+/g, "_");
  const zone = zones.find((z) => z.toLowerCase() === want) || zones.find((z) => z.toLowerCase().split("/").pop() === want) || zones.find((z) => z.toLowerCase().includes(want));
  if (!zone) {
    $("status").textContent = `404 Not Found: no timezone called "${q}". Try a big city nearby, the way timezones do.`;
    return;
  }
  if (!cfg.zones.includes(zone)) cfg.zones.push(zone);
  $("zone").value = "";
  $("status").textContent = `Added ${cityOf(zone)} (${zone}).`;
  saveCfg();
  renderWorld();
}
$("addZone").onclick = addZone;
$("zone").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addZone();
});
var beepUrl = null;
function beep() {
  if (!beepUrl) {
    const rate = 8e3, n = rate;
    const bytes = new Uint8Array(44 + n);
    const dv = new DataView(bytes.buffer);
    const str = (o, s) => {
      for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i);
    };
    str(0, "RIFF");
    dv.setUint32(4, 36 + n, true);
    str(8, "WAVEfmt ");
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true);
    dv.setUint32(28, rate, true);
    dv.setUint16(32, 1, true);
    dv.setUint16(34, 8, true);
    str(36, "data");
    dv.setUint32(40, n, true);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const on2 = t < 0.6 && t % 0.2 < 0.12;
      bytes[44 + i] = on2 ? 128 + Math.round(70 * Math.sin(2 * Math.PI * 880 * t)) : 128;
    }
    beepUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  }
  return beepUrl;
}
var audio = h("audio", { loop: true });
document.body.append(audio);
var ringing = 0;
function startRinging() {
  ringing++;
  audio.src = beep();
  const p = audio.play();
  if (p && p.catch) p.catch(() => {
    $("status").textContent = "The browser blocked the sound until you click something in Clock. The notification will have to do.";
  });
}
function stopRinging() {
  ringing = Math.max(0, ringing - 1);
  if (!ringing) audio.pause();
}
var dayBoxes = DAYS.map((d, i) => h("label", { title: LONG_DAYS[i] }, h("input", { type: "checkbox", value: String(i), "aria-label": LONG_DAYS[i] }), d[0] + d[1]));
$("alarmDays").replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((i) => dayBoxes[i]));
var ringingAlarms = /* @__PURE__ */ new Set();
function repeatText(days) {
  if (!days || !days.length) return "Once";
  if (days.length === 7) return "Every day";
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return "Weekdays";
  if (days.length === 2 && days.includes(0) && days.includes(6)) return "Weekends";
  return [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => DAYS[d]).join(", ");
}
function renderAlarms() {
  const sorted = [...cfg.alarms].sort((a, b) => a.time.localeCompare(b.time));
  $("alarmList").replaceChildren(...sorted.length ? sorted.map((a) => {
    const [hh, mm] = a.time.split(":").map(Number);
    const isRinging = ringingAlarms.has(a.id);
    const toggle = h("input", { type: "checkbox", class: "switch", checked: a.on, "aria-label": `Alarm ${a.time} on` });
    toggle.addEventListener("change", () => {
      a.on = toggle.checked;
      saveCfg();
      renderAlarms();
    });
    return h(
      "div",
      { class: `item${a.on ? "" : " off"}${isRinging ? " ringing" : ""}`, "data-alarm": a.id },
      h("div", { class: "main" }, h("div", { class: "t" }, `${fmt(hh, mm)} ${ampm(hh)}`.trim()), h("div", { class: "l" }, [a.label, repeatText(a.days)].filter(Boolean).join(" \xB7 "))),
      isRinging ? [
        h("button", { type: "button", onclick: () => snooze(a) }, "Snooze"),
        h("button", { type: "button", class: "primary", onclick: () => dismiss(a) }, "Stop")
      ] : [
        toggle,
        h("button", { type: "button", "aria-label": `Delete alarm ${a.time}`, title: "Delete", onclick: () => {
          cfg.alarms = cfg.alarms.filter((x) => x !== a);
          saveCfg();
          renderAlarms();
        } }, "\xD7")
      ]
    );
  }) : [h("p", { class: "empty" }, "No alarms. You wake up naturally, like some kind of animal.")]);
}
$("addAlarm").onclick = () => {
  const time = $("alarmTime").value;
  if (!/^\d{2}:\d{2}$/.test(time)) {
    $("status").textContent = "400 Bad Request: that is not a time.";
    return;
  }
  const days = dayBoxes.filter((l) => l.querySelector("input").checked).map((l) => +l.querySelector("input").value);
  cfg.alarms.push({ id: Date.now().toString(36), time, label: $("alarmLabel").value.trim(), days, on: true });
  $("alarmLabel").value = "";
  dayBoxes.forEach((l) => {
    l.querySelector("input").checked = false;
  });
  saveCfg();
  renderAlarms();
  $("status").textContent = `Alarm set for ${time}${days.length ? ", " + repeatText(days).toLowerCase() : ""}.`;
};
function ring(a) {
  if (ringingAlarms.has(a.id)) return;
  ringingAlarms.add(a.id);
  startRinging();
  sdk_default.notify("\u23F0 " + (a.label || "Alarm"), `It's ${a.time}.`, "\u23F0").catch(() => {
  });
  tab !== "alarms" && document.querySelector('[data-tab="alarms"]').click();
  renderAlarms();
}
function dismiss(a) {
  ringingAlarms.delete(a.id);
  stopRinging();
  if (a.snoozeOf) cfg.alarms = cfg.alarms.filter((x) => x !== a);
  else if (!a.days || !a.days.length) a.on = false;
  saveCfg();
  renderAlarms();
}
function snooze(a) {
  const t = new Date(Date.now() + 9 * 6e4);
  dismiss(a);
  cfg.alarms.push({ id: Date.now().toString(36), time: `${pad(t.getHours())}:${pad(t.getMinutes())}`, label: `${a.label || "Alarm"} (snoozed)`, days: [], on: true, snoozeOf: a.id });
  saveCfg();
  renderAlarms();
}
var lastMinute = "";
function checkAlarms() {
  const d = /* @__PURE__ */ new Date();
  const key = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (key === lastMinute) return;
  lastMinute = key;
  for (const a of cfg.alarms) {
    if (!a.on || a.time !== key) continue;
    if (a.days && a.days.length && !a.days.includes(d.getDay())) continue;
    ring(a);
  }
}
var timerTotal = 3e5;
var timerLeft = 3e5;
var timerEnd = 0;
var timerDone = false;
var CIRC = 289.03;
var hms = (ms, tenths = false) => {
  const s = Math.max(0, tenths ? ms / 1e3 : Math.ceil(ms / 1e3));
  const hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = Math.floor(s % 60);
  return `${hh ? hh + ":" + pad(mm) : mm}:${pad(ss)}${tenths ? "." + pad(Math.floor(ms % 1e3 / 10)) : ""}`;
};
function readTimerInputs() {
  const v = (id, max) => Math.min(max, Math.max(0, Math.floor(+$(id).value || 0)));
  return (v("tH", 99) * 3600 + v("tM", 59) * 60 + v("tS", 59)) * 1e3;
}
function renderTimer() {
  const left = timerEnd ? timerEnd - Date.now() : timerLeft;
  $("timerOut").textContent = timerDone ? "Time's up" : hms(left);
  $("arc").setAttribute("stroke-dashoffset", String(timerTotal ? CIRC * (1 - Math.max(0, left) / timerTotal) : 0));
  $("timerGo").textContent = timerDone ? "Stop" : timerEnd ? "Pause" : timerLeft < timerTotal ? "Resume" : "Start";
  $("timerSet").hidden = !!timerEnd || timerLeft < timerTotal || timerDone;
  $("presets").hidden = $("timerSet").hidden;
}
function persistTimer() {
  cfg.timer = timerEnd ? { end: timerEnd, total: timerTotal } : null;
  saveCfg();
}
$("timerGo").onclick = () => {
  if (timerDone) {
    timerDone = false;
    stopRinging();
    timerLeft = timerTotal;
  } else if (timerEnd) {
    timerLeft = timerEnd - Date.now();
    timerEnd = 0;
  } else {
    if (timerLeft === timerTotal) {
      timerTotal = timerLeft = readTimerInputs();
    }
    if (timerLeft <= 0) {
      $("status").textContent = "416 Range Not Satisfiable: a timer needs more than zero seconds.";
      return;
    }
    timerEnd = Date.now() + timerLeft;
  }
  persistTimer();
  renderTimer();
};
$("timerReset").onclick = () => {
  if (timerDone) stopRinging();
  timerDone = false;
  timerEnd = 0;
  timerTotal = timerLeft = readTimerInputs();
  persistTimer();
  renderTimer();
};
for (const [label, min] of [["1 min", 1], ["3 min", 3], ["5 min", 5], ["10 min", 10], ["25 min", 25], ["1 hour", 60]]) {
  $("presets").append(h("button", { type: "button", onclick: () => {
    $("tH").value = String(Math.floor(min / 60));
    $("tM").value = String(min % 60);
    $("tS").value = "0";
    timerTotal = timerLeft = min * 6e4;
    renderTimer();
  } }, label));
}
for (const id of ["tH", "tM", "tS"]) $(id).addEventListener("input", () => {
  if (!timerEnd) {
    timerTotal = timerLeft = readTimerInputs();
    renderTimer();
  }
});
function tickTimer() {
  if (!timerEnd) return;
  if (Date.now() >= timerEnd) {
    timerEnd = 0;
    timerLeft = 0;
    timerDone = true;
    persistTimer();
    startRinging();
    sdk_default.notify("\u23F2\uFE0F Time's up", `Your ${hms(timerTotal)} timer is done.`, "\u23F2\uFE0F").catch(() => {
    });
    if (tab !== "timer") document.querySelector('[data-tab="timer"]').click();
  }
  renderTimer();
}
var swStart = 0;
var swAcc = 0;
var laps = [];
var swNow = () => swAcc + (swStart ? performance.now() - swStart : 0);
function renderSw() {
  $("swOut").textContent = hms(swNow(), true);
  $("swGo").textContent = swStart ? "Stop" : swAcc ? "Resume" : "Start";
  $("swLap").disabled = !swStart;
}
$("swGo").onclick = () => {
  if (swStart) {
    swAcc += performance.now() - swStart;
    swStart = 0;
  } else swStart = performance.now();
  renderSw();
};
$("swReset").onclick = () => {
  swStart = 0;
  swAcc = 0;
  laps = [];
  $("laps").tBodies[0].replaceChildren();
  renderSw();
};
$("swLap").onclick = () => {
  const total = swNow();
  const split = total - (laps.length ? laps[laps.length - 1] : 0);
  laps.push(total);
  $("laps").tBodies[0].prepend(h("tr", {}, h("td", {}, String(laps.length)), h("td", {}, hms(split, true)), h("td", {}, hms(total, true))));
};
await loadCfg();
if (cfg.timer && cfg.timer.end) {
  timerTotal = cfg.timer.total;
  if (cfg.timer.end > Date.now()) timerEnd = cfg.timer.end;
  else {
    timerLeft = timerTotal;
    cfg.timer = null;
    $("status").textContent = "A timer finished while Clock was closed. It rang in an empty room.";
    saveCfg();
  }
}
if (sdk_default.args.tab) document.querySelector(`[data-tab="${sdk_default.args.tab}"]`)?.click();
tickClock();
renderWorld();
renderAlarms();
renderTimer();
renderSw();
setInterval(() => {
  tickClock();
  checkAlarms();
  tickTimer();
}, 250);
setInterval(() => {
  if (swStart) renderSw();
}, 47);

})().catch(error => console.error('WOrS application failed', error));
