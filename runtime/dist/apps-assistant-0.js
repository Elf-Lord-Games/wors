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
  update
};
globalThis.WOrS = WOrS;
var sdk_default = WOrS;

// apps/assistant/assistant.js
sdk_default.applyTheme("assistant");
var CONFIG_DIR = "/home/user/.config/assistant";
var KEY_FILE = `${CONFIG_DIR}/api-key`;
var SETTINGS_FILE = `${CONFIG_DIR}/settings.json`;
var RUN_DIR = "/home/user/.cache/assistant";
var API_URL = "https://api.anthropic.com/v1/messages";
var MODELS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (smarter, pricier)" }
];
var MAX_STEPS = 40;
var MAX_RESULT = 1e5;
var COMMAND_TIMEOUT = 9e4;
var $ = (id) => document.getElementById(id);
var log = $("log");
var wpath = (p) => norm(String(p).trim().replace(/^~(?=\/|$)/, "/home/user"));
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var apiKey = "";
var settings = { model: MODELS[0].id };
var history = [];
var busy = false;
var controller = null;
var pendingConfirm = null;
var STATUS_TEXT = {
  200: "OK",
  201: "Created",
  204: "No Content",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  408: "Request Timeout",
  409: "Conflict",
  413: "Content Too Large",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  451: "Unavailable For Legal Reasons",
  499: "Client Closed Request",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
  508: "Loop Detected",
  529: "Overloaded"
};
var API_ERROR_STATUS = {
  invalid_request_error: 400,
  authentication_error: 401,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  overloaded_error: 529
};
var HttpError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.statusText = STATUS_TEXT[status] || "";
  }
};
var statusLine = (status, statusText) => `${status} ${statusText || STATUS_TEXT[status] || ""}`.trim();
var statusClass = (status) => status === 418 ? "status-418" : `status-${Math.floor(status / 100)}xx`;
function toHttpError(e) {
  if (e instanceof HttpError) return e;
  if (e && typeof e.status === "number") {
    const h = new HttpError(e.status, e.message);
    h.statusText = e.statusText || h.statusText;
    return h;
  }
  const message = String(e && e.message || e);
  const m = message.match(/^(\d{3})\b:?\s*(.*)$/s);
  if (m) return new HttpError(+m[1], m[2]);
  if (e && e.name === "AbortError") return new HttpError(499, "stopped by the user");
  return new HttpError(500, message);
}
var str = (description) => ({ type: "string", description });
var object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
var PATH = str("Absolute WOrS path. ~ means /home/user.");
var APPS = ["terminal", "files", "notepad", "code", "browser", "taskmgr", "settings", "photos", "media", "store", "assistant"];
var TOOLS = [
  { name: "list_directory", description: "List a directory (GET fs/<path>). Returns one line per entry: type, size, name.", input_schema: object({ path: PATH }) },
  { name: "read_file", description: "Read a text file (GET fs/<path>). Large files are cut off at 100,000 characters.", input_schema: object({ path: PATH }) },
  { name: "write_file", description: "Create or replace a text file (PUT fs/<path>), creating parent directories. Replacing an existing file asks the user first.", input_schema: object({ path: PATH, content: str("The complete new contents of the file.") }) },
  { name: "make_directory", description: "Create a directory and its parents (MKCOL fs/<path>).", input_schema: object({ path: PATH }) },
  { name: "move", description: "Move or rename a file or directory (MOVE fs/<from>). Asks first if the destination exists.", input_schema: object({ from: PATH, to: PATH }) },
  { name: "delete", description: "Delete a file or directory. By default it goes to the Trash (MOVE to ~/.Trash); permanent: true sends a real DELETE. Always asks the user first.", input_schema: object({ path: PATH, permanent: { type: "boolean", description: "Skip the Trash. Default false." } }, ["path"]) },
  { name: "list_processes", description: "List running processes (GET sys/proc): pid, name, title, entry.", input_schema: object({}) },
  { name: "kill_process", description: "Kill a process and its children (DELETE sys/proc/<pid>). Killing pid 1 panics the kernel. Always asks the user first.", input_schema: object({ pid: { type: "integer", description: "Process id from list_processes." } }) },
  { name: "open", description: "Open a file, folder or http(s) URL with the app that handles it, in a new window.", input_schema: object({ target: str("A WOrS path or an http(s) URL.") }) },
  { name: "launch_app", description: `Start an app in a new window. System apps: ${APPS.join(", ")}. Installed apps by name (e.g. "Calculator") or by .wapp path.`, input_schema: object({ app: str("App name or /apps/<name>.wapp path."), args: { type: "object", description: 'Optional app arguments, e.g. {"path": "/home/user/notes.txt"} for notepad or code, {"url": "..."} for browser.' } }, ["app"]) },
  { name: "run_command", description: "Run a wsh command line in a new Terminal window and return what it printed. Pipes, > and >> work. Commands that only look at things run at once; anything else asks the user first. Interactive commands time out after 90 s.", input_schema: object({ command: str('One wsh command line, e.g. "ls -l ~ | grep txt".'), cwd: str("Working directory. Default /home/user.") }, ["command"]) },
  { name: "syscall", description: 'Make any WOrS syscall: an HTTP request to a path relative to the OS, like "sys/uname" or "fs/etc/motd". GET and HEAD run at once; other methods and sudo ask the user first. Returns the status line and body.', input_schema: object({ method: { type: "string", enum: ["GET", "HEAD", "PUT", "POST", "PATCH", "DELETE", "MKCOL", "MOVE", "COPY"] }, path: str('Syscall path, e.g. "sys/proc" or "fs/home/user/notes.txt".'), body: str("Optional request body. JSON is sent as application/json."), headers: { type: "object", description: 'Optional extra request headers, e.g. {"Destination": "..."}.' }, sudo: { type: "boolean", description: "Add X-WOrS-Sudo: please. Needed for /etc, /boot, sys/update and sys/reset." } }, ["method", "path"]) },
  { name: "power", description: "Shut down or reboot WOrS. Always asks the user first.", input_schema: object({ action: { type: "string", enum: ["shutdown", "reboot"] } }) }
];
for (const tool of TOOLS) tool.eager_input_streaming = true;
function validate(tool, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "input must be a JSON object";
  const schema = tool.input_schema;
  for (const key of schema.required) if (input[key] === void 0) return `missing required field "${key}"`;
  for (const [key, value] of Object.entries(input)) {
    const spec = schema.properties[key];
    if (!spec) return `unknown field "${key}"`;
    if (spec.type === "integer" ? !Number.isInteger(value) : spec.type === "object" ? typeof value !== "object" || value === null || Array.isArray(value) : typeof value !== spec.type) return `"${key}" must be ${spec.type === "integer" ? "an integer" : `a ${spec.type}`}`;
    if (spec.enum && !spec.enum.includes(value)) return `"${key}" must be one of ${spec.enum.join(", ")}`;
  }
  return null;
}
var clip = (text) => text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}
[... cut off: ${text.length - MAX_RESULT} more characters]` : text;
var ok = (r, body = "") => ({ status: r.status, statusText: r.statusText, text: body });
var SAFE_COMMANDS = /* @__PURE__ */ new Set(["ls", "cat", "head", "tail", "grep", "wc", "sort", "find", "echo", "ps", "apps", "uname", "date", "uptime", "free", "df", "dmesg", "whoami", "hostname", "neofetch", "pwd", "help", "history", "ping"]);
function commandIsSafe(command) {
  if (/[>;&`$]/.test(command)) return false;
  return command.split("|").every((stage) => SAFE_COMMANDS.has(stage.trim().split(/\s+/)[0]));
}
var trashName = (p) => p.split("/").pop();
async function confirmation(name, input) {
  switch (name) {
    case "write_file": {
      const p = wpath(input.path);
      if (!await fs.exists(p)) return null;
      return { title: `Replace ${p}?`, requests: [`PUT fs${p}`, `(${input.content.length} characters, replacing what's there now)`] };
    }
    case "move": {
      const to = wpath(input.to);
      if (!await fs.exists(to)) return null;
      return { title: `Move ${wpath(input.from)} over ${to}, which already exists?`, requests: [`MOVE fs${wpath(input.from)}`, `Destination: fs${to}`] };
    }
    case "delete": {
      const p = wpath(input.path);
      return input.permanent ? { title: `Permanently delete ${p}?`, requests: [`DELETE fs${p}`, "Depth: infinity", "(No Trash. It is gone.)"] } : { title: `Move ${p} to the Trash?`, requests: [`MOVE fs${p}`, `Destination: fs${sdk_default.TRASH}/${trashName(p)}`] };
    }
    case "kill_process":
      return { title: `Kill process ${input.pid}?`, requests: [`DELETE sys/proc/${input.pid}?signal=TERM`, ...input.pid === 1 ? ["(pid 1 is init. The kernel will panic.)"] : []] };
    case "run_command":
      return commandIsSafe(input.command) ? null : { title: "Run this in Terminal?", requests: [`$ ${input.command}`] };
    case "syscall": {
      const path = String(input.path).replace(/^\/+/, "");
      const reads = ["GET", "HEAD"].includes(input.method) || input.method === "POST" && path === "sys/notify";
      if (reads && !input.sudo) return null;
      const lines = [`${input.method} ${path}`];
      for (const [k, v] of Object.entries(input.headers || {})) lines.push(`${k}: ${v}`);
      if (input.sudo) lines.push("X-WOrS-Sudo: please");
      if (input.body) lines.push("", input.body.length > 400 ? input.body.slice(0, 400) + "..." : input.body);
      return { title: input.sudo ? "Make this syscall as root?" : "Make this syscall?", requests: lines };
    }
    case "power":
      return { title: input.action === "reboot" ? "Reboot WOrS?" : "Shut down WOrS?", requests: [input.action === "reboot" ? "Reboot. Your windows come back afterwards." : "Shut down. Unsaved work in other apps is lost."] };
    default:
      return null;
  }
}
async function findApp(app) {
  if (/\.wapp$/i.test(app)) return () => sdk_default.launch(wpath(app));
  const key = app.toLowerCase().replace(/\s+/g, "");
  const alias = { taskmanager: "taskmgr", appstore: "store", mediaplayer: "media", ai: "assistant" }[key] || key;
  if (APPS.includes(alias)) return (args2) => sdk_default.run(alias, args2);
  const slug = app.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (await fs.exists(`/apps/${slug}.wapp`)) return (args2) => sdk_default.launch(`/apps/${slug}.wapp`, args2 ? { args: args2 } : {});
  throw new HttpError(404, `no app called "${app}". Try list_directory /apps.`);
}
var IMPLEMENTATIONS = {
  async list_directory({ path }) {
    const p = wpath(path);
    const r = await req("GET", "fs" + sdk_default.enc(p), { headers: { Accept: "application/json" } });
    if (!r.ok) throw new SysError(r, `${p}: ${(await r.json().catch(() => ({}))).error || "cannot list"}`);
    const entries = await r.json();
    return ok(r, entries.map((e) => `${e.type === "dir" ? "dir " : "file"} ${String(e.type === "dir" ? "" : e.size).padStart(9)}  ${e.name}${e.type === "dir" ? "/" : ""}`).join("\n") || "(empty)");
  },
  async read_file({ path }) {
    const p = wpath(path);
    const st = await fs.stat(p);
    if (!st) throw new HttpError(404, `${p}: no such file or directory`);
    if (st.type === "dir") return { status: 200, statusText: "OK", text: `${p} is a directory. Use list_directory.` };
    const r = await req("GET", "fs" + sdk_default.enc(p));
    if (!r.ok) throw new SysError(r, `${p}: ${(await r.json().catch(() => ({}))).error || "cannot read"}`);
    const text = await r.text();
    if (!TEXT_EXT.test(p) && text.includes("\0")) return ok(r, `${p} is a binary file (${r.blob.size} bytes). Not printing it.`);
    return ok(r, clip(text));
  },
  async write_file({ path, content }) {
    const p = wpath(path);
    const r = await fs.write(p, content, { parents: true });
    return ok(r, `Wrote ${content.length} characters to ${p}.`);
  },
  async make_directory({ path }) {
    const p = wpath(path);
    const r = await fs.mkdir(p, { parents: true });
    return ok(r, `Created ${p}.`);
  },
  async move({ from, to }) {
    const a = wpath(from), b = wpath(to);
    if (await fs.exists(b)) await fs.rm(b, { recursive: true });
    const r = await fs.move(a, b);
    return ok(r, `Moved ${a} to ${b}.`);
  },
  async delete({ path, permanent }) {
    const p = wpath(path);
    if (permanent) {
      const r = await fs.rm(p, { recursive: true });
      return ok(r, `Deleted ${p}. It is not in the Trash.`);
    }
    const name = await sdk_default.trash(p);
    return { status: 200, statusText: "OK", text: `Moved ${p} to the Trash as ${sdk_default.TRASH}/${name}. The user can restore it from Files.` };
  },
  async list_processes() {
    const r = await req("GET", "sys/proc");
    const list = await r.json();
    return ok(r, list.map((p) => `${String(p.pid).padStart(4)}  ${p.name}${p.title && p.title !== p.name ? ` (${p.title})` : ""}  ${p.entry || ""}`).join("\n"));
  },
  async kill_process({ pid: pid2 }) {
    const r = await req("DELETE", `sys/proc/${pid2}?signal=TERM`);
    const body = await r.text();
    if (!r.ok) throw new SysError(r, body);
    return ok(r, body);
  },
  async open({ target }) {
    const p = await sdk_default.open(target);
    return { status: 201, statusText: "Created", text: `Opened ${target}${p && p.pid ? ` (pid ${p.pid}, ${p.name})` : ""}.` };
  },
  async launch_app({ app, args: args2 }) {
    const start = await findApp(app);
    const p = await start(args2 || {});
    return { status: 201, statusText: "Created", text: `Started ${p.name} (pid ${p.pid}).` };
  },
  async run_command({ command, cwd }, signal) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const report = `${RUN_DIR}/run-${id}.json`;
    const p = await sdk_default.run("terminal", { run: command, report, cwd: cwd ? wpath(cwd) : "/home/user" });
    const deadline = Date.now() + COMMAND_TIMEOUT;
    while (Date.now() < deadline) {
      if (signal.aborted) throw new HttpError(499, `stopped waiting. The command may still be running in Terminal (pid ${p.pid}).`);
      await sleep(400);
      if (await fs.exists(report)) {
        const result = JSON.parse(await fs.read(report));
        await fs.rm(report).catch(() => {
        });
        const text = `$ ${command}  (Terminal pid ${p.pid}, ${result.ms} ms${result.failed ? ", printed errors" : ""})
${clip(result.output || "(no output)")}`;
        return { status: result.failed ? 500 : 200, statusText: result.failed ? "Internal Server Error" : "OK", text };
      }
    }
    throw new HttpError(504, `the command didn't finish within ${COMMAND_TIMEOUT / 1e3} s. It's still in its Terminal window (pid ${p.pid}), maybe waiting for input.`);
  },
  async syscall({ method, path, body, headers, sudo: sudo2 }) {
    path = String(path).replace(/^\/+/, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(path)) throw new HttpError(400, 'syscall paths are relative to WOrS, like "sys/uname". For the web, use open.');
    const h = { ...headers || {} };
    let b = body;
    if (typeof b === "string" && /^\s*[[{]/.test(b)) {
      try {
        JSON.parse(b);
        h["Content-Type"] = h["Content-Type"] || "application/json";
      } catch {
      }
    }
    sdk_default.sudo(!!sudo2);
    let r;
    try {
      r = await req(method, path, { body: b, headers: h });
    } finally {
      sdk_default.sudo(false);
    }
    const type = r.headers.get("Content-Type") || "";
    const lines = [];
    if (method === "HEAD") r.headers.forEach((v, k) => lines.push(`${k}: ${v}`));
    const text = method === "HEAD" ? lines.join("\n") : /^(text\/|application\/(json|javascript|xml))/.test(type) || !type ? await r.text() : `(${type}, ${r.blob.size} bytes)`;
    return { status: r.status, statusText: r.statusText, text: clip(text), error: !r.ok };
  },
  async power({ action }) {
    const wm = window.parent.wors;
    if (!wm || typeof wm[action] !== "function") throw new HttpError(501, "this Assistant is not running inside the WOrS desktop.");
    setTimeout(() => wm[action](), 600);
    return { status: 202, statusText: "Accepted", text: action === "reboot" ? "Rebooting." : "Shutting down. Goodbye." };
  }
};
function describe(name, input) {
  switch (name) {
    case "list_directory":
    case "read_file":
    case "make_directory":
      return wpath(input.path);
    case "write_file":
      return `${wpath(input.path)} (${input.content.length} chars)`;
    case "move":
      return `${wpath(input.from)} \u2192 ${wpath(input.to)}`;
    case "delete":
      return wpath(input.path) + (input.permanent ? " (permanently)" : "");
    case "kill_process":
      return String(input.pid);
    case "open":
      return input.target;
    case "launch_app":
      return input.app;
    case "run_command":
      return `$ ${input.command}`;
    case "syscall":
      return `${input.method} ${String(input.path).replace(/^\/+/, "")}${input.sudo ? " (sudo)" : ""}`;
    case "power":
      return input.action;
    default:
      return "";
  }
}
async function runTool(block, { truncated = false } = {}) {
  const line = addTool(`\u{1F527} ${block.name} ${block.invalid === void 0 ? describe(block.name, block.input || {}) : ""}`);
  const result = (status, text, isError, statusText) => {
    setToolStatus(line, status, statusText);
    return { type: "tool_result", tool_use_id: block.id, content: `${statusLine(status, statusText)}
${text}`.trim(), ...isError ? { is_error: true } : {} };
  };
  if (truncated) return result(413, "Your output hit max_tokens while writing this tool call, so its input was cut off. Nothing ran. Try a smaller step.", true);
  if (block.invalid !== void 0) return { ...result(400, ""), is_error: true, content: JSON.stringify({ INVALID_JSON: block.invalid }) };
  const tool = TOOLS.find((t) => t.name === block.name);
  if (!tool) return result(404, `There is no tool called ${block.name}.`, true);
  const problem = validate(tool, block.input);
  if (problem) return result(422, `Invalid input: ${problem}.`, true);
  try {
    const ask = await confirmation(block.name, block.input);
    if (ask && !await confirm(ask)) {
      if (controller.signal.aborted) return result(499, "The user stopped the Assistant before answering.", true);
      return result(403, "The user declined. Nothing ran. Ask them what they want instead of trying again.", true);
    }
    if (controller.signal.aborted) return result(499, "The user stopped the Assistant. Nothing ran.", true);
    const out = await IMPLEMENTATIONS[block.name](block.input, controller.signal);
    return result(out.status, out.text, out.error || out.status >= 400, out.statusText);
  } catch (e) {
    const h = toHttpError(e);
    return result(h.status, h.message, true, h.statusText);
  }
}
var SYSTEM_PROMPT = `You are the Assistant, the AI agent built into WOrS, the Web Operating System (the r is in OpeRating). In WOrS everything is a web app, including the OS: the kernel is a service worker, syscalls are HTTP requests, errors are real HTTP status codes, processes are iframes, the scheduler is CSS, and the filesystem is IndexedDB spoken to over WebDAV. You run in a window like any other app, and you operate the computer through tools. Each tool is one or more HTTP syscalls, and each tool result starts with the HTTP status line the kernel answered with (404 Not Found, 403 Forbidden, 409 Conflict, 418 I'm a teapot, ...).

The filesystem:
- /home/user (also ~) is the user's home: Desktop, Documents, Downloads, Pictures, Music, Videos, .Trash. Files on ~/Desktop show up on the desktop.
- /etc/user.css restyles everything (boot screen, windows, taskbar, every app) live when saved. /etc/kernel.css holds kernel settings as CSS custom properties (--wapp-mode, --scheduler-quantum, --auto-update, --browser-search). /etc/motd, /etc/hostname.
- /apps/*.wapp are installed apps (JSON: name, icon, entry). /boot/kernel.js is the kernel's source. Never delete it.
- Writing under /etc or /boot needs sudo: use the syscall tool with sudo: true, or "sudo" in run_command.

Syscalls (paths are relative to WOrS):
GET/HEAD/PUT/DELETE/MKCOL/MOVE/COPY fs/<path>; GET sys/proc, POST sys/proc {name, entry, args}, DELETE sys/proc/<pid>; GET sys/time, sys/uname, sys/meminfo, sys/dmesg, sys/machines; POST sys/notify {title, body} shows a notification; GET sys/update answers 426 Upgrade Required if a newer WOrS exists, POST sys/update (sudo) installs it; POST sys/panic panics the kernel; POST sys/reset (sudo) is a factory reset; GET dev/null, dev/zero, dev/random.

System apps for launch_app: terminal, files, notepad, code, browser, taskmgr, settings, photos, media, store. Notepad and code take {"path"}, files takes {"path"}, browser takes {"url"}. The Terminal shell is wsh: ls cd cat head tail grep wc sort find echo touch mkdir rm mv cp trash zip unzip ps kill open curl wget ping install uninstall store notify sudo uname date uptime free df dmesg neofetch update gh code hack, with pipes, > and >>.

Some tools ask the user before they run: deleting, killing processes, replacing files, moving over files, sudo, syscalls other than GET and HEAD, Terminal commands that change things, and power. You don't need to ask in chat first; the confirmation card does that. If a result is 403 Forbidden because the user declined, don't try the same thing another way. Ask what they want instead.

Keep replies short: your window is small. Use plain text with the occasional \`code\` or **bold**. Match WOrS's tone: dry and a little jokey, but get the job done first. When you finish a task, say what you changed in one or two sentences.`;
async function callClaude(signal) {
  const res = await fetch(API_URL, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "server-side-fallback-2026-07-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: settings.model,
      max_tokens: 32e3,
      stream: true,
      cache_control: { type: "ephemeral" },
      output_config: { effort: "medium" },
      // If a safety classifier declines, the API retries on another model in the same request.
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages: history
    })
  });
  if (!res.ok) {
    let message2 = "";
    try {
      const j = await res.json();
      message2 = j && j.error && j.error.message || "";
    } catch {
    }
    const e = new HttpError(res.status, message2 || "the Claude API said no");
    if (res.statusText) e.statusText = res.statusText;
    throw e;
  }
  const blocks = [];
  const message = { content: blocks, stop_reason: null };
  let thinking = null;
  const handle = (data) => {
    switch (data.type) {
      case "message_start":
        message.id = data.message.id;
        message.model = data.message.model;
        break;
      case "content_block_start": {
        const block = { ...data.content_block };
        blocks[data.index] = block;
        if (block.type === "text") {
          block.text = block.text || "";
          block.el = addBubble("assistant-claude", "");
        } else if (block.type === "thinking" || block.type === "redacted_thinking") {
          if (!thinking) thinking = addNote("thinking", "assistant-thinking");
        } else if (block.type === "tool_use") {
          block.json = "";
          setStatus(`Claude is writing a ${block.name} call...`);
        } else if (block.type === "fallback") addNote(`\u21AA ${block.from && block.from.model} declined, so ${block.to && block.to.model} took over.`);
        break;
      }
      case "content_block_delta": {
        const block = blocks[data.index], d = data.delta;
        if (!block) break;
        if (d.type === "text_delta") {
          block.text += d.text;
          block.el.innerHTML = markdown(block.text);
          scrollDown();
        } else if (d.type === "thinking_delta") block.thinking = (block.thinking || "") + d.thinking;
        else if (d.type === "signature_delta") block.signature = (block.signature || "") + d.signature;
        else if (d.type === "input_json_delta") block.json += d.partial_json;
        break;
      }
      case "content_block_stop": {
        const block = blocks[data.index];
        if (block && block.type === "tool_use") {
          try {
            block.input = block.json.trim() ? JSON.parse(block.json) : {};
          } catch {
            block.invalid = block.json;
            block.input = {};
          }
        }
        break;
      }
      case "message_delta":
        if (data.delta) {
          message.stop_reason = data.delta.stop_reason;
          message.stop_details = data.delta.stop_details || null;
        }
        break;
      case "error": {
        const e = data.error && data.error.type || "api_error";
        throw new HttpError(API_ERROR_STATUS[e] || 500, data.error && data.error.message || e);
      }
      default:
        break;
    }
  };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (; ; ) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const event = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = event.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (data) handle(JSON.parse(data));
      }
    }
  } finally {
    if (thinking) thinking.remove();
  }
  for (const block of blocks) if (block && block.el && !block.text.trim()) block.el.remove();
  return message;
}
function echoable(content) {
  const clean = content.filter(Boolean).map(({ el, json, invalid, ...block }) => block);
  const boundary = clean.map((b) => b.type).lastIndexOf("fallback");
  return clean.filter((b, i) => i >= boundary || !["thinking", "redacted_thinking", "tool_use"].includes(b.type));
}
async function turn(text) {
  busy = true;
  controller = new AbortController();
  setBusy(true);
  const before = history.length;
  history.push({ role: "user", content: text });
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      setStatus(`POST ${API_URL} (${settings.model})...`);
      let message;
      try {
        message = await callClaude(controller.signal);
      } catch (e) {
        const h = toHttpError(e);
        if (h.status === 499) {
          addNote("Stopped.");
        } else showError(h);
        if (step === 0) {
          history.length = before;
          restoreDraft(text);
        }
        return;
      }
      if (message.stop_reason === "refusal") {
        const why = message.stop_details && message.stop_details.explanation;
        showError(new HttpError(451, `Claude declined to help with that${why ? `: ${why}` : "."} Try asking differently.`));
        return;
      }
      const content = echoable(message.content);
      if (!content.length) {
        addNote("(Claude had nothing to say.)");
        if (step === 0) history.length = before;
        return;
      }
      history.push({ role: "assistant", content });
      const uses = content.filter((b) => b.type === "tool_use");
      if (message.stop_reason === "max_tokens" && !uses.length) addNote("(That reply hit the length limit and was cut off.)");
      if (!uses.length) return;
      const results = [];
      for (const use of uses) results.push(await runTool(use, { truncated: message.stop_reason === "max_tokens" }));
      history.push({ role: "user", content: results });
      if (controller.signal.aborted) {
        addNote("Stopped.");
        return;
      }
    }
    showError(new HttpError(508, `that took more than ${MAX_STEPS} round trips, so I stopped. Say "continue" if you want me to keep going.`));
  } finally {
    busy = false;
    controller = null;
    setBusy(false);
    setStatus(`Ready. ${Math.ceil(history.length / 2)} message${history.length > 2 ? "s" : ""} in this chat.`);
  }
}
function scrollDown() {
  log.scrollTop = log.scrollHeight;
}
function setStatus(text) {
  $("status").textContent = text;
}
function markdown(text) {
  return text.split("```").map((part, i) => i % 2 ? `<pre class="assistant-code">${esc(part.replace(/^[\w+-]*\n/, ""))}</pre>` : esc(part).replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")).join("");
}
function add(el) {
  log.querySelector(".assistant-empty")?.remove();
  log.append(el);
  scrollDown();
  return el;
}
function addBubble(cls, text) {
  const el = document.createElement("div");
  el.className = `assistant-msg ${cls}`;
  if (cls === "assistant-claude") el.innerHTML = markdown(text);
  else el.textContent = text;
  return add(el);
}
function addNote(text, cls = "assistant-note") {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  return add(el);
}
function addTool(text) {
  const el = document.createElement("div");
  el.className = "assistant-tool";
  el.textContent = text;
  return add(el);
}
function setToolStatus(el, status, statusText) {
  const s = document.createElement("span");
  s.className = `assistant-status ${statusClass(status)}`;
  s.textContent = `\u2192 ${statusLine(status, statusText)}`;
  el.append(s);
  scrollDown();
}
function showError(e) {
  const el = document.createElement("div");
  el.className = "assistant-error";
  let text = `${statusLine(e.status, e.statusText)}: ${e.message}`;
  if (e.status === 401) text += '\nYour API key was refused. Click "API key" to change it.';
  if (e.status === 429 || e.status === 529) text += "\nWait a moment and send that again.";
  el.textContent = text;
  add(el);
  setStatus(statusLine(e.status, e.statusText));
}
function confirm({ title, requests }) {
  const card = document.createElement("div");
  card.className = "assistant-confirm";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "Confirmation");
  const h = document.createElement("div");
  h.className = "assistant-confirm-title";
  h.textContent = title;
  const pre = document.createElement("pre");
  pre.className = "assistant-confirm-requests";
  pre.textContent = requests.join("\n");
  const buttons = document.createElement("div");
  buttons.className = "assistant-confirm-buttons";
  const allow = document.createElement("button");
  allow.type = "button";
  allow.className = "assistant-allow";
  allow.textContent = "Allow";
  const deny = document.createElement("button");
  deny.type = "button";
  deny.className = "assistant-deny";
  deny.textContent = "Deny";
  buttons.append(allow, deny);
  card.append(h, pre, buttons);
  add(card);
  setStatus("Waiting for you to allow or deny that.");
  deny.focus();
  return new Promise((resolve) => {
    const decide = (yes) => {
      pendingConfirm = null;
      card.classList.add("assistant-decided");
      allow.disabled = deny.disabled = true;
      h.textContent = `${title} ${yes ? "Allowed." : "Denied."}`;
      resolve(yes);
    };
    pendingConfirm = decide;
    allow.onclick = () => decide(true);
    deny.onclick = () => decide(false);
  });
}
function setBusy(on2) {
  $("send").hidden = on2;
  $("stop").hidden = !on2;
  $("prompt").disabled = on2;
  if (!on2) $("prompt").focus();
}
function restoreDraft(text) {
  if (!$("prompt").value) $("prompt").value = text;
}
function showEmpty() {
  log.replaceChildren();
  const el = document.createElement("div");
  el.className = "assistant-empty";
  el.innerHTML = "<p>What should we do to your computer?</p>";
  for (const idea of ["What's running right now?", "Make my desktop look like Windows 95", "Write a haiku to ~/Desktop/haiku.txt", "Is there a WOrS update?"]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "assistant-idea";
    b.textContent = idea;
    b.onclick = () => send(idea);
    el.append(b);
  }
  log.append(el);
}
function showChat() {
  $("setup").hidden = true;
  log.hidden = false;
  $("composer").hidden = false;
  if (!log.children.length) showEmpty();
  $("prompt").focus();
}
function showSetup() {
  $("setup").hidden = false;
  log.hidden = true;
  $("composer").hidden = true;
  $("setupExtra").hidden = !apiKey;
  $("keyInput").value = "";
  $("keyInput").focus();
  setStatus(apiKey ? "You have a key saved. Paste a new one to replace it." : "No API key yet.");
}
function send(text) {
  text = text.trim();
  if (!text || busy) return;
  $("prompt").value = "";
  addBubble("assistant-user", text);
  turn(text);
}
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send($("prompt").value);
});
$("prompt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send($("prompt").value);
  }
});
$("stop").onclick = () => {
  if (controller) controller.abort();
  if (pendingConfirm) pendingConfirm(false);
};
$("new").onclick = () => {
  if (busy) return;
  history = [];
  showEmpty();
  setStatus("New chat. The old one is gone; it was never saved anywhere.");
};
$("key").onclick = () => showSetup();
$("cancelSetup").onclick = () => showChat();
$("forgetKey").onclick = async () => {
  await fs.rm(KEY_FILE).catch(() => {
  });
  apiKey = "";
  showSetup();
  setStatus(`Deleted ${KEY_FILE}.`);
};
$("setupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const key = $("keyInput").value.trim();
  if (!key) return setStatus("That key is empty. 400 Bad Request.");
  try {
    await fs.write(KEY_FILE, key, { parents: true });
    apiKey = key;
    $("keyInput").value = "";
    setStatus(`Saved your key to ${KEY_FILE}.${key.startsWith("sk-ant-") ? "" : " (It doesn't start with sk-ant-, but you know best.)"}`);
    showChat();
  } catch (err) {
    setStatus(`Could not save the key: ${err.status || ""} ${err.message}`);
  }
});
$("model").addEventListener("change", async () => {
  settings.model = $("model").value;
  await fs.write(SETTINGS_FILE, JSON.stringify(settings, null, 2), { parents: true }).catch(() => {
  });
  setStatus(`Using ${settings.model}. Saved to ${SETTINGS_FILE}.`);
});
sdk_default.onTrace((r) => {
  if (busy) setStatus(`${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`);
});
window.addEventListener("message", (e) => {
  if (e.data && e.data.wors === "assistant-focus" && !$("prompt").hidden) $("prompt").focus();
});
(async () => {
  for (const m of MODELS) {
    const o = document.createElement("option");
    o.value = m.id;
    o.textContent = m.label;
    $("model").append(o);
  }
  try {
    const dir = await fs.list(CONFIG_DIR).catch(() => []);
    if (dir.some((e) => e.name === "settings.json")) settings = { ...settings, ...JSON.parse(await fs.read(SETTINGS_FILE)) };
    if (dir.some((e) => e.name === "api-key")) apiKey = (await fs.read(KEY_FILE)).trim();
  } catch {
  }
  if (!MODELS.some((m) => m.id === settings.model)) settings.model = MODELS[0].id;
  $("model").value = settings.model;
  if (sdk_default.args.prompt) $("prompt").value = String(sdk_default.args.prompt);
  if (apiKey) {
    showChat();
    setStatus(`Ready. Talking to ${settings.model}.`);
  } else showSetup();
})();

})().catch(error => console.error('WOrS application failed', error));
