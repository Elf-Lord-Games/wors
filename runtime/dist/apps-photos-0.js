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
async function req(method, path2, { body, headers = {} } = {}) {
  const h = { ...headers };
  let b = body;
  if (b !== void 0 && b !== null && typeof b === "object" && !(b instanceof Blob) && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b) && !(b instanceof FormData)) {
    b = JSON.stringify(b);
    h["Content-Type"] = h["Content-Type"] || "application/json";
  }
  if (sudoNext) h["X-WOrS-Sudo"] = "please";
  const url = /^[a-z]+:/i.test(path2) ? path2 : prefix + path2.replace(/^\//, "");
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(url, { method, body: b, headers: h, cache: "no-store" });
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
var shellPath = (path2) => path2.replace(/([\s\\'"|>])/g, "\\$1");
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

// apps/photos/apps/photos/index.html.js
sdk_default.applyTheme("photos");
var $ = (id) => document.getElementById(id);
var path = sdk_default.args.path ? norm(sdk_default.args.path) : null;
var siblings = [];
var zoom = 1;
var rot = 0;
var tx = 0;
var ty = 0;
var apply = () => {
  $("img").style.transform = `translate(${tx}px, ${ty}px) scale(${zoom}) rotate(${rot}deg)`;
};
function reset() {
  zoom = 1;
  rot = 0;
  tx = 0;
  ty = 0;
  apply();
}
async function load(p) {
  path = p;
  reset();
  $("empty").hidden = true;
  $("img").hidden = false;
  $("img").src = fs.url(p);
  $("name").textContent = p;
  sdk_default.setTitle(`Photos: ${p.split("/").pop()}`).catch(() => {
  });
  const dir = p.slice(0, p.lastIndexOf("/")) || "/";
  try {
    siblings = (await fs.list(dir)).filter((e) => e.type === "file" && sdk_default.IMAGE_EXT.test(e.name)).map((e) => (dir === "/" ? "" : dir) + "/" + e.name);
  } catch {
    siblings = [p];
  }
  const i = siblings.indexOf(p);
  $("status").textContent = `${i + 1} of ${siblings.length} in ${dir}`;
}
$("img").onload = () => {
  $("status").textContent = `${$("img").naturalWidth} \xD7 ${$("img").naturalHeight}  \xB7  ` + $("status").textContent.replace(/^\d+ × \d+\s+·\s+/, "");
};
$("img").onerror = () => {
  $("status").textContent = "Could not decode that image.";
};
var step = (d) => {
  if (!siblings.length) return;
  const i = siblings.indexOf(path);
  load(siblings[(i + d + siblings.length) % siblings.length]);
};
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
$("zin").onclick = () => {
  zoom = Math.min(16, zoom * 1.25);
  apply();
};
$("zout").onclick = () => {
  zoom = Math.max(0.05, zoom / 1.25);
  apply();
};
$("fit").onclick = reset;
$("rot").onclick = () => {
  rot = (rot + 90) % 360;
  apply();
};
$("open").onclick = () => $("pick").click();
$("pick").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const p = `/home/user/Pictures/${f.name}`;
  await fs.write(p, f, { parents: true });
  load(p);
};
$("wall").onclick = async () => {
  if (!path) return;
  let css = (await fs.read("/etc/user.css").catch(() => "")).replace(/\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/, "");
  css += `/* wors:wallpaper */
:root { --wors-bg: url("${fs.url(path)}") center / cover no-repeat, #111; }
/* /wors:wallpaper */
`;
  await fs.write("/etc/user.css", css);
  $("status").textContent = "Set as wallpaper.";
};
$("stage").addEventListener("wheel", (e) => {
  e.preventDefault();
  zoom = Math.min(16, Math.max(0.05, zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
  apply();
}, { passive: false });
$("stage").addEventListener("pointerdown", (e) => {
  const sx = e.clientX - tx, sy = e.clientY - ty;
  $("stage").setPointerCapture(e.pointerId);
  $("stage").classList.add("dragging");
  const move = (ev) => {
    tx = ev.clientX - sx;
    ty = ev.clientY - sy;
    apply();
  };
  const up = () => {
    $("stage").classList.remove("dragging");
    $("stage").removeEventListener("pointermove", move);
    $("stage").removeEventListener("pointerup", up);
  };
  $("stage").addEventListener("pointermove", move);
  $("stage").addEventListener("pointerup", up);
});
document.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey) return;
  if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowRight") step(1);
  else if (e.key === "+" || e.key === "=") $("zin").click();
  else if (e.key === "-") $("zout").click();
  else if (e.key === "0") reset();
  else if (e.key.toLowerCase() === "r") $("rot").click();
});
if (path) load(path);
else {
  $("img").hidden = true;
}

})().catch(error => console.error('WOrS application failed', error));
