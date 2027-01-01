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
async function place(ctx, name, range, root, top2) {
  const dir = `${root}/${name}`;
  const alias = unalias(range);
  if (alias) range = alias.range;
  const pin = ctx.pins && ctx.pins[name];
  if (ctx.pins && !(pin && !alias && pin.version === range)) throw fail(422, `${name}@${range} isn't on the list of packages to install. Not installing it.`);
  const doc = await packument(ctx, alias ? alias.name : name);
  if (pin && !(doc.versions && doc.versions[pin.version])) throw fail(404, `${name}@${pin.version} is no longer in the registry`);
  const v = pickVersion(doc, range);
  const existing = await readPkg(dir);
  if (existing && !pin && (existing.version === v.version || !top2 && satisfies(existing.version, range))) {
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
  if (offset + cdSize >= 4294967295) throw Object.assign(new Error("a zip file made here can hold up to 4 GB"), { status: 413, statusText: "Content Too Large" });
  const count = Math.min(files3.length, 65535);
  if (count === 65535) {
    const z = new DataView(new ArrayBuffer(76));
    const u64 = (at, n) => z.setBigUint64(at, BigInt(n), true);
    z.setUint32(0, 101075792, true);
    u64(4, 44);
    z.setUint16(12, 45, true);
    z.setUint16(14, 45, true);
    u64(24, files3.length);
    u64(32, files3.length);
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
    isolated: true,
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB` : fmtBytes(totalBytes),
    installed: (/* @__PURE__ */ new Date()).toISOString()
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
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

// apps/browser/browser.js
sdk_default.applyTheme("browser");
var $ = (id) => document.getElementById(id);
var HOME = base + "os/home.html";
var NEWTAB = "wors:newtab";
var CONF = "/home/user/.config/browser";
var DOWNLOADS = "/home/user/Downloads";
var FS = fs.url("/");
var SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock allow-storage-access-by-user-activation";
var ALLOW = "clipboard-read; clipboard-write; fullscreen; autoplay; microphone; camera; geolocation; encrypted-media; picture-in-picture; web-share";
var PRIVATE = !!sdk_default.args.private;
var unchained = null;
var unchainedHost = "";
var kernelSearch = null;
var ENGINES = {
  duckduckgo: { name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s" },
  google: { name: "Google", url: "https://www.google.com/search?q=%s" },
  bing: { name: "Bing", url: "https://www.bing.com/search?q=%s" },
  brave: { name: "Brave Search", url: "https://search.brave.com/search?q=%s" },
  startpage: { name: "Startpage", url: "https://www.startpage.com/do/search?q=%s" },
  ecosia: { name: "Ecosia", url: "https://www.ecosia.org/search?q=%s" },
  marginalia: { name: "Marginalia", url: "https://search.marginalia.nu/search?query=%s" },
  wikipedia: { name: "Wikipedia", url: "https://en.wikipedia.org/w/index.php?search=%s" }
};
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
  "nytimes.com",
  "search.brave.com",
  "startpage.com",
  "ecosia.org"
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
function chosenEngine() {
  if (settings.search === "custom" && (settings.customSearch || "").includes("%s")) return { name: host(settings.customSearch) || "your engine", url: settings.customSearch };
  if (ENGINES[settings.search]) return ENGINES[settings.search];
  if (kernelSearch) return Object.values(ENGINES).find((e) => e.url === kernelSearch) || { name: host(kernelSearch) || "your engine", url: kernelSearch };
  return unchained ? ENGINES.duckduckgo : ENGINES.marginalia;
}
function engine() {
  const e = chosenEngine();
  return !unchained && isBlocked(e.url.replace("%s", "x")) ? ENGINES.marginalia : e;
}
var searchUrl = (q) => engine().url.replace("%s", encodeURIComponent(q));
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
  if (["duckduckgo.com", "bing.com", "search.brave.com", "ecosia.org"].includes(h) && url2.searchParams.get("q")) return searchUrl(url2.searchParams.get("q"));
  if (h === "en.m.wikipedia.org") return u.replace("en.m.wikipedia.org", "en.wikipedia.org");
  return u;
}
var looksLikeUrl = (u) => /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("/") || u.startsWith("~") || /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(u) || /^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/.test(u);
function normalize(u) {
  u = (u || "").trim();
  if (!u) return NEWTAB;
  if (/^about:(newtab|home)$/i.test(u)) return NEWTAB;
  if (/^wors:/i.test(u)) return u.toLowerCase();
  if (u.startsWith("/") || u.startsWith("~")) return sdk_default.fs.url(u);
  if (/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^(localhost|\d+\.\d+\.\d+\.\d+):\d/.test(u)) return u;
  if (looksLikeUrl(u)) return (/^(localhost|\d+\.\d+\.\d+\.\d+)/.test(u) ? "http://" : "https://") + u;
  return searchUrl(u);
}
function displayUrl(u) {
  if (!u || u === NEWTAB) return "";
  if (u.startsWith(FS)) {
    try {
      return "/" + decodeURIComponent(u.slice(FS.length).split(/[?#]/)[0]);
    } catch {
      return u;
    }
  }
  return u;
}
var files2 = {
  bookmarks: `${CONF}/bookmarks.json`,
  history: `${CONF}/history.json`,
  settings: `${CONF}/settings.json`,
  session: `${CONF}/session.json`,
  readme: `${CONF}/README.md`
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
var README = `# The Browser's files

Everything the WOrS Browser remembers is in this folder, as JSON you can read,
edit, back up or delete. The Browser notices edits to bookmarks.json and
settings.json while it runs. Private windows write nothing here.

- bookmarks.json: [{ "title": "Wikipedia", "url": "https://en.wikipedia.org/" }, ...]
  in bar order. No file means the built-in defaults.
- history.json: [{ "url": "...", "title": "...", "t": 1700000000000 }, ...]
  oldest first, t in milliseconds since 1970. Kept to the last 2000 visits.
- settings.json: { "search": "duckduckgo", "customSearch": "https://example.com/?q=%s",
  "home": "wors:newtab", "startup": "newtab" | "restore", "bookmarksBar": true,
  "zoom": { "example.com": 1.25 } }. search is auto, custom, or one of
  ${Object.keys(ENGINES).join(", ")}.
- session.json: the open tabs of the last window used, and recently closed tabs:
  { "tabs": [{ "hist": [{ "url": "...", "title": "..." }], "pos": 0 }], "active": 0, "closed": [...] }

Downloads go to ${DOWNLOADS}. More in docs/browser.md in the WOrS source.
`;
var DEFAULTS = { search: "auto", customSearch: "", home: NEWTAB, startup: "newtab", bookmarksBar: true, zoom: {} };
var settings = { ...DEFAULTS, zoom: {} };
async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  applySettings();
  if (PRIVATE && !("search" in patch || "home" in patch || "startup" in patch || "bookmarksBar" in patch || "customSearch" in patch)) return;
  try {
    await writeJson(files2.settings, settings);
  } catch (e) {
    status(`${e.status || 500}: couldn't save settings (${e.message})`);
  }
}
function applySettings() {
  $("bookmarks").hidden = !settings.bookmarksBar;
  for (const t of tabs) applyZoom(t, false);
  updateChrome();
}
var bookmarks = null;
function defaultBookmarks() {
  const list = [
    { title: "\u{1F3E0} WOrS Home", url: HOME },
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
var bookmarked = (url2) => !!url2 && allBookmarks().find((b) => b.url === url2);
async function saveBookmarks(list) {
  bookmarks = list;
  renderBookmarks();
  for (const t of tabs) if (t.page === "wors:bookmarks" && t === cur()) renderPage(t);
  try {
    await writeJson(files2.bookmarks, list);
  } catch (e) {
    status(`${e.status || 500}: couldn't save bookmarks (${e.message})`);
  }
}
function toggleBookmark(t = cur()) {
  const url2 = currentUrl(t);
  if (!url2 || url2 === NEWTAB) return;
  const b = bookmarked(url2);
  if (b) {
    saveBookmarks(allBookmarks().filter((x) => x !== b));
    status(`Removed the bookmark "${b.title}".`);
  } else {
    const title = t.title || host(url2) || url2;
    saveBookmarks([...allBookmarks(), { title, url: url2 }]);
    status(`Bookmarked "${title}". \u2605 or Ctrl+D again removes it; the bookmarks page renames it.`);
  }
}
async function editBookmark(b, field) {
  const v = await sdk_default.ask(field === "url" ? "Bookmark address:" : "Bookmark name:", b[field]);
  if (v == null) return;
  saveBookmarks(allBookmarks().map((x) => x === b ? { ...x, [field]: field === "url" ? normalize(v) : v } : x));
}
function renderBookmarks() {
  const bar = $("bookmarks");
  bar.textContent = "";
  for (const b of allBookmarks()) {
    const el = document.createElement("button");
    el.textContent = b.title || host(b.url) || b.url;
    el.title = `${displayUrl(b.url) || b.url}
Right-click for more`;
    el.onclick = (e) => e.ctrlKey || e.metaKey ? newTab(b.url, { activate: e.shiftKey }) : e.shiftKey ? sdk_default.run("browser", { url: b.url }) : go(cur(), b.url);
    el.onauxclick = (e) => {
      if (e.button === 1) newTab(b.url, { activate: false });
    };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      popup([
        ["Open", () => go(cur(), b.url)],
        ["Open in new tab", () => newTab(b.url, { activate: false })],
        ["Open in private window", () => sdk_default.run("browser", { url: b.url, private: true })],
        "hr",
        ["Rename\u2026", () => editBookmark(b, "title")],
        ["Edit address\u2026", () => editBookmark(b, "url")],
        ["Remove", () => saveBookmarks(allBookmarks().filter((x) => x !== b))],
        "hr",
        ["Bookmark manager", () => openPage("wors:bookmarks")]
      ], { x: e.clientX, y: e.clientY });
    };
    bar.append(el);
  }
  updateStar();
}
var historyCache = [];
var pendingHistory = [];
var historyTimer = 0;
function recordHistory(url2, title) {
  if (PRIVATE || !url2 || url2.startsWith("wors:") || url2 === "about:blank" || url2.includes("/os/blocked.html")) return;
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
function places() {
  const map = /* @__PURE__ */ new Map();
  for (const h of historyCache.concat(pendingHistory)) {
    const p = map.get(h.url) || { url: h.url, title: "", n: 0, t: 0 };
    p.n++;
    p.t = Math.max(p.t, h.t);
    if (h.title) p.title = h.title;
    map.set(h.url, p);
  }
  return [...map.values()];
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
  if (/^(data|blob):/i.test(u)) return "download";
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
    if (unchained && isWeb(url2) && !isOurs(url2)) {
      const r = await extFetch({ url: url2, jobId }, (p) => {
        d.got = p.got;
        d.size = p.size || d.size;
        refreshDownloads();
      });
      if (r.status >= 400) throw new HttpError(r.status, r.statusText || "");
      blob = r.blob;
      if (r.filename && !filename) d.name = r.filename;
    } else {
      let res;
      try {
        res = await fetch(url2);
      } catch {
        throw new HttpError(451, "Unavailable For Legal Reasons: that server didn't send CORS headers, so your browser won't hand the bytes to WOrS. WOrS Unchained can.");
      }
      if (!res.ok) throw new HttpError(res.status, res.statusText);
      const cd = (res.headers.get("content-disposition") || "").match(/filename\s*=\s*"?([^";]+)"?/i);
      if (cd && !filename) d.name = cd[1];
      d.size = +(res.headers.get("content-length") || 0);
      refreshDownloads();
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
var closed = [];
var cur = () => active;
var token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
function newTab(url2 = NEWTAB, { activate = true, append = false, hist = null, pos = 0, at = null } = {}) {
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
    pageEl: null,
    caps: [],
    adopted: false,
    needZoom: false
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
  t.el.draggable = true;
  t.el.innerHTML = '<span class="wors-browser-tab-icon"></span><span class="wors-browser-tab-title"></span><button class="wors-browser-tab-close" title="Close tab (Ctrl+W)">\xD7</button>';
  t.el.addEventListener("mousedown", (e) => {
    if (e.button === 0) activateTab(t);
  });
  t.el.addEventListener("auxclick", (e) => {
    if (e.button === 1) closeTab(t);
  });
  t.el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    tabMenu(t, e);
  });
  t.el.querySelector("button").addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(t);
  });
  dragTab(t);
  let i = at != null ? Math.min(at, tabs.length) : activate || append || !active ? tabs.length : tabs.indexOf(active) + 1;
  if (at == null && !activate && !append && active) while (tabs[i] && tabs[i].openedBy === active.id) i++;
  if (!activate && active) t.openedBy = active.id;
  $("tabs").insertBefore(t.el, tabs[i] ? tabs[i].el : $("newtab"));
  tabs.splice(i, 0, t);
  if (activate || !active) activateTab(t);
  if (hist && hist.length) {
    t.hist = hist.map((h) => ({ url: String(h.url), title: String(h.title || "") }));
    t.pos = Math.max(0, Math.min(pos, t.hist.length - 1));
    load(t);
  } else go(t, url2);
  saveSession();
  return t;
}
function closeTab(t) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  if (t.hist.length && !(t.hist.length === 1 && t.hist[0].url === NEWTAB)) {
    closed.unshift({ hist: t.hist.slice(-50), pos: Math.max(0, t.pos - Math.max(0, t.hist.length - 50)), index: i, title: t.title });
    closed = closed.slice(0, 25);
  }
  tabs.splice(i, 1);
  t.frame.remove();
  t.pageEl.remove();
  t.el.remove();
  saveSession();
  if (!tabs.length) {
    closeFind();
    sdk_default.exit().then(() => {
      if (!sdk_default.pid) newTab();
    });
    return;
  }
  if (active === t) {
    const opener = tabs.find((x) => x.id === t.openedBy);
    activateTab(opener && Math.abs(tabs.indexOf(opener) - i) <= 1 ? opener : tabs[Math.min(i, tabs.length - 1)]);
  }
}
function reopenClosed() {
  const c = closed.shift();
  if (!c) {
    status("204 No Content: no closed tabs to reopen.");
    return;
  }
  newTab(null, { hist: c.hist, pos: c.pos, at: c.index });
}
function activateTab(t) {
  const was = active;
  active = t;
  for (const x of tabs) {
    x.el.classList.toggle("active", x === t);
    x.el.setAttribute("aria-selected", x === t ? "true" : "false");
    x.frame.hidden = x !== t || !!x.page;
    x.pageEl.hidden = x !== t || !x.page;
  }
  t.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (t.page) renderPage(t);
  if (was !== t) {
    closeFind();
    saveSession();
  }
  updateChrome();
}
function moveTab(t, to) {
  const from = tabs.indexOf(t);
  to = Math.max(0, Math.min(to, tabs.length - 1));
  if (from < 0 || from === to) return;
  tabs.splice(from, 1);
  tabs.splice(to, 0, t);
  $("tabs").insertBefore(t.el, tabs[to + 1] ? tabs[to + 1].el : $("newtab"));
  t.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  saveSession();
}
var dragged = null;
function dragTab(t) {
  const clear = () => {
    for (const x of tabs) x.el.classList.remove("drop-before", "drop-after");
  };
  const after = (e) => {
    const r = t.el.getBoundingClientRect();
    return e.clientX > r.left + r.width / 2;
  };
  t.el.addEventListener("dragstart", (e) => {
    dragged = t;
    t.el.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/uri-list", currentUrl(t));
    e.dataTransfer.setData("text/plain", displayUrl(currentUrl(t)) || t.title);
  });
  t.el.addEventListener("dragend", () => {
    t.el.classList.remove("dragging");
    clear();
    dragged = null;
  });
  t.el.addEventListener("dragover", (e) => {
    if (!dragged || dragged === t) return;
    e.preventDefault();
    clear();
    t.el.classList.add(after(e) ? "drop-after" : "drop-before");
  });
  t.el.addEventListener("dragleave", () => t.el.classList.remove("drop-before", "drop-after"));
  t.el.addEventListener("drop", (e) => {
    if (!dragged || dragged === t) return;
    e.preventDefault();
    const d = dragged;
    const from = tabs.indexOf(d);
    let to = tabs.indexOf(t) + (after(e) ? 1 : 0);
    if (from < to) to--;
    clear();
    moveTab(d, to);
  });
}
function tabMenu(t, e) {
  const i = tabs.indexOf(t);
  popup([
    ["New tab to the right", () => newTab(NEWTAB, { at: i + 1 })],
    "hr",
    ["Reload", () => reload(t)],
    ["Duplicate", () => newTab(null, { hist: t.hist, pos: t.pos, at: i + 1 })],
    [bookmarked(currentUrl(t)) ? "Remove bookmark" : "Bookmark", () => toggleBookmark(t)],
    ["Move to a new window", () => {
      const u = currentUrl(t);
      sdk_default.run("browser", { url: u });
      closeTab(t);
    }, { disabled: tabs.length < 2 }],
    "hr",
    ["Close", () => closeTab(t), { kbd: "Ctrl+W" }],
    ["Close other tabs", () => {
      for (const x of tabs.slice()) if (x !== t) closeTab(x);
    }, { disabled: tabs.length < 2 }],
    ["Close tabs to the right", () => {
      for (const x of tabs.slice(i + 1)) closeTab(x);
    }, { disabled: i === tabs.length - 1 }],
    ["Reopen closed tab", reopenClosed, { kbd: "Ctrl+Shift+T", disabled: !closed.length }]
  ], { x: e.clientX, y: e.clientY });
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
  if (t === cur()) {
    $("progress").hidden = !t.loading;
    $("reload").textContent = t.loading ? "\u2715" : "\u27F3";
    $("reload").title = t.loading ? "Stop (Esc)" : "Reload (Ctrl+R)";
  }
}
function currentUrl(t = cur()) {
  return t && t.hist[t.pos] ? t.hist[t.pos].url : "";
}
function updateChrome() {
  const t = cur();
  if (!t) return;
  renderTab(t);
  if (document.activeElement !== $("url")) $("url").value = displayUrl(t.page && t.page !== "wors:error" ? t.page : currentUrl(t));
  $("url").title = t.moved ? MOVED : "";
  $("back").disabled = t.pos <= 0;
  $("fwd").disabled = t.pos >= t.hist.length - 1;
  updateStar();
  updateZoomBadge();
  const name = t.title || host(currentUrl(t)) || "New tab";
  sdk_default.setTitle(`Browser${PRIVATE ? " (private)" : ""}: ${name.slice(0, 50)}`).catch(() => {
  });
}
function updateStar() {
  const u = currentUrl();
  const on2 = !!bookmarked(u);
  $("star").textContent = on2 ? "\u2605" : "\u2606";
  $("star").classList.toggle("on", on2);
  $("star").title = on2 ? "Remove bookmark (Ctrl+D)" : "Bookmark this page (Ctrl+D)";
  $("star").disabled = !u || u === NEWTAB;
}
var MOVED = "This page went somewhere else. WOrS Lite can't see where, so the address bar shows the last address it knows. WOrS Unchained can.";
var status = (s) => {
  $("status").textContent = s;
};
var sessionTimer = 0;
var snap = (t) => {
  const drop = Math.max(0, t.hist.length - 50);
  return { hist: t.hist.slice(drop).map((h) => ({ url: h.url, title: h.title })), pos: Math.max(0, t.pos - drop) };
};
function saveSession() {
  if (PRIVATE || booting) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    writeJson(files2.session, { version: 1, saved: Date.now(), tabs: tabs.map(snap), active: Math.max(0, tabs.indexOf(active)), closed }).catch(() => {
    });
  }, 800);
}
function go(t, input, push = true) {
  if (!t) return;
  const url2 = normalize(input);
  if (url2 === "wors:store") {
    sdk_default.run("store").catch(() => {
    });
    return;
  }
  if (url2 === "wors:private") {
    sdk_default.run("browser", { private: true }).catch(() => {
    });
    return;
  }
  if (push) {
    t.hist.splice(t.pos + 1);
    t.hist.push({ url: url2, title: "" });
    t.pos = t.hist.length - 1;
  }
  if (!url2.startsWith("wors:") && isWeb(url2) && engine() !== chosenEngine() && url2.startsWith(engine().url.split("%s")[0]) && input !== url2) {
    status(`${chosenEngine().name} refuses to load inside frames, so this search went to ${engine().name}. WOrS Unchained fixes that.`);
  }
  load(t);
  saveSession();
}
function load(t) {
  const url2 = currentUrl(t);
  t.error = null;
  t.caps = [];
  t.adopted = false;
  t.moved = false;
  if (url2.startsWith("wors:")) {
    if (t === cur()) status("");
    t.page = url2;
    t.title = pageTitle(url2);
    t.loading = false;
    t.hist[t.pos].title = t.title;
    if (t === cur()) {
      activateTab(t);
    }
    renderTab(t);
    return;
  }
  t.page = null;
  const target = rewrite(url2);
  let src = target;
  if (t === cur()) status("");
  if (target !== url2 && t === cur()) status(`Rewrote to ${target} (the embeddable version).`);
  if (!unchained && isBlocked(target)) {
    src = `${base}os/blocked.html?url=${encodeURIComponent(target)}&m=${sdk_default.machine}&unchain=1`;
    if (t === cur()) status(`${host(target)} sends X-Frame-Options, so it can't run inside WOrS Lite. WOrS Unchained fixes that; \u2630 > Open in a real tab works too.`);
  }
  if (!unchained) recordHistory(target, "");
  t.expect = true;
  t.loading = true;
  t.title = host(target) || displayUrl(target).split("/").pop() || target;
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
    saveSession();
  }
}
function forward(t = cur()) {
  if (t && t.pos < t.hist.length - 1) {
    t.pos++;
    load(t);
    saveSession();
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
function stop(t = cur()) {
  if (!t || !t.loading) return;
  try {
    t.frame.contentWindow.stop();
  } catch {
  }
  t.loading = false;
  t.expect = false;
  if (t === cur()) updateChrome();
  else renderTab(t);
}
function onReport(t, { url: url2, title, icon }) {
  if (!url2 || url2 === "about:blank") return;
  const entry = t.hist[t.pos];
  let moved = false;
  if (t.expect || !entry) {
    t.expect = false;
    if (entry) entry.url = url2;
    else {
      t.hist.push({ url: url2, title: "" });
      t.pos = t.hist.length - 1;
    }
    moved = true;
  } else if (entry.url !== url2) {
    t.hist.splice(t.pos + 1);
    t.hist.push({ url: url2, title: "" });
    t.pos = t.hist.length - 1;
    moved = true;
  }
  t.moved = false;
  t.hist[t.pos].title = title || "";
  t.title = title || host(url2) || displayUrl(url2).split("/").pop() || url2;
  if (icon !== void 0) t.icon = icon;
  t.page = null;
  recordHistory(url2, title);
  if (moved) saveSession();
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
      hookFrame(t, w);
    } else if (href.includes("/os/blocked.html")) {
      t.expect = false;
      t.icon = "\u26D4";
      t.title = `403: ${host(currentUrl(t))}`;
    }
  } catch {
  }
  t.adopted = false;
  t.caps = same ? ["find", "zoom", "print"] : [];
  if (!same && !unchained) {
    if (!t.expect) {
      t.moved = true;
      if (t === cur()) status(MOVED);
    }
    t.expect = false;
  }
  if (!same && unchained) {
    t.needZoom = true;
    t.frame.contentWindow.postMessage({ worsUnchained: "adopt", token: t.token }, "*");
  }
  if (t === cur()) updateChrome();
  else renderTab(t);
}
function hookFrame(t, w) {
  const doc = w.document;
  const onClick = (e) => {
    if (e.type === "click" && e.button !== 0 || e.type === "auxclick" && e.button !== 1 || e.defaultPrevented) return;
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    const href = a.href;
    if (a.hasAttribute("download")) {
      e.preventDefault();
      download2(href, { filename: a.getAttribute("download") || "" });
      return;
    }
    if (!/^(https?|blob|data):/i.test(href)) return;
    const target = (a.getAttribute("target") || "").toLowerCase();
    const background = e.button === 1 || e.ctrlKey || e.metaKey;
    if (background || e.shiftKey || target === "_blank" || target && !["_self", "_top", "_parent"].includes(target)) {
      e.preventDefault();
      if (e.shiftKey && !background) sdk_default.run("browser", { url: href, private: PRIVATE || void 0 });
      else newTab(href, { activate: !background || e.shiftKey });
    } else if (target === "_top" || target === "_parent") {
      e.preventDefault();
      go(t, href);
    }
  };
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("auxclick", onClick, true);
  doc.addEventListener("keydown", (e) => {
    if (reservedKey(e) && shortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  w.addEventListener("keydown", (e) => {
    if (!e.defaultPrevented && !reservedKey(e) && shortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  applyZoom(t, false);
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
      if (Array.isArray(m.caps)) t.caps = m.caps.map(String);
      onReport(t, { url: String(m.url || ""), title: String(m.title || ""), icon: String(m.icon || "") });
      if (t.needZoom) {
        t.needZoom = false;
        applyZoom(t, false);
      }
      break;
    case "open-tab":
      if (isWeb(m.url)) newTab(m.url, { activate: !m.background });
      break;
    case "download":
      if (typeof m.jobId === "string") download2(String(m.url || ""), { jobId: m.jobId, filename: String(m.filename || "") });
      break;
    case "find-result":
      if (t === cur()) showFindCount(+m.count || 0, +m.index || 0);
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
  if (/CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE/i.test(e)) return [502, "Bad Gateway", "The server is there, but it hung up."];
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
var findIndex = 0;
var findOpen = () => !$("find").hidden;
function openFind() {
  $("find").hidden = false;
  $("findq").focus();
  $("findq").select();
  if ($("findq").value) runFind(false, true);
}
function closeFind() {
  if (!findOpen()) return;
  $("find").hidden = true;
  $("findcount").textContent = "";
  const t = cur();
  if (t && t.adopted && t.caps.includes("find")) t.frame.contentWindow.postMessage({ worsUnchained: "find", token: t.token, q: "" }, "*");
}
function showFindCount(count, index) {
  findIndex = index;
  $("findcount").textContent = $("findq").value ? count ? `${index} of ${count}` : "0 of 0" : "";
}
function findIn(w, q, backwards, fresh) {
  const text = String(w.document.body ? w.document.body.innerText : "").toLowerCase();
  const needle = q.toLowerCase();
  let count = 0;
  for (let i = text.indexOf(needle); needle && i >= 0; i = text.indexOf(needle, i + needle.length)) count++;
  if (!count) {
    if (w.getSelection()) w.getSelection().removeAllRanges();
    return [0, 0];
  }
  if (fresh) {
    w.getSelection().removeAllRanges();
    findIndex = 0;
  }
  w.find(q, false, backwards, true, false, false, false);
  const index = backwards ? findIndex <= 1 ? count : findIndex - 1 : findIndex >= count ? 1 : findIndex + 1;
  return [count, index];
}
function runFind(backwards = false, fresh = false) {
  const t = cur();
  const q = $("findq").value;
  if (!t) return;
  if (!q) {
    showFindCount(0, 0);
    return;
  }
  if (t.page) {
    status("Find works on web pages, not on the Browser's own pages. Use the search box on this page.");
    showFindCount(0, 0);
    return;
  }
  let w = null;
  try {
    w = t.frame.contentWindow;
    if (!w.document) w = null;
  } catch {
    w = null;
  }
  if (w) {
    const [n, i] = findIn(w, q, backwards, fresh);
    showFindCount(n, i);
    return;
  }
  if (t.adopted && t.caps.includes("find")) {
    t.frame.contentWindow.postMessage({ worsUnchained: "find", token: t.token, q, backwards, fresh }, "*");
    return;
  }
  $("findcount").textContent = "n/a";
  status(unchained ? `Find needs a newer WOrS Unchained for ${host(currentUrl(t))}: update the extension and reload WOrS.` : `Find can't look inside ${host(currentUrl(t))}: your browser keeps other sites' pages sealed from WOrS Lite. WOrS Unchained, the desktop app and the bootable image can; \u2630 > Open in a real tab works too.`);
}
var ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
var zoomKey = (t) => t.page ? "wors:" : host(currentUrl(t)) || "wors:";
var zoomOf = (t) => t ? (settings.zoom || {})[zoomKey(t)] || 1 : 1;
function zoom(dir, t = cur()) {
  if (!t) return;
  const z = zoomOf(t);
  let next = 1;
  if (dir > 0) next = ZOOMS.find((x) => x > z + 1e-3) || ZOOMS[ZOOMS.length - 1];
  else if (dir < 0) next = [...ZOOMS].reverse().find((x) => x < z - 1e-3) || ZOOMS[0];
  const all = { ...settings.zoom || {} };
  if (next === 1) delete all[zoomKey(t)];
  else all[zoomKey(t)] = next;
  saveSettings({ zoom: all });
  for (const x of tabs) if (zoomKey(x) === zoomKey(t)) applyZoom(x, x === t);
}
function applyZoom(t, tell = true) {
  const z = zoomOf(t);
  const css = z === 1 ? "" : String(z);
  if (t.page) {
    t.pageEl.style.zoom = css;
    return;
  }
  try {
    const d = t.frame.contentWindow.document;
    if (d && d.documentElement) {
      d.documentElement.style.zoom = css;
      return;
    }
  } catch {
  }
  if (t.adopted && t.caps.includes("zoom")) {
    t.frame.contentWindow.postMessage({ worsUnchained: "zoom", token: t.token, zoom: z }, "*");
  } else if (tell && t === cur()) {
    status(`Zoom can't reach inside ${host(currentUrl(t))} in WOrS Lite (other sites' pages are sealed). WOrS Unchained can; your browser's own zoom works on all of WOrS.`);
  }
  if (t === cur()) updateZoomBadge();
}
function updateZoomBadge() {
  const z = zoomOf(cur());
  $("zoom").textContent = `${Math.round(z * 100)}%`;
  $("zoom").classList.toggle("on", z !== 1);
}
function printPage(t = cur()) {
  if (!t) return;
  if (t.page) {
    status("There's nothing to print on the Browser's own pages.");
    return;
  }
  try {
    const w = t.frame.contentWindow;
    if (w.document) {
      w.focus();
      w.print();
      return;
    }
  } catch {
  }
  if (t.adopted && t.caps.includes("print")) {
    t.frame.contentWindow.postMessage({ worsUnchained: "print", token: t.token }, "*");
    return;
  }
  status(`WOrS Lite can't print ${host(currentUrl(t))}: only the page itself can ask to be printed, and it's sealed off. \u2630 > Open in a real tab, then print there. WOrS Unchained can print it here.`);
}
function toggleFull(on2 = !document.body.classList.contains("wors-browser-full")) {
  document.body.classList.toggle("wors-browser-full", on2);
  try {
    if (on2 && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {
    });
    if (!on2 && document.fullscreenElement) document.exitFullscreen().catch(() => {
    });
  } catch {
  }
  if (on2) setTimeout(() => status("Full screen: F11 or Esc to leave."), 0);
}
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) document.body.classList.remove("wors-browser-full");
});
function shortcut(e) {
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  const code = e.code || "";
  const t = cur();
  if (mod) {
    const digit = /^Digit([1-9])$/.exec(code);
    if (digit) {
      const n = +digit[1];
      activateTab(n === 9 ? tabs[tabs.length - 1] : tabs[Math.min(n, tabs.length) - 1]);
      return true;
    }
    if (code === "Tab" || code === "PageDown" || code === "PageUp") {
      const dir = code === "PageUp" || code === "Tab" && e.shiftKey ? -1 : 1;
      const i = tabs.indexOf(t);
      if (e.shiftKey && code !== "Tab") moveTab(t, i + dir);
      else activateTab(tabs[(i + dir + tabs.length) % tabs.length]);
      return true;
    }
    if (e.shiftKey) {
      switch (code) {
        case "KeyT":
          reopenClosed();
          return true;
        case "KeyN":
          sdk_default.run("browser", { private: true }).catch(() => {
          });
          return true;
        case "KeyB":
          saveSettings({ bookmarksBar: !settings.bookmarksBar });
          return true;
        case "KeyO":
          openPage("wors:bookmarks");
          return true;
        case "KeyG":
          if (findOpen()) runFind(true);
          else openFind();
          return true;
        case "Equal":
          zoom(1);
          return true;
        case "Delete":
          openPage("wors:settings");
          return true;
        default:
          return false;
      }
    }
    switch (code) {
      case "KeyT":
        newTab();
        focusUrl();
        return true;
      case "KeyW":
        closeTab(t);
        return true;
      case "KeyN":
        sdk_default.run("browser", PRIVATE ? { private: true } : {}).catch(() => {
        });
        return true;
      case "KeyL":
      case "KeyK":
        focusUrl();
        return true;
      case "KeyF":
        openFind();
        return true;
      case "KeyG":
        if (findOpen()) runFind(false);
        else openFind();
        return true;
      case "KeyD":
        toggleBookmark();
        return true;
      case "KeyH":
        openPage("wors:history");
        return true;
      case "KeyJ":
        openPage("wors:downloads");
        return true;
      case "KeyR":
        reload();
        return true;
      case "KeyP":
        printPage();
        return true;
      case "KeyS":
        savePage();
        return true;
      case "Equal":
      case "NumpadAdd":
        zoom(1);
        return true;
      case "Minus":
      case "NumpadSubtract":
        zoom(-1);
        return true;
      case "Digit0":
      case "Numpad0":
        zoom(0);
        return true;
      default:
        return false;
    }
  }
  if (e.altKey && e.shiftKey && !e.ctrlKey && code === "ArrowLeft") {
    back();
    return true;
  }
  if (e.altKey && e.shiftKey && !e.ctrlKey && code === "ArrowRight") {
    forward();
    return true;
  }
  if (e.altKey && !e.ctrlKey && code === "Home") {
    go(t, settings.home || NEWTAB);
    return true;
  }
  if (e.altKey && !e.ctrlKey && !e.shiftKey && code === "KeyD") {
    focusUrl();
    return true;
  }
  if (e.key === "F5") {
    reload();
    return true;
  }
  if (e.key === "F6") {
    focusUrl();
    return true;
  }
  if (e.key === "F11") {
    toggleFull();
    return true;
  }
  if (e.key === "F3") {
    if (findOpen()) runFind(!!e.shiftKey);
    else openFind();
    return true;
  }
  return false;
}
function reservedKey(e) {
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  return mod && (e.shiftKey ? /^(KeyT|KeyN|Tab|PageUp|PageDown)$/ : /^(KeyT|KeyW|KeyN|KeyL|Tab|PageUp|PageDown|Digit[1-9])$/).test(e.code || "");
}
function focusUrl() {
  $("url").focus();
  $("url").select();
}
function onKey(m) {
  if (shortcut(m)) return;
  if (m.key === "Escape") {
    if (findOpen()) closeFind();
    else if (cur() && cur().loading) stop();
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
  "wors:newtab": ["New tab", "\u2728"],
  "wors:history": ["History", "\u{1F558}"],
  "wors:bookmarks": ["Bookmarks", "\u2B50"],
  "wors:downloads": ["Downloads", "\u2B07\uFE0F"],
  "wors:settings": ["Browser settings", "\u2699\uFE0F"],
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
  if (onOpen) {
    a.onclick = (e) => onOpen(e);
    a.onauxclick = (e) => {
      if (e.button === 1) onOpen(e);
    };
  }
  r.append(a);
  if (sub) r.append(Object.assign(document.createElement("small"), { textContent: sub }));
  for (const [label2, fn, cls] of buttons) {
    const b = document.createElement("button");
    b.textContent = label2;
    if (cls) b.className = cls;
    b.onclick = fn;
    r.append(b);
  }
  return r;
}
function openPage(p) {
  const t = tabs.find((x) => x.page === p);
  if (t) activateTab(t);
  else if (cur() && currentUrl(cur()) === NEWTAB) go(cur(), p);
  else newTab(p);
}
var openFromPage = (url2) => (e) => e.ctrlKey || e.metaKey || e.button === 1 ? newTab(url2, { activate: false }) : go(cur(), url2);
var para = (text) => Object.assign(document.createElement("p"), { textContent: text });
async function renderPage(t) {
  const el = t.pageEl;
  const p = t.page;
  el.className = "wors-browser-page";
  el.style.zoom = zoomOf(t) === 1 ? "" : String(zoomOf(t));
  if (p === NEWTAB) renderNewTab(t, el);
  else if (p === "wors:history") {
    el.innerHTML = '<h1>History</h1><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="hq" placeholder="Search history" style="flex:1"><button id="hclear" class="danger">Clear history</button></div><div id="hlist"></div>';
    if (PRIVATE) el.querySelector("h1").after(para("This is a private window: nothing you do in it is added here."));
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
        out.append(row("", h.title || displayUrl(h.url), `${new Date(h.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}  ${host(h.url) || displayUrl(h.url)}`, openFromPage(h.url), [
          ["\xD7", async () => {
            const all = await readJson(files2.history, []);
            historyCache = all.filter((x) => !(x.url === h.url && x.t === h.t));
            await writeJson(files2.history, historyCache);
            list.splice(list.indexOf(h), 1);
            draw();
          }]
        ]));
      }
      if (!n) out.append(para(q ? "404: nothing in your history matches that." : "204 No Content. You haven't been anywhere yet."));
    };
    el.querySelector("#hq").oninput = draw;
    el.querySelector("#hclear").onclick = async () => {
      if (!confirm("Clear all browsing history?")) return;
      pendingHistory = [];
      historyCache = [];
      await writeJson(files2.history, []);
      renderPage(t);
    };
    draw();
  } else if (p === "wors:bookmarks") {
    el.innerHTML = `<h1>Bookmarks</h1><p>Saved in <code>${esc(files2.bookmarks)}</code>. They're also the bar under the address bar (Ctrl+Shift+B shows or hides it).</p>
      <div class="toolbar" style="border:0;padding:8px 0;background:none"><button id="badd">Add a bookmark\u2026</button><button id="bfile">Open the file</button></div><div id="blist"></div>`;
    const out = el.querySelector("#blist");
    const list = allBookmarks();
    el.querySelector("#badd").onclick = async () => {
      const url2 = await sdk_default.ask("Address to bookmark:", "");
      if (!url2) return;
      const title = await sdk_default.ask("Name:", host(normalize(url2)) || url2);
      if (title != null) saveBookmarks([...allBookmarks(), { title, url: normalize(url2) }]);
    };
    el.querySelector("#bfile").onclick = async () => {
      if (!bookmarks) await saveBookmarks(allBookmarks());
      sdk_default.open(files2.bookmarks).catch((e) => status(e.message));
    };
    list.forEach((b, i) => {
      out.append(row("", b.title || b.url, displayUrl(b.url) || b.url, openFromPage(b.url), [
        ["\u2191", () => {
          if (i > 0) {
            const l = list.slice();
            [l[i - 1], l[i]] = [l[i], l[i - 1]];
            saveBookmarks(l);
          }
        }],
        ["\u2193", () => {
          if (i < list.length - 1) {
            const l = list.slice();
            [l[i + 1], l[i]] = [l[i], l[i + 1]];
            saveBookmarks(l);
          }
        }],
        ["Rename", () => editBookmark(b, "title")],
        ["Edit address", () => editBookmark(b, "url")],
        ["Remove", () => saveBookmarks(list.filter((x) => x !== b)), "danger"]
      ]));
    });
    if (!list.length) out.append(para("204 No Content. Press \u2606 (or Ctrl+D) on a page to bookmark it."));
  } else if (p === "wors:downloads") {
    el.innerHTML = `<h1>Downloads</h1><p>Downloads go to <code>${DOWNLOADS}</code>, in the WOrS filesystem, so Files shows them too.${unchained ? "" : " In WOrS Lite, only your own files and sites that send CORS headers can be downloaded, and a download link on another site goes to your real computer instead."}</p><div class="toolbar" style="border:0;padding:8px 0;background:none"><input id="durl" placeholder="Download a URL\u2026" style="flex:1"><button id="dgo" class="primary">Download</button><button id="dfiles">Open in Files</button></div><div id="dlist"></div>`;
    const out = el.querySelector("#dlist");
    el.querySelector("#dgo").onclick = () => {
      const u = normalize(el.querySelector("#durl").value);
      if (isWeb(u) || /^(data|blob):/.test(u)) download2(u);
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
        d.state === "failed" ? d.error : d.state === "done" ? `${fmtBytes(d.size)}  ${host(d.url) || "this page"}` : `${fmtBytes(d.got)}${d.size ? " of " + fmtBytes(d.size) : ""}`,
        d.path ? () => sdk_default.open(d.path).catch((e) => status(e.message)) : null,
        d.state === "failed" ? [["Retry", () => download2(d.url)]] : d.state === "done" ? [["Show in Files", () => sdk_default.run("files", { path: DOWNLOADS }).catch(() => {
        })]] : []
      );
      r.dataset.state = d.state;
      if (d.state === "downloading") {
        const bar = document.createElement("div");
        bar.className = d.size ? "wors-browser-bar" : "wors-browser-bar busy";
        bar.innerHTML = `<div style="width:${d.size ? Math.min(100, 100 * d.got / d.size).toFixed(1) : 35}%"></div>`;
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
    if (!downloads.length && !older.length) out.append(para("204 No Content."));
  } else if (p === "wors:settings") {
    renderSettings(el);
  } else if (p === "wors:unchained") {
    renderUnchained(el);
  } else if (p === "wors:error" && t.error) {
    const [code, text, why] = statusFor(t.error.error);
    el.className = "wors-browser-page wors-browser-error";
    el.innerHTML = `<div class="code">${code}</div><h1>${esc(text)}</h1><p>${esc(why)}</p><p class="why">${esc(t.error.url)}<br>${esc(t.error.error)}</p><div class="row"><button class="primary" id="eretry">Try again</button></div>`;
    el.querySelector("#eretry").onclick = () => {
      t.hist[t.pos].url = t.error.url;
      load(t);
    };
  } else {
    el.innerHTML = `<div class="wors-browser-error" style="height:100%"><div class="code">404</div><h1>${esc(p)}: no such page</h1><p>Try wors:newtab, wors:history, wors:bookmarks, wors:downloads, wors:settings or wors:unchained.</p></div>`;
  }
}
var EMOJI = null;
try {
  EMOJI = new RegExp("^\\p{Extended_Pictographic}(\\uFE0F|\\u200D\\p{Extended_Pictographic})*", "u");
} catch {
}
function renderNewTab(t, el) {
  el.className = "wors-browser-page wors-browser-newtab-page";
  el.innerHTML = `<h1>W<span>O</span>r<span>S</span>${PRIVATE ? " \u{1F576}\uFE0F" : ""}</h1>
    <form><input name="q" aria-label="Search or type an address" placeholder="Search ${esc(engine().name)} or type an address" autocomplete="off" spellcheck="false"></form>
    ${PRIVATE ? "<p>This is a private window. Its history, tabs and closed tabs are not saved. Sites can still set cookies: they share your browser's cookie jar, which WOrS can't split.</p>" : ""}
    <div class="wors-browser-tiles"></div><section></section>`;
  el.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const v = el.querySelector("input").value;
    if (v.trim()) go(t, v);
  };
  const tiles = el.querySelector(".wors-browser-tiles");
  const seen = /* @__PURE__ */ new Set();
  const visited = places().filter((x) => !x.url.startsWith(FS)).sort((a, b) => b.n - a.n || b.t - a.t);
  const list = [...visited.map((x) => ({ title: x.title || host(x.url), url: x.url })), ...allBookmarks().filter((b) => !b.url.startsWith("wors:"))];
  for (const s of list) {
    if (seen.has(s.url) || seen.size >= 8) continue;
    seen.add(s.url);
    const a = document.createElement("a");
    const label2 = (s.title || host(s.url) || s.url).trim();
    const emoji = EMOJI ? EMOJI.exec(label2) : null;
    a.innerHTML = "<span></span><span></span>";
    a.firstChild.textContent = emoji ? emoji[0] : (/[^\s\W_]/.exec(label2) || ["?"])[0].toUpperCase();
    a.lastChild.textContent = emoji ? label2.slice(emoji[0].length).trim() : label2;
    a.title = s.url;
    a.onclick = openFromPage(s.url);
    a.onauxclick = (e) => {
      if (e.button === 1) newTab(s.url, { activate: false });
    };
    tiles.append(a);
  }
  const sec = el.querySelector("section");
  if (closed.length) {
    sec.append(Object.assign(document.createElement("h2"), { textContent: "Recently closed" }));
    closed.slice(0, 5).forEach((c) => {
      const h = c.hist[c.pos] || {};
      sec.append(row("", h.title || c.title || displayUrl(h.url), host(h.url) || displayUrl(h.url), () => {
        closed.splice(closed.indexOf(c), 1);
        newTab(null, { hist: c.hist, pos: c.pos });
      }));
    });
  }
}
function edition() {
  if (unchainedHost === "electron") return "desktop";
  if (bareMetal()) return "bare-metal";
  return unchained ? "unchained" : "lite";
}
function capabilities() {
  const ed = edition();
  const lite = !unchained;
  const yes = (s = "") => ["\u2705", s];
  const part = (s) => ["\u25D0", s];
  const keeper = ed === "bare-metal" ? "The Chromium that runs WOrS here" : "Your browser";
  const reservedKeys = ed === "desktop" ? yes("All of them. Ctrl+= / Ctrl+- / Ctrl+0 zoom all of WOrS in the desktop app; zoom one site from \u2630.") : part(`${keeper} keeps Ctrl+T, Ctrl+W, Ctrl+N, Ctrl+Tab and Ctrl+Shift+T for itself and never hands them to a page. Use +, middle-click, the tab menu (right-click a tab) and \u2630. Everything else works.`);
  return [
    ["Every site loads", lite ? part("Sites that send X-Frame-Options or frame-ancestors get a 403 page instead. Get WOrS Unchained.") : yes()],
    ["Address bar follows links", lite ? part("Only inside WOrS's own pages and your files. Other sites are sealed, so the address bar shows where you started.") : yes()],
    ["Links that open new windows", lite ? part("On other sites they open a real tab in your browser, outside WOrS.") : yes("They become tabs here.")],
    ["Downloads into ~/Downloads", lite ? part("Your files, and sites that send CORS headers. Download links on other sites save to your real computer.") : yes("With progress.")],
    ["Find, zoom and print", lite ? part("In WOrS's own pages and your files only.") : yes()],
    ["Load errors as status codes", lite ? part("Other sites' failures show your browser's own error page.") : yes()],
    ["Keyboard shortcuts", reservedKeys],
    ["Private windows", part("No history, tabs or closed tabs are saved. Cookies are shared with normal windows: WOrS runs inside one browser profile and can't split it.")]
  ];
}
function renderSettings(el) {
  const opts = [
    ["auto", `Automatic (${unchained ? "DuckDuckGo" : "Marginalia, since WOrS Lite can't frame the big ones"})`],
    ...Object.entries(ENGINES).map(([k, e]) => [k, `${e.name}${!unchained && isBlocked(e.url) ? " (needs Unchained; Marginalia until then)" : ""}`]),
    ["custom", "Custom\u2026"]
  ];
  const editions = { desktop: "the WOrS desktop app (Electron)", "bare-metal": "bare metal (WOrS Unchained built in)", unchained: `a browser with WOrS Unchained ${unchained}`, lite: "WOrS Lite, in a normal browser tab" };
  el.innerHTML = `<h1>Browser settings</h1>
    <p>Saved in <code>${esc(files2.settings)}</code>${PRIVATE ? ". This is a private window: zoom changes here are not saved" : ""}.</p>
    <h2>Search and start</h2>
    <label><span>Search engine</span><select id="ssearch">${opts.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join("")}</select></label>
    <label id="scustomrow"><span>Custom search address</span><input id="scustom" style="flex:1" placeholder="https://example.com/search?q=%s"></label>
    <label><span>Home page</span><input id="shome" style="flex:1" placeholder="Blank for the new-tab page"></label>
    <label><span>When the Browser starts</span><select id="sstartup"><option value="newtab">Open the new-tab page</option><option value="restore">Reopen the tabs from last time</option></select></label>
    <label><span>Bookmarks bar</span><input type="checkbox" id="sbar"> <span>Show it (Ctrl+Shift+B)</span></label>
    <h2>Your data</h2>
    <p>All of it is in <code>${CONF}</code>: bookmarks.json, history.json, settings.json, session.json and a README.md that explains them.</p>
    <div class="toolbar" style="border:0;padding:0;background:none"><button id="sopen">Open the folder in Files</button><button id="shist" class="danger">Clear history</button><button id="sclosed" class="danger">Forget closed tabs</button><button id="szoom">Reset zoom on all sites</button></div>
    <h2>What works here</h2>
    <p>You're running ${esc(editions[edition()])}.</p>
    <div id="scaps"></div>
    <h2>Shortcuts</h2>
    <p>Ctrl+T new tab \xB7 Ctrl+W close \xB7 Ctrl+Shift+T reopen closed \xB7 Ctrl+Tab / Ctrl+Shift+Tab or Ctrl+PgDn / PgUp switch \xB7 Ctrl+Shift+PgDn / PgUp move a tab \xB7 Ctrl+1\u20269 go to a tab \xB7
    Ctrl+L, Alt+D or F6 address bar \xB7 Ctrl+F find (Enter / Shift+Enter, F3) \xB7 Ctrl+D bookmark \xB7 Ctrl+Shift+B bookmarks bar \xB7 Ctrl+H history \xB7 Ctrl+J downloads \xB7
    Ctrl+R or F5 reload \xB7 Esc stop \xB7 Alt+Shift+\u2190 / \u2192 back and forward (Alt+\u2190 and Alt+\u2192 belong to the window manager) \xB7 Ctrl+= / Ctrl+- / Ctrl+0 zoom \xB7
    Ctrl+P print \xB7 Ctrl+S save to ~/Downloads \xB7 F11 full screen \xB7 Ctrl+N new window \xB7 Ctrl+Shift+N private window. Ctrl+click or middle-click a link opens it in a background tab.</p>`;
  const caps = el.querySelector("#scaps");
  for (const [name, [mark, why]] of capabilities()) caps.append(row(mark, name, why));
  const s = el.querySelector("#ssearch");
  s.value = settings.search in ENGINES || settings.search === "custom" ? settings.search : "auto";
  const custom = el.querySelector("#scustom");
  custom.value = settings.customSearch || "";
  const showCustom = () => {
    el.querySelector("#scustomrow").hidden = s.value !== "custom";
  };
  showCustom();
  s.onchange = () => {
    showCustom();
    saveSettings({ search: s.value });
  };
  custom.onchange = () => {
    if (custom.value && !custom.value.includes("%s")) {
      status("400 Bad Request: a search address needs %s where the words go.");
      return;
    }
    saveSettings({ customSearch: custom.value.trim() });
  };
  const home = el.querySelector("#shome");
  home.value = settings.home === NEWTAB ? "" : displayUrl(settings.home);
  home.onchange = () => saveSettings({ home: home.value.trim() ? normalize(home.value) : NEWTAB });
  const st = el.querySelector("#sstartup");
  st.value = settings.startup;
  st.onchange = () => saveSettings({ startup: st.value });
  const bar = el.querySelector("#sbar");
  bar.checked = !!settings.bookmarksBar;
  bar.onchange = () => saveSettings({ bookmarksBar: bar.checked });
  el.querySelector("#sopen").onclick = () => sdk_default.run("files", { path: CONF }).catch(() => {
  });
  el.querySelector("#shist").onclick = async () => {
    if (!confirm("Clear all browsing history?")) return;
    pendingHistory = [];
    historyCache = [];
    await writeJson(files2.history, []);
    status("History cleared.");
  };
  el.querySelector("#sclosed").onclick = () => {
    closed = [];
    saveSession();
    status("Closed tabs forgotten.");
  };
  el.querySelector("#szoom").onclick = () => {
    saveSettings({ zoom: {} });
    status("Zoom reset everywhere.");
  };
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
    With it, every site loads, the address bar follows you around inside pages, links that open new windows open new tabs, find, zoom and
    print work everywhere, and downloads land in <code>${DOWNLOADS}</code>. The bootable WOrS image and the desktop app have it built in. On the web, you install it yourself.</p>
    ${unchained ? `<p>It's installed and working. Go and visit <a href="#" data-go="https://news.ycombinator.com/">Hacker News</a>.</p>` : ""}
    ${bare || unchainedHost === "electron" ? "" : `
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
    because their login cookies are <code>SameSite</code> and a frame is a third party. That's a 401, not a bug.</p>
    <p>Browser settings list what works in this edition: <a href="#" data-go="wors:settings">wors:settings</a>.</p>`;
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
function savePage(t = cur()) {
  const u = currentUrl(t);
  if (isWeb(u) || isOurs(u)) download2(rewrite(u), { filename: /\.[a-z0-9]{1,5}$/i.test(nameFromUrl(u)) ? "" : `${safeName(t.title || host(u))}.html` });
  else status("Only web pages can be saved.");
}
var menuEl = null;
function closePopup() {
  if (menuEl) {
    menuEl.remove();
    menuEl = null;
  }
}
function popup(items, { x, y, anchor } = {}) {
  closePopup();
  const m = document.createElement("div");
  m.className = "wors-browser-menu";
  m.setAttribute("role", "menu");
  for (const it of items) {
    if (it === "hr") {
      m.append(document.createElement("hr"));
      continue;
    }
    if (!Array.isArray(it)) {
      m.append(it);
      continue;
    }
    const [label2, fn, o = {}] = it;
    const b = document.createElement("button");
    b.setAttribute("role", "menuitem");
    b.innerHTML = "<span></span><kbd></kbd>";
    b.firstChild.textContent = label2;
    b.lastChild.textContent = o.kbd || "";
    b.disabled = !!o.disabled;
    b.onclick = () => {
      closePopup();
      fn();
    };
    m.append(b);
  }
  document.body.append(m);
  menuEl = m;
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    m.style.top = `${r.bottom + 4}px`;
    if (innerWidth > 600) {
      m.style.right = `${Math.max(6, innerWidth - r.right)}px`;
      m.style.left = "auto";
    }
  } else {
    m.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
    m.style.right = "auto";
    m.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
  }
  setTimeout(() => document.addEventListener("mousedown", function off(e) {
    if (menuEl !== m) {
      document.removeEventListener("mousedown", off);
      return;
    }
    if (!m.contains(e.target)) {
      closePopup();
      document.removeEventListener("mousedown", off);
    }
  }), 0);
  return m;
}
function toggleMenu() {
  if (menuEl) {
    closePopup();
    return;
  }
  const t = cur();
  const z = document.createElement("div");
  z.className = "zoomrow";
  z.innerHTML = '<span>Zoom</span><button data-z="-1" title="Zoom out (Ctrl+-)">\u2212</button><button data-z="0" title="Reset (Ctrl+0)"></button><button data-z="1" title="Zoom in (Ctrl+=)">+</button><button data-z="f" title="Full screen (F11)">\u26F6</button>';
  z.querySelector('[data-z="0"]').textContent = `${Math.round(zoomOf(t) * 100)}%`;
  for (const b of z.querySelectorAll("button")) {
    b.onclick = () => {
      if (b.dataset.z === "f") {
        closePopup();
        toggleFull(true);
        return;
      }
      zoom(+b.dataset.z);
      z.querySelector('[data-z="0"]').textContent = `${Math.round(zoomOf(cur()) * 100)}%`;
    };
  }
  popup([
    ["\u2795 New tab", () => {
      newTab();
      focusUrl();
    }, { kbd: "Ctrl+T" }],
    ["\u{1FA9F} New window", () => sdk_default.run("browser", {}).catch(() => {
    }), { kbd: "Ctrl+N" }],
    ["\u{1F576}\uFE0F New private window", () => sdk_default.run("browser", { private: true }).catch(() => {
    }), { kbd: "Ctrl+Shift+N" }],
    ["\u21A9\uFE0F Reopen closed tab", reopenClosed, { kbd: "Ctrl+Shift+T", disabled: !closed.length }],
    "hr",
    ["\u{1F558} History", () => openPage("wors:history"), { kbd: "Ctrl+H" }],
    ["\u2B50 Bookmarks", () => openPage("wors:bookmarks"), { kbd: "Ctrl+Shift+O" }],
    ["\u2B07\uFE0F Downloads", () => openPage("wors:downloads"), { kbd: "Ctrl+J" }],
    "hr",
    z,
    ["\u{1F50D} Find in page", openFind, { kbd: "Ctrl+F" }],
    ["\u{1F5A8}\uFE0F Print", () => printPage(), { kbd: "Ctrl+P" }],
    ["\u{1F4BE} Save page to ~/Downloads", () => savePage(t), { kbd: "Ctrl+S" }],
    "hr",
    ["\u2197 Open in a real tab", () => openReal(currentUrl(t) || $("url").value)],
    ["\u{1F4E6} Install this page as an app", () => install2().catch((e) => alert(e.message))],
    "hr",
    ["\u2699\uFE0F Settings", () => openPage("wors:settings")],
    [unchained ? `\u26D3\uFE0F\u200D\u{1F4A5} Unchained (v${unchained})` : "\u26D3\uFE0F Get WOrS Unchained", () => openPage("wors:unchained")]
  ], { anchor: $("menu") });
}
var sugg = [];
var suggSel = -1;
function suggestions(q) {
  const ql = q.toLowerCase();
  const out = [];
  const first = looksLikeUrl(q) ? { kind: "go", url: normalize(q), title: displayUrl(normalize(q)) || q, sub: "Go to" } : { kind: "search", url: searchUrl(q), title: q, sub: `Search ${engine().name}` };
  out.push(first);
  const seen = /* @__PURE__ */ new Set([first.url]);
  const scored = [];
  const score = (url2, title, bonus) => {
    const h = host(url2);
    const u = url2.toLowerCase().replace(/^https?:\/\/(www\.)?/, "");
    const tl = (title || "").toLowerCase();
    let s = 0;
    if (h.startsWith(ql) || u.startsWith(ql)) s += 10;
    else if (u.includes(ql)) s += 4;
    if (tl.startsWith(ql)) s += 6;
    else if (tl.split(/\W+/).some((w) => w.startsWith(ql))) s += 4;
    else if (tl.includes(ql)) s += 2;
    return s ? s + bonus : 0;
  };
  for (const b of allBookmarks()) {
    if (b.url.startsWith("wors:store")) continue;
    const s = score(b.url, b.title, 3);
    if (s) scored.push({ kind: "bookmark", url: b.url, title: b.title || displayUrl(b.url), sub: displayUrl(b.url), s });
  }
  for (const p of places()) {
    const s = score(p.url, p.title, Math.min(5, p.n) + (Date.now() - p.t < 864e5 ? 2 : 0));
    if (s) scored.push({ kind: "history", url: p.url, title: p.title || displayUrl(p.url), sub: displayUrl(p.url), s });
  }
  scored.sort((a, b) => b.s - a.s);
  for (const x of scored) {
    if (seen.has(x.url) || out.length >= 8) continue;
    seen.add(x.url);
    out.push(x);
  }
  return out;
}
function showSuggestions() {
  const q = $("url").value.trim();
  const box = $("suggest");
  sugg = q ? suggestions(q) : [];
  suggSel = -1;
  box.textContent = "";
  box.hidden = !sugg.length;
  $("url").setAttribute("aria-expanded", sugg.length ? "true" : "false");
  const icons = { go: "\u2192", search: "\u{1F50E}", bookmark: "\u2B50", history: "\u{1F558}" };
  sugg.forEach((s, i) => {
    const d = document.createElement("div");
    d.setAttribute("role", "option");
    d.dataset.kind = s.kind;
    d.innerHTML = "<span></span><b></b><small></small>";
    d.children[0].textContent = icons[s.kind];
    d.children[1].textContent = s.title;
    d.children[2].textContent = s.kind === "search" || s.kind === "go" ? `  ${s.sub}` : `  ${s.sub}`;
    d.onmousedown = (e) => {
      e.preventDefault();
      pick2(i, e);
    };
    box.append(d);
  });
}
function hideSuggestions() {
  $("suggest").hidden = true;
  sugg = [];
  suggSel = -1;
  $("url").setAttribute("aria-expanded", "false");
}
function markSuggestion() {
  [...$("suggest").children].forEach((d, i) => d.classList.toggle("sel", i === suggSel));
}
function pick2(i, e = {}) {
  const s = sugg[i];
  hideSuggestions();
  if (!s) return;
  $("url").blur();
  if (e.ctrlKey || e.metaKey || e.button === 1 || e.altKey) newTab(s.url);
  else go(cur(), s.url);
}
$("url").addEventListener("input", showSuggestions);
$("url").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!sugg.length) return;
    e.preventDefault();
    const n = sugg.length + 1;
    suggSel = (suggSel + 1 + (e.key === "ArrowDown" ? 1 : -1) + n) % n - 1;
    markSuggestion();
  } else if (e.key === "Enter") {
    if (suggSel >= 0) {
      pick2(suggSel, e);
      return;
    }
    const v = $("url").value;
    hideSuggestions();
    if (e.altKey) newTab(v);
    else go(cur(), v);
    $("url").blur();
  } else if (e.key === "Escape") {
    if (!$("suggest").hidden) {
      hideSuggestions();
      return;
    }
    $("url").value = displayUrl(currentUrl());
    $("url").blur();
  }
});
$("url").addEventListener("focus", () => $("url").select());
$("url").addEventListener("blur", () => setTimeout(hideSuggestions, 150));
$("back").onclick = () => back();
$("fwd").onclick = () => forward();
$("reload").onclick = () => cur() && cur().loading ? stop() : reload();
$("home").onclick = () => go(cur(), settings.home || NEWTAB);
$("newtab").onclick = () => {
  newTab();
  focusUrl();
};
$("dl").onclick = () => openPage("wors:downloads");
$("menu").onclick = () => toggleMenu();
$("star").onclick = () => toggleBookmark();
$("zoom").onclick = () => zoom(0);
$("chain").onclick = () => openPage("wors:unchained");
$("findq").addEventListener("input", () => runFind(false, true));
$("findq").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runFind(e.shiftKey);
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeFind();
  }
});
$("findnext").onclick = () => runFind(false);
$("findprev").onclick = () => runFind(true);
$("findclose").onclick = () => closeFind();
$("tabs").addEventListener("dblclick", (e) => {
  if (e.target === $("tabs")) newTab();
});
$("tabs").addEventListener("auxclick", (e) => {
  if (e.target === $("tabs") && e.button === 1) newTab();
});
document.addEventListener("keydown", (e) => {
  if (shortcut(e)) {
    e.preventDefault();
    return;
  }
  if (e.key === "Escape") {
    if (menuEl) closePopup();
    else if (findOpen()) closeFind();
    else if (document.body.classList.contains("wors-browser-full")) toggleFull(false);
    else if (cur() && cur().loading && document.activeElement !== $("url")) stop();
  }
});
document.addEventListener("mouseup", (e) => {
  if (e.button === 3) back();
  else if (e.button === 4) forward();
});
sdk_default.on((m) => {
  if (m.type !== "fs-change" || m.machine !== sdk_default.machine) return;
  if (m.path === files2.bookmarks) {
    readJson(files2.bookmarks, null).then((b) => {
      if (Array.isArray(b)) {
        bookmarks = b;
        renderBookmarks();
      }
    });
  } else if (m.path === files2.settings && !PRIVATE) {
    readJson(files2.settings, null).then((s) => {
      if (s && typeof s === "object") {
        settings = { ...DEFAULTS, ...s, zoom: s.zoom || {} };
        applySettings();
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
      if (e.source === window && e.data && e.data.from === "unchained" && e.data.worsUnchained === "hello") {
        unchainedHost = String(e.data.host || "");
        done(e.data.ok ? e.data.version || "?" : null);
      }
    };
    window.addEventListener("message", h);
    const timer = setTimeout(() => done(null), document.documentElement.dataset.worsUnchained ? 3e3 : 600);
    window.postMessage({ worsUnchained: "hello" }, location.origin);
  });
}
var booting = true;
(async () => {
  const [ext, kernel, saved, savedSettings, session] = await Promise.all([
    detectUnchained(),
    fs.read("/etc/kernel.css").catch(() => ""),
    readJson(files2.bookmarks, null),
    readJson(files2.settings, null),
    readJson(files2.session, null),
    loadHistory().catch(() => [])
  ]);
  unchained = ext;
  const m = kernel.match(/--browser-search:\s*["']([^"']+)["']/);
  if (m && m[1].includes("%s")) kernelSearch = m[1];
  if (Array.isArray(saved)) bookmarks = saved;
  if (savedSettings && typeof savedSettings === "object") settings = { ...DEFAULTS, ...savedSettings, zoom: savedSettings.zoom || {} };
  if (session && Array.isArray(session.closed) && !PRIVATE) closed = session.closed.filter((c) => c && Array.isArray(c.hist) && c.hist.length).slice(0, 25);
  document.body.classList.toggle("wors-browser-unchained", !!unchained);
  document.body.classList.toggle("wors-browser-private", PRIVATE);
  document.body.dataset.edition = edition();
  $("chain").textContent = unchained ? "\u26D3\uFE0F\u200D\u{1F4A5}" : "\u26D3\uFE0F";
  $("chain").title = unchained ? `WOrS Unchained ${unchained}: every site loads here` : "Chained: big sites refuse to load in frames. Click to fix that.";
  $("bookmarks").hidden = !settings.bookmarksBar;
  renderBookmarks();
  const urls = Array.isArray(sdk_default.args.urls) ? sdk_default.args.urls : sdk_default.args.url ? [sdk_default.args.url] : null;
  if (urls) urls.forEach((u, i) => newTab(u, { activate: i === 0, append: true }));
  else if (!PRIVATE && settings.startup === "restore" && session && Array.isArray(session.tabs) && session.tabs.length) {
    session.tabs.forEach((s, i) => newTab(null, { hist: s.hist, pos: s.pos, activate: i === (session.active || 0), append: true }));
  } else newTab(NEWTAB);
  booting = false;
  saveSession();
  if (!await fs.exists(files2.readme).catch(() => true)) fs.write(files2.readme, README, { parents: true }).catch(() => {
  });
})();

})().catch(error => console.error('WOrS application failed', error));
