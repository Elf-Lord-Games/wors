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
    const full2 = p.minor !== null && p.patch !== null;
    const next = p.minor === null ? ver(p.major + 1, 0, 0) : ver(p.major, p.minor + 1, 0);
    if (op === "^") {
      const hi = p.major > 0 || p.minor === null ? ver(p.major + 1, 0, 0) : p.minor > 0 || p.patch === null ? ver(0, p.minor + 1, 0) : ver(0, 0, p.patch + 1);
      out.push([">=", fill(p)], ["<", hi]);
    } else if (op === "~" || op === "~>") out.push([">=", fill(p)], ["<", next]);
    else if (op === ">") out.push(full2 ? [">", p] : [">=", next]);
    else if (op === ">=") out.push([">=", fill(p)]);
    else if (op === "<") out.push(["<", fill(p)]);
    else if (op === "<=") out.push(full2 ? ["<=", p] : ["<", next]);
    else out.push(...full2 ? [["=", p]] : [[">=", fill(p)], ["<", next]]);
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
function pickVersion(doc2, range) {
  const tags = doc2["dist-tags"] || {};
  const versions = doc2.versions || {};
  if (tags[range] && versions[tags[range]]) return versions[tags[range]];
  if (versions[range]) return versions[range];
  if (tags.latest && versions[tags.latest] && satisfies(tags.latest, range)) return versions[tags.latest];
  const best = Object.keys(versions).filter((v) => satisfies(v, range)).sort(compare).pop();
  if (!best) throw fail(416, `no version of ${doc2.name} satisfies '${range}' (latest is ${tags.latest || "nothing"})`);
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
  const doc2 = await packument(ctx, alias ? alias.name : name);
  if (pin && !(doc2.versions && doc2.versions[pin.version])) throw fail(404, `${name}@${pin.version} is no longer in the registry`);
  const v = pickVersion(doc2, range);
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
  const full2 = (p || "").startsWith("/") ? p : cwd + "/" + (p || "");
  for (const s of full2.replace(/^~(?=\/|$)/, "/home/user").split("/")) {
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
async function loadSnippets(doc2 = document) {
  const mine = ++snippetLoads;
  const has = (await fs.list("/etc").catch(() => [])).some((e) => e.name === "user.d");
  const files2 = (has ? await fs.list(SNIPPETS_DIR).catch(() => []) : []).filter((e) => e.type !== "dir" && /\.css$/.test(e.name)).map((e) => e.name).sort();
  if (mine !== snippetLoads) return;
  const old = [...doc2.querySelectorAll("link.wors-snippet")];
  const t = Date.now();
  let after = doc2.getElementById("wors-user-css");
  for (const name of files2) {
    const link = doc2.createElement("link");
    link.rel = "stylesheet";
    link.className = "wors-snippet";
    link.dataset.snippet = name;
    link.href = fs.url(`${SNIPPETS_DIR}/${name}`) + "?t=" + t;
    if (after) after.after(link);
    else doc2.head.append(link);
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
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const names = files2.map((f) => f.name.replace(/^\/+/, ""));
  const tops = new Set(names.map((n) => n.split("/")[0]));
  let strip = "";
  if (tops.size === 1 && names.every((n) => n.includes("/"))) strip = [...tops][0] + "/";
  const rel = files2.map((f, i) => ({ path: names[i].slice(strip.length), blob: f.blob }));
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
function confirmDialog(message, { title = "", ok = "OK", cancel: cancel2 = "Cancel", danger = false } = {}) {
  ensureDialogStyle();
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "wors-dialog wors-confirm";
    dialog.innerHTML = '<form method="dialog"><h2 class="wors-dialog-title"></h2><p class="wors-dialog-message"></p><div class="wors-dialog-buttons"><button type="button" class="wors-dialog-cancel"></button><button value="ok" class="wors-dialog-ok"></button></div></form>';
    const t = dialog.querySelector(".wors-dialog-title");
    if (title) t.textContent = title;
    else t.remove();
    dialog.querySelector(".wors-dialog-message").textContent = message;
    dialog.querySelector(".wors-dialog-cancel").textContent = cancel2;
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
    const select2 = document.createElement("select");
    select2.className = "wors-props-opens";
    select2.setAttribute("aria-label", "Opens with");
    const current = (await defaults.get())[ext] || "";
    const optAuto = document.createElement("option");
    optAuto.value = "";
    optAuto.textContent = `${handlers2[0]} (automatic)`;
    select2.append(optAuto);
    for (const n of handlers2) {
      const o = document.createElement("option");
      o.value = n;
      o.textContent = n;
      o.selected = n === current;
      select2.append(o);
    }
    if (!ext) select2.disabled = true;
    select2.addEventListener("change", () => defaults.set(p, select2.value).catch((e) => alert(e.message)));
    const dd = row("Opens with", select2);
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

// apps/office/textcodec.js
var TextEncoder2 = class {
  get encoding() {
    return "utf-8";
  }
  encode(input = "") {
    const s = String(input);
    const out = new Uint8Array(s.length * 3);
    let o = 0;
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 55296 && c <= 56319 && i + 1 < s.length) {
        const d = s.charCodeAt(i + 1);
        if (d >= 56320 && d <= 57343) {
          c = 65536 + (c - 55296 << 10) + (d - 56320);
          i++;
        } else c = 65533;
      } else if (c >= 55296 && c <= 57343) c = 65533;
      if (c < 128) out[o++] = c;
      else if (c < 2048) {
        out[o++] = 192 | c >> 6;
        out[o++] = 128 | c & 63;
      } else if (c < 65536) {
        out[o++] = 224 | c >> 12;
        out[o++] = 128 | c >> 6 & 63;
        out[o++] = 128 | c & 63;
      } else {
        out[o++] = 240 | c >> 18;
        out[o++] = 128 | c >> 12 & 63;
        out[o++] = 128 | c >> 6 & 63;
        out[o++] = 128 | c & 63;
      }
    }
    return out.slice(0, o);
  }
};
var TextDecoder2 = class {
  constructor(label2 = "utf-8") {
    const l = String(label2).toLowerCase();
    if (l !== "utf-8" && l !== "utf8" && l !== "unicode-1-1-utf-8") throw new RangeError(`TextDecoder: only utf-8 here, not ${label2}`);
  }
  get encoding() {
    return "utf-8";
  }
  decode(input) {
    if (!input) return "";
    const b = input instanceof Uint8Array ? input : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
    let i = b.length >= 3 && b[0] === 239 && b[1] === 187 && b[2] === 191 ? 3 : 0;
    const parts = [];
    let chunk = [];
    while (i < b.length) {
      const c = b[i++];
      let cp;
      if (c < 128) cp = c;
      else if (c >= 194 && c < 224 && i < b.length) cp = (c & 31) << 6 | b[i++] & 63;
      else if (c >= 224 && c < 240 && i + 1 < b.length) {
        cp = (c & 15) << 12 | (b[i] & 63) << 6 | b[i + 1] & 63;
        i += 2;
      } else if (c >= 240 && c < 245 && i + 2 < b.length) {
        cp = (c & 7) << 18 | (b[i] & 63) << 12 | (b[i + 1] & 63) << 6 | b[i + 2] & 63;
        i += 3;
      } else cp = 65533;
      if (cp >= 65536) {
        cp -= 65536;
        chunk.push(55296 + (cp >> 10), 56320 + (cp & 1023));
      } else chunk.push(cp);
      if (chunk.length > 8e3) {
        parts.push(String.fromCharCode.apply(null, chunk));
        chunk = [];
      }
    }
    parts.push(String.fromCharCode.apply(null, chunk));
    return parts.join("");
  }
};
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var B64_INDEX = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_INDEX[B64.charCodeAt(i)] = i;
B64_INDEX[45] = 62;
B64_INDEX[95] = 63;

// apps/office/libs.js
var LIBS = {
  XLSX: { file: "xlsx.core.min.js", license: "Apache-2.0", name: "SheetJS Community Edition 0.20.3" },
  mammoth: { file: "mammoth.browser.min.js", license: "BSD-2-Clause", name: "mammoth 1.13.1" },
  docx: { file: "docx.min.js", license: "MIT", name: "docx 9.16.2" },
  JSZip: { file: "jszip.min.js", license: "MIT", name: "JSZip 3.10.2" },
  PptxGenJS: { file: "pptxgen.min.js", license: "MIT", name: "PptxGenJS 4.0.1", needs: ["JSZip"] }
};
function evaluateLib(source, global) {
  const factory = (0, eval)(`(function (TextEncoder, TextDecoder) {
${source}
;return typeof ${global} !== 'undefined' ? ${global} : globalThis[${JSON.stringify(global)}];
})`);
  const lib2 = factory.call(globalThis, TextEncoder2, TextDecoder2);
  if (!lib2) throw new Error(`${global} did not load`);
  globalThis[global] = lib2;
  return lib2;
}
var loading = {};
function loadLib(global, fetchText) {
  if (globalThis[global] && !loading[global]) return Promise.resolve(globalThis[global]);
  loading[global] ||= (async () => {
    const lib2 = LIBS[global];
    if (!lib2) throw new Error(`unknown library ${global}`);
    for (const dep of lib2.needs || []) await loadLib(dep, fetchText);
    return evaluateLib(await fetchText(lib2.file), global);
  })().catch((e) => {
    delete loading[global];
    throw e;
  });
  return loading[global];
}

// apps/office/office.js
var $ = (id) => document.getElementById(id);
var esc2 = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
var extOf2 = (p) => (/\.([^./]+)$/.exec(p || "") || [, ""])[1].toLowerCase();
var baseName = (p) => (p || "").split("/").pop();
var dirName = (p) => (p || "").slice(0, (p || "").lastIndexOf("/")) || "/";
var stem = (p) => baseName(p).replace(/\.[^.]+$/, "");
async function vendorText(file) {
  const r = await fetch("../office/vendor/" + file);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}: ../office/vendor/${file}`);
  return r.text();
}
var lib = (name) => loadLib(name, vendorText);
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = reader.result;
      resolve(s.slice(s.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("could not read the file"));
    reader.readAsDataURL(blob);
  });
}
async function readBase64(path) {
  return blobToBase64(await fs.readBlob(path));
}
async function base64ToBlob(b64, mime = "application/octet-stream") {
  return (await fetch(`data:${mime};base64,${b64}`)).blob();
}
async function writeBase64(path, b64, mime) {
  return fs.write(path, await base64ToBlob(b64, mime));
}
var MIME = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odt: "application/vnd.oasis.opendocument.text",
  csv: "text/csv",
  html: "text/html",
  md: "text/markdown",
  txt: "text/plain",
  json: "application/json"
};
var PLACES = [["\u{1F3E0}", "Home", "/home/user"], ["\u{1F4C4}", "Documents", "/home/user/Documents"], ["\u{1F5A5}\uFE0F", "Desktop", "/home/user/Desktop"], ["\u2B07\uFE0F", "Downloads", "/home/user/Downloads"]];
var ICON = { dir: "\u{1F4C1}", docx: "\u{1F4D8}", odt: "\u{1F4D8}", doc: "\u{1F4D8}", rtf: "\u{1F4D8}", xlsx: "\u{1F4D7}", xls: "\u{1F4D7}", ods: "\u{1F4D7}", csv: "\u{1F4D7}", tsv: "\u{1F4D7}", pptx: "\u{1F4D9}", wslides: "\u{1F4D9}", html: "\u{1F310}", htm: "\u{1F310}", md: "\u{1F4C4}", txt: "\u{1F4C4}", png: "\u{1F5BC}\uFE0F", jpg: "\u{1F5BC}\uFE0F", jpeg: "\u{1F5BC}\uFE0F", gif: "\u{1F5BC}\uFE0F", webp: "\u{1F5BC}\uFE0F", svg: "\u{1F5BC}\uFE0F", bmp: "\u{1F5BC}\uFE0F" };
async function freePath(dir, name) {
  const dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length;
  for (let n = 1; ; n++) {
    const p = norm(`${dir}/${n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`}`);
    if (!await fs.exists(p)) return p;
  }
}
function fileDialog({ mode = "open", title, dir = "/home/user/Documents", name = "", exts = [], formats = [], accept = "" } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "office-dialog";
    d.innerHTML = `<form method="dialog">
      <div class="od-head"><strong class="od-title"></strong></div>
      <div class="od-bar"><button type="button" class="od-up" title="Up a folder" aria-label="Up a folder">\u2B06</button><input class="od-path" aria-label="Folder" spellcheck="false"></div>
      <div class="od-main"><nav class="od-places">${PLACES.map(([i, n, p]) => `<button type="button" data-place="${esc2(p)}">${i} ${esc2(n)}</button>`).join("")}</nav>
      <ul class="od-list" role="listbox" aria-label="Files"></ul></div>
      ${mode === "save" ? `<div class="od-save"><label>Name <input class="od-name" spellcheck="false" aria-label="File name"></label>${formats.length > 1 ? `<label>Format <select class="od-format" aria-label="Format">${formats.map((f) => `<option value="${esc2(f.ext)}">${esc2(f.label)}</option>`).join("")}</select></label>` : ""}</div>` : ""}
      <div class="od-buttons"><button type="button" class="od-upload">Upload from this computer\u2026</button><input type="file" class="od-file" hidden accept="${esc2(accept)}"><span class="od-grow"></span>
      <button type="button" class="od-cancel">Cancel</button><button type="button" class="primary od-ok">${mode === "save" ? "Save" : "Open"}</button></div>
      <div class="od-msg" role="status"></div></form>`;
    document.body.append(d);
    const q = (s) => d.querySelector(s);
    q(".od-title").textContent = title || (mode === "save" ? "Save as" : "Open");
    const list = q(".od-list"), pathIn = q(".od-path"), nameIn = q(".od-name"), fmtSel = q(".od-format"), msg = q(".od-msg");
    let cwd = norm(dir), selected = null, done = false;
    const want = () => mode === "save" ? [fmtSel ? fmtSel.value : formats[0]?.ext].filter(Boolean) : exts;
    const finish = (value) => {
      if (done) return;
      done = true;
      d.close();
      d.remove();
      resolve(value);
    };
    async function show(path) {
      path = norm(path);
      let entries;
      try {
        entries = await fs.list(path);
      } catch (e) {
        if (e.status === 404 && path !== "/home/user") return show("/home/user");
        msg.textContent = `${e.status || ""} ${e.message}`;
        return;
      }
      cwd = path;
      pathIn.value = path;
      selected = null;
      const shown = entries.filter((e) => !e.name.startsWith(".") && (e.type === "dir" || !want().length || want().includes(extOf2(e.name)) || mode === "open" && !exts.length));
      list.innerHTML = shown.length ? shown.map((e) => `<li role="option" tabindex="-1" data-name="${esc2(e.name)}" data-type="${e.type}"><span class="od-ico">${e.type === "dir" ? ICON.dir : ICON[extOf2(e.name)] || "\u{1F4C4}"}</span>${esc2(e.name)}</li>`).join("") : `<li class="od-empty">${mode === "open" ? "No matching files here." : "Empty folder."}</li>`;
      msg.textContent = mode === "open" && exts.length ? `Showing ${exts.map((x) => "." + x).join(" ")}` : "";
    }
    function pick2(li) {
      for (const x of list.querySelectorAll("li.sel")) x.classList.remove("sel");
      li.classList.add("sel");
      selected = { name: li.dataset.name, type: li.dataset.type };
      if (mode === "save" && selected.type === "file") nameIn.value = selected.name.replace(/\.[^.]+$/, "");
    }
    async function ok() {
      if (mode === "open") {
        if (!selected) {
          msg.textContent = "Pick a file first.";
          return;
        }
        if (selected.type === "dir") return show(cwd + "/" + selected.name);
        return finish(norm(cwd + "/" + selected.name));
      }
      let n = nameIn.value.trim();
      if (!n) {
        msg.textContent = "Give it a name.";
        return;
      }
      const ext = want()[0];
      if (ext && extOf2(n) !== ext) n = `${n}.${ext}`;
      const p = n.startsWith("/") || n.startsWith("~") ? norm(n) : norm(cwd + "/" + n);
      if (await fs.exists(p) && !confirm(`${baseName(p)} already exists. Replace it?`)) return;
      finish({ path: p, ext: extOf2(p) });
    }
    list.addEventListener("click", (e) => {
      const li = e.target.closest("li[data-name]");
      if (li) pick2(li);
    });
    list.addEventListener("dblclick", (e) => {
      const li = e.target.closest("li[data-name]");
      if (!li) return;
      pick2(li);
      if (li.dataset.type === "dir") show(cwd + "/" + li.dataset.name);
      else ok();
    });
    q(".od-places").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-place]");
      if (b) show(b.dataset.place);
    });
    q(".od-up").onclick = () => show(cwd.replace(/\/[^/]*$/, "") || "/");
    pathIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        show(pathIn.value);
      }
    });
    q(".od-cancel").onclick = () => finish(null);
    q(".od-ok").onclick = ok;
    if (nameIn) {
      nameIn.value = name.replace(/\.[^.]+$/, "");
      nameIn.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          ok();
        }
      });
    }
    if (fmtSel) {
      const initial = formats.find((f) => f.ext === extOf2(name));
      if (initial) fmtSel.value = initial.ext;
      fmtSel.onchange = () => show(cwd);
    }
    d.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(null);
    });
    q(".od-upload").onclick = () => q(".od-file").click();
    q(".od-file").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const p = await freePath(cwd, file.name);
      try {
        msg.textContent = `PUT ${p}\u2026`;
        await fs.write(p, file);
        if (mode === "open") return finish(p);
        await show(cwd);
      } catch (err) {
        msg.textContent = `${err.status || ""} ${err.message}`;
      }
    };
    d.showModal();
    show(cwd).then(() => (nameIn || list).focus());
  });
}
function documentWindow(app) {
  const state = { path: "", dirty: false, edits: 0, seen: "" };
  const stamp = (st) => st ? `${st.mtime} ${st.size}` : "";
  const status = (text) => {
    const s = $("status");
    if (s) s.textContent = text;
  };
  const title = () => {
    const n = state.path ? baseName(state.path) : "Untitled";
    sdk_default.setTitle(`${app.name}: ${n}${state.dirty ? " \u2022" : ""}`).catch(() => {
    });
    document.body.classList.toggle("dirty", state.dirty);
    const f = $("file");
    if (f) f.textContent = state.path || "Not saved yet";
  };
  sdk_default.onTrace((r) => {
    if (r.path && r.path.startsWith("/fs")) status(`${r.method} ${r.path} -> ${r.status} ${r.statusText} (${r.ms.toFixed(1)} ms)`);
  });
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "s") {
      e.preventDefault();
      e.shiftKey ? app.onSaveAs() : app.onSave();
    } else if (k === "o") {
      e.preventDefault();
      app.onOpen();
    } else if (k === "p") {
      e.preventDefault();
      app.onPrint();
    }
  });
  return {
    get path() {
      return state.path;
    },
    get dirty() {
      return state.dirty;
    },
    setPath(p) {
      state.path = p || "";
      title();
    },
    /** How many edits there have been: take it before a save, and give it to markClean after, so an edit made meanwhile stays unsaved. */
    get edits() {
      return state.edits;
    },
    markDirty() {
      state.edits++;
      if (!state.dirty) {
        state.dirty = true;
        title();
      }
    },
    markClean(edits = state.edits) {
      state.dirty = edits !== state.edits;
      title();
    },
    /** Remember the file as it is now (after opening or saving it)... */
    async saw(p, st) {
      state.seen = stamp(st === void 0 ? await fs.stat(p) : st);
    },
    /** ...and ask before saving over it if something else has changed it since. */
    async mayReplace(p) {
      if (p !== state.path) return true;
      const now = stamp(await fs.stat(p));
      return !now || now === state.seen || confirm(`${baseName(p)} was changed somewhere else since you opened it. Replace it with yours?`);
    },
    status,
    title
  };
}
function okToDiscard(doc2) {
  return !doc2.dirty || confirm("Discard your unsaved changes?");
}
function printWindow() {
  __browser.print();
}
function fail2(doc2, e, what = "") {
  const text = `${what ? what + ": " : ""}${e && e.status ? e.status + " " : ""}${e && e.message ? e.message : e}`;
  doc2.status(text);
  console.warn(text);
  return text;
}

// apps/sheets/formula.js
var FormulaError = class {
  constructor(code) {
    this.code = code;
  }
  toString() {
    return this.code;
  }
};
var ERR = {
  DIV0: new FormulaError("#DIV/0!"),
  VALUE: new FormulaError("#VALUE!"),
  REF: new FormulaError("#REF!"),
  NAME: new FormulaError("#NAME?"),
  NA: new FormulaError("#N/A"),
  NUM: new FormulaError("#NUM!"),
  CIRC: new FormulaError("#CIRC!")
};
var ERROR_CODES = Object.fromEntries(Object.values(ERR).map((e) => [e.code, e]));
var isError = (v) => v instanceof FormulaError;
function colName(c) {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}
function colIndex(name) {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function parseAddr(a) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(a).trim());
  return m ? { c: colIndex(m[1]), r: +m[2] - 1 } : null;
}
var addr = (c, r) => colName(c) + (r + 1);
var FUNC_RE = /^[A-Za-z_][A-Za-z0-9_.]*(?=\s*\()/;
var CELL_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/;
var COLS_RE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(])/;
var ROWS_RE = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![0-9])/;
function tokenize(src) {
  const out = [];
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = s.slice(i);
    let m;
    if (ch === '"') {
      let j = i + 1, v = "";
      for (; ; ) {
        if (j >= s.length) throw new SyntaxError("unterminated string");
        if (s[j] === '"') {
          if (s[j + 1] === '"') {
            v += '"';
            j += 2;
            continue;
          }
          break;
        }
        v += s[j++];
      }
      out.push({ t: "str", v });
      i = j + 1;
      continue;
    }
    if (ch === "#") {
      const code = Object.keys(ERROR_CODES).find((c) => rest.toUpperCase().startsWith(c));
      if (!code) throw new SyntaxError("unknown error literal");
      out.push({ t: "err", v: code });
      i += code.length;
      continue;
    }
    let sheet = null;
    if (ch === "'") {
      let j = i + 1, v = "";
      for (; ; ) {
        if (j >= s.length) throw new SyntaxError("unterminated sheet name");
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            v += "'";
            j += 2;
            continue;
          }
          break;
        }
        v += s[j++];
      }
      if (s[j + 1] !== "!") throw new SyntaxError("expected ! after sheet name");
      sheet = v;
      i = j + 2;
    } else if (m = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(rest)) {
      sheet = m[1];
      i += m[0].length;
    }
    const r2 = s.slice(i);
    if (sheet !== null || !FUNC_RE.test(r2)) {
      if (m = COLS_RE.exec(r2)) {
        out.push({ t: "range", sheet, c1: colIndex(m[2]), r1: 0, c2: colIndex(m[4]), r2: 1048575, ac1: !!m[1], ar1: true, ac2: !!m[3], ar2: true, whole: "cols" });
        i += m[0].length;
        continue;
      }
      if (m = ROWS_RE.exec(r2)) {
        out.push({ t: "range", sheet, c1: 0, r1: +m[2] - 1, c2: 16383, r2: +m[4] - 1, ac1: true, ar1: !!m[1], ac2: true, ar2: !!m[3], whole: "rows" });
        i += m[0].length;
        continue;
      }
      if (m = CELL_RE.exec(r2)) {
        const a = { t: "ref", sheet, c: colIndex(m[2]), r: +m[4] - 1, ac: !!m[1], ar: !!m[3] };
        i += m[0].length;
        const m2 = /^\s*:\s*(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/.exec(s.slice(i));
        if (m2) {
          out.push({ t: "range", sheet, c1: a.c, r1: a.r, ac1: a.ac, ar1: a.ar, c2: colIndex(m2[2]), r2: +m2[4] - 1, ac2: !!m2[1], ar2: !!m2[3] });
          i += m2[0].length;
        } else out.push(a);
        continue;
      }
      if (sheet !== null) throw new SyntaxError("expected a cell after " + sheet + "!");
    }
    if (m = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(r2)) {
      out.push({ t: "num", v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (m = FUNC_RE.exec(r2)) {
      out.push({ t: "fn", v: m[0].toUpperCase() });
      i += m[0].length;
      continue;
    }
    if (m = /^(TRUE|FALSE)(?![A-Za-z0-9_])/i.exec(r2)) {
      out.push({ t: "bool", v: m[1].toUpperCase() === "TRUE" });
      i += m[0].length;
      continue;
    }
    if (m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(r2)) {
      out.push({ t: "name", v: m[0] });
      i += m[0].length;
      continue;
    }
    if (m = /^(<>|<=|>=|[-+*/^&=<>%(),;:])/.exec(r2)) {
      out.push({ t: "op", v: m[0] === ";" ? "," : m[0] });
      i += m[0].length;
      continue;
    }
    throw new SyntaxError(`unexpected "${ch}"`);
  }
  return out;
}
var BIN = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };
function parse2(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => toks[p] && toks[p].t === "op" && toks[p].v === v;
  function expr(minPrec = 0) {
    let left = unary();
    for (; ; ) {
      const t = peek();
      if (!t || t.t !== "op" || !(t.v in BIN)) break;
      const prec = BIN[t.v];
      if (prec < minPrec) break;
      p++;
      const right = expr(prec + 1);
      left = { t: "bin", op: t.v, a: left, b: right };
    }
    return left;
  }
  function unary() {
    if (isOp("-") || isOp("+")) {
      const op = toks[p++].v;
      return { t: "un", op, a: unary() };
    }
    let node = primary();
    while (isOp("%")) {
      p++;
      node = { t: "pct", a: node };
    }
    return node;
  }
  function primary() {
    const t = toks[p++];
    if (!t) throw new SyntaxError("formula ends too soon");
    if (t.t === "num" || t.t === "str" || t.t === "bool") return { t: t.t, v: t.v };
    if (t.t === "err") return { t: "err", v: t.v };
    if (t.t === "ref" || t.t === "range") return t;
    if (t.t === "name") return { t: "name", v: t.v };
    if (t.t === "fn") {
      if (!isOp("(")) throw new SyntaxError("expected (");
      p++;
      const args2 = [];
      if (isOp(")")) {
        p++;
        return { t: "fn", name: t.v, args: args2 };
      }
      for (; ; ) {
        if (isOp(",") || isOp(")")) args2.push({ t: "blank" });
        else args2.push(expr());
        if (isOp(",")) {
          p++;
          continue;
        }
        if (isOp(")")) {
          p++;
          break;
        }
        throw new SyntaxError("expected , or )");
      }
      return { t: "fn", name: t.v, args: args2 };
    }
    if (t.t === "op" && t.v === "(") {
      const e = expr();
      if (!isOp(")")) throw new SyntaxError("expected )");
      p++;
      return { t: "paren", a: e };
    }
    throw new SyntaxError(`unexpected ${t.v ?? t.t}`);
  }
  const tree = expr();
  if (p < toks.length) throw new SyntaxError(`unexpected ${toks[p].v ?? toks[p].t}`);
  return tree;
}
var quoteSheet = (s) => /^[A-Za-z_][A-Za-z0-9_.]*$/.test(s) && !parseAddr(s) ? s : `'${s.replace(/'/g, "''")}'`;
var sheetPrefix = (s) => s === null || s === void 0 ? "" : quoteSheet(s) + "!";
var refText = (c, r, ac, ar) => c < 0 || r < 0 ? "#REF!" : `${ac ? "$" : ""}${colName(c)}${ar ? "$" : ""}${r + 1}`;
function stringify(n) {
  switch (n.t) {
    case "num":
      return String(n.v);
    case "str":
      return '"' + n.v.replace(/"/g, '""') + '"';
    case "bool":
      return n.v ? "TRUE" : "FALSE";
    case "err":
      return n.v;
    case "blank":
      return "";
    case "name":
      return n.v;
    case "ref":
      return n.c < 0 || n.r < 0 ? "#REF!" : sheetPrefix(n.sheet) + refText(n.c, n.r, n.ac, n.ar);
    case "range":
      if (n.c1 < 0 || n.r1 < 0 || n.c2 < 0 || n.r2 < 0) return "#REF!";
      if (n.whole === "cols") return `${sheetPrefix(n.sheet)}${n.ac1 ? "$" : ""}${colName(n.c1)}:${n.ac2 ? "$" : ""}${colName(n.c2)}`;
      if (n.whole === "rows") return `${sheetPrefix(n.sheet)}${n.ar1 ? "$" : ""}${n.r1 + 1}:${n.ar2 ? "$" : ""}${n.r2 + 1}`;
      return sheetPrefix(n.sheet) + refText(n.c1, n.r1, n.ac1, n.ar1) + ":" + refText(n.c2, n.r2, n.ac2, n.ar2);
    case "fn":
      return `${n.name}(${n.args.map(stringify).join(",")})`;
    case "paren":
      return `(${stringify(n.a)})`;
    case "un":
      return n.op + stringify(n.a);
    case "pct":
      return stringify(n.a) + "%";
    case "bin":
      return stringify(n.a) + n.op + stringify(n.b);
    default:
      throw new Error("cannot stringify " + n.t);
  }
}
function mapRefs(n, f) {
  if (!n || typeof n !== "object") return n;
  if (n.t === "ref" || n.t === "range") return f({ ...n });
  const out = { ...n };
  if (n.a) out.a = mapRefs(n.a, f);
  if (n.b) out.b = mapRefs(n.b, f);
  if (n.args) out.args = n.args.map((x) => mapRefs(x, f));
  return out;
}
function shift(src, dr, dc) {
  try {
    return stringify(mapRefs(parse2(src), (n) => {
      if (n.t === "ref") {
        if (!n.ac) n.c += dc;
        if (!n.ar) n.r += dr;
        return n;
      }
      if (n.whole !== "rows") {
        if (!n.ac1) n.c1 += dc;
        if (!n.ac2) n.c2 += dc;
      }
      if (n.whole !== "cols") {
        if (!n.ar1) n.r1 += dr;
        if (!n.ar2) n.r2 += dr;
      }
      return n;
    }));
  } catch {
    return src;
  }
}
function adjust(src, home, sheetName, axis, at, count) {
  try {
    return stringify(mapRefs(parse2(src), (n) => {
      const target = n.sheet === null || n.sheet === void 0 ? home : n.sheet;
      if (target !== sheetName) return n;
      const move = (i) => {
        if (i < at) return i;
        if (count < 0 && i < at - count) return -1;
        return i + count;
      };
      if (n.t === "ref") {
        if (axis === "row") n.r = move(n.r);
        else n.c = move(n.c);
        return n;
      }
      const lo = axis === "row" ? "r1" : "c1", hi = axis === "row" ? "r2" : "c2";
      if (axis === "row" && n.whole === "cols" || axis === "col" && n.whole === "rows") return n;
      let a = n[lo], b = n[hi];
      if (count > 0) {
        if (a >= at) a += count;
        if (b >= at) b += count;
      } else {
        const end = at - count;
        if (a >= at && b < end) {
          a = -1;
          b = -1;
        } else {
          if (a >= end) a += count;
          else if (a >= at) a = at;
          if (b >= end) b += count;
          else if (b >= at) b = at - 1;
        }
      }
      n[lo] = a;
      n[hi] = b;
      return n;
    }));
  } catch {
    return src;
  }
}
var isRange = (v) => v && v.t === "rangeval";
var isNum = (v) => typeof v === "number";
function toNumber(v) {
  if (isError(v)) return v;
  if (v === null || v === void 0 || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isRange(v)) return toNumber(v.rows[0]?.[0] ?? null);
  const s = String(v).trim().replace(/,/g, "");
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?%?$/.test(s)) return s.endsWith("%") ? parseFloat(s) / 100 : parseFloat(s);
  const d = parseDate(s);
  if (d !== null) return d;
  return ERR.VALUE;
}
function toText(v) {
  if (v === null || v === void 0) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return formatGeneral(v);
  if (isRange(v)) return toText(v.rows[0]?.[0] ?? null);
  return String(v);
}
function toBool(v) {
  if (isError(v)) return v;
  if (typeof v === "boolean") return v;
  if (v === null || v === void 0 || v === "") return false;
  if (typeof v === "number") return v !== 0;
  if (isRange(v)) return toBool(v.rows[0]?.[0] ?? null);
  const s = String(v).toUpperCase();
  if (s === "TRUE") return true;
  if (s === "FALSE") return false;
  return ERR.VALUE;
}
function formatGeneral(n) {
  if (!Number.isFinite(n)) return n > 0 ? "#NUM!" : "#NUM!";
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const a = Math.abs(n);
  if (a !== 0 && (a >= 1e11 || a < 1e-9)) return n.toExponential(5).replace(/\.?0+e/, "E").replace("E+", "E+").toUpperCase();
  return String(parseFloat(n.toPrecision(10)));
}
var EPOCH = Date.UTC(1899, 11, 30);
function dateToSerial(y, m, d) {
  return (Date.UTC(y, m - 1, d) - EPOCH) / 864e5;
}
function serialToDate(n) {
  const t = new Date(EPOCH + Math.floor(n) * 864e5);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
}
function parseDate(s) {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  let y, mo, d, hh = 0, mm = 0, ss = 0;
  if (m) {
    [y, mo, d] = [+m[1], +m[2], +m[3]];
    hh = +(m[4] || 0);
    mm = +(m[5] || 0);
    ss = +(m[6] || 0);
  } else if (m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)) {
    [mo, d, y] = [+m[1], +m[2], +m[3]];
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (serialToDate(dateToSerial(y, mo, d)).d !== d) return null;
  return dateToSerial(y, mo, d) + (hh * 3600 + mm * 60 + ss) / 86400;
}
function flatten(args2, { keepText = false } = {}) {
  const out = [];
  for (const a of args2) {
    if (isRange(a)) for (const row of a.rows) for (const v of row) out.push({ v, direct: false });
    else out.push({ v: a, direct: true });
  }
  return keepText ? out : out;
}
function numbers(args2) {
  const out = [];
  for (const { v, direct } of flatten(args2)) {
    if (isError(v)) throw v;
    if (direct) {
      if (v === null) continue;
      const n = toNumber(v);
      if (isError(n)) throw n;
      out.push(n);
    } else if (isNum(v)) out.push(v);
  }
  return out;
}
var num1 = (v) => {
  const n = toNumber(v);
  if (isError(n)) throw n;
  return n;
};
var text1 = (v) => {
  if (isError(v)) throw v;
  return toText(v);
};
var bool1 = (v) => {
  const b = toBool(v);
  if (isError(b)) throw b;
  return b;
};
function compare2(a, b) {
  const rank = (v) => v === null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : 3;
  if (a === null && typeof b === "string") a = "";
  if (b === null && typeof a === "string") b = "";
  if (a === null && typeof b === "number") a = 0;
  if (b === null && typeof a === "number") b = 0;
  if (a === null && typeof b === "boolean") a = false;
  if (b === null && typeof a === "boolean") b = false;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "string") {
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
function criterion(c) {
  if (typeof c === "number" || typeof c === "boolean") return (v) => v === c || typeof c === "number" && typeof v === "string" && v.trim() !== "" && Number(v) === c;
  const s = toText(c);
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(s);
  const op = m[1] || "=", rhs = m[2];
  const n = rhs.trim() !== "" && !isNaN(Number(rhs)) ? Number(rhs) : null;
  if (n !== null) {
    return (v) => {
      if (typeof v !== "number") return op === "<>" ? true : false;
      return { "=": v === n, "<>": v !== n, "<": v < n, ">": v > n, "<=": v <= n, ">=": v >= n }[op];
    };
  }
  if (op === "=" || op === "<>") {
    const re = new RegExp("^" + rhs.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "").replace(/~\?/g, "").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?") + "$", "is");
    const eq = (v) => rhs === "" ? v === null || v === "" : v !== null && re.test(toText(v));
    return op === "=" ? eq : (v) => !eq(v);
  }
  return (v) => {
    if (typeof v !== "string") return false;
    const r = compare2(v, rhs);
    return { "<": r < 0, ">": r > 0, "<=": r <= 0, ">=": r >= 0 }[op];
  };
}
var round = (n, d) => {
  const f = 10 ** d;
  return Math.round((n + (n >= 0 ? 1 : -1) * Number.EPSILON * Math.abs(n)) * f) / f;
};
var FUNCS = {
  SUM: (args2) => numbers(args2).reduce((a, b) => a + b, 0),
  PRODUCT: (args2) => numbers(args2).reduce((a, b) => a * b, 1),
  AVERAGE: (args2) => {
    const n = numbers(args2);
    if (!n.length) throw ERR.DIV0;
    return n.reduce((a, b) => a + b, 0) / n.length;
  },
  MIN: (args2) => {
    const n = numbers(args2);
    return n.length ? Math.min(...n) : 0;
  },
  MAX: (args2) => {
    const n = numbers(args2);
    return n.length ? Math.max(...n) : 0;
  },
  MEDIAN: (args2) => {
    const n = numbers(args2).sort((a, b) => a - b);
    if (!n.length) throw ERR.NUM;
    const h = n.length >> 1;
    return n.length % 2 ? n[h] : (n[h - 1] + n[h]) / 2;
  },
  COUNT: (args2) => flatten(args2).filter(({ v, direct }) => isNum(v) || direct && (typeof v === "boolean" || typeof v === "string" && !isError(toNumber(v)))).length,
  COUNTA: (args2) => flatten(args2).filter(({ v }) => v !== null && v !== "").length,
  COUNTBLANK: (args2) => flatten(args2).filter(({ v }) => v === null || v === "").length,
  ABS: ([a]) => Math.abs(num1(a)),
  INT: ([a]) => Math.floor(num1(a)),
  ROUND: ([a, d]) => round(num1(a), d === void 0 ? 0 : Math.trunc(num1(d))),
  ROUNDUP: ([a, d]) => {
    const f = 10 ** (d === void 0 ? 0 : Math.trunc(num1(d)));
    const n = num1(a);
    return (n < 0 ? -Math.ceil(-n * f - 1e-9) : Math.ceil(n * f - 1e-9)) / f;
  },
  ROUNDDOWN: ([a, d]) => {
    const f = 10 ** (d === void 0 ? 0 : Math.trunc(num1(d)));
    return Math.trunc(num1(a) * f + (num1(a) < 0 ? -1e-9 : 1e-9)) / f;
  },
  MOD: ([a, b]) => {
    const x = num1(a), y = num1(b);
    if (y === 0) throw ERR.DIV0;
    return x - y * Math.floor(x / y);
  },
  POWER: ([a, b]) => num1(a) ** num1(b),
  SQRT: ([a]) => {
    const n = num1(a);
    if (n < 0) throw ERR.NUM;
    return Math.sqrt(n);
  },
  PI: () => Math.PI,
  RAND: () => Math.random(),
  SIGN: ([a]) => Math.sign(num1(a)),
  IF: ([c, a, b]) => bool1(c) ? a === void 0 ? true : a : b === void 0 ? false : b,
  IFERROR: ([a, b]) => isError(a) ? b : a,
  IFNA: ([a, b]) => a === ERR.NA ? b : a,
  AND: (args2) => flatten(args2).filter(({ v }) => v !== null).every(({ v }) => bool1(v)),
  OR: (args2) => flatten(args2).filter(({ v }) => v !== null).some(({ v }) => bool1(v)),
  NOT: ([a]) => !bool1(a),
  ISBLANK: ([a]) => a === null,
  ISNUMBER: ([a]) => typeof a === "number",
  ISTEXT: ([a]) => typeof a === "string",
  ISERROR: ([a]) => isError(a),
  LEN: ([a]) => text1(a).length,
  LEFT: ([a, n]) => text1(a).slice(0, n === void 0 ? 1 : num1(n)),
  RIGHT: ([a, n]) => {
    const s = text1(a), k = n === void 0 ? 1 : num1(n);
    return k ? s.slice(-k) : "";
  },
  MID: ([a, start, n]) => text1(a).substr(num1(start) - 1, num1(n)),
  UPPER: ([a]) => text1(a).toUpperCase(),
  LOWER: ([a]) => text1(a).toLowerCase(),
  PROPER: ([a]) => text1(a).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (m, p, c) => p + c.toUpperCase()),
  TRIM: ([a]) => text1(a).trim().replace(/ +/g, " "),
  CONCAT: (args2) => flatten(args2).map(({ v }) => text1(v)).join(""),
  CONCATENATE: (args2) => args2.map(text1).join(""),
  TEXTJOIN: ([sep, skip, ...rest]) => flatten(rest).map(({ v }) => text1(v)).filter((s) => !bool1(skip) || s !== "").join(text1(sep)),
  REPT: ([a, n]) => text1(a).repeat(Math.max(0, num1(n))),
  SUBSTITUTE: ([a, from, to]) => text1(a).split(text1(from)).join(text1(to)),
  FIND: ([what, within, start]) => {
    const i = text1(within).indexOf(text1(what), (start === void 0 ? 1 : num1(start)) - 1);
    if (i < 0) throw ERR.VALUE;
    return i + 1;
  },
  SEARCH: ([what, within, start]) => {
    const i = text1(within).toLowerCase().indexOf(text1(what).toLowerCase(), (start === void 0 ? 1 : num1(start)) - 1);
    if (i < 0) throw ERR.VALUE;
    return i + 1;
  },
  VALUE: ([a]) => num1(a),
  TEXT: ([a, f]) => formatValue(isError(toNumber(a)) ? a : num1(a), text1(f)),
  TODAY: () => {
    const d = /* @__PURE__ */ new Date();
    return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate());
  },
  NOW: () => {
    const d = /* @__PURE__ */ new Date();
    return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  },
  DATE: ([y, m, d]) => (Date.UTC(num1(y), num1(m) - 1, num1(d)) - EPOCH) / 864e5,
  YEAR: ([a]) => serialToDate(num1(a)).y,
  MONTH: ([a]) => serialToDate(num1(a)).m,
  DAY: ([a]) => serialToDate(num1(a)).d,
  WEEKDAY: ([a]) => serialToDate(num1(a)).dow + 1,
  SUMIF: ([range, crit, sumRange]) => {
    if (!isRange(range)) throw ERR.VALUE;
    const ok = criterion(crit), src = isRange(sumRange) ? sumRange : range;
    let total = 0;
    range.rows.forEach((row, i) => row.forEach((v, j) => {
      const s = src.rows[i]?.[j];
      if (ok(v) && isNum(s)) total += s;
    }));
    return total;
  },
  COUNTIF: ([range, crit]) => {
    if (!isRange(range)) throw ERR.VALUE;
    const ok = criterion(crit);
    let n = 0;
    for (const row of range.rows) for (const v of row) if (ok(v)) n++;
    return n;
  },
  AVERAGEIF: ([range, crit, avgRange]) => {
    if (!isRange(range)) throw ERR.VALUE;
    const ok = criterion(crit), src = isRange(avgRange) ? avgRange : range;
    let total = 0, n = 0;
    range.rows.forEach((row, i) => row.forEach((v, j) => {
      const s = src.rows[i]?.[j];
      if (ok(v) && isNum(s)) {
        total += s;
        n++;
      }
    }));
    if (!n) throw ERR.DIV0;
    return total / n;
  },
  VLOOKUP: ([key, table2, col, approx]) => lookup(key, table2, col, approx, false),
  HLOOKUP: ([key, table2, row, approx]) => lookup(key, table2, row, approx, true),
  INDEX: ([table2, r, c]) => {
    if (!isRange(table2)) return table2;
    let ri = r === void 0 || r === null ? 1 : num1(r), ci = c === void 0 || c === null ? 1 : num1(c);
    if (table2.rows.length === 1 && c === void 0) {
      ci = ri;
      ri = 1;
    }
    const row = table2.rows[ri - 1];
    if (!row || ci < 1 || ci > row.length) throw ERR.REF;
    return row[ci - 1];
  },
  MATCH: ([key, range, type]) => {
    if (!isRange(range)) throw ERR.NA;
    const list = range.rows.length === 1 ? range.rows[0] : range.rows.map((r) => r[0]);
    const t = type === void 0 ? 1 : num1(type);
    if (t === 0) {
      const ok = typeof key === "string" ? criterion(key) : (v) => compare2(v, key) === 0;
      const i = list.findIndex((v) => ok(v));
      if (i < 0) throw ERR.NA;
      return i + 1;
    }
    let best = -1;
    list.forEach((v, i) => {
      if (v !== null && (t > 0 ? compare2(v, key) <= 0 : compare2(v, key) >= 0)) best = i;
    });
    if (best < 0) throw ERR.NA;
    return best + 1;
  },
  ROWS: ([r]) => isRange(r) ? r.rows.length : 1,
  COLUMNS: ([r]) => isRange(r) ? (r.rows[0] || []).length : 1
};
FUNCS.AVG = FUNCS.AVERAGE;
function lookup(key, table2, idx, approx, horizontal) {
  if (!isRange(table2)) throw ERR.NA;
  const rows = horizontal ? table2.rows[0].map((_, j) => table2.rows.map((r) => r[j])) : table2.rows;
  const k = num1(idx);
  if (k < 1 || k > (rows[0] || []).length) throw ERR.REF;
  const exact = approx !== void 0 && !bool1(approx);
  if (exact) {
    const ok = typeof key === "string" ? criterion(key) : (v) => compare2(v, key) === 0;
    const row = rows.find((r) => ok(r[0]));
    if (!row) throw ERR.NA;
    return row[k - 1];
  }
  let found = null;
  for (const r of rows) {
    if (r[0] !== null && compare2(r[0], key) <= 0) found = r;
    else if (r[0] !== null) break;
  }
  if (!found) throw ERR.NA;
  return found[k - 1];
}
var FUNCTION_NAMES = Object.keys(FUNCS).sort();
var WHY = /* @__PURE__ */ new WeakMap();
var MEANING = {
  "#DIV/0!": "It, or a cell it uses, divides by zero.",
  "#VALUE!": "A value has the wrong type here or in a cell it uses, such as text where a number belongs.",
  "#REF!": "It, or a cell it uses, refers to a cell or sheet that isn't there.",
  "#NAME?": "It, or a cell it uses, has a name or function that Sheets doesn't know.",
  "#N/A": "A lookup found no match, here or in a cell it uses.",
  "#NUM!": "The result isn't a number Sheets can hold, such as one that is infinitely big.",
  "#CIRC!": "It depends on its own value, through a circle of formulas."
};
var why = "";
function evaluate(node, ctx) {
  try {
    const v = ev(node, ctx);
    if (isRange(v)) return v.rows.length === 1 && v.rows[0].length === 1 ? v.rows[0][0] : ERR.VALUE;
    if (typeof v === "number" && !Number.isFinite(v)) return ERR.NUM;
    return v;
  } catch (e) {
    if (isError(e)) return e;
    throw e;
  }
}
function ev(n, ctx) {
  switch (n.t) {
    case "num":
    case "str":
    case "bool":
      return n.v;
    case "err":
      return ERROR_CODES[n.v];
    case "blank":
      return null;
    case "paren":
      return ev(n.a, ctx);
    case "name":
      why = `There is no name called ${n.v}. Text in a formula goes in "quotes".`;
      throw ERR.NAME;
    case "ref": {
      if (n.c < 0 || n.r < 0) throw ERR.REF;
      const sheet = n.sheet ?? ctx.sheet;
      if (!ctx.hasSheet(sheet)) throw ERR.REF;
      return ctx.cell(sheet, n.c, n.r);
    }
    case "range": {
      const sheet = n.sheet ?? ctx.sheet;
      if (!ctx.hasSheet(sheet) || n.c1 < 0 || n.r1 < 0) throw ERR.REF;
      const size = ctx.size ? ctx.size(sheet) : { rows: n.r2 + 1, cols: n.c2 + 1 };
      const r1 = Math.min(n.r1, n.r2), r2 = Math.min(Math.max(n.r1, n.r2), Math.max(size.rows - 1, r1));
      const c1 = Math.min(n.c1, n.c2), c2 = Math.min(Math.max(n.c1, n.c2), Math.max(size.cols - 1, c1));
      const rows = [];
      for (let r = r1; r <= r2; r++) {
        const row = [];
        for (let c = c1; c <= c2; c++) row.push(ctx.cell(sheet, c, r));
        rows.push(row);
      }
      return { t: "rangeval", rows };
    }
    case "un": {
      const a = num1(ev(n.a, ctx));
      return n.op === "-" ? -a : a;
    }
    case "pct":
      return num1(ev(n.a, ctx)) / 100;
    case "bin": {
      const a = ev(n.a, ctx), b = ev(n.b, ctx);
      const av = isRange(a) ? a.rows.length === 1 && a.rows[0].length === 1 ? a.rows[0][0] : ERR.VALUE : a;
      const bv = isRange(b) ? b.rows.length === 1 && b.rows[0].length === 1 ? b.rows[0][0] : ERR.VALUE : b;
      if (isError(av)) throw av;
      if (isError(bv)) throw bv;
      switch (n.op) {
        case "&":
          return toText(av) + toText(bv);
        case "=":
          return compare2(av, bv) === 0;
        case "<>":
          return compare2(av, bv) !== 0;
        case "<":
          return compare2(av, bv) < 0;
        case ">":
          return compare2(av, bv) > 0;
        case "<=":
          return compare2(av, bv) <= 0;
        case ">=":
          return compare2(av, bv) >= 0;
      }
      const x = num1(av), y = num1(bv);
      switch (n.op) {
        case "+":
          return x + y;
        case "-":
          return x - y;
        case "*":
          return x * y;
        case "/":
          if (y === 0) throw ERR.DIV0;
          return x / y;
        case "^":
          return x ** y;
      }
      throw ERR.VALUE;
    }
    case "fn": {
      const f = FUNCS[n.name.replace(/^_XLFN\./, "")];
      if (!f) {
        why = `There is no function called ${n.name}.`;
        throw ERR.NAME;
      }
      if (n.name === "IF") {
        const c = bool1(ev(n.args[0] || { t: "blank" }, ctx));
        const branch = c ? n.args[1] : n.args[2];
        if (!branch) return c;
        const v2 = ev(branch, ctx);
        return v2;
      }
      if (n.name === "IFERROR" || n.name === "IFNA") {
        let v2;
        try {
          v2 = ev(n.args[0], ctx);
          if (isRange(v2)) v2 = v2.rows[0]?.[0] ?? null;
        } catch (e) {
          if (!isError(e)) throw e;
          v2 = e;
        }
        if (isError(v2) && (n.name === "IFERROR" || v2 === ERR.NA)) return ev(n.args[1] || { t: "blank" }, ctx);
        return v2;
      }
      const lazyErrors = ["ISERROR", "ISBLANK", "ISNUMBER", "ISTEXT", "COUNT", "COUNTA", "COUNTBLANK"];
      const args2 = n.args.map((a) => {
        try {
          return ev(a, ctx);
        } catch (e) {
          if (isError(e) && lazyErrors.includes(n.name)) return e;
          throw e;
        }
      });
      const RANGE_ARGS = ["SUM", "PRODUCT", "AVERAGE", "AVG", "MIN", "MAX", "MEDIAN", "COUNT", "COUNTA", "COUNTBLANK", "AND", "OR", "CONCAT", "TEXTJOIN", "SUMIF", "COUNTIF", "AVERAGEIF", "VLOOKUP", "HLOOKUP", "INDEX", "MATCH", "ROWS", "COLUMNS"];
      const plain = RANGE_ARGS.includes(n.name) ? args2 : args2.map((a) => isRange(a) ? a.rows.length === 1 && a.rows[0].length === 1 ? a.rows[0][0] : ERR.VALUE : a);
      if (!RANGE_ARGS.includes(n.name) && !lazyErrors.includes(n.name)) {
        for (const a of plain) if (isError(a)) throw a;
      }
      const v = f(plain);
      return v === void 0 ? null : v;
    }
    default:
      throw ERR.VALUE;
  }
}
var MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
var DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function groupThousands(intPart) {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
function formatValue(v, z) {
  if (v === null || v === void 0) return "";
  if (isError(v)) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  if (!z || z === "General" || z === "@") return formatGeneral(v);
  const sections = splitSections(z);
  let fmt = sections[0];
  let n = v;
  if (v < 0 && sections[1] !== void 0) {
    fmt = sections[1];
    n = -v;
  } else if (v === 0 && sections[2] !== void 0) fmt = sections[2];
  fmt = fmt.replace(/\[(?!h\]|m\]|s\])[^\]]*\]/gi, "");
  const bare = fmt.replace(/"[^"]*"|\\./g, "");
  if (/[ydhs]/i.test(bare) || /m/i.test(bare) && !/[0#?]/.test(bare)) return formatDate2(n, fmt);
  return formatNumber(n, fmt, v < 0 && sections[1] === void 0);
}
function splitSections(z) {
  const out = [];
  let cur2 = "", q = false;
  for (const ch of z) {
    if (ch === '"') q = !q;
    if (ch === ";" && !q) {
      out.push(cur2);
      cur2 = "";
    } else cur2 += ch;
  }
  out.push(cur2);
  return out;
}
function formatNumber(n, fmt, negative) {
  const lits = [];
  const masked = fmt.replace(/_./g, " ").replace(/\*./g, "").replace(/"([^"]*)"|\\(.)/g, (m, q, e) => {
    lits.push(q !== void 0 ? q : e);
    return "" + String.fromCharCode(57344 + lits.length - 1);
  });
  const unmask = (str) => str.replace(/\u0001(.)/g, (m, c) => lits[c.charCodeAt(0) - 57344]);
  const core = /[#0?,]*[#0?][#0?,]*(\.[#0?]*)?|\.[#0?]+/.exec(masked);
  if (!core) return (negative ? "-" : "") + unmask(masked);
  const pct = (masked.match(/%/g) || []).length;
  const x = Math.abs(n) * 100 ** pct;
  const [ip, dp = ""] = core[0].split(".");
  const decimals2 = (dp.match(/[0#?]/g) || []).length;
  const minDec = (dp.match(/0/g) || []).length;
  let [i, d = ""] = x.toFixed(decimals2).split(".");
  while (d.length > minDec && d.endsWith("0")) d = d.slice(0, -1);
  const minInt = (ip.match(/0/g) || []).length;
  if (i === "0" && minInt === 0) i = "";
  i = i.padStart(minInt, "0");
  if (ip.includes(",")) i = groupThousands(i);
  const body = (i || (d ? "" : "0")) + (d ? "." + d : "");
  return (negative ? "-" : "") + unmask(masked.slice(0, core.index)) + body + unmask(masked.slice(core.index + core[0].length));
}
function formatDate2(serial, fmt) {
  const { y, m, d, dow } = serialToDate(serial);
  let secs = Math.round((serial - Math.floor(serial)) * 86400);
  if (secs >= 86400) secs = 0;
  const H = Math.floor(secs / 3600), M = Math.floor(secs % 3600 / 60), S2 = secs % 60;
  const ampm = /AM\/PM|A\/P/i.test(fmt);
  const tokens = fmt.match(/"[^"]*"|\\.|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|am\/pm|A\/P|a\/p|./gi) || [];
  let out = "";
  tokens.forEach((t, i) => {
    const prev = tokens.slice(0, i).reverse().find((x) => /^[hms]/i.test(x) && !/^"/.test(x));
    const next = tokens.slice(i + 1).find((x) => /^[hmsdy]/i.test(x) && !/^"/.test(x));
    const lower = t.toLowerCase();
    const isMinute = (lower === "m" || lower === "mm") && (prev && /^h/i.test(prev) || next && /^s/i.test(next));
    if (t.startsWith('"')) out += t.slice(1, -1);
    else if (t.startsWith("\\")) out += t.slice(1);
    else if (lower === "yyyy") out += y;
    else if (lower === "yy") out += String(y).slice(-2);
    else if (isMinute) out += lower === "mm" ? String(M).padStart(2, "0") : M;
    else if (lower === "mmmmm") out += MONTHS_LONG[m - 1][0];
    else if (lower === "mmmm") out += MONTHS_LONG[m - 1];
    else if (lower === "mmm") out += MONTHS_SHORT[m - 1];
    else if (lower === "mm") out += String(m).padStart(2, "0");
    else if (lower === "m") out += m;
    else if (lower === "dddd") out += DAYS_LONG[dow];
    else if (lower === "ddd") out += DAYS_SHORT[dow];
    else if (lower === "dd") out += String(d).padStart(2, "0");
    else if (lower === "d") out += d;
    else if (lower === "hh" || lower === "h") {
      const h = ampm ? (H + 11) % 12 + 1 : H;
      out += lower === "hh" ? String(h).padStart(2, "0") : h;
    } else if (lower === "ss") out += String(S2).padStart(2, "0");
    else if (lower === "s") out += S2;
    else if (/^am\/pm$/i.test(t)) out += H < 12 ? "AM" : "PM";
    else if (/^a\/p$/i.test(t)) out += H < 12 ? "A" : "P";
    else out += t;
  });
  return out;
}
function parseInput(text) {
  const s = String(text);
  if (s.startsWith("=") && s.length > 1) {
    try {
      return { f: stringify(parse2(s.slice(1))) };
    } catch {
      return { f: s.slice(1) };
    }
  }
  if (s.startsWith("'")) return { v: s.slice(1), z: "@" };
  const t = s.trim();
  if (t === "") return { v: null };
  if (/^(true|false)$/i.test(t)) return { v: t.toUpperCase() === "TRUE" };
  let m;
  if (m = /^([-+]?)(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.exec(t)) {
    const n = parseFloat(t.replace(/,/g, ""));
    return m[3] ? { v: n, z: m[4] ? "#,##0." + "0".repeat(m[4].length - 1) : "#,##0" } : { v: n };
  }
  if (/^[-+]?(\d+\.?\d*|\.\d+)[eE][-+]?\d+$/.test(t)) return { v: parseFloat(t) };
  if (/^[-+]?\.\d+$/.test(t)) return { v: parseFloat(t) };
  if (m = /^([-+]?(\d+\.?\d*|\.\d+))%$/.exec(t)) return { v: parseFloat(m[1]) / 100, z: m[1].includes(".") ? "0." + "0".repeat(m[1].split(".")[1].length) + "%" : "0%" };
  if (m = /^(-?)([$€£¥])\s?(\d{1,3}(,\d{3})*|\d+)(\.\d+)?$/.exec(t)) {
    const n = parseFloat((m[3] + (m[5] || "")).replace(/,/g, "")) * (m[1] ? -1 : 1);
    return { v: n, z: `"${m[2]}"#,##0${m[5] ? "." + "0".repeat(Math.max(2, m[5].length - 1)) : ""}` };
  }
  const d = parseDate(t);
  if (d !== null) return { v: d, z: /:\d\d:/.test(t) ? "yyyy-mm-dd h:mm:ss" : /:/.test(t) ? "yyyy-mm-dd h:mm" : /\//.test(t) ? "m/d/yyyy" : "yyyy-mm-dd" };
  return { v: s };
}
var AST = /* @__PURE__ */ new WeakMap();
function recalc(model) {
  const byName = new Map(model.sheets.map((s) => [s.name.toLowerCase(), s]));
  const state = /* @__PURE__ */ new Map();
  const sizes = /* @__PURE__ */ new Map();
  let count = 0;
  const size = (name) => {
    const s = byName.get(String(name).toLowerCase());
    if (!sizes.has(s)) {
      let rows = 0, cols = 0;
      for (const k of Object.keys(s.cells)) {
        const a = parseAddr(k);
        if (a) {
          rows = Math.max(rows, a.r + 1);
          cols = Math.max(cols, a.c + 1);
        }
      }
      sizes.set(s, { rows, cols });
    }
    return sizes.get(s);
  };
  const valueOf = (cell) => cell.e ? ERROR_CODES[cell.e] || ERR.VALUE : cell.v ?? null;
  function compute(sheet, key) {
    const cell = sheet.cells[key];
    if (!cell) return null;
    if (cell.f === void 0 || cell.f === null || cell.f === "") return valueOf(cell);
    const id = sheet.name + "!" + key;
    const st = state.get(id);
    if (st === 2) return valueOf(cell);
    if (st === 1) return ERR.CIRC;
    state.set(id, 1);
    const outer = why;
    why = "";
    let v;
    try {
      let cached = AST.get(cell);
      if (!cached || cached.src !== cell.f) {
        cached = { src: cell.f, ast: parse2(cell.f) };
        AST.set(cell, cached);
      }
      v = evaluate(cached.ast, {
        sheet: sheet.name,
        hasSheet: (n) => byName.has(String(n).toLowerCase()),
        size,
        cell: (n, c, r) => compute(byName.get(String(n).toLowerCase()), addr(c, r))
      });
    } catch (e) {
      if (e instanceof SyntaxError) why = `Sheets can't read this formula: ${e.message}.`;
      v = e instanceof SyntaxError ? ERR.NAME : isError(e) ? e : ERR.VALUE;
    }
    if (v === ERR.NAME && cell.cached !== void 0) v = cell.cached;
    count++;
    if (isError(v)) {
      cell.e = v.code;
      cell.v = null;
      WHY.set(cell, v === ERR.NAME && why || MEANING[v.code] || "");
    } else {
      delete cell.e;
      cell.v = v;
      WHY.delete(cell);
    }
    why = outer;
    state.set(id, 2);
    return v;
  }
  for (const s of model.sheets) {
    for (const key of Object.keys(s.cells)) compute(s, key);
  }
  return count;
}
function display(cell) {
  if (!cell) return "";
  if (cell.e) return cell.e;
  return formatValue(cell.v ?? null, cell.z);
}
function editText(cell) {
  if (!cell) return "";
  if (cell.f) return "=" + cell.f;
  const v = cell.v;
  if (v === null || v === void 0) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") {
    if (cell.z && /[yd]|mmm/i.test(cell.z.replace(/"[^"]*"/g, ""))) return formatValue(v, Number.isInteger(v) ? "yyyy-mm-dd" : /s/i.test(cell.z) ? "yyyy-mm-dd h:mm:ss" : "yyyy-mm-dd h:mm");
    if (cell.z && /%/.test(cell.z)) return formatGeneral(+(v * 100).toPrecision(12)) + "%";
    return String(Number.isInteger(v) ? v : +v.toPrecision(15));
  }
  return (cell.z === "@" && /^[=+\-0-9.]/.test(v) ? "'" : "") + v;
}

// apps/sheets/workbook.js
var DEFAULT_WIDTH = 100;
function newBook() {
  return { sheets: [{ name: "Sheet1", cells: {}, cols: {} }] };
}
function usedSize(sheet) {
  let rows = 0, cols = 0;
  for (const k of Object.keys(sheet.cells)) {
    const a = parseAddr(k);
    if (a) {
      rows = Math.max(rows, a.r + 1);
      cols = Math.max(cols, a.c + 1);
    }
  }
  return { rows, cols };
}
function parseDelimited(text, sep = ",") {
  const rows = [];
  let row = [], field = "", i = 0, quoted = false;
  const s = String(text).replace(/^\ufeff/, "");
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      i++;
      continue;
    }
    if (ch === sep) {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += ch === "\r" && s[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch;
    i++;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
function sniffSeparator(text) {
  const head = String(text).split(/\r?\n/).slice(0, 5).join("\n");
  const count = (c) => head.split(c).length;
  return [",", "	", ";"].sort((a, b) => count(b) - count(a))[0];
}
var NOT_A_NUMBER = /^([-+]?0\d[\d.]*|\+\d{7,}|[-+]?\d{16,})$/;
function fromDelimited(text, { sep, name = "Sheet1" } = {}) {
  const rows = parseDelimited(text, sep || sniffSeparator(text));
  const sheet = { name, cells: {}, cols: {} };
  rows.forEach((row, r) => row.forEach((field, c) => {
    if (field === "") return;
    const cell = field.startsWith("=") ? { v: field } : NOT_A_NUMBER.test(field.trim()) ? { v: field, z: "@" } : parseInput(field);
    if (cell.v === null || cell.v === void 0) return;
    sheet.cells[addr(c, r)] = cell;
  }));
  const book2 = { sheets: [sheet] };
  recalc(book2);
  return book2;
}
function toDelimited(sheet, sep = ",") {
  const { rows, cols } = usedSize(sheet);
  const out = [];
  for (let r = 0; r < rows; r++) {
    const line = [];
    for (let c = 0; c < cols; c++) {
      const cell = sheet.cells[addr(c, r)];
      const t = cell && !cell.e && !cell.z && typeof cell.v === "number" ? editText({ v: cell.v }) : display(cell);
      line.push(/[",\r\n]/.test(t) || t.includes(sep) || /^\s|\s$/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
    }
    out.push(line.join(sep).replace(new RegExp(`${sep === "	" ? "\\t" : sep}+$`), ""));
  }
  return out.join("\r\n") + (out.length ? "\r\n" : "");
}
var ERROR_NUMBERS = { "#NULL!": 0, "#DIV/0!": 7, "#VALUE!": 15, "#REF!": 23, "#NAME?": 29, "#NUM!": 36, "#N/A": 42, "#CIRC!": 15 };
var ERROR_NAMES = Object.fromEntries(Object.entries(ERROR_NUMBERS).filter(([k]) => k !== "#CIRC!").map(([k, v]) => [v, k]));
var isDateFormat = (z) => /[yd]/i.test(String(z).replace(/"[^"]*"|\\./g, ""));
function fromOdsFormat(z) {
  let s = String(z).replace(/"([-/.: ,])"/g, "$1");
  if (isDateFormat(s)) s = s.replace(/(^|[-/.])(m{3,4})(?=$|[-/.])/g, (m, p, mm) => p + (mm.length === 4 ? "mm" : "m"));
  return s;
}
function toOdsFormat(z) {
  return isDateFormat(z) ? String(z).replace(/(^|[^"\\])([- ])(?!")/g, '$1"$2"') : z;
}
function fromSheetJS(wb, XLSX, { ods = false } = {}) {
  const book2 = { sheets: [] };
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name] || {};
    const sheet = { name, cells: {}, cols: {} };
    for (const key of Object.keys(ws)) {
      if (key[0] === "!") continue;
      const c = ws[key];
      const cell = {};
      if (c.f) {
        cell.f = String(c.f).replace(/^=/, "");
        if (c.t !== "e" && c.v !== void 0) cell.cached = c.t === "d" ? dateSerial(c.v) : c.v;
      }
      if (c.t === "n") cell.v = c.v;
      else if (c.t === "s" || c.t === "str") cell.v = c.v === "" && !c.f ? null : String(c.v);
      else if (c.t === "b") cell.v = !!c.v;
      else if (c.t === "d") {
        cell.v = dateSerial(c.v);
        if (!c.z) cell.z = "yyyy-mm-dd";
      } else if (c.t === "e") cell.e = ERROR_NAMES[c.v] || c.w || "#VALUE!";
      else if (c.t === "z" && !c.f) continue;
      if (c.z && c.z !== "General") cell.z = ods ? fromOdsFormat(c.z) : String(c.z);
      if ((cell.v === null || cell.v === void 0) && !cell.f && !cell.e) continue;
      sheet.cells[key.replace(/\$/g, "")] = cell;
    }
    for (const [i, col] of (ws["!cols"] || []).entries()) {
      if (!col) continue;
      const px = col.wpx || (col.wch ? Math.round(col.wch * 7 + 5) : col.width ? Math.round(col.width * 7 + 5) : 0);
      if (px && Math.abs(px - DEFAULT_WIDTH) > 2) sheet.cols[i] = Math.max(24, Math.min(800, px));
    }
    book2.sheets.push(sheet);
  }
  if (!book2.sheets.length) book2.sheets.push({ name: "Sheet1", cells: {}, cols: {} });
  recalc(book2);
  return book2;
}
function dateSerial(d) {
  const t = d instanceof Date ? d.getTime() : Date.parse(d);
  return (t - Date.UTC(1899, 11, 30)) / 864e5;
}
function toSheetJS(book2, XLSX, { ods = false } = {}) {
  recalc(book2);
  const wb = XLSX.utils.book_new();
  for (const sheet of book2.sheets) {
    const ws = {};
    let maxR = 0, maxC = 0;
    for (const [key, cell] of Object.entries(sheet.cells)) {
      const a = parseAddr(key);
      if (!a) continue;
      let out;
      if (cell.e) out = { t: "e", v: ERROR_NUMBERS[cell.e] ?? 15, w: cell.e };
      else if (typeof cell.v === "number") out = { t: "n", v: cell.v };
      else if (typeof cell.v === "boolean") out = { t: "b", v: cell.v };
      else if (cell.v === null || cell.v === void 0) out = cell.f ? { t: "n", v: 0 } : null;
      else out = { t: "s", v: String(cell.v) };
      if (!out) continue;
      if (cell.f) out.f = cell.f;
      if (cell.z && cell.z !== "@") out.z = ods ? toOdsFormat(cell.z) : cell.z;
      ws[key] = out;
      maxR = Math.max(maxR, a.r);
      maxC = Math.max(maxC, a.c);
    }
    ws["!ref"] = `A1:${addr(maxC, maxR)}`;
    const widths = Object.entries(sheet.cols || {});
    if (widths.length) {
      const cols = [];
      for (const [i, px] of widths) cols[+i] = { wpx: px, wch: Math.max(1, Math.round((px - 5) / 7)) };
      for (let i = 0; i < cols.length; i++) if (!cols[i]) cols[i] = { wpx: DEFAULT_WIDTH, wch: 13 };
      ws["!cols"] = cols;
    }
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
  }
  return wb;
}
function insertOrDelete(book2, index, axis, at, count) {
  const sheet = book2.sheets[index];
  const cells = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const a = parseAddr(key);
    let { r, c } = a;
    const i = axis === "row" ? r : c;
    if (count < 0 && i >= at && i < at - count) continue;
    if (i >= at) {
      if (axis === "row") r += count;
      else c += count;
    }
    cells[addr(c, r)] = cell;
  }
  sheet.cells = cells;
  if (axis === "col") {
    const cols = {};
    for (const [i, w] of Object.entries(sheet.cols || {})) {
      const n = +i;
      if (count < 0 && n >= at && n < at - count) continue;
      cols[n >= at ? n + count : n] = w;
    }
    sheet.cols = cols;
  }
  for (const s of book2.sheets) {
    for (const cell of Object.values(s.cells)) {
      if (cell.f) cell.f = adjust(cell.f, s.name, sheet.name, axis, at, count);
    }
  }
  recalc(book2);
}
function movedCell(cell, dr, dc) {
  if (!cell) return null;
  const out = { ...cell };
  delete out.cached;
  if (out.f) out.f = shift(out.f, dr, dc);
  return out;
}
function renameSheet(book2, index, name) {
  const old = book2.sheets[index].name;
  const re = new RegExp(`(^|[^A-Za-z0-9_.'])(?:'${old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "''")}'|${/^[A-Za-z_][A-Za-z0-9_.]*$/.test(old) ? old.replace(/\./g, "\\.") : "\\u0000"})!`, "gi");
  const quoted = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !parseAddr(name) ? name : `'${name.replace(/'/g, "''")}'`;
  for (const s of book2.sheets) for (const cell of Object.values(s.cells)) {
    if (cell.f) cell.f = cell.f.replace(re, (m, p) => `${p}${quoted}!`);
  }
  book2.sheets[index].name = name;
  recalc(book2);
}

// apps/sheets/sheets.js
sdk_default.applyTheme("sheets");
var OPENS = ["xlsx", "xlsm", "xls", "ods", "csv", "tsv"];
var WRITES = ["xlsx", "ods", "csv", "tsv"];
var FORMATS = [
  { ext: "xlsx", label: "Excel workbook (.xlsx)" },
  { ext: "ods", label: "OpenDocument spreadsheet (.ods)" },
  { ext: "csv", label: "CSV, this sheet only (.csv)" },
  { ext: "tsv", label: "Tab-separated, this sheet only (.tsv)" }
];
var MAX_ROWS = 1048576;
var MAX_COLS = 16384;
var grid = $("grid");
var table = $("table");
var thead = $("thead");
var tbody = $("tbody");
var colgroup = $("colgroup");
var editor = $("editor");
var formula = $("formula");
var nameBox = $("name");
var doc = documentWindow({ name: "Sheets", onSave: save, onSaveAs: saveAs, onOpen: openDialog, onPrint: print });
var book = newBook();
var cur = 0;
var active = { r: 0, c: 0 };
var anchor = { r: 0, c: 0 };
var editing = null;
var undoStack = [];
var redoStack = [];
var saveSuggestion = "";
var ROW_H = 24;
var HEAD_W = 46;
var nRows = 100;
var nCols = 26;
var S = () => book.sheets[cur];
var width = (c) => S().cols[c] || DEFAULT_WIDTH;
var rect = () => ({ r1: Math.min(active.r, anchor.r), r2: Math.max(active.r, anchor.r), c1: Math.min(active.c, anchor.c), c2: Math.max(active.c, anchor.c) });
var clone = (cell) => cell ? JSON.parse(JSON.stringify(cell)) : null;
function measure() {
  const css = getComputedStyle(document.documentElement);
  ROW_H = parseFloat(css.getPropertyValue("--row-h")) || 24;
  HEAD_W = parseFloat(css.getPropertyValue("--head-w")) || 46;
}
var frame = 0;
function schedule() {
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    render();
  });
}
function render() {
  const sheet = S();
  const used = usedSize(sheet);
  nRows = Math.min(MAX_ROWS, Math.max(used.rows + 50, 100, active.r + 30));
  nCols = Math.min(MAX_COLS, Math.max(used.cols + 4, 26, active.c + 4));
  const { r1, r2, c1, c2 } = rect();
  const widths = Array.from({ length: nCols }, (_, c) => width(c));
  colgroup.innerHTML = `<col style="width:${HEAD_W}px">` + widths.map((w) => `<col style="width:${w}px">`).join("");
  table.style.width = HEAD_W + widths.reduce((a, b) => a + b, 0) + "px";
  thead.innerHTML = '<tr><th class="corner" title="Select everything"></th>' + widths.map((w, c) => `<th class="col${c >= c1 && c <= c2 ? " hl" : ""}" data-c="${c}">${colName(c)}<div class="rz" data-c="${c}" title="Drag to resize"></div></th>`).join("") + "</tr>";
  const top = grid.scrollTop, height = grid.clientHeight || 600;
  const first = Math.max(0, Math.floor(top / ROW_H) - 6);
  const last = Math.min(nRows, first + Math.ceil(height / ROW_H) + 14);
  let html = first ? `<tr class="spacer" style="height:${first * ROW_H}px"><td colspan="${nCols + 1}"></td></tr>` : "";
  for (let r = first; r < last; r++) {
    html += `<tr><th class="${r >= r1 && r <= r2 ? "hl" : ""}" data-r="${r}">${r + 1}</th>`;
    for (let c = 0; c < nCols; c++) {
      const cell = sheet.cells[addr(c, r)];
      let cls = "";
      if (cell) cls = cell.e ? "e" : typeof cell.v === "number" ? "n" : typeof cell.v === "boolean" ? "b" : "";
      if (r >= r1 && r <= r2 && c >= c1 && c <= c2 && (r1 !== r2 || c1 !== c2)) cls += " in";
      if (r === active.r && c === active.c) cls += " act";
      const tip = cell && cell.e && WHY.get(cell) ? ` title="${esc2(`${cell.e} ${WHY.get(cell)}`)}"` : "";
      html += `<td data-r="${r}" data-c="${c}"${cls ? ` class="${cls.trim()}"` : ""}${tip}>${cell ? esc2(display(cell)) : ""}</td>`;
    }
    html += "</tr>";
  }
  if (last < nRows) html += `<tr class="spacer" style="height:${(nRows - last) * ROW_H}px"><td colspan="${nCols + 1}"></td></tr>`;
  tbody.innerHTML = html;
  if (editing && editing.via === "cell") placeEditor();
}
function renderBars() {
  const cell = S().cells[addr(active.c, active.r)];
  const { r1, r2, c1, c2 } = rect();
  nameBox.value = r1 === r2 && c1 === c2 ? addr(active.c, active.r) : `${addr(c1, r1)}:${addr(c2, r2)}`;
  if (!editing) formula.value = editText(cell);
  const z = cell && cell.z ? cell.z : "";
  const nf = $("nf");
  nf.value = [...nf.options].some((o) => o.value === z) ? z : "";
  let text = "";
  if (r1 !== r2 || c1 !== c2) {
    let sum = 0, count = 0, filled = 0;
    const sheet = S();
    for (const [key, cell2] of Object.entries(sheet.cells)) {
      const a = parseAddr(key);
      if (a.r < r1 || a.r > r2 || a.c < c1 || a.c > c2) continue;
      if (cell2.v !== null && cell2.v !== void 0) filled++;
      if (typeof cell2.v === "number") {
        sum += cell2.v;
        count++;
      }
    }
    const f = (n) => display({ v: Math.round(n * 1e10) / 1e10, z: cell && cell.z && !/[yd@]/.test(cell.z) ? cell.z : void 0 });
    text = count ? `Sum ${f(sum)} \xB7 Average ${f(sum / count)} \xB7 Count ${filled}` : `Count ${filled}`;
  } else if (cell && cell.f) text = `${addr(active.c, active.r)} = ${display(cell)}${cell.e && WHY.get(cell) ? ` \xB7 ${WHY.get(cell)}` : ""}`;
  $("sel").textContent = text || addr(active.c, active.r);
}
function renderTabs() {
  $("tabs").innerHTML = book.sheets.map((s, i) => `<button class="tab${i === cur ? " cur" : ""}" role="tab" aria-selected="${i === cur}" data-i="${i}" title="Double-click to rename">${esc2(s.name)}</button>`).join("") + '<button id="addSheet" title="Add a sheet" aria-label="Add a sheet">+</button><span class="grow" style="flex:1"></span><button data-act="rename" title="Rename this sheet">Rename</button><button data-act="delete" title="Delete this sheet">Delete sheet</button>';
}
function full() {
  render();
  renderBars();
  renderTabs();
}
function scrollToActive() {
  const top = active.r * ROW_H, bottom = top + ROW_H;
  const view = grid.clientHeight - ROW_H;
  if (top < grid.scrollTop) grid.scrollTop = top;
  else if (bottom > grid.scrollTop + view) grid.scrollTop = bottom - view;
  let left = 0;
  for (let c = 0; c < active.c; c++) left += width(c);
  const right = left + width(active.c), viewW = grid.clientWidth - HEAD_W;
  if (left < grid.scrollLeft) grid.scrollLeft = left;
  else if (right > grid.scrollLeft + viewW) grid.scrollLeft = right - viewW;
}
function select(r, c, extend = false) {
  active = { r: Math.max(0, Math.min(MAX_ROWS - 1, r)), c: Math.max(0, Math.min(MAX_COLS - 1, c)) };
  if (!extend) anchor = { ...active };
  scrollToActive();
  render();
  renderBars();
}
function placeEditor() {
  let left = HEAD_W;
  for (let c = 0; c < editing.c; c++) left += width(c);
  editor.style.left = left + "px";
  editor.style.top = (editing.r + 1) * ROW_H + "px";
  editor.style.width = Math.max(width(editing.c), 120) + "px";
}
function startEdit(text, via = "cell") {
  editing = { r: active.r, c: active.c, via };
  anchor = { ...active };
  if (via === "cell") {
    scrollToActive();
    editor.hidden = false;
    placeEditor();
    editor.value = text;
    formula.value = text;
    editor.focus();
    editor.setSelectionRange(text.length, text.length);
  }
}
function commit(text) {
  if (!editing) return;
  const { r, c } = editing;
  editing = null;
  editor.hidden = true;
  setCells(text === editText(S().cells[addr(c, r)]) ? [] : [{ r, c, text }]);
}
function cancel() {
  editing = null;
  editor.hidden = true;
  renderBars();
  grid.focus();
}
function setCells(changes, sheetIndex = cur) {
  const sheet = book.sheets[sheetIndex];
  const step = { sheet: sheetIndex, changes: [] };
  for (const ch of changes) {
    const key = addr(ch.c, ch.r);
    const before = clone(sheet.cells[key]);
    let after;
    if (ch.cell !== void 0) after = ch.cell ? clone(ch.cell) : null;
    else {
      const text = ch.text;
      if (text === "" || text === null || text === void 0) after = before && before.z ? { v: null, z: before.z } : null;
      else if (before && before.z === "@" && !text.startsWith("=")) after = { v: text, z: "@" };
      else {
        const p = parseInput(text);
        after = p.f !== void 0 ? { f: p.f } : { v: p.v };
        const z = p.z || before && before.z;
        if (z) after.z = z;
        if (after.v === null && !after.z) after = null;
      }
    }
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (after) sheet.cells[key] = after;
    else delete sheet.cells[key];
    step.changes.push({ key, before, after: clone(after) });
  }
  if (!step.changes.length) {
    render();
    renderBars();
    return;
  }
  undoStack.push(step);
  redoStack = [];
  recalc(book);
  doc.markDirty();
  render();
  renderBars();
}
function structural(fn) {
  const before = JSON.stringify({ book, cur });
  fn();
  undoStack.push({ snapshot: before, after: JSON.stringify({ book, cur }) });
  redoStack = [];
  recalc(book);
  doc.markDirty();
  full();
}
function applyStep(step, undo2) {
  if (step.snapshot) {
    const s = JSON.parse(undo2 ? step.snapshot : step.after);
    book = s.book;
    cur = Math.min(s.cur, book.sheets.length - 1);
  } else {
    cur = step.sheet;
    const sheet = book.sheets[step.sheet];
    for (const ch of undo2 ? [...step.changes].reverse() : step.changes) {
      const v = undo2 ? ch.before : ch.after;
      if (v) sheet.cells[ch.key] = clone(v);
      else delete sheet.cells[ch.key];
    }
    const a = parseAddr(step.changes[0].key);
    active = { r: a.r, c: a.c };
    anchor = { ...active };
  }
  recalc(book);
  doc.markDirty();
  scrollToActive();
  full();
}
function undo() {
  const s = undoStack.pop();
  if (!s) return;
  redoStack.push(s);
  applyStep(s, true);
}
function redo() {
  const s = redoStack.pop();
  if (!s) return;
  undoStack.push(s);
  applyStep(s, false);
}
var dragging = false;
grid.addEventListener("mousedown", (e) => {
  const rz = e.target.closest(".rz");
  if (rz) {
    e.preventDefault();
    return startResize(+rz.dataset.c, e.clientX);
  }
  const td2 = e.target.closest("td[data-r]");
  const th = e.target.closest("th");
  if (editing && editing.via === "cell" && e.target !== editor) commit(editor.value);
  if (td2) {
    e.preventDefault();
    grid.focus();
    select(+td2.dataset.r, +td2.dataset.c, e.shiftKey);
    dragging = true;
  } else if (th && th.dataset.c !== void 0) {
    e.preventDefault();
    grid.focus();
    anchor = { r: 0, c: e.shiftKey ? anchor.c : +th.dataset.c };
    active = { r: Math.max(usedSize(S()).rows - 1, 0), c: +th.dataset.c };
    render();
    renderBars();
  } else if (th && th.dataset.r !== void 0) {
    e.preventDefault();
    grid.focus();
    anchor = { r: e.shiftKey ? anchor.r : +th.dataset.r, c: 0 };
    active = { r: +th.dataset.r, c: Math.max(usedSize(S()).cols - 1, 0) };
    render();
    renderBars();
  } else if (th && th.classList.contains("corner")) {
    e.preventDefault();
    grid.focus();
    const u = usedSize(S());
    anchor = { r: 0, c: 0 };
    active = { r: Math.max(u.rows - 1, 0), c: Math.max(u.cols - 1, 0) };
    render();
    renderBars();
  }
});
grid.addEventListener("mouseover", (e) => {
  if (!dragging) return;
  const td2 = e.target.closest("td[data-r]");
  if (td2 && (+td2.dataset.r !== active.r || +td2.dataset.c !== active.c)) {
    active = { r: +td2.dataset.r, c: +td2.dataset.c };
    render();
    renderBars();
  }
});
document.addEventListener("mouseup", () => {
  dragging = false;
});
grid.addEventListener("dblclick", (e) => {
  const td2 = e.target.closest("td[data-r]");
  if (td2) startEdit(editText(S().cells[addr(+td2.dataset.c, +td2.dataset.r)]));
});
grid.addEventListener("scroll", schedule);
window.addEventListener("resize", () => {
  measure();
  schedule();
});
function startResize(c, x0) {
  const w0 = width(c);
  const before = JSON.stringify({ book, cur });
  const move = (e) => {
    S().cols[c] = Math.max(24, Math.min(800, Math.round(w0 + e.clientX - x0)));
    schedule();
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    undoStack.push({ snapshot: before, after: JSON.stringify({ book, cur }) });
    doc.markDirty();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}
grid.addEventListener("keydown", (e) => {
  if (editing) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const page = Math.max(1, Math.floor(grid.clientHeight / ROW_H) - 2);
  const k = e.key;
  const move = (dr, dc) => {
    e.preventDefault();
    select(active.r + dr, active.c + dc, e.shiftKey);
  };
  if (k === "ArrowDown") return move(ctrl ? usedSize(S()).rows - 1 - active.r : 1, 0);
  if (k === "ArrowUp") return move(ctrl ? -active.r : -1, 0);
  if (k === "ArrowRight") return move(0, ctrl ? usedSize(S()).cols - 1 - active.c : 1);
  if (k === "ArrowLeft") return move(0, ctrl ? -active.c : -1);
  if (k === "PageDown") return move(page, 0);
  if (k === "PageUp") return move(-page, 0);
  if (k === "Home") {
    e.preventDefault();
    return select(ctrl ? 0 : active.r, 0, e.shiftKey);
  }
  if (k === "End" && ctrl) {
    e.preventDefault();
    const u = usedSize(S());
    return select(Math.max(0, u.rows - 1), Math.max(0, u.cols - 1), e.shiftKey);
  }
  if (k === "Enter") {
    e.preventDefault();
    return select(active.r + (e.shiftKey ? -1 : 1), active.c);
  }
  if (k === "Tab") {
    e.preventDefault();
    return select(active.r, active.c + (e.shiftKey ? -1 : 1));
  }
  if (k === "F2") {
    e.preventDefault();
    return startEdit(editText(S().cells[addr(active.c, active.r)]));
  }
  if (k === "Delete" || k === "Backspace") {
    e.preventDefault();
    return clearSelection();
  }
  if (k === "Escape") {
    anchor = { ...active };
    render();
    renderBars();
    return;
  }
  if (ctrl && !e.altKey) {
    const l = k.toLowerCase();
    if (l === "z") {
      e.preventDefault();
      return e.shiftKey ? redo() : undo();
    }
    if (l === "y") {
      e.preventDefault();
      return redo();
    }
    if (l === "a") {
      e.preventDefault();
      const u = usedSize(S());
      anchor = { r: 0, c: 0 };
      active = { r: Math.max(0, u.rows - 1), c: Math.max(0, u.cols - 1) };
      render();
      renderBars();
      return;
    }
    if (l === "d") {
      e.preventDefault();
      return fill2("down");
    }
    if (l === "r") {
      e.preventDefault();
      return fill2("right");
    }
    return;
  }
  if (k.length === 1 && !e.altKey) {
    e.preventDefault();
    startEdit(k);
  }
});
editor.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    const { r, c } = editing;
    commit(editor.value);
    grid.focus();
    if (e.key === "Enter") select(r + (e.shiftKey ? -1 : 1), c);
    else select(r, c + (e.shiftKey ? -1 : 1));
  } else if (e.key === "Escape") {
    e.preventDefault();
    cancel();
  }
});
editor.addEventListener("input", () => {
  formula.value = editor.value;
});
formula.addEventListener("focus", () => {
  if (editing && editing.via === "cell") {
    const v = editor.value;
    editor.hidden = true;
    editing.via = "bar";
    formula.value = v;
    return;
  }
  if (!editing) editing = { r: active.r, c: active.c, via: "bar" };
});
formula.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    const { r, c } = editing || active;
    if (!editing) editing = { r, c, via: "bar" };
    commit(formula.value);
    grid.focus();
    if (e.key === "Enter") select(r + 1, c);
    else select(r, c + 1);
  } else if (e.key === "Escape") {
    e.preventDefault();
    cancel();
  }
});
formula.addEventListener("blur", () => {
  if (editing && editing.via === "bar") {
    const t = formula.value;
    commit(t);
  }
});
nameBox.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const [a, b] = nameBox.value.trim().split(":").map(parseAddr);
  if (!a) {
    doc.status(`400 Bad Request: "${nameBox.value}" isn't a cell, like B12`);
    return renderBars();
  }
  grid.focus();
  select(a.r, a.c);
  if (b) {
    anchor = { r: a.r, c: a.c };
    active = { r: b.r, c: b.c };
    render();
    renderBars();
  }
});
function clearSelection() {
  const { r1, r2, c1, c2 } = rect();
  const changes = [];
  for (const key of Object.keys(S().cells)) {
    const a = parseAddr(key);
    if (a.r >= r1 && a.r <= r2 && a.c >= c1 && a.c <= c2) changes.push({ r: a.r, c: a.c, text: "" });
  }
  setCells(changes);
}
function fill2(dir) {
  const { r1, r2, c1, c2 } = rect();
  const changes = [];
  if (dir === "down") {
    for (let c = c1; c <= c2; c++) for (let r = r1 + 1; r <= r2; r++) changes.push({ r, c, cell: movedCell(S().cells[addr(c, r1)], r - r1, 0) });
  } else {
    for (let r = r1; r <= r2; r++) for (let c = c1 + 1; c <= c2; c++) changes.push({ r, c, cell: movedCell(S().cells[addr(c1, r)], 0, c - c1) });
  }
  setCells(changes);
}
function setFormat(z) {
  const { r1, r2, c1, c2 } = rect();
  if ((r2 - r1 + 1) * (c2 - c1 + 1) > 2e4) {
    doc.status("413 Payload Too Large: format at most 20,000 cells at a time.");
    return;
  }
  const changes = [];
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
    const cell = clone(S().cells[addr(c, r)]) || { v: null };
    if (z) cell.z = z;
    else delete cell.z;
    if (cell.v === null && !cell.f && !cell.z) changes.push({ r, c, cell: null });
    else changes.push({ r, c, cell });
  }
  setCells(changes);
}
$("nf").onchange = (e) => {
  setFormat(e.target.value);
  grid.focus();
};
function decimals(more) {
  const cell = S().cells[addr(active.c, active.r)];
  let z = cell && cell.z ? cell.z : "";
  if (!z || z === "General") z = more ? "0.0" : "0";
  else if (/\.0+/.test(z)) z = more ? z.replace(/\.(0+)/, ".$10") : z.replace(/\.(0+)/, (m, d) => d.length > 1 ? "." + d.slice(1) : "");
  else if (more && /0/.test(z)) z = z.replace(/0(?!.*0)/, "0.0");
  setFormat(z);
  grid.focus();
}
$("decMore").onclick = () => decimals(true);
$("decLess").onclick = () => decimals(false);
$("sum").onclick = () => {
  const { r1, r2, c1, c2 } = rect();
  const sheet = S();
  const isNum2 = (r, c) => {
    const x = sheet.cells[addr(c, r)];
    return x && typeof x.v === "number";
  };
  if (r2 > r1 && c1 === c2) {
    setCells([{ r: r2 + 1, c: c1, text: `=SUM(${addr(c1, r1)}:${addr(c1, r2)})` }]);
    return select(r2 + 1, c1);
  }
  let top = active.r;
  while (top > 0 && isNum2(top - 1, active.c)) top--;
  if (top < active.r) {
    setCells([{ r: active.r, c: active.c, text: `=SUM(${addr(active.c, top)}:${addr(active.c, active.r - 1)})` }]);
    return grid.focus();
  }
  let left = active.c;
  while (left > 0 && isNum2(active.r, left - 1)) left--;
  if (left < active.c) {
    setCells([{ r: active.r, c: active.c, text: `=SUM(${addr(left, active.r)}:${addr(active.c - 1, active.r)})` }]);
    return grid.focus();
  }
  startEdit("=SUM(");
};
$("insRow").onclick = () => {
  const { r1, r2 } = rect();
  structural(() => insertOrDelete(book, cur, "row", r1, r2 - r1 + 1));
  grid.focus();
};
$("delRow").onclick = () => {
  const { r1, r2 } = rect();
  structural(() => insertOrDelete(book, cur, "row", r1, -(r2 - r1 + 1)));
  anchor = { ...active };
  grid.focus();
};
$("insCol").onclick = () => {
  const { c1, c2 } = rect();
  structural(() => insertOrDelete(book, cur, "col", c1, c2 - c1 + 1));
  grid.focus();
};
$("delCol").onclick = () => {
  const { c1, c2 } = rect();
  structural(() => insertOrDelete(book, cur, "col", c1, -(c2 - c1 + 1)));
  anchor = { ...active };
  grid.focus();
};
function sort(desc) {
  let { r1, r2, c1, c2 } = rect();
  const sheet = S();
  const u = usedSize(sheet);
  if (r1 === r2) {
    r1 = 0;
    r2 = u.rows - 1;
    c1 = 0;
    c2 = u.cols - 1;
    const header = Array.from({ length: c2 + 1 }, (_, c) => sheet.cells[addr(c, 0)]).filter(Boolean);
    if (header.length && header.every((x) => typeof x.v === "string")) r1 = 1;
  }
  if (r2 <= r1) return;
  const key = active.c;
  structural(() => {
    const rows = [];
    for (let r = r1; r <= r2; r++) rows.push({ r, cells: Array.from({ length: c2 - c1 + 1 }, (_, i) => sheet.cells[addr(c1 + i, r)] || null) });
    const val = (row) => row.cells[key - c1]?.v ?? null;
    const rank = (v) => v === null ? 3 : typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2;
    rows.sort((a, b) => {
      const x = val(a), y = val(b);
      if (rank(x) !== rank(y)) return rank(x) - rank(y);
      const d = typeof x === "string" ? x.localeCompare(y, void 0, { numeric: true, sensitivity: "base" }) : x < y ? -1 : x > y ? 1 : 0;
      return desc ? -d : d;
    });
    rows.forEach((row, i) => {
      const r = r1 + i;
      row.cells.forEach((cell, j) => {
        const k = addr(c1 + j, r);
        if (cell) sheet.cells[k] = movedCell(cell, r - row.r, 0);
        else delete sheet.cells[k];
      });
    });
  });
  grid.focus();
}
$("sortAsc").onclick = () => sort(false);
$("sortDesc").onclick = () => sort(true);
$("undo").onclick = () => {
  undo();
  grid.focus();
};
$("redo").onclick = () => {
  redo();
  grid.focus();
};
var clip = null;
function selectionTsv() {
  const { r1, r2, c1, c2 } = rect();
  const cells = [], lines = [];
  for (let r = r1; r <= r2; r++) {
    const row = [], line = [];
    for (let c = c1; c <= c2; c++) {
      const cell = S().cells[addr(c, r)];
      row.push(clone(cell));
      const t = display(cell);
      line.push(/[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
    }
    cells.push(row);
    lines.push(line.join("	"));
  }
  return { tsv: lines.join("\n"), cells, r: r1, c: c1 };
}
document.addEventListener("copy", (e) => {
  if (editing || document.activeElement !== grid) return;
  e.preventDefault();
  clip = selectionTsv();
  e.clipboardData.setData("text/plain", clip.tsv);
  doc.status(`Copied ${nameBox.value}.`);
});
document.addEventListener("cut", (e) => {
  if (editing || document.activeElement !== grid) return;
  e.preventDefault();
  clip = selectionTsv();
  e.clipboardData.setData("text/plain", clip.tsv);
  clearSelection();
});
document.addEventListener("paste", (e) => {
  if (editing || document.activeElement !== grid) return;
  e.preventDefault();
  const text = e.clipboardData.getData("text/plain");
  const changes = [];
  if (clip && text === clip.tsv) {
    clip.cells.forEach((row, i) => row.forEach((cell, j) => changes.push({ r: active.r + i, c: active.c + j, cell: movedCell(cell, active.r - clip.r, active.c - clip.c) })));
  } else {
    parseDelimited(text.replace(/\r?\n$/, ""), "	").forEach((row, i) => row.forEach((t, j) => changes.push({ r: active.r + i, c: active.c + j, text: t })));
  }
  setCells(changes);
});
$("tabs").addEventListener("click", async (e) => {
  const tab = e.target.closest(".tab");
  if (tab) {
    if (editing) commit(editor.value);
    cur = +tab.dataset.i;
    active = { r: 0, c: 0 };
    anchor = { r: 0, c: 0 };
    grid.scrollTop = 0;
    grid.scrollLeft = 0;
    full();
    grid.focus();
    return;
  }
  if (e.target.id === "addSheet") {
    let n = book.sheets.length + 1;
    while (book.sheets.some((s) => s.name.toLowerCase() === `sheet${n}`)) n++;
    structural(() => {
      book.sheets.push({ name: `Sheet${n}`, cells: {}, cols: {} });
      cur = book.sheets.length - 1;
    });
    return;
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "rename") rename();
  if (act === "delete") {
    if (book.sheets.length === 1) {
      doc.status("409 Conflict: a workbook needs at least one sheet.");
      return;
    }
    if (!confirm(`Delete the sheet "${S().name}"? Formulas that use it will show #REF!.`)) return;
    structural(() => {
      book.sheets.splice(cur, 1);
      cur = Math.max(0, cur - 1);
    });
  }
});
$("tabs").addEventListener("dblclick", (e) => {
  if (e.target.closest(".tab")) rename();
});
async function rename() {
  const name = (await sdk_default.ask("Sheet name:", S().name) || "").trim().replace(/[\\/?*[\]:]/g, "").slice(0, 31);
  if (!name || name === S().name) return;
  if (book.sheets.some((s, i) => i !== cur && s.name.toLowerCase() === name.toLowerCase())) {
    doc.status(`409 Conflict: there's already a sheet called ${name}.`);
    return;
  }
  structural(() => renameSheet(book, cur, name));
}
function setBook(b) {
  book = b;
  cur = 0;
  active = { r: 0, c: 0 };
  anchor = { r: 0, c: 0 };
  undoStack = [];
  redoStack = [];
  grid.scrollTop = 0;
  grid.scrollLeft = 0;
  full();
}
async function load(p) {
  p = norm(p);
  const ext = extOf2(p);
  doc.status(`Opening ${p}\u2026`);
  try {
    const st = await fs.stat(p);
    let b;
    if (!st || !st.size) b = newBook();
    else if (ext === "csv" || ext === "tsv" || ext === "txt") b = fromDelimited(await fs.read(p), { sep: ext === "tsv" ? "	" : void 0, name: stem(p).slice(0, 31) || "Sheet1" });
    else {
      const XLSX = await lib("XLSX");
      const wb = XLSX.read(await readBase64(p), { type: "base64", cellFormula: true, cellNF: true, cellStyles: true, cellDates: false });
      b = fromSheetJS(wb, XLSX, { ods: ext === "ods" });
    }
    setBook(b);
    doc.saw(p, st);
    doc.setPath(WRITES.includes(ext) ? p : "");
    doc.markClean();
    saveSuggestion = WRITES.includes(ext) ? "" : dirName(p) + "/" + stem(p) + ".xlsx";
    doc.status(!st ? `${p} doesn't exist yet. Saving will PUT it into existence.` : WRITES.includes(ext) ? `Opened ${p}: ${book.sheets.length} sheet${book.sheets.length > 1 ? "s" : ""}.` : `Opened ${p}. Sheets reads .${ext} but doesn't write it: Save makes an .xlsx.`);
  } catch (e) {
    fail2(doc, e, `Couldn't open ${baseName(p)}`);
  }
  grid.focus();
}
async function writeTo(p) {
  if (editing) commit(editing.via === "bar" ? formula.value : editor.value);
  const ext = extOf2(p);
  if (!await doc.mayReplace(p)) return;
  doc.status(`Saving ${p}\u2026`);
  const edits = doc.edits;
  if (ext === "csv" || ext === "tsv") {
    await fs.write(p, toDelimited(S(), ext === "tsv" ? "	" : ","));
  } else {
    const XLSX = await lib("XLSX");
    const b64 = XLSX.write(toSheetJS(book, XLSX, { ods: ext === "ods" }), { type: "base64", bookType: ext, compression: true });
    await writeBase64(p, b64, MIME[ext]);
  }
  await doc.saw(p);
  doc.setPath(p);
  doc.markClean(edits);
  doc.status(`Saved ${p}${(ext === "csv" || ext === "tsv") && book.sheets.length > 1 ? ` (only "${S().name}": .${ext} holds one sheet)` : ""}.`);
}
async function save() {
  if (!doc.path || !WRITES.includes(extOf2(doc.path))) return saveAs();
  try {
    await writeTo(doc.path);
  } catch (e) {
    fail2(doc, e, "Save failed");
  }
}
async function saveAs() {
  const name = doc.path ? baseName(doc.path) : saveSuggestion ? baseName(saveSuggestion) : "Untitled.xlsx";
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : "/home/user/Documents";
  const r = await fileDialog({ mode: "save", title: "Save spreadsheet as", dir, name, formats: FORMATS });
  if (!r) return;
  try {
    await writeTo(r.path);
  } catch (e) {
    fail2(doc, e, "Save failed");
  }
}
async function openDialog() {
  if (!okToDiscard(doc)) return;
  const p = await fileDialog({ title: "Open a spreadsheet", dir: doc.path ? dirName(doc.path) : "/home/user/Documents", exts: OPENS, accept: ".xlsx,.xls,.xlsm,.ods,.csv,.tsv" });
  if (p) await load(p);
}
function print() {
  const sheet = S();
  const u = usedSize(sheet);
  let html = `<h1>${esc2(doc.path ? baseName(doc.path) : "Untitled")} \u2014 ${esc2(sheet.name)}</h1><table>`;
  for (let r = 0; r < u.rows; r++) {
    html += "<tr>";
    for (let c = 0; c < u.cols; c++) {
      const cell = sheet.cells[addr(c, r)];
      html += `<td${cell && typeof cell.v === "number" ? ' class="n"' : ""}>${cell ? esc2(display(cell)) : ""}</td>`;
    }
    html += "</tr>";
  }
  $("printArea").innerHTML = html + "</table>";
  printWindow();
}
$("new").onclick = () => {
  if (!okToDiscard(doc)) return;
  setBook(newBook());
  doc.setPath("");
  saveSuggestion = "";
  doc.markClean();
  doc.status("New spreadsheet.");
  grid.focus();
};
$("open").onclick = openDialog;
$("save").onclick = save;
$("saveas").onclick = saveAs;
$("print").onclick = print;
$("download").onclick = async () => {
  try {
    const XLSX = await lib("XLSX");
    const name = (doc.path ? stem(doc.path) : "Untitled") + ".xlsx";
    const b64 = XLSX.write(toSheetJS(book, XLSX), { type: "base64", bookType: "xlsx", compression: true });
    sdk_default.download(await base64ToBlob(b64, MIME.xlsx), name);
    doc.status(`Downloaded ${name}.`);
  } catch (e) {
    fail2(doc, e, "Download failed");
  }
};
measure();
if (sdk_default.args.path) {
  full();
  load(sdk_default.args.path);
} else {
  full();
  doc.setPath("");
  doc.markClean();
  grid.focus();
}

})().catch(error => console.error('WOrS application failed', error));
