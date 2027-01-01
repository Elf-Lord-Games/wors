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
  const files2 = [];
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
  const wanted2 = { ...pkg.dependencies || {}, ...dev ? pkg.devDependencies || {} : {} };
  const packages = [];
  for (const [name, range] of Object.entries(wanted2)) {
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
var npm = { install, installProject, uninstall: uninstall2, ls, search, discover, files, appEntryIn, KNOWN_APPS, APP_DIRS, url, importMap, parseSpec, satisfies, compare, pickVersion, untgz, sha512, registry, ROOT, WORLD };

// os/appid.js
var label = (s, max = 63) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
function hash(s) {
  let h = 0xcbf29ce484222325n;
  for (const c of new TextEncoder().encode(s)) h = BigInt.asUintN(64, (h ^ BigInt(c)) * 0x100000001b3n);
  return h.toString(36);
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
var themePath = (slug3) => `${THEMES_DIR}/${slug3}.css`;
var activeRe = /\/\* wors:active-theme \*\/\n?@import url\("themes\/([a-z0-9-]+)\.css"\);\n?\/\* \/wors:active-theme \*\/\n?/;
function activeTheme(userCss) {
  const m = String(userCss || "").match(activeRe);
  return m ? m[1] : "";
}
function setActiveTheme(userCss, slug3) {
  const t = String(userCss || "").replace(activeRe, "");
  return slug3 ? `/* wors:active-theme */
@import url("themes/${themeSlug(slug3)}.css");
/* /wors:active-theme */
${t}` : t;
}
function themeMeta(css, slug3 = "") {
  const m = String(css || "").match(/^\s*\/\* wors-theme (\{.*?\}) \*\//);
  let meta = {};
  if (m) {
    try {
      meta = JSON.parse(m[1]);
    } catch {
      meta = {};
    }
  }
  return { ...meta, name: String(meta.name || slug3 || "Untitled") };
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
function norm(p, cwd2 = "/") {
  const parts = [];
  const full = (p || "").startsWith("/") ? p : cwd2 + "/" + (p || "");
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
      const slug3 = e.name.slice(0, -4);
      out.push({ slug: slug3, path: themePath(slug3), ...themeMeta(await fs.read(themePath(slug3)).catch(() => ""), slug3) });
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
    let slug3 = base2;
    for (let i = 2; await fs.exists(themePath(slug3)); i++) slug3 = `${base2}-${i}`;
    return slug3;
  },
  /**
   * Make `slug` the active theme ('' for none). The first switch moves what
   * user.css had before themes (a preset, your own rules, the mode) into a
   * theme called "My look", so nothing is lost. Returns the previous user.css,
   * for Undo.
   */
  async switch(slug3) {
    const before = await fs.read("/etc/user.css").catch(() => "");
    if (slug3 && !await fs.exists(themePath(slug3))) throw new SysError({ status: 404, statusText: "Not Found" }, `no theme ${themePath(slug3)}`);
    let css = before;
    if (!activeTheme(before)) {
      const legacy = splitLegacy(before);
      if (legacy.css || legacy.mode !== "dark" || legacy.accent) {
        const mine = await themes.freeSlug("My look");
        await fs.write(themePath(mine), makeTheme("My look", legacy.css, legacy), { parents: true });
      }
      css = legacy.user;
    }
    const next = setActiveTheme(css, slug3);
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
  const slug3 = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const names = files2.map((f) => f.name.replace(/^\/+/, ""));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  let strip = "";
  if (tops.size === 1 && names.every((n) => n.includes("/"))) strip = [...tops][0] + "/";
  const rel = files2.map((f, i) => ({ path: names[i].slice(strip.length), blob: f.blob }));
  const index = rel.find((f) => f.path.toLowerCase() === "index.html") || rel.find((f) => /(^|\/)index\.html$/i.test(f.path));
  if (!index) throw new Error("no index.html found: a web app needs one");
  const root = `/apps/${slug3}`;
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
  await fs.write(`/apps/${slug3}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug3}.wapp`;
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
  const slug3 = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const wapp = { name: appName, icon, entry: url2, bundled, size: bundled ? "2.4 GB" : "0 B (it lives on someone else's computer)", installed: (/* @__PURE__ */ new Date()).toISOString() };
  await fs.write(`/apps/${slug3}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug3}.wapp`;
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
    const input2 = dialog.querySelector(".wors-ask-input");
    input2.value = value;
    dialog.querySelector(".wors-ask-cancel").addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      const ok = dialog.returnValue === "ok";
      dialog.remove();
      resolve(ok ? input2.value : null);
    });
    document.body.append(dialog);
    dialog.showModal();
    input2.select();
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
    let input2 = null;
    if (mode === "save") {
      input2 = Object.assign(document.createElement("input"), { className: "wors-pick-name", value: name, spellcheck: false });
      input2.setAttribute("aria-label", "File name");
      list.after(input2);
    }
    let dir = norm(start);
    let chosen = null;
    const refresh = () => {
      ok.disabled = mode === "open" ? !chosen : mode === "save" ? !input2.value.trim() || input2.value.includes("/") : false;
    };
    if (input2) input2.addEventListener("input", refresh);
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
            if (input2) input2.value = e.name;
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
      if (mode === "save") return resolve((dir === "/" ? "" : dir) + "/" + input2.value.trim());
      resolve(chosen);
    });
    document.body.append(dialog);
    dialog.showModal();
    show(dir);
  });
}
function toast(message, { title = "", error: error2 = false, actions = [] } = {}) {
  try {
    const wm = window.top.wors;
    if (wm && wm.toast) return wm.toast(message, error2 ? "wors-toast-error" : "", title, { actions });
  } catch {
  }
  if (window.__worsApp) {
    return window.__worsApp.then((port) => port ? port.postMessage({ wors: "toast", message, error: error2, title }) : notify(title || "WOrS", message));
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

// os/gh.js
var API = "https://api.github.com";
var RAW = "https://raw.githubusercontent.com";
var TOKEN_FILE = "/home/user/.config/gh/token";
var META = ".git/wors.json";
var DEFAULT_REPO = "Elf-Lord-Games/wors";
var DEFAULT_DIR = "/home/user/src/wors";
var GhError = class extends Error {
  constructor(status2, statusText2, message) {
    super(message);
    this.status = status2;
    this.statusText = statusText2;
  }
};
async function token() {
  try {
    return (await fs.read(TOKEN_FILE)).trim() || null;
  } catch {
    return null;
  }
}
async function setToken(t) {
  await fs.write(TOKEN_FILE, t.trim() + "\n", { parents: true, secret: true });
}
async function clearToken() {
  await fs.rm(TOKEN_FILE).catch(() => {
  });
}
async function api(method, path, body, { tok } = {}) {
  const t = tok === void 0 ? await token() : tok;
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (t) headers.Authorization = `Bearer ${t}`;
  const r = await req(method, API + path, { body, headers });
  if (r.status === 0) throw new GhError(0, "Network Error", "could not reach api.github.com (offline, or blocked by something)");
  let data = null;
  const text = await r.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!r.ok) {
    let msg = data && data.message || r.statusText;
    if (data && Array.isArray(data.errors)) msg += ": " + data.errors.map((e) => e.message || e.code || JSON.stringify(e)).join("; ");
    if ((r.status === 403 || r.status === 429) && r.headers.get("x-ratelimit-remaining") === "0") {
      msg = `GitHub rate limit reached${t ? "" : " (60 requests an hour without a token; `gh auth login` makes it 5,000)"}.`;
    }
    if (r.status === 401) msg += t ? " (the token in " + TOKEN_FILE + " was refused; run `gh auth login` again)" : " (run `gh auth login` first)";
    throw new GhError(r.status, r.statusText, msg);
  }
  return { data, headers: r.headers };
}
var get2 = async (path) => (await api("GET", path)).data;
var post = async (path, body) => (await api("POST", path, body)).data;
function parseRepo(s) {
  const m = String(s || DEFAULT_REPO).trim().replace(/\.git$/, "").match(/(?:github\.com[/:])?([\w.-]+)\/([\w.-]+)\/?$/);
  if (!m) throw new GhError(400, "Bad Request", `'${s}' is not owner/repo`);
  return `${m[1]}/${m[2]}`;
}
var hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function blobSha(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  return subtle ? hex(await subtle.digest("SHA-1", all)) : sha1(all);
}
function sha1(bytes) {
  const n = bytes.length;
  const words = new Uint32Array(((n + 8 >> 6) + 1) * 16);
  for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << 24 - i % 4 * 8;
  words[n >> 2] |= 128 << 24 - n % 4 * 8;
  words[words.length - 1] = n * 8 >>> 0;
  words[words.length - 2] = Math.floor(n / 536870912);
  let h0 = 1732584193, h1 = 4023233417, h2 = 2562383102, h3 = 271733878, h4 = 3285377520;
  const w = new Uint32Array(80);
  const rol = (x, c) => x << c | x >>> 32 - c;
  for (let o = 0; o < words.length; o += 16) {
    for (let t = 0; t < 16; t++) w[t] = words[o + t];
    for (let t = 16; t < 80; t++) w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? b & c | ~b & d : t < 40 ? b ^ c ^ d : t < 60 ? b & c | b & d | c & d : b ^ c ^ d;
      const k = t < 20 ? 1518500249 : t < 40 ? 1859775393 : t < 60 ? 2400959708 : 3395469782;
      const tmp = rol(a, 5) + f + e + k + w[t] >>> 0;
      e = d;
      d = c;
      c = rol(b, 30) >>> 0;
      b = a;
      a = tmp;
    }
    h0 = h0 + a >>> 0;
    h1 = h1 + b >>> 0;
    h2 = h2 + c >>> 0;
    h3 = h3 + d >>> 0;
    h4 = h4 + e >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((x) => x.toString(16).padStart(8, "0")).join("");
}
function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}
function fromBase64(b64) {
  const s = atob(b64.replace(/\s/g, ""));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      await fn(items[k], k);
    }
  });
  await Promise.all(workers);
}
var rawUrl = (repo, sha, path) => `${RAW}/${repo}/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`;
async function fetchBlob(repo, commit, path, sha, tok) {
  if (tok) {
    const b = await get2(`/repos/${repo}/git/blobs/${sha}`);
    return new Blob([fromBase64(b.content)]);
  }
  const r = await req("GET", rawUrl(repo, commit, path));
  if (!r.ok) throw new GhError(r.status || 502, r.statusText || "Bad Gateway", `could not download ${path}`);
  return r.blob;
}
async function resolveRef(repo, ref) {
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref;
  for (const kind of ["heads", "tags"]) {
    try {
      const r = await get2(`/repos/${repo}/git/ref/${kind}/${ref.split("/").map(encodeURIComponent).join("/")}`);
      if (r.object.type === "commit") return r.object.sha;
      if (r.object.type === "tag") return (await get2(`/repos/${repo}/git/tags/${r.object.sha}`)).object.sha;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  throw new GhError(404, "Not Found", `no branch or tag '${ref}' in ${repo}`);
}
async function clone(repoArg, dir = DEFAULT_DIR, { ref, onProgress = () => {
} } = {}) {
  const repo = parseRepo(repoArg);
  dir = norm(dir);
  const existing = await fs.stat(dir);
  if (existing) {
    const list = existing.type === "dir" ? await fs.list(dir) : [1];
    if (list.length) throw new GhError(409, "Conflict", `${dir} already exists and is not empty`);
  }
  const info = await get2(`/repos/${repo}`);
  const base2 = ref || info.default_branch;
  const commit = await resolveRef(repo, base2);
  const c = await get2(`/repos/${repo}/git/commits/${commit}`);
  const tree = await get2(`/repos/${repo}/git/trees/${c.tree.sha}?recursive=1`);
  if (tree.truncated) throw new GhError(507, "Insufficient Storage", `${repo} is too big for GitHub to list in one request`);
  const files2 = tree.tree.filter((e) => e.type === "blob" && e.mode !== "120000");
  onProgress(`${repo}@${base2} (${commit.slice(0, 7)}): ${files2.length} files`);
  const tok = await token();
  let done = 0;
  await pool(files2, 8, async (f) => {
    const blob = await fetchBlob(repo, commit, f.path, f.sha, tok);
    await fs.write(`${dir}/${f.path}`, blob, { parents: true });
    done++;
    if (done % 10 === 0 || done === files2.length) onProgress(`  ${done}/${files2.length} files`);
  });
  const meta = {
    note: "Not a git repository. This is how gh (the WOrS one) remembers where this folder came from.",
    repo,
    base: base2,
    commit,
    tree: c.tree.sha,
    pushRepo: null,
    branch: null,
    pr: null,
    files: Object.fromEntries(files2.map((f) => [f.path, { sha: f.sha, mode: f.mode }]))
  };
  await writeMeta(dir, meta);
  return { repo, base: base2, commit, files: files2.length, dir };
}
async function findRoot(from) {
  let d = norm(from);
  for (; ; ) {
    if (await fs.exists(`${d}/${META}`)) return d;
    if (d === "/") return null;
    d = d.slice(0, d.lastIndexOf("/")) || "/";
  }
}
async function needRoot(from) {
  const root = await findRoot(from);
  if (!root) throw new GhError(404, "Not Found", `not inside a clone (no ${META} here or above). Try \`gh repo clone\`.`);
  return root;
}
async function readMeta(root) {
  return fs.readJson(`${root}/${META}`);
}
async function writeMeta(root, meta) {
  await fs.write(`${root}/${META}`, JSON.stringify(meta, null, 2), { parents: true });
}
function gitignore(text) {
  const rules = String(text || "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("!")).map((l) => {
    const dir = l.endsWith("/"), anchored = l.startsWith("/") || l.slice(0, -1).includes("/");
    const body = l.replace(/^\//, "").replace(/\/$/, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\0").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\0/g, ".*");
    return new RegExp(`${anchored ? "^" : "(^|/)"}${body}${dir ? "/" : "(/|$)"}`);
  });
  return (path) => rules.some((r) => r.test(path));
}
async function status(from) {
  const root = await needRoot(from);
  const meta = await readMeta(root);
  const ignored = gitignore(await fs.read(`${root}/.gitignore`).catch(() => ""));
  const trackedDirs = new Set(Object.keys(meta.files).flatMap((f) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const local = [];
  const visit = async (dir) => {
    const entries = await fs.list(dir ? `${root}/${dir}` : root).catch(() => []);
    await Promise.all(entries.map(async (e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (path === ".git") return;
      if (e.type === "dir") {
        if (trackedDirs.has(path) || !ignored(path + "/")) await visit(path);
      } else if (meta.files[path] || !ignored(path)) local.push({ path: `${root}/${path}` });
    }));
  };
  await visit("");
  const seen = /* @__PURE__ */ new Set();
  const changes = [];
  await pool(local, 8, async (f) => {
    const path = f.path.slice(root.length + 1);
    seen.add(path);
    const known = meta.files[path];
    const sha = await blobSha(await fs.readBlob(f.path));
    if (!known) changes.push({ path, status: "A", sha });
    else if (known.sha !== sha) changes.push({ path, status: "M", sha });
  });
  for (const path of Object.keys(meta.files)) if (!seen.has(path)) changes.push({ path, status: "D" });
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return { root, meta, changes };
}
function unifiedDiff(a, b, name) {
  const lines = (s) => s === "" ? [] : s.replace(/\n$/, "").split("\n");
  const A = lines(a);
  const B = lines(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a2 = A.slice(pre, A.length - suf);
  const b2 = B.slice(pre, B.length - suf);
  if ((a2.length + 1) * (b2.length + 1) > 4e6) return `--- a/${name}
+++ b/${name}
(too many changes to diff in a browser tab, which is saying something)`;
  const W = b2.length + 1;
  const L = new Uint32Array((a2.length + 1) * W);
  for (let i = a2.length - 1; i >= 0; i--) {
    for (let j = b2.length - 1; j >= 0; j--) {
      L[i * W + j] = a2[i] === b2[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
  }
  const ops = A.slice(0, pre).map((l) => [" ", l]);
  for (let i = 0, j = 0; i < a2.length || j < b2.length; ) {
    if (i < a2.length && j < b2.length && a2[i] === b2[j]) {
      ops.push([" ", a2[i]]);
      i++;
      j++;
    } else if (i < a2.length && (j === b2.length || L[(i + 1) * W + j] >= L[i * W + j + 1])) {
      ops.push(["-", a2[i]]);
      i++;
    } else {
      ops.push(["+", b2[j]]);
      j++;
    }
  }
  for (const l of A.slice(A.length - suf)) ops.push([" ", l]);
  const out = [`--- a/${name}`, `+++ b/${name}`];
  const CTX = 3;
  const aAt = [];
  const bAt = [];
  for (let k2 = 0, an = 1, bn = 1; k2 < ops.length; k2++) {
    aAt.push(an);
    bAt.push(bn);
    if (ops[k2][0] !== "+") an++;
    if (ops[k2][0] !== "-") bn++;
  }
  let k = 0;
  while (k < ops.length) {
    if (ops[k][0] === " ") {
      k++;
      continue;
    }
    const start = Math.max(0, k - CTX);
    let end = k;
    let t = k;
    while (t < ops.length) {
      if (ops[t][0] !== " ") {
        end = ++t;
        continue;
      }
      let run2 = 0;
      while (t + run2 < ops.length && ops[t + run2][0] === " ") run2++;
      if (t + run2 >= ops.length || run2 > CTX * 2) break;
      t += run2;
    }
    const stop = Math.min(ops.length, end + CTX);
    const hunk = ops.slice(start, stop);
    const aLen = hunk.filter((o) => o[0] !== "+").length;
    const bLen = hunk.filter((o) => o[0] !== "-").length;
    out.push(`@@ -${aLen ? aAt[start] : aAt[start] - 1},${aLen} +${bLen ? bAt[start] : bAt[start] - 1},${bLen} @@`);
    for (const [op, l] of hunk) out.push(op + l);
    k = stop;
  }
  return out.join("\n");
}
async function diff(from, paths = []) {
  const { root, meta, changes } = await status(from);
  const want = paths.map((p) => norm(p, from).slice(root.length + 1));
  const tok = await token();
  const src = meta.pushRepo || meta.repo;
  const out = [];
  for (const c of changes) {
    if (want.length && !want.some((w) => c.path === w || c.path.startsWith(w + "/"))) continue;
    const before = c.status === "A" ? "" : await (await fetchBlob(src, meta.commit, c.path, meta.files[c.path].sha, tok)).text();
    const after = c.status === "D" ? "" : await fs.read(`${root}/${c.path}`);
    if (before.includes("\0") || after.includes("\0")) {
      out.push(`Binary file ${c.path} ${c.status === "A" ? "added" : c.status === "D" ? "deleted" : "changed"}`);
      continue;
    }
    out.push(`diff --wors a/${c.path} b/${c.path}`, unifiedDiff(before, after, c.path));
  }
  return out.join("\n");
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "change";
async function pullRequest(from, { title, body = "", branch, draft = false, onProgress = () => {
} } = {}) {
  const tok = await token();
  if (!tok) throw new GhError(401, "Unauthorized", "no GitHub token. Run `gh auth login` first.");
  const { root, meta, changes } = await status(from);
  if (!title && !meta.pr) throw new GhError(400, "Bad Request", 'a pull request needs a title: gh pr create -t "what it does"');
  if (!changes.length) {
    if (meta.pr) return { pr: meta.pr, pushed: 0, branch: meta.branch };
    throw new GhError(304, "Not Modified", "nothing to commit: every file matches " + meta.commit.slice(0, 7));
  }
  const me = await get2("/user");
  let pushRepo = meta.pushRepo;
  if (!pushRepo) {
    const info = await get2(`/repos/${meta.repo}`);
    if (info.permissions && info.permissions.push) pushRepo = meta.repo;
    else {
      onProgress(`You can't push to ${meta.repo}, so forking it to ${me.login}/...`);
      const f = await post(`/repos/${meta.repo}/forks`, { default_branch_only: true });
      pushRepo = f.full_name;
      for (let i = 0; ; i++) {
        try {
          await get2(`/repos/${pushRepo}/git/commits/${meta.commit}`);
          break;
        } catch (e) {
          if (i > 30) throw new GhError(504, "Gateway Timeout", `GitHub is still making the fork ${pushRepo}. Try again in a minute.`);
          await sleep(2e3);
        }
      }
    }
  }
  const br = meta.branch || branch || `wors/${slug(title)}`;
  const message = (title || `Update ${meta.pr ? "#" + meta.pr.number : ""}`.trim()) + (body ? `

${body}` : "");
  onProgress(`Uploading ${changes.filter((c) => c.status !== "D").length} blob(s) to ${pushRepo}`);
  const entries = [];
  await pool(changes, 4, async (c) => {
    const mode = meta.files[c.path] && meta.files[c.path].mode || "100644";
    if (c.status === "D") {
      entries.push({ path: c.path, mode, type: "blob", sha: null });
      return;
    }
    const bytes = new Uint8Array(await (await fs.readBlob(`${root}/${c.path}`)).arrayBuffer());
    const b = await post(`/repos/${pushRepo}/git/blobs`, { content: toBase64(bytes), encoding: "base64" });
    entries.push({ path: c.path, mode, type: "blob", sha: b.sha });
  });
  const tree = await post(`/repos/${pushRepo}/git/trees`, { base_tree: meta.tree, tree: entries });
  const commit = await post(`/repos/${pushRepo}/git/commits`, { message, tree: tree.sha, parents: [meta.commit] });
  onProgress(`Committed ${commit.sha.slice(0, 7)} (${changes.length} file${changes.length === 1 ? "" : "s"})`);
  if (meta.branch) {
    await api("PATCH", `/repos/${pushRepo}/git/refs/heads/${br}`, { sha: commit.sha, force: false });
  } else {
    try {
      await post(`/repos/${pushRepo}/git/refs`, { ref: `refs/heads/${br}`, sha: commit.sha });
    } catch (e) {
      if (e.status === 422) throw new GhError(409, "Conflict", `branch '${br}' already exists on ${pushRepo}. Pick another with --branch.`);
      throw e;
    }
  }
  onProgress(`Pushed ${pushRepo}:${br}`);
  meta.commit = commit.sha;
  meta.tree = tree.sha;
  meta.pushRepo = pushRepo;
  meta.branch = br;
  for (const c of changes) {
    if (c.status === "D") delete meta.files[c.path];
    else meta.files[c.path] = { sha: c.sha, mode: meta.files[c.path] && meta.files[c.path].mode || "100644" };
  }
  await writeMeta(root, meta);
  if (!meta.pr) {
    const owner = pushRepo.split("/")[0];
    const built = (c) => c.path.startsWith("runtime/dist/") || c.path === "sw.js";
    const source = meta.files["scripts/build.mjs"] && changes.some((c) => /\.(js|mjs|html)$/.test(c.path) && !built(c));
    const footer = "_Sent from WOrS, by WOrS._" + (!source ? "" : changes.some(built) ? " Bundles rebuilt in WOrS with `npm run build` (esbuild-wasm)." : " It changes source that gets bundled, and the bundles weren't rebuilt: run `npm run build` (in WOrS or out) and commit the result before merging.");
    const pr = await post(`/repos/${meta.repo}/pulls`, {
      title,
      body: body + (body ? "\n\n" : "") + footer,
      head: pushRepo === meta.repo ? br : `${owner}:${br}`,
      base: meta.base,
      draft
    });
    meta.pr = { number: pr.number, url: pr.html_url };
    await writeMeta(root, meta);
    return { pr: meta.pr, pushed: changes.length, branch: br, commit: commit.sha, created: true };
  }
  return { pr: meta.pr, pushed: changes.length, branch: br, commit: commit.sha, created: false };
}

// vendor/gbajs/arm.js
function ARMCoreArm(cpu) {
  this.cpu = cpu;
  this.addressingMode23Immediate = [
    // 000x0
    function(rn, offset, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn];
        if (!condOp || condOp()) {
          gprs[rn] -= offset;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    // 000xW
    null,
    null,
    null,
    // 00Ux0
    function(rn, offset, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn];
        if (!condOp || condOp()) {
          gprs[rn] += offset;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    // 00UxW
    null,
    null,
    null,
    // 0P0x0
    function(rn, offset, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        return gprs[rn] - offset;
      };
      address.writesPC = false;
      return address;
    },
    // 0P0xW
    function(rn, offset, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn] - offset;
        if (!condOp || condOp()) {
          gprs[rn] = addr;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    null,
    null,
    // 0PUx0
    function(rn, offset, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        return gprs[rn] + offset;
      };
      address.writesPC = false;
      return address;
    },
    // 0PUxW
    function(rn, offset, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn] + offset;
        if (!condOp || condOp()) {
          gprs[rn] = addr;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    null,
    null
  ];
  this.addressingMode23Register = [
    // I00x0
    function(rn, rm, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn];
        if (!condOp || condOp()) {
          gprs[rn] -= gprs[rm];
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    // I00xW
    null,
    null,
    null,
    // I0Ux0
    function(rn, rm, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn];
        if (!condOp || condOp()) {
          gprs[rn] += gprs[rm];
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    // I0UxW
    null,
    null,
    null,
    // IP0x0
    function(rn, rm, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        return gprs[rn] - gprs[rm];
      };
      address.writesPC = false;
      return address;
    },
    // IP0xW
    function(rn, rm, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn] - gprs[rm];
        if (!condOp || condOp()) {
          gprs[rn] = addr;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    null,
    null,
    // IPUx0
    function(rn, rm, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn] + gprs[rm];
        return addr;
      };
      address.writesPC = false;
      return address;
    },
    // IPUxW
    function(rn, rm, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn] + gprs[rm];
        if (!condOp || condOp()) {
          gprs[rn] = addr;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    null,
    null
  ];
  this.addressingMode2RegisterShifted = [
    // I00x0
    function(rn, shiftOp, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn];
        if (!condOp || condOp()) {
          shiftOp();
          gprs[rn] -= cpu.shifterOperand;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    // I00xW
    null,
    null,
    null,
    // I0Ux0
    function(rn, shiftOp, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        var addr = gprs[rn];
        if (!condOp || condOp()) {
          shiftOp();
          gprs[rn] += cpu.shifterOperand;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    // I0UxW
    null,
    null,
    null,
    // IP0x0
    function(rn, shiftOp, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        shiftOp();
        return gprs[rn] - cpu.shifterOperand;
      };
      address.writesPC = false;
      return address;
    },
    // IP0xW
    function(rn, shiftOp, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        shiftOp();
        var addr = gprs[rn] - cpu.shifterOperand;
        if (!condOp || condOp()) {
          gprs[rn] = addr;
        }
        return addr;
      };
      address.writesPC = rn == cpu.PC;
      return address;
    },
    null,
    null,
    // IPUx0
    function(rn, shiftOp, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        shiftOp();
        return gprs[rn] + cpu.shifterOperand;
      };
      address.writesPC = false;
      return address;
    },
    // IPUxW
    function(rn, shiftOp, condOp) {
      var gprs = cpu.gprs;
      var address = function() {
        shiftOp();
        var addr = gprs[rn] + cpu.shifterOperand;
        if (!condOp || condOp()) {
          gprs[rn] = addr;
        }
        return addr;
      };
      address.writePC = rn == cpu.PC;
      return address;
    },
    null,
    null
  ];
}
ARMCoreArm.prototype.constructAddressingMode1ASR = function(rs, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    ++cpu.cycles;
    var shift = gprs[rs];
    if (rs == cpu.PC) {
      shift += 4;
    }
    shift &= 255;
    var shiftVal = gprs[rm];
    if (rm == cpu.PC) {
      shiftVal += 4;
    }
    if (shift == 0) {
      cpu.shifterOperand = shiftVal;
      cpu.shifterCarryOut = cpu.cpsrC;
    } else if (shift < 32) {
      cpu.shifterOperand = shiftVal >> shift;
      cpu.shifterCarryOut = shiftVal & 1 << shift - 1;
    } else if (gprs[rm] >> 31) {
      cpu.shifterOperand = 4294967295;
      cpu.shifterCarryOut = 2147483648;
    } else {
      cpu.shifterOperand = 0;
      cpu.shifterCarryOut = 0;
    }
  };
};
ARMCoreArm.prototype.constructAddressingMode1Immediate = function(immediate) {
  var cpu = this.cpu;
  return function() {
    cpu.shifterOperand = immediate;
    cpu.shifterCarryOut = cpu.cpsrC;
  };
};
ARMCoreArm.prototype.constructAddressingMode1ImmediateRotate = function(immediate, rotate) {
  var cpu = this.cpu;
  return function() {
    cpu.shifterOperand = immediate >>> rotate | immediate << 32 - rotate;
    cpu.shifterCarryOut = cpu.shifterOperand >> 31;
  };
};
ARMCoreArm.prototype.constructAddressingMode1LSL = function(rs, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    ++cpu.cycles;
    var shift = gprs[rs];
    if (rs == cpu.PC) {
      shift += 4;
    }
    shift &= 255;
    var shiftVal = gprs[rm];
    if (rm == cpu.PC) {
      shiftVal += 4;
    }
    if (shift == 0) {
      cpu.shifterOperand = shiftVal;
      cpu.shifterCarryOut = cpu.cpsrC;
    } else if (shift < 32) {
      cpu.shifterOperand = shiftVal << shift;
      cpu.shifterCarryOut = shiftVal & 1 << 32 - shift;
    } else if (shift == 32) {
      cpu.shifterOperand = 0;
      cpu.shifterCarryOut = shiftVal & 1;
    } else {
      cpu.shifterOperand = 0;
      cpu.shifterCarryOut = 0;
    }
  };
};
ARMCoreArm.prototype.constructAddressingMode1LSR = function(rs, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    ++cpu.cycles;
    var shift = gprs[rs];
    if (rs == cpu.PC) {
      shift += 4;
    }
    shift &= 255;
    var shiftVal = gprs[rm];
    if (rm == cpu.PC) {
      shiftVal += 4;
    }
    if (shift == 0) {
      cpu.shifterOperand = shiftVal;
      cpu.shifterCarryOut = cpu.cpsrC;
    } else if (shift < 32) {
      cpu.shifterOperand = shiftVal >>> shift;
      cpu.shifterCarryOut = shiftVal & 1 << shift - 1;
    } else if (shift == 32) {
      cpu.shifterOperand = 0;
      cpu.shifterCarryOut = shiftVal >> 31;
    } else {
      cpu.shifterOperand = 0;
      cpu.shifterCarryOut = 0;
    }
  };
};
ARMCoreArm.prototype.constructAddressingMode1ROR = function(rs, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    ++cpu.cycles;
    var shift = gprs[rs];
    if (rs == cpu.PC) {
      shift += 4;
    }
    shift &= 255;
    var shiftVal = gprs[rm];
    if (rm == cpu.PC) {
      shiftVal += 4;
    }
    var rotate = shift & 31;
    if (shift == 0) {
      cpu.shifterOperand = shiftVal;
      cpu.shifterCarryOut = cpu.cpsrC;
    } else if (rotate) {
      cpu.shifterOperand = gprs[rm] >>> rotate | gprs[rm] << 32 - rotate;
      cpu.shifterCarryOut = shiftVal & 1 << rotate - 1;
    } else {
      cpu.shifterOperand = shiftVal;
      cpu.shifterCarryOut = shiftVal >> 31;
    }
  };
};
ARMCoreArm.prototype.constructAddressingMode23Immediate = function(instruction, immediate, condOp) {
  var rn = (instruction & 983040) >> 16;
  return this.addressingMode23Immediate[(instruction & 27262976) >> 21](rn, immediate, condOp);
};
ARMCoreArm.prototype.constructAddressingMode23Register = function(instruction, rm, condOp) {
  var rn = (instruction & 983040) >> 16;
  return this.addressingMode23Register[(instruction & 27262976) >> 21](rn, rm, condOp);
};
ARMCoreArm.prototype.constructAddressingMode2RegisterShifted = function(instruction, shiftOp, condOp) {
  var rn = (instruction & 983040) >> 16;
  return this.addressingMode2RegisterShifted[(instruction & 27262976) >> 21](rn, shiftOp, condOp);
};
ARMCoreArm.prototype.constructAddressingMode4 = function(immediate, rn) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var addr = gprs[rn] + immediate;
    return addr;
  };
};
ARMCoreArm.prototype.constructAddressingMode4Writeback = function(immediate, offset, rn, overlap) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function(writeInitial) {
    var addr = gprs[rn] + immediate;
    if (writeInitial && overlap) {
      cpu.mmu.store32(gprs[rn] + immediate - 4, gprs[rn]);
    }
    gprs[rn] += offset;
    return addr;
  };
};
ARMCoreArm.prototype.constructADC = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var shifterOperand = (cpu.shifterOperand >>> 0) + !!cpu.cpsrC;
    gprs[rd] = (gprs[rn] >>> 0) + shifterOperand;
  };
};
ARMCoreArm.prototype.constructADCS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var shifterOperand = (cpu.shifterOperand >>> 0) + !!cpu.cpsrC;
    var d = (gprs[rn] >>> 0) + shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = d >> 31;
      cpu.cpsrZ = !(d & 4294967295);
      cpu.cpsrC = d > 4294967295;
      cpu.cpsrV = gprs[rn] >> 31 == shifterOperand >> 31 && gprs[rn] >> 31 != d >> 31 && shifterOperand >> 31 != d >> 31;
    }
    gprs[rd] = d;
  };
};
ARMCoreArm.prototype.constructADD = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = (gprs[rn] >>> 0) + (cpu.shifterOperand >>> 0);
  };
};
ARMCoreArm.prototype.constructADDS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var d = (gprs[rn] >>> 0) + (cpu.shifterOperand >>> 0);
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = d >> 31;
      cpu.cpsrZ = !(d & 4294967295);
      cpu.cpsrC = d > 4294967295;
      cpu.cpsrV = gprs[rn] >> 31 == cpu.shifterOperand >> 31 && gprs[rn] >> 31 != d >> 31 && cpu.shifterOperand >> 31 != d >> 31;
    }
    gprs[rd] = d;
  };
};
ARMCoreArm.prototype.constructAND = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] & cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructANDS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] & cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = gprs[rd] >> 31;
      cpu.cpsrZ = !(gprs[rd] & 4294967295);
      cpu.cpsrC = cpu.shifterCarryOut;
    }
  };
};
ARMCoreArm.prototype.constructB = function(immediate, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    gprs[cpu.PC] += immediate;
  };
};
ARMCoreArm.prototype.constructBIC = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] & ~cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructBICS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] & ~cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = gprs[rd] >> 31;
      cpu.cpsrZ = !(gprs[rd] & 4294967295);
      cpu.cpsrC = cpu.shifterCarryOut;
    }
  };
};
ARMCoreArm.prototype.constructBL = function(immediate, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    gprs[cpu.LR] = gprs[cpu.PC] - 4;
    gprs[cpu.PC] += immediate;
  };
};
ARMCoreArm.prototype.constructBX = function(rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    cpu.switchExecMode(gprs[rm] & 1);
    gprs[cpu.PC] = gprs[rm] & 4294967294;
  };
};
ARMCoreArm.prototype.constructCMN = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var aluOut = (gprs[rn] >>> 0) + (cpu.shifterOperand >>> 0);
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = aluOut > 4294967295;
    cpu.cpsrV = gprs[rn] >> 31 == cpu.shifterOperand >> 31 && gprs[rn] >> 31 != aluOut >> 31 && cpu.shifterOperand >> 31 != aluOut >> 31;
  };
};
ARMCoreArm.prototype.constructCMP = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var aluOut = gprs[rn] - cpu.shifterOperand;
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = gprs[rn] >>> 0 >= cpu.shifterOperand >>> 0;
    cpu.cpsrV = gprs[rn] >> 31 != cpu.shifterOperand >> 31 && gprs[rn] >> 31 != aluOut >> 31;
  };
};
ARMCoreArm.prototype.constructEOR = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] ^ cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructEORS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] ^ cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = gprs[rd] >> 31;
      cpu.cpsrZ = !(gprs[rd] & 4294967295);
      cpu.cpsrC = cpu.shifterCarryOut;
    }
  };
};
ARMCoreArm.prototype.constructLDM = function(rs, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  var mmu = cpu.mmu;
  return function() {
    mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address(false);
    var total = 0;
    var m, i;
    for (m = rs, i = 0; m; m >>= 1, ++i) {
      if (m & 1) {
        gprs[i] = mmu.load32(addr & 4294967292);
        addr += 4;
        ++total;
      }
    }
    mmu.waitMulti32(addr, total);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructLDMS = function(rs, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  var mmu = cpu.mmu;
  return function() {
    mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address(false);
    var total = 0;
    var mode = cpu.mode;
    cpu.switchMode(cpu.MODE_SYSTEM);
    var m, i;
    for (m = rs, i = 0; m; m >>= 1, ++i) {
      if (m & 1) {
        gprs[i] = mmu.load32(addr & 4294967292);
        addr += 4;
        ++total;
      }
    }
    cpu.switchMode(mode);
    mmu.waitMulti32(addr, total);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructLDR = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address();
    gprs[rd] = cpu.mmu.load32(addr);
    cpu.mmu.wait32(addr);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructLDRB = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address();
    gprs[rd] = cpu.mmu.loadU8(addr);
    cpu.mmu.wait(addr);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructLDRH = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address();
    gprs[rd] = cpu.mmu.loadU16(addr);
    cpu.mmu.wait(addr);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructLDRSB = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address();
    gprs[rd] = cpu.mmu.load8(addr);
    cpu.mmu.wait(addr);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructLDRSH = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var addr = address();
    gprs[rd] = cpu.mmu.load16(addr);
    cpu.mmu.wait(addr);
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructMLA = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    ++cpu.cycles;
    cpu.mmu.waitMul(rs);
    if (gprs[rm] & 4294901760 && gprs[rs] & 4294901760) {
      var hi = (gprs[rm] & 4294901760) * gprs[rs] & 4294967295;
      var lo = (gprs[rm] & 65535) * gprs[rs] & 4294967295;
      gprs[rd] = hi + lo + gprs[rn] & 4294967295;
    } else {
      gprs[rd] = gprs[rm] * gprs[rs] + gprs[rn];
    }
  };
};
ARMCoreArm.prototype.constructMLAS = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    ++cpu.cycles;
    cpu.mmu.waitMul(rs);
    if (gprs[rm] & 4294901760 && gprs[rs] & 4294901760) {
      var hi = (gprs[rm] & 4294901760) * gprs[rs] & 4294967295;
      var lo = (gprs[rm] & 65535) * gprs[rs] & 4294967295;
      gprs[rd] = hi + lo + gprs[rn] & 4294967295;
    } else {
      gprs[rd] = gprs[rm] * gprs[rs] + gprs[rn];
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreArm.prototype.constructMOV = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructMOVS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = gprs[rd] >> 31;
      cpu.cpsrZ = !(gprs[rd] & 4294967295);
      cpu.cpsrC = cpu.shifterCarryOut;
    }
  };
};
ARMCoreArm.prototype.constructMRS = function(rd, r, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    if (r) {
      gprs[rd] = cpu.spsr;
    } else {
      gprs[rd] = cpu.packCPSR();
    }
  };
};
ARMCoreArm.prototype.constructMSR = function(rm, r, instruction, immediate, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  var c = instruction & 65536;
  var f = instruction & 524288;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    var operand;
    if (instruction & 33554432) {
      operand = immediate;
    } else {
      operand = gprs[rm];
    }
    var mask = (c ? 255 : 0) | //(x ? 0x0000FF00 : 0x00000000) | // Irrelevant on ARMv4T
    //(s ? 0x00FF0000 : 0x00000000) | // Irrelevant on ARMv4T
    (f ? 4278190080 : 0);
    if (r) {
      mask &= cpu.USER_MASK | cpu.PRIV_MASK | cpu.STATE_MASK;
      cpu.spsr = cpu.spsr & ~mask | operand & mask;
    } else {
      if (mask & cpu.USER_MASK) {
        cpu.cpsrN = operand >> 31;
        cpu.cpsrZ = operand & 1073741824;
        cpu.cpsrC = operand & 536870912;
        cpu.cpsrV = operand & 268435456;
      }
      if (cpu.mode != cpu.MODE_USER && mask & cpu.PRIV_MASK) {
        cpu.switchMode(operand & 15 | 16);
        cpu.cpsrI = operand & 128;
        cpu.cpsrF = operand & 64;
      }
    }
  };
};
ARMCoreArm.prototype.constructMUL = function(rd, rs, rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.mmu.waitMul(gprs[rs]);
    if (gprs[rm] & 4294901760 && gprs[rs] & 4294901760) {
      var hi = (gprs[rm] & 4294901760) * gprs[rs] | 0;
      var lo = (gprs[rm] & 65535) * gprs[rs] | 0;
      gprs[rd] = hi + lo;
    } else {
      gprs[rd] = gprs[rm] * gprs[rs];
    }
  };
};
ARMCoreArm.prototype.constructMULS = function(rd, rs, rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.mmu.waitMul(gprs[rs]);
    if (gprs[rm] & 4294901760 && gprs[rs] & 4294901760) {
      var hi = (gprs[rm] & 4294901760) * gprs[rs] | 0;
      var lo = (gprs[rm] & 65535) * gprs[rs] | 0;
      gprs[rd] = hi + lo;
    } else {
      gprs[rd] = gprs[rm] * gprs[rs];
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreArm.prototype.constructMVN = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = ~cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructMVNS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = ~cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = gprs[rd] >> 31;
      cpu.cpsrZ = !(gprs[rd] & 4294967295);
      cpu.cpsrC = cpu.shifterCarryOut;
    }
  };
};
ARMCoreArm.prototype.constructORR = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] | cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructORRS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] | cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = gprs[rd] >> 31;
      cpu.cpsrZ = !(gprs[rd] & 4294967295);
      cpu.cpsrC = cpu.shifterCarryOut;
    }
  };
};
ARMCoreArm.prototype.constructRSB = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = cpu.shifterOperand - gprs[rn];
  };
};
ARMCoreArm.prototype.constructRSBS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var d = cpu.shifterOperand - gprs[rn];
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = d >> 31;
      cpu.cpsrZ = !(d & 4294967295);
      cpu.cpsrC = cpu.shifterOperand >>> 0 >= gprs[rn] >>> 0;
      cpu.cpsrV = cpu.shifterOperand >> 31 != gprs[rn] >> 31 && cpu.shifterOperand >> 31 != d >> 31;
    }
    gprs[rd] = d;
  };
};
ARMCoreArm.prototype.constructRSC = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var n = (gprs[rn] >>> 0) + !cpu.cpsrC;
    gprs[rd] = (cpu.shifterOperand >>> 0) - n;
  };
};
ARMCoreArm.prototype.constructRSCS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var n = (gprs[rn] >>> 0) + !cpu.cpsrC;
    var d = (cpu.shifterOperand >>> 0) - n;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = d >> 31;
      cpu.cpsrZ = !(d & 4294967295);
      cpu.cpsrC = cpu.shifterOperand >>> 0 >= d >>> 0;
      cpu.cpsrV = cpu.shifterOperand >> 31 != n >> 31 && cpu.shifterOperand >> 31 != d >> 31;
    }
    gprs[rd] = d;
  };
};
ARMCoreArm.prototype.constructSBC = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var shifterOperand = (cpu.shifterOperand >>> 0) + !cpu.cpsrC;
    gprs[rd] = (gprs[rn] >>> 0) - shifterOperand;
  };
};
ARMCoreArm.prototype.constructSBCS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var shifterOperand = (cpu.shifterOperand >>> 0) + !cpu.cpsrC;
    var d = (gprs[rn] >>> 0) - shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = d >> 31;
      cpu.cpsrZ = !(d & 4294967295);
      cpu.cpsrC = gprs[rn] >>> 0 >= d >>> 0;
      cpu.cpsrV = gprs[rn] >> 31 != shifterOperand >> 31 && gprs[rn] >> 31 != d >> 31;
    }
    gprs[rd] = d;
  };
};
ARMCoreArm.prototype.constructSMLAL = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.cycles += 2;
    cpu.mmu.waitMul(rs);
    var hi = (gprs[rm] & 4294901760) * gprs[rs];
    var lo = (gprs[rm] & 65535) * gprs[rs];
    var carry = (gprs[rn] >>> 0) + hi + lo;
    gprs[rn] = carry;
    gprs[rd] += Math.floor(carry * SHIFT_32);
  };
};
ARMCoreArm.prototype.constructSMLALS = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.cycles += 2;
    cpu.mmu.waitMul(rs);
    var hi = (gprs[rm] & 4294901760) * gprs[rs];
    var lo = (gprs[rm] & 65535) * gprs[rs];
    var carry = (gprs[rn] >>> 0) + hi + lo;
    gprs[rn] = carry;
    gprs[rd] += Math.floor(carry * SHIFT_32);
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295 || gprs[rn] & 4294967295);
  };
};
ARMCoreArm.prototype.constructSMULL = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    ++cpu.cycles;
    cpu.mmu.waitMul(gprs[rs]);
    var hi = ((gprs[rm] & 4294901760) >> 0) * (gprs[rs] >> 0);
    var lo = ((gprs[rm] & 65535) >> 0) * (gprs[rs] >> 0);
    gprs[rn] = (hi & 4294967295) + (lo & 4294967295) & 4294967295;
    gprs[rd] = Math.floor(hi * SHIFT_32 + lo * SHIFT_32);
  };
};
ARMCoreArm.prototype.constructSMULLS = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    ++cpu.cycles;
    cpu.mmu.waitMul(gprs[rs]);
    var hi = ((gprs[rm] & 4294901760) >> 0) * (gprs[rs] >> 0);
    var lo = ((gprs[rm] & 65535) >> 0) * (gprs[rs] >> 0);
    gprs[rn] = (hi & 4294967295) + (lo & 4294967295) & 4294967295;
    gprs[rd] = Math.floor(hi * SHIFT_32 + lo * SHIFT_32);
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295 || gprs[rn] & 4294967295);
  };
};
ARMCoreArm.prototype.constructSTM = function(rs, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  var mmu = cpu.mmu;
  return function() {
    if (condOp && !condOp()) {
      mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    mmu.wait32(gprs[cpu.PC]);
    var addr = address(true);
    var total = 0;
    var m, i;
    for (m = rs, i = 0; m; m >>= 1, ++i) {
      if (m & 1) {
        mmu.store32(addr, gprs[i]);
        addr += 4;
        ++total;
      }
    }
    mmu.waitMulti32(addr, total);
  };
};
ARMCoreArm.prototype.constructSTMS = function(rs, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  var mmu = cpu.mmu;
  return function() {
    if (condOp && !condOp()) {
      mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    mmu.wait32(gprs[cpu.PC]);
    var mode = cpu.mode;
    var addr = address(true);
    var total = 0;
    var m, i;
    cpu.switchMode(cpu.MODE_SYSTEM);
    for (m = rs, i = 0; m; m >>= 1, ++i) {
      if (m & 1) {
        mmu.store32(addr, gprs[i]);
        addr += 4;
        ++total;
      }
    }
    cpu.switchMode(mode);
    mmu.waitMulti32(addr, total);
  };
};
ARMCoreArm.prototype.constructSTR = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    var addr = address();
    cpu.mmu.store32(addr, gprs[rd]);
    cpu.mmu.wait32(addr);
    cpu.mmu.wait32(gprs[cpu.PC]);
  };
};
ARMCoreArm.prototype.constructSTRB = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    var addr = address();
    cpu.mmu.store8(addr, gprs[rd]);
    cpu.mmu.wait(addr);
    cpu.mmu.wait32(gprs[cpu.PC]);
  };
};
ARMCoreArm.prototype.constructSTRH = function(rd, address, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    var addr = address();
    cpu.mmu.store16(addr, gprs[rd]);
    cpu.mmu.wait(addr);
    cpu.mmu.wait32(gprs[cpu.PC]);
  };
};
ARMCoreArm.prototype.constructSUB = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    gprs[rd] = gprs[rn] - cpu.shifterOperand;
  };
};
ARMCoreArm.prototype.constructSUBS = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var d = gprs[rn] - cpu.shifterOperand;
    if (rd == cpu.PC && cpu.hasSPSR()) {
      cpu.unpackCPSR(cpu.spsr);
    } else {
      cpu.cpsrN = d >> 31;
      cpu.cpsrZ = !(d & 4294967295);
      cpu.cpsrC = gprs[rn] >>> 0 >= cpu.shifterOperand >>> 0;
      cpu.cpsrV = gprs[rn] >> 31 != cpu.shifterOperand >> 31 && gprs[rn] >> 31 != d >> 31;
    }
    gprs[rd] = d;
  };
};
ARMCoreArm.prototype.constructSWI = function(immediate, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    if (condOp && !condOp()) {
      cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
      return;
    }
    cpu.irq.swi32(immediate);
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
  };
};
ARMCoreArm.prototype.constructSWP = function(rd, rn, rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.mmu.wait32(gprs[rn]);
    cpu.mmu.wait32(gprs[rn]);
    var d = cpu.mmu.load32(gprs[rn]);
    cpu.mmu.store32(gprs[rn], gprs[rm]);
    gprs[rd] = d;
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructSWPB = function(rd, rn, rm, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.mmu.wait(gprs[rn]);
    cpu.mmu.wait(gprs[rn]);
    var d = cpu.mmu.load8(gprs[rn]);
    cpu.mmu.store8(gprs[rn], gprs[rm]);
    gprs[rd] = d;
    ++cpu.cycles;
  };
};
ARMCoreArm.prototype.constructTEQ = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var aluOut = gprs[rn] ^ cpu.shifterOperand;
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = cpu.shifterCarryOut;
  };
};
ARMCoreArm.prototype.constructTST = function(rd, rn, shiftOp, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    shiftOp();
    var aluOut = gprs[rn] & cpu.shifterOperand;
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = cpu.shifterCarryOut;
  };
};
ARMCoreArm.prototype.constructUMLAL = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.cycles += 2;
    cpu.mmu.waitMul(rs);
    var hi = ((gprs[rm] & 4294901760) >>> 0) * (gprs[rs] >>> 0);
    var lo = (gprs[rm] & 65535) * (gprs[rs] >>> 0);
    var carry = (gprs[rn] >>> 0) + hi + lo;
    gprs[rn] = carry;
    gprs[rd] += carry * SHIFT_32;
  };
};
ARMCoreArm.prototype.constructUMLALS = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    cpu.cycles += 2;
    cpu.mmu.waitMul(rs);
    var hi = ((gprs[rm] & 4294901760) >>> 0) * (gprs[rs] >>> 0);
    var lo = (gprs[rm] & 65535) * (gprs[rs] >>> 0);
    var carry = (gprs[rn] >>> 0) + hi + lo;
    gprs[rn] = carry;
    gprs[rd] += carry * SHIFT_32;
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295 || gprs[rn] & 4294967295);
  };
};
ARMCoreArm.prototype.constructUMULL = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    ++cpu.cycles;
    cpu.mmu.waitMul(gprs[rs]);
    var hi = ((gprs[rm] & 4294901760) >>> 0) * (gprs[rs] >>> 0);
    var lo = ((gprs[rm] & 65535) >>> 0) * (gprs[rs] >>> 0);
    gprs[rn] = (hi & 4294967295) + (lo & 4294967295) & 4294967295;
    gprs[rd] = hi * SHIFT_32 + lo * SHIFT_32 >>> 0;
  };
};
ARMCoreArm.prototype.constructUMULLS = function(rd, rn, rs, rm, condOp) {
  var cpu = this.cpu;
  var SHIFT_32 = 1 / 4294967296;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch32(gprs[cpu.PC]);
    if (condOp && !condOp()) {
      return;
    }
    ++cpu.cycles;
    cpu.mmu.waitMul(gprs[rs]);
    var hi = ((gprs[rm] & 4294901760) >>> 0) * (gprs[rs] >>> 0);
    var lo = ((gprs[rm] & 65535) >>> 0) * (gprs[rs] >>> 0);
    gprs[rn] = (hi & 4294967295) + (lo & 4294967295) & 4294967295;
    gprs[rd] = hi * SHIFT_32 + lo * SHIFT_32 >>> 0;
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295 || gprs[rn] & 4294967295);
  };
};

// vendor/gbajs/thumb.js
function ARMCoreThumb(cpu) {
  this.cpu = cpu;
}
ARMCoreThumb.prototype.constructADC = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var m = (gprs[rm] >>> 0) + !!cpu.cpsrC;
    var oldD = gprs[rd];
    var d = (oldD >>> 0) + m;
    var oldDn = oldD >> 31;
    var dn = d >> 31;
    var mn = m >> 31;
    cpu.cpsrN = dn;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = d > 4294967295;
    cpu.cpsrV = oldDn == mn && oldDn != dn && mn != dn;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructADD1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = (gprs[rn] >>> 0) + immediate;
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = d > 4294967295;
    cpu.cpsrV = !(gprs[rn] >> 31) && (gprs[rn] >> 31 ^ d) >> 31 && d >> 31;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructADD2 = function(rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = (gprs[rn] >>> 0) + immediate;
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = d > 4294967295;
    cpu.cpsrV = !(gprs[rn] >> 31) && (gprs[rn] ^ d) >> 31 && (immediate ^ d) >> 31;
    gprs[rn] = d;
  };
};
ARMCoreThumb.prototype.constructADD3 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = (gprs[rn] >>> 0) + (gprs[rm] >>> 0);
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = d > 4294967295;
    cpu.cpsrV = !((gprs[rn] ^ gprs[rm]) >> 31) && (gprs[rn] ^ d) >> 31 && (gprs[rm] ^ d) >> 31;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructADD4 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] += gprs[rm];
  };
};
ARMCoreThumb.prototype.constructADD5 = function(rd, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = (gprs[cpu.PC] & 4294967292) + immediate;
  };
};
ARMCoreThumb.prototype.constructADD6 = function(rd, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = gprs[cpu.SP] + immediate;
  };
};
ARMCoreThumb.prototype.constructADD7 = function(immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[cpu.SP] += immediate;
  };
};
ARMCoreThumb.prototype.constructAND = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = gprs[rd] & gprs[rm];
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructASR1 = function(rd, rm, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    if (immediate == 0) {
      cpu.cpsrC = gprs[rm] >> 31;
      if (cpu.cpsrC) {
        gprs[rd] = 4294967295;
      } else {
        gprs[rd] = 0;
      }
    } else {
      cpu.cpsrC = gprs[rm] & 1 << immediate - 1;
      gprs[rd] = gprs[rm] >> immediate;
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructASR2 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var rs = gprs[rm] & 255;
    if (rs) {
      if (rs < 32) {
        cpu.cpsrC = gprs[rd] & 1 << rs - 1;
        gprs[rd] >>= rs;
      } else {
        cpu.cpsrC = gprs[rd] >> 31;
        if (cpu.cpsrC) {
          gprs[rd] = 4294967295;
        } else {
          gprs[rd] = 0;
        }
      }
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructB1 = function(immediate, condOp) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    if (condOp()) {
      gprs[cpu.PC] += immediate;
    }
  };
};
ARMCoreThumb.prototype.constructB2 = function(immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[cpu.PC] += immediate;
  };
};
ARMCoreThumb.prototype.constructBIC = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = gprs[rd] & ~gprs[rm];
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructBL1 = function(immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[cpu.LR] = gprs[cpu.PC] + immediate;
  };
};
ARMCoreThumb.prototype.constructBL2 = function(immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var pc = gprs[cpu.PC];
    gprs[cpu.PC] = gprs[cpu.LR] + (immediate << 1);
    gprs[cpu.LR] = pc - 1;
  };
};
ARMCoreThumb.prototype.constructBX = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    cpu.switchExecMode(gprs[rm] & 1);
    var misalign = 0;
    if (rm == 15) {
      misalign = gprs[rm] & 2;
    }
    gprs[cpu.PC] = gprs[rm] & 4294967294 - misalign;
  };
};
ARMCoreThumb.prototype.constructCMN = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var aluOut = (gprs[rd] >>> 0) + (gprs[rm] >>> 0);
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = aluOut > 4294967295;
    cpu.cpsrV = gprs[rd] >> 31 == gprs[rm] >> 31 && gprs[rd] >> 31 != aluOut >> 31 && gprs[rm] >> 31 != aluOut >> 31;
  };
};
ARMCoreThumb.prototype.constructCMP1 = function(rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var aluOut = gprs[rn] - immediate;
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = gprs[rn] >>> 0 >= immediate;
    cpu.cpsrV = gprs[rn] >> 31 && (gprs[rn] ^ aluOut) >> 31;
  };
};
ARMCoreThumb.prototype.constructCMP2 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = gprs[rd];
    var m = gprs[rm];
    var aluOut = d - m;
    var an = aluOut >> 31;
    var dn = d >> 31;
    cpu.cpsrN = an;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = d >>> 0 >= m >>> 0;
    cpu.cpsrV = dn != m >> 31 && dn != an;
  };
};
ARMCoreThumb.prototype.constructCMP3 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var aluOut = gprs[rd] - gprs[rm];
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
    cpu.cpsrC = gprs[rd] >>> 0 >= gprs[rm] >>> 0;
    cpu.cpsrV = (gprs[rd] ^ gprs[rm]) >> 31 && (gprs[rd] ^ aluOut) >> 31;
  };
};
ARMCoreThumb.prototype.constructEOR = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = gprs[rd] ^ gprs[rm];
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructLDMIA = function(rn, rs) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var address = gprs[rn];
    var total = 0;
    var m, i;
    for (m = 1, i = 0; i < 8; m <<= 1, ++i) {
      if (rs & m) {
        gprs[i] = cpu.mmu.load32(address);
        address += 4;
        ++total;
      }
    }
    cpu.mmu.waitMulti32(address, total);
    if (!(1 << rn & rs)) {
      gprs[rn] = address;
    }
  };
};
ARMCoreThumb.prototype.constructLDR1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var n = gprs[rn] + immediate;
    gprs[rd] = cpu.mmu.load32(n);
    cpu.mmu.wait32(n);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDR2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.load32(gprs[rn] + gprs[rm]);
    cpu.mmu.wait32(gprs[rn] + gprs[rm]);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDR3 = function(rd, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.load32((gprs[cpu.PC] & 4294967292) + immediate);
    cpu.mmu.wait32(gprs[cpu.PC]);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDR4 = function(rd, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.load32(gprs[cpu.SP] + immediate);
    cpu.mmu.wait32(gprs[cpu.SP] + immediate);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDRB1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var n = gprs[rn] + immediate;
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.loadU8(n);
    cpu.mmu.wait(n);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDRB2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.loadU8(gprs[rn] + gprs[rm]);
    cpu.mmu.wait(gprs[rn] + gprs[rm]);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDRH1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var n = gprs[rn] + immediate;
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.loadU16(n);
    cpu.mmu.wait(n);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDRH2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.loadU16(gprs[rn] + gprs[rm]);
    cpu.mmu.wait(gprs[rn] + gprs[rm]);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDRSB = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.load8(gprs[rn] + gprs[rm]);
    cpu.mmu.wait(gprs[rn] + gprs[rm]);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLDRSH = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = cpu.mmu.load16(gprs[rn] + gprs[rm]);
    cpu.mmu.wait(gprs[rn] + gprs[rm]);
    ++cpu.cycles;
  };
};
ARMCoreThumb.prototype.constructLSL1 = function(rd, rm, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    if (immediate == 0) {
      gprs[rd] = gprs[rm];
    } else {
      cpu.cpsrC = gprs[rm] & 1 << 32 - immediate;
      gprs[rd] = gprs[rm] << immediate;
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructLSL2 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var rs = gprs[rm] & 255;
    if (rs) {
      if (rs < 32) {
        cpu.cpsrC = gprs[rd] & 1 << 32 - rs;
        gprs[rd] <<= rs;
      } else {
        if (rs > 32) {
          cpu.cpsrC = 0;
        } else {
          cpu.cpsrC = gprs[rd] & 1;
        }
        gprs[rd] = 0;
      }
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructLSR1 = function(rd, rm, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    if (immediate == 0) {
      cpu.cpsrC = gprs[rm] >> 31;
      gprs[rd] = 0;
    } else {
      cpu.cpsrC = gprs[rm] & 1 << immediate - 1;
      gprs[rd] = gprs[rm] >>> immediate;
    }
    cpu.cpsrN = 0;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructLSR2 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var rs = gprs[rm] & 255;
    if (rs) {
      if (rs < 32) {
        cpu.cpsrC = gprs[rd] & 1 << rs - 1;
        gprs[rd] >>>= rs;
      } else {
        if (rs > 32) {
          cpu.cpsrC = 0;
        } else {
          cpu.cpsrC = gprs[rd] >> 31;
        }
        gprs[rd] = 0;
      }
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructMOV1 = function(rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rn] = immediate;
    cpu.cpsrN = immediate >> 31;
    cpu.cpsrZ = !(immediate & 4294967295);
  };
};
ARMCoreThumb.prototype.constructMOV2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = gprs[rn];
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = 0;
    cpu.cpsrV = 0;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructMOV3 = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = gprs[rm];
  };
};
ARMCoreThumb.prototype.constructMUL = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    cpu.mmu.waitMul(gprs[rm]);
    if (gprs[rm] & 4294901760 && gprs[rd] & 4294901760) {
      var hi = (gprs[rd] & 4294901760) * gprs[rm] & 4294967295;
      var lo = (gprs[rd] & 65535) * gprs[rm] & 4294967295;
      gprs[rd] = hi + lo & 4294967295;
    } else {
      gprs[rd] *= gprs[rm];
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructMVN = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = ~gprs[rm];
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructNEG = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = -gprs[rm];
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = 0 >= d >>> 0;
    cpu.cpsrV = gprs[rm] >> 31 && d >> 31;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructORR = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    gprs[rd] = gprs[rd] | gprs[rm];
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructPOP = function(rs, r) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    ++cpu.cycles;
    var address = gprs[cpu.SP];
    var total = 0;
    var m, i;
    for (m = 1, i = 0; i < 8; m <<= 1, ++i) {
      if (rs & m) {
        cpu.mmu.waitSeq32(address);
        gprs[i] = cpu.mmu.load32(address);
        address += 4;
        ++total;
      }
    }
    if (r) {
      gprs[cpu.PC] = cpu.mmu.load32(address) & 4294967294;
      address += 4;
      ++total;
    }
    cpu.mmu.waitMulti32(address, total);
    gprs[cpu.SP] = address;
  };
};
ARMCoreThumb.prototype.constructPUSH = function(rs, r) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var address = gprs[cpu.SP] - 4;
    var total = 0;
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    if (r) {
      cpu.mmu.store32(address, gprs[cpu.LR]);
      address -= 4;
      ++total;
    }
    var m, i;
    for (m = 128, i = 7; m; m >>= 1, --i) {
      if (rs & m) {
        cpu.mmu.store32(address, gprs[i]);
        address -= 4;
        ++total;
        break;
      }
    }
    for (m >>= 1, --i; m; m >>= 1, --i) {
      if (rs & m) {
        cpu.mmu.store32(address, gprs[i]);
        address -= 4;
        ++total;
      }
    }
    cpu.mmu.waitMulti32(address, total);
    gprs[cpu.SP] = address + 4;
  };
};
ARMCoreThumb.prototype.constructROR = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var rs = gprs[rm] & 255;
    if (rs) {
      var r4 = rs & 31;
      if (r4 > 0) {
        cpu.cpsrC = gprs[rd] & 1 << r4 - 1;
        gprs[rd] = gprs[rd] >>> r4 | gprs[rd] << 32 - r4;
      } else {
        cpu.cpsrC = gprs[rd] >> 31;
      }
    }
    cpu.cpsrN = gprs[rd] >> 31;
    cpu.cpsrZ = !(gprs[rd] & 4294967295);
  };
};
ARMCoreThumb.prototype.constructSBC = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var m = (gprs[rm] >>> 0) + !cpu.cpsrC;
    var d = (gprs[rd] >>> 0) - m;
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = gprs[rd] >>> 0 >= d >>> 0;
    cpu.cpsrV = (gprs[rd] ^ m) >> 31 && (gprs[rd] ^ d) >> 31;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructSTMIA = function(rn, rs) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.wait(gprs[cpu.PC]);
    var address = gprs[rn];
    var total = 0;
    var m, i;
    for (m = 1, i = 0; i < 8; m <<= 1, ++i) {
      if (rs & m) {
        cpu.mmu.store32(address, gprs[i]);
        address += 4;
        ++total;
        break;
      }
    }
    for (m <<= 1, ++i; i < 8; m <<= 1, ++i) {
      if (rs & m) {
        cpu.mmu.store32(address, gprs[i]);
        address += 4;
        ++total;
      }
    }
    cpu.mmu.waitMulti32(address, total);
    gprs[rn] = address;
  };
};
ARMCoreThumb.prototype.constructSTR1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var n = gprs[rn] + immediate;
    cpu.mmu.store32(n, gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait32(n);
  };
};
ARMCoreThumb.prototype.constructSTR2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.store32(gprs[rn] + gprs[rm], gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait32(gprs[rn] + gprs[rm]);
  };
};
ARMCoreThumb.prototype.constructSTR3 = function(rd, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.store32(gprs[cpu.SP] + immediate, gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait32(gprs[cpu.SP] + immediate);
  };
};
ARMCoreThumb.prototype.constructSTRB1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var n = gprs[rn] + immediate;
    cpu.mmu.store8(n, gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait(n);
  };
};
ARMCoreThumb.prototype.constructSTRB2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.store8(gprs[rn] + gprs[rm], gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait(gprs[rn] + gprs[rm]);
  };
};
ARMCoreThumb.prototype.constructSTRH1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    var n = gprs[rn] + immediate;
    cpu.mmu.store16(n, gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait(n);
  };
};
ARMCoreThumb.prototype.constructSTRH2 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.store16(gprs[rn] + gprs[rm], gprs[rd]);
    cpu.mmu.wait(gprs[cpu.PC]);
    cpu.mmu.wait(gprs[rn] + gprs[rm]);
  };
};
ARMCoreThumb.prototype.constructSUB1 = function(rd, rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = gprs[rn] - immediate;
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = gprs[rn] >>> 0 >= immediate;
    cpu.cpsrV = gprs[rn] >> 31 && (gprs[rn] ^ d) >> 31;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructSUB2 = function(rn, immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = gprs[rn] - immediate;
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = gprs[rn] >>> 0 >= immediate;
    cpu.cpsrV = gprs[rn] >> 31 && (gprs[rn] ^ d) >> 31;
    gprs[rn] = d;
  };
};
ARMCoreThumb.prototype.constructSUB3 = function(rd, rn, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var d = gprs[rn] - gprs[rm];
    cpu.cpsrN = d >> 31;
    cpu.cpsrZ = !(d & 4294967295);
    cpu.cpsrC = gprs[rn] >>> 0 >= gprs[rm] >>> 0;
    cpu.cpsrV = gprs[rn] >> 31 != gprs[rm] >> 31 && gprs[rn] >> 31 != d >> 31;
    gprs[rd] = d;
  };
};
ARMCoreThumb.prototype.constructSWI = function(immediate) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.irq.swi(immediate);
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
  };
};
ARMCoreThumb.prototype.constructTST = function(rd, rm) {
  var cpu = this.cpu;
  var gprs = cpu.gprs;
  return function() {
    cpu.mmu.waitPrefetch(gprs[cpu.PC]);
    var aluOut = gprs[rd] & gprs[rm];
    cpu.cpsrN = aluOut >> 31;
    cpu.cpsrZ = !(aluOut & 4294967295);
  };
};

// vendor/gbajs/core.js
function ARMCore() {
  this.SP = 13;
  this.LR = 14;
  this.PC = 15;
  this.MODE_ARM = 0;
  this.MODE_THUMB = 1;
  this.MODE_USER = 16;
  this.MODE_FIQ = 17;
  this.MODE_IRQ = 18;
  this.MODE_SUPERVISOR = 19;
  this.MODE_ABORT = 23;
  this.MODE_UNDEFINED = 27;
  this.MODE_SYSTEM = 31;
  this.BANK_NONE = 0;
  this.BANK_FIQ = 1;
  this.BANK_IRQ = 2;
  this.BANK_SUPERVISOR = 3;
  this.BANK_ABORT = 4;
  this.BANK_UNDEFINED = 5;
  this.UNALLOC_MASK = 268435200;
  this.USER_MASK = 4026531840;
  this.PRIV_MASK = 207;
  this.STATE_MASK = 32;
  this.WORD_SIZE_ARM = 4;
  this.WORD_SIZE_THUMB = 2;
  this.BASE_RESET = 0;
  this.BASE_UNDEF = 4;
  this.BASE_SWI = 8;
  this.BASE_PABT = 12;
  this.BASE_DABT = 16;
  this.BASE_IRQ = 24;
  this.BASE_FIQ = 28;
  this.armCompiler = new ARMCoreArm(this);
  this.thumbCompiler = new ARMCoreThumb(this);
  this.generateConds();
  this.gprs = new Int32Array(16);
}
ARMCore.prototype.resetCPU = function(startOffset) {
  for (var i = 0; i < this.PC; ++i) {
    this.gprs[i] = 0;
  }
  this.gprs[this.PC] = startOffset + this.WORD_SIZE_ARM;
  this.loadInstruction = this.loadInstructionArm;
  this.execMode = this.MODE_ARM;
  this.instructionWidth = this.WORD_SIZE_ARM;
  this.mode = this.MODE_SYSTEM;
  this.cpsrI = false;
  this.cpsrF = false;
  this.cpsrV = false;
  this.cpsrC = false;
  this.cpsrZ = false;
  this.cpsrN = false;
  this.bankedRegisters = [
    new Int32Array(7),
    new Int32Array(7),
    new Int32Array(2),
    new Int32Array(2),
    new Int32Array(2),
    new Int32Array(2)
  ];
  this.spsr = 0;
  this.bankedSPSRs = new Int32Array(6);
  this.cycles = 0;
  this.shifterOperand = 0;
  this.shifterCarryOut = 0;
  this.page = null;
  this.pageId = 0;
  this.pageRegion = -1;
  this.instruction = null;
  this.irq.clear();
  var gprs = this.gprs;
  var mmu = this.mmu;
  this.step = function() {
    var instruction = this.instruction || (this.instruction = this.loadInstruction(gprs[this.PC] - this.instructionWidth));
    gprs[this.PC] += this.instructionWidth;
    this.conditionPassed = true;
    instruction();
    if (!instruction.writesPC) {
      if (this.instruction != null) {
        if (instruction.next == null || instruction.next.page.invalid) {
          instruction.next = this.loadInstruction(gprs[this.PC] - this.instructionWidth);
        }
        this.instruction = instruction.next;
      }
    } else {
      if (this.conditionPassed) {
        var pc = gprs[this.PC] &= 4294967294;
        if (this.execMode == this.MODE_ARM) {
          mmu.wait32(pc);
          mmu.waitPrefetch32(pc);
        } else {
          mmu.wait(pc);
          mmu.waitPrefetch(pc);
        }
        gprs[this.PC] += this.instructionWidth;
        if (!instruction.fixedJump) {
          this.instruction = null;
        } else if (this.instruction != null) {
          if (instruction.next == null || instruction.next.page.invalid) {
            instruction.next = this.loadInstruction(gprs[this.PC] - this.instructionWidth);
          }
          this.instruction = instruction.next;
        }
      } else {
        this.instruction = null;
      }
    }
    this.irq.updateTimers();
  };
};
ARMCore.prototype.freeze = function() {
  return {
    "gprs": [
      this.gprs[0],
      this.gprs[1],
      this.gprs[2],
      this.gprs[3],
      this.gprs[4],
      this.gprs[5],
      this.gprs[6],
      this.gprs[7],
      this.gprs[8],
      this.gprs[9],
      this.gprs[10],
      this.gprs[11],
      this.gprs[12],
      this.gprs[13],
      this.gprs[14],
      this.gprs[15]
    ],
    "mode": this.mode,
    "cpsrI": this.cpsrI,
    "cpsrF": this.cpsrF,
    "cpsrV": this.cpsrV,
    "cpsrC": this.cpsrC,
    "cpsrZ": this.cpsrZ,
    "cpsrN": this.cpsrN,
    "bankedRegisters": [
      [
        this.bankedRegisters[0][0],
        this.bankedRegisters[0][1],
        this.bankedRegisters[0][2],
        this.bankedRegisters[0][3],
        this.bankedRegisters[0][4],
        this.bankedRegisters[0][5],
        this.bankedRegisters[0][6]
      ],
      [
        this.bankedRegisters[1][0],
        this.bankedRegisters[1][1],
        this.bankedRegisters[1][2],
        this.bankedRegisters[1][3],
        this.bankedRegisters[1][4],
        this.bankedRegisters[1][5],
        this.bankedRegisters[1][6]
      ],
      [
        this.bankedRegisters[2][0],
        this.bankedRegisters[2][1]
      ],
      [
        this.bankedRegisters[3][0],
        this.bankedRegisters[3][1]
      ],
      [
        this.bankedRegisters[4][0],
        this.bankedRegisters[4][1]
      ],
      [
        this.bankedRegisters[5][0],
        this.bankedRegisters[5][1]
      ]
    ],
    "spsr": this.spsr,
    "bankedSPSRs": [
      this.bankedSPSRs[0],
      this.bankedSPSRs[1],
      this.bankedSPSRs[2],
      this.bankedSPSRs[3],
      this.bankedSPSRs[4],
      this.bankedSPSRs[5]
    ],
    "cycles": this.cycles
  };
};
ARMCore.prototype.defrost = function(frost) {
  this.instruction = null;
  this.page = null;
  this.pageId = 0;
  this.pageRegion = -1;
  this.gprs[0] = frost.gprs[0];
  this.gprs[1] = frost.gprs[1];
  this.gprs[2] = frost.gprs[2];
  this.gprs[3] = frost.gprs[3];
  this.gprs[4] = frost.gprs[4];
  this.gprs[5] = frost.gprs[5];
  this.gprs[6] = frost.gprs[6];
  this.gprs[7] = frost.gprs[7];
  this.gprs[8] = frost.gprs[8];
  this.gprs[9] = frost.gprs[9];
  this.gprs[10] = frost.gprs[10];
  this.gprs[11] = frost.gprs[11];
  this.gprs[12] = frost.gprs[12];
  this.gprs[13] = frost.gprs[13];
  this.gprs[14] = frost.gprs[14];
  this.gprs[15] = frost.gprs[15];
  this.mode = frost.mode;
  this.cpsrI = frost.cpsrI;
  this.cpsrF = frost.cpsrF;
  this.cpsrV = frost.cpsrV;
  this.cpsrC = frost.cpsrC;
  this.cpsrZ = frost.cpsrZ;
  this.cpsrN = frost.cpsrN;
  this.bankedRegisters[0][0] = frost.bankedRegisters[0][0];
  this.bankedRegisters[0][1] = frost.bankedRegisters[0][1];
  this.bankedRegisters[0][2] = frost.bankedRegisters[0][2];
  this.bankedRegisters[0][3] = frost.bankedRegisters[0][3];
  this.bankedRegisters[0][4] = frost.bankedRegisters[0][4];
  this.bankedRegisters[0][5] = frost.bankedRegisters[0][5];
  this.bankedRegisters[0][6] = frost.bankedRegisters[0][6];
  this.bankedRegisters[1][0] = frost.bankedRegisters[1][0];
  this.bankedRegisters[1][1] = frost.bankedRegisters[1][1];
  this.bankedRegisters[1][2] = frost.bankedRegisters[1][2];
  this.bankedRegisters[1][3] = frost.bankedRegisters[1][3];
  this.bankedRegisters[1][4] = frost.bankedRegisters[1][4];
  this.bankedRegisters[1][5] = frost.bankedRegisters[1][5];
  this.bankedRegisters[1][6] = frost.bankedRegisters[1][6];
  this.bankedRegisters[2][0] = frost.bankedRegisters[2][0];
  this.bankedRegisters[2][1] = frost.bankedRegisters[2][1];
  this.bankedRegisters[3][0] = frost.bankedRegisters[3][0];
  this.bankedRegisters[3][1] = frost.bankedRegisters[3][1];
  this.bankedRegisters[4][0] = frost.bankedRegisters[4][0];
  this.bankedRegisters[4][1] = frost.bankedRegisters[4][1];
  this.bankedRegisters[5][0] = frost.bankedRegisters[5][0];
  this.bankedRegisters[5][1] = frost.bankedRegisters[5][1];
  this.spsr = frost.spsr;
  this.bankedSPSRs[0] = frost.bankedSPSRs[0];
  this.bankedSPSRs[1] = frost.bankedSPSRs[1];
  this.bankedSPSRs[2] = frost.bankedSPSRs[2];
  this.bankedSPSRs[3] = frost.bankedSPSRs[3];
  this.bankedSPSRs[4] = frost.bankedSPSRs[4];
  this.bankedSPSRs[5] = frost.bankedSPSRs[5];
  this.cycles = frost.cycles;
};
ARMCore.prototype.fetchPage = function(address) {
  var region = address >> this.mmu.BASE_OFFSET;
  var pageId = this.mmu.addressToPage(region, address & this.mmu.OFFSET_MASK);
  if (region == this.pageRegion) {
    if (pageId == this.pageId && !this.page.invalid) {
      return;
    }
    this.pageId = pageId;
  } else {
    this.pageMask = this.mmu.memory[region].PAGE_MASK;
    this.pageRegion = region;
    this.pageId = pageId;
  }
  this.page = this.mmu.accessPage(region, pageId);
};
ARMCore.prototype.loadInstructionArm = function(address) {
  var next = null;
  this.fetchPage(address);
  var offset = (address & this.pageMask) >> 2;
  next = this.page.arm[offset];
  if (next) {
    return next;
  }
  var instruction = this.mmu.load32(address) >>> 0;
  next = this.compileArm(instruction);
  next.next = null;
  next.page = this.page;
  next.address = address;
  next.opcode = instruction;
  this.page.arm[offset] = next;
  return next;
};
ARMCore.prototype.loadInstructionThumb = function(address) {
  var next = null;
  this.fetchPage(address);
  var offset = (address & this.pageMask) >> 1;
  next = this.page.thumb[offset];
  if (next) {
    return next;
  }
  var instruction = this.mmu.load16(address);
  next = this.compileThumb(instruction);
  next.next = null;
  next.page = this.page;
  next.address = address;
  next.opcode = instruction;
  this.page.thumb[offset] = next;
  return next;
};
ARMCore.prototype.selectBank = function(mode) {
  switch (mode) {
    case this.MODE_USER:
    case this.MODE_SYSTEM:
      return this.BANK_NONE;
    case this.MODE_FIQ:
      return this.BANK_FIQ;
    case this.MODE_IRQ:
      return this.BANK_IRQ;
    case this.MODE_SUPERVISOR:
      return this.BANK_SUPERVISOR;
    case this.MODE_ABORT:
      return this.BANK_ABORT;
    case this.MODE_UNDEFINED:
      return this.BANK_UNDEFINED;
    default:
      throw "Invalid user mode passed to selectBank";
  }
};
ARMCore.prototype.switchExecMode = function(newMode) {
  if (this.execMode != newMode) {
    this.execMode = newMode;
    if (newMode == this.MODE_ARM) {
      this.instructionWidth = this.WORD_SIZE_ARM;
      this.loadInstruction = this.loadInstructionArm;
    } else {
      this.instructionWidth = this.WORD_SIZE_THUMB;
      this.loadInstruction = this.loadInstructionThumb;
    }
  }
};
ARMCore.prototype.switchMode = function(newMode) {
  if (newMode == this.mode) {
    return;
  }
  if (newMode != this.MODE_USER || newMode != this.MODE_SYSTEM) {
    var newBank = this.selectBank(newMode);
    var oldBank = this.selectBank(this.mode);
    if (newBank != oldBank) {
      if (newMode == this.MODE_FIQ || this.mode == this.MODE_FIQ) {
        var oldFiqBank = (oldBank == this.BANK_FIQ) + 0;
        var newFiqBank = (newBank == this.BANK_FIQ) + 0;
        this.bankedRegisters[oldFiqBank][2] = this.gprs[8];
        this.bankedRegisters[oldFiqBank][3] = this.gprs[9];
        this.bankedRegisters[oldFiqBank][4] = this.gprs[10];
        this.bankedRegisters[oldFiqBank][5] = this.gprs[11];
        this.bankedRegisters[oldFiqBank][6] = this.gprs[12];
        this.gprs[8] = this.bankedRegisters[newFiqBank][2];
        this.gprs[9] = this.bankedRegisters[newFiqBank][3];
        this.gprs[10] = this.bankedRegisters[newFiqBank][4];
        this.gprs[11] = this.bankedRegisters[newFiqBank][5];
        this.gprs[12] = this.bankedRegisters[newFiqBank][6];
      }
      this.bankedRegisters[oldBank][0] = this.gprs[this.SP];
      this.bankedRegisters[oldBank][1] = this.gprs[this.LR];
      this.gprs[this.SP] = this.bankedRegisters[newBank][0];
      this.gprs[this.LR] = this.bankedRegisters[newBank][1];
      this.bankedSPSRs[oldBank] = this.spsr;
      this.spsr = this.bankedSPSRs[newBank];
    }
  }
  this.mode = newMode;
};
ARMCore.prototype.packCPSR = function() {
  return this.mode | !!this.execMode << 5 | !!this.cpsrF << 6 | !!this.cpsrI << 7 | !!this.cpsrN << 31 | !!this.cpsrZ << 30 | !!this.cpsrC << 29 | !!this.cpsrV << 28;
};
ARMCore.prototype.unpackCPSR = function(spsr) {
  this.switchMode(spsr & 31);
  this.switchExecMode(!!(spsr & 32));
  this.cpsrF = spsr & 64;
  this.cpsrI = spsr & 128;
  this.cpsrN = spsr & 2147483648;
  this.cpsrZ = spsr & 1073741824;
  this.cpsrC = spsr & 536870912;
  this.cpsrV = spsr & 268435456;
  this.irq.testIRQ();
};
ARMCore.prototype.hasSPSR = function() {
  return this.mode != this.MODE_SYSTEM && this.mode != this.MODE_USER;
};
ARMCore.prototype.raiseIRQ = function() {
  if (this.cpsrI) {
    return;
  }
  var cpsr = this.packCPSR();
  var instructionWidth = this.instructionWidth;
  this.switchMode(this.MODE_IRQ);
  this.spsr = cpsr;
  this.gprs[this.LR] = this.gprs[this.PC] - instructionWidth + 4;
  this.gprs[this.PC] = this.BASE_IRQ + this.WORD_SIZE_ARM;
  this.instruction = null;
  this.switchExecMode(this.MODE_ARM);
  this.cpsrI = true;
};
ARMCore.prototype.raiseTrap = function() {
  var cpsr = this.packCPSR();
  var instructionWidth = this.instructionWidth;
  this.switchMode(this.MODE_SUPERVISOR);
  this.spsr = cpsr;
  this.gprs[this.LR] = this.gprs[this.PC] - instructionWidth;
  this.gprs[this.PC] = this.BASE_SWI + this.WORD_SIZE_ARM;
  this.instruction = null;
  this.switchExecMode(this.MODE_ARM);
  this.cpsrI = true;
};
ARMCore.prototype.badOp = function(instruction) {
  var func = function() {
    throw "Illegal instruction: 0x" + instruction.toString(16);
  };
  func.writesPC = true;
  func.fixedJump = false;
  return func;
};
ARMCore.prototype.generateConds = function() {
  var cpu = this;
  this.conds = [
    // EQ
    function() {
      return cpu.conditionPassed = cpu.cpsrZ;
    },
    // NE
    function() {
      return cpu.conditionPassed = !cpu.cpsrZ;
    },
    // CS
    function() {
      return cpu.conditionPassed = cpu.cpsrC;
    },
    // CC
    function() {
      return cpu.conditionPassed = !cpu.cpsrC;
    },
    // MI
    function() {
      return cpu.conditionPassed = cpu.cpsrN;
    },
    // PL
    function() {
      return cpu.conditionPassed = !cpu.cpsrN;
    },
    // VS
    function() {
      return cpu.conditionPassed = cpu.cpsrV;
    },
    // VC
    function() {
      return cpu.conditionPassed = !cpu.cpsrV;
    },
    // HI
    function() {
      return cpu.conditionPassed = cpu.cpsrC && !cpu.cpsrZ;
    },
    // LS
    function() {
      return cpu.conditionPassed = !cpu.cpsrC || cpu.cpsrZ;
    },
    // GE
    function() {
      return cpu.conditionPassed = !cpu.cpsrN == !cpu.cpsrV;
    },
    // LT
    function() {
      return cpu.conditionPassed = !cpu.cpsrN != !cpu.cpsrV;
    },
    // GT
    function() {
      return cpu.conditionPassed = !cpu.cpsrZ && !cpu.cpsrN == !cpu.cpsrV;
    },
    // LE
    function() {
      return cpu.conditionPassed = cpu.cpsrZ || !cpu.cpsrN != !cpu.cpsrV;
    },
    // AL
    null,
    null
  ];
};
ARMCore.prototype.barrelShiftImmediate = function(shiftType, immediate, rm) {
  var cpu = this;
  var gprs = this.gprs;
  var shiftOp = this.badOp;
  switch (shiftType) {
    case 0:
      if (immediate) {
        shiftOp = function() {
          cpu.shifterOperand = gprs[rm] << immediate;
          cpu.shifterCarryOut = gprs[rm] & 1 << 32 - immediate;
        };
      } else {
        shiftOp = function() {
          cpu.shifterOperand = gprs[rm];
          cpu.shifterCarryOut = cpu.cpsrC;
        };
      }
      break;
    case 32:
      if (immediate) {
        shiftOp = function() {
          cpu.shifterOperand = gprs[rm] >>> immediate;
          cpu.shifterCarryOut = gprs[rm] & 1 << immediate - 1;
        };
      } else {
        shiftOp = function() {
          cpu.shifterOperand = 0;
          cpu.shifterCarryOut = gprs[rm] & 2147483648;
        };
      }
      break;
    case 64:
      if (immediate) {
        shiftOp = function() {
          cpu.shifterOperand = gprs[rm] >> immediate;
          cpu.shifterCarryOut = gprs[rm] & 1 << immediate - 1;
        };
      } else {
        shiftOp = function() {
          cpu.shifterCarryOut = gprs[rm] & 2147483648;
          if (cpu.shifterCarryOut) {
            cpu.shifterOperand = 4294967295;
          } else {
            cpu.shifterOperand = 0;
          }
        };
      }
      break;
    case 96:
      if (immediate) {
        shiftOp = function() {
          cpu.shifterOperand = gprs[rm] >>> immediate | gprs[rm] << 32 - immediate;
          cpu.shifterCarryOut = gprs[rm] & 1 << immediate - 1;
        };
      } else {
        shiftOp = function() {
          cpu.shifterOperand = !!cpu.cpsrC << 31 | gprs[rm] >>> 1;
          cpu.shifterCarryOut = gprs[rm] & 1;
        };
      }
      break;
  }
  return shiftOp;
};
ARMCore.prototype.compileArm = function(instruction) {
  var op = this.badOp(instruction);
  var i = instruction & 234881024;
  var cpu = this;
  var gprs = this.gprs;
  var condOp = this.conds[(instruction & 4026531840) >>> 28];
  if ((instruction & 268435440) == 19922704) {
    var rm = instruction & 15;
    op = this.armCompiler.constructBX(rm, condOp);
    op.writesPC = true;
    op.fixedJump = false;
  } else if (!(instruction & 201326592) && (i == 33554432 || (instruction & 144) != 144)) {
    var opcode = instruction & 31457280;
    var s = instruction & 1048576;
    var shiftsRs = false;
    if ((opcode & 25165824) == 16777216 && !s) {
      var r = instruction & 4194304;
      if ((instruction & 11595776) == 2158592) {
        var rm = instruction & 15;
        var immediate = instruction & 255;
        var rotateImm = (instruction & 3840) >> 7;
        immediate = immediate >>> rotateImm | immediate << 32 - rotateImm;
        op = this.armCompiler.constructMSR(rm, r, instruction, immediate, condOp);
        op.writesPC = false;
      } else if ((instruction & 12517376) == 983040) {
        var rd = (instruction & 61440) >> 12;
        op = this.armCompiler.constructMRS(rd, r, condOp);
        op.writesPC = rd == this.PC;
      }
    } else {
      var rn = (instruction & 983040) >> 16;
      var rd = (instruction & 61440) >> 12;
      var shiftType = instruction & 96;
      var rm = instruction & 15;
      var shiftOp = function() {
        throw "BUG: invalid barrel shifter";
      };
      if (instruction & 33554432) {
        var immediate = instruction & 255;
        var rotate = (instruction & 3840) >> 7;
        if (!rotate) {
          shiftOp = this.armCompiler.constructAddressingMode1Immediate(immediate);
        } else {
          shiftOp = this.armCompiler.constructAddressingMode1ImmediateRotate(immediate, rotate);
        }
      } else if (instruction & 16) {
        var rs = (instruction & 3840) >> 8;
        shiftsRs = true;
        switch (shiftType) {
          case 0:
            shiftOp = this.armCompiler.constructAddressingMode1LSL(rs, rm);
            break;
          case 32:
            shiftOp = this.armCompiler.constructAddressingMode1LSR(rs, rm);
            break;
          case 64:
            shiftOp = this.armCompiler.constructAddressingMode1ASR(rs, rm);
            break;
          case 96:
            shiftOp = this.armCompiler.constructAddressingMode1ROR(rs, rm);
            break;
        }
      } else {
        var immediate = (instruction & 3968) >> 7;
        shiftOp = this.barrelShiftImmediate(shiftType, immediate, rm);
      }
      switch (opcode) {
        case 0:
          if (s) {
            op = this.armCompiler.constructANDS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructAND(rd, rn, shiftOp, condOp);
          }
          break;
        case 2097152:
          if (s) {
            op = this.armCompiler.constructEORS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructEOR(rd, rn, shiftOp, condOp);
          }
          break;
        case 4194304:
          if (s) {
            op = this.armCompiler.constructSUBS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructSUB(rd, rn, shiftOp, condOp);
          }
          break;
        case 6291456:
          if (s) {
            op = this.armCompiler.constructRSBS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructRSB(rd, rn, shiftOp, condOp);
          }
          break;
        case 8388608:
          if (s) {
            op = this.armCompiler.constructADDS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructADD(rd, rn, shiftOp, condOp);
          }
          break;
        case 10485760:
          if (s) {
            op = this.armCompiler.constructADCS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructADC(rd, rn, shiftOp, condOp);
          }
          break;
        case 12582912:
          if (s) {
            op = this.armCompiler.constructSBCS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructSBC(rd, rn, shiftOp, condOp);
          }
          break;
        case 14680064:
          if (s) {
            op = this.armCompiler.constructRSCS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructRSC(rd, rn, shiftOp, condOp);
          }
          break;
        case 16777216:
          op = this.armCompiler.constructTST(rd, rn, shiftOp, condOp);
          break;
        case 18874368:
          op = this.armCompiler.constructTEQ(rd, rn, shiftOp, condOp);
          break;
        case 20971520:
          op = this.armCompiler.constructCMP(rd, rn, shiftOp, condOp);
          break;
        case 23068672:
          op = this.armCompiler.constructCMN(rd, rn, shiftOp, condOp);
          break;
        case 25165824:
          if (s) {
            op = this.armCompiler.constructORRS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructORR(rd, rn, shiftOp, condOp);
          }
          break;
        case 27262976:
          if (s) {
            op = this.armCompiler.constructMOVS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructMOV(rd, rn, shiftOp, condOp);
          }
          break;
        case 29360128:
          if (s) {
            op = this.armCompiler.constructBICS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructBIC(rd, rn, shiftOp, condOp);
          }
          break;
        case 31457280:
          if (s) {
            op = this.armCompiler.constructMVNS(rd, rn, shiftOp, condOp);
          } else {
            op = this.armCompiler.constructMVN(rd, rn, shiftOp, condOp);
          }
          break;
      }
      op.writesPC = rd == this.PC;
    }
  } else if ((instruction & 263196656) == 16777360) {
    var rm = instruction & 15;
    var rd = instruction >> 12 & 15;
    var rn = instruction >> 16 & 15;
    if (instruction & 4194304) {
      op = this.armCompiler.constructSWPB(rd, rn, rm, condOp);
    } else {
      op = this.armCompiler.constructSWP(rd, rn, rm, condOp);
    }
    op.writesPC = rd == this.PC;
  } else {
    switch (i) {
      case 0:
        if ((instruction & 16777456) == 144) {
          var rd = (instruction & 983040) >> 16;
          var rn = (instruction & 61440) >> 12;
          var rs = (instruction & 3840) >> 8;
          var rm = instruction & 15;
          switch (instruction & 15728640) {
            case 0:
              op = this.armCompiler.constructMUL(rd, rs, rm, condOp);
              break;
            case 1048576:
              op = this.armCompiler.constructMULS(rd, rs, rm, condOp);
              break;
            case 2097152:
              op = this.armCompiler.constructMLA(rd, rn, rs, rm, condOp);
              break;
            case 3145728:
              op = this.armCompiler.constructMLAS(rd, rn, rs, rm, condOp);
              break;
            case 8388608:
              op = this.armCompiler.constructUMULL(rd, rn, rs, rm, condOp);
              break;
            case 9437184:
              op = this.armCompiler.constructUMULLS(rd, rn, rs, rm, condOp);
              break;
            case 10485760:
              op = this.armCompiler.constructUMLAL(rd, rn, rs, rm, condOp);
              break;
            case 11534336:
              op = this.armCompiler.constructUMLALS(rd, rn, rs, rm, condOp);
              break;
            case 12582912:
              op = this.armCompiler.constructSMULL(rd, rn, rs, rm, condOp);
              break;
            case 13631488:
              op = this.armCompiler.constructSMULLS(rd, rn, rs, rm, condOp);
              break;
            case 14680064:
              op = this.armCompiler.constructSMLAL(rd, rn, rs, rm, condOp);
              break;
            case 15728640:
              op = this.armCompiler.constructSMLALS(rd, rn, rs, rm, condOp);
              break;
          }
          op.writesPC = rd == this.PC;
        } else {
          var load = instruction & 1048576;
          var rd = (instruction & 61440) >> 12;
          var hiOffset = (instruction & 3840) >> 4;
          var loOffset = rm = instruction & 15;
          var h = instruction & 32;
          var s = instruction & 64;
          var w = instruction & 2097152;
          var i = instruction & 4194304;
          var address;
          if (i) {
            var immediate = loOffset | hiOffset;
            address = this.armCompiler.constructAddressingMode23Immediate(instruction, immediate, condOp);
          } else {
            address = this.armCompiler.constructAddressingMode23Register(instruction, rm, condOp);
          }
          address.writesPC = !!w && rn == this.PC;
          if ((instruction & 144) == 144) {
            if (load) {
              if (h) {
                if (s) {
                  op = this.armCompiler.constructLDRSH(rd, address, condOp);
                } else {
                  op = this.armCompiler.constructLDRH(rd, address, condOp);
                }
              } else {
                if (s) {
                  op = this.armCompiler.constructLDRSB(rd, address, condOp);
                }
              }
            } else if (!s && h) {
              op = this.armCompiler.constructSTRH(rd, address, condOp);
            }
          }
          op.writesPC = rd == this.PC || address.writesPC;
        }
        break;
      case 67108864:
      case 100663296:
        var rd = (instruction & 61440) >> 12;
        var load = instruction & 1048576;
        var b = instruction & 4194304;
        var i = instruction & 33554432;
        var address = function() {
          throw "Unimplemented memory access: 0x" + instruction.toString(16);
        };
        if (~instruction & 16777216) {
          instruction &= 4292870143;
        }
        if (i) {
          var rm = instruction & 15;
          var shiftType = instruction & 96;
          var shiftImmediate = (instruction & 3968) >> 7;
          if (shiftType || shiftImmediate) {
            var shiftOp = this.barrelShiftImmediate(shiftType, shiftImmediate, rm);
            address = this.armCompiler.constructAddressingMode2RegisterShifted(instruction, shiftOp, condOp);
          } else {
            address = this.armCompiler.constructAddressingMode23Register(instruction, rm, condOp);
          }
        } else {
          var offset = instruction & 4095;
          address = this.armCompiler.constructAddressingMode23Immediate(instruction, offset, condOp);
        }
        if (load) {
          if (b) {
            op = this.armCompiler.constructLDRB(rd, address, condOp);
          } else {
            op = this.armCompiler.constructLDR(rd, address, condOp);
          }
        } else {
          if (b) {
            op = this.armCompiler.constructSTRB(rd, address, condOp);
          } else {
            op = this.armCompiler.constructSTR(rd, address, condOp);
          }
        }
        op.writesPC = rd == this.PC || address.writesPC;
        break;
      case 134217728:
        var load = instruction & 1048576;
        var w = instruction & 2097152;
        var user = instruction & 4194304;
        var u = instruction & 8388608;
        var p = instruction & 16777216;
        var rs = instruction & 65535;
        var rn = (instruction & 983040) >> 16;
        var address;
        var immediate = 0;
        var offset = 0;
        var overlap = false;
        if (u) {
          if (p) {
            immediate = 4;
          }
          for (var m = 1, i = 0; i < 16; m <<= 1, ++i) {
            if (rs & m) {
              if (w && i == rn && !offset) {
                rs &= ~m;
                immediate += 4;
                overlap = true;
              }
              offset += 4;
            }
          }
        } else {
          if (!p) {
            immediate = 4;
          }
          for (var m = 1, i = 0; i < 16; m <<= 1, ++i) {
            if (rs & m) {
              if (w && i == rn && !offset) {
                rs &= ~m;
                immediate += 4;
                overlap = true;
              }
              immediate -= 4;
              offset -= 4;
            }
          }
        }
        if (w) {
          address = this.armCompiler.constructAddressingMode4Writeback(immediate, offset, rn, overlap);
        } else {
          address = this.armCompiler.constructAddressingMode4(immediate, rn);
        }
        if (load) {
          if (user) {
            op = this.armCompiler.constructLDMS(rs, address, condOp);
          } else {
            op = this.armCompiler.constructLDM(rs, address, condOp);
          }
          op.writesPC = !!(rs & 1 << 15);
        } else {
          if (user) {
            op = this.armCompiler.constructSTMS(rs, address, condOp);
          } else {
            op = this.armCompiler.constructSTM(rs, address, condOp);
          }
          op.writesPC = false;
        }
        break;
      case 167772160:
        var immediate = instruction & 16777215;
        if (immediate & 8388608) {
          immediate |= 4278190080;
        }
        immediate <<= 2;
        var link = instruction & 16777216;
        if (link) {
          op = this.armCompiler.constructBL(immediate, condOp);
        } else {
          op = this.armCompiler.constructB(immediate, condOp);
        }
        op.writesPC = true;
        op.fixedJump = true;
        break;
      case 201326592:
        break;
      case 234881024:
        if ((instruction & 251658240) == 251658240) {
          var immediate = instruction & 16777215;
          op = this.armCompiler.constructSWI(immediate, condOp);
          op.writesPC = false;
        }
        break;
      default:
        throw "Bad opcode: 0x" + instruction.toString(16);
    }
  }
  op.execMode = this.MODE_ARM;
  op.fixedJump = op.fixedJump || false;
  return op;
};
ARMCore.prototype.compileThumb = function(instruction) {
  var op = this.badOp(instruction & 65535);
  var cpu = this;
  var gprs = this.gprs;
  if ((instruction & 64512) == 16384) {
    var rm = (instruction & 56) >> 3;
    var rd = instruction & 7;
    switch (instruction & 960) {
      case 0:
        op = this.thumbCompiler.constructAND(rd, rm);
        break;
      case 64:
        op = this.thumbCompiler.constructEOR(rd, rm);
        break;
      case 128:
        op = this.thumbCompiler.constructLSL2(rd, rm);
        break;
      case 192:
        op = this.thumbCompiler.constructLSR2(rd, rm);
        break;
      case 256:
        op = this.thumbCompiler.constructASR2(rd, rm);
        break;
      case 320:
        op = this.thumbCompiler.constructADC(rd, rm);
        break;
      case 384:
        op = this.thumbCompiler.constructSBC(rd, rm);
        break;
      case 448:
        op = this.thumbCompiler.constructROR(rd, rm);
        break;
      case 512:
        op = this.thumbCompiler.constructTST(rd, rm);
        break;
      case 576:
        op = this.thumbCompiler.constructNEG(rd, rm);
        break;
      case 640:
        op = this.thumbCompiler.constructCMP2(rd, rm);
        break;
      case 704:
        op = this.thumbCompiler.constructCMN(rd, rm);
        break;
      case 768:
        op = this.thumbCompiler.constructORR(rd, rm);
        break;
      case 832:
        op = this.thumbCompiler.constructMUL(rd, rm);
        break;
      case 896:
        op = this.thumbCompiler.constructBIC(rd, rm);
        break;
      case 960:
        op = this.thumbCompiler.constructMVN(rd, rm);
        break;
    }
    op.writesPC = false;
  } else if ((instruction & 64512) == 17408) {
    var rm = (instruction & 120) >> 3;
    var rn = instruction & 7;
    var h1 = instruction & 128;
    var rd = rn | h1 >> 4;
    switch (instruction & 768) {
      case 0:
        op = this.thumbCompiler.constructADD4(rd, rm);
        op.writesPC = rd == this.PC;
        break;
      case 256:
        op = this.thumbCompiler.constructCMP3(rd, rm);
        op.writesPC = false;
        break;
      case 512:
        op = this.thumbCompiler.constructMOV3(rd, rm);
        op.writesPC = rd == this.PC;
        break;
      case 768:
        op = this.thumbCompiler.constructBX(rd, rm);
        op.writesPC = true;
        op.fixedJump = false;
        break;
    }
  } else if ((instruction & 63488) == 6144) {
    var rm = (instruction & 448) >> 6;
    var rn = (instruction & 56) >> 3;
    var rd = instruction & 7;
    switch (instruction & 1536) {
      case 0:
        op = this.thumbCompiler.constructADD3(rd, rn, rm);
        break;
      case 512:
        op = this.thumbCompiler.constructSUB3(rd, rn, rm);
        break;
      case 1024:
        var immediate = (instruction & 448) >> 6;
        if (immediate) {
          op = this.thumbCompiler.constructADD1(rd, rn, immediate);
        } else {
          op = this.thumbCompiler.constructMOV2(rd, rn, rm);
        }
        break;
      case 1536:
        var immediate = (instruction & 448) >> 6;
        op = this.thumbCompiler.constructSUB1(rd, rn, immediate);
        break;
    }
    op.writesPC = false;
  } else if (!(instruction & 57344)) {
    var rd = instruction & 7;
    var rm = (instruction & 56) >> 3;
    var immediate = (instruction & 1984) >> 6;
    switch (instruction & 6144) {
      case 0:
        op = this.thumbCompiler.constructLSL1(rd, rm, immediate);
        break;
      case 2048:
        op = this.thumbCompiler.constructLSR1(rd, rm, immediate);
        break;
      case 4096:
        op = this.thumbCompiler.constructASR1(rd, rm, immediate);
        break;
      case 6144:
        break;
    }
    op.writesPC = false;
  } else if ((instruction & 57344) == 8192) {
    var immediate = instruction & 255;
    var rn = (instruction & 1792) >> 8;
    switch (instruction & 6144) {
      case 0:
        op = this.thumbCompiler.constructMOV1(rn, immediate);
        break;
      case 2048:
        op = this.thumbCompiler.constructCMP1(rn, immediate);
        break;
      case 4096:
        op = this.thumbCompiler.constructADD2(rn, immediate);
        break;
      case 6144:
        op = this.thumbCompiler.constructSUB2(rn, immediate);
        break;
    }
    op.writesPC = false;
  } else if ((instruction & 63488) == 18432) {
    var rd = (instruction & 1792) >> 8;
    var immediate = (instruction & 255) << 2;
    op = this.thumbCompiler.constructLDR3(rd, immediate);
    op.writesPC = false;
  } else if ((instruction & 61440) == 20480) {
    var rd = instruction & 7;
    var rn = (instruction & 56) >> 3;
    var rm = (instruction & 448) >> 6;
    var opcode = instruction & 3584;
    switch (opcode) {
      case 0:
        op = this.thumbCompiler.constructSTR2(rd, rn, rm);
        break;
      case 512:
        op = this.thumbCompiler.constructSTRH2(rd, rn, rm);
        break;
      case 1024:
        op = this.thumbCompiler.constructSTRB2(rd, rn, rm);
        break;
      case 1536:
        op = this.thumbCompiler.constructLDRSB(rd, rn, rm);
        break;
      case 2048:
        op = this.thumbCompiler.constructLDR2(rd, rn, rm);
        break;
      case 2560:
        op = this.thumbCompiler.constructLDRH2(rd, rn, rm);
        break;
      case 3072:
        op = this.thumbCompiler.constructLDRB2(rd, rn, rm);
        break;
      case 3584:
        op = this.thumbCompiler.constructLDRSH(rd, rn, rm);
        break;
    }
    op.writesPC = false;
  } else if ((instruction & 57344) == 24576) {
    var rd = instruction & 7;
    var rn = (instruction & 56) >> 3;
    var immediate = (instruction & 1984) >> 4;
    var b = instruction & 4096;
    if (b) {
      immediate >>= 2;
    }
    var load = instruction & 2048;
    if (load) {
      if (b) {
        op = this.thumbCompiler.constructLDRB1(rd, rn, immediate);
      } else {
        op = this.thumbCompiler.constructLDR1(rd, rn, immediate);
      }
    } else {
      if (b) {
        op = this.thumbCompiler.constructSTRB1(rd, rn, immediate);
      } else {
        op = this.thumbCompiler.constructSTR1(rd, rn, immediate);
      }
    }
    op.writesPC = false;
  } else if ((instruction & 62976) == 46080) {
    var r = !!(instruction & 256);
    var rs = instruction & 255;
    if (instruction & 2048) {
      op = this.thumbCompiler.constructPOP(rs, r);
      op.writesPC = r;
      op.fixedJump = false;
    } else {
      op = this.thumbCompiler.constructPUSH(rs, r);
      op.writesPC = false;
    }
  } else if (instruction & 32768) {
    switch (instruction & 28672) {
      case 0:
        var rd = instruction & 7;
        var rn = (instruction & 56) >> 3;
        var immediate = (instruction & 1984) >> 5;
        if (instruction & 2048) {
          op = this.thumbCompiler.constructLDRH1(rd, rn, immediate);
        } else {
          op = this.thumbCompiler.constructSTRH1(rd, rn, immediate);
        }
        op.writesPC = false;
        break;
      case 4096:
        var rd = (instruction & 1792) >> 8;
        var immediate = (instruction & 255) << 2;
        var load = instruction & 2048;
        if (load) {
          op = this.thumbCompiler.constructLDR4(rd, immediate);
        } else {
          op = this.thumbCompiler.constructSTR3(rd, immediate);
        }
        op.writesPC = false;
        break;
      case 8192:
        var rd = (instruction & 1792) >> 8;
        var immediate = (instruction & 255) << 2;
        if (instruction & 2048) {
          op = this.thumbCompiler.constructADD6(rd, immediate);
        } else {
          op = this.thumbCompiler.constructADD5(rd, immediate);
        }
        op.writesPC = false;
        break;
      case 12288:
        if (!(instruction & 3840)) {
          var b = instruction & 128;
          var immediate = (instruction & 127) << 2;
          if (b) {
            immediate = -immediate;
          }
          op = this.thumbCompiler.constructADD7(immediate);
          op.writesPC = false;
        }
        break;
      case 16384:
        var rn = (instruction & 1792) >> 8;
        var rs = instruction & 255;
        if (instruction & 2048) {
          op = this.thumbCompiler.constructLDMIA(rn, rs);
        } else {
          op = this.thumbCompiler.constructSTMIA(rn, rs);
        }
        op.writesPC = false;
        break;
      case 20480:
        var cond = (instruction & 3840) >> 8;
        var immediate = instruction & 255;
        if (cond == 15) {
          op = this.thumbCompiler.constructSWI(immediate);
          op.writesPC = false;
        } else {
          if (instruction & 128) {
            immediate |= 4294967040;
          }
          immediate <<= 1;
          var condOp = this.conds[cond];
          op = this.thumbCompiler.constructB1(immediate, condOp);
          op.writesPC = true;
          op.fixedJump = true;
        }
        break;
      case 24576:
      case 28672:
        var immediate = instruction & 2047;
        var h = instruction & 6144;
        switch (h) {
          case 0:
            if (immediate & 1024) {
              immediate |= 4294965248;
            }
            immediate <<= 1;
            op = this.thumbCompiler.constructB2(immediate);
            op.writesPC = true;
            op.fixedJump = true;
            break;
          case 2048:
            break;
          case 4096:
            if (immediate & 1024) {
              immediate |= 4294966272;
            }
            immediate <<= 12;
            op = this.thumbCompiler.constructBL1(immediate);
            op.writesPC = false;
            break;
          case 6144:
            op = this.thumbCompiler.constructBL2(immediate);
            op.writesPC = true;
            op.fixedJump = false;
            break;
        }
        break;
      default:
        this.WARN("Undefined instruction: 0x" + instruction.toString(16));
    }
  } else {
    throw "Bad opcode: 0x" + instruction.toString(16);
  }
  op.execMode = this.MODE_THUMB;
  op.fixedJump = op.fixedJump || false;
  return op;
};

// os/arm/memory.js
var PAGE = 4096;
var align = (n) => Math.ceil(n / PAGE) * PAGE;
var MemoryFault = class extends Error {
  constructor(address) {
    super(`ARM memory fault at 0x${(address >>> 0).toString(16)}`);
    this.errno = 14;
  }
};
var Memory = class {
  constructor(limit = 128 * 1024 * 1024) {
    this.pages = /* @__PURE__ */ new Map();
    this.limit = limit;
  }
  map(address, length, flags2 = 3, merge = false) {
    if (!Number.isSafeInteger(address) || !Number.isSafeInteger(length) || address < 0 || length < 0 || address + length > 4294967296) throw new MemoryFault(address);
    const start = Math.floor(address / PAGE) * PAGE, end = align(address + length);
    let needed = 0;
    for (let p = start; p < end; p += PAGE) if (!this.pages.has(p)) needed++;
    if ((this.pages.size + needed) * PAGE > this.limit) throw Object.assign(new Error("ARM memory limit exceeded"), { errno: 12 });
    for (let p = start; p < end; p += PAGE) {
      const old = this.pages.get(p);
      if (!old) this.pages.set(p, { bytes: new Uint8Array(PAGE), arm: [], thumb: [], invalid: false, flags: flags2 });
      else {
        old.flags = merge ? old.flags | flags2 : flags2;
        this.invalidate(old);
      }
    }
    return address;
  }
  unmap(address, length) {
    for (let p = address; p < align(address + length); p += PAGE) {
      const old = this.pages.get(p);
      if (old) old.invalid = true;
      this.pages.delete(p);
    }
  }
  page(address, permission = 1) {
    const p = this.pages.get(Math.floor((address >>> 0) / PAGE) * PAGE);
    if (!p || !(p.flags & permission)) throw new MemoryFault(address);
    return p;
  }
  invalidate(page) {
    page.invalid = true;
    for (const [key, p] of this.pages) if (p === page) {
      this.pages.set(key, { ...page, arm: [], thumb: [], invalid: false });
      break;
    }
  }
  loadU8(a) {
    return this.page(a).bytes[a & PAGE - 1];
  }
  load8(a) {
    return this.loadU8(a) << 24 >> 24;
  }
  loadU16(a) {
    return this.loadU8(a) | this.loadU8(a + 1) << 8;
  }
  load16(a) {
    return this.loadU16(a) << 16 >> 16;
  }
  load32(a) {
    const b = a & ~3, shift = (a & 3) * 8;
    const n = this.loadU8(b) | this.loadU8(b + 1) << 8 | this.loadU8(b + 2) << 16 | this.loadU8(b + 3) << 24;
    return n >>> shift | n << 32 - shift;
  }
  store8(a, value) {
    const p = this.page(a, 2);
    p.bytes[a & PAGE - 1] = value;
    if (p.arm.length || p.thumb.length) this.invalidate(p);
  }
  store16(a, v) {
    a &= ~1;
    this.store8(a, v);
    this.store8(a + 1, v >>> 8);
  }
  store32(a, v) {
    a &= ~3;
    for (let i = 0; i < 4; i++) this.store8(a + i, v >>> 8 * i);
  }
  write(address, bytes, force = false) {
    for (let i = 0; i < bytes.length; ) {
      const a = address + i, p = this.pages.get(Math.floor(a / PAGE) * PAGE);
      if (!p || !force && !(p.flags & 2)) throw new MemoryFault(a);
      const n = Math.min(PAGE - a % PAGE, bytes.length - i);
      p.bytes.set(bytes.subarray(i, i + n), a % PAGE);
      if (p.arm.length || p.thumb.length) this.invalidate(p);
      i += n;
    }
  }
  read(address, size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 * 1024 || address + size > 4294967296) throw new MemoryFault(address);
    const out = new Uint8Array(size);
    for (let i = 0; i < size; ) {
      const a = address + i, p = this.page(a), n = Math.min(PAGE - a % PAGE, size - i);
      out.set(p.bytes.subarray(a % PAGE, a % PAGE + n), i);
      i += n;
    }
    return out;
  }
  string(address) {
    const bytes = [];
    for (let i = 0; i < 4096; i++) {
      const c = this.loadU8(address + i);
      if (!c) return new TextDecoder().decode(new Uint8Array(bytes));
      bytes.push(c);
    }
    throw Object.assign(new Error("ARM pathname is too long"), { errno: 36 });
  }
  wait() {
  }
  wait32() {
  }
  waitMul() {
  }
  waitMulti32() {
  }
  waitPrefetch() {
  }
  waitPrefetch32() {
  }
  waitSeq32() {
  }
};

// os/arm/elf.js
var fail2 = (message) => {
  throw new Error(`Cannot execute ARM ELF: ${message}`);
};
function parseELF(input2) {
  const bytes = input2 instanceof Uint8Array ? input2 : new Uint8Array(input2);
  if (bytes.length < 52) fail2("truncated ELF header");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, false) !== 2135247942) fail2("not an ELF file");
  if (bytes[4] !== 1 || bytes[5] !== 1 || bytes[6] !== 1) fail2("expected 32-bit little-endian ELF");
  if (v.getUint16(18, true) !== 40) fail2("expected an ARM executable (EM_ARM)");
  const type = v.getUint16(16, true);
  if (type !== 2 && type !== 3) fail2("expected ET_EXEC or ET_DYN");
  if (v.getUint32(36, true) & 1024) fail2("hard-float ABI requires an FPU; use -march=armv4t -mfloat-abi=soft");
  const entry = v.getUint32(24, true), phoff = v.getUint32(28, true);
  const phsize = v.getUint16(42, true), phnum = v.getUint16(44, true);
  if (v.getUint32(20, true) !== 1 || phsize !== 32 || !phnum || phnum > 1024 || phoff + phsize * phnum > bytes.length) fail2("invalid program header table");
  const segments = [];
  let interpreter = null, dynamic = false;
  for (let i = 0; i < phnum; i++) {
    const h = phoff + i * phsize, kind = v.getUint32(h, true);
    const offset = v.getUint32(h + 4, true), addr = v.getUint32(h + 8, true);
    const filesz = v.getUint32(h + 16, true), memsz = v.getUint32(h + 20, true), flags2 = v.getUint32(h + 24, true);
    if (kind === 2) dynamic = true;
    if (kind === 3) {
      if (interpreter !== null || filesz < 2 || filesz > 4096 || offset + filesz > bytes.length) fail2("invalid PT_INTERP");
      const path = bytes.subarray(offset, offset + filesz);
      if (path[path.length - 1] !== 0 || path.subarray(0, -1).includes(0) || path[0] !== 47) fail2("PT_INTERP must be an absolute, NUL-terminated path");
      interpreter = new TextDecoder().decode(path.subarray(0, -1));
    }
    if (kind !== 1) continue;
    const alignment = v.getUint32(h + 28, true);
    if (filesz > memsz || offset + filesz > bytes.length || addr + memsz > 1073741824 || alignment > 1 && ((alignment & alignment - 1) !== 0 || addr % alignment !== offset % alignment)) fail2("invalid or oversized load segment");
    segments.push({ offset, addr, filesz, memsz, flags: flags2, alignment });
  }
  if (!segments.some((s) => s.flags & 1 && (entry & ~1) >= s.addr && (entry & ~1) < s.addr + s.memsz)) fail2("entry point is not in an executable segment");
  return { bytes, type, entry, phoff, phsize, phnum, segments, interpreter, dynamic };
}
function getELFInterpreter(input2) {
  return parseELF(input2).interpreter;
}
function mapELF(memory, elf, preferredBase) {
  const base2 = elf.type === 3 ? preferredBase : 0;
  let end = 0, phdr = 0;
  for (const s of elf.segments) {
    const addr = base2 + s.addr;
    if (addr < PAGE || addr + s.memsz > 1073741824 || s.alignment > 1 && base2 % s.alignment) fail2("invalid relocated load segment");
    for (let p = Math.floor(addr / PAGE) * PAGE; s.memsz && p < align(addr + s.memsz); p += PAGE) {
      if (memory.pages.has(p)) fail2("executable and interpreter load segments overlap");
    }
  }
  for (const s of elf.segments) {
    const addr = base2 + s.addr;
    if (s.memsz) memory.map(addr, s.memsz, (s.flags & 4 ? 1 : 0) | (s.flags & 2 ? 2 : 0) | (s.flags & 1 ? 4 : 0), true);
    memory.write(addr, elf.bytes.subarray(s.offset, s.offset + s.filesz), true);
    if (elf.phoff >= s.offset && elf.phoff + elf.phsize * elf.phnum <= s.offset + s.filesz) phdr = addr + elf.phoff - s.offset;
    end = Math.max(end, addr + s.memsz);
  }
  return { base: base2, entry: base2 + elf.entry, phdr, end };
}
function loadELF(input2, { argv = ["/bin/program"], env = ["PATH=/bin:/usr/bin", "HOME=/home/user", "TERM=dumb"], random, interpreter } = {}) {
  const elf = parseELF(input2);
  if (!elf.interpreter && (elf.type === 3 || elf.dynamic)) fail2("PIE/dynamic executables require PT_INTERP; static PIE relocation is not supported");
  if (elf.interpreter && !interpreter) fail2(`missing interpreter ${elf.interpreter}; install it in the WOrS filesystem`);
  const memory = new Memory(), main = mapELF(memory, elf, 268435456);
  let loader = null;
  if (elf.interpreter) {
    const ld = parseELF(interpreter);
    if (ld.interpreter) fail2("the interpreter cannot request another interpreter");
    loader = mapELF(memory, ld, 536870912);
    if (!main.phdr) fail2("dynamic executable program headers must be in a load segment");
  }
  const stackTop = 2146435072;
  memory.map(stackTop - 1024 * 1024, 1024 * 1024, 3);
  let sp = stackTop;
  const pushBytes = (b) => {
    sp -= b.length;
    if (sp < stackTop - 1024 * 1024) fail2("arguments exceed the stack size");
    memory.write(sp, b);
    return sp;
  };
  const pushString = (s) => pushBytes(new TextEncoder().encode(String(s) + "\0"));
  const argPointers = argv.map(pushString), envPointers = env.map(pushString);
  const platform = pushString("v4l"), execfn = pushString(argv[0] || "/bin/program");
  const entropy = new Uint8Array(16);
  if (random) random(entropy);
  const randomPtr = pushBytes(entropy);
  const aux = [3, main.phdr, 4, elf.phsize, 5, elf.phnum, 6, PAGE, 7, loader?.base || 0, 8, 0, 9, main.entry, 11, 1e3, 12, 1e3, 13, 1e3, 14, 1e3, 15, platform, 16, 0, 17, 100, 23, 0, 25, randomPtr, 31, execfn, 0, 0];
  const words = [argv.length, ...argPointers, 0, ...envPointers, 0, ...aux];
  sp = Math.floor((sp - words.length * 4) / 16) * 16;
  if (sp < stackTop - 1024 * 1024) fail2("arguments exceed the stack size");
  words.forEach((word, i) => memory.store32(sp + i * 4, word));
  return {
    memory,
    entry: loader ? loader.entry : main.entry,
    sp,
    brk: align(main.end),
    segments: elf.segments.map((s) => ({ ...s, addr: main.base + s.addr })),
    interpreter: elf.interpreter,
    loadBias: main.base
  };
}

// os/arm/linux.js
var error = (errno, message) => Object.assign(new Error(message || `errno ${errno}`), { errno });
var normalize = (path, cwd2) => {
  const out = [];
  for (const s of (path.startsWith("/") ? path : cwd2 + "/" + path).split("/")) {
    if (s === "..") out.pop();
    else if (s && s !== ".") out.push(s);
  }
  return "/" + out.join("/");
};
var Linux = class {
  constructor(image, { fs: fs2, cwd: cwd2 = "/home/user", stdin = "", stdout = () => {
  }, stderr = () => {
  }, pid: pid2 = 42, path = "/bin/program", signal } = {}) {
    this.memory = image.memory;
    this.fs = fs2;
    this.cwd = cwd2;
    this.pid = pid2;
    this.path = path;
    this.signal = signal;
    this.initialBrk = this.brk = image.brk;
    this.mapTop = 1073741824;
    this.tls = 0;
    this.exited = false;
    this.exitCode = 0;
    this.unsupported = /* @__PURE__ */ new Set();
    this.outputBytes = 0;
    this.stdout = stdout;
    this.stderr = stderr;
    this.fds = /* @__PURE__ */ new Map([
      [0, { kind: "stdin", bytes: typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin, pos: 0, flags: 0 }],
      [1, { kind: "stdout", flags: 1 }],
      [2, { kind: "stderr", flags: 1 }]
    ]);
  }
  fd(n) {
    if (!this.fds.has(n)) throw error(9);
    return this.fds.get(n);
  }
  allocate(fd, min = 3) {
    let n = min;
    while (this.fds.has(n)) n++;
    if (n >= 1024) throw error(24);
    this.fds.set(n, fd);
    return n;
  }
  pathname(ptr, dir = -100) {
    const s = this.memory.string(ptr);
    if (!s) throw error(2);
    const cwd2 = s.startsWith("/") || dir === -100 ? this.cwd : this.fd(dir).path;
    return normalize(s, cwd2);
  }
  async stat(path) {
    if (path === "/dev/null") return { type: "device", size: 0 };
    const st = await this.fs.stat(path);
    if (!st) throw error(2);
    return st;
  }
  async open(path, flags2) {
    if (path === "/dev/null") return this.allocate({ kind: "null", flags: flags2, path, pos: 0 });
    let st = await this.fs.stat(path);
    if (!st && !(flags2 & 64)) throw error(2);
    if (st && flags2 & 64 && flags2 & 128) throw error(17);
    if (!st) {
      await this.fs.write(path, new Uint8Array());
      st = { type: "file", size: 0 };
    }
    if (st.type === "dir") {
      if (flags2 & 3) throw error(21);
      return this.allocate({ kind: "dir", path, flags: flags2, pos: 0 });
    }
    if (flags2 & 65536) throw error(20);
    const bytes = flags2 & 512 && flags2 & 3 ? new Uint8Array() : new Uint8Array(await (await this.fs.readBlob(path)).arrayBuffer());
    if (flags2 & 512 && flags2 & 3) await this.fs.write(path, bytes);
    return this.allocate({ kind: "file", path, bytes, flags: flags2, pos: flags2 & 1024 ? bytes.length : 0 });
  }
  async read(fdno, address, count) {
    const fd = this.fd(fdno);
    if (count > 16 * 1024 * 1024) throw error(22);
    if (fd.kind === "null") return 0;
    if (!fd.bytes || (fd.flags & 3) === 1) throw error(fd.kind === "dir" ? 21 : 9);
    const bytes = fd.bytes.subarray(fd.pos, fd.pos + count);
    this.memory.write(address, bytes);
    fd.pos += bytes.length;
    return bytes.length;
  }
  async write(fdno, address, count) {
    const fd = this.fd(fdno), bytes = this.memory.read(address, count);
    if (fd.kind === "null") return count;
    if (fd.kind === "stdout" || fd.kind === "stderr") {
      this.outputBytes += count;
      if (this.outputBytes > 4 * 1024 * 1024) throw error(27, "ARM output exceeds 4 MiB");
      (fd.kind === "stdout" ? this.stdout : this.stderr)(bytes);
      return count;
    }
    if (fd.kind !== "file" || !(fd.flags & 3)) throw error(9);
    if (fd.flags & 1024) fd.pos = fd.bytes.length;
    if (fd.pos + count > 16 * 1024 * 1024) throw error(27);
    const data = new Uint8Array(Math.max(fd.pos + count, fd.bytes.length));
    data.set(fd.bytes);
    data.set(bytes, fd.pos);
    await this.fs.write(fd.path, data);
    fd.bytes = data;
    fd.pos += count;
    return count;
  }
  async writeStat(address, st, wide = true) {
    const b = new Uint8Array(wide ? 104 : 64), d = new DataView(b.buffer);
    const mode = st.type === "dir" ? 16877 : st.type === "device" ? 8630 : 33261;
    const size = st.size || 0, time = Math.floor((Date.parse(st.mtime) || Date.now()) / 1e3);
    const u32 = (o, n) => d.setUint32(o, n, true);
    if (wide) {
      u32(0, 1);
      u32(12, 1);
      u32(16, mode);
      u32(20, 1);
      u32(24, 1e3);
      u32(28, 1e3);
      u32(48, size);
      u32(56, PAGE);
      u32(64, Math.ceil(size / 512));
      u32(72, time);
      u32(80, time);
      u32(88, time);
      u32(96, 1);
    } else {
      u32(0, 1);
      u32(4, 1);
      d.setUint16(8, mode, true);
      d.setUint16(10, 1, true);
      d.setUint16(12, 1e3, true);
      d.setUint16(14, 1e3, true);
      u32(20, size);
      u32(24, PAGE);
      u32(28, Math.ceil(size / 512));
      u32(32, time);
      u32(40, time);
      u32(48, time);
    }
    this.memory.write(address, b);
    return 0;
  }
  async fstat(fdno, address, wide) {
    const fd = this.fd(fdno);
    const st = fd.kind === "file" || fd.kind === "dir" ? await this.stat(fd.path) : { type: "device", size: 0 };
    return this.writeStat(address, st, wide);
  }
  async syscall(number, registers) {
    const a = Array.from(registers.slice(0, 7), (x) => x >>> 0), m = this.memory;
    const signed = (n) => n | 0;
    try {
      switch (number) {
        case 1:
        case 248:
          this.exited = true;
          this.exitCode = a[0] & 255;
          return 0;
        case 3:
          return await this.read(a[0], a[1], a[2]);
        case 4:
          return await this.write(a[0], a[1], a[2]);
        case 5:
          return await this.open(this.pathname(a[0]), a[1]);
        case 8:
          return await this.open(this.pathname(a[0]), 64 | 512 | 1);
        case 6:
          this.fd(a[0]);
          this.fds.delete(a[0]);
          return 0;
        case 10:
        case 40: {
          const path = this.pathname(a[0]), st = await this.stat(path);
          if (number === 10 && st.type === "dir") throw error(21);
          if (number === 40 && st.type !== "dir") throw error(20);
          await this.fs.rm(path);
          return 0;
        }
        case 12: {
          const path = this.pathname(a[0]);
          if ((await this.stat(path)).type !== "dir") throw error(20);
          this.cwd = path;
          return 0;
        }
        case 19: {
          const fd = this.fd(a[0]);
          if (fd.kind !== "file") throw error(29);
          const base2 = a[2] === 0 ? 0 : a[2] === 1 ? fd.pos : a[2] === 2 ? fd.bytes.length : -1;
          if (base2 < 0 || base2 + signed(a[1]) < 0) throw error(22);
          return fd.pos = base2 + signed(a[1]);
        }
        case 20:
        case 224:
        case 256:
          return this.pid;
        case 24:
        case 47:
        case 49:
        case 50:
        case 199:
        case 200:
        case 201:
        case 202:
          return 1e3;
        case 33:
        case 334:
          await this.stat(this.pathname(a[number === 33 ? 0 : 1], number === 33 ? -100 : signed(a[0])));
          return 0;
        case 38:
          await this.fs.move(this.pathname(a[0]), this.pathname(a[1]));
          return 0;
        case 39:
          await this.fs.mkdir(this.pathname(a[0]));
          return 0;
        case 41:
          return this.allocate(this.fd(a[0]));
        case 45: {
          if (!a[0]) return this.brk;
          if (a[0] < this.initialBrk || a[0] > 805306368) return this.brk;
          try {
            if (a[0] > this.brk) m.map(align(this.brk), align(a[0]) - align(this.brk), 3);
          } catch {
            return this.brk;
          }
          return this.brk = a[0];
        }
        case 54:
          this.fd(a[0]);
          throw error(25);
        // No host terminal ioctls.
        case 55:
        case 221:
          if (a[1] === 0 || a[1] === 1030) return this.allocate(this.fd(a[0]), a[2]);
          if (a[1] === 3) return this.fd(a[0]).flags;
          if (a[1] === 1 || a[1] === 2) {
            this.fd(a[0]);
            return 0;
          }
          if (a[1] === 4) {
            this.fd(a[0]).flags = this.fd(a[0]).flags & 3 | a[2] & ~3;
            return 0;
          }
          throw error(22);
        case 60: {
          const old = this.umask ?? 18;
          this.umask = a[0] & 511;
          return old;
        }
        case 63: {
          const fd = this.fd(a[0]);
          if (a[1] >= 1024) throw error(9);
          this.fds.set(a[1], fd);
          return a[1];
        }
        case 64:
          return 1;
        case 78: {
          const now = Date.now();
          if (a[0]) {
            m.store32(a[0], Math.floor(now / 1e3));
            m.store32(a[0] + 4, now % 1e3 * 1e3);
          }
          if (a[1]) m.write(a[1], new Uint8Array(8));
          return 0;
        }
        case 85:
        case 332: {
          const offset = number === 85 ? 0 : 1, path = this.pathname(a[offset]);
          if (path !== "/proc/self/exe") throw error(22);
          const bytes = new TextEncoder().encode(this.path).subarray(0, a[offset + 2]);
          m.write(a[offset + 1], bytes);
          return bytes.length;
        }
        case 91:
          if (a[0] % PAGE || !a[1]) throw error(22);
          m.unmap(a[0], a[1]);
          return 0;
        case 106:
        case 107:
        case 195:
        case 196:
          return await this.writeStat(a[1], await this.stat(this.pathname(a[0])), number >= 195);
        case 108:
        case 197:
          return await this.fstat(a[0], a[1], number === 197);
        case 118:
        case 148:
          this.fd(a[0]);
          return 0;
        case 122: {
          const fields = ["Linux", "wors", "6.1.0-wors", "#1 QuickJS/WASM ARMv4T user emulator", "armv4tl", "(none)"];
          const data = new Uint8Array(65 * fields.length);
          fields.forEach((s, i) => data.set(new TextEncoder().encode(s).subarray(0, 64), i * 65));
          m.write(a[0], data);
          return 0;
        }
        case 125: {
          if (a[0] % PAGE) throw error(22);
          for (let p = a[0]; p < align(a[0] + a[1]); p += PAGE) if (!m.pages.has(p)) throw error(12);
          for (let p = a[0]; p < align(a[0] + a[1]); p += PAGE) m.pages.get(p).flags = a[2] & 7;
          return 0;
        }
        case 140: {
          const fd = this.fd(a[0]);
          if (fd.kind !== "file") throw error(29);
          if (signed(a[1]) !== (signed(a[2]) < 0 ? -1 : 0)) throw error(75);
          const base2 = a[4] === 0 ? 0 : a[4] === 1 ? fd.pos : a[4] === 2 ? fd.bytes.length : -1;
          const pos = base2 + signed(a[2]);
          if (base2 < 0 || pos < 0) throw error(22);
          m.store32(a[3], pos);
          m.store32(a[3] + 4, 0);
          fd.pos = pos;
          return 0;
        }
        case 145:
        case 146: {
          if (a[2] > 1024) throw error(22);
          let count = 0;
          for (let i = 0; i < a[2]; i++) {
            const addr = m.load32(a[1] + i * 8) >>> 0, len = m.load32(a[1] + i * 8 + 4) >>> 0;
            const n = await (number === 145 ? this.read(a[0], addr, len) : this.write(a[0], addr, len));
            count += n;
            if (n < len) break;
          }
          return count;
        }
        case 162: {
          const ms = m.load32(a[0]) * 1e3 + m.load32(a[0] + 4) / 1e6;
          if (ms < 0 || ms > 1e3) throw error(22);
          await new Promise((resolve) => setTimeout(resolve, ms));
          return 0;
        }
        case 180: {
          const fd = this.fd(a[0]);
          if (fd.kind !== "file") throw error(29);
          if ((fd.flags & 3) === 1) throw error(9);
          if (a[2] > 16 * 1024 * 1024 || signed(a[5]) < 0) throw error(22);
          const offset = a[4] + a[5] * 4294967296;
          const bytes = fd.bytes.subarray(offset, offset + a[2]);
          m.write(a[1], bytes);
          return bytes.length;
        }
        case 183: {
          const bytes = new TextEncoder().encode(this.cwd + "\0");
          if (bytes.length > a[1]) throw error(34);
          m.write(a[0], bytes);
          return bytes.length;
        }
        case 191:
          if (a[0] > 15) throw error(22);
          m.store32(a[1], a[0] === 3 ? 1024 * 1024 : 2147483647);
          m.store32(a[1] + 4, 2147483647);
          return 0;
        case 192: {
          if (!a[1] || a[1] > 64 * 1024 * 1024) throw error(12);
          const size = align(a[1]), fixed = !!(a[3] & 16);
          const addr = fixed ? a[0] : align(this.mapTop);
          if (addr % PAGE || addr < PAGE || addr + size > 1879048192) throw error(22);
          let bytes;
          if (!(a[3] & 32)) {
            const fd = this.fd(a[4]);
            if (!fd.bytes) throw error(19);
            bytes = fd.bytes.subarray(a[5] * PAGE, a[5] * PAGE + size);
          }
          if (fixed) m.unmap(addr, size);
          m.map(addr, size, a[2] & 7);
          if (bytes) m.write(addr, bytes, true);
          if (!fixed) this.mapTop = addr + size;
          return addr;
        }
        case 263: {
          const ms = a[0] === 0 ? Date.now() : performance.now();
          m.store32(a[1], Math.floor(ms / 1e3));
          m.store32(a[1] + 4, Math.floor(ms % 1e3 * 1e6));
          return 0;
        }
        case 322:
          return await this.open(this.pathname(a[1], signed(a[0])), a[2]);
        case 327:
          if (a[3] & ~256) throw error(22);
          return await this.writeStat(a[2], await this.stat(this.pathname(a[1], signed(a[0]))), true);
        case 384: {
          if (a[1] > 16 * 1024 * 1024) throw error(22);
          const b = new Uint8Array(a[1]);
          for (let i = 0; i < b.length; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536));
          m.write(a[0], b);
          return b.length;
        }
        case 983042:
          return 0;
        // cacheflush: stores already invalidate the instruction cache.
        case 983045:
          this.tls = a[0];
          return 0;
        default:
          this.unsupported.add(number);
          return -38;
      }
    } catch (e) {
      const errno = e.errno || { 400: 22, 403: 13, 404: 2, 409: 39, 507: 28 }[e.status] || 5;
      return -errno;
    }
  }
};

// os/arm/run.js
async function runARM(bytes, options = {}) {
  const interpreterPath = getELFInterpreter(bytes);
  let interpreter;
  if (interpreterPath) {
    try {
      if (!options.fs) throw new Error("no filesystem adapter was supplied");
      interpreter = new Uint8Array(await (await options.fs.readBlob(interpreterPath)).arrayBuffer());
    } catch (error2) {
      throw new Error(`Cannot execute ARM ELF: cannot read interpreter ${interpreterPath}: ${error2.message || error2}`);
    }
  }
  const image = loadELF(bytes, {
    argv: [options.path || "/bin/program", ...options.args || []],
    env: options.env,
    random: (array) => crypto.getRandomValues(array),
    interpreter
  });
  const linux = new Linux(image, options), cpu = new ARMCore();
  cpu.mmu = image.memory;
  let pending2 = null;
  const swi = (immediate) => {
    pending2 = immediate >= 9437184 ? immediate - 9437184 : cpu.gprs[7] >>> 0;
  };
  cpu.irq = { clear() {
  }, updateTimers() {
  }, testIRQ() {
  }, swi, swi32: swi };
  cpu.fetchPage = function(address) {
    this.page = this.mmu.page(address, 4);
    this.pageMask = 4095;
  };
  cpu.resetCPU(image.entry & ~1);
  cpu.switchMode(cpu.MODE_USER);
  cpu.switchExecMode(image.entry & 1);
  cpu.gprs[15] = (image.entry & ~1) + cpu.instructionWidth;
  cpu.gprs[13] = image.sp;
  image.memory.map(4294901760, 65536, 5);
  image.memory.write(4294905852, new Uint8Array([5, 0, 0, 0]), true);
  const started = performance.now();
  let instructions = 0;
  const maxInstructions = options.maxInstructions ?? 5e7;
  while (!linux.exited) {
    if (options.signal?.aborted) throw new Error("ARM program interrupted");
    if (performance.now() - started > (options.timeoutMs ?? 3e4)) throw new Error("ARM program exceeded its time limit");
    for (let n = 0; n < 2e3 && !linux.exited; n++) {
      if (++instructions > maxInstructions) throw new Error("ARM program exceeded its instruction limit");
      const pc = cpu.gprs[15] - cpu.instructionWidth >>> 0;
      if (pc === 4294905824 || pc === 4294905792 || pc === 4294905760) {
        if (pc === 4294905824) cpu.gprs[0] = linux.tls;
        if (pc === 4294905792) {
          const equal = image.memory.load32(cpu.gprs[2]) === cpu.gprs[0];
          if (equal) image.memory.store32(cpu.gprs[2], cpu.gprs[1]);
          cpu.gprs[0] = equal ? 0 : -1;
          cpu.cpsrC = equal;
        }
        const lr = cpu.gprs[14];
        cpu.switchExecMode(lr & 1);
        cpu.gprs[15] = (lr & ~1) + cpu.instructionWidth;
        cpu.instruction = null;
      } else {
        try {
          image.memory.page(pc, 4);
          if (cpu.instruction?.page.invalid) cpu.instruction = null;
          cpu.step();
        } catch (error2) {
          throw new Error(`ARM fault at 0x${pc.toString(16)}: ${error2.message || error2}`);
        }
      }
      if (pending2 !== null) {
        const number = pending2;
        pending2 = null;
        cpu.gprs[0] = await linux.syscall(number, cpu.gprs);
      }
    }
    if (!linux.exited) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { exitCode: linux.exitCode, instructions, unsupportedSyscalls: [...linux.unsupported] };
}

// os/run.js
var isWasm = (bytes) => bytes[0] === 0 && bytes[1] === 97 && bytes[2] === 115 && bytes[3] === 109;
var STATUS2 = { 403: "Forbidden", 404: "Not Found", 409: "Conflict", 415: "Unsupported Media Type", 424: "Failed Dependency", 501: "Not Implemented" };
function runWorker(script, job2, { signal, stdout = () => {
}, stderr = () => {
} } = {}) {
  const Worker = globalThis.Worker || globalThis.__browser?.Worker;
  if (!Worker) throw Object.assign(new Error("this browser has no Web Workers"), { status: 501, statusText: "Not Implemented" });
  const worker = new Worker(new URL(script, base).href, { type: "module" });
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const stop = () => {
      worker.terminate();
      reject(Object.assign(new Error("interrupted"), { interrupted: true }));
    };
    if (signal) {
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop);
    }
    worker.onmessage = (event) => {
      const m = event.data;
      if (m.type === "stdout") stdout(m.blob || m.text);
      else if (m.type === "stderr") stderr(m.text);
      else if (m.type === "exit") resolve({ ...m, exitCode: m.code, ms: performance.now() - t0 });
      else if (m.type === "error") reject(Object.assign(new Error(m.message), m.status ? { status: m.status, statusText: STATUS2[m.status] || "" } : {}));
    };
    worker.onerror = (event) => reject(new Error(`${script} failed: ${event.message || "it did not start"}`));
    worker.postMessage({ prefix, ...job2 });
  }).finally(() => worker.terminate());
}
function runWASI({ path, argv, env = {}, cwd: cwd2 = "/home/user", home = "/home/user", stdin = "", binary = false, ...io }) {
  return runWorker("os/wasi/worker.js", {
    path,
    argv,
    cwd: cwd2,
    home,
    stdin,
    binary,
    env: { HOME: home, USER: "user", PWD: cwd2, PATH: "/bin:/usr/bin", LANG: "C.UTF-8", TERM: "dumb", ...env }
  }, io);
}
function runNode({ script, args: args2 = [], cwd: cwd2 = "/home/user", env = {}, ...io }) {
  return runWorker("os/node/worker.js", { script, args: args2, cwd: cwd2, env }, io);
}

// os/chat/store.js
var CHAT = "/home/user/Chat";
var OUTBOX = `${CHAT}/.outbox`;
var STATUS3 = `${CHAT}/.status.json`;
var CONFIG = "/home/user/.config/chat";
var PEOPLE = `${CONFIG}/people.json`;
var accountFile = (backend) => `${CONFIG}/${backend}.json`;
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
function slug2(name) {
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
  const store = {
    readJson,
    writeJson,
    folder,
    lock,
    people: () => readJson(PEOPLE, []),
    account: (backend) => readJson(accountFile(backend), null),
    saveAccount: (backend, account) => fs2.write(accountFile(backend), `${JSON.stringify(account, null, 2)}
`, { parents: true, secret: true }),
    // its private key
    status: () => readJson(STATUS3, null).catch(() => null),
    /** Changes people.json. `fn` gets the list and may change it; what it returns is the answer. */
    updatePeople: (fn) => lock(async () => {
      const people = await store.people();
      const before = JSON.stringify(people);
      const answer2 = await fn(people);
      if (JSON.stringify(people) !== before) await writeJson(PEOPLE, people);
      return answer2;
    }),
    /** An id no one else on this backend has, so each person gets their own folder. */
    freeId(people, name, backend) {
      const base2 = slug2(name);
      let id = base2;
      for (let i = 2; people.some((p) => p.id === id && p.backend === backend); i++) id = `${base2}-${i}`;
      return id;
    },
    /** Adds someone by address, or accepts them if they were already waiting. `parsed` is the backend's parse(address). */
    async add(backend, parsed, name) {
      const mine = (p) => p.backend === backend && p.key === parsed.key;
      const known = (await store.people()).find(mine);
      if (known && known.state === "request") return store.accept(known, name, parsed.address);
      return store.updatePeople((people) => {
        const there = people.find(mine);
        if (there) throw problem(409, there.state === "blocked" ? `You blocked this address, as ${there.name}. Unblock it first.` : `You already have this address, as ${there.name}.`);
        const clean = oneLine(name || "") || parsed.short;
        const person = { id: store.freeId(people, clean, backend), name: clean, backend, key: parsed.key, address: parsed.address, state: "accepted", checked: false, unread: 0 };
        people.push(person);
        return person;
      });
    },
    /** Lets a stranger in under the name you give them. Their folder is renamed to match. */
    accept: (person, name, address) => store.updatePeople(async (people) => {
      const p = people.find(same(person));
      if (!p) throw problem(404, "They are no longer waiting.");
      const clean = oneLine(name || "") || p.name;
      const id = store.freeId(people.filter((x) => x !== p), clean, p.backend);
      if (id !== p.id) {
        try {
          await fs2.move(folder(p), folder({ ...p, id }));
        } catch (e) {
          if (!missing(e)) throw e;
        }
      }
      Object.assign(p, { id, name: clean, state: "accepted" }, address ? { address } : {});
      delete p.waiting;
      return p;
    }),
    /**
     * Forgets someone, what was said, and what hadn't gone yet: left in the outbox, it would go
     * to the next person given that name. If they write again they are a stranger again.
     */
    forget: (person) => store.updatePeople(async (people) => {
      const i = people.findIndex(same(person));
      if (i < 0) return;
      for (const item of await store.outbox()) if (await store.find(item.to).then(same(person), () => false)) await store.unqueue(item.id);
      try {
        await fs2.rm(folder(person), { recursive: true });
      } catch (e) {
        if (!missing(e)) throw e;
      }
      people.splice(i, 1);
    }),
    update: (person, patch) => store.updatePeople((people) => {
      const p = people.find(same(person));
      if (p) Object.assign(p, patch);
      return p;
    }),
    /** The last `count` messages, oldest first. */
    async messages(person, count = 200) {
      let out = [];
      for (const day of await days(person)) {
        out = [...parse2(await readDay(`${folder(person)}/${day}`)), ...out];
        if (out.length >= count) break;
      }
      return out.map((m, i) => [m, i]).sort(([a, i], [b, j]) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || i - j).map(([m]) => m).slice(-count);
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
      const hits = (await store.people()).filter((p) => p.state !== "request" && (`${p.backend}/${p.id}` === want || p.id === want || p.name.toLowerCase() === want || p.address === said));
      if (!hits.length) throw problem(404, `Nobody called "${oneLine(said)}" in Chat.`);
      if (hits.length > 1) throw problem(300, `More than one fits: ${hits.map((p) => `${p.backend}/${p.id}`).join(", ")}. Say which.`);
      return hits[0];
    },
    /** Queues a message. The service sends it, now or as soon as it can. */
    async queue(person, text) {
      const clean = cleanText(text).trimEnd();
      if (!clean.trim()) throw problem(400, "There is nothing to send.");
      if (person.state !== "accepted") throw problem(403, person.state === "blocked" ? `You blocked ${person.name}.` : `Accept ${person.name} first.`);
      const item = { to: `${person.backend}/${person.id}`, text: clean, at: (/* @__PURE__ */ new Date()).toISOString(), state: "waiting" };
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
      const item = (await store.outbox()).find((x) => x.id === id);
      if (item) await store.saveOutbox({ id, to: item.to, text: item.text, at: item.at, state: "waiting" });
    }
  };
  return store;
}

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
    install: {
      gh: "keeweb/keeweb",
      ref: "ddd73ad740ee2a51c8c4bfb7b4617db5e076f3f3",
      entry: "wors.html",
      // KeeWeb won't start in a frame unless its config says so, and every WOrS window is a frame.
      add: {
        "wors.html": '<!DOCTYPE html><title>KeeWeb</title><script>location.replace("index.html?config=wors.json")<\/script>',
        "wors.json": '{"settings":{"allowIframes":true}}'
      }
    }
  },
  {
    name: "Luckysheet",
    icon: "\u{1F4CA}",
    category: "Office",
    license: "MIT",
    size: "10.6 MB",
    desc: "An Excel-like spreadsheet: formulas, charts, pivot tables, conditional formatting. Opens on a demo workbook; your edits stay in its local cache. (For .xlsx, .ods and .csv files in your filesystem, use the built-in Sheets.)",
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
  constructor(status2, statusText2, message) {
    super(`${status2} ${statusText2}: ${message}`);
    this.status = status2;
    this.statusText = statusText2;
  }
};
var slugOf2 = (app) => app.slug || app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
var trimSlashes = (p) => String(p || "").replace(/^\/+|\/+$/g, "");
function sourceId(src) {
  const path = trimSlashes(src.path);
  return src.gh ? `gh:${src.gh}@${src.ref}${path ? "/" + path : ""}` : `npm:${src.npm}@${src.version}${path ? "/" + path : ""}`;
}
function sourceUrl(src) {
  const path = trimSlashes(src.path);
  return src.gh ? `https://github.com/${src.gh}/tree/${src.ref}${path ? "/" + path : ""}` : `https://www.npmjs.com/package/${src.npm}/v/${src.version}`;
}
async function getJson(url2, what) {
  let r;
  try {
    r = await fetch(url2);
  } catch (e) {
    throw new InstallError(503, "Service Unavailable", `couldn't reach ${new URL(url2).host} for ${what} (are you offline?)`);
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
  const kind = src.gh ? "gh" : "npm";
  const name = src.gh || src.npm;
  const ref = src.gh ? src.ref : src.version;
  const pick2 = (all) => all.filter((f) => f.path.startsWith(pre)).map((f) => ({ ...f, rel: f.path.slice(pre.length) })).filter((f) => wanted(f.rel, src));
  const jsd = (p) => `${JSDELIVR}/${kind}/${name}@${ref}/${enc(p)}`;
  const raw = (p) => `${GITHUB_RAW}/${src.gh}/${ref}/${enc(p)}`;
  try {
    const j = await getJson(`${JSDELIVR_DATA}/${kind}/${name}@${ref}?structure=flat`, `the file list of ${name}@${ref}`);
    const files3 = pick2(j.files.map((f) => ({ path: f.name.replace(/^\//, ""), size: f.size })));
    return { via: "jsDelivr", files: files3.map((f) => ({ path: f.rel, size: f.size, urls: src.gh ? [jsd(f.path), raw(f.path)] : [jsd(f.path)] })) };
  } catch (e) {
    if (!src.gh || e.status !== 403) throw e;
  }
  const tree = await getJson(`${GITHUB_API}/repos/${src.gh}/git/trees/${ref}?recursive=1`, `the file tree of ${src.gh}@${ref.slice(0, 12)}`);
  if (tree.truncated) throw new InstallError(507, "Insufficient Storage", `${src.gh} has too many files for GitHub to list in one go`);
  const files2 = pick2(tree.tree.filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size || 0 })));
  return { via: "GitHub", files: files2.map((f) => ({ path: f.rel, size: f.size, urls: [raw(f.path)] })) };
}
async function download2(file) {
  let last;
  for (const url2 of file.urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetch(url2);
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
async function install2(app, { bundled = true, onProgress = () => {
}, concurrency = 6 } = {}) {
  const src = app.install;
  const slug3 = slugOf2(app);
  const root = `/apps/${slug3}`;
  const entry = trimSlashes(src.entry || "index.html");
  const { via, files: files2 } = await listFiles(src);
  if (!files2.length) throw new InstallError(404, "Not Found", `no files at ${sourceId(src)}`);
  const add = Object.entries(src.add || {});
  if (!files2.some((f) => f.path === entry) && !add.some(([p]) => p === entry)) throw new InstallError(404, "Not Found", `${entry} isn't in ${sourceId(src)}, so there's nothing to open`);
  const totalBytes = files2.reduce((a, f) => a + f.size, 0);
  const progress = { done: 0, total: files2.length, bytes: 0, totalBytes, file: "", via };
  onProgress({ ...progress });
  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  const queue = files2.slice();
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
    await Promise.all(Array.from({ length: Math.min(concurrency, files2.length) }, worker));
    for (const [p, body] of add) await fs.write(`${root}/${p}`, body, { parents: true });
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
    bundled,
    isolated: true,
    // its own origin, where WOrS can give it one (docs/app-isolation.md)
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB (${fmtBytes(totalBytes)} of app, the rest is WOrS)` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString(),
    description: app.desc,
    store: { id: slug3, source: sourceId(src), url: sourceUrl(src), license: app.license, via, files: files2.length, bytes: totalBytes }
  };
  await fs.write(`/apps/${slug3}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug3}.wapp`;
}

// apps/terminal/terminal.js
sdk_default.applyTheme("terminal");
var term = document.getElementById("term");
var cwd = sdk_default.args.cwd || "/home/user";
var host = "wors";
var showHttp = localStorage.getItem("wors-term-http") !== "off";
var hist = JSON.parse(localStorage.getItem("wors-term-history") || "[]");
var histPos = hist.length;
var busy = false;
var jobController = null;
var capture = null;
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "c" && jobController) {
    e.preventDefault();
    jobController.abort();
  }
});
function print(text = "", cls = "") {
  const d = document.createElement("div");
  d.className = "term-line " + cls;
  d.textContent = text;
  if (capture && cls !== "term-http") {
    capture.lines.push(text);
    if (cls === "term-err") capture.errors++;
  }
  term.insertBefore(d, inputLine);
  term.scrollTop = term.scrollHeight;
  return d;
}
sdk_default.onTrace((r) => {
  if (!showHttp || !busy) return;
  const d = print("", "term-http");
  const cls = r.status === 418 ? "status-418" : `status-${Math.floor(r.status / 100)}xx`;
  const m = document.createElement("span");
  m.className = "m";
  m.textContent = `  \u21B3 ${r.method} `;
  const p = document.createTextNode(r.path.length > 70 ? r.path.slice(0, 67) + "..." : r.path);
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = `  ${r.status} ${r.statusText}`;
  const t = document.createTextNode(`  ${r.ms.toFixed(1)}ms`);
  d.append(m, p, s, t);
});
var inputLine = document.createElement("div");
inputLine.className = "term-input-line";
var promptEl = document.createElement("span");
promptEl.className = "term-prompt";
var input = document.createElement("input");
input.className = "term-input";
input.spellcheck = false;
input.autocomplete = "off";
input.setAttribute("aria-label", "Command");
inputLine.append(promptEl, input);
term.append(inputLine);
var tilde = (p) => p === "/home/user" ? "~" : p.startsWith("/home/user/") ? "~" + p.slice(10) : p;
function renderPrompt() {
  promptEl.replaceChildren();
  const u = document.createElement("span");
  u.className = "term-prompt-user";
  u.textContent = `user@${host}`;
  const pth = document.createElement("span");
  pth.className = "term-prompt-path";
  pth.textContent = tilde(cwd);
  promptEl.append(u, ":", pth, "$ ");
}
term.addEventListener("mouseup", () => {
  if (!getSelection().toString()) input.focus();
});
var asking = null;
function ask2(label2, { secret = false } = {}) {
  return new Promise((resolve) => {
    asking = { resolve, secret, label: label2 };
    promptEl.textContent = label2;
    input.type = secret ? "password" : "text";
    inputLine.style.visibility = "";
    input.focus();
  });
}
function answer(value) {
  const a = asking;
  asking = null;
  input.value = "";
  input.type = "text";
  inputLine.style.visibility = "hidden";
  print(a.label + (value === null ? "^C" : a.secret ? "(hidden)" : value));
  a.resolve(value);
}
var typeahead = [];
var pending = "";
async function runTyped(line) {
  inputLine.style.visibility = "hidden";
  busy = true;
  try {
    for (; line !== void 0; line = asking ? void 0 : typeahead.shift()) {
      const echo = print("", "");
      echo.append(promptEl.cloneNode(true), line);
      if (line.trim()) {
        hist.push(line);
        if (hist.length > 200) hist.shift();
        localStorage.setItem("wors-term-history", JSON.stringify(hist));
      }
      histPos = hist.length;
      await execLine(line);
      renderPrompt();
    }
  } finally {
    busy = false;
    inputLine.style.visibility = "";
    renderPrompt();
    input.value = pending + input.value;
    pending = "";
    term.scrollTop = term.scrollHeight;
    input.focus();
  }
}
document.addEventListener("keydown", (e) => {
  if (!busy || asking || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Enter") {
    typeahead.push(pending);
    pending = "";
  } else if (e.key === "Backspace") pending = pending.slice(0, -1);
  else if (e.key.length === 1) pending += e.key;
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
input.addEventListener("keydown", async (e) => {
  if (asking) {
    if (e.key === "Enter") {
      e.preventDefault();
      answer(input.value);
    } else if (e.key === "c" && e.ctrlKey) {
      e.preventDefault();
      answer(null);
    }
    return;
  }
  if (e.key === "Enter") {
    const line = input.value;
    input.value = "";
    if (busy) {
      typeahead.push(line);
      return;
    }
    await runTyped(line);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (histPos > 0) input.value = hist[--histPos];
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    histPos = Math.min(hist.length, histPos + 1);
    input.value = hist[histPos] || "";
  } else if (e.key === "Tab") {
    e.preventDefault();
    await complete();
  } else if (e.key === "l" && e.ctrlKey) {
    e.preventDefault();
    clear();
  } else if (e.key === "c" && e.ctrlKey && !getSelection().toString()) {
    print(promptEl.textContent + input.value + "^C");
    input.value = "";
  }
});
function lastWord(s) {
  let start = 0, word = "", q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
      else word += c;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "\\") word += s[++i] || "";
    else if (/[\s;|>]/.test(c) || c === "&" && s[i + 1] === "&") {
      start = i + (c === "&" ? 2 : 1);
      i = start - 1;
      word = "";
    } else word += c;
  }
  return { start, word };
}
async function complete() {
  const v = input.value;
  const { start, word: last } = lastWord(v);
  if (!start) {
    const hits = Object.keys(COMMANDS).filter((c) => c.startsWith(last));
    if (hits.length === 1) input.value = hits[0] + " ";
    else if (hits.length > 1) print(hits.join("  "), "term-dim");
    return;
  }
  const slash = last.lastIndexOf("/");
  const dirPart = slash >= 0 ? last.slice(0, slash + 1) : "";
  const stem = slash >= 0 ? last.slice(slash + 1) : last;
  try {
    const list = await fs.list(norm(dirPart.replace(/^~(?=\/)/, "/home/user") || ".", cwd));
    const hits = list.filter((x) => x.name.startsWith(stem));
    if (hits.length === 1) {
      const name = dirPart + hits[0].name;
      input.value = v.slice(0, start) + sdk_default.shellPath(name.startsWith("-") ? "./" + name : name) + (hits[0].type === "dir" ? "/" : " ");
    } else if (hits.length > 1) print(hits.map((x) => x.name + (x.type === "dir" ? "/" : "")).join("  "), "term-dim");
  } catch {
  }
}
function clear() {
  while (term.firstChild !== inputLine) term.firstChild.remove();
}
function tokenize(s) {
  const toks = [];
  let cur = "", q = null, has = false;
  const push = () => {
    if (cur || has) toks.push(cur);
    cur = "";
    has = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      has = true;
      continue;
    }
    if (c === "\\" && i + 1 < s.length) {
      cur += s[++i];
      continue;
    }
    if (c === " " || c === "	") {
      push();
      continue;
    }
    if (c === ";") {
      push();
      toks.push({ op: ";" });
      continue;
    }
    if (c === "&" && s[i + 1] === "&") {
      push();
      toks.push({ op: "&&" });
      i++;
      continue;
    }
    if (c === "|" && s[i + 1] === "|") {
      push();
      toks.push({ op: "||" });
      i++;
      continue;
    }
    if (c === "|") {
      push();
      toks.push({ op: "|" });
      continue;
    }
    if (c === ">") {
      const fd = !has && /^[12]$/.test(cur) ? cur : "";
      if (fd) cur = "";
      push();
      if (s[i + 1] === ">") i++;
      toks.push({ op: (fd === "2" ? "2" : "") + (s[i - 1] === ">" ? ">>" : ">") });
      continue;
    }
    cur += c;
  }
  push();
  return toks.map((t) => typeof t === "string" ? t.replace(/^~(?=\/|$)/, "/home/user") : t);
}
async function execLine(line) {
  const toks = tokenize(line.trim());
  if (!toks.length) return;
  const list = [{ op: ";", toks: [] }];
  for (const t of toks) {
    if (t.op === ";" || t.op === "&&" || t.op === "||") list.push({ op: t.op, toks: [] });
    else list[list.length - 1].toks.push(t);
  }
  if (list.length > 1 && !list[list.length - 1].toks.length && list[list.length - 1].op === ";") list.pop();
  const empty = list.findIndex((c) => !c.toks.length);
  if (empty >= 0) return print(`wsh: syntax error near ${empty ? list[empty].op : list[1] ? list[1].op : ";"}`, "term-err");
  let ok = true;
  for (const { op, toks: cmd } of list) {
    if (op === "&&" && !ok || op === "||" && ok) continue;
    ok = await execPipeline(cmd);
  }
}
async function execPipeline(toks) {
  globalThis.lastExitCode = 0;
  const redirects = [];
  for (let i; (i = toks.findIndex((t) => /^2?>>?$/.test(t.op))) >= 0; ) {
    const [{ op }, target] = toks.splice(i, 2);
    if (typeof target !== "string") {
      print("wsh: syntax error near redirect", "term-err");
      return false;
    }
    if (/^&\d$/.test(target)) {
      print(`wsh: ${op}${target} is not supported. Errors go to a file with 2> file.`, "term-err");
      return false;
    }
    redirects.push({ err: op[0] === "2", append: op.endsWith(">>"), path: norm(target, cwd) });
  }
  const redirect = redirects.findLast((r) => !r.err), errorsTo = redirects.findLast((r) => r.err);
  let errors = "";
  const fail3 = (text) => {
    if (errorsTo) errors += text + "\n";
    else print(text, "term-err");
  };
  const save = async (wanted2) => {
    for (const r of redirects) {
      if (r.err !== wanted2 || r.path === "/dev/null") continue;
      let body = r === redirect ? data : r === errorsTo ? errors : "";
      if (typeof body === "string" && body && !body.endsWith("\n")) body += "\n";
      try {
        const old = r.append && await fs.exists(r.path) ? await fs.readBlob(r.path) : null;
        await fs.write(r.path, old ? new Blob([old, body], { type: old.type }) : body);
      } catch (e) {
        print(`wsh: ${r.path}: ${e.status || ""} ${e.message}`, "term-err");
        return false;
      }
    }
    return true;
  };
  const stages = [[]];
  for (const t of toks) {
    if (t.op === "|") stages.push([]);
    else stages[stages.length - 1].push(t);
  }
  let data = null;
  for (let i = 0; i < stages.length; i++) {
    const [cmd, ...args2] = stages[i];
    if (!cmd) {
      print("wsh: syntax error near |", "term-err");
      return false;
    }
    const fn = COMMANDS[cmd] || ((args3, stdin, ctx) => execProgram(cmd, args3, stdin, ctx));
    try {
      const out = await fn(args2, data, { piped: i < stages.length - 1 || !!redirect, ...errorsTo ? { stderr: (text) => {
        errors += text;
      } } : {} });
      data = out === void 0 || out === null ? "" : out instanceof Blob ? out : String(out);
    } catch (e) {
      const code = e && e.status ? `${e.status} ${e.statusText}: ` : "";
      fail3(`${cmd}: ${code}${e && e.message ? e.message : e}`);
      await save(true);
      return false;
    }
  }
  if (!await save(true)) return false;
  if (redirect) return await save(false) && !globalThis.lastExitCode;
  if (data) {
    const t = data.endsWith("\n") ? data.slice(0, -1) : data;
    for (const l of t.split("\n")) print(l);
  }
  return !globalThis.lastExitCode;
}
async function execProgram(command, args2, stdin, ctx = {}, only = null) {
  let path;
  for (const candidate of command.includes("/") ? [P(command)] : [`/bin/${command}`, `/usr/bin/${command}`]) {
    if ((await fs.stat(candidate))?.type === "file") {
      path = candidate;
      break;
    }
  }
  if (!path) throw new Error(only ? `${command}: no such file` : `${command}: command not found; try help`);
  const head = new Uint8Array(await (await fs.readBlob(path)).slice(0, 4).arrayBuffer());
  const elf = head[0] === 127 && head[1] === 69 && head[2] === 76 && head[3] === 70;
  if (isWasm(head) && only !== "arm") return execWASM(command, path, args2, stdin, ctx);
  if (!elf || only === "wasm") {
    throw Object.assign(new Error(`${path}: not ${only === "wasm" ? "a WebAssembly module" : only === "arm" ? "an ARM Linux ELF executable" : "a program WOrS can run (an ARM Linux ELF or a WASI .wasm)"}`), { status: 415, statusText: "Unsupported Media Type" });
  }
  return execARM(command, path, args2, stdin, ctx);
}
async function job(command, path, spec, ctx, run2) {
  const process = await proc.spawn({ name: command.split("/").pop(), headless: true, ...spec });
  const controller = jobController = new AbortController();
  const off = sdk_default.on((message) => {
    if (message.type === "signal" && message.machine === sdk_default.machine && message.pid === process.pid) controller.abort();
  });
  const output = [];
  const lines = { out: null, err: null };
  const stream = (text, stderr = false) => {
    const k = stderr ? "err" : "out", cls = stderr ? "term-err" : "";
    for (const [i, part] of text.split("\n").entries()) {
      if (i) {
        if (!lines[k]) print("", cls);
        lines[k] = null;
      }
      if (part) (lines[k] ||= print("", cls)).textContent += part;
    }
  };
  const io = {
    signal: controller.signal,
    pid: process.pid,
    stdout: (text) => {
      if (ctx.piped) output.push(text);
      else if (text) stream(text);
    },
    stderr: (text) => {
      if (ctx.stderr) ctx.stderr(text);
      else if (text) stream(text, true);
    }
  };
  try {
    const { exitCode, note } = await run2(io);
    globalThis.lastExitCode = exitCode;
    if (exitCode) print(`${command}: exited with status ${exitCode}`, "term-dim");
    if (note) print(note, "term-dim");
    if (!ctx.piped) return "";
    const blob = new Blob(output);
    const text = await blob.arrayBuffer().then((b) => new TextDecoder("utf-8", { fatal: true }).decode(b)).then(() => true, () => false);
    return text ? new Blob([blob], { type: "text/plain; charset=utf-8" }) : blob;
  } finally {
    off();
    jobController = null;
    await proc.kill(process.pid).catch(() => {
    });
  }
}
function execARM(command, path, args2, stdin, ctx) {
  return job(command, path, { entry: `arm:${path}`, architecture: "armv4t" }, ctx, async (io) => {
    const bytes = new Uint8Array(await (await fs.readBlob(path)).arrayBuffer());
    const out = new TextDecoder(), err = new TextDecoder();
    const result = await runARM(bytes, {
      fs,
      cwd,
      path,
      args: args2,
      stdin: stdin instanceof Blob ? new Uint8Array(await stdin.arrayBuffer()) : stdin || "",
      pid: io.pid,
      signal: io.signal,
      stdout: (bytes2) => io.stdout(ctx.piped ? bytes2 : out.decode(bytes2, { stream: true })),
      stderr: (bytes2) => io.stderr(err.decode(bytes2, { stream: true }))
    });
    io.stdout(out.decode());
    io.stderr(err.decode());
    return { exitCode: result.exitCode, note: result.unsupportedSyscalls.length && `ARM: unsupported Linux syscalls: ${result.unsupportedSyscalls.join(", ")} (returned ENOSYS)` };
  });
}
function execWASM(command, path, args2, stdin, ctx) {
  return job(command, path, { entry: `wasm:${path}`, architecture: "wasm32-wasi" }, ctx, async (io) => {
    try {
      const result = await runWASI({ path, argv: [command, ...args2], cwd, stdin: stdin || "", binary: !!ctx.piped, signal: io.signal, stdout: io.stdout, stderr: io.stderr });
      return { exitCode: result.exitCode, note: result.unsupported.length && `WASI: unsupported calls: ${result.unsupported.join(", ")} (returned ENOSYS)` };
    } catch (e) {
      if (e.interrupted) throw new Error("^C (WebAssembly program interrupted)");
      throw e;
    }
  });
}
var flags = (args2) => {
  const f = /* @__PURE__ */ new Set();
  const rest = [];
  for (const [i, a] of args2.entries()) {
    if (a === "--") {
      rest.push(...args2.slice(i + 1));
      break;
    }
    if (/^-[a-zA-Z]+$/.test(a)) for (const c of a.slice(1)) f.add(c);
    else rest.push(a);
  }
  return [f, rest];
};
var P = (p) => {
  if (p === "") throw Object.assign(new Error("'': No such file or directory"), { status: 404, statusText: "Not Found" });
  return norm(p, cwd);
};
var pad2 = (s, n) => String(s).padEnd(n);
var lpad = (s, n) => String(s).padStart(n);
async function readInputs(files2, stdin) {
  if (!files2.length) return stdin instanceof Blob ? stdin.text() : stdin || "";
  let out = "";
  for (const f of files2) out += await fs.read(P(f));
  return out;
}
async function place2(op, from, to) {
  const there = to === from || to.startsWith(from + "/") ? null : await fs.stat(to);
  const here = there && await fs.stat(from);
  const conflict = (message) => Object.assign(new Error(message), { status: 409, statusText: "Conflict" });
  if (here && here.type !== there.type) throw conflict(`${to} is already there, and is a ${there.type === "dir" ? "folder" : "file"}`);
  if (here?.type === "dir") {
    if (op === "copy") {
      for (const e of await fs.list(from)) await place2(op, `${from}/${e.name}`, `${to}/${e.name}`);
      return;
    }
    if ((await fs.list(to)).length) throw conflict(`${to} is already there, and is not empty`);
  }
  await fs[op](from, to);
}
async function transfer(name, op, args2) {
  const [, paths] = flags(args2);
  if (paths.length < 2) throw new Error(`usage: ${name} <source..> <dest>`);
  const target = paths.pop();
  const dir = (await fs.stat(P(target)))?.type === "dir";
  const notDir = () => Object.assign(new Error(`${target}: not a folder`), { status: 409, statusText: "Conflict" });
  if (!dir && paths.length > 1) throw notDir();
  const made = /* @__PURE__ */ new Set();
  for (const a of paths) {
    const from = P(a);
    if (!dir && target.endsWith("/") && (await fs.stat(from))?.type === "file") throw notDir();
    const to = dir ? norm(P(target) + "/" + from.split("/").pop()) : P(target);
    if (made.has(to)) throw Object.assign(new Error(`${a}: ${to} was just made from another file`), { status: 409, statusText: "Conflict" });
    made.add(to);
    await place2(op, from, to);
  }
}
async function findApp(name) {
  const list = await fs.list("/apps");
  const target = name.toLowerCase().replace(/\.wapp$/, "");
  for (const e of list) {
    if (!e.name.endsWith(".wapp")) continue;
    const slugName = e.name.slice(0, -5);
    if (slugName === target) return `/apps/${e.name}`;
    try {
      const w = await fs.readJson(`/apps/${e.name}`);
      if (w.name.toLowerCase() === target) return `/apps/${e.name}`;
    } catch {
    }
  }
  return null;
}
var HELP = `WOrS web shell (wsh). Every command below is implemented as HTTP requests to the kernel.

Files      ls [-la] [path]   cd [dir]   pwd   cat <file..>   head/tail [-n N] [file]
           touch <file>   mkdir [-p] <dir>   rm [-r] <path..>   mv <a..> <b>   cp <a..> <b>
           grep [-iv] <pattern> [file]   wc [-l] [file]   sort [file]   echo <text>   edit <file>
           find [dir] [-name pat]   trash <path..>   zip <out.zip> <path..>   unzip [-o] <file.zip> [dest]
Processes  ps   kill [-SIGNAL] <pid..>   open <app|path|url>   apps   top   notify <title> [body]
Apps       store   store ls   store install <app>   uninstall <app>   (store install downloads it to /apps/<app>/)
Programs   ./program [args...]   /bin/<program> [args...]   (ARM ELF or WASI .wasm, by its first bytes)
ARMv4T     arm <ELF path> [args...]   ARM Linux ELF, soft-float; dynamic/PIE needs an installed guest linker.
WASI       wasm <file.wasm> [args...]   WebAssembly on the browser's engine; sees the current folder and ~.
           Try wasi-hello, wasi-wc, wasi-cp, qjs. Pipes, redirects and Ctrl+C work for both.
Web        curl [-i] [-X METHOD] [-d data] [-H "K: V"] <url|/sys/..>   wget <url> [file]   ping <host>
           install <url> [name]   uninstall <app>
People     chat   chat <name> [-n N]   chat <name> <message>   (lists people, shows a conversation, sends)
npm        npm install <pkg>[@range]..   npm uninstall <pkg>..   npm ls   npm search <words>   npm apps [words]
           in a project: npm install (its package.json, into ./node_modules)   npm run [script]   node <script>
           npx <pkg> (install and launch a WOrS app package)   Packages go in /node_modules.
System     uname [-a]   date   uptime   free   df   dmesg   whoami   hostname   neofetch
           sudo <cmd>   http on|off   update [check|install]   panic   reboot   shutdown   history   clear   exit
Hacking    gh auth login|status|logout   gh repo clone [owner/repo] [dir] [-b ref]   gh status
           gh diff [path..]   gh pr create -t <title> [-b body] [--branch name] [--draft]   gh pr view
           code [path]   hack [dir] [--bundles] | hack ls | hack rm <name>   (docs/self-hosting.md has the tour)

Pipes (|) and redirects (>, >>, 2>) work. The kernel's source is /boot/kernel.js.`;
async function projectDir() {
  for (let d = cwd; ; d = d.slice(0, d.lastIndexOf("/")) || "/") {
    if ((await fs.stat(`${d === "/" ? "" : d}/package.json`))?.type === "file") return d;
    if (d === "/") return null;
  }
}
async function runScript(script, extra, dir) {
  const parts = script.split("&&").map((p) => p.trim());
  let output = "";
  for (const [i, part] of parts.entries()) {
    const [cmd, ...args2] = tokenize(part);
    if (typeof cmd !== "string" || args2.some((a) => typeof a !== "string") || /[;|<>`$]/.test(part)) {
      throw Object.assign(new Error(`can't run "${part}": WOrS runs npm scripts made of commands joined with &&, without pipes or redirects`), { status: 501, statusText: "Not Implemented" });
    }
    const all = i === parts.length - 1 ? [...args2, ...extra] : args2;
    globalThis.lastExitCode = 0;
    if (cmd === "node") output += await COMMANDS.node(all, null, { cwd: dir });
    else if (COMMANDS[cmd] && !["npm", "npx", "cd", "exit"].includes(cmd)) output += await COMMANDS[cmd](all, null, {}) ?? "";
    else throw Object.assign(new Error(`can't run "${part}": ${cmd} is not a WOrS command`), { status: 501, statusText: "Not Implemented" });
    if (globalThis.lastExitCode) throw Object.assign(new Error(`"${part}" exited with status ${globalThis.lastExitCode}`), { status: 500, statusText: "Internal Server Error" });
  }
  return output;
}
var COMMANDS = {
  help: () => HELP,
  arm: ([path, ...args2], stdin, ctx) => {
    if (!path) throw new Error("usage: arm <ELF path> [args...]");
    return execProgram(P(path), args2, stdin, ctx, "arm");
  },
  async node(args2, stdin, ctx = {}) {
    const dir = ctx.cwd || cwd;
    if (args2[0] === "-v" || args2[0] === "--version") return "v22.0.0 (WOrS: Node build scripts, bundled by esbuild-wasm and run in a Web Worker)";
    if (!args2.length || args2[0].startsWith("-")) throw Object.assign(new Error(args2.length ? `node ${args2[0]}: WOrS runs script files only: node <script> [args...]` : "usage: node <script.mjs> [args...] (build scripts: fs, path, crypto, esbuild; docs/self-hosting.md)"), { status: args2.length ? 501 : 400, statusText: args2.length ? "Not Implemented" : "Bad Request" });
    const [script, ...rest] = args2;
    const path = norm(script, dir);
    if ((await fs.stat(path))?.type !== "file") throw Object.assign(new Error(`Cannot find module '${path}'`), { status: 404, statusText: "Not Found" });
    return job("node", path, { entry: `node:${path}`, architecture: "js-worker" }, ctx, async (io) => {
      try {
        return { exitCode: (await runNode({ script: path, args: rest, cwd: dir, signal: io.signal, stdout: io.stdout, stderr: io.stderr })).exitCode };
      } catch (e) {
        if (e.interrupted) throw new Error("^C (interrupted)");
        throw e;
      }
    });
  },
  wasm: ([path, ...args2], stdin, ctx) => {
    if (!path) throw new Error("usage: wasm <file.wasm> [args...]");
    return execProgram(path.includes("/") ? path : "./" + path, args2, stdin, ctx, "wasm");
  },
  man: ([page]) => page ? `No manual entry for ${page}. It's a web app: try clicking things until it works.` : "What manual page do you want?",
  async ls(args2, stdin, ctx) {
    const [f, paths] = flags(args2);
    const targets = paths.length ? paths : ["."];
    const out = [];
    for (const t of targets) {
      const p = P(t);
      const st = await fs.stat(p);
      if (!st) throw Object.assign(new Error(`cannot access '${t}': No such file or directory`), { status: 404, statusText: "Not Found" });
      let entries = st.type === "dir" ? await fs.list(p) : [{ name: t, type: "file", size: st.size, mtime: Date.parse(st.mtime) }];
      if (!f.has("a")) entries = entries.filter((e) => !e.name.startsWith("."));
      if (targets.length > 1) out.push(`${t}:`);
      if (f.has("l")) {
        for (const e of entries) {
          const date = new Date(e.mtime || 0);
          const ds = date.toLocaleDateString([], { month: "short", day: "2-digit" }) + " " + date.toTimeString().slice(0, 5);
          out.push(`${e.type === "dir" ? "drwxr-xr-x" : "-rw-r--r--"}  user  ${lpad(e.type === "dir" ? "-" : sdk_default.fmtBytes(e.size), 8)}  ${pad2(ds, 13)} ${e.name}${e.type === "dir" ? "/" : ""}`);
        }
      } else if (ctx.piped) {
        out.push(...entries.map((e) => e.name));
      } else {
        const names = entries.map((e) => e.name + (e.type === "dir" ? "/" : ""));
        if (names.length) out.push(names.join("   "));
      }
    }
    return out.join("\n");
  },
  async cd([dir = "/home/user"]) {
    const p = P(dir);
    const st = await fs.stat(p);
    if (!st) throw Object.assign(new Error(`${dir}: No such file or directory`), { status: 404, statusText: "Not Found" });
    if (st.type !== "dir") throw new Error(`${dir}: Not a directory`);
    cwd = p;
    sdk_default.setTitle(`Terminal: ${tilde(cwd)}`).catch(() => {
    });
  },
  pwd: () => cwd,
  echo: (args2) => args2.join(" "),
  async cat(args2, stdin, ctx) {
    if (!ctx.piped) return readInputs(args2, stdin);
    if (!args2.length) return stdin;
    const parts = [];
    for (const a of args2) parts.push(await fs.readBlob(P(a)));
    return new Blob(parts, { type: parts[0].type });
  },
  async head(args2, stdin) {
    let n = 10;
    const files2 = [];
    for (let i = 0; i < args2.length; i++) {
      if (args2[i] === "-n") n = parseInt(args2[++i], 10);
      else if (/^-?\d+$/.test(args2[i])) n = Math.abs(parseInt(args2[i], 10));
      else files2.push(args2[i]);
    }
    return (await readInputs(files2, stdin)).split("\n").slice(0, n).join("\n");
  },
  async tail(args2, stdin) {
    let n = 10;
    const files2 = [];
    for (let i = 0; i < args2.length; i++) {
      if (args2[i] === "-n") n = parseInt(args2[++i], 10);
      else if (/^-?\d+$/.test(args2[i])) n = Math.abs(parseInt(args2[i], 10));
      else files2.push(args2[i]);
    }
    const lines = (await readInputs(files2, stdin)).replace(/\n$/, "").split("\n");
    return lines.slice(-n).join("\n");
  },
  async grep(args2, stdin) {
    const [f, rest] = flags(args2);
    const [pattern, ...files2] = rest;
    if (!pattern) throw new Error("usage: grep [-iv] <pattern> [file..]");
    const re = new RegExp(pattern, f.has("i") ? "i" : "");
    return (await readInputs(files2, stdin)).split("\n").filter((l) => re.test(l) !== f.has("v")).join("\n");
  },
  async wc(args2, stdin) {
    const [f, files2] = flags(args2);
    const t = await readInputs(files2, stdin);
    const lines = t ? t.replace(/\n$/, "").split("\n").length : 0;
    if (f.has("l")) return String(lines);
    return `${lpad(lines, 6)} ${lpad(t.split(/\s+/).filter(Boolean).length, 6)} ${lpad(new Blob([t]).size, 7)}`;
  },
  async sort(args2, stdin) {
    const [f, files2] = flags(args2);
    const lines = (await readInputs(files2, stdin)).replace(/\n$/, "").split("\n").sort();
    return (f.has("r") ? lines.reverse() : lines).join("\n");
  },
  async touch(args2) {
    for (const a of args2) {
      const p = P(a);
      if (!await fs.exists(p)) await fs.write(p, "");
    }
  },
  async mkdir(args2) {
    const [f, dirs] = flags(args2);
    for (const d of dirs) await fs.mkdir(P(d), { parents: f.has("p") });
  },
  async rm(args2) {
    const [f, paths] = flags(args2);
    if (!paths.length) throw new Error("missing operand");
    const failed = [];
    for (const p of paths) {
      try {
        if (/(^|\/)\.\.?\/*$/.test(p)) throw Object.assign(new Error(`refusing to delete '${p}'`), { status: 403, statusText: "Forbidden" });
        await fs.rm(P(p), { recursive: f.has("r") || f.has("R") });
      } catch (e) {
        if (!f.has("f") || e.status !== 404) failed.push(e);
      }
    }
    if (failed.length === 1) throw failed[0];
    if (failed.length) throw new Error(failed.map((e) => `${e.status} ${e.statusText}: ${e.message}`).join("\nrm: "));
  },
  rmdir: async (args2) => {
    for (const d of args2) await fs.rm(P(d));
  },
  mv: (args2) => transfer("mv", "move", args2),
  cp: (args2) => transfer("cp", "copy", args2),
  async edit([file]) {
    if (!file) throw new Error("usage: edit <file>");
    const p = P(file);
    if (!await fs.exists(p)) await fs.write(p, "");
    await sdk_default.run("notepad", { path: p });
    return `Opened ${p} in Notepad.`;
  },
  nano: (a) => COMMANDS.edit(a),
  async vim(a) {
    print("vim: this is a web app, so you get Notepad. On the bright side, you can exit it.", "term-dim");
    return COMMANDS.edit(a);
  },
  async ps() {
    const list = await proc.list();
    const rows = [`${lpad("PID", 5)} ${lpad("PPID", 5)} STAT ${lpad("PRI", 4)}  NAME`];
    for (const p of list) rows.push(`${lpad(p.pid, 5)} ${lpad(p.ppid, 5)} ${pad2(p.state, 4)} ${lpad(p.priority || 0, 4)}  ${p.title || p.name}${p.bundled ? "  [bundled WOrS]" : ""}`);
    return rows.join("\n");
  },
  async kill(args2) {
    let signal = "TERM";
    const pids = [];
    for (const a of args2) {
      if (/^-/.test(a)) signal = a.slice(1) === "9" ? "KILL" : a.slice(1).replace(/^SIG/i, "");
      else pids.push(a);
    }
    if (!pids.length) throw new Error("usage: kill [-SIGNAL] <pid..>");
    const out = [];
    for (const p of pids) {
      const r = await proc.kill(p, signal);
      out.push(`killed ${r.killed.join(", ")} with ${r.signal}`);
    }
    return out.join("\n");
  },
  async open([target]) {
    if (!target) throw new Error("usage: open <app|path|url>");
    const app = await findApp(target);
    if (app) {
      const p2 = await sdk_default.launch(app);
      return `Started ${p2.name} (pid ${p2.pid}).`;
    }
    const p = await sdk_default.open(/^https?:/.test(target) ? target : P(target));
    return `Opened with ${p.name} (pid ${p.pid}).`;
  },
  run: (a) => COMMANDS.open(a),
  "xdg-open": (a) => COMMANDS.open(a),
  async top() {
    await sdk_default.run("taskmgr");
    return "Opened Task Manager.";
  },
  async apps() {
    const list = await fs.list("/apps");
    const out = [];
    for (const e of list) {
      if (!e.name.endsWith(".wapp")) continue;
      try {
        const w = await fs.readJson(`/apps/${e.name}`);
        out.push(`${pad2(w.icon + " " + w.name, 22)} ${pad2(w.size || "", 12)} ${w.bundled ? "bundles its own WOrS" : "uses the shared kernel"}`);
      } catch {
      }
    }
    return out.join("\n");
  },
  async curl(args2) {
    let method = "GET", data, include = false, url2;
    const headers = {};
    for (let i = 0; i < args2.length; i++) {
      const a = args2[i];
      if (a === "-X") method = args2[++i].toUpperCase();
      else if (a === "-d" || a === "--data") {
        data = args2[++i];
        if (method === "GET") method = "POST";
      } else if (a === "-H") {
        const [k, ...v] = args2[++i].split(":");
        headers[k.trim()] = v.join(":").trim();
      } else if (a === "-i" || a === "-v") include = true;
      else if (a === "-I") {
        include = true;
        method = "HEAD";
      } else url2 = a;
    }
    if (!url2) throw new Error('usage: curl [-i] [-X METHOD] [-d data] [-H "K: V"] <url|/sys/...>');
    const target = /^https?:\/\//.test(url2) ? url2 : url2.replace(/^\//, "");
    const r = await req(method, target, { body: data, headers });
    let out = "";
    if (include) {
      out += `HTTP/1.1 ${r.status} ${r.statusText}
`;
      if (r.headers) r.headers.forEach((v, k) => {
        out += `${k}: ${v}
`;
      });
      out += "\n";
    }
    if (r.status === 0) throw new Error("could not connect (the site probably blocks cross-origin requests; the web is like that)");
    const ct = r.headers && r.headers.get("content-type") || "";
    if (/text|json|javascript|xml|svg/.test(ct) || !ct) out += await r.text();
    else out += `[${sdk_default.fmtBytes(r.blob.size)} of ${ct}]`;
    return out;
  },
  async wget([url2, file]) {
    if (!url2) throw new Error("usage: wget <url> [file]");
    const r = await req("GET", url2);
    if (!r.ok) throw Object.assign(new Error(`server said ${r.status} ${r.statusText}`), { status: r.status, statusText: r.statusText });
    const name = file || decodeURIComponent(new URL(url2, location.href).pathname.split("/").pop() || "index.html");
    await fs.write(P(name), r.blob);
    return `Saved ${sdk_default.fmtBytes(r.blob.size)} to ${P(name)}`;
  },
  async ping([host2]) {
    if (!host2) throw new Error("usage: ping <host>");
    const url2 = /^https?:/.test(host2) ? host2 : `https://${host2}/`;
    const out = [`PING ${host2} via HTTPS (because ICMP is not a web API)`];
    for (let i = 0; i < 4; i++) {
      const t0 = performance.now();
      try {
        await fetch(url2, { mode: "no-cors", cache: "no-store" });
        out.push(`response from ${host2}: seq=${i} time=${(performance.now() - t0).toFixed(1)} ms`);
      } catch {
        out.push(`request to ${host2} failed: seq=${i}`);
      }
    }
    return out.join("\n");
  },
  async install([url2, ...nameParts]) {
    if (!url2) throw new Error("usage: install <url> [name]");
    let name = nameParts.join(" ");
    if (!name) {
      try {
        name = new URL(url2).hostname.replace(/^www\./, "");
      } catch {
        throw new Error("not a URL");
      }
    }
    const bundled = (await fs.read("/etc/kernel.css")).match(/--wapp-mode:\s*shared/) ? false : true;
    const p = await sdk_default.installUrl(name, url2, { bundled });
    return `Installed ${name} -> ${p}${bundled ? " (2.4 GB, includes a complimentary copy of WOrS)" : ""}`;
  },
  async uninstall([name]) {
    if (!name) throw new Error("usage: uninstall <app>");
    const app = await findApp(name);
    if (!app) throw Object.assign(new Error(`${name}: no such app`), { status: 404, statusText: "Not Found" });
    const w = await fs.readJson(app);
    if (w.system) throw Object.assign(new Error(`${w.name} is a system app. It's load-bearing.`), { status: 403, statusText: "Forbidden" });
    return `Uninstalled ${w.name}.${await sdk_default.uninstall(app) ? "" : " What it saved in the browser couldn't be cleared."}`;
  },
  async npm([sub, ...rest]) {
    const log = (line) => print(line, line.startsWith("GET ") ? "term-http" : "");
    const usage = "usage: npm install <pkg>[@range].. | uninstall <pkg>.. | ls | search <words> | apps [words] | prefix | root";
    switch (sub) {
      case "ci":
      case "i":
      case "install":
      case "add": {
        const specs = rest.filter((a) => !a.startsWith("-"));
        if (!specs.length || sub === "ci") {
          const dir = await projectDir();
          if (!dir) throw Object.assign(new Error("npm install with no package, and no package.json here or above. Name a package to install it into /node_modules."), { status: 400, statusText: "Bad Request" });
          const dev = !rest.some((a) => a === "--production" || a === "--omit=dev");
          const { packages: packages2 } = await sdk_default.npm.installProject(dir, { log, dev });
          return packages2.length ? "" : `${dir}/package.json has no dependencies`;
        }
        const { packages } = await sdk_default.npm.install(specs, { log });
        return packages.map((p) => p.app ? `${p.name}@${p.version} is a WOrS app: it's on your desktop (${p.app}). Or run: npx ${p.name}` : `${p.name}@${p.version} is a library: import it from '/node_modules/${p.name}'`).join("\n");
      }
      case "un":
      case "rm":
      case "remove":
      case "uninstall":
        await sdk_default.npm.uninstall(rest.filter((a) => !a.startsWith("-")), { log });
        return "";
      case "ls":
      case "list": {
        const list = await sdk_default.npm.ls();
        if (!list.length) return `${sdk_default.npm.ROOT}
\u2514\u2500\u2500 (empty)`;
        return [sdk_default.npm.ROOT, ...list.map((p, i) => `${i === list.length - 1 ? "\u2514\u2500\u2500" : "\u251C\u2500\u2500"} ${p.name}@${p.version}${p.app ? "  (app)" : ""}${p.explicit ? "" : "  (dependency)"}`)].join("\n");
      }
      case "s":
      case "find":
      case "search": {
        const hits = await sdk_default.npm.search(rest.join(" "));
        if (!hits.length) return "No matches. Somehow. On npm.";
        return hits.map((h) => `${pad2(h.name, 28)} ${pad2(h.version, 10)} ${h.description.slice(0, 70)}${h.keywords.includes("wors-app") ? "  [WOrS app]" : ""}`).join("\n");
      }
      case "apps": {
        const hits = await sdk_default.npm.discover(rest.join(" "));
        if (!hits.length) return "No package in the results ships a web page. Try other words.";
        const label2 = { wors: "made for WOrS", checked: "checked", page: "has a page" };
        return [...hits.map((h) => `${pad2(h.name, 30)} ${pad2(label2[h.why], 14)} ${h.entry || ""}  ${(h.description || "").slice(0, 60)}`), "", "Install one with npm install <name>, or run it with npx <name>."].join("\n");
      }
      case "root":
        return sdk_default.npm.ROOT;
      case "prefix":
        return "/";
      case "publish":
        throw Object.assign(new Error("publishing needs an npm token, and WOrS keeps no secrets. Publish from a computer with Node, then npm install it here. (docs/npm.md)"), { status: 501, statusText: "Not Implemented" });
      case "run":
      case "run-script":
      case "start":
      case "test":
      case "t": {
        const dir = await projectDir();
        if (!dir) throw Object.assign(new Error(`npm ${sub}: no package.json here or above`), { status: 404, statusText: "Not Found" });
        const pkg = JSON.parse(await fs.read(`${dir}/package.json`));
        const name = sub === "run" || sub === "run-script" ? rest[0] : sub === "t" ? "test" : sub;
        if (!name) return Object.entries(pkg.scripts || {}).map(([k, v]) => `  ${k}
    ${v}`).join("\n") || `${dir}/package.json has no scripts`;
        const script = pkg.scripts?.[name];
        if (!script) throw Object.assign(new Error(`Missing script: "${name}". npm run lists them.`), { status: 404, statusText: "Not Found" });
        const extra = sub === "run" || sub === "run-script" ? rest.slice(1).filter((a, i, all) => a !== "--" || i !== all.indexOf("--")) : rest;
        print(`> ${pkg.name || "package"}@${pkg.version || "0.0.0"} ${name}`, "term-dim");
        print(`> ${script}`, "term-dim");
        return runScript(script, extra, dir);
      }
      case "exec":
        throw Object.assign(new Error("npm exec runs package binaries, and WOrS has no Node to run them. Try npx for WOrS apps, or node <script>."), { status: 501, statusText: "Not Implemented" });
      case "-v":
      case "--version":
      case "version":
        return `${VERSION}-wors (npm, but the registry is spoken to over fetch())`;
      default:
        return usage;
    }
  },
  async npx([spec]) {
    if (!spec) throw new Error("usage: npx <pkg>[@range]");
    const { name } = sdk_default.npm.parseSpec(spec);
    let app = (await sdk_default.npm.ls()).find((p) => p.name === name)?.app;
    if (!app || spec.includes("@", 1)) {
      const log = (line) => print(line, line.startsWith("GET ") ? "term-http" : "");
      app = (await sdk_default.npm.install([spec], { log })).packages[0].app;
    }
    if (!app) throw Object.assign(new Error(`${name} is a library, not a WOrS app, and WOrS has no Node to run its bin. Import it from '/node_modules/${name}'.`), { status: 501, statusText: "Not Implemented" });
    await sdk_default.launch(app);
    return `Launched ${app}`;
  },
  async uname(args2) {
    const t = await (await req("GET", "sys/uname")).text();
    return args2.includes("-a") ? t.trim() : "WOrS";
  },
  async date() {
    const j = await (await req("GET", "sys/time")).json();
    return new Date(j.now).toString();
  },
  async uptime() {
    const list = await proc.list();
    const init = list.find((p) => p.pid === 1);
    const s = Math.floor((Date.now() - (init ? init.started : Date.now())) / 1e3);
    return `up ${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m ${s % 60}s, ${list.length} processes, load average: it's a browser tab`;
  },
  async free() {
    const j = await (await req("GET", "sys/meminfo")).json();
    return [
      `${pad2("", 8)}${lpad("total", 22)}${lpad("used", 12)}`,
      `${pad2("Mem:", 8)}${lpad("whatever the tab gets", 22)}${lpad("unknown", 12)}`,
      `${pad2("Swap:", 8)}${lpad("4 KB (cookies)", 22)}${lpad("0 B", 12)}`,
      `${pad2("Disk:", 8)}${lpad(sdk_default.fmtBytes(j.storage.quotaBytes), 22)}${lpad(sdk_default.fmtBytes(j.storage.usedBytes), 12)}`,
      `Kernels running: ${j.kernels.running} (${j.kernels.bundled} of them bundled inside apps)`
    ].join("\n");
  },
  async df() {
    const j = await (await req("GET", "sys/meminfo")).json();
    return `Filesystem      Size      Used  Mounted on
IndexedDB  ${lpad(sdk_default.fmtBytes(j.storage.quotaBytes), 9)} ${lpad(sdk_default.fmtBytes(j.storage.usedBytes), 9)}  /`;
  },
  dmesg: async () => (await req("GET", "sys/dmesg")).text(),
  whoami: () => "user (authenticated via OAuth 2.0, to your own computer)",
  hostname: () => host,
  async neofetch() {
    const [meminfo, list, apps] = await Promise.all([
      req("GET", "sys/meminfo").then((r) => r.json()),
      proc.list(),
      fs.list("/apps")
    ]);
    const init = list.find((p) => p.pid === 1);
    const up = Math.floor((Date.now() - (init ? init.started : Date.now())) / 6e4);
    const logo = [
      "\u2588\u2588\u2557    \u2588\u2588\u2557",
      "\u2588\u2588\u2551    \u2588\u2588\u2551",
      "\u2588\u2588\u2551 \u2588\u2557 \u2588\u2588\u2551",
      "\u2588\u2588\u2551\u2588\u2588\u2588\u2557\u2588\u2588\u2551",
      "\u255A\u2588\u2588\u2588\u2554\u2588\u2588\u2588\u2554\u255D",
      " \u255A\u2550\u2550\u255D\u255A\u2550\u2550\u255D ",
      "  O r S   ",
      "",
      "",
      "",
      "",
      ""
    ];
    const info = [
      `user@${host}`,
      "-".repeat(`user@${host}`.length),
      `OS: WOrS ${VERSION} (Web OpeRating System)`,
      "Kernel: sw.js (a service worker)",
      `Uptime: ${up} min`,
      `Packages: ${apps.filter((a) => a.name.endsWith(".wapp")).length} (.wapp)`,
      "Shell: wsh (web shell)",
      `Resolution: ${screen.width}x${screen.height}`,
      "Theme: /etc/user.css",
      `CPU: ${navigator.hardwareConcurrency || "?"} cores (borrowed from the browser)`,
      `Memory: whatever the tab gets`,
      `Disk: ${sdk_default.fmtBytes(meminfo.storage.usedBytes)} / ${sdk_default.fmtBytes(meminfo.storage.quotaBytes)} (IndexedDB)`
    ];
    return info.map((l, i) => `${pad2(logo[i] || "", 13)}${l}`).join("\n");
  },
  async sudo(args2, stdin, ctx) {
    if (!args2.length) throw new Error("usage: sudo <command>");
    print("[sudo] password for user: (skipped: you already signed in with OAuth)", "term-dim");
    sdk_default.sudo(true);
    try {
      const [cmd, ...rest] = args2;
      const fn = COMMANDS[cmd];
      if (!fn) throw Object.assign(new Error(`${cmd}: command not found`), { status: 404, statusText: "Not Found" });
      return await fn(rest, stdin, ctx);
    } finally {
      sdk_default.sudo(false);
    }
  },
  http([mode]) {
    if (mode === "on" || mode === "off") {
      showHttp = mode === "on";
      localStorage.setItem("wors-term-http", mode);
    }
    return `HTTP tracing is ${showHttp ? "on: every syscall this shell makes is printed" : "off"}.`;
  },
  async panic() {
    await req("POST", "sys/panic", { body: { reason: "User typed `panic` into a terminal. They knew what they were doing." } });
  },
  // The parent is this machine's window manager (window.top might be a WOrS running a dev machine).
  reboot() {
    window.parent.location.reload();
  },
  shutdown() {
    if (window.parent && window.parent.wors && window.parent.wors.shutdown) window.parent.wors.shutdown();
    else return "Use the start menu to shut down.";
  },
  history: () => hist.map((h, i) => `${lpad(i + 1, 4)}  ${h}`).join("\n"),
  clear() {
    clear();
  },
  async exit() {
    await sdk_default.exit();
  },
  async update([sub]) {
    if (sub && sub !== "check" && sub !== "install") throw new Error("usage: update [check|install]");
    const u = await sdk_default.update.check();
    const lines = [`WOrS ${u.current} (${u.host}). Latest release: ${u.latest.tag}, ${u.latest.published ? u.latest.published.slice(0, 10) : "unknown date"}.`];
    if (!u.available) return lines.concat("You are up to date.").join("\n");
    if (sub !== "install") return lines.concat(`426 Upgrade Required. Run \`update install\` to install ${u.latest.tag}.`).join("\n");
    const r = await sdk_default.update.install(u.latest.tag);
    return lines.concat(r.note || "Installed.", r.reboot ? "Run `reboot` to start using it." : "").filter(Boolean).join("\n");
  },
  // Everything here is a file in ~/Chat: sending writes one to ~/Chat/.outbox and the desktop does the rest.
  async chat(args2) {
    const store = chatStore(fs);
    const on2 = (await store.status())?.on;
    if (!args2.length) {
      const people = await store.people();
      const known = people.filter((p) => p.state === "accepted"), waiting = people.filter((p) => p.state === "request").length;
      const lines = known.map((p) => `${`${p.backend}/${p.id}`.padEnd(24)} ${p.name}${p.unread ? `  (${p.unread} unread)` : ""}`);
      if (waiting) lines.push(`${waiting} ${waiting === 1 ? "stranger wants" : "strangers want"} to chat. Open Chat to see.`);
      if (!lines.length) lines.push("Nobody yet. Open Chat to add someone.");
      if (!on2) lines.push("Chat is off. Open Chat to turn it on.");
      return lines.join("\n");
    }
    const [name, ...rest] = args2;
    const person = await store.find(name);
    if (!rest.length || rest[0] === "-n") {
      const n = Math.max(1, parseInt(rest[1] || "20", 10) || 20);
      const messages = await store.messages(person, n);
      return messages.map((m) => `${formatDate(new Date(m.at))} ${formatTime(new Date(m.at))}  ${m.from === "me" ? "You" : person.name}: ${cleanText(m.text).replace(/\n/g, "\n    ")}`).join("\n") || `Nothing said yet to ${person.name}.`;
    }
    if (!on2) throw problem(503, "Chat is off. Open Chat to turn it on.");
    const { id } = await store.queue(person, rest.join(" "));
    return `202 Accepted: ${OUTBOX}/${id}.json, to ${person.name}.`;
  },
  async notify(args2) {
    if (!args2.length) throw new Error("usage: notify <title> [body]");
    await sdk_default.notify(args2[0], args2.slice(1).join(" "));
  },
  async trash(args2) {
    if (!args2.length) throw new Error("usage: trash <path..>");
    for (const a of args2) await sdk_default.trash(P(a));
  },
  async zip(args2) {
    const [, [out, ...paths]] = flags(args2);
    if (!out || !paths.length) throw new Error("usage: zip <out.zip> <path..>");
    if ((await fs.stat(P(out)))?.type === "file" && !/^PK(\x03\x04|\x05\x06)/.test(await (await fs.readBlob(P(out))).slice(0, 4).text())) {
      throw Object.assign(new Error(`${P(out)} is already there, and is not a zip`), { status: 409, statusText: "Conflict" });
    }
    const files2 = /* @__PURE__ */ new Map();
    for (const p of paths) {
      const abs = P(p);
      const st = await fs.stat(abs);
      if (!st) throw Object.assign(new Error(`${p}: No such file or directory`), { status: 404, statusText: "Not Found" });
      const root = abs.slice(0, abs.lastIndexOf("/"));
      const list = st.type === "dir" ? [{ path: abs, type: "dir" }, ...await sdk_default.walk(abs, { includeDirs: true })] : [{ path: abs }];
      const parents = new Set(list.map((f) => f.path.slice(0, f.path.lastIndexOf("/"))));
      for (const f of list) {
        if (f.type === "dir" && parents.has(f.path)) continue;
        const name = f.path.slice(root.length + 1) + (f.type === "dir" ? "/" : "");
        const other = files2.get(name) ?? f.path;
        if (other !== f.path) throw Object.assign(new Error(`${other} and ${f.path} would both be ${name} in the zip`), { status: 409, statusText: "Conflict" });
        files2.set(name, f.path);
      }
    }
    const entries = [];
    for (const [name, path] of files2) entries.push({ name, blob: name.endsWith("/") ? new Blob([]) : await fs.readBlob(path) });
    const blob = await sdk_default.zip(entries);
    await fs.write(P(out), blob);
    const empty = entries.filter((e) => e.name.endsWith("/")).length;
    return `${P(out)}: ${entries.length - empty} files${empty ? ` and ${empty} empty folder${empty > 1 ? "s" : ""}` : ""}, ${sdk_default.fmtBytes(blob.size)}`;
  },
  async unzip(args2) {
    const [f, [file, dest]] = flags(args2);
    if (!file) throw new Error("usage: unzip [-o] <file.zip> [dest]");
    const target = P(dest || ".");
    const n = await sdk_default.unzipTo(await fs.readBlob(P(file)), target, (names) => {
      if (f.has("o")) return true;
      throw Object.assign(new Error(`already there: ${sdk_default.someOf(names)}. unzip -o replaces what is there.`), { status: 409, statusText: "Conflict" });
    });
    return `Extracted ${n} files to ${target}`;
  },
  async find([dir = ".", ...rest]) {
    const nameIdx = rest.indexOf("-name");
    const pat = nameIdx >= 0 ? rest[nameIdx + 1] : null;
    const re = pat ? new RegExp("^" + pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i") : null;
    const list = await sdk_default.walk(P(dir), { includeDirs: true });
    return list.filter((f) => !re || re.test(f.path.split("/").pop())).map((f) => f.path).join("\n");
  },
  async store([sub, ...rest]) {
    if (!sub) {
      await sdk_default.run("store");
      return "Opened App Store.";
    }
    const installed = /* @__PURE__ */ new Set();
    for (const e of await fs.list("/apps").catch(() => [])) if (e.name.endsWith(".wapp")) installed.add(e.name.slice(0, -5));
    if (sub === "ls" || sub === "list") {
      return INSTALLABLE.map((a) => `${installed.has(slugOf2(a)) ? "\u2713" : " "} ${pad2(slugOf2(a), 14)} ${pad2(a.size || "", 9)} ${pad2(a.license, 11)} ${a.name}: ${a.desc.split(". ")[0].replace(/\.$/, "")}`).join("\n") + "\n\nstore install <app> downloads one into /apps/<app>/. The App Store also has websites; type `store` to browse.";
    }
    if (sub === "install") {
      const want = rest.join(" ").toLowerCase();
      if (!want) throw new Error("usage: store install <app>   (store ls lists them)");
      const app = INSTALLABLE.find((a) => slugOf2(a) === want || a.name.toLowerCase() === want);
      if (!app) throw Object.assign(new Error(`${want}: no such app in the store (store ls lists them)`), { status: 404, statusText: "Not Found" });
      const bundled = !/--wapp-mode:\s*shared/.test(await fs.read("/etc/kernel.css").catch(() => ""));
      const line = print(`${app.name}: asking for the file list of ${sourceId(app.install)}\u2026`, "term-dim");
      const p = await install2(app, { bundled, onProgress: (x) => {
        line.textContent = `${app.name}: ${x.done}/${x.total} files, ${sdk_default.fmtBytes(x.bytes)} of ${sdk_default.fmtBytes(x.totalBytes)} (via ${x.via})`;
      } });
      return `Installed ${app.name} (${app.license}) -> ${p}. Run it with: open ${slugOf2(app)}`;
    }
    throw new Error("usage: store [ls | install <app>]");
  },
  /* ---- developing WOrS in WOrS (docs/self-hosting.md) ---- */
  async gh(args2) {
    const [cmd, sub, ...rest] = args2;
    const opt = (names, list = rest) => {
      const i = list.findIndex((a) => names.includes(a));
      if (i < 0) return void 0;
      const v = list[i + 1];
      list.splice(i, 2);
      return v;
    };
    const bool = (name, list = rest) => {
      const i = list.indexOf(name);
      if (i >= 0) list.splice(i, 1);
      return i >= 0;
    };
    const progress = (m) => print(m, "term-dim");
    if (cmd === "auth") {
      if (sub === "login") {
        print("Paste a GitHub token. A classic token with the public_repo scope works; so does a fine-grained one with", "term-dim");
        print("Contents and Pull requests (read and write). Make one at https://github.com/settings/tokens", "term-dim");
        const t = await ask2("? Token: ", { secret: true });
        if (!t || !t.trim()) throw Object.assign(new Error("no token given"), { status: 400, statusText: "Bad Request" });
        const { data, headers } = await api("GET", "/user", void 0, { tok: t.trim() });
        await setToken(t);
        const scopes = headers.get("x-oauth-scopes");
        return `Logged in to github.com as ${data.login}${scopes ? ` (scopes: ${scopes})` : ""}.
The token is in ${TOKEN_FILE}. It leaves WOrS only as an Authorization header to api.github.com.`;
      }
      if (sub === "logout") {
        await clearToken();
        return `Logged out. Deleted ${TOKEN_FILE}.`;
      }
      if (sub === "status" || !sub) {
        if (!await token()) return "Not logged in. Run `gh auth login`. (Cloning public repositories works without it.)";
        const { data, headers } = await api("GET", "/user");
        return `Logged in to github.com as ${data.login}. Token: ${TOKEN_FILE}${headers.get("x-oauth-scopes") ? ` (scopes: ${headers.get("x-oauth-scopes")})` : ""}`;
      }
    }
    if (cmd === "repo" && sub === "clone") {
      const ref = opt(["-b", "--branch"]);
      const [repo, dir] = rest;
      const target = dir ? P(dir) : repo ? P(`/home/user/src/${parseRepo(repo).split("/")[1]}`) : DEFAULT_DIR;
      const r = await clone(repo || DEFAULT_REPO, target, { ref, onProgress: progress });
      return `Cloned ${r.repo}@${r.base} (${r.commit.slice(0, 7)}) into ${r.dir}.
Next: cd ${tilde(r.dir)}, \`code .\` to edit, \`hack\` to boot it, \`gh pr create\` to send it back.`;
    }
    if (cmd === "status") {
      const { root, meta, changes } = await status(cwd);
      const head = `On ${meta.branch ? `branch ${meta.branch} (${meta.pushRepo})` : `${meta.repo}@${meta.base}`}, at ${meta.commit.slice(0, 7)}${meta.pr ? `, PR #${meta.pr.number}` : ""}. Clone: ${tilde(root)}`;
      if (!changes.length) return head + "\nNothing changed. 304 Not Modified.";
      return [head, ...changes.map((c) => `  ${c.status}  ${c.path}`)].join("\n");
    }
    if (cmd === "diff") {
      const d = await diff(cwd, [sub, ...rest].filter(Boolean));
      return d || "No changes.";
    }
    if (cmd === "pr" && sub === "create") {
      const title = opt(["-t", "--title"]);
      const body = opt(["-b", "--body"]) || "";
      const branch = opt(["--branch", "-H", "--head"]);
      const draft = bool("--draft") || bool("-d");
      const r = await pullRequest(cwd, { title, body, branch, draft, onProgress: progress });
      if (!r.pushed) return `Nothing new to push. Pull request: ${r.pr.url}`;
      return r.created ? `Opened pull request #${r.pr.number}: ${r.pr.url}` : `Pushed ${r.commit.slice(0, 7)} to ${r.branch}, which updates #${r.pr.number}: ${r.pr.url}`;
    }
    if (cmd === "pr" && (sub === "view" || sub === "status")) {
      const root = await findRoot(cwd);
      const meta = root && await readMeta(root);
      if (!meta || !meta.pr) return 'No pull request yet for this clone. Make one: gh pr create -t "what it does"';
      if (bool("--web") || bool("-w")) {
        await sdk_default.run("browser", { url: meta.pr.url });
        return `Opened ${meta.pr.url}`;
      }
      return `#${meta.pr.number} ${meta.pr.url}  (branch ${meta.branch} on ${meta.pushRepo})`;
    }
    return "usage: gh auth login|status|logout\n       gh repo clone [owner/repo] [dir] [-b ref]\n       gh status | gh diff [path..]\n       gh pr create -t <title> [-b <body>] [--branch name] [--draft] | gh pr view [--web]";
  },
  git() {
    throw Object.assign(new Error("Git's wire protocol has no CORS headers, so browsers can't speak it to GitHub. Use `gh`, which speaks HTTP: gh repo clone, gh status, gh diff, gh pr create."), { status: 501, statusText: "Not Implemented" });
  },
  async code([target]) {
    const p = P(target || ".");
    await sdk_default.run("code", { path: p });
    return `Opened ${p} in Code.`;
  },
  async hack(args2) {
    const [sub, ...rest] = args2;
    const must2 = async (r) => {
      if (r.ok) return r;
      let msg = r.statusText;
      try {
        msg = (await r.json()).error || msg;
      } catch {
      }
      throw Object.assign(new Error(msg), { status: r.status, statusText: r.statusText });
    };
    if (sub === "ls") {
      const list = await (await must2(await req("GET", "sys/hack"))).json();
      if (!list.length) return "No dev machines. `hack` boots one from ~/src/wors.";
      return list.map((d) => `${pad2(d.name, 16)} ${pad2(tilde(d.src), 28)} ${d.url}`).join("\n");
    }
    if (sub === "rm") {
      if (!rest[0]) throw new Error("usage: hack rm <name>");
      await must2(await req("DELETE", `sys/hack/${encodeURIComponent(rest[0])}`));
      return `Deleted dev machine ${rest[0]} (and its disk). The source folder is untouched.`;
    }
    const bundles = args2.includes("--bundles");
    const target = args2.find((a) => !a.startsWith("--"));
    const dir = target ? P(target) : await findRoot(cwd) || DEFAULT_DIR;
    const name = dir.split("/").pop().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "dev";
    const info = await (await must2(await req("POST", `sys/hack/${name}`, { body: { src: dir, mode: bundles ? "bundles" : "source" } }))).json();
    for (const p2 of await proc.list()) if (p2.entry === info.url) await proc.kill(p2.pid).catch(() => {
    });
    const p = await proc.spawn({ name: `WOrS (${name})`, title: `WOrS, booted from ${tilde(dir)}`, icon: "\u{1F9EA}", entry: info.url });
    return `Booted ${tilde(dir)} as dev machine '${name}' (pid ${p.pid}).
Its kernel runs inside this one, and its apps run ${bundles ? "their built bundles, in QuickJS" : "straight from source (no build step)"}. Its disk is separate from yours.
Edit, then reload it (or run \`hack\` again).`;
  }
};
(async () => {
  renderPrompt();
  try {
    host = (await fs.read("/etc/hostname")).trim() || "wors";
  } catch {
  }
  try {
    const motd = await fs.read("/etc/motd");
    for (const l of motd.replace(/\n$/, "").split("\n")) print(l, "term-dim");
  } catch {
  }
  print("");
  renderPrompt();
  input.focus();
  if (sdk_default.args.run && sdk_default.args.report) {
    const echo = print("", "");
    echo.append(promptEl.cloneNode(true), sdk_default.args.run);
    const started = performance.now();
    capture = { lines: [], errors: 0 };
    inputLine.style.visibility = "hidden";
    busy = true;
    try {
      await execLine(sdk_default.args.run);
    } catch (e) {
      print(String(e && e.message || e), "term-err");
    } finally {
      busy = false;
      inputLine.style.visibility = "";
      renderPrompt();
    }
    const { lines, errors } = capture;
    capture = null;
    const report = { command: sdk_default.args.run, cwd, output: lines.join("\n"), failed: errors > 0, ms: Math.round(performance.now() - started) };
    await fs.write(norm(sdk_default.args.report), JSON.stringify(report), { parents: true }).catch((e) => print(`wsh: could not report back to ${sdk_default.args.report}: ${e.status || ""} ${e.message}`, "term-err"));
    input.focus();
  } else if (sdk_default.args.run) {
    await runTyped(sdk_default.args.run);
  }
})();

})().catch(error => console.error('WOrS application failed', error));
