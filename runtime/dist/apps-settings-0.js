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
  const h = { ...headers };
  let b = body;
  if (b !== void 0 && b !== null && typeof b === "object" && !(b instanceof Blob) && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b) && !(b instanceof FormData)) {
    b = JSON.stringify(b);
    h["Content-Type"] = h["Content-Type"] || "application/json";
  }
  if (sudoNext) h["X-WOrS-Sudo"] = "please";
  const url = /^[a-z]+:/i.test(path) ? path : prefix + path.replace(/^\//, "");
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
var TEXT_EXT = /\.(txt|md|css|js|mjs|json|wapp|html?|xml|csv|log|svg|sh|ts|py|rs|toml|ya?ml|ini|conf)$/i;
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
  assistant: { name: "Assistant", icon: "\u{1F916}", entry: "apps/assistant/index.html" }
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

// apps/settings/settings.js
sdk_default.applyTheme("settings");
var $ = (id) => document.getElementById(id);
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("nav button, section").forEach((x) => x.classList.remove("active"));
  b.classList.add("active");
  $(b.dataset.tab).classList.add("active");
  if (b.dataset.tab === "storage") loadStorage();
  if (b.dataset.tab === "updates") loadUpdates();
}));
if (sdk_default.args.tab) document.querySelector(`nav button[data-tab="${sdk_default.args.tab}"]`)?.click();
function liveEditor(textarea, path, savedEl, after) {
  let timer = null;
  let lastSaved = "";
  textarea.addEventListener("input", () => {
    clearTimeout(timer);
    savedEl.textContent = "Editing...";
    timer = setTimeout(async () => {
      try {
        await fs.write(path, textarea.value);
        lastSaved = textarea.value;
        savedEl.textContent = `Saved: PUT /fs${path} at ${(/* @__PURE__ */ new Date()).toLocaleTimeString()}`;
        if (after) after(textarea.value);
      } catch (e) {
        savedEl.textContent = `${e.status || ""} ${e.message}`;
      }
    }, 350);
  });
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      document.execCommand("insertText", false, "  ");
    }
  });
  return async () => {
    lastSaved = textarea.value = await fs.read(path).catch(() => "");
  };
}
var loadUser = liveEditor($("userCss"), "/etc/user.css", $("userSaved"));
var loadKernel = liveEditor($("kernelCss"), "/etc/kernel.css", $("kernelSaved"), syncMode);
function syncMode(text) {
  const m = text.match(/--wapp-mode:\s*([a-z]+)/);
  const mode = m ? m[1] : "bundled";
  document.querySelectorAll("input[name=mode]").forEach((r) => {
    r.checked = r.value === mode;
  });
  $("phoneMode").value = (text.match(PHONE_RE) || [])[1] || "auto";
}
var PHONE_RE = /--phone-mode:\s*([a-z]+)\s*;/;
$("phoneMode").addEventListener("change", async () => {
  const v = $("phoneMode").value;
  let t = $("kernelCss").value || ":root {\n}\n";
  t = PHONE_RE.test(t) ? t.replace(PHONE_RE, `--phone-mode: ${v};`) : t.replace(/:root\s*\{/, `:root {
  /* Phone mode: auto | on | off */
  --phone-mode: ${v};
`);
  $("kernelCss").value = t;
  await fs.write("/etc/kernel.css", t);
  $("kernelSaved").textContent = v === "on" ? "Phone mode on. Your windows have been told to take turns." : v === "off" ? "Phone mode off. Windows everywhere, even where they don't fit." : "Phone mode is automatic: on for small touch screens, off for everything else.";
});
document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", async () => {
  let t = $("kernelCss").value;
  if (/--wapp-mode:\s*[a-z]+/.test(t)) t = t.replace(/--wapp-mode:\s*[a-z]+/, `--wapp-mode: ${r.value}`);
  else t = t.replace(/:root\s*\{/, `:root {
  --wapp-mode: ${r.value};`);
  $("kernelCss").value = t;
  await fs.write("/etc/kernel.css", t);
  $("kernelSaved").textContent = r.value === "shared" ? "Shared mode on. New app windows will share this kernel. Your apps are now 2.4 GB lighter and slightly sadder." : "Bundled mode on. Every app gets its own WOrS again, as nature intended.";
}));
var HEADER = "/* /etc/user.css: loaded into every part of WOrS. Edit freely. */\n";
var PRESETS = {
  "Default": "",
  "WOrS 95": `:root {
  --wors-font: Tahoma, "MS Sans Serif", "Segoe UI", sans-serif;
  --wors-bg: #008080; --wors-fg: #000; --wors-muted: #404040; --wors-accent: #000080; --wors-accent-fg: #fff;
  --wors-surface: #c0c0c0; --wors-surface-2: #c0c0c0; --wors-border: #808080; --wors-radius: 0px;
  --wors-shadow: 1px 1px 0 #000; --wors-window-bg: #c0c0c0; --wors-titlebar-fg: #fff;
  --wors-titlebar-bg: linear-gradient(90deg, #000080, #1084d0);
  --wors-titlebar-inactive-bg: linear-gradient(90deg, #808080, #b5b5b5);
  --wors-taskbar-bg: #c0c0c0; --wors-taskbar-height: 40px; --wors-ok: #008000;
  --wors-panic-bg: #0000aa; --wors-panic-fg: #fff;
  color-scheme: light;
}
.wors-window, .wors-start, .wors-task, .wors-menu, .wors-app button, .wors-win-btn {
  border: 2px outset #fff !important; border-radius: 0 !important;
}
.wors-titlebar { height: 26px; }
.wors-win-btn { background: #c0c0c0; color: #000; width: 22px; height: 18px; font-size: 12px; }
.wors-start { background: #c0c0c0; color: #000; }
.wors-start-logo { background: #000080; color: #fff; border-radius: 0; }
.wors-task-active { border-style: inset !important; box-shadow: none; }
.wors-tray { border: 2px inset #fff; height: 30px; }
.wors-icon-label { color: #fff; text-shadow: none; }
.wors-menu { background: #c0c0c0; backdrop-filter: none; }
.wors-menu-item:hover { background: #000080; color: #fff; }
.wors-app input, .wors-app textarea, .wors-app select { background: #fff; color: #000; border: 2px inset #fff; border-radius: 0; }
body[data-app="terminal"] { --term-bg: #000; --term-fg: #c0c0c0; --term-prompt: #c0c0c0; --term-path: #c0c0c0; }
`,
  "Phosphor": `:root {
  --wors-font: var(--wors-mono);
  --wors-bg: #000; --wors-fg: #33ff66; --wors-muted: #1f9940; --wors-accent: #33ff66; --wors-accent-fg: #000;
  --wors-surface: #000; --wors-surface-2: #001a08; --wors-border: #1f9940; --wors-radius: 0px; --wors-shadow: 0 0 18px #33ff6640;
  --wors-titlebar-bg: #003311; --wors-titlebar-inactive-bg: #000; --wors-titlebar-fg: #33ff66; --wors-taskbar-bg: #000;
  --wors-boot-fg: #33ff66; --wors-panic-fg: #33ff66;
}
* { text-shadow: 0 0 4px #33ff6699; }
body[data-app="terminal"] { --term-bg: #000; --term-fg: #33ff66; --term-prompt: #33ff66; --term-path: #33ff66; }
`,
  "Comic Sans Enterprise": `:root {
  --wors-font: "Comic Sans MS", "Comic Neue", cursive;
  --wors-bg: repeating-linear-gradient(45deg, #ffd1f0 0 40px, #d1f0ff 40px 80px);
  --wors-fg: #3b1f5e; --wors-muted: #7a5c99; --wors-accent: #ff4fb8; --wors-accent-fg: #fff;
  --wors-surface: #fffaf0; --wors-surface-2: #fff0fa; --wors-border: #ffb3e0; --wors-radius: 22px;
  --wors-window-bg: #fffaf0; --wors-titlebar-bg: #ff9ad5; --wors-titlebar-inactive-bg: #ffd1ec; --wors-titlebar-fg: #3b1f5e;
  --wors-taskbar-bg: #ffe0f4; --wors-panic-bg: #ff4fb8; --wors-panic-fg: #fff;
  color-scheme: light;
}
.wors-icon-label { color: #3b1f5e; text-shadow: none; font-weight: 700; }
.wors-window { transform: rotate(-.4deg); }
.wors-focused { transform: none; }
body[data-app="terminal"] { --term-bg: #fffaf0; --term-fg: #3b1f5e; --term-prompt: #ff4fb8; --term-path: #00a0d0; }
`,
  "Frosted Glass": `:root {
  --wors-bg: radial-gradient(800px 500px at 15% 20%, #ff8a5c 0%, transparent 60%), radial-gradient(900px 600px at 85% 30%, #5ce1ff 0%, transparent 55%), radial-gradient(900px 700px at 50% 100%, #8a5cff 0%, transparent 60%), #1a1d33;
  --wors-window-bg: rgba(30, 34, 60, .55); --wors-surface: rgba(30, 34, 60, .55); --wors-surface-2: rgba(255, 255, 255, .08);
  --wors-titlebar-bg: rgba(255, 255, 255, .10); --wors-titlebar-inactive-bg: rgba(255, 255, 255, .04);
  --wors-radius: 16px;
}
.wors-window { backdrop-filter: blur(24px) saturate(1.4); }
`
};
for (const [name, css] of Object.entries(PRESETS)) {
  const b = document.createElement("button");
  b.textContent = name;
  b.addEventListener("click", async () => {
    const wp = ($("userCss").value.match(WP_RE) || [""])[0];
    const t = HEADER + (css ? `
/* Preset: ${name} */
${css}` : "") + (wp ? "\n" + wp : "");
    $("userCss").value = t;
    await fs.write("/etc/user.css", t);
    $("userSaved").textContent = `Applied "${name}". Everything you can see just got restyled by one PUT request.`;
  });
  $("presets").append(b);
}
var WP_RE = /\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/;
$("wallpaper").onclick = () => $("wallpaperInput").click();
$("wallpaperInput").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const ext = (f.name.split(".").pop() || "png").toLowerCase();
  const path = `/home/user/Pictures/wallpaper.${ext}`;
  await fs.write(path, f, { parents: true });
  let css = (await fs.read("/etc/user.css").catch(() => "")).replace(WP_RE, "");
  css += `/* wors:wallpaper */
:root { --wors-bg: url("${fs.url(path)}?v=${Date.now()}") center / cover no-repeat, #111; }
/* /wors:wallpaper */
`;
  $("userCss").value = css;
  await fs.write("/etc/user.css", css);
  $("userSaved").textContent = `Wallpaper saved to ${path} and wired up in /etc/user.css.`;
};
$("noWallpaper").onclick = async () => {
  const css = (await fs.read("/etc/user.css").catch(() => "")).replace(WP_RE, "");
  $("userCss").value = css;
  await fs.write("/etc/user.css", css);
  $("userSaved").textContent = "Wallpaper removed.";
};
$("backup").onclick = async () => {
  $("backupInfo").textContent = "Walking the filesystem with GET requests\u2026";
  try {
    const files = await sdk_default.walk("/");
    const entries = [];
    for (const f of files) entries.push({ name: f.path.slice(1), blob: await fs.readBlob(f.path) });
    $("backupInfo").textContent = `Compressing ${entries.length} files\u2026`;
    const blob = await sdk_default.zip(entries);
    sdk_default.download(blob, `wors-backup-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.zip`);
    $("backupInfo").textContent = `Backed up ${entries.length} files (${sdk_default.fmtBytes(blob.size)}).`;
  } catch (e) {
    $("backupInfo").textContent = `${e.status || ""} ${e.message}`;
  }
};
$("restoreBackup").onclick = () => $("restoreInput").click();
$("restoreInput").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (!confirm("Restore this backup? Files in it overwrite files with the same path. Other files are left alone.")) return;
  try {
    const entries = await sdk_default.unzip(f);
    let n = 0;
    sdk_default.sudo(true);
    try {
      for (const x of entries) {
        await fs.write("/" + x.name.replace(/^\/+/, ""), x.blob, { parents: true });
        if (++n % 10 === 0) $("backupInfo").textContent = `Restored ${n}/${entries.length}\u2026`;
      }
    } finally {
      sdk_default.sudo(false);
    }
    $("backupInfo").textContent = `Restored ${n} files. Reboot to see everything.`;
  } catch (err) {
    $("backupInfo").textContent = `Restore failed: ${err.message}`;
  }
};
async function loadStorage() {
  const j = await (await req("GET", "sys/meminfo")).json();
  $("storageInfo").innerHTML = `Used: ${sdk_default.fmtBytes(j.storage.usedBytes)} of ${sdk_default.fmtBytes(j.storage.quotaBytes)}<br>Kernels: ${j.kernels.running} (${j.kernels.bundled} bundled inside apps)<br>Swap: 4 KB of cookies`;
  if (navigator.storage && navigator.storage.persisted) {
    $("persistInfo").textContent = await navigator.storage.persisted() ? "The browser has agreed not to delete your files. Probably." : "The browser may delete your files if it runs low on space.";
  }
}
$("persist").onclick = async () => {
  if (!navigator.storage || !navigator.storage.persist) return alert("This browser has no way to ask.");
  const ok = await navigator.storage.persist();
  $("persistInfo").textContent = ok ? "Granted. Your files are now slightly more permanent." : "The browser said no.";
};
$("reset").onclick = async () => {
  if (!confirm("Factory reset deletes every file on this machine, including anything you installed, and reboots.\n\nContinue?")) return;
  sdk_default.sudo(true);
  try {
    await req("POST", "sys/reset");
  } finally {
    sdk_default.sudo(false);
  }
};
$("aboutText").innerHTML = `WOrS ${VERSION}, the <b>W</b>eb <b>O</b>pe<b>r</b>ating <b>S</b>ystem, by Elf Lord Studios.<br><br>
Kernel: <code>os/kernel.js</code>, running in QuickJS/WebAssembly through a service worker. Machine: <code>${sdk_default.esc(sdk_default.machine)}</code>.<br>
Executable support: ARMv4T Linux ELF (static or dynamic/PIE with an installed guest linker; ARM and Thumb, soft-float).<br>
Everything is a web app. We took that literally.`;
$("openHome").onclick = () => sdk_default.run("browser", { url: base + "os/home.html" });
$("openKernel").onclick = () => sdk_default.run("notepad", { path: "/boot/kernel.js" });
loadUser();
loadKernel().then(() => syncMode($("kernelCss").value));
var AUTO_RE = /--auto-update:\s*([a-z]+)\s*;/;
var latestUpdate = null;
async function loadUpdates() {
  const css = await fs.read("/etc/kernel.css").catch(() => "");
  $("autoUpdate").value = (css.match(AUTO_RE) || [])[1] || "notify";
  checkForUpdates();
}
async function checkForUpdates() {
  $("updateInfo").textContent = "Checking\u2026  GET /sys/update";
  $("installUpdate").hidden = true;
  $("updateNotes").hidden = true;
  try {
    const u = await sdk_default.update.check();
    latestUpdate = u;
    const when = u.latest.published ? u.latest.published.slice(0, 10) : "unknown date";
    $("updateInfo").textContent = `Running WOrS ${u.current} (${u.host}).
Latest release: ${u.latest.tag}, ${when}.
${u.available ? "426 Upgrade Required: an update is available." : "200 OK: you are up to date."}`;
    $("installUpdate").hidden = !u.available || !u.canInstall;
    $("installUpdate").textContent = `Install ${u.latest.tag}`;
    if (u.available && u.latest.notes) {
      $("updateNotes").hidden = false;
      $("updateNotes").textContent = u.latest.notes;
    }
    let electron = false;
    try {
      electron = top.document.body.classList.contains("wors-electron");
    } catch {
    }
    $("updateHostNote").textContent = u.host === "browser" ? 'This is WOrS Lite: it runs whatever the website serves, so "installing" just fetches the newest kernel from it.' : electron ? "In the desktop app, updates are downloaded into the app data folder and used from the next reboot. This updates WOrS, not the Electron app around it." : "On bare metal, updates are downloaded into /var/lib/wors. On the live USB that lives in memory, so it lasts until you power off.";
  } catch (e) {
    $("updateInfo").textContent = `Couldn't check: ${e.message}`;
  }
}
$("checkUpdate").onclick = checkForUpdates;
$("installUpdate").onclick = async () => {
  $("installUpdate").disabled = true;
  $("updateInfo").textContent += "\nInstalling\u2026  POST /sys/update (sudo)";
  try {
    const r = await sdk_default.update.install(latestUpdate && latestUpdate.latest.tag);
    $("updateInfo").textContent += `
${r.note || "Installed."}`;
    $("installUpdate").hidden = true;
    $("rebootUpdate").hidden = !r.reboot;
  } catch (e) {
    $("updateInfo").textContent += `
Failed: ${e.message}`;
  } finally {
    $("installUpdate").disabled = false;
  }
};
$("rebootUpdate").onclick = () => window.top.wors ? window.top.wors.reboot() : window.top.location.reload();
$("autoUpdate").onchange = async () => {
  const v = $("autoUpdate").value;
  let css = await fs.read("/etc/kernel.css").catch(() => ":root {\n}\n");
  css = AUTO_RE.test(css) ? css.replace(AUTO_RE, `--auto-update: ${v};`) : css.replace(/:root\s*\{/, `:root {
  /* Updates: notify | install | off */
  --auto-update: ${v};
`);
  await fs.write("/etc/kernel.css", css);
};

})().catch(error => console.error('WOrS application failed', error));
