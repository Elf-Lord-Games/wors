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

// lazy:os/chat.js
var chat_exports = {};
__export(chat_exports, {
  then: () => then
});
async function load() {
  const response = await fetch(new URL("runtime/dist/os-chat.js", globalThis.__worsBase));
  if (!response.ok) throw new Error("Cannot load runtime/dist/os-chat.js: HTTP " + response.status);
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
var init_chat = __esm({
  "lazy:os/chat.js"() {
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
  for (let i = 0; ; i++) {
    const x = a.pre[i], y = b.pre[i];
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
async function sha512(blob) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw fail(501, "there's no SubtleCrypto here (not a secure context), so nothing can be checked");
  const digest = new Uint8Array(await blob.arrayBuffer().then(subtle.digest.bind(subtle, "SHA-512")));
  return `sha512-${btoa(String.fromCharCode(...digest))}`;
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
  const pin = ctx.pins && ctx.pins[name];
  if (ctx.pins && !(pin && !alias && pin.version === range)) throw fail(422, `${name}@${range} isn't on the list of packages to install. Not installing it.`);
  const doc = await packument(ctx, alias ? alias.name : name);
  if (pin && !(doc.versions && doc.versions[pin.version])) throw fail(404, `${name}@${pin.version} is no longer in the registry`);
  const v = pickVersion(doc, range);
  const existing = await readPkg(dir);
  if (existing && !pin && (existing.version === v.version || !top && satisfies(existing.version, range))) {
    ctx.claimed.set(dir, existing.version);
    return { name, version: existing.version, dir, pkg: existing, fresh: false };
  }
  ctx.claimed.set(dir, v.version);
  const dist = v.dist || {};
  if (!dist.tarball) throw fail(502, `${name}@${v.version} has no tarball`);
  if (pin && new URL(dist.tarball).origin !== new URL(ctx.registry).origin) throw fail(502, `${name}@${v.version}: the registry points to another server, ${new URL(dist.tarball).host}. Not downloading it.`);
  ctx.log(`GET ${dist.tarball}`);
  const tgz = await (await get(dist.tarball, `${name}@${v.version}`)).blob();
  const checked = await verify(tgz, dist, `${name}@${v.version}`);
  if (pin && await sha512(tgz) !== pin.integrity) throw fail(422, `${name}@${v.version} isn't the copy WOrS checked: its sha512 is different. Not installing it.`);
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
  if (pin && pin.complete) return { name, version: v.version, dir, pkg, fresh: true };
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
function relativeMap(map, file) {
  const up = "../".repeat(file.split("/").length - 1);
  const rel = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => f(k, v)));
  const at = (u) => u.startsWith(prefix) ? up + u.slice(prefix.length) : u;
  const out = { imports: rel(map.imports, (k, v) => [k, at(v)]) };
  if (map.scopes) out.scopes = rel(map.scopes, (k, v) => [at(k), rel(v, (n, u) => [n, at(u)])]);
  return out;
}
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
      const tag = `<script type="importmap">${JSON.stringify(relativeMap(await importMap(), file))}<\/script>`;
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
    isolated: true,
    size: bundled ? "2.4 GB (node_modules not included)" : "see node_modules",
    npm: `${pkg.name}@${pkg.version}`,
    description: pkg.description || "",
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(path, JSON.stringify(wapp, null, 2));
  return path;
}
async function install(specs, { log = () => {
}, pins = null } = {}) {
  if (typeof specs === "string") specs = [specs];
  if (!specs.length) throw fail(400, "usage: npm install <package>[@version] ...");
  const t0 = performance.now();
  const ctx = { registry: await registry(), packuments: /* @__PURE__ */ new Map(), claimed: /* @__PURE__ */ new Map(), added: [], log, root: ROOT, pins };
  const world = await readWorld();
  const packages = [];
  for (const spec of specs) {
    const { name, range } = parseSpec(spec);
    const placed = await place(ctx, name, range, ROOT, true);
    const app = pins ? null : await makeApp(placed.pkg, placed.dir);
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
async function uninstall2(names, { log = () => {
} } = {}) {
  if (typeof names === "string") names = [names];
  if (!names.length) throw fail(400, "usage: npm uninstall <package> ...");
  const world = await readWorld();
  const removed = [];
  for (const name of names) {
    const { name: n } = parseSpec(name);
    if (!await fs.exists(`${ROOT}/${n}`)) throw fail(404, `${n} is not installed`);
    const app = world.explicit[n]?.app || await appFor(n);
    if (app) await uninstall(app).catch(() => {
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
var npm = { install, installProject, uninstall: uninstall2, ls, search, discover, files, appEntryIn, KNOWN_APPS, APP_DIRS, url, importMap, parseSpec, satisfies, compare, pickVersion, untgz, sha512, registry, ROOT, WORLD };

// os/appid.js
var label = (s, max = 63) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
function hash(s) {
  let h2 = 0xcbf29ce484222325n;
  for (const c of new TextEncoder().encode(s)) h2 = BigInt.asUintN(64, (h2 ^ BigInt(c)) * 0x100000001b3n);
  return h2.toString(36);
}
function appId(entry) {
  const s = String(entry);
  const dir = (s.match(/^fs:\/apps\/([^/]+)\//) || [])[1];
  if (dir) return label(dir) || null;
  const pkg = (s.match(/^fs:\/node_modules\/((?:@[^/]+\/)?[^/@][^/]*)\//) || [])[1];
  if (!pkg) return null;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pkg) && pkg.length <= 58 ? `npm--${pkg}` : `npm--${label(pkg, 40) || "x"}--${hash(pkg)}`;
}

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
function formatTime(d, { hour12 = false, seconds = false } = {}) {
  let h2 = d.getHours();
  let suffix = "";
  if (hour12) {
    suffix = h2 < 12 ? " AM" : " PM";
    h2 = h2 % 12 || 12;
  }
  return `${hour12 ? h2 : pad(h2)}:${pad(d.getMinutes())}${seconds ? ":" + pad(d.getSeconds()) : ""}${suffix}`;
}
function formatDate(d, { long = false } = {}) {
  if (long) return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return `${DAYS[d.getDay()].slice(0, 3)} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
}
function ago(then2, now = Date.now()) {
  const s = Math.max(0, Math.round((now - then2) / 1e3));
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
    for (let i = 0; i < s.length; i++) buf[o2 + i] = s.charCodeAt(i);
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
    for (let i = 0; i < n; i++) {
      const env = (i < attack ? i / attack : 1) * Math.exp(-4 * i / n);
      const v = t.hz ? Math.sin(2 * Math.PI * t.hz * i / rate) * env * (t.gain ?? 0.5) : 0;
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
  const i = handlers2.findIndex(([n]) => n === want);
  return i <= 0 ? handlers2 : [handlers2[i], ...handlers2.slice(0, i), ...handlers2.slice(i + 1)];
}
var THEMES_DIR = "/etc/themes";
var SNIPPETS_DIR = "/etc/user.d";
var SCRIPTS_FILE = "/etc/user.d/scripts.json";
var SHORTCUTS_FILE = "/etc/shortcuts.json";
var STARTUP_FILE = "/etc/startup.json";
function themeSlug(name) {
  return String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "theme";
}
var themePath = (slug2) => `${THEMES_DIR}/${slug2}.css`;
var activeRe = /\/\* wors:active-theme \*\/\n?@import url\("themes\/([a-z0-9-]+)\.css"\);\n?\/\* \/wors:active-theme \*\/\n?/;
function activeTheme(userCss) {
  const m = String(userCss || "").match(activeRe);
  return m ? m[1] : "";
}
function setActiveTheme(userCss, slug2) {
  const t = String(userCss || "").replace(activeRe, "");
  return slug2 ? `/* wors:active-theme */
@import url("themes/${themeSlug(slug2)}.css");
/* /wors:active-theme */
${t}` : t;
}
function themeMeta(css, slug2 = "") {
  const m = String(css || "").match(/^\s*\/\* wors-theme (\{.*?\}) \*\//);
  let meta = {};
  if (m) {
    try {
      meta = JSON.parse(m[1]);
    } catch {
      meta = {};
    }
  }
  return { ...meta, name: String(meta.name || slug2 || "Untitled") };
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
  /** { secret: true } for a key or token: encrypted at rest, never served to an installed app, left out of backups. */
  async write(p, data, { parents = false, secret = false } = {}) {
    const headers = {};
    if (parents) headers["X-WOrS-Parents"] = "1";
    if (secret) headers["X-WOrS-Secret"] = "1";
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
  return proc.spawn({ name: w.name, title: w.name, icon: w.icon, entry: w.entry, bundled: !!w.bundled, isolated: !!w.isolated, ...extra });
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
      const slug2 = e.name.slice(0, -4);
      out.push({ slug: slug2, path: themePath(slug2), ...themeMeta(await fs.read(themePath(slug2)).catch(() => ""), slug2) });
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
    let slug2 = base2;
    for (let i = 2; await fs.exists(themePath(slug2)); i++) slug2 = `${base2}-${i}`;
    return slug2;
  },
  /**
   * Make `slug` the active theme ('' for none). The first switch moves what
   * user.css had before themes (a preset, your own rules, the mode) into a
   * theme called "My look", so nothing is lost. Returns the previous user.css,
   * for Undo.
   */
  async switch(slug2) {
    const before = await fs.read("/etc/user.css").catch(() => "");
    if (slug2 && !await fs.exists(themePath(slug2))) throw new SysError({ status: 404, statusText: "Not Found" }, `no theme ${themePath(slug2)}`);
    let css = before;
    if (!activeTheme(before)) {
      const legacy = splitLegacy(before);
      if (legacy.css || legacy.mode !== "dark" || legacy.accent) {
        const mine = await themes.freeSlug("My look");
        await fs.write(themePath(mine), makeTheme("My look", legacy.css, legacy), { parents: true });
      }
      css = legacy.user;
    }
    const next = setActiveTheme(css, slug2);
    if (next !== before) await fs.write("/etc/user.css", next);
    return before;
  }
};
var shellPath = (path) => path.replace(/([\s\\'"|<>;&])/g, "\\$1");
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
  for (let i = 2; await fs.exists(`${TRASH}/${name}`); i++) name = `${base_} (${i})`;
  await fs.move(p, `${TRASH}/${name}`);
  const info = await trashInfo();
  info[name] = { from: p, deleted: (/* @__PURE__ */ new Date()).toISOString() };
  await fs.write(TRASH_INFO, JSON.stringify(info, null, 2));
  return name;
}
async function restoreFromTrash(name) {
  const info = await trashInfo();
  const from = info[name] && info[name].from || `/home/user/${name}`;
  let to = from;
  for (let i = 2; await fs.exists(to); i++) to = from.replace(/([^/])(\.[^./]*)?$/, `$1 (${i})$2`);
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
async function walk(dir, { maxDepth = Infinity, includeDirs = false, skipHidden = false } = {}) {
  const out = [];
  async function go(d, depth) {
    let list;
    try {
      list = await fs.list(d);
    } catch (e) {
      if (e.status === 404 || e.status === 403) return;
      throw e;
    }
    for (const e of list) {
      if (skipHidden && e.name.startsWith(".")) continue;
      const p = d === "/" ? "/" + e.name : `${d}/${e.name}`;
      if (e.type === "dir") {
        if (includeDirs) out.push({ path: p, type: "dir", size: 0 });
        if (depth < maxDepth) await go(p, depth + 1);
      } else out.push({ path: p, type: "file", size: e.size, mtime: e.mtime, ...e.secret ? { secret: true } : {} });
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
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n < 10 ? 1 : 0) + " " + u[i];
}
var esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
var someOf = (names) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
async function unzip(blob, { dirs = false, damaged = null } = {}) {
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
  let off = dv.getUint32(eocd + 16, true);
  const out = [];
  const td2 = new TextDecoder();
  if (off === 4294967295) throw new Error("zip files over 4 GB are not supported");
  if (dv.getUint16(eocd + 10, true) && dv.getUint32(off, true) !== 33639248) throw new Error("bad zip central directory");
  while (off < eocd && dv.getUint32(off, true) === 33639248) {
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const check = new Uint8Array([...buf.subarray(off + 16, off + 20), ...buf.subarray(off + 24, off + 28)]);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const local = dv.getUint32(off + 42, true);
    const name = td2.decode(buf.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (/^\/|(^|\/)\.\.(\/|$)/.test(name)) throw new Error(`this zip has a file that would land outside its folder: ${name}`);
    if (name.endsWith("/")) {
      if (dirs) out.push({ name, dir: true });
      continue;
    }
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + csize);
    if (method !== 0 && method !== 8) throw new Error(`unsupported zip compression method ${method} in ${name}`);
    const gz = [new Uint8Array([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]), ...method ? [data] : storedBlocks(data), check];
    try {
      out.push({ name, blob: new Blob([await new Response(new Blob(gz).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()]) });
    } catch {
      if (!damaged) throw new Error(`${name} is damaged in this zip`);
      damaged.push(name);
    }
  }
  return out;
}
function storedBlocks(data) {
  const out = [];
  for (let i = 0; i === 0 || i < data.length; i += 65535) {
    const part = data.subarray(i, i + 65535), n = part.length;
    out.push(new Uint8Array([i + 65535 >= data.length ? 1 : 0, n & 255, n >> 8, ~n & 255, ~n >> 8 & 255]), part);
  }
  return out;
}
async function unzipTo(blob, dir, mayReplace) {
  const all = await unzip(blob, { dirs: true });
  let entries = all.filter((e) => !e.dir);
  const names = new Set(entries.map((e) => norm("/" + e.name))), done = /* @__PURE__ */ new Set();
  for (const e of entries) {
    let to = norm("/" + e.name);
    for (let n = 2; done.has(to); n++) {
      const next = norm("/" + e.name).replace(/(\.[^./]+)?$/, (ext) => ` (${n})${ext}`);
      if (!names.has(next)) to = next;
    }
    done.add(to);
    e.name = to.slice(1);
  }
  const taken = [];
  for (const e of entries) if ((await fs.stat(`${dir}/${e.name}`))?.type === "file") taken.push(e);
  if (taken.length && !await mayReplace(taken.map((e) => e.name))) entries = entries.filter((e) => !taken.includes(e));
  for (const e of entries) await fs.write(`${dir}/${e.name}`, e.blob, { parents: true });
  for (const e of all) if (e.dir && !await fs.exists(`${dir}/${e.name}`)) await fs.mkdir(`${dir}/${e.name}`, { parents: true });
  return entries.length;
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
  if (offset + cdSize >= 4294967295) throw Object.assign(new Error("a zip file made here can hold up to 4 GB"), { status: 413, statusText: "Content Too Large" });
  const count = Math.min(files2.length, 65535);
  if (count === 65535) {
    const z = new DataView(new ArrayBuffer(76));
    const u64 = (at, n) => z.setBigUint64(at, BigInt(n), true);
    z.setUint32(0, 101075792, true);
    u64(4, 44);
    z.setUint16(12, 45, true);
    z.setUint16(14, 45, true);
    u64(24, files2.length);
    u64(32, files2.length);
    u64(40, cdSize);
    u64(48, offset);
    z.setUint32(56, 117853008, true);
    u64(64, offset + cdSize);
    z.setUint32(72, 1, true);
    central.push(new Uint8Array(z.buffer));
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 101010256, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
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
  const slug2 = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const names = files2.map((f) => f.name.replace(/^\/+/, ""));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  let strip = "";
  if (tops.size === 1 && names.every((n) => n.includes("/"))) strip = [...tops][0] + "/";
  const rel = files2.map((f, i) => ({ path: names[i].slice(strip.length), blob: f.blob }));
  const index = rel.find((f) => f.path.toLowerCase() === "index.html") || rel.find((f) => /(^|\/)index\.html$/i.test(f.path));
  if (!index) throw new Error("no index.html found: a web app needs one");
  const root = `/apps/${slug2}`;
  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  for (const f of rel) await fs.write(`${root}/${f.path}`, f.blob, { parents: true });
  const totalBytes = rel.reduce((a, f) => a + f.blob.size, 0);
  const wapp = {
    name: appName,
    icon,
    entry: `fs:${root}/${index.path}`,
    bundled,
    isolated: true,
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(`/apps/${slug2}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug2}.wapp`;
}
async function uninstall(wappPath) {
  const w = await fs.readJson(wappPath).catch(() => null);
  const app = w && appId(w.entry);
  const dir = (String(w && w.entry).match(/^fs:\/apps\/([^/]+)\//) || [])[1];
  if (app) {
    for (const p of await proc.list()) if (appId(p.entry) === app) await proc.kill(p.pid).catch(() => {
    });
  }
  const gone = (e) => {
    if (e.status !== 404) throw e;
  };
  await fs.rm(wappPath).catch(gone);
  if (dir) await fs.rm(`/apps/${dir}`, { recursive: true }).catch(gone);
  if (!app || !w.isolated) return true;
  await fs.rm(`/etc/grants/${app}.json`).catch(gone);
  if (!await canIsolate()) return true;
  try {
    return await window.top.document.worsForget(app);
  } catch (e) {
    console.error(`WOrS: could not clear what ${app} saved`, e);
    return false;
  }
}
async function confirmUninstall(name, isolated) {
  const own = isolated && await canIsolate() ? " and everything it saved inside itself" : "";
  return confirmDialog(`Uninstall ${name}? Its files in /apps${own} go too. Your documents stay.`, { title: "Uninstall", ok: "Uninstall", danger: true });
}
var isolating = null;
function canIsolate() {
  isolating ??= fetch(base + ".wors/isolation", { cache: "no-store" }).then((r) => r.ok && r.json()).then((j) => !!(j && j.suffix), () => false);
  return isolating;
}
async function installUrl(appName, url2, { icon = "\u{1F30D}", bundled = true } = {}) {
  const slug2 = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const wapp = { name: appName, icon, entry: url2, bundled, size: bundled ? "2.4 GB" : "0 B (it lives on someone else's computer)", installed: (/* @__PURE__ */ new Date()).toISOString() };
  await fs.write(`/apps/${slug2}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug2}.wapp`;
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
function pick({ mode = "open", name = "", title = "" } = {}) {
  if (window.__worsApp) {
    return window.__worsApp.then((port) => new Promise((resolve, reject) => {
      if (!port) return reject(new SysError({ status: 503, statusText: "Service Unavailable" }, "no window manager to show the dialog"));
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => resolve(e.data && typeof e.data.path === "string" ? e.data.path : null);
      port.postMessage({ wors: "pick", mode, name, title }, [ch.port2]);
    }));
  }
  return pickDialog({ mode, name, title });
}
function pickDialog({ mode = "open", name = "", title = "", start = "/home/user" } = {}) {
  ensureDialogStyle();
  if (!document.getElementById("wors-pick-style")) {
    const style = document.createElement("style");
    style.id = "wors-pick-style";
    style.textContent = `
:where(.wors-pick) { width: min(520px, 94vw); }
:where(.wors-pick-bar) { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; font-size: 13px; }
:where(.wors-pick-where) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--wors-muted, #9a9cb8); }
:where(.wors-pick-list) { list-style: none; margin: 0; padding: 4px; height: 260px; overflow: auto; border: 1px solid var(--wors-border, rgba(255,255,255,.15)); border-radius: 8px; background: var(--wors-input-bg, #12131f); }
:where(.wors-pick-list button) { display: block; width: 100%; text-align: left; padding: 5px 8px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; cursor: pointer; }
:where(.wors-pick-list button:hover, .wors-pick-list button:focus-visible) { background: var(--wors-surface-2, #2b2d48); }
:where(.wors-pick-list button[aria-pressed="true"]) { background: var(--wors-accent, #6c5ce7); color: var(--wors-accent-fg, #fff); }
:where(.wors-pick-name) { box-sizing: border-box; width: 100%; margin-top: 8px; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--wors-border, rgba(255,255,255,.2)); background: var(--wors-input-bg, #12131f); color: inherit; font: inherit; }`;
    document.head.append(style);
  }
  const verb = { open: "Open", save: "Save", folder: "Choose" }[mode] || "Open";
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "wors-dialog wors-pick";
    dialog.setAttribute("aria-label", title || `${verb} a ${mode === "folder" ? "folder" : "file"}`);
    dialog.innerHTML = '<form method="dialog"><h2 class="wors-dialog-title"></h2><div class="wors-pick-bar"><button type="button" class="wors-pick-up">\u2191 Up</button><span class="wors-pick-where"></span></div><ul class="wors-pick-list" aria-label="Files"></ul><div class="wors-dialog-buttons"><button type="button" class="wors-dialog-cancel">Cancel</button><button value="ok" class="wors-dialog-ok"></button></div></form>';
    dialog.querySelector(".wors-dialog-title").textContent = dialog.getAttribute("aria-label");
    const list = dialog.querySelector(".wors-pick-list");
    const where = dialog.querySelector(".wors-pick-where");
    const ok = dialog.querySelector(".wors-dialog-ok");
    ok.textContent = verb;
    let input = null;
    if (mode === "save") {
      input = Object.assign(document.createElement("input"), { className: "wors-pick-name", value: name, spellcheck: false });
      input.setAttribute("aria-label", "File name");
      list.after(input);
    }
    let dir = norm(start);
    let chosen = null;
    const refresh = () => {
      ok.disabled = mode === "open" ? !chosen : mode === "save" ? !input.value.trim() || input.value.includes("/") : false;
    };
    if (input) input.addEventListener("input", refresh);
    const show = async (d) => {
      let entries;
      try {
        entries = await fs.list(d);
      } catch {
        return;
      }
      dir = d;
      chosen = null;
      where.textContent = dir;
      list.replaceChildren(...entries.filter((e) => !e.name.startsWith(".") && (mode !== "folder" || e.type === "dir")).sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1).map((e) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = (e.type === "dir" ? "\u{1F4C1} " : "\u{1F4C4} ") + e.name;
        const path = (dir === "/" ? "" : dir) + "/" + e.name;
        if (e.type === "dir") b.addEventListener("click", () => show(path));
        else {
          b.addEventListener("click", () => {
            for (const x of list.querySelectorAll("[aria-pressed]")) x.removeAttribute("aria-pressed");
            b.setAttribute("aria-pressed", "true");
            chosen = path;
            if (input) input.value = e.name;
            refresh();
          });
          b.addEventListener("dblclick", () => {
            chosen = path;
            dialog.close("ok");
          });
        }
        const li = document.createElement("li");
        li.append(b);
        return li;
      }));
      refresh();
    };
    dialog.querySelector(".wors-pick-up").addEventListener("click", () => dir !== "/" && show(dir.slice(0, dir.lastIndexOf("/")) || "/"));
    dialog.querySelector(".wors-dialog-cancel").addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (dialog.returnValue !== "ok") return resolve(null);
      if (mode === "folder") return resolve(dir);
      if (mode === "save") return resolve((dir === "/" ? "" : dir) + "/" + input.value.trim());
      resolve(chosen);
    });
    document.body.append(dialog);
    dialog.showModal();
    show(dir);
  });
}
function toast(message, { title = "", error = false, actions = [] } = {}) {
  try {
    const wm = window.top.wors;
    if (wm && wm.toast) return wm.toast(message, error ? "wors-toast-error" : "", title, { actions });
  } catch {
  }
  if (window.__worsApp) {
    return window.__worsApp.then((port) => port ? port.postMessage({ wors: "toast", message, error, title }) : notify(title || "WOrS", message));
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
  const row = (label2, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label2;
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
  someOf,
  unzip,
  unzipTo,
  zip,
  installFiles,
  installUrl,
  uninstall,
  confirmUninstall,
  SysError,
  enc,
  notify,
  trash,
  restoreFromTrash,
  emptyTrash,
  TRASH,
  walk,
  download,
  shellPath,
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
  pick,
  pickDialog,
  canIsolate,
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
var APP_SUFFIX = null;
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
var slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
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
  try {
    const r = await fetch(base + ".wors/isolation", { cache: "no-store" });
    const j = r.ok && (r.headers.get("content-type") || "").includes("json") ? await r.json() : null;
    if (j && /^[a-z0-9.-]+$/.test(j.suffix || "")) APP_SUFFIX = j.suffix;
  } catch {
  }
  if (APP_SUFFIX) document.head.append(h("script", { type: "module", src: base + "os/isolation.js" }));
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
    const clean = new URL(location.href);
    ["code", "state"].forEach((k) => clean.searchParams.delete(k));
    history.replaceState(null, "", clean.href);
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
  if (!KIOSK && sessionStorage.getItem("wors-locked") === "1") lock(true);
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
    const { createChat, chatBackends } = await Promise.resolve().then(() => (init_chat(), chat_exports));
    const installed = chatBackends({ fs, npm: sdk_default.npm });
    chat = createChat({
      fs,
      backends: Object.fromEntries(installed.names.map((name) => [name, () => installed.load(name)])),
      WebSocket,
      fetch,
      log: (e) => console.error("chat:", e),
      isLocked: () => locked,
      isWatching: (person) => !document.hidden && !locked && [...wins.values()].some((w) => w.proc.entry === CHAT_ENTRY && w.el.classList.contains("wors-focused") && w.titleText.textContent === `Chat: ${person.name}`),
      notify: ({ title, body, person }) => toast2(body, "wors-toast-chat", title, { notification: { title, icon: "\u{1F4AC}" }, icon: "\u{1F4AC}", actions: locked ? [] : [{ label: "Open", action: () => openChat(person) }] })
    });
    await chat.start();
  })().catch((e) => {
    chatStarting = null;
    console.error("chat:", e);
  });
}
addEventListener("online", () => {
  if (chat) chat.wake();
  else startChat();
});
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
  const v = assetValue(kernelVar(`--wors-icon-${slug(name)}`));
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
    const i = list.indexOf(name);
    btn.hidden = i < 0;
    btn.style.order = String(i);
  }
}
async function startupItems() {
  const items = parseStartup(await fs.read(STARTUP_FILE).catch(() => ""));
  for (const it of items) {
    const a = apps.find((x) => x.name.toLowerCase() === it.toLowerCase() || slug(x.name) === slug(it));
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
  for (const [file, hash2] of Object.entries(approved || {})) {
    if (!/^[\w.-]+\.js$/.test(file) || ranScripts.has(`${file}:${hash2}`)) continue;
    const text = await fs.read(`${SNIPPETS_DIR}/${file}`).catch(() => null);
    if (text === null) continue;
    if (await sha256(text) !== hash2) {
      toast2(`${SNIPPETS_DIR}/${file} changed since you turned it on, so it didn't run. Turn it on again in Settings.`, "wors-toast-error");
      continue;
    }
    ranScripts.add(`${file}:${hash2}`);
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
function iconButton({ glyph, label: label2, title, dataApp, open: open2, menu }) {
  const b = h(
    "button",
    { class: "wors-icon", type: "button", role: "listitem", "data-app": dataApp, title },
    h("span", { class: "wors-icon-glyph" }, glyph),
    h("span", { class: "wors-icon-label" }, label2)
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
    dataApp: slug(a.name),
    title: `${a.name}${a.bundled ? " (bundles its own WOrS, " + (a.size || "2.4 GB") + ")" : ""}`,
    open: () => launchApp(a),
    menu: () => [
      { label: "Open", icon: "\u25B6\uFE0F", action: () => launchApp(a) },
      { label: a.bundled ? "Open with the shared kernel" : "Open", icon: "\u{1F9E0}", action: () => sdk_default.launch(a.path, { bundled: false }), hidden: !a.bundled },
      "-",
      { label: "Show .wapp file", icon: "\u{1F9FE}", action: () => sdk_default.run("notepad", { path: a.path }) },
      { label: a.system ? "Uninstall (system app)" : "Uninstall", icon: "\u{1F5D1}\uFE0F", disabled: !!a.system, action: () => uninstall3(a) }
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
async function uninstall3(a) {
  if (a.system) return;
  if (!await sdk_default.confirmUninstall(a.name, a.isolated)) return;
  try {
    const clear = await sdk_default.uninstall(a.path);
    toast2(`${a.name} uninstalled. ${!clear ? "What it saved in the browser couldn't be cleared." : a.bundled ? "2.4 GB freed. (Not really.)" : ""}`);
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
    { label: "Close all windows", icon: "\u2716\uFE0F", action: async () => {
      for (const pid2 of [...wins.keys()]) await closeWin(pid2);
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
    ["Lock", "\u{1F512}", () => lock(), "lock screen away"],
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
  const item = (label2, icon, fn, cls = "", sub = "") => {
    const b = h(
      "button",
      { class: `wors-menu-item ${cls}`, type: "button" },
      h("span", { class: "wors-menu-icon", "aria-hidden": "true" }, icon),
      h("span", { class: "wors-menu-label" }, label2, sub ? h("small", { class: "wors-menu-sub" }, sub) : null)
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
        lock();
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
  const runSearch = async () => {
    const raw = search2.value.trim();
    const q = raw.toLowerCase();
    if (!q) return renderApps();
    const hits = [];
    const named = apps.filter((a) => matches(q, a.name.toLowerCase()));
    named.sort((a, b) => b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q) || a.name.localeCompare(b.name));
    for (const a of named) hits.push(item(a.name, appGlyph(a.name, a.icon || "\u{1F5D4}"), () => launchApp(a), "", "App"));
    for (const [label2, tab, icon, words] of SETTINGS_PAGES) {
      if (matches(q, `${label2} ${words} settings`.toLowerCase())) hits.push(item(label2, icon, () => sdk_default.run("settings", { tab }), "", "Settings"));
    }
    for (const [label2, icon, fn, words] of systemActions()) {
      if (matches(q, `${label2} ${words}`.toLowerCase())) hits.push(item(label2, icon, fn, "", "System"));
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
  };
  const doSearch = debounce(runSearch, 120);
  search2.addEventListener("input", doSearch);
  search2.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    await runSearch();
    const first = results.querySelector(".wors-menu-item");
    if (first && !menuEl.hidden) first.click();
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
  const i = items.indexOf(document.activeElement);
  const next = e.key === "ArrowDown" ? (i + 1) % items.length : i <= 0 ? items.length - 1 : i - 1;
  items[next].focus();
}
function powerMenu(x, y) {
  contextMenu(x, y, [
    { label: "Lock", icon: "\u{1F512}", hint: "Alt+L", action: () => {
      closeMenu();
      lock();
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
async function okToEndSession(verb) {
  const dirty = [...wins.values()].map((w) => w.proc.title || "").filter((t) => t.endsWith(" \u2022")).map((t) => t.slice(0, -2));
  if (!dirty.length) return true;
  return sdk_default.confirm(
    `${dirty.length === 1 ? "This window has" : "These windows have"} unsaved changes:
${dirty.map((t) => `\u2022 ${t}`).join("\n")}

${verb} anyway, and lose them?`,
    { title: "Unsaved changes", ok: `${verb} anyway`, danger: true }
  );
}
async function reboot(ask2 = true) {
  if (ask2 !== false && !await okToEndSession("Restart")) return;
  shuttingDown = true;
  await saveSessionNow();
  if (HOST) {
    hostPower("reboot");
    return;
  }
  sessionStorage.setItem("wors-fastboot", "1");
  location.reload();
}
async function signOut() {
  if (!await okToEndSession("Sign out")) return;
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem("wors-locked");
  reboot(false);
}
async function hostPower(action) {
  try {
    await fetch(base + `_host/${action}`, { method: "POST", headers: { "X-WOrS-Host": "1" } });
  } catch {
  }
}
async function shutdown() {
  if (!await okToEndSession("Shut down")) return;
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
function lock(silent = false) {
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
  unlockBtn.addEventListener("click", unlock);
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
    if (sy !== null && e.clientY - sy < -60) unlock();
    sy = null;
  });
  document.body.append(lockEl);
  if (dimEl) document.body.append(dimEl);
  unlockBtn.focus();
  if (!silent) playSound("lock");
}
function unlock() {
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
  lock(true);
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
function overlay(cls, label2, ...content) {
  closeOverlay();
  closeMenu();
  closeCtx();
  closePanel();
  const close = h("button", { class: "wors-overlay-close", type: "button", "aria-label": "Close" }, "\xD7");
  close.addEventListener("click", closeOverlay);
  const card = h("div", { class: `wors-overlay-card ${cls}`, role: "dialog", "aria-modal": "true", "aria-label": label2 }, close, ...content);
  overlayEl = h("div", { class: "wors-overlay" }, card);
  overlayEl.addEventListener("pointerdown", (e) => {
    if (e.target === overlayEl) closeOverlay();
  });
  document.body.append(overlayEl);
  return { card, close };
}
var keyCaps = (keys) => keys.split(" / ").map((alt, i) => [i ? " / " : null, alt.split(/\+(?=.)/).map((k, j) => [j ? "+" : null, h("kbd", {}, k)])]);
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
  const { el, order, i } = switcher;
  el.replaceChildren(h("div", { class: "wors-switcher-list" }, order.map((w, k) => {
    const b = h(
      "div",
      { class: "wors-switcher-item" + (k === i ? " wors-switcher-current" : "") + (w.minimized ? " wors-switcher-min" : ""), role: "option", "aria-selected": String(k === i), "data-pid": w.proc.pid },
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
  const tile = (icon, label2, sub, on2, fn) => {
    const b = h(
      "button",
      { class: "wors-qs-tile" + (on2 ? " wors-qs-on" : ""), type: "button", "aria-pressed": on2 === null ? null : String(!!on2) },
      h("span", { class: "wors-qs-icon", "aria-hidden": "true" }, icon),
      h("span", { class: "wors-qs-label" }, label2),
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
      lock();
    }),
    tile("\u2699\uFE0F", "Settings", "All settings", null, () => {
      closePanel();
      sdk_default.run("settings");
    })
  );
  const slider = (icon, label2, min, value, oninput, onchange) => {
    const r = h("input", { class: "wors-qs-range", type: "range", min: String(min), max: "100", step: "1", value: String(value), "aria-label": label2 });
    r.addEventListener("input", () => oninput(+r.value));
    if (onchange) r.addEventListener("change", () => onchange(+r.value));
    return h("label", { class: "wors-qs-slider", title: label2 }, h("span", { class: "wors-qs-slider-icon", "aria-hidden": "true" }, icon), r);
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
  for (let i = 0; i < start; i++) cells.push(h("span", {}));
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
    for (const [value, label2, icon] of [["dark", "Dark", "\u{1F319}"], ["light", "Light", "\u2600\uFE0F"], ["auto", "Automatic", "\u{1F313}"]]) {
      const b = h("button", { class: "wors-setup-choice", type: "button", "aria-pressed": String(value === mode) }, h("span", { class: "wors-setup-choice-icon", "aria-hidden": "true" }, icon), label2);
      b.addEventListener("click", () => {
        looks.querySelectorAll("[aria-pressed]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        mode = value;
        preview();
      });
      looks.append(b);
    }
    const swatches = h("div", { class: "wors-setup-swatches", role: "group", "aria-label": "Accent colour" });
    ACCENTS.forEach(([name, color], i) => {
      const s = h("button", { class: "wors-swatch", type: "button", "aria-label": name, title: name, "aria-pressed": String(i === 0) });
      s.style.background = color;
      s.addEventListener("click", () => {
        swatches.querySelectorAll(".wors-swatch").forEach((x) => x.setAttribute("aria-pressed", String(x === s)));
        accent = i === 0 ? "" : color;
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
    const wrap = h("div", { class: "wors-overlay wors-setup-overlay" }, card);
    const finish = async (keep) => {
      wrap.classList.add("wors-overlay-out");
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
      setTimeout(() => wrap.remove(), 220);
      if (keep && sounds) playSound("startup");
      resolve();
    };
    skip.addEventListener("click", () => finish(false));
    go.addEventListener("click", () => finish(true));
    document.body.append(wrap);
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
  const nav = (cls, label2, fn) => {
    const b = h("button", { class: `wors-nav-btn ${cls}`, type: "button", "aria-label": label2, title: label2 }, h("span", { class: "wors-nav-glyph", "aria-hidden": "true" }));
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
  clear.addEventListener("click", async () => {
    for (const pid2 of [...wins.keys()]) await closeWin(pid2);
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
      lock();
      return true;
    default: {
      const m = String(name).match(/^(run|open)\s+(.+)$/);
      if (!m) return false;
      const a = m[1] === "run" && apps.find((x) => x.name.toLowerCase() === m[2].toLowerCase() || slug(x.name) === slug(m[2]));
      const go = a ? launchApp(a) : m[1] === "run" ? sdk_default.run(m[2]) : sdk_default.open(m[2]);
      Promise.resolve(go).catch((e) => toast2(`${name}: ${e.message}`, "wors-toast-error"));
      return true;
    }
  }
}
function isolation(p) {
  if (!p.isolated || !APP_SUFFIX || !p.entry.startsWith("fs:")) return null;
  const app = appId(p.entry) || appId(`fs:/apps/${p.name}/`) || "app";
  return { app, origin: `${location.protocol}//${app}.${APP_SUFFIX}${location.port ? ":" + location.port : ""}` };
}
function frameSrc(p) {
  const iso = isolation(p);
  if (iso) {
    const to = new URL(prefix + "fs" + enc(p.entry.slice(3)));
    to.searchParams.set("m", machine);
    to.searchParams.set("pid", p.pid);
    if (p.args && Object.keys(p.args).length) to.searchParams.set("args", JSON.stringify(p.args));
    const path = "/" + to.href.slice(base.length);
    return `${iso.origin}/.wors/boot.html?to=${encodeURIComponent(path)}`;
  }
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
    n.searchParams.set("m", "bundle-" + slug(p.name));
    n.searchParams.set("kiosk", url2);
    n.searchParams.set("title", p.name);
    return n.href;
  }
  return url2;
}
var geomKey = (name) => `wors-geom-${machine}-${slug(name)}`;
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
  const bundled = p.bundled && !isolation(p) && kernelVar("--wapp-mode", "bundled") !== "shared";
  const titleText = h("span", { class: "wors-title-text" }, p.title || p.name);
  const titleMeta = bundled ? h("span", { class: "wors-title-meta" }, ` (bundled WOrS ${VERSION}, 2.4 GB)`) : null;
  const btn = (cls, label2, sym, fn) => {
    const b = h("button", { class: `wors-win-btn ${cls}`, type: "button", "aria-label": label2, title: label2 }, sym);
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
    ...isolation(p) ? { "data-app": isolation(p).app, "data-app-origin": isolation(p).origin, "data-pid": p.pid } : {},
    allow: "clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; display-capture; web-share",
    allowfullscreen: true
  });
  const resize = h("div", { class: "wors-resize", "aria-hidden": "true" });
  const el = h(
    "div",
    { class: "wors-window" + (bundled ? " wors-bundled" : ""), "data-pid": p.pid, "data-app": slug(p.name), role: "dialog", "aria-label": p.title || p.name },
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
  const wasFront = w.el.classList.contains("wors-focused");
  w.minimized = true;
  w.el.classList.add("wors-minimized");
  w.el.classList.remove("wors-focused");
  w.task.classList.remove("wors-task-active");
  if (wasFront && !phone) focusTop();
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
async function closeWin(pid2) {
  const w = wins.get(pid2);
  const title = w && (w.proc.title || "");
  if (title.endsWith(" \u2022")) {
    focusWin(pid2);
    const ok = await sdk_default.confirm(
      `${title.slice(0, -2)} has unsaved changes. Close it anyway, and lose them?`,
      { title: "Unsaved changes", ok: "Close without saving", danger: true }
    );
    if (!ok || !wins.has(pid2)) return;
  }
  return proc.kill(pid2).catch(() => removeWindow(pid2));
}
function focusTop() {
  const next = zOrder().find((x) => !x.minimized);
  if (!next) return;
  focusWin(next.proc.pid);
  try {
    next.frame.focus();
  } catch {
  }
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
  if (wasFront && !phone) focusTop();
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
function appKey(e, pid2) {
  const name = hotkeyName(e);
  if (name) hotkey(name, pid2);
}
window.wors = {
  appKey,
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
  lock,
  unlock,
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

})().catch(error => console.error('WOrS application failed', error));
