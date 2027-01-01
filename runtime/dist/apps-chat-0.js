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

// os/npm.js
var WORLD = "/var/lib/npm/world.json";
var ROOT = "/node_modules";
var DEFAULT_REGISTRY = "https://registry.npmjs.org/";
var STATUS = { 400: "Bad Request", 404: "Not Found", 409: "Conflict", 416: "Range Not Satisfiable", 422: "Unprocessable Content", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable" };
var fail = (status2, message) => Object.assign(new Error(message), { status: status2, statusText: STATUS[status2] || "" });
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
var extOf = (p) => ((String(p).split("/").pop().match(/\.([^.]+)$/) || [])[1] || "").toLowerCase();
function preferHandler(handlers2, defaults2, p) {
  const want = defaults2 && defaults2[extOf(p)];
  if (!want) return handlers2;
  const i = handlers2.findIndex(([n]) => n === want);
  return i <= 0 ? handlers2 : [handlers2[i], ...handlers2.slice(0, i), ...handlers2.slice(i + 1)];
}
var THEMES_DIR = "/etc/themes";
var SNIPPETS_DIR = "/etc/user.d";
var SHORTCUTS_FILE = "/etc/shortcuts.json";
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
  let meta2 = {};
  if (m) {
    try {
      meta2 = JSON.parse(m[1]);
    } catch {
      meta2 = {};
    }
  }
  return { ...meta2, name: String(meta2.name || slug2 || "Untitled") };
}
function setThemeMeta(css, meta2) {
  const body = String(css || "").replace(/^\s*\/\* wors-theme \{.*?\} \*\/\n?/, "");
  return `/* wors-theme ${JSON.stringify(meta2)} */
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
function comboName(e) {
  const code2 = e.code || "";
  let key = code2.startsWith("Key") ? code2.slice(3) : code2.startsWith("Digit") ? code2.slice(5) : { Space: "Space", Backquote: "`", Slash: "/", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Enter", Escape: "Esc", Backspace: "Backspace", Delete: "Delete", Tab: "Tab" }[code2] || (/^F\d+$/.test(code2) ? code2 : "");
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
  async function go2(d, depth) {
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
        if (depth < maxDepth) await go2(p, depth + 1);
      } else out.push({ path: p, type: "file", size: e.size, mtime: e.mtime, ...e.secret ? { secret: true } : {} });
    }
  }
  await go2(norm(dir), 0);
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
  const count2 = Math.min(files2.length, 65535);
  if (count2 === 65535) {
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
  end.setUint16(8, count2, true);
  end.setUint16(10, count2, true);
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
    const refresh2 = () => {
      ok.disabled = mode === "open" ? !chosen : mode === "save" ? !input.value.trim() || input.value.includes("/") : false;
    };
    if (input) input.addEventListener("input", refresh2);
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
            refresh2();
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
      refresh2();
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
  const row2 = (label2, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label2;
    const dd = document.createElement("dd");
    if (typeof value === "string") dd.textContent = value;
    else dd.append(value);
    dl.append(dt, dd);
    return dd;
  };
  row2("Kind", kindOf(p, st.type));
  row2("Location", p.slice(0, p.lastIndexOf("/")) || "/");
  const size = row2("Size", st.type === "dir" ? "Counting\u2026" : `${fmtBytes(st.size)} (${st.size.toLocaleString()} bytes)`);
  if (st.mtime) {
    const d = new Date(st.mtime);
    row2("Modified", isNaN(d) ? st.mtime : `${formatDate(d, { long: true })}, ${formatTime(d)}`);
  }
  row2("URL", fs.url(p)).classList.add("wors-props-mono");
  if (st.type === "file") {
    const ext = extOf(p);
    const handlers2 = handlersFor(p).map(([n]) => n);
    const select = document.createElement("select");
    select.className = "wors-props-opens";
    select.setAttribute("aria-label", "Opens with");
    const current2 = (await defaults.get())[ext] || "";
    const optAuto = document.createElement("option");
    optAuto.value = "";
    optAuto.textContent = `${handlers2[0]} (automatic)`;
    select.append(optAuto);
    for (const n of handlers2) {
      const o = document.createElement("option");
      o.value = n;
      o.textContent = n;
      o.selected = n === current2;
      select.append(o);
    }
    if (!ext) select.disabled = true;
    select.addEventListener("change", () => defaults.set(p, select.value).catch((e) => alert(e.message)));
    const dd = row2("Opens with", select);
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

// os/chat/store.js
var CHAT = "/home/user/Chat";
var OUTBOX = `${CHAT}/.outbox`;
var STATUS2 = `${CHAT}/.status.json`;
var CONFIG = "/home/user/.config/chat";
var PEOPLE = `${CONFIG}/people.json`;
var accountFile = (backend2) => `${CONFIG}/${backend2}.json`;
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
var statusText = (status2) => TEXTS[status2] || "Unknown";
var problem = (status2, message) => Object.assign(new Error(message), { status: status2, statusText: statusText(status2) });
function cleanText(text) {
  return String(text).replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
}
function oneLine(text, max = 80) {
  const s = [...cleanText(text).replace(/\s+/g, " ").trim()];
  return s.length > max ? `${s.slice(0, max - 1).join("")}\u2026` : s.join("");
}
function linkParts(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const raw = m[0].replace(/[.,;:!?)\]}]+$/, "");
    let url2;
    try {
      url2 = new URL(raw);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url2.protocol)) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: raw, url: url2.href });
    at = m.index + raw.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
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
function chatStore(fs2, { lock = browserLock } = {}) {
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
  const parse2 = (text) => text.split("\n").flatMap((line) => {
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
  const store2 = {
    readJson,
    writeJson,
    folder,
    lock,
    people: () => readJson(PEOPLE, []),
    account: (backend2) => readJson(accountFile(backend2), null),
    saveAccount: (backend2, account2) => fs2.write(accountFile(backend2), `${JSON.stringify(account2, null, 2)}
`, { parents: true, secret: true }),
    // its private key
    status: () => readJson(STATUS2, null).catch(() => null),
    /** Changes people.json. `fn` gets the list and may change it; what it returns is the answer. */
    updatePeople: (fn) => lock(async () => {
      const people2 = await store2.people();
      const before = JSON.stringify(people2);
      const answer = await fn(people2);
      if (JSON.stringify(people2) !== before) await writeJson(PEOPLE, people2);
      return answer;
    }),
    /** An id no one else on this backend has, so each person gets their own folder. */
    freeId(people2, name, backend2) {
      const base2 = slug(name);
      let id = base2;
      for (let i = 2; people2.some((p) => p.id === id && p.backend === backend2); i++) id = `${base2}-${i}`;
      return id;
    },
    /** Adds someone by address, or accepts them if they were already waiting. `parsed` is the backend's parse(address). */
    async add(backend2, parsed, name) {
      const mine = (p) => p.backend === backend2 && p.key === parsed.key;
      const known = (await store2.people()).find(mine);
      if (known && known.state === "request") return store2.accept(known, name, parsed.address);
      return store2.updatePeople((people2) => {
        const there = people2.find(mine);
        if (there) throw problem(409, there.state === "blocked" ? `You blocked this address, as ${there.name}. Unblock it first.` : `You already have this address, as ${there.name}.`);
        const clean2 = oneLine(name || "") || parsed.short;
        const person = { id: store2.freeId(people2, clean2, backend2), name: clean2, backend: backend2, key: parsed.key, address: parsed.address, state: "accepted", checked: false, unread: 0 };
        people2.push(person);
        return person;
      });
    },
    /** Lets a stranger in under the name you give them. Their folder is renamed to match. */
    accept: (person, name, address) => store2.updatePeople(async (people2) => {
      const p = people2.find(same(person));
      if (!p) throw problem(404, "They are no longer waiting.");
      const clean2 = oneLine(name || "") || p.name;
      const id = store2.freeId(people2.filter((x) => x !== p), clean2, p.backend);
      if (id !== p.id) {
        try {
          await fs2.move(folder(p), folder({ ...p, id }));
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
    forget: (person) => store2.updatePeople(async (people2) => {
      const i = people2.findIndex(same(person));
      if (i < 0) return;
      for (const item of await store2.outbox()) if (await store2.find(item.to).then(same(person), () => false)) await store2.unqueue(item.id);
      try {
        await fs2.rm(folder(person), { recursive: true });
      } catch (e) {
        if (!missing(e)) throw e;
      }
      people2.splice(i, 1);
    }),
    update: (person, patch) => store2.updatePeople((people2) => {
      const p = people2.find(same(person));
      if (p) Object.assign(p, patch);
      return p;
    }),
    /** The last `count` messages, oldest first. */
    async messages(person, count2 = 200) {
      let out = [];
      for (const day of await days(person)) {
        out = [...parse2(await readDay(`${folder(person)}/${day}`)), ...out];
        if (out.length >= count2) break;
      }
      return out.map((m, i) => [m, i]).sort(([a, i], [b, j]) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || i - j).map(([m]) => m).slice(-count2);
    },
    /** Writes a message to its day. Answers false if that day already has it. Call this holding the lock. */
    async append(person, message) {
      const path = `${folder(person)}/${dayOf(message.at)}.jsonl`;
      const text = await readDay(path);
      if (parse2(text).some((m) => m.id === message.id)) return false;
      await fs2.write(path, (text && !text.endsWith("\n") ? `${text}
` : text) + join([message]), { parents: true });
      return true;
    },
    /** Changes a message already written, found by the backend's `ref`: a delivery report, say. */
    amend: (person, ref, patch) => lock(async () => {
      for (const day of (await days(person)).slice(0, 14)) {
        const path = `${folder(person)}/${day}`;
        const messages = parse2(await readDay(path));
        const m = messages.find((x) => x.ref === ref);
        if (!m) continue;
        Object.assign(m, patch);
        await fs2.write(path, join(messages));
        return true;
      }
      return false;
    }),
    /** Someone by name, id or address; `nostr/ada` picks one backend's. 404 if nobody, 300 if more than one. */
    async find(name) {
      const said = String(name).trim();
      const want = said.toLowerCase();
      const hits = (await store2.people()).filter((p) => p.state !== "request" && (`${p.backend}/${p.id}` === want || p.id === want || p.name.toLowerCase() === want || p.address === said));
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
      const item = (await store2.outbox()).find((x) => x.id === id);
      if (item) await store2.saveOutbox({ id, to: item.to, text: item.text, at: item.at, state: "waiting" });
    }
  };
  return store2;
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
function chatBackends({ fs: fs2, npm: npm2, entries = catalog_default, parts = adapters }) {
  const dirOf = (e) => `${npm2.ROOT}/${e.package}`;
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
      if (!(await fs2.list(at || "/").catch(() => [])).some((x) => x.name === step)) throw problem(424, `${e.package} isn't installed. ${e.name} needs it.`);
      at += `/${step}`;
    }
    let version = null;
    try {
      version = JSON.parse(await fs2.read(`${dir}/package.json`)).version;
    } catch {
    }
    const known = e.versions.find((v) => v.version === version);
    if (!known) throw problem(426, `${e.package} ${version || "(no version)"} is installed, and this WOrS works with ${e.versions[0].version}.`);
    const blob = await fs2.readBlob(`${dir}/${e.file}`);
    if (await npm2.sha512(blob) !== known.fileIntegrity) throw problem(422, `${e.package} ${version} has been changed since WOrS checked it, so it won't be used.`);
    return { version, code: await blob.text() };
  }
  return {
    names: Object.keys(entries),
    /** What turning it on would download, for the person to agree to. */
    async offer(name) {
      const e = entry(name), [{ version, size, unpacked }] = e.versions;
      const there = (await npm2.ls()).find((p) => p.name === e.package)?.version;
      return { title: e.name, package: e.package, version, size, unpacked, host: new URL(await npm2.registry()).host, replaces: there && there !== version ? there : null };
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
      const { version, code: code2 } = await installed(name);
      const id = `${name} ${version}`;
      if (!loaded.has(id)) {
        const p = await part(name);
        const lib = run2(code2, entry(name).global);
        loaded.set(id, p ? p.default(lib) : lib.default || lib);
      }
      return loaded.get(id);
    },
    /** Downloads it. Only ever call this after someone has agreed to exactly what offer() said. */
    async install(name, { log } = {}) {
      const e = entry(name), [{ version, integrity }] = e.versions;
      await npm2.install([`${e.package}@${version}`], { log, pins: { [e.package]: { version, integrity, complete: true } } });
      await installed(name);
      return version;
    }
  };
}
function run2(code2, global) {
  const module = { exports: {} };
  const name = /^[A-Za-z_$][\w$]*$/.test(global || "") ? global : null;
  return new Function("module", "exports", `${code2}
;return ${name ? `typeof ${name} !== 'undefined' ? ${name} : ` : ""}module.exports;`)(module, module.exports);
}

// os/chat/relays.js
var relays_default = [
  { url: "wss://auth.nostr1.com", private: true, pick: true },
  { url: "wss://nos.lol", private: false, pick: true },
  { url: "wss://relay.primal.net", private: false, pick: false },
  { url: "wss://nostr.mom", private: false, pick: false }
];

// os/host.js
var HostError = class extends Error {
  constructor(status2, message) {
    super(message);
    this.status = status2;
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

// apps/chat/chat.js
sdk_default.applyTheme("chat");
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
var button = (label2, onclick, attrs = {}) => h("button", { type: "button", onclick, ...attrs }, label2);
var NAME2 = "nostr";
var store = chatStore(fs);
var backends = chatBackends({ fs, npm });
var SETUP = "wors-chat-setup";
var account = null;
var people = [];
var status = null;
var backend = null;
var ready = null;
var view = { kind: "none" };
var count = 200;
var drafts = /* @__PURE__ */ new Map();
var COLORS = ["#c9424d", "#a8651a", "#22805f", "#2a6fd1", "#7553d6", "#b8439b", "#0e7f8c", "#65721f"];
function avatar(person) {
  const letters = person.state === "request" ? "?" : person.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase() || "?";
  let n = 0;
  for (const ch of person.key) n = n * 31 + ch.charCodeAt(0) >>> 0;
  return h("span", { class: "chat-avatar", style: `background:${COLORS[n % COLORS.length]}`, "aria-hidden": "true" }, letters);
}
var current = () => people.find((p) => p.key === view.key);
var clock = (at, seconds) => formatTime(new Date(at), { seconds });
var say = (text) => {
  $("status").textContent = text;
};
var complain = (e) => say(e.status ? `${e.status} ${e.statusText || ""}: ${e.message}` : e.message);
var doing = (fn, box) => async (ev) => {
  ev?.preventDefault?.();
  if (box) box.textContent = "";
  try {
    await fn();
  } catch (e) {
    if (box) box.textContent = e.status ? `${e.status} ${e.statusText || ""}: ${e.message}` : e.message;
    else complain(e);
  }
};
async function memoryOnly() {
  if (!await hostCan("storage")) return false;
  try {
    const s = await hostCall("GET", "storage");
    return !!(s.live && !s.persistent);
  } catch {
    return false;
  }
}
var privacyNotice = () => h(
  "div",
  { class: "chat-notice", role: "note" },
  h("b", {}, "Before you turn it on"),
  h(
    "ul",
    {},
    h("li", {}, "Messages are encrypted. Only you and the other person can read them."),
    h("li", {}, "On most relays, ", h("b", {}, "anyone can see that your key is receiving messages, and when"), ". Not what they say, or who sent them."),
    h("li", {}, "Relays also see your IP address. Your key and the relays you use are public."),
    h("li", {}, "Nobody promises to keep your messages. A relay can lose them or shut down, which is why you pick at least two."),
    h("li", {}, "It's good for friends. Don't use it for secrets that could get someone hurt.")
  )
);
async function getBackend() {
  ready = await backends.look(NAME2);
  backend = null;
  if (ready.ok) try {
    backend = await backends.load(NAME2);
  } catch (e) {
    ready = { ok: false, problem: e.status ? e : Object.assign(e, { status: 500, statusText: "Internal Server Error" }) };
  }
}
var packageLine = (o) => `${o.package} ${o.version}`;
var sizes = (o) => `${fmtBytes(o.size)} to download, ${fmtBytes(o.unpacked)} on disk`;
async function ask2(choice, { install: install2 }) {
  const offer = install2 ? await backends.offer(NAME2) : null;
  const state = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
  sessionStorage.setItem(SETUP, JSON.stringify({ ...choice, state, offer }));
  const here = new URL(location.href);
  for (const k of ["code", "state", "error"]) here.searchParams.delete(k);
  const consent = new URL("../../os/oauth.html", location.href);
  consent.searchParams.set("client_id", "wors-chat");
  consent.searchParams.set("scope", offer ? "install chat" : "chat");
  consent.searchParams.set("redirect_uri", here.href);
  consent.searchParams.set("state", state);
  if (offer) {
    consent.searchParams.set("package", packageLine(offer));
    consent.searchParams.set("size", sizes(offer));
    consent.searchParams.set("from", offer.host);
  }
  for (const r of choice.relays) consent.searchParams.append("server", r);
  location.href = consent.href;
}
var reinstall = () => ask2({ relays: account.relays }, { install: true });
function trouble() {
  if (backend) return null;
  const e = ready.problem, box = h("div", { class: "chat-error", role: "alert" });
  return h(
    "div",
    { class: "chat-notice", role: "note", id: "trouble" },
    h("b", {}, `${e.status} ${e.statusText}. `),
    e.message,
    " Nothing is being sent or received. Your messages are still here.",
    box,
    h("div", { class: "chat-buttons" }, [422, 424, 426].includes(e.status) ? button("Install it\u2026", doing(reinstall, box), { class: "primary" }) : button("Try again", doing(async () => {
      await getBackend();
      go(view, true);
      renderStatus();
    }, box)))
  );
}
async function showSetup({ restore = null, error = "", relays = null } = {}) {
  document.body.classList.add("chat-off");
  $("bar").hidden = true;
  $("people").hidden = true;
  $("main").classList.add("showing");
  sdk_default.setTitle("Chat").catch(() => {
  });
  const [offer, look] = await Promise.all([backends.offer(NAME2), backends.look(NAME2)]);
  const had = relays || restore?.relays || account?.relays;
  const all = [...relays_default, ...(had || []).filter((u) => !relays_default.some((s) => s.url === u)).map((url2) => ({ url: url2, yours: true }))];
  const box = h("div", { class: "chat-error", role: "alert" }, error);
  const boxes = all.map((r) => {
    const tick = h("input", { type: "checkbox", value: r.url, checked: had ? had.includes(r.url) : r.pick });
    return h("label", { class: "chat-check" }, tick, h("span", {}, r.url.replace(/^wss:\/\//, ""), h("div", { class: "chat-sub" }, r.yours ? "You added this one." : r.private ? "Shows your messages only to you." : "Anyone can see when your key receives something.")));
  });
  const own = h("textarea", { id: "ownRelays", "aria-label": "Other relays", placeholder: "wss://relay.example.org", rows: "2" });
  const turnOn = doing(async () => {
    const relays2 = [...boxes.map((b) => b.querySelector("input")).filter((i) => i.checked).map((i) => i.value), ...own.value.split(/\s+/).filter(Boolean)];
    const checked = await backends.check(NAME2, { relays: relays2, secret: restore?.secret || account?.secret });
    await ask2({ relays: checked.relays, restore }, { install: !look.ok });
  }, box);
  const memory = h("div", { class: "chat-notice", hidden: true }, h("b", {}, "507 Insufficient Storage. "), "This computer keeps your files in memory, so your keys, your messages and the package vanish when you power off. ", button("Open Settings", () => sdk_default.run("settings")));
  $("talk").replaceChildren(h(
    "div",
    { class: "chat-page chat-setup" },
    h("h1", {}, restore ? "Restore from a backup" : account ? "Chat is off" : "Chat with people"),
    h("p", {}, restore ? `This backup has your address and ${restore.people.length} ${restore.people.length === 1 ? "person" : "people"}. Don't use one address in two places at once: each would get only some of what you send.` : account ? "Nothing is being sent or received. Your address, people and messages are still here." : "Message your friends from WOrS. You need no account. Chat makes you an address, and messages travel through Nostr, an open network of public servers called relays. Nothing is contacted until you turn it on."),
    memory,
    privacyNotice(),
    h("h2", {}, "What gets installed"),
    look.ok ? h("p", { id: "package" }, `${offer.package} ${look.version} is installed already, so there's nothing to download.`) : h(
      "div",
      { id: "package" },
      h("p", {}, h("b", {}, packageLine(offer)), `, from ${offer.host}: ${sizes(offer)}. It does the encryption and the Nostr addresses. WOrS checks that it's the exact copy it was tested with, and never updates it without asking.`),
      offer.replaces ? h("p", {}, `It replaces ${offer.package} ${offer.replaces}, which is in /node_modules now.`) : null,
      h("p", { class: "chat-sub" }, "It runs as part of Chat, so it can read all your files.")
    ),
    h("h2", {}, "Relays"),
    h("p", { class: "chat-sub" }, "Pick at least two. The WOrS project doesn\u2019t run any of them."),
    h("div", { role: "group", "aria-label": "Relays" }, boxes),
    h("label", {}, "Others, one per line", own),
    box,
    h(
      "div",
      { class: "chat-buttons" },
      button("Turn on Chat\u2026", turnOn, { class: "primary", id: "turnOn" }),
      restore ? button("Cancel", () => showSetup()) : account ? null : button("Restore from a backup\u2026", () => $("pick").click())
    )
  ));
  memory.hidden = !await memoryOnly();
}
async function finishSetup() {
  const qs2 = new URLSearchParams(location.search);
  if (!qs2.has("code") && !qs2.has("error")) return {};
  let asked = null;
  try {
    asked = JSON.parse(sessionStorage.getItem(SETUP));
  } catch {
  }
  sessionStorage.removeItem(SETUP);
  const clean2 = new URL(location.href);
  for (const k of ["code", "state", "error"]) clean2.searchParams.delete(k);
  history.replaceState(null, "", clean2.href);
  if (!asked || asked.state !== qs2.get("state")) return {};
  const { relays, restore } = asked;
  if (qs2.has("error")) return { relays, restore, error: account?.on ? "" : "403 Forbidden: you said no, so Chat is still off." };
  try {
    if (asked.offer) {
      const { replaces, ...now } = await backends.offer(NAME2), { replaces: then2, ...agreed } = asked.offer;
      if (JSON.stringify(now) !== JSON.stringify(agreed)) throw Object.assign(new Error("what would be installed has changed since you agreed to it. Look again"), { status: 409, statusText: "Conflict" });
      $("talk").replaceChildren(h("p", { class: "chat-empty", role: "status" }, `Downloading ${packageLine(agreed)} from ${agreed.host}\u2026`));
      await backends.install(NAME2, { log: say });
    }
    await getBackend();
    if (!backend) throw ready.problem;
  } catch (e) {
    return { relays, restore, error: `${e.status || 500} ${e.statusText || ""}: ${e.message}` };
  }
  account = { on: true, ...backend.setUp({ relays, secret: restore?.secret || account?.secret }) };
  if (asked.restore) {
    const old = asked.restore.people;
    await store.updatePeople((list) => {
      for (const p of old) {
        let who;
        try {
          who = backend.parse(p.address);
        } catch {
          continue;
        }
        if (list.some((x) => x.key === who.key)) continue;
        const name = oneLine(p.name || "") || who.short;
        list.push({ id: store.freeId(list, name, NAME2), name, backend: NAME2, key: who.key, address: who.address, state: p.state === "blocked" ? "blocked" : "accepted", checked: p.checked === true, unread: 0 });
      }
    });
  }
  await store.saveAccount(NAME2, account);
  return {};
}
async function backUp() {
  if (!confirm("The backup has your secret key. Anyone who gets it can read your messages and write as you. Keep it somewhere safe.")) return;
  const data = { "wors-chat-backup": 1, secret: account.secret, relays: account.relays, people: people.filter((p) => p.state !== "request").map(({ name, address, state, checked }) => ({ name, address, state, checked })) };
  sdk_default.download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), "chat-backup.json");
  say("Saved chat-backup.json. It does not include your messages: those are in ~/Chat.");
}
$("pick").addEventListener("change", async () => {
  const f = $("pick").files[0];
  $("pick").value = "";
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data["wors-chat-backup"] !== 1 || !Array.isArray(data.relays)) throw new Error("not one");
    await backends.check(NAME2, { relays: ["wss://a.example.org", "wss://b.example.org"], secret: String(data.secret) });
    await showSetup({ restore: { secret: data.secret, relays: data.relays.map(String), people: Array.isArray(data.people) ? data.people.filter((p) => p && typeof p.address === "string") : [] } });
  } catch {
    await showSetup({ error: `415 Unsupported Media Type: ${f.name} isn't a Chat backup.` });
  }
});
function row(p) {
  const last = p.last ? `${p.last.from === "me" ? "You: " : ""}${p.last.text}` : "Nothing said yet";
  return h(
    "button",
    { type: "button", class: `chat-person${view.key === p.key ? " sel" : ""}`, "data-person": p.id, onclick: () => go({ kind: "talk", key: p.key }) },
    avatar(p),
    h("span", { class: "chat-who" }, h("div", { class: "chat-name" }, p.name), h("div", { class: "chat-sub" }, p.state === "request" ? "New key. Click to review" : p.state === "blocked" ? "Blocked" : last)),
    p.unread && p.state === "accepted" ? h("span", { class: "chat-unread", "aria-label": `${p.unread} unread` }, p.unread > 99 ? "99+" : String(p.unread)) : null
  );
}
function renderPeople() {
  const by = (state) => people.filter((p) => p.state === state).sort((a, b) => String(b.last?.at || "").localeCompare(String(a.last?.at || "")) || a.name.localeCompare(b.name));
  const friends = by("accepted"), waiting = by("request"), blocked = by("blocked");
  $("people").replaceChildren(...[
    ...friends.map(row),
    friends.length || waiting.length ? null : h("p", { class: "chat-sub", style: "padding: 8px" }, "Nobody yet. Add someone by their address, or send them yours."),
    ...waiting.length ? [h("div", { class: "chat-heading" }, "Wants to chat"), ...waiting.map(row)] : [],
    ...blocked.length ? [h("div", { class: "chat-heading" }, "Blocked"), ...blocked.map(row)] : []
  ].filter(Boolean));
}
function bubble(text, mine) {
  return h("div", { class: `chat-msg${mine ? " chat-mine" : ""}` }, linkParts(text).map((p) => p.url ? h("a", { href: "#", title: p.url, onclick: (ev) => {
    ev.preventDefault();
    sdk_default.open(p.url).catch(complain);
  } }, p.text) : p.text));
}
var code = (m) => h("span", { class: `status-${String(m.status)[0]}xx` }, `${m.status} ${m.statusText || ""}`.trim());
function meta(m) {
  if (m.from === "them") return h("div", { class: "chat-meta" }, clock(m.at), m.encrypted ? null : " \xB7 not encrypted");
  if (!m.waiting) return h("div", { class: "chat-meta chat-mine-meta", title: m.detail }, clock(m.at), " \xB7 ", code(m), m.state === "delivered" || m.state === "read" ? `, ${m.state}` : null);
  const undo = button("Delete", doing(() => store.unqueue(m.id)));
  const again = (label2) => button(label2, doing(() => store.retry(m.id)));
  return h(
    "div",
    { class: "chat-meta chat-mine-meta", title: m.detail },
    clock(m.at),
    " \xB7 ",
    m.status ? code(m) : m.behind ? "waiting for the one before it" : "sending\u2026",
    m.state === "failed" ? [". Not sent", m.detail ? `: ${m.detail}` : "", again("Try again"), undo] : m.state === "unknown" ? [". It may have arrived.", again("Send again"), undo] : m.status || m.behind ? [m.retry ? `. Trying again at ${clock(m.retry, true)}` : "", undo] : null
  );
}
function dayName(day) {
  if (day === dayOf(Date.now())) return "Today";
  if (day === dayOf(Date.now() - 864e5)) return "Yesterday";
  return formatDate(/* @__PURE__ */ new Date(`${day}T12:00:00`), { long: true });
}
var draws = 0;
async function renderLog(person, log) {
  const mine = ++draws;
  const to = `${person.backend}/${person.id}`;
  const [said, outbox] = await Promise.all([store.messages(person, count), store.outbox()]);
  if (mine !== draws) return;
  const done = new Set(said.map((m) => m.id));
  const unsent = outbox.filter((m) => (m.to === to || m.to === person.id) && !done.has(m.id));
  const stuck = unsent.findIndex((m) => m.state === "waiting" && m.status);
  const all = [...said, ...unsent.map((m, i) => ({ ...m, from: "me", waiting: true, behind: stuck >= 0 && i > stuck, at: m.at || (/* @__PURE__ */ new Date()).toISOString() }))];
  const atEnd = !log.childElementCount || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const out = [];
  if (said.length >= count) out.push(h("div", { class: "chat-day" }, button("Show older", () => {
    count += 200;
    renderLog(person, log);
  })));
  let day = "";
  for (const m of all) {
    const d = dayOf(m.at);
    if (d !== day) {
      out.push(h("div", { class: "chat-day" }, dayName(d)));
      day = d;
    }
    out.push(bubble(String(m.text), m.from === "me"), meta(m));
  }
  if (!all.length) out.push(h("p", { class: "chat-empty" }, `Say hello to ${person.name}.`));
  log.replaceChildren(...out);
  if (atEnd) log.scrollTop = log.scrollHeight;
  if (person.unread && person.state === "accepted" && document.hasFocus() && !document.hidden) store.update(person, { unread: 0 }).catch(complain);
}
function aboutLine(person) {
  if (!backend) return "Can't send or receive";
  const d = backend.describe(account, { people: [person.key] });
  return `${backend.name}, ${d.encrypted ? "encrypted" : "not encrypted"}.${person.state !== "accepted" || !d.encrypted ? "" : person.checked ? " Codes match." : " You haven't compared codes yet."}`;
}
function talkView(person) {
  const about = backend?.describe(account, { people: [person.key] });
  const log = h("div", { class: "chat-log", role: "log", "aria-label": `Messages with ${person.name}` });
  const parts = [h(
    "div",
    { class: "chat-head" },
    avatar(person),
    h("div", { class: "chat-who" }, h("div", { class: "chat-name" }, h("b", {}, person.name)), h("div", { class: "chat-sub" }, aboutLine(person))),
    person.state === "request" ? null : button(person.checked || person.state === "blocked" ? "Details" : "Compare codes", () => go({ kind: "person", key: person.key }))
  ), log];
  if (person.state === "request") {
    const box = h("div", { class: "chat-error", role: "alert" });
    const name = h("input", { "aria-label": "What do you call them?", placeholder: "What do you call them?", maxlength: "80", style: "flex: 1; min-width: 120px" });
    parts.push(h(
      "div",
      { class: "chat-notice", style: "margin: 0 14px 14px" },
      h("p", {}, h("b", {}, "Someone with a new key wants to chat."), " Anyone who has your address can write to you, and a name in a message proves nothing. They can't tell whether you've seen this."),
      box,
      h(
        "form",
        { class: "chat-buttons", onsubmit: doing(async () => {
          if (!name.value.trim()) {
            name.focus();
            throw Object.assign(new Error("give them a name first"), { status: 400, statusText: "Bad Request" });
          }
          await store.accept(person, name.value);
          await load2();
          go({ kind: "talk", key: person.key }, true);
        }, box) },
        name,
        h("button", { type: "submit", class: "primary" }, "Accept"),
        button("Ignore", doing(async () => {
          await store.forget(person);
          go({ kind: "none" });
        }, box), { title: "Delete this. They can ask again." }),
        button("Block", doing(async () => {
          await store.update(person, { state: "blocked" });
          go({ kind: "none" });
        }, box), { class: "danger", title: "Never hear from this key again." })
      )
    ));
  } else if (!backend) {
    const t = trouble();
    t.style.margin = "0 14px 14px";
    parts.push(t);
  } else if (person.state === "accepted") {
    if (!about.encrypted) parts.push(h("div", { class: "chat-warning", role: "note" }, h("span", { "aria-hidden": "true" }, "\u{1F513}"), h("span", {}, h("b", {}, "Not encrypted."), ` ${about.seenBy}`)));
    const text = h("textarea", { id: "text", placeholder: `Message ${person.name}`, "aria-label": `Message ${person.name}` });
    text.value = drafts.get(person.key) || "";
    const send = h("button", { type: "submit", class: about.encrypted ? "primary" : "" }, about.encrypted ? "Send" : "Send as text");
    const size = () => {
      drafts.set(person.key, text.value);
      text.style.height = "36px";
      if (text.scrollHeight > 38) text.style.height = `${Math.min(text.scrollHeight + 2, 120)}px`;
      const m = backend.measure(text.value || " ");
      send.disabled = !m.fits;
      say(!m.fits ? "413 Content Too Large: split this into shorter messages." : m.parts > 1 ? `${m.parts} texts` : "Ready.");
    };
    const form = h("form", { class: "chat-compose", onsubmit: doing(async () => {
      if (!text.value.trim() || send.disabled) return;
      await store.queue(person, text.value);
      text.value = "";
      size();
      log.scrollTop = log.scrollHeight;
      text.focus();
    }) }, text, send);
    text.addEventListener("input", size);
    text.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !matchMedia("(pointer: coarse)").matches) {
        ev.preventDefault();
        form.requestSubmit();
      }
    });
    parts.push(form);
    setTimeout(() => {
      if (text.value) size();
      if (!matchMedia("(max-width: 640px)").matches) text.focus();
    }, 0);
  }
  $("talk").replaceChildren(...parts);
  renderLog(person, log).catch(complain);
}
function personView(person) {
  const box = h("div", { class: "chat-error", role: "alert" });
  const name = h("input", { value: person.name, maxlength: "80", "aria-label": "Name" });
  const back = () => go({ kind: "talk", key: person.key }, true);
  const blocked = person.state === "blocked";
  $("talk").replaceChildren(h(
    "div",
    { class: "chat-page" },
    h("h1", {}, person.name),
    box,
    blocked ? h("p", {}, "Blocked. What they send is thrown away, and they aren\u2019t told.") : [
      h("h2", {}, "Compare codes"),
      h("p", {}, `Read this out to ${person.name} over the phone, or in person. If they see the same numbers here, the address is really theirs.`),
      backend ? h("div", { class: "chat-code" }, backend.code(account, person.address)) : trouble(),
      h("div", { class: "chat-buttons" }, person.checked ? [h("span", {}, "You said these match. "), button("They don't any more", doing(async () => {
        await store.update(person, { checked: false });
        await load2();
        go(view, true);
      }, box))] : button("They match", doing(async () => {
        await store.update(person, { checked: true });
        await load2();
        back();
      }, box), { class: "primary" }))
    ],
    h("h2", {}, "Name"),
    h("form", { class: "chat-buttons", onsubmit: doing(async () => {
      const n = oneLine(name.value);
      if (!n) return;
      await store.update(person, { name: n });
      await load2();
      back();
    }, box) }, name, h("button", { type: "submit" }, "Rename")),
    h("h2", {}, "Address"),
    h("div", { class: "chat-address" }, person.address),
    h(
      "div",
      { class: "chat-buttons" },
      button("Back", back),
      button("Show files", () => sdk_default.run("files", { path: store.folder(person) })),
      button(blocked ? "Unblock" : "Block", doing(async () => {
        await store.update(person, { state: blocked ? "accepted" : "blocked" });
        await load2();
        back();
      }, box), { class: blocked ? "" : "danger" }),
      button("Delete", doing(async () => {
        if (!confirm(`Delete ${person.name} and everything said? It can't be undone. If they write again, you'll be asked again.`)) return;
        await store.forget(person);
        go({ kind: "none" });
      }, box), { class: "danger" })
    )
  ));
}
function addView() {
  if (!backend) {
    $("talk").replaceChildren(h("div", { class: "chat-page" }, h("h1", {}, "Add someone"), trouble()));
    return;
  }
  const box = h("div", { class: "chat-error", role: "alert" });
  const address = h("textarea", { id: "newAddress", placeholder: "nostr:nprofile1\u2026", spellcheck: "false" });
  const name = h("input", { id: "newName", maxlength: "80", placeholder: "Ada", autocomplete: "off" });
  const first = h("textarea", { id: "newFirst", placeholder: "Hi, it's me." });
  address.value = view.address || "";
  name.value = view.name || "";
  $("talk").replaceChildren(h(
    "form",
    { class: "chat-page", onsubmit: doing(async () => {
      const who = backend.parse(address.value);
      if (who.key === backend.parse(backend.address(account)).key) throw Object.assign(new Error("that's your own address"), { status: 400, statusText: "Bad Request" });
      if (!name.value.trim()) {
        name.focus();
        throw Object.assign(new Error("give them a name"), { status: 400, statusText: "Bad Request" });
      }
      const person = await store.add(NAME2, who, name.value);
      if (first.value.trim()) await store.queue(person, first.value);
      await load2();
      go({ kind: "talk", key: person.key });
    }, box) },
    h("h1", {}, "Add someone"),
    h("p", {}, "Ask them for their address: in Chat, it\u2019s under My address. Other Nostr apps work too."),
    h("label", {}, "Their address", address),
    h("label", {}, "What you call them", name),
    h("label", {}, "First message. They see it before they decide whether to accept you", first),
    box,
    h("div", { class: "chat-buttons" }, h("button", { type: "submit", class: "primary" }, "Add"), button("Cancel", () => go({ kind: "none" })))
  ));
  setTimeout(() => (address.value ? name : address).focus(), 0);
}
async function meView() {
  const [offer, apart] = await Promise.all([backends.offer(NAME2), sdk_default.canIsolate()]);
  if (view.kind !== "me") return;
  const address = backend?.address(account);
  const servers = h("ul", { id: "servers" });
  const copy = button("Copy", async () => {
    try {
      await navigator.clipboard.writeText(address);
      copy.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren(text);
      say("Press Ctrl+C to copy.");
    }
  }, { class: "primary" });
  const text = h("div", { class: "chat-address", id: "address" }, address);
  $("talk").replaceChildren(h(
    "div",
    { class: "chat-page" },
    h("h1", {}, "My address"),
    backend ? [
      h("p", {}, "Send this to people who want to write to you. It isn\u2019t secret, but anyone who has it can ask to chat."),
      text,
      h("div", { class: "chat-buttons" }, copy)
    ] : trouble(),
    h("h2", {}, "Relays"),
    servers,
    h("h2", {}, "Who can see what"),
    h("p", {}, backend ? backend.describe().seenBy : "", " Nobody but you and the other person can read the text."),
    h("p", { id: "appsSee" }, apart ? "Apps you install can't read your messages or keys unless you let them." : "In WOrS Lite, every app you install can read all your files, and that includes your messages and keys."),
    backend ? [
      h("h2", {}, "Package"),
      h(
        "p",
        { id: "package" },
        `${offer.package} ${ready.version}, in /node_modules. `,
        ready.update ? `WOrS has been tested with ${offer.version} since. It's ${sizes(offer)}, from ${offer.host}.` : "It's the one this WOrS was tested with."
      ),
      ready.update ? h("div", { class: "chat-buttons" }, button(`Update to ${offer.version}\u2026`, doing(reinstall))) : null
    ] : null,
    h("h2", {}, "Keys"),
    h("p", {}, "Your address works only with the secret key in ", h("code", {}, `~/.config/chat/${NAME2}.json`), ". If you lose that file, nobody can give it back."),
    h("div", { class: "chat-buttons" }, button("Back up\u2026", doing(backUp)), button("Turn off Chat", doing(async () => {
      if (!confirm("Turn Chat off? Nothing will be sent or received until you turn it on again. Relays may not keep what arrives meanwhile.")) return;
      account = { ...account, on: false };
      await store.saveAccount(NAME2, account);
      await load2();
      await showSetup();
    }), { class: "danger" }))
  ));
  renderStatus();
}
function renderStatus() {
  const b = status?.on && status.backends?.[NAME2];
  const offline = navigator.onLine === false;
  const bad = !backend ? ready?.problem : b?.problem;
  $("pill").textContent = bad ? `Nostr: ${bad.status} ${bad.statusText}` : !b ? "Nostr: starting\u2026" : `Nostr: ${b.connected} of ${b.total} relays${b.connected ? "" : offline ? ", offline" : ". Reconnecting\u2026"}`;
  $("pill").title = b ? b.servers.map((s) => `${s.url}: ${s.status ? `${s.status} ` : ""}${s.statusText}`).join("\n") : "";
  const l = status?.last;
  if (l && !$("talk").querySelector(".chat-compose button[disabled]")) say(`${l.method} ${l.url} -> ${l.status} ${l.statusText}${l.detail ? ` (${l.detail})` : ""}`);
  $("servers")?.replaceChildren(...(b?.servers || account.relays.map((url2) => ({ url: url2, statusText: "Connecting" }))).map((s) => h("li", {}, `${s.url}: `, s.status ? code(s) : s.statusText)));
}
function go(next, again = false) {
  const same = !again && next.kind === view.kind && next.key === view.key && next.kind !== "none";
  if (next.key !== view.key) count = 200;
  view = next;
  const person = current();
  if ((view.kind === "talk" || view.kind === "person") && !person) view = { kind: "none" };
  $("main").classList.toggle("showing", view.kind !== "none");
  $("back").hidden = view.kind === "none";
  renderPeople();
  if (same) return;
  sdk_default.setTitle(view.kind === "talk" ? `Chat: ${person.name}` : "Chat").catch(() => {
  });
  if (view.kind === "talk") talkView(person);
  else if (view.kind === "person") personView(person);
  else if (view.kind === "add") addView();
  else if (view.kind === "me") meView().catch(complain);
  else $("talk").replaceChildren(h("div", { class: "chat-page" }, h("div", { class: "chat-empty" }, h("div", { style: "font-size: 48px" }, "\u{1F4AC}"), h("p", {}, people.length ? "Pick someone from the list." : "Nobody here yet."), people.length ? null : button("Show my address", () => go({ kind: "me" })))));
}
async function load2() {
  [people, status] = await Promise.all([store.people(), store.status()]);
}
var refreshing = null;
var packagesChanged = false;
var started = false;
function refresh() {
  if (!started) return;
  refreshing ||= setTimeout(async () => {
    refreshing = null;
    try {
      const before = current();
      const now = await store.account(NAME2);
      const wasOn = account?.on;
      account = now;
      await load2();
      if (!account?.on) {
        if (wasOn) await showSetup();
        return;
      }
      if (!wasOn) {
        await openApp();
        return;
      }
      if (packagesChanged) {
        packagesChanged = false;
        const had = JSON.stringify(ready);
        await getBackend();
        if (JSON.stringify(ready) !== had && !(view.kind === "add" && backend)) {
          go(view, true);
          renderStatus();
          return;
        }
      }
      const after = current();
      renderPeople();
      renderStatus();
      if (view.kind !== "talk") return;
      if (!after || !before || after.state !== before.state || after.name !== before.name || after.checked !== before.checked) go(view, true);
      else await renderLog(after, $("talk").querySelector(".chat-log"));
    } catch (e) {
      complain(e);
    }
  }, 60);
}
function openPerson(args2) {
  if (args2.person) {
    go({ kind: "talk", key: args2.person });
    return;
  }
  let who = null;
  try {
    who = backend.parse(args2.address);
  } catch {
  }
  if (who && people.some((p) => p.key === who.key && p.state !== "request")) go({ kind: "talk", key: who.key });
  else go({ kind: "add", address: args2.address, name: args2.name });
}
async function openApp() {
  if (!ready) await getBackend();
  await load2();
  document.body.classList.remove("chat-off");
  $("bar").hidden = false;
  $("people").hidden = false;
  if (sdk_default.args.person || sdk_default.args.address) openPerson(sdk_default.args);
  else go({ kind: "none" }, true);
  renderStatus();
}
$("add").onclick = () => go({ kind: "add" });
$("me").onclick = () => go({ kind: "me" });
$("back").onclick = () => go({ kind: "none" });
addEventListener("focus", () => {
  if (view.kind === "talk") refresh();
});
addEventListener("online", () => account?.on && renderStatus());
addEventListener("offline", () => account?.on && renderStatus());
addEventListener("message", (ev) => {
  if (ev.origin === location.origin && ev.data?.wors === "chat-open" && account?.on) load2().then(() => openPerson({ person: ev.data.person }));
});
sdk_default.on((m) => {
  if (m.type !== "fs-change" || m.machine !== sdk_default.machine) return;
  if (m.path === npm.WORLD) {
    packagesChanged = true;
    refresh();
  }
  if ([m.path, m.to].some((p) => p && (p === CHAT || p.startsWith(`${CHAT}/`) || p.startsWith(`${CONFIG}/`)) && !p.startsWith(`${CHAT}/.state/`))) refresh();
});
if (sdk_default.machine !== "main") {
  $("talk").replaceChildren(h("p", { class: "chat-empty" }, "501 Not Implemented: Chat works in your main WOrS, not inside another one."));
} else {
  try {
    const has = (await fs.list("/home/user")).some((e) => e.name === ".config") && (await fs.list("/home/user/.config")).some((e) => e.name === "chat");
    account = has ? await store.account(NAME2) : null;
    const { error, ...chosen } = await finishSetup();
    if (account?.on) {
      await openApp();
      if (error) say(error);
    } else await showSetup({ error, ...chosen });
    started = true;
    packagesChanged = false;
    refresh();
  } catch (e) {
    $("talk").replaceChildren(h("p", { class: "chat-empty chat-error" }, `${e.status || 500} ${e.statusText || ""}: ${e.message}`));
  }
}

})().catch(error => console.error('WOrS application failed', error));
