(async () => {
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
  const doc = await packument(ctx, alias ? alias.name : name);
  const v = pickVersion(doc, range);
  const existing = await readPkg(dir);
  if (existing && (existing.version === v.version || !top && satisfies(existing.version, range))) {
    ctx.claimed.set(dir, existing.version);
    return { name, version: existing.version, dir, pkg: existing, fresh: false };
  }
  ctx.claimed.set(dir, v.version);
  const dist = v.dist || {};
  if (!dist.tarball) throw fail(502, `${name}@${v.version} has no tarball`);
  ctx.log(`GET ${dist.tarball}`);
  const tgz = await (await get(dist.tarball, `${name}@${v.version}`)).blob();
  const checked = await verify(tgz, dist, `${name}@${v.version}`);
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
  const optionalPeer = (d) => v.peerDependenciesMeta && v.peerDependenciesMeta[d] && v.peerDependenciesMeta[d].optional;
  const peers = Object.entries(v.peerDependencies || {}).filter(([d]) => !optionalPeer(d) && !(v.dependencies && d in v.dependencies));
  for (const [dep, depRange] of [...Object.entries(v.dependencies || {}), ...peers]) {
    const topDir = `${ROOT}/${dep}`;
    const claimed = ctx.claimed.get(topDir) || (await readPkg(topDir))?.version;
    if (claimed && satisfies(claimed, unalias(depRange)?.range || depRange)) continue;
    await place(ctx, dep, depRange, claimed ? `${dir}/node_modules` : ROOT, false);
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
  const ctx = { registry: await registry(), packuments: /* @__PURE__ */ new Map(), claimed: /* @__PURE__ */ new Map(), added: [], log };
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
var npm = { install, uninstall, ls, search, discover, files, appEntryIn, KNOWN_APPS, APP_DIRS, url, importMap, parseSpec, satisfies, compare, pickVersion, untgz, registry, ROOT, WORLD };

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
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 101010256, true);
  end.setUint16(8, files2.length, true);
  end.setUint16(10, files2.length, true);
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
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(`/apps/${slug2}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug2}.wapp`;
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
  DOC_EXT,
  SHEET_EXT,
  SLIDE_EXT,
  update,
  ask,
  npm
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
async function watchNetwork(el, { onClick, every = 15e3 } = {}) {
  if (!await hostCan("network")) return false;
  el.classList.add("wors-tray-host-net");
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  if (onClick) {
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
  };
  await update2();
  setInterval(update2, every);
  addEventListener("online", update2);
  addEventListener("offline", update2);
  addEventListener("wors-network-changed", update2);
  return true;
}
async function storageNotice(toast2) {
  if (!await hostCan("storage")) return;
  let s;
  try {
    s = await hostCall("GET", "storage");
  } catch {
    return;
  }
  if (!s.live || s.persistent) return;
  if (s.pending) {
    toast2(`Reboot to start keeping your files on ${s.pending.device}.`, "", "Almost there");
    return;
  }
  const stick = s.options.find((o) => o.mode === "free-space");
  toast2(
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
  for (const kid of kids.flat()) if (kid !== null && kid !== void 0 && kid !== false) el.append(kid);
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
  await step("Applying /etc/user.css", () => loadCss("wors-user-css", "/etc/user.css"));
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
var ctxEl = null;
var wins = /* @__PURE__ */ new Map();
var zTop = 10;
var cascade = 0;
var apps = [];
var deskFiles = [];
var shuttingDown = false;
function toast(msg, cls = "", title = "") {
  if (!toastsEl) return;
  const t = h("div", { class: `wors-toast ${cls}` }, title ? h("div", { class: "wors-toast-title" }, title) : null, h("div", { class: "wors-toast-body" }, msg));
  toastsEl.append(t);
  setTimeout(() => t.classList.add("wors-toast-out"), 4600);
  setTimeout(() => t.remove(), 5200);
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
    if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) {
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
    const files2 = [...e.dataTransfer ? e.dataTransfer.files : []];
    for (const f of files2) {
      try {
        await fs.write(`${DESKTOP_DIR}/${f.name}`, f, { parents: true });
      } catch (err) {
        toast(`${f.name}: ${err.status || ""} ${err.message}`, "wors-toast-error");
      }
    }
    if (files2.length) toast(`Uploaded ${files2.length} file${files2.length > 1 ? "s" : ""} to the Desktop via PUT.`);
  });
  const startBtn = h("button", { class: "wors-start", type: "button", "aria-haspopup": "menu", title: "Start (Ctrl+Space)" }, h("span", { class: "wors-start-logo" }, "W"), h("span", { class: "wors-start-label" }, "WOrS"));
  startBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  tasksEl = h("div", { class: "wors-tasks" });
  clockEl = h("button", { class: "wors-clock", type: "button", title: "GET /sys/time" }, "--:--");
  clockEl.addEventListener("click", () => toast((/* @__PURE__ */ new Date()).toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" }), "", "Today"));
  netEl = h("span", { class: "wors-tray-net", title: "" });
  battEl = h("span", { class: "wors-tray-battery", hidden: true });
  kernelTrayEl = h("span", { class: "wors-tray-kernel", title: `Kernel ${VERSION}, machine "${machine}"${HOST ? `, on ${hostLabel()}` : ""}` }, machine === "main" ? "\u{1F9E0}" : "\u{1F4E6}");
  trayEl = h("div", { class: "wors-tray" }, netEl, battEl, kernelTrayEl, clockEl);
  const taskbar = h("div", { class: "wors-taskbar", role: "toolbar" }, startBtn, tasksEl, trayEl);
  taskbar.addEventListener("contextmenu", (e) => {
    if (e.target === taskbar || e.target === tasksEl) {
      e.preventDefault();
      taskbarMenu(e.clientX, e.clientY);
    }
  });
  menuEl = h("div", { class: "wors-menu", role: "menu", hidden: true });
  procTableEl = h(
    "div",
    { id: "wors-proctable", class: "wors-proctable", "aria-hidden": "true" },
    h("div", { class: "process", "data-pid": "1", "data-name": "init" }, "init")
  );
  toastsEl = h("div", { class: "wors-toasts", "aria-live": "polite" });
  document.body.append(desk, taskbar, ...phoneChrome(), menuEl, procTableEl, toastsEl);
  document.addEventListener("pointerdown", (e) => {
    if (!menuEl.contains(e.target) && !startBtn.contains(e.target) && !e.target.closest(".wors-phone-search")) closeMenu();
    if (ctxEl && !ctxEl.contains(e.target)) closeCtx();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeMenu();
      closeCtx();
      closeRecents();
    }
    const name = hotkeyName(e);
    if (name && hotkey(name)) e.preventDefault();
  });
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
  tick();
  schedule();
  trayStatus();
  if (KIOSK) {
    await proc.spawn({ name: KIOSK_TITLE, title: KIOSK_TITLE, entry: KIOSK, icon: "\u{1F4E6}" });
    return;
  }
  await refreshApps();
  await refreshDesktopFiles();
  const restored = await restoreSession();
  if (HOST) storageNotice(toast);
  if (kernelVar("--wapp-mode") === "shared") {
    toast("Shared kernel mode is on. Apps will share one copy of WOrS. This is efficient, sensible, and not the WOrS way.");
  }
  if (!localStorage.getItem("wors-welcomed")) {
    localStorage.setItem("wors-welcomed", "1");
    if (!restored) sdk_default.open("/home/user/README.md").catch(() => {
    });
  }
  if (!NESTED && machine === "main") {
    setTimeout(autoUpdate, 2e4);
    setInterval(autoUpdate, 24 * 3600 * 1e3);
  }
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
      toast(`Couldn't install WOrS ${tag}: ${e.message}`, "wors-toast-error", "Update failed");
    }
    return;
  }
  if (localStorage.getItem("wors-update-notified") === tag) return;
  localStorage.setItem("wors-update-notified", tag);
  toast(`WOrS ${tag} is out (you have ${u.current}). Open Settings > Updates to install it.`, "", "426 Upgrade Required");
}
async function trayStatus() {
  let hostNet = false;
  if (HOST) watchNetwork(netEl, { onClick: () => sdk_default.run("settings", { tab: "network" }) }).then((ok) => {
    hostNet = ok;
  });
  const net = () => {
    if (hostNet) return;
    netEl.textContent = navigator.onLine ? "\u{1F4F6}" : "\u{1F6AB}";
    netEl.title = navigator.onLine ? "Online. The OS works offline too, apart from the internet." : "Offline. Your OS still works; the internet doesn't.";
  };
  net();
  addEventListener("online", () => {
    net();
    toast("Back online.");
  });
  addEventListener("offline", () => {
    net();
    toast("You are offline. WOrS keeps running: the kernel is local.");
  });
  if (navigator.getBattery) {
    try {
      const b = await navigator.getBattery();
      const upd = () => {
        const pct = Math.round(b.level * 100);
        battEl.hidden = b.charging && pct === 100 && !HOST;
        battEl.textContent = `${b.charging ? "\u26A1" : "\u{1F50B}"}${pct}%`;
        battEl.title = `Battery ${pct}% (navigator.getBattery())`;
      };
      upd();
      b.addEventListener("levelchange", upd);
      b.addEventListener("chargingchange", upd);
    } catch {
    }
  }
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
function iconButton({ glyph, label, title, dataApp, open: open2, menu }) {
  const b = h(
    "button",
    { class: "wors-icon", type: "button", role: "listitem", "data-app": dataApp, title },
    h("span", { class: "wors-icon-glyph" }, glyph),
    h("span", { class: "wors-icon-label" }, label)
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
    glyph: a.icon || "\u{1F5D4}",
    label: a.name,
    dataApp: slug(a.name),
    title: `${a.name}${a.bundled ? " (bundles its own WOrS, " + (a.size || "2.4 GB") + ")" : ""}`,
    open: () => launchApp(a),
    menu: () => [
      { label: "Open", icon: "\u25B6\uFE0F", action: () => launchApp(a) },
      { label: a.bundled ? "Open with the shared kernel" : "Open", icon: "\u{1F9E0}", action: () => sdk_default.launch(a.path, { bundled: false }), hidden: !a.bundled },
      "-",
      { label: "Show .wapp file", icon: "\u{1F9FE}", action: () => sdk_default.run("notepad", { path: a.path }) },
      { label: a.system ? "Uninstall (system app)" : "Uninstall", icon: "\u{1F5D1}\uFE0F", disabled: !!a.system, action: () => uninstall2(a) }
    ]
  }));
  const fileIcons = deskFiles.map((e) => {
    const p = `${DESKTOP_DIR}/${e.name}`;
    const ext = (e.name.split(".").pop() || "").toLowerCase();
    return iconButton({
      glyph: e.type === "dir" ? FILE_ICONS.dir : FILE_ICONS[ext] || "\u{1F4C4}",
      label: e.name,
      dataApp: "file",
      title: e.type === "dir" ? e.name : `${e.name}
${sdk_default.fmtBytes(e.size)}`,
      open: () => sdk_default.open(p).catch((err) => toast(err.message, "wors-toast-error")),
      menu: () => [
        { label: "Open", icon: "\u25B6\uFE0F", action: () => sdk_default.open(p) },
        ...e.type === "file" ? sdk_default.handlersFor(p).map(([n, fn]) => ({ label: `Open with ${n}`, icon: "\u21AA\uFE0F", action: fn })) : [],
        ...e.type === "file" && sdk_default.IMAGE_EXT.test(p) ? [{ label: "Set as wallpaper", icon: "\u{1F5BC}\uFE0F", action: () => setWallpaper(p) }] : [],
        "-",
        { label: "Rename\u2026", icon: "\u270F\uFE0F", action: async () => {
          const n = await sdk_default.ask("New name:", e.name);
          if (n && n !== e.name) await fs.move(p, `${DESKTOP_DIR}/${n}`).catch((err) => toast(err.message, "wors-toast-error"));
        } },
        { label: "Move to Trash", icon: "\u{1F5D1}\uFE0F", action: () => sdk_default.trash(p).catch((err) => toast(err.message, "wors-toast-error")) }
      ]
    });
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
        if (confirm("Permanently delete everything in the Trash?")) {
          await sdk_default.emptyTrash();
          toast("Trash emptied with a series of DELETE requests.");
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
    toast("429 Too Many Requests: --max-processes reached. Edit /etc/kernel.css if you disagree.", "wors-toast-error");
    return;
  }
  sdk_default.launch(a.path, extra).catch((e) => toast(`${e.status || ""} ${e.message}`, "wors-toast-error"));
}
async function uninstall2(a) {
  if (a.system) return;
  if (!confirm(`Uninstall ${a.name}?`)) return;
  try {
    await fs.rm(a.path);
    if (a.entry && a.entry.startsWith("fs:/apps/")) await fs.rm("/apps/" + a.entry.slice(9).split("/")[0], { recursive: true }).catch(() => {
    });
    toast(`${a.name} uninstalled. ${a.bundled ? "2.4 GB freed. (Not really.)" : ""}`);
  } catch (e) {
    toast(e.message, "wors-toast-error");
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
  toast("Wallpaper set. It's a line in /etc/user.css.");
}
function closeCtx() {
  if (ctxEl) {
    ctxEl.remove();
    ctxEl = null;
  }
}
function contextMenu(x, y, items) {
  closeCtx();
  closeMenu();
  const m = h("div", { class: "wors-context", role: "menu" });
  for (const it of items) {
    if (it === "-") {
      m.append(h("div", { class: "wors-menu-sep" }));
      continue;
    }
    if (!it || it.hidden) continue;
    const b = h(
      "button",
      { class: "wors-menu-item", type: "button", role: "menuitem", disabled: !!it.disabled },
      h("span", { class: "wors-menu-icon" }, it.icon || ""),
      h("span", { class: "wors-menu-label" }, it.label)
    );
    b.addEventListener("click", () => {
      closeCtx();
      Promise.resolve(it.action()).catch((e) => toast(e.message, "wors-toast-error"));
    });
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 6) + "px";
  m.style.top = Math.min(y, innerHeight - r.height - 6) + "px";
  ctxEl = m;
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
    { label: "Show desktop", icon: "\u{1F5A5}\uFE0F", action: () => {
      for (const pid2 of wins.keys()) minimize(pid2);
    } },
    { label: "Close all windows", icon: "\u2716\uFE0F", action: () => {
      for (const pid2 of [...wins.keys()]) closeWin(pid2);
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
  if (menuEl) menuEl.hidden = true;
}
function toggleMenu() {
  if (!menuEl.hidden) return closeMenu();
  closeCtx();
  const item = (label, icon, fn, cls = "", sub = "") => {
    const b = h(
      "button",
      { class: `wors-menu-item ${cls}`, type: "button", role: "menuitem" },
      h("span", { class: "wors-menu-icon" }, icon),
      h("span", { class: "wors-menu-label" }, label, sub ? h("small", { class: "wors-menu-sub" }, sub) : null)
    );
    b.addEventListener("click", () => {
      closeMenu();
      Promise.resolve(fn()).catch((e) => toast(e.message, "wors-toast-error"));
    });
    return b;
  };
  const search2 = h("input", { class: "wors-menu-search", type: "search", placeholder: "Search apps, files, the web\u2026", "aria-label": "Search", spellcheck: "false" });
  const results = h("div", { class: "wors-menu-apps" });
  const footer = h(
    "div",
    { class: "wors-menu-footer" },
    item("Run\u2026", "\u25B6\uFE0F", async () => {
      const t = await sdk_default.ask("Open a path, an app name, or a URL:", "/home/user");
      if (!t) return;
      const a = apps.find((x) => x.name.toLowerCase() === t.toLowerCase());
      if (a) return launchApp(a);
      return sdk_default.open(t);
    }),
    item("About WOrS", "\u2139\uFE0F", () => sdk_default.run("browser", { url: base + "os/home.html" })),
    item("Kernel panic", "\u{1FAD6}", () => req("POST", "sys/panic", { body: { reason: 'User clicked "Kernel panic" in the start menu. On purpose.' } })),
    h("div", { class: "wors-menu-sep" }),
    h(
      "div",
      { class: "wors-menu-power" },
      item("Sign out", "\u{1F6AA}", () => {
        localStorage.removeItem(TOKEN_KEY);
        reboot();
      }),
      item("Reboot", "\u{1F504}", reboot),
      item("Shut down", "\u23FB", shutdown, "wors-menu-danger")
    )
  );
  const renderApps = () => results.replaceChildren(...apps.map((a) => item(a.name, a.icon || "\u{1F5D4}", () => launchApp(a))));
  const doSearch = debounce(async () => {
    const q = search2.value.trim().toLowerCase();
    if (!q) return renderApps();
    const hits = [];
    for (const a of apps) if (a.name.toLowerCase().includes(q)) hits.push(item(a.name, a.icon || "\u{1F5D4}", () => launchApp(a), "", "App"));
    const idx = await getFileIndex();
    for (const f of idx.filter((x) => x.path.split("/").pop().toLowerCase().includes(q)).slice(0, 8)) {
      hits.push(item(f.path.split("/").pop(), f.type === "dir" ? "\u{1F4C1}" : "\u{1F4C4}", () => sdk_default.open(f.path), "", f.path));
    }
    hits.push(item(`Search the web for "${search2.value.trim()}"`, "\u{1F50E}", () => sdk_default.run("browser", { url: search2.value.trim() })));
    hits.push(item(`Run "${search2.value.trim()}" in Terminal`, "\u{1F5A5}\uFE0F", () => sdk_default.run("terminal", { run: search2.value.trim() })));
    if (search2.value.trim().toLowerCase() === q) results.replaceChildren(...hits);
  }, 120);
  search2.addEventListener("input", doSearch);
  search2.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = results.querySelector(".wors-menu-item");
      if (first) first.click();
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const first = results.querySelector(".wors-menu-item");
      if (first) first.focus();
    }
  });
  menuEl.replaceChildren(
    h("div", { class: "wors-menu-header" }, h("span", { class: "wors-menu-user" }, "\u{1F464} user"), h("span", { class: "wors-menu-version" }, `WOrS ${VERSION}${HOST ? ` \xB7 ${hostLabel()}` : ""}`)),
    search2,
    results,
    h("div", { class: "wors-menu-sep" }),
    footer
  );
  renderApps();
  menuEl.hidden = false;
  search2.focus();
  getFileIndex().catch(() => {
  });
}
function reboot() {
  shuttingDown = true;
  if (HOST) {
    hostPower("reboot");
    return;
  }
  sessionStorage.setItem("wors-fastboot", "1");
  location.reload();
}
async function hostPower(action) {
  try {
    await fetch(base + `_host/${action}`, { method: "POST", headers: { "X-WOrS-Host": "1" } });
  } catch {
  }
}
async function shutdown() {
  shuttingDown = true;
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
  document.body.classList.toggle("wors-phone", on2);
  if (on2) {
    statusLeftEl.append(clockEl);
    statusRightEl.append(netEl, battEl);
    const pid2 = focusedPid();
    phoneStack = pid2 ? [pid2] : [];
    if (pid2) restore(pid2);
  } else {
    trayEl.append(netEl, battEl, kernelTrayEl, clockEl);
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
  const status = h("div", { class: "wors-statusbar", role: "status" }, statusLeftEl, statusTitleEl, statusRightEl);
  const nav = (cls, label, fn) => {
    const b = h("button", { class: `wors-nav-btn ${cls}`, type: "button", "aria-label": label, title: label }, h("span", { class: "wors-nav-glyph", "aria-hidden": "true" }));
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
  for (const [, o] of wins) {
    o.el.classList.remove("wors-focused");
    o.task.classList.remove("wors-task-active");
  }
  phoneStack = [];
  phoneState();
}
function phoneBack() {
  if (ctxEl) return closeCtx();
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
  clear.addEventListener("click", () => {
    for (const pid2 of [...wins.keys()]) closeWin(pid2);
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
    case "cycle": {
      const order = [...wins.values()].filter((w) => !w.minimized).sort((a, b) => (+a.el.style.zIndex || 0) - (+b.el.style.zIndex || 0));
      if (order.length) {
        const w = order[0];
        restore(w.proc.pid);
        focusWin(w.proc.pid);
        try {
          w.frame.focus();
        } catch {
        }
      }
      return true;
    }
    default:
      return false;
  }
}
function frameSrc(p) {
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
    toast("429 Too Many Requests: --max-processes reached.", "wors-toast-error");
    return;
  }
  const bundled = p.bundled && kernelVar("--wapp-mode", "bundled") !== "shared";
  const titleText = h("span", { class: "wors-title-text" }, p.title || p.name);
  const titleMeta = bundled ? h("span", { class: "wors-title-meta" }, ` (bundled WOrS ${VERSION}, 2.4 GB)`) : null;
  const btn = (cls, label, sym, fn) => {
    const b = h("button", { class: `wors-win-btn ${cls}`, type: "button", "aria-label": label, title: label }, sym);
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
    h("span", { class: "wors-title-icon" }, p.icon || "\u{1F5D4}"),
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
    h("span", { class: "wors-task-icon" }, p.icon || "\u{1F5D4}"),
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
  w.minimized = true;
  w.el.classList.add("wors-minimized");
  w.el.classList.remove("wors-focused");
  w.task.classList.remove("wors-task-active");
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
function closeWin(pid2) {
  proc.kill(pid2).catch(() => removeWindow(pid2));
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
  phoneStack = phoneStack.filter((x) => x !== pid2);
  if (phone) {
    if (wasFront) phoneBackTo();
    if (recentsEl && !recentsEl.hidden) renderRecents();
    phoneState();
  }
  saveSession();
}
function snapRect(zone) {
  const { w, h: H } = deskSize();
  if (zone === "left") return { left: 0, top: 0, width: Math.floor(w / 2), height: H };
  if (zone === "right") return { left: Math.ceil(w / 2), top: 0, width: Math.floor(w / 2), height: H };
  return { left: 0, top: 0, width: w, height: H };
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
  const r = snapRect(zone);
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
      const { w: DW } = deskSize();
      zone = ev.clientX <= 6 ? "left" : ev.clientX >= DW - 6 ? "right" : ev.clientY <= 4 ? "top" : null;
      if (zone && kernelVar("--window-snapping", "on") !== "off") {
        const r = snapRect(zone);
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
  toast(`Restored ${s.windows.length} window${s.windows.length > 1 ? "s" : ""} from ${SESSION_FILE}.`);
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
      if (paths.some((p) => p === "/apps" || /^\/apps\/[^/]+\.wapp$/.test(p) || p === "/")) refreshApps();
      if (paths.some((p) => p === DESKTOP_DIR || p.startsWith(DESKTOP_DIR + "/") || DESKTOP_DIR.startsWith(p + "/"))) refreshDesktopFiles();
      if (paths.includes("/etc/user.css")) loadCss("wors-user-css", "/etc/user.css");
      if (paths.includes("/etc/kernel.css")) loadCss("wors-kernel-css", "/etc/kernel.css").then(applyPhoneMode);
      if (paths.some((p) => p.startsWith("/home/user"))) fileIndex = null;
      break;
    }
    case "notify":
      toast(msg.body, "", `${msg.icon || "\u{1F514}"} ${msg.title}`);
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
      toast(`${w.proc.name} (pid ${pid2}) ${hidden ? "suspended" : "resumed"} by a CSS selector`);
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
    clockEl.textContent = phone ? phoneTime(now) : now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    clockEl.title = `GET /sys/time -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`;
    if (phone && homeClockEl) {
      if (homeClockEl.textContent !== clockEl.textContent) homeClockEl.textContent = clockEl.textContent;
      const d = phoneDate(now);
      if (homeDateEl.textContent !== d) homeDateEl.textContent = d;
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
window.wors = { wins, apps: () => apps, openWindow, focusWin, panic, toast, shutdown, reboot, hotkey, snapTo, contextMenu, phone: () => phone, home: () => phoneHome(), recents: () => openRecents() };
if (typeof __publish === "function") __publish(window.wors);
boot().catch((e) => {
  if (e && e.message === "halt") return;
  console.error(e);
  line(`Boot failed: ${e && e.message ? e.message : e}`, "wors-boot-error");
});

})().catch(error => console.error('WOrS application failed', error));
