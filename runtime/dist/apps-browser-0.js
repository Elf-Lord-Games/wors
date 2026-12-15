(async () => {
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
  for (const token2 of range.replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, "$1").split(/\s+/).filter(Boolean)) {
    const m = /^(>=|<=|>|<|=|\^|~>?|)(.*)$/.exec(token2);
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
  const files3 = [];
  let off = 0, longName = null, paxPath = null;
  while (off + 512 <= tar.size) {
    const h = new Uint8Array(await tar.slice(off, off + 512).arrayBuffer());
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => {
      const s = td.decode(h.subarray(a, b));
      const z = s.indexOf("\0");
      return z < 0 ? s : s.slice(0, z);
    };
    const size = parseInt(str(124, 136).trim() || "0", 8) || 0;
    const type = h[156];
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
    files3.push({ name, blob: tar.slice(data, data + size) });
  }
  return files3;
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
async function place(ctx, name, range, root, top2) {
  const dir = `${root}/${name}`;
  const alias = unalias(range);
  if (alias) range = alias.range;
  const doc = await packument(ctx, alias ? alias.name : name);
  const v = pickVersion(doc, range);
  const existing = await readPkg(dir);
  if (existing && (existing.version === v.version || !top2 && satisfies(existing.version, range))) {
    ctx.claimed.set(dir, existing.version);
    return { name, version: existing.version, dir, pkg: existing, fresh: false };
  }
  ctx.claimed.set(dir, v.version);
  const dist = v.dist || {};
  if (!dist.tarball) throw fail(502, `${name}@${v.version} has no tarball`);
  ctx.log(`GET ${dist.tarball}`);
  const tgz = await (await get(dist.tarball, `${name}@${v.version}`)).blob();
  const checked = await verify(tgz, dist, `${name}@${v.version}`);
  const files3 = await untgz(tgz);
  if (existing) await fs.rm(dir, { recursive: true });
  let pkg = null;
  for (const f of files3) {
    const rel = f.name.replace(/^\/*[^/]+\//, "");
    if (!rel || rel.split("/").includes("..")) continue;
    await writeHard(`${dir}/${rel}`, f.blob);
    if (rel === "package.json") pkg = JSON.parse(await f.blob.text());
  }
  pkg = pkg || { name, version: v.version };
  ctx.added.push({ name, version: v.version, dir, size: tgz.size, integrity: checked });
  ctx.log(`+ ${name}@${v.version}  ${fmtBytes(tgz.size)}  integrity: ${checked}${v.deprecated ? `  (deprecated: ${v.deprecated})` : ""}`);
  const rels = new Set(files3.map((f) => f.name.replace(/^\/*[^/]+\//, "")));
  const built = top2 && !pkg.wors && !rels.has("index.html") && APP_DIRS.slice(1).some((d) => d !== "public/" && rels.has(`${d}index.html`));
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
  const add = (h) => {
    if (!hits.some((x) => x.name === h.name)) hits.push(h);
  };
  for (const h of await search(words ? `${words} keywords:wors-app` : "keywords:wors-app", { size })) add(h);
  if (!words) for (const k of KNOWN_APPS) add({ name: k.name, version: "latest", description: k.note, keywords: [] });
  else for (const h of await search(words, { size })) add(h);
  const out = [];
  let checked = 0;
  const queue = [...hits];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let h = queue.shift(); h; h = queue.shift()) {
      const k = known.get(h.name);
      const made = h.keywords.includes("wors-app");
      let entry = null;
      try {
        entry = appEntryIn(await files(h.name, h.version));
      } catch {
      }
      onProgress(++checked, hits.length);
      if (!entry && !made) continue;
      out.push({ name: h.name, version: h.version, description: h.description, entry, why: made ? "wors" : k ? "checked" : "page", title: k?.title, icon: k?.icon });
    }
  }));
  const rank = { wors: 0, checked: 1, page: 2 };
  return out.sort((a, b) => rank[a.why] - rank[b.why] || hits.indexOf(hits.find((h) => h.name === a.name)) - hits.indexOf(hits.find((h) => h.name === b.name)));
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
  let h = d.getHours();
  let suffix = "";
  if (hour12) {
    suffix = h < 12 ? " AM" : " PM";
    h = h % 12 || 12;
  }
  return `${hour12 ? h : pad(h)}:${pad(d.getMinutes())}${seconds ? ":" + pad(d.getSeconds()) : ""}${suffix}`;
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
var themePath = (slug) => `${THEMES_DIR}/${slug}.css`;
var activeRe = /\/\* wors:active-theme \*\/\n?@import url\("themes\/([a-z0-9-]+)\.css"\);\n?\/\* \/wors:active-theme \*\/\n?/;
function activeTheme(userCss) {
  const m = String(userCss || "").match(activeRe);
  return m ? m[1] : "";
}
function setActiveTheme(userCss, slug) {
  const t = String(userCss || "").replace(activeRe, "");
  return slug ? `/* wors:active-theme */
@import url("themes/${themeSlug(slug)}.css");
/* /wors:active-theme */
${t}` : t;
}
function themeMeta(css, slug = "") {
  const m = String(css || "").match(/^\s*\/\* wors-theme (\{.*?\}) \*\//);
  let meta = {};
  if (m) {
    try {
      meta = JSON.parse(m[1]);
    } catch {
      meta = {};
    }
  }
  return { ...meta, name: String(meta.name || slug || "Untitled") };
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
  const url2 = /^[a-z]+:/i.test(path) ? path : prefix + path.replace(/^\//, "");
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(url2, { method, body: b, headers: h, cache: "no-store" });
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
  const files3 = (has ? await fs.list(SNIPPETS_DIR).catch(() => []) : []).filter((e) => e.type !== "dir" && /\.css$/.test(e.name)).map((e) => e.name).sort();
  if (mine !== snippetLoads) return;
  const old = [...doc.querySelectorAll("link.wors-snippet")];
  const t = Date.now();
  let after = doc.getElementById("wors-user-css");
  for (const name of files3) {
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
      const slug = e.name.slice(0, -4);
      out.push({ slug, path: themePath(slug), ...themeMeta(await fs.read(themePath(slug)).catch(() => ""), slug) });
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
    let slug = base2;
    for (let i = 2; await fs.exists(themePath(slug)); i++) slug = `${base2}-${i}`;
    return slug;
  },
  /**
   * Make `slug` the active theme ('' for none). The first switch moves what
   * user.css had before themes (a preset, your own rules, the mode) into a
   * theme called "My look", so nothing is lost. Returns the previous user.css,
   * for Undo.
   */
  async switch(slug) {
    const before = await fs.read("/etc/user.css").catch(() => "");
    if (slug && !await fs.exists(themePath(slug))) throw new SysError({ status: 404, statusText: "Not Found" }, `no theme ${themePath(slug)}`);
    let css = before;
    if (!activeTheme(before)) {
      const legacy = splitLegacy(before);
      if (legacy.css || legacy.mode !== "dark" || legacy.accent) {
        const mine = await themes.freeSlug("My look");
        await fs.write(themePath(mine), makeTheme("My look", legacy.css, legacy), { parents: true });
      }
      css = legacy.user;
    }
    const next = setActiveTheme(css, slug);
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
  async function go2(d, depth) {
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
        if (depth < maxDepth) await go2(p, depth + 1);
      } else out.push({ path: p, type: "file", size: e.size, mtime: e.mtime });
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
  const reload2 = () => {
    link.href = fs.url("/etc/user.css") + "?t=" + Date.now();
  };
  reload2();
  loadSnippets(document);
  on((m) => {
    if (m.type !== "fs-change" || m.machine !== machine) return;
    const kind = lookChange(m);
    if (kind === "theme") reload2();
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
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
  return (c ^ 4294967295) >>> 0;
}
async function zip(files3) {
  const te = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files3) {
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
  end.setUint16(8, files3.length, true);
  end.setUint16(10, files3.length, true);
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
async function installFiles(appName, files3, { icon = "\u{1F4E6}", bundled = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const names = files3.map((f) => f.name.replace(/^\/+/, ""));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  let strip = "";
  if (tops.size === 1 && names.every((n) => n.includes("/"))) strip = [...tops][0] + "/";
  const rel = files3.map((f, i) => ({ path: names[i].slice(strip.length), blob: f.blob }));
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
async function installUrl(appName, url2, { icon = "\u{1F30D}", bundled = true } = {}) {
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const wapp = { name: appName, icon, entry: url2, bundled, size: bundled ? "2.4 GB" : "0 B (it lives on someone else's computer)", installed: (/* @__PURE__ */ new Date()).toISOString() };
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
  const row2 = (label, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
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
      const files3 = all.filter((x) => x.type === "file");
      const bytes = files3.reduce((n, x) => n + (x.size || 0), 0);
      size.textContent = `${fmtBytes(bytes)} in ${files3.length} file${files3.length === 1 ? "" : "s"}, ${all.length - files3.length} folder${all.length - files3.length === 1 ? "" : "s"}`;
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

// apps/browser/browser.js
sdk_default.applyTheme("browser");
var $ = (id) => document.getElementById(id);
var HOME = base + "os/home.html";
var CONF = "/home/user/.config/browser";
var DOWNLOADS = "/home/user/Downloads";
var SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock allow-storage-access-by-user-activation";
var ALLOW = "clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; web-share";
var unchained = null;
var searchTemplate = null;
var SEARCH_CHAINED = "https://search.marginalia.nu/search?query=%s";
var SEARCH_UNCHAINED = "https://duckduckgo.com/?q=%s";
var BLOCKED = [
  "google.com",
  "google.co.uk",
  "bing.com",
  "duckduckgo.com",
  "mojeek.com",
  "yahoo.com",
  "youtube.com",
  "music.youtube.com",
  "github.com",
  "gitlab.com",
  "reddit.com",
  "x.com",
  "twitter.com",
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "tiktok.com",
  "threads.net",
  "stackoverflow.com",
  "stackexchange.com",
  "superuser.com",
  "serverfault.com",
  "amazon.com",
  "netflix.com",
  "discord.com",
  "twitch.tv",
  "spotify.com",
  "chatgpt.com",
  "openai.com",
  "claude.ai",
  "wolframalpha.com",
  "neal.fun",
  "vscode.dev",
  "stackblitz.com",
  "codepen.io",
  "monkeytype.com",
  "hackmd.io",
  "element.io",
  "telegram.org",
  "shadertoy.com",
  "regex101.com",
  "bandlab.com",
  "tinkercad.com",
  "onshape.com",
  "openstreetmap.org",
  "play2048.co",
  "kleki.com",
  "windy.com",
  "medium.com",
  "notion.so",
  "figma.com",
  "news.ycombinator.com",
  "apple.com",
  "microsoft.com",
  "live.com",
  "office.com",
  "paypal.com",
  "ebay.com",
  "cnn.com",
  "nytimes.com"
];
var host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
var isWeb = (u) => /^https?:\/\//i.test(u);
var isOurs = (u) => u.startsWith(base);
var isBlocked = (u) => {
  const h = host(u);
  if (!h || isOurs(u)) return false;
  if (/(^|\.)google\.[a-z.]+$/.test(h)) return true;
  return BLOCKED.some((d) => h === d || h.endsWith("." + d));
};
var search2 = () => searchTemplate || (unchained ? SEARCH_UNCHAINED : SEARCH_CHAINED);
var searchUrl = (q) => search2().replace("%s", encodeURIComponent(q));
function rewrite(u) {
  if (unchained) return u;
  let url2;
  try {
    url2 = new URL(u);
  } catch {
    return u;
  }
  const h = url2.hostname.replace(/^(www|m)\./, "");
  if (h === "youtube.com" && url2.pathname === "/watch" && url2.searchParams.get("v")) return `https://www.youtube-nocookie.com/embed/${url2.searchParams.get("v")}`;
  if (h === "youtu.be" && url2.pathname.length > 1) return `https://www.youtube-nocookie.com/embed${url2.pathname}`;
  if (h === "youtube.com" && url2.pathname.startsWith("/shorts/")) return `https://www.youtube-nocookie.com/embed/${url2.pathname.split("/")[2]}`;
  if (/^google\.[a-z.]+$/.test(h) && url2.pathname === "/search" && url2.searchParams.get("q")) return searchUrl(url2.searchParams.get("q"));
  if (h === "duckduckgo.com" && url2.searchParams.get("q")) return searchUrl(url2.searchParams.get("q"));
  if (h === "en.m.wikipedia.org") return u.replace("en.m.wikipedia.org", "en.wikipedia.org");
  return u;
}
function normalize(u) {
  u = (u || "").trim();
  if (!u) return HOME;
  if (/^wors:/i.test(u)) return u.toLowerCase();
  if (u.startsWith("/") || u.startsWith("~")) return sdk_default.fs.url(u);
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(u) || /^localhost(:\d+)?(\/|$)/.test(u)) return (u.startsWith("localhost") ? "http://" : "https://") + u;
  return searchUrl(u);
}
var files2 = {
  bookmarks: `${CONF}/bookmarks.json`,
  history: `${CONF}/history.json`
};
async function readJson(p, fallback) {
  try {
    return JSON.parse(await fs.read(p));
  } catch {
    return fallback;
  }
}
async function writeJson(p, data) {
  await fs.write(p, JSON.stringify(data, null, 2), { parents: true });
}
var bookmarks = null;
function defaultBookmarks() {
  const list = [
    { title: "\u{1F3E0} Home", url: HOME },
    { title: "\u{1F4DA} Wikipedia", url: "https://en.wikipedia.org/wiki/Special:Random" }
  ];
  if (unchained) {
    list.push(
      { title: "\u{1F50D} Google", url: "https://www.google.com/" },
      { title: "\u{1F419} GitHub", url: "https://github.com/Elf-Lord-Games/wors" },
      { title: "\u{1F7E7} Hacker News", url: "https://news.ycombinator.com/" }
    );
  }
  list.push(
    { title: "\u{1F50E} Marginalia", url: "https://search.marginalia.nu/" },
    { title: "\u{1F99E} Lobsters", url: "https://lobste.rs/" },
    { title: "\u{1F4FB} NPR (text)", url: "https://text.npr.org/" },
    { title: "\u{1F4D6} Gutenberg", url: "https://www.gutenberg.org/" },
    { title: "\u{1F3DB}\uFE0F Archive.org", url: "https://archive.org/" },
    { title: "\u{1F5FA}\uFE0F Map", url: "https://www.openstreetmap.org/export/embed.html?bbox=-180,-70,180,80&layer=mapnik" },
    { title: "\u{1F6CD}\uFE0F App Store", url: "wors:store" }
  );
  return list;
}
var allBookmarks = () => bookmarks || defaultBookmarks();
var bookmarked = (url2) => allBookmarks().find((b) => b.url === url2);
async function saveBookmarks(list) {
  bookmarks = list;
  renderBookmarks();
  try {
    await writeJson(files2.bookmarks, list);
  } catch (e) {
    status(`${e.status || 500}: couldn't save bookmarks (${e.message})`);
  }
}
function renderBookmarks() {
  const bar = $("bookmarks");
  bar.textContent = "";
  for (const b of allBookmarks()) {
    const el = document.createElement("button");
    el.textContent = b.title || host(b.url) || b.url;
    el.title = `${b.url}
Right-click to remove`;
    el.onclick = (e) => e.ctrlKey || e.metaKey ? newTab(b.url, { activate: false }) : go(cur(), b.url);
    el.onauxclick = (e) => {
      if (e.button === 1) newTab(b.url, { activate: false });
    };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      if (confirm(`Remove the bookmark "${b.title}"?`)) saveBookmarks(allBookmarks().filter((x) => x !== b));
    };
    bar.append(el);
  }
  updateStar();
}
var historyCache = null;
var pendingHistory = [];
var historyTimer = 0;
function recordHistory(url2, title) {
  if (!url2 || url2.startsWith("wors:") || url2 === "about:blank" || url2.includes("/os/blocked.html")) return;
  const last = pendingHistory[pendingHistory.length - 1];
  if (last && last.url === url2) {
    if (title) last.title = title;
  } else pendingHistory.push({ url: url2, title: title || "", t: Date.now() });
  clearTimeout(historyTimer);
  historyTimer = setTimeout(flushHistory, 1500);
}
async function flushHistory() {
  if (!pendingHistory.length) return;
  const add = pendingHistory;
  pendingHistory = [];
  const list = await readJson(files2.history, []);
  for (const h of add) {
    const prev = list[list.length - 1];
    if (prev && prev.url === h.url && h.t - prev.t < 6e4) {
      prev.title = h.title || prev.title;
      prev.t = h.t;
    } else list.push(h);
  }
  const trimmed = list.slice(-2e3);
  historyCache = trimmed;
  try {
    await writeJson(files2.history, trimmed);
  } catch {
  }
}
async function loadHistory() {
  await flushHistory();
  historyCache = await readJson(files2.history, []);
  return historyCache;
}
var downloads = [];
var dlSeq = 0;
var pending = /* @__PURE__ */ new Map();
function extFetch(req2, progress) {
  const id = `f${Date.now().toString(36)}${++dlSeq}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    window.postMessage({ worsUnchained: "fetch", id, ...req2 }, location.origin);
  });
}
var HttpError = class extends Error {
  constructor(status2, statusText) {
    super(`${status2} ${statusText}`);
    this.status = status2;
    this.statusText = statusText;
  }
};
var safeName = (n) => (n || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 180) || "download";
function nameFromUrl(u) {
  try {
    const p = new URL(u).pathname.split("/").filter(Boolean).pop();
    return p ? decodeURIComponent(p) : host(u) || "download";
  } catch {
    return "download";
  }
}
async function uniquePath(dir, name) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let p = `${dir}/${name}`;
  for (let i = 2; await fs.exists(p); i++) p = `${dir}/${stem} (${i})${ext}`;
  return p;
}
async function download2(url2, { jobId, filename } = {}) {
  const d = { id: ++dlSeq, url: url2, name: filename || nameFromUrl(url2), state: "downloading", got: 0, size: 0, path: null, error: "" };
  downloads.unshift(d);
  refreshDownloads();
  status(`Downloading ${d.name}\u2026`);
  try {
    let blob;
    if (unchained) {
      const r = await extFetch({ url: url2, jobId }, (p) => {
        d.got = p.got;
        d.size = p.size || d.size;
        refreshDownloads();
      });
      if (r.status >= 400) throw new HttpError(r.status, r.statusText || "");
      blob = r.blob;
      if (r.filename) d.name = r.filename;
    } else {
      let res;
      try {
        res = await fetch(url2);
      } catch {
        throw new HttpError(451, "Unavailable For Legal Reasons: that server didn't send CORS headers, so your browser won't hand the bytes to WOrS. WOrS Unchained can.");
      }
      if (!res.ok) throw new HttpError(res.status, res.statusText);
      const cd = (res.headers.get("content-disposition") || "").match(/filename\s*=\s*"?([^";]+)"?/i);
      if (cd) d.name = cd[1];
      blob = await res.blob();
    }
    d.size = d.got = blob.size;
    d.name = safeName(d.name);
    if (!await fs.exists(DOWNLOADS)) await fs.mkdir(DOWNLOADS, { parents: true });
    d.path = await uniquePath(DOWNLOADS, d.name);
    await fs.write(d.path, blob);
    d.state = "done";
    status(`Saved ${d.path} (${fmtBytes(blob.size)}).`);
    sdk_default.notify("Download complete", `${d.path.split("/").pop()}, ${fmtBytes(blob.size)}`, "\u2B07\uFE0F").catch(() => {
    });
  } catch (e) {
    d.state = "failed";
    d.error = e.status ? `${e.status} ${e.statusText}` : `500 Internal Server Error (${e.message})`;
    status(`${d.name}: ${d.error}`);
  }
  refreshDownloads();
}
function refreshDownloads() {
  $("dl").textContent = downloads.some((d) => d.state === "downloading") ? "\u23EC" : "\u2B07";
  for (const t of tabs) if (t.page === "wors:downloads" && t === cur()) renderPage(t);
}
var tabs = [];
var active = null;
var tabSeq = 0;
var cur = () => active;
var token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
function newTab(url2 = HOME, { activate = true, append = false } = {}) {
  const t = {
    id: ++tabSeq,
    hist: [],
    pos: -1,
    title: "New tab",
    icon: "",
    loading: false,
    expect: false,
    page: null,
    error: null,
    token: token(),
    frame: null,
    el: null,
    pageEl: null
  };
  t.frame = document.createElement("iframe");
  t.frame.setAttribute("sandbox", SANDBOX);
  t.frame.setAttribute("allow", ALLOW);
  t.frame.setAttribute("allowfullscreen", "");
  t.frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  t.frame.title = "Page";
  t.frame.hidden = true;
  t.frame.addEventListener("load", () => onFrameLoad(t));
  t.pageEl = document.createElement("div");
  t.pageEl.className = "wors-browser-page";
  t.pageEl.hidden = true;
  $("view").append(t.frame, t.pageEl);
  t.el = document.createElement("div");
  t.el.className = "wors-browser-tab";
  t.el.setAttribute("role", "tab");
  t.el.innerHTML = '<span class="wors-browser-tab-icon"></span><span class="wors-browser-tab-title"></span><button class="wors-browser-tab-close" title="Close tab">\xD7</button>';
  t.el.addEventListener("mousedown", (e) => {
    if (e.button === 0) activateTab(t);
  });
  t.el.addEventListener("auxclick", (e) => {
    if (e.button === 1) closeTab(t);
  });
  t.el.querySelector("button").addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(t);
  });
  const at = activate || append || !active ? tabs.length : tabs.indexOf(active) + 1;
  $("tabs").insertBefore(t.el, tabs[at] ? tabs[at].el : $("newtab"));
  tabs.splice(at, 0, t);
  if (activate || !active) activateTab(t);
  go(t, url2);
  return t;
}
function closeTab(t) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  tabs.splice(i, 1);
  t.frame.remove();
  t.pageEl.remove();
  t.el.remove();
  if (!tabs.length) {
    sdk_default.exit().then(() => {
      if (!sdk_default.pid) newTab();
    });
    return;
  }
  if (active === t) activateTab(tabs[Math.min(i, tabs.length - 1)]);
}
function activateTab(t) {
  active = t;
  for (const x of tabs) {
    x.el.classList.toggle("active", x === t);
    x.el.setAttribute("aria-selected", x === t ? "true" : "false");
    x.frame.hidden = x !== t || !!x.page;
    x.pageEl.hidden = x !== t || !x.page;
  }
  t.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (t.page) renderPage(t);
  updateChrome();
}
function renderTab(t) {
  const ic = t.el.querySelector(".wors-browser-tab-icon");
  const want = t.page ? pageIcon(t.page) : t.icon;
  if (ic.dataset.src !== want) {
    ic.dataset.src = want;
    ic.textContent = "";
    if (want && /^(https?|data):|^\//.test(want)) {
      const img = document.createElement("img");
      img.src = want;
      img.alt = "";
      img.onerror = () => {
        img.replaceWith("\u{1F310}");
      };
      ic.append(img);
    } else ic.textContent = want || "\u{1F310}";
  }
  t.el.classList.toggle("loading", t.loading);
  t.el.querySelector(".wors-browser-tab-title").textContent = t.title || "New tab";
  t.el.title = t.title || "";
}
function currentUrl(t = cur()) {
  return t && t.hist[t.pos] ? t.hist[t.pos].url : "";
}
function updateChrome() {
  const t = cur();
  if (!t) return;
  renderTab(t);
  if (document.activeElement !== $("url")) $("url").value = t.page ? t.page : currentUrl(t);
  $("back").disabled = t.pos <= 0;
  $("fwd").disabled = t.pos >= t.hist.length - 1;
  updateStar();
  sdk_default.setTitle(`Browser: ${(t.title || host(currentUrl(t)) || "New tab").slice(0, 50)}`).catch(() => {
  });
}
function updateStar() {
  const on2 = !!bookmarked(currentUrl());
  $("star").textContent = on2 ? "\u2605" : "\u2606";
  $("star").classList.toggle("on", on2);
  $("star").title = on2 ? "Remove bookmark" : "Bookmark this page";
}
var status = (s) => {
  $("status").textContent = s;
};
function go(t, input, push = true) {
  if (!t) return;
  const url2 = normalize(input);
  if (url2 === "wors:store") {
    sdk_default.run("store").catch(() => {
    });
    return;
  }
  if (push) {
    t.hist.splice(t.pos + 1);
    t.hist.push({ url: url2, title: "" });
    t.pos = t.hist.length - 1;
  }
  load(t);
}
function load(t) {
  const url2 = currentUrl(t);
  t.error = null;
  if (url2.startsWith("wors:")) {
    if (t === cur()) status("");
    t.page = url2;
    t.title = pageTitle(url2);
    t.loading = false;
    if (t === cur()) {
      activateTab(t);
    }
    renderTab(t);
    return;
  }
  t.page = null;
  const target = rewrite(url2);
  let src = target;
  status("");
  if (target !== url2) status(`Rewrote to ${target} (the embeddable version).`);
  if (!unchained && isBlocked(target)) {
    src = `${base}os/blocked.html?url=${encodeURIComponent(target)}&m=${sdk_default.machine}&unchain=1`;
    status(`${host(target)} sends X-Frame-Options, so it can't run inside WOrS. WOrS Unchained fixes that; \u2630 > Open in a real tab works too.`);
  }
  if (!unchained) recordHistory(target, "");
  t.expect = true;
  t.loading = true;
  t.title = host(target) || target;
  t.icon = "";
  if (t === cur()) activateTab(t);
  try {
    if (t.frame.getAttribute("src")) t.frame.contentWindow.location.replace(src);
    else t.frame.setAttribute("src", src);
  } catch {
    t.frame.setAttribute("src", src);
  }
  renderTab(t);
}
function back(t = cur()) {
  if (t && t.pos > 0) {
    t.pos--;
    load(t);
  }
}
function forward(t = cur()) {
  if (t && t.pos < t.hist.length - 1) {
    t.pos++;
    load(t);
  }
}
function reload(t = cur()) {
  if (!t) return;
  if (t.adopted && !t.page && !t.error) {
    t.loading = true;
    renderTab(t);
    t.frame.contentWindow.postMessage({ worsUnchained: "reload", token: t.token }, "*");
  } else load(t);
}
function onReport(t, { url: url2, title, icon }) {
  if (!url2 || url2 === "about:blank") return;
  const entry = t.hist[t.pos];
  if (t.expect || !entry) {
    t.expect = false;
    if (entry) entry.url = url2;
    else {
      t.hist.push({ url: url2, title: "" });
      t.pos = t.hist.length - 1;
    }
  } else if (entry.url !== url2) {
    t.hist.splice(t.pos + 1);
    t.hist.push({ url: url2, title: "" });
    t.pos = t.hist.length - 1;
  }
  t.hist[t.pos].title = title || "";
  t.title = title || host(url2) || url2;
  if (icon !== void 0) t.icon = icon;
  t.page = null;
  recordHistory(url2, title);
  if (t === cur()) updateChrome();
  else renderTab(t);
}
function onFrameLoad(t) {
  if (!t.el || !t.frame.getAttribute("src")) return;
  t.loading = false;
  let same = false;
  try {
    const w = t.frame.contentWindow;
    const href = w.location.href;
    same = true;
    if (href && href !== "about:blank" && !href.includes("/os/blocked.html")) {
      const ic = w.document.querySelector('link[rel~="icon" i]');
      onReport(t, { url: href, title: w.document.title, icon: ic ? ic.href : isOurs(href) ? `${base}os/icon.svg` : "" });
    } else if (href.includes("/os/blocked.html")) {
      t.expect = false;
      t.icon = "\u26D4";
      t.title = `403: ${host(currentUrl(t))}`;
    }
  } catch {
  }
  t.adopted = false;
  if (!same && unchained) {
    t.frame.contentWindow.postMessage({ worsUnchained: "adopt", token: t.token }, "*");
  }
  if (t === cur()) updateChrome();
  else renderTab(t);
}
window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m || typeof m !== "object") return;
  if (e.source === window && m.from === "unchained") {
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      if (m.worsUnchained === "fetch-progress" && p.progress) p.progress(m);
      else if (m.worsUnchained === "fetch-done") {
        pending.delete(m.id);
        p.resolve(m);
      } else if (m.worsUnchained === "fetch-error") {
        pending.delete(m.id);
        p.resolve({ status: m.status || 502, statusText: m.statusText || "Bad Gateway" });
      }
    } else if (m.worsUnchained === "nav-error") {
      const t2 = tabs.find((x) => x.loading && !x.page && (x.hist[x.pos] || {}).url && sameish(x.hist[x.pos].url, m.url)) || tabs.find((x) => x.loading && !x.page);
      if (t2) showError(t2, m.url, m.error);
    }
    return;
  }
  const t = tabs.find((x) => x.frame.contentWindow === e.source);
  if (!t) return;
  if (m.worsBrowser === "search" && e.origin === location.origin) {
    go(t, m.q);
    return;
  }
  if (m.worsBrowser === "unchained" && e.origin === location.origin) {
    go(t, "wors:unchained");
    return;
  }
  if (!unchained || typeof m.worsUnchained !== "string" || m.token !== t.token) return;
  switch (m.worsUnchained) {
    case "page":
      t.adopted = true;
      onReport(t, { url: String(m.url || ""), title: String(m.title || ""), icon: String(m.icon || "") });
      break;
    case "open-tab":
      if (isWeb(m.url)) newTab(m.url, { activate: !m.background });
      break;
    case "download":
      if (typeof m.jobId === "string") download2(String(m.url || ""), { jobId: m.jobId, filename: String(m.filename || "") });
      break;
    case "key":
      onKey(m);
      break;
    default:
  }
});
function sameish(a, b) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.host === y.host;
  } catch {
    return a === b;
  }
}
function statusFor(error) {
  const e = String(error || "");
  if (/NAME_NOT_RESOLVED|NAME_RESOLUTION|UNKNOWN_HOST|DNS/i.test(e)) return [523, "Origin Is Unreachable", "That domain doesn't exist, or DNS is having a day."];
  if (/TIMED_OUT|TIMEOUT/i.test(e)) return [504, "Gateway Timeout", "The site took too long to answer."];
  if (/CERT|SSL|SEC_ERROR|SECURITY/i.test(e)) return [495, "SSL Certificate Error", "The site's certificate isn't valid, so the browser won't talk to it."];
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED|OFFLINE|ADDRESS_UNREACHABLE/i.test(e)) return [503, "Service Unavailable", "This computer isn't connected to the internet."];
  if (/BLOCKED/i.test(e)) return [403, "Forbidden", "Something refused to let this page load in a frame, even unchained."];
  if (/TOO_MANY_REDIRECTS|REDIRECT/i.test(e)) return [508, "Loop Detected", "The site redirects to itself forever."];
  return [502, "Bad Gateway", "The site couldn't be reached."];
}
function showError(t, url2, error) {
  t.loading = false;
  t.expect = false;
  t.error = { url: url2, error };
  const [code] = statusFor(error);
  t.title = `${code}: ${host(url2) || url2}`;
  t.icon = "\u26A0\uFE0F";
  t.page = "wors:error";
  if (t === cur()) activateTab(t);
  else renderTab(t);
}
function onKey(m) {
  const t = cur();
  if (m.ctrlKey && m.code === "KeyL") {
    $("url").focus();
    return;
  }
  if (m.key === "F5") {
    reload(t);
    return;
  }
  const name = sdk_default.hotkeyName(m);
  if (!name) return;
  try {
    if (window.parent.wors && window.parent.wors.hotkey) window.parent.wors.hotkey(name, sdk_default.pid);
  } catch {
  }
}
var PAGES = {
  "wors:history": ["History", "\u{1F558}"],
  "wors:bookmarks": ["Bookmarks", "\u2B50"],
  "wors:downloads": ["Downloads", "\u2B07\uFE0F"],
  "wors:unchained": ["WOrS Unchained", "\u26D3\uFE0F"],
  "wors:error": ["Error", "\u26A0\uFE0F"]
};
var pageTitle = (p) => (PAGES[p] || ["404 Not Found"])[0];
var pageIcon = (p) => (PAGES[p] || ["", "\u2753"])[1];
function row(icon, title, sub, onOpen, buttons = []) {
  const r = document.createElement("div");
  r.className = "wors-browser-row";
  if (icon && /^(https?:|data:)/.test(icon)) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    img.onerror = () => img.replaceWith(Object.assign(document.createElement("span"), { className: "ic", textContent: "\u{1F310}" }));
    r.append(img);
  } else r.append(Object.assign(document.createElement("span"), { className: "ic", textContent: icon || "\u{1F310}" }));
  const a = document.createElement("a");
  a.textContent = title;
  a.title = sub;
  if (onOpen) a.onclick = (e) => onOpen(e);
  r.append(a);
  if (sub) r.append(Object.assign(document.createElement("small"), { textContent: sub }));
  for (const [label, fn, cls] of buttons) {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = fn;
    r.append(b);
  }
  return r;
}
function openPage(p) {
  const t = tabs.find((x) => x.page === p);
  if (t) activateTab(t);
  else newTab(p);
}
var openFromPage = (url2) => (e) => e.ctrlKey || e.metaKey || e.button === 1 ? newTab(url2, { activate: false }) : go(cur(), url2);
async function renderPage(t) {
  const el = t.pageEl;
  const p = t.page;
  el.className = "wors-browser-page";
  if (p === "wors:history") {
    el.innerHTML = '<h1>History</h1><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="hq" placeholder="Search history" style="flex:1"><button id="hclear" class="danger">Clear history</button></div><div id="hlist"></div>';
    const list = (await loadHistory()).slice().reverse();
    const draw = () => {
      const q = el.querySelector("#hq").value.toLowerCase();
      const out = el.querySelector("#hlist");
      out.textContent = "";
      let day = "";
      let n = 0;
      for (const h of list) {
        if (q && !`${h.title} ${h.url}`.toLowerCase().includes(q)) continue;
        if (++n > 400) break;
        const d = new Date(h.t).toLocaleDateString(void 0, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
        if (d !== day) {
          day = d;
          out.append(Object.assign(document.createElement("h2"), { textContent: d }));
        }
        out.append(row("", h.title || h.url, `${new Date(h.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}  ${host(h.url) || h.url}`, openFromPage(h.url)));
      }
      if (!n) out.append(Object.assign(document.createElement("p"), { textContent: q ? "404: nothing in your history matches that." : "204 No Content. You haven't been anywhere yet." }));
    };
    el.querySelector("#hq").oninput = draw;
    el.querySelector("#hclear").onclick = async () => {
      if (!confirm("Clear all browsing history?")) return;
      pendingHistory = [];
      await writeJson(files2.history, []);
      renderPage(t);
    };
    draw();
  } else if (p === "wors:bookmarks") {
    el.innerHTML = `<h1>Bookmarks</h1><p>Saved in <code>${esc(files2.bookmarks)}</code>. They're also the bar under the address bar.</p><div id="blist"></div>`;
    const out = el.querySelector("#blist");
    const list = allBookmarks();
    list.forEach((b, i) => {
      out.append(row("", b.title || b.url, b.url, openFromPage(b.url), [
        ["\u2191", () => {
          if (i > 0) {
            const l = list.slice();
            [l[i - 1], l[i]] = [l[i], l[i - 1]];
            saveBookmarks(l).then(() => renderPage(t));
          }
        }],
        ["Rename", async () => {
          const n = await sdk_default.ask("Bookmark name:", b.title);
          if (n != null) saveBookmarks(list.map((x) => x === b ? { ...x, title: n } : x)).then(() => renderPage(t));
        }],
        ["Remove", () => saveBookmarks(list.filter((x) => x !== b)).then(() => renderPage(t)), "danger"]
      ]));
    });
    if (!list.length) out.append(Object.assign(document.createElement("p"), { textContent: "204 No Content. Press \u2606 on a page to bookmark it." }));
  } else if (p === "wors:downloads") {
    el.innerHTML = `<h1>Downloads</h1><p>Downloads go to <code>${DOWNLOADS}</code>, in the WOrS filesystem.${unchained ? "" : " Without WOrS Unchained, only sites that send CORS headers can be downloaded."}</p><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="durl" placeholder="Download a URL\u2026" style="flex:1"><button id="dgo" class="primary">Download</button><button id="dfiles">Open in Files</button></div><div id="dlist"></div>`;
    const out = el.querySelector("#dlist");
    el.querySelector("#dgo").onclick = () => {
      const u = normalize(el.querySelector("#durl").value);
      if (isWeb(u) || u.startsWith("data:")) download2(u);
    };
    el.querySelector("#durl").onkeydown = (e) => {
      if (e.key === "Enter") el.querySelector("#dgo").click();
    };
    el.querySelector("#dfiles").onclick = () => sdk_default.run("files", { path: DOWNLOADS }).catch(() => {
    });
    for (const d of downloads) {
      const r = row(
        d.state === "done" ? "\u{1F4C4}" : d.state === "failed" ? "\u26A0\uFE0F" : "\u23EC",
        d.path ? d.path.split("/").pop() : d.name,
        d.state === "failed" ? d.error : d.state === "done" ? `${fmtBytes(d.size)}  ${host(d.url)}` : `${fmtBytes(d.got)}${d.size ? " of " + fmtBytes(d.size) : ""}`,
        d.path ? () => sdk_default.open(d.path).catch((e) => status(e.message)) : null,
        d.state === "failed" ? [["Retry", () => download2(d.url)]] : []
      );
      if (d.state === "downloading" && d.size) {
        const bar = document.createElement("div");
        bar.className = "wors-browser-bar";
        bar.innerHTML = `<div style="width:${Math.min(100, 100 * d.got / d.size).toFixed(1)}%"></div>`;
        r.insertBefore(bar, r.querySelector("small"));
      }
      out.append(r);
    }
    const listed = await fs.list(DOWNLOADS).catch(() => []);
    const mine = new Set(downloads.map((d) => d.path));
    const older = listed.filter((f) => f.type !== "dir" && !mine.has(`${DOWNLOADS}/${f.name}`));
    if (older.length) {
      out.append(Object.assign(document.createElement("h2"), { textContent: `Already in ${DOWNLOADS}` }));
      for (const f of older) out.append(row("\u{1F4C4}", f.name, fmtBytes(f.size || 0), () => sdk_default.open(`${DOWNLOADS}/${f.name}`).catch((e) => status(e.message))));
    }
    if (!downloads.length && !older.length) out.append(Object.assign(document.createElement("p"), { textContent: "204 No Content." }));
  } else if (p === "wors:unchained") {
    renderUnchained(el);
  } else if (p === "wors:error" && t.error) {
    const [code, text, why] = statusFor(t.error.error);
    el.className = "wors-browser-page wors-browser-error";
    el.innerHTML = `<div class="code">${code}</div><h1>${esc(text)}</h1><p>${esc(why)}</p><p class="why">${esc(t.error.url)}<br>${esc(t.error.error)}</p><div class="row"><button class="primary" id="eretry">Try again</button></div>`;
    el.querySelector("#eretry").onclick = () => load(t);
  } else {
    el.innerHTML = `<div class="wors-browser-error" style="height:100%"><div class="code" style="font:700 64px/1 var(--wors-mono);color:var(--wors-danger)">404</div><h1>${esc(p)}: no such page</h1><p>Try wors:history, wors:bookmarks, wors:downloads or wors:unchained.</p></div>`;
  }
}
var EXT_FILES = ["manifest.json", "background.js", "bridge.js", "frame.js", "README.md"];
function renderUnchained(el) {
  const bare = bareMetal();
  el.innerHTML = `
    <h1>${unchained ? `\u26D3\uFE0F\u200D\u{1F4A5} Unchained (v${esc(unchained)})` : "\u26D3\uFE0F This Browser is chained"}</h1>
    <p>Every WOrS process is an iframe. Most big sites (Google, GitHub, Hacker News, \u2026) send <code>X-Frame-Options</code> or
    <code>Content-Security-Policy: frame-ancestors</code>, which tells your browser never to show them inside another page.
    Without help, the WOrS Browser can only open sites that allow it, and shows a 403 for the rest.</p>
    <p><b>WOrS Unchained</b> is a small browser extension that removes those two headers, only for frames inside a tab that is running WOrS.
    With it, every site loads, the address bar follows you around inside pages, links that open new windows open new tabs, and downloads
    land in <code>${DOWNLOADS}</code>. The bootable WOrS image ships with it. On the web, you install it yourself.</p>
    ${unchained ? `<p>It's installed and working. Go and visit <a href="#" data-go="https://news.ycombinator.com/">Hacker News</a>.</p>` : ""}
    ${bare ? "" : `
    <h2>Install it</h2>
    <div class="toolbar" style="border:0;padding:0;background:none"><button class="primary" id="ugrab">Download wors-unchained.zip</button>
    <button id="usrc">View the source</button></div>
    <ol>
      <li><b>Chrome, Edge, Brave, Vivaldi, Opera:</b> unzip it, open <code>chrome://extensions</code>, turn on <b>Developer mode</b>,
      click <b>Load unpacked</b> and pick the unzipped folder. Then reload WOrS.</li>
      <li><b>Firefox:</b> open <code>about:debugging#/runtime/this-firefox</code>, click <b>Load Temporary Add-on\u2026</b> and pick
      <code>manifest.json</code> from the zip. In <code>about:addons</code>, give it permission for all websites. Firefox removes
      temporary add-ons when it restarts. Then reload WOrS.</li>
    </ol>`}
    <h2>What it can and can't do</h2>
    <p>It removes the whole CSP of a framed page, not just <code>frame-ancestors</code> (extensions can drop a header but not edit one),
    and only inside WOrS tabs. Other tabs, and sites that frame WOrS, are untouched. Some sites still won't let you sign in inside a frame,
    because their login cookies are <code>SameSite</code> and a frame is a third party. That's a 401, not a bug.</p>`;
  const grab = el.querySelector("#ugrab");
  if (grab) {
    grab.onclick = async () => {
      try {
        const list = [];
        for (const f of EXT_FILES) {
          const r = await fetch(`${base}extension/${f}`, { cache: "no-cache" });
          if (!r.ok) throw new HttpError(r.status, `${r.statusText} (extension/${f})`);
          list.push({ name: `wors-unchained/${f}`, blob: await r.blob() });
        }
        sdk_default.download(await sdk_default.zip(list), "wors-unchained.zip");
        status("Downloaded wors-unchained.zip to your real computer. Unzip it and follow the steps.");
      } catch (e) {
        status(`Couldn't build the zip: ${e.message}`);
      }
    };
    el.querySelector("#usrc").onclick = () => newTab("https://github.com/Elf-Lord-Games/wors/tree/main/extension");
  }
  for (const a of el.querySelectorAll("a[data-go]")) a.onclick = (e) => {
    e.preventDefault();
    go(cur(), a.dataset.go);
  };
}
function bareMetal() {
  try {
    return top.document.body.classList.contains("wors-bare-metal");
  } catch {
    return false;
  }
}
function openReal(url2) {
  if (bareMetal() && !confirm("On bare metal this opens a separate full-screen browser window, outside WOrS.\n\nPress Ctrl+W in it to come back.")) return;
  window.open(rewrite(url2), "_blank", "noopener");
}
async function install2() {
  const t = cur();
  const url2 = rewrite(currentUrl(t));
  if (!isWeb(url2) && !isOurs(url2)) {
    alert("Only web pages can be installed as apps.");
    return;
  }
  if (!unchained && isBlocked(url2)) {
    alert(`${host(url2)} can't be embedded, so it can't be installed as a WOrS app. Install WOrS Unchained and it can.`);
    return;
  }
  const name = await sdk_default.ask("Install this page as an app. Name:", t.title || host(url2) || "App");
  if (!name) return;
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read("/etc/kernel.css").catch(() => ""));
  const p = await sdk_default.installUrl(name, url2, { bundled });
  alert(`Installed ${name} (${p}).${bundled ? "\n\nIt bundles its own copy of WOrS (2.4 GB). You are welcome." : ""}`);
}
function toggleMenu() {
  const old = document.querySelector(".wors-browser-menu");
  if (old) {
    old.remove();
    return;
  }
  const m = document.createElement("div");
  m.className = "wors-browser-menu";
  const item = (label, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => {
      m.remove();
      fn();
    };
    m.append(b);
  };
  const t = cur();
  item("\u2795 New tab", () => newTab());
  item("\u{1F558} History", () => openPage("wors:history"));
  item("\u2B50 Bookmarks", () => openPage("wors:bookmarks"));
  item("\u2B07\uFE0F Downloads", () => openPage("wors:downloads"));
  m.append(document.createElement("hr"));
  item("\u{1F4BE} Save this page to ~/Downloads", () => {
    const u = currentUrl(t);
    if (isWeb(u) || isOurs(u)) download2(u);
  });
  item("\u2197 Open in a real tab", () => openReal(currentUrl(t) || $("url").value));
  item("\u{1F4E6} Install this page as an app", () => install2().catch((e) => alert(e.message)));
  m.append(document.createElement("hr"));
  item(unchained ? `\u26D3\uFE0F\u200D\u{1F4A5} Unchained (v${unchained})` : "\u26D3\uFE0F Get WOrS Unchained", () => openPage("wors:unchained"));
  document.body.append(m);
  const r = $("menu").getBoundingClientRect();
  m.style.top = `${r.bottom + 4}px`;
  setTimeout(() => document.addEventListener("mousedown", function off(e) {
    if (!m.contains(e.target)) {
      m.remove();
      document.removeEventListener("mousedown", off);
    }
  }), 0);
}
$("url").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const v = $("url").value;
    if (e.altKey) newTab(v);
    else go(cur(), v);
    $("url").blur();
  } else if (e.key === "Escape") {
    $("url").value = currentUrl();
    $("url").blur();
  }
});
$("url").addEventListener("focus", () => $("url").select());
$("back").onclick = () => back();
$("fwd").onclick = () => forward();
$("reload").onclick = () => reload();
$("home").onclick = () => go(cur(), HOME);
$("newtab").onclick = () => {
  newTab();
  $("url").focus();
};
$("dl").onclick = () => openPage("wors:downloads");
$("menu").onclick = () => toggleMenu();
$("star").onclick = () => {
  const url2 = currentUrl();
  if (!url2) return;
  const b = bookmarked(url2);
  if (b) saveBookmarks(allBookmarks().filter((x) => x !== b));
  else saveBookmarks([...allBookmarks(), { title: cur().title || host(url2) || url2, url: url2 }]);
};
$("chain").onclick = () => openPage("wors:unchained");
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && !e.altKey && e.code === "KeyL") {
    e.preventDefault();
    $("url").focus();
  } else if (e.key === "F5") {
    e.preventDefault();
    reload();
  } else if (e.altKey && e.code === "ArrowLeft" && e.shiftKey) {
    back();
  } else if (e.altKey && e.code === "ArrowRight" && e.shiftKey) {
    forward();
  }
});
sdk_default.on((m) => {
  if (m.type === "fs-change" && m.machine === sdk_default.machine && m.path === files2.bookmarks) {
    readJson(files2.bookmarks, null).then((b) => {
      if (Array.isArray(b)) {
        bookmarks = b;
        renderBookmarks();
      }
    });
  }
});
function detectUnchained() {
  return new Promise((resolve) => {
    const done = (v) => {
      window.removeEventListener("message", h);
      clearTimeout(timer);
      resolve(v);
    };
    const h = (e) => {
      if (e.source === window && e.data && e.data.from === "unchained" && e.data.worsUnchained === "hello") done(e.data.ok ? e.data.version || "?" : null);
    };
    window.addEventListener("message", h);
    const timer = setTimeout(() => done(null), document.documentElement.dataset.worsUnchained ? 3e3 : 600);
    window.postMessage({ worsUnchained: "hello" }, location.origin);
  });
}
(async () => {
  const [ext, kernel, saved] = await Promise.all([
    detectUnchained(),
    fs.read("/etc/kernel.css").catch(() => ""),
    readJson(files2.bookmarks, null)
  ]);
  unchained = ext;
  const m = kernel.match(/--browser-search:\s*["']([^"']+)["']/);
  if (m && m[1].includes("%s")) searchTemplate = m[1];
  if (Array.isArray(saved)) bookmarks = saved;
  document.body.classList.toggle("wors-browser-unchained", !!unchained);
  $("chain").textContent = unchained ? "\u26D3\uFE0F\u200D\u{1F4A5}" : "\u26D3\uFE0F";
  $("chain").title = unchained ? `WOrS Unchained ${unchained}: every site loads here` : "Chained: big sites refuse to load in frames. Click to fix that.";
  renderBookmarks();
  const urls = Array.isArray(sdk_default.args.urls) ? sdk_default.args.urls : [sdk_default.args.url || HOME];
  urls.forEach((u, i) => newTab(u, { activate: i === 0, append: true }));
})();

})().catch(error => console.error('WOrS application failed', error));
