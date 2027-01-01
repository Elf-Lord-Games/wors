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
async function writeHard(path2, blob) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.write(path2, blob, { parents: true });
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
  const rels2 = new Set(files2.map((f) => f.name.replace(/^\/*[^/]+\//, "")));
  const built = top && !pkg.wors && !rels2.has("index.html") && APP_DIRS.slice(1).some((d) => d !== "public/" && rels2.has(`${d}index.html`));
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
  const out = html.replace(/\b((?:src|href|content)=["'])(\/(?!\/)[^"'?#]*)/gi, (m, attr2, ref) => ours.has(ref) ? `${attr2}.${ref}` : m);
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
  const path2 = await appFor(pkg.name) || `/apps/${slugOf(appName)}.wapp`;
  const other = await fs.readJson(path2).catch(() => null);
  if (other && !other.npm) throw fail(409, `${path2} already exists and wasn't installed by npm. Uninstall ${other.name} first.`);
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
  await fs.write(path2, JSON.stringify(wapp, null, 2));
  return path2;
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
async function req(method, path2, { body, headers = {} } = {}) {
  const h = { ...headers };
  let b = body;
  if (b !== void 0 && b !== null && typeof b === "object" && !(b instanceof Blob) && !(b instanceof ArrayBuffer) && !ArrayBuffer.isView(b) && !(b instanceof FormData)) {
    b = JSON.stringify(b);
    h["Content-Type"] = h["Content-Type"] || "application/json";
  }
  if (sudoNext) h["X-WOrS-Sudo"] = "please";
  const url2 = /^[a-z]+:/i.test(path2) ? path2 : prefix + path2.replace(/^\//, "");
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
var shellPath = (path2) => path2.replace(/([\s\\'"|<>;&])/g, "\\$1");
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
    const show2 = async (d) => {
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
        const path2 = (dir === "/" ? "" : dir) + "/" + e.name;
        if (e.type === "dir") b.addEventListener("click", () => show2(path2));
        else {
          b.addEventListener("click", () => {
            for (const x of list.querySelectorAll("[aria-pressed]")) x.removeAttribute("aria-pressed");
            b.setAttribute("aria-pressed", "true");
            chosen = path2;
            if (input) input.value = e.name;
            refresh();
          });
          b.addEventListener("dblclick", () => {
            chosen = path2;
            dialog.close("ok");
          });
        }
        const li = document.createElement("li");
        li.append(b);
        return li;
      }));
      refresh();
    };
    dialog.querySelector(".wors-pick-up").addEventListener("click", () => dir !== "/" && show2(dir.slice(0, dir.lastIndexOf("/")) || "/"));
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
    show2(dir);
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
async function readBase64(path2) {
  return blobToBase64(await fs.readBlob(path2));
}
async function base64ToBlob(b64, mime = "application/octet-stream") {
  return (await fetch(`data:${mime};base64,${b64}`)).blob();
}
async function writeBase64(path2, b64, mime) {
  return fs.write(path2, await base64ToBlob(b64, mime));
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
    let cwd = norm(dir), selected2 = null, done = false;
    const want = () => mode === "save" ? [fmtSel ? fmtSel.value : formats[0]?.ext].filter(Boolean) : exts;
    const finish = (value) => {
      if (done) return;
      done = true;
      d.close();
      d.remove();
      resolve(value);
    };
    async function show2(path2) {
      path2 = norm(path2);
      let entries;
      try {
        entries = await fs.list(path2);
      } catch (e) {
        if (e.status === 404 && path2 !== "/home/user") return show2("/home/user");
        msg.textContent = `${e.status || ""} ${e.message}`;
        return;
      }
      cwd = path2;
      pathIn.value = path2;
      selected2 = null;
      const shown = entries.filter((e) => !e.name.startsWith(".") && (e.type === "dir" || !want().length || want().includes(extOf2(e.name)) || mode === "open" && !exts.length));
      list.innerHTML = shown.length ? shown.map((e) => `<li role="option" tabindex="-1" data-name="${esc2(e.name)}" data-type="${e.type}"><span class="od-ico">${e.type === "dir" ? ICON.dir : ICON[extOf2(e.name)] || "\u{1F4C4}"}</span>${esc2(e.name)}</li>`).join("") : `<li class="od-empty">${mode === "open" ? "No matching files here." : "Empty folder."}</li>`;
      msg.textContent = mode === "open" && exts.length ? `Showing ${exts.map((x) => "." + x).join(" ")}` : "";
    }
    function pick2(li) {
      for (const x of list.querySelectorAll("li.sel")) x.classList.remove("sel");
      li.classList.add("sel");
      selected2 = { name: li.dataset.name, type: li.dataset.type };
      if (mode === "save" && selected2.type === "file") nameIn.value = selected2.name.replace(/\.[^.]+$/, "");
    }
    async function ok() {
      if (mode === "open") {
        if (!selected2) {
          msg.textContent = "Pick a file first.";
          return;
        }
        if (selected2.type === "dir") return show2(cwd + "/" + selected2.name);
        return finish(norm(cwd + "/" + selected2.name));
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
      if (li.dataset.type === "dir") show2(cwd + "/" + li.dataset.name);
      else ok();
    });
    q(".od-places").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-place]");
      if (b) show2(b.dataset.place);
    });
    q(".od-up").onclick = () => show2(cwd.replace(/\/[^/]*$/, "") || "/");
    pathIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        show2(pathIn.value);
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
      fmtSel.onchange = () => show2(cwd);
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
        await show2(cwd);
      } catch (err) {
        msg.textContent = `${err.status || ""} ${err.message}`;
      }
    };
    d.showModal();
    show2(cwd).then(() => (nameIn || list).focus());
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

// apps/office/markup.js
var VOID = /* @__PURE__ */ new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
var RAW = /* @__PURE__ */ new Set(["script", "style", "textarea", "title", "template", "noscript"]);
var CLOSES_P = /* @__PURE__ */ new Set(["address", "article", "aside", "blockquote", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);
var ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\xA0",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  copy: "\xA9",
  reg: "\xAE",
  trade: "\u2122",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  bull: "\u2022",
  middot: "\xB7",
  euro: "\u20AC",
  pound: "\xA3",
  yen: "\xA5",
  cent: "\xA2",
  deg: "\xB0",
  times: "\xD7",
  divide: "\xF7",
  laquo: "\xAB",
  raquo: "\xBB",
  shy: "\xAD",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009"
};
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);?/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 1114112 ? String.fromCodePoint(n) : m;
    }
    const v = ENTITIES[e.toLowerCase()] ?? ENTITIES[e];
    return v !== void 0 && (m.endsWith(";") || /^(amp|lt|gt|quot|nbsp)$/i.test(e)) ? v : m;
  });
}
var escapeText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
var escapeAttr = (s) => escapeText(s).replace(/"/g, "&quot;");
var lastIndex = (list, f) => {
  for (let i = list.length - 1; i >= 0; i--) if (f(list[i])) return i;
  return -1;
};
var ATTR_RE = /([^\s=/>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
function parseAttrs(src, xml) {
  const attrs = {};
  for (const m of src.matchAll(ATTR_RE)) {
    const name = xml ? m[1] : m[1].toLowerCase();
    attrs[name] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
  }
  return attrs;
}
function parseMarkup(src, { xml = false } = {}) {
  const root = { tag: "#root", attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const s = String(src);
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/\s*([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  let last = 0, m;
  const text = (t) => {
    if (!t) return;
    const node = top();
    const prev = node.children[node.children.length - 1];
    const v = decodeEntities(t);
    if (prev && prev.text !== void 0) prev.text += v;
    else node.children.push({ text: v });
  };
  const close = (tag) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i].tag === tag) {
        stack.length = i;
        return true;
      }
    }
    return false;
  };
  while (m = re.exec(s)) {
    text(s.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== void 0) {
      const node = top();
      node.children.push({ text: m[1] });
      continue;
    }
    if (m[2]) {
      close(xml ? m[2] : m[2].toLowerCase());
      continue;
    }
    if (!m[3]) continue;
    const tag = xml ? m[3] : m[3].toLowerCase();
    const el = { tag, attrs: parseAttrs(m[4] || "", xml), children: [] };
    if (!xml) {
      if (CLOSES_P.has(tag) && stack.some((n) => n.tag === "p")) close("p");
      if (tag === "li") {
        const i = lastIndex(stack, (n) => n.tag === "li" || n.tag === "ul" || n.tag === "ol");
        if (i > 0 && stack[i].tag === "li") stack.length = i;
      }
      if (tag === "tr") {
        const i = lastIndex(stack, (n) => n.tag === "tr" || n.tag === "table");
        if (i > 0 && stack[i].tag === "tr") stack.length = i;
      }
      if (tag === "td" || tag === "th") {
        const i = lastIndex(stack, (n) => n.tag === "td" || n.tag === "th" || n.tag === "tr");
        if (i > 0 && stack[i].tag !== "tr") stack.length = i;
      }
      if (RAW.has(tag)) {
        const end = s.toLowerCase().indexOf(`</${tag}`, last);
        const body = s.slice(last, end < 0 ? s.length : end);
        if (tag === "textarea" || tag === "title") el.children.push({ text: decodeEntities(body) });
        top().children.push(el);
        last = end < 0 ? s.length : s.indexOf(">", end) + 1;
        re.lastIndex = last;
        continue;
      }
    }
    top().children.push(el);
    if (!m[5] && !(!xml && VOID.has(tag))) stack.push(el);
  }
  text(s.slice(last));
  return root;
}
function findAll(node, tag, out = []) {
  for (const c of node.children || []) {
    if (c.tag === tag) out.push(c);
    if (c.children) findAll(c, tag, out);
  }
  return out;
}
var textOf = (node) => node.text !== void 0 ? node.text : (node.children || []).map(textOf).join("");
var SAFE_TAGS = /* @__PURE__ */ new Set([
  "p",
  "div",
  "span",
  "br",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "del",
  "ins",
  "sub",
  "sup",
  "code",
  "pre",
  "kbd",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "hr",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "colgroup",
  "col",
  "font",
  "mark",
  "small",
  "big",
  "figure",
  "figcaption",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "center"
]);
var DROP_WITH_CONTENT = /* @__PURE__ */ new Set(["script", "style", "iframe", "object", "embed", "template", "noscript", "title", "head", "svg", "math", "form", "button", "select", "textarea", "input"]);
var SAFE_STYLE = /* @__PURE__ */ new Set(["color", "background-color", "text-align", "font-weight", "font-style", "text-decoration", "text-decoration-line", "font-size", "font-family", "width", "height", "margin-left", "padding-left", "vertical-align", "border", "border-collapse"]);
var safeUrl = (u, img) => {
  const v = String(u).trim();
  if (img) return /^(data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,|https?:|blob:)/i.test(v) || !/^[a-z][a-z0-9+.-]*:/i.test(v);
  return /^(https?:|mailto:|tel:|#)/i.test(v) || !/^[a-z][a-z0-9+.-]*:/i.test(v);
};
function safeStyle(style) {
  return String(style || "").split(";").map((d) => d.trim()).filter(Boolean).filter((d) => {
    const [k, ...v] = d.split(":");
    const val = v.join(":");
    return SAFE_STYLE.has(k.trim().toLowerCase()) && !/url\(|expression|javascript:/i.test(val);
  }).join("; ");
}
function toSafeHtml(node) {
  if (node.text !== void 0) return escapeText(node.text);
  if (DROP_WITH_CONTENT.has(node.tag)) return "";
  const inner = (node.children || []).map(toSafeHtml).join("");
  if (node.tag === "#root" || !SAFE_TAGS.has(node.tag)) return inner;
  const a = node.attrs || {};
  const out = [];
  for (const [k, v] of Object.entries(a)) {
    if (k === "href" && safeUrl(v, false)) out.push(`href="${escapeAttr(v)}"`);
    else if (k === "src" && node.tag === "img" && safeUrl(v, true)) out.push(`src="${escapeAttr(v)}"`);
    else if (["alt", "title", "colspan", "rowspan", "width", "height", "align", "start", "type", "color", "face", "size"].includes(k)) out.push(`${k}="${escapeAttr(v)}"`);
    else if (k === "style") {
      const st = safeStyle(v);
      if (st) out.push(`style="${escapeAttr(st)}"`);
    }
  }
  const open2 = `<${node.tag}${out.length ? " " + out.join(" ") : ""}>`;
  return VOID.has(node.tag) ? open2 : `${open2}${inner}</${node.tag}>`;
}
var sanitizeHtml = (html) => toSafeHtml(parseMarkup(html));

// apps/writer/convert.js
var HEADINGS = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
var BLOCK_TAGS = /* @__PURE__ */ new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "li", "table", "hr", "section", "article", "header", "footer", "main", "figure", "figcaption", "center", "address"]);
function styleMap(style) {
  const out = {};
  for (const d of String(style || "").split(";")) {
    const i = d.indexOf(":");
    if (i > 0) out[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
  }
  return out;
}
function hexColor(c) {
  if (!c) return void 0;
  const s = String(c).trim().toLowerCase();
  let m;
  if (m = /^#([0-9a-f]{6})$/.exec(s)) return m[1].toUpperCase();
  if (m = /^#([0-9a-f]{3})$/.exec(s)) return m[1].split("").map((x) => x + x).join("").toUpperCase();
  if (m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s)) return [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, "0")).join("").toUpperCase();
  const named = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", gray: "808080", grey: "808080", orange: "FFA500", purple: "800080", yellow: "FFFF00", navy: "000080", teal: "008080", maroon: "800000" };
  return named[s];
}
function points(size) {
  const s = String(size || "").trim();
  let m;
  if (m = /^([\d.]+)pt$/.exec(s)) return +m[1];
  if (m = /^([\d.]+)px$/.exec(s)) return Math.round(+m[1] * 0.75 * 2) / 2;
  if (m = /^([\d.]+)(em|rem)$/.exec(s)) return Math.round(+m[1] * 12 * 2) / 2;
  const named = { "xx-small": 7, "x-small": 7.5, small: 10, medium: 12, large: 13.5, "x-large": 18, "xx-large": 24, "xxx-large": 36 };
  return named[s];
}
var FONT_SIZES = [0, 7.5, 10, 12, 13.5, 18, 24, 36];
function alignOf(el) {
  const st = styleMap(el.attrs.style);
  const a = (st["text-align"] || el.attrs.align || "").toLowerCase();
  if (el.tag === "center") return "center";
  return ["left", "center", "right", "justify"].includes(a) ? a : a === "start" ? "left" : a === "end" ? "right" : void 0;
}
function htmlToBlocks(html) {
  const root = parseMarkup(html);
  const blocks = [];
  let listCounter = 0;
  walkBlocks(root.children, blocks, { style: "p", inline: {}, list: null, level: 0 });
  return blocks.filter((b) => b.type !== "p" || b.runs.length || b.keep);
  function newBlock(out, ctx, el) {
    const b = ctx.list ? { type: "li", list: ctx.list.type, listId: ctx.list.id, level: ctx.level, runs: [] } : { type: "p", style: ctx.style, runs: [] };
    const align2 = el ? alignOf(el) : ctx.align;
    if (align2) b.align = align2;
    out.push(b);
    return b;
  }
  function walkBlocks(nodes, out, ctx) {
    let current = null;
    const inlineTarget = () => current || (current = newBlock(out, ctx));
    for (const n of nodes) {
      if (n.text !== void 0) {
        if (!current && !n.text.trim()) continue;
        addInline(n, inlineTarget().runs, ctx.inline, ctx);
        continue;
      }
      const tag = n.tag;
      if (!BLOCK_TAGS.has(tag)) {
        if (tag === "br" && !current) {
          const b = newBlock(out, ctx);
          b.keep = true;
          continue;
        }
        addInline(n, inlineTarget().runs, ctx.inline, ctx);
        continue;
      }
      current = null;
      if (tag === "hr") {
        out.push({ type: "hr" });
        continue;
      }
      if (tag === "table") {
        out.push(tableBlock(n, ctx));
        continue;
      }
      if (tag === "ul" || tag === "ol") {
        const list = { type: tag, id: ++listCounter };
        walkBlocks(n.children, out, { ...ctx, list, level: ctx.list ? ctx.level + 1 : 0, align: void 0 });
        continue;
      }
      if (tag === "li") {
        const lctx = ctx.list ? ctx : { ...ctx, list: { type: "ul", id: ++listCounter }, level: 0 };
        const b = newBlock(out, lctx, n);
        const nested = [];
        for (const c of n.children) {
          if (c.tag === "ul" || c.tag === "ol") nested.push(c);
          else if (c.tag && BLOCK_TAGS.has(c.tag) && c.tag !== "li") {
            if (b.runs.length) b.runs.push({ br: true });
            for (const cc of c.children) addInline(cc, b.runs, inlineFrom(c, lctx.inline), lctx);
          } else addInline(c, b.runs, lctx.inline, lctx);
        }
        trimRuns(b.runs);
        for (const c of nested) walkBlocks([c], out, lctx);
        continue;
      }
      if (HEADINGS[tag]) {
        blockFrom(n, { ...ctx, style: tag });
        continue;
      }
      if (tag === "blockquote") {
        walkContainer(n, { ...ctx, style: "quote" });
        continue;
      }
      if (tag === "pre") {
        const b = newBlock(out, { ...ctx, style: "pre" }, n);
        const text = textOf(n).replace(/\n$/, "");
        text.split("\n").forEach((line, i) => {
          if (i) b.runs.push({ br: true });
          if (line) b.runs.push({ text: line, code: true });
        });
        b.keep = true;
        continue;
      }
      walkContainer(n, ctx);
    }
    if (current) trimRuns(current.runs);
    function blockFrom(el, c) {
      const b = newBlock(out, c, el);
      const inline = inlineFrom(el, c.inline);
      for (const child2 of el.children) {
        if (child2.tag && BLOCK_TAGS.has(child2.tag)) {
          trimRuns(b.runs);
          walkBlocks([child2], out, c);
        } else addInline(child2, b.runs, inline, c);
      }
      trimRuns(b.runs);
      if (!b.runs.length) b.keep = true;
    }
    function walkContainer(el, c) {
      const hasBlocks = el.children.some((x) => x.tag && BLOCK_TAGS.has(x.tag));
      if (!hasBlocks) return blockFrom(el, c);
      walkBlocks(el.children, out, { ...c, align: alignOf(el) || c.align, inline: inlineFrom(el, c.inline) });
    }
  }
  function tableBlock(el, ctx) {
    const rows = [];
    for (const tr of findAll(el, "tr")) {
      const row = [];
      for (const cell of tr.children.filter((c) => c.tag === "td" || c.tag === "th")) {
        const blocks2 = [];
        walkBlocks(cell.children, blocks2, { style: "p", inline: cell.tag === "th" ? { b: true } : {}, list: null, level: 0 });
        row.push({ blocks: blocks2.filter((b) => b.type !== "p" || b.runs.length), colspan: +cell.attrs.colspan || 1, header: cell.tag === "th" });
      }
      if (row.length) rows.push(row);
    }
    return { type: "table", rows };
  }
  function inlineFrom(el, base2) {
    const f = { ...base2 };
    const st = styleMap(el.attrs.style);
    switch (el.tag) {
      case "b":
      case "strong":
        f.b = true;
        break;
      case "i":
      case "em":
      case "cite":
      case "dfn":
        f.i = true;
        break;
      case "u":
      case "ins":
        f.u = true;
        break;
      case "s":
      case "strike":
      case "del":
        f.s = true;
        break;
      case "sup":
        f.sup = true;
        break;
      case "sub":
        f.sub = true;
        break;
      case "code":
      case "kbd":
      case "samp":
      case "tt":
        f.code = true;
        break;
      case "a":
        if (el.attrs.href) f.href = el.attrs.href;
        break;
      case "font":
        if (el.attrs.color) f.color = hexColor(el.attrs.color) || f.color;
        if (el.attrs.face) f.font = el.attrs.face.split(",")[0].replace(/["']/g, "").trim();
        if (el.attrs.size) f.size = FONT_SIZES[Math.min(7, Math.max(1, +el.attrs.size || 3))];
        break;
      case "mark":
        f.highlight = true;
        break;
    }
    if (/^(bold|bolder|[6-9]00)$/.test(st["font-weight"] || "")) f.b = true;
    if (/^(normal|[1-4]00)$/.test(st["font-weight"] || "")) f.b = false;
    if (st["font-style"] === "italic") f.i = true;
    const deco = st["text-decoration"] || st["text-decoration-line"] || "";
    if (/underline/.test(deco)) f.u = true;
    if (/line-through/.test(deco)) f.s = true;
    if (st.color) f.color = hexColor(st.color) || f.color;
    if (st["font-size"]) f.size = points(st["font-size"]) || f.size;
    if (st["font-family"]) f.font = st["font-family"].split(",")[0].replace(/["']/g, "").trim();
    return f;
  }
  function addInline(n, runs, fmt, ctx) {
    if (n.text !== void 0) {
      const text = n.text.replace(/[\t\r\n ]+/g, " ");
      if (!text) return;
      const prev = runs[runs.length - 1];
      if (!prev || prev.br || prev.image) {
        if (text === " ") return;
      }
      const run2 = { text, ...clean(fmt) };
      if (prev && prev.text !== void 0 && sameFormat(prev, run2)) prev.text += text;
      else runs.push(run2);
      return;
    }
    if (n.tag === "br") {
      runs.push({ br: true });
      return;
    }
    if (n.tag === "img") {
      const w = parseInt(n.attrs.width, 10) || parseInt(styleMap(n.attrs.style).width, 10) || void 0;
      const h = parseInt(n.attrs.height, 10) || parseInt(styleMap(n.attrs.style).height, 10) || void 0;
      if (n.attrs.src) runs.push({ image: { src: n.attrs.src, width: w, height: h, alt: n.attrs.alt || "" } });
      return;
    }
    if (["script", "style", "head", "title"].includes(n.tag)) return;
    const f = inlineFrom(n, fmt);
    for (const c of n.children || []) {
      if (c.tag && BLOCK_TAGS.has(c.tag)) {
        runs.push({ br: true });
        for (const cc of c.children) addInline(cc, runs, inlineFrom(c, f), ctx);
      } else addInline(c, runs, f, ctx);
    }
  }
}
var FORMAT_KEYS = ["b", "i", "u", "s", "sup", "sub", "code", "color", "font", "size", "href", "highlight"];
function clean(f) {
  const o = {};
  for (const k of FORMAT_KEYS) if (f[k]) o[k] = f[k];
  return o;
}
function sameFormat(a, b) {
  return FORMAT_KEYS.every((k) => (a[k] || void 0) === (b[k] || void 0));
}
function trimRuns(runs) {
  while (runs.length && runs[runs.length - 1].br) runs.pop();
  const first = runs.find((r) => r.text !== void 0);
  if (first && runs[0] === first) first.text = first.text.replace(/^ +/, "");
  const last = [...runs].reverse().find((r) => r.text !== void 0);
  if (last && runs[runs.length - 1] === last) last.text = last.text.replace(/ +$/, "");
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i].text === "") runs.splice(i, 1);
}

// apps/slides/deck.js
var W_PX = 960;
var H_PX = 540;
var THEMES = {
  light: { name: "Light", bg: "#ffffff", fg: "#1f2330", accent: "#4f6bed", font: "Calibri" },
  dark: { name: "Dark", bg: "#16182b", fg: "#ecedf7", accent: "#8c8cff", font: "Calibri" },
  wors: { name: "WOrS", bg: "#2a1f5c", fg: "#ffffff", accent: "#ff7ad9", font: "Segoe UI" },
  ocean: { name: "Ocean", bg: "#0f3b5f", fg: "#f1f7fb", accent: "#4fd1c5", font: "Calibri" },
  sunset: { name: "Sunset", bg: "#fff4e6", fg: "#3b1f0e", accent: "#e8590c", font: "Calibri" },
  forest: { name: "Forest", bg: "#f1f7ee", fg: "#1d3b2a", accent: "#2f9e44", font: "Calibri" },
  paper: { name: "Paper", bg: "#fbf7ef", fg: "#2b2b2b", accent: "#b5542b", font: "Georgia" }
};
var themeOf = (deck2) => THEMES[deck2.theme] || THEMES.light;
var counter = 0;
var newId = () => `e${Date.now().toString(36)}${(counter++).toString(36)}`;
function titleSlide(title = "Click to add a title", subtitle = "Click to add a subtitle") {
  return { id: newId(), notes: "", els: [
    { id: newId(), type: "text", role: "title", x: 80, y: 170, w: 800, h: 110, html: escapeText(title), size: 44, bold: true, align: "center" },
    { id: newId(), type: "text", role: "subtitle", x: 80, y: 290, w: 800, h: 70, html: escapeText(subtitle), size: 24, align: "center" }
  ] };
}
function contentSlide(title = "Click to add a title", body = ["Click to add text"]) {
  return { id: newId(), notes: "", els: [
    { id: newId(), type: "text", role: "title", x: 60, y: 36, w: 840, h: 80, html: escapeText(title), size: 36, bold: true },
    { id: newId(), type: "text", role: "body", x: 60, y: 132, w: 840, h: 360, html: `<ul>${body.map((b) => `<li>${escapeText(b)}</li>`).join("")}</ul>`, size: 24 }
  ] };
}
var PROMPTS = /* @__PURE__ */ new Set(["Click to add a title", "Click to add a subtitle", "<ul><li>Click to add text</li></ul>"]);
var isPlaceholder = (el) => el.type === "text" && PROMPTS.has(String(el.html || "").trim());
function blankSlide() {
  return { id: newId(), notes: "", els: [] };
}
function newDeck() {
  return { format: "wors-slides", version: 1, theme: "light", slides: [titleSlide()] };
}
function normalizeDeck(d) {
  if (!d || d.format !== "wors-slides" || !Array.isArray(d.slides)) throw Object.assign(new Error("that isn't a WOrS Slides file"), { status: 415 });
  const num = (v, dflt) => Number.isFinite(+v) ? +v : dflt;
  return {
    format: "wors-slides",
    version: 1,
    theme: THEMES[d.theme] ? d.theme : "light",
    slides: d.slides.map((s) => ({
      id: s.id || newId(),
      notes: String(s.notes || ""),
      bg: hexColor(s.bg) ? "#" + hexColor(s.bg).toLowerCase() : void 0,
      els: (s.els || []).filter((e) => e && ["text", "image", "shape"].includes(e.type)).map((e) => ({
        ...e,
        id: e.id || newId(),
        x: num(e.x, 0),
        y: num(e.y, 0),
        w: Math.max(4, num(e.w, 200)),
        h: Math.max(4, num(e.h, 60)),
        ...e.type === "text" ? { html: String(e.html || ""), size: num(e.size, 24) } : {}
      }))
    }))
  };
}
var hex6 = (c) => hexColor(c);
function textRuns(el, theme) {
  const blocks = htmlToBlocks(el.html || "");
  const runs = [];
  const flat = [];
  for (const b of blocks) {
    if (b.type === "table") for (const row of b.rows) flat.push({ type: "p", runs: [{ text: row.map((c) => c.blocks.map((x) => (x.runs || []).map((r) => r.text || "").join("")).join(" ")).join("    ") }] });
    else if (b.type !== "hr") flat.push(b);
  }
  flat.forEach((b, i) => {
    const para = { breakLine: i < flat.length - 1 };
    if (b.type === "li") {
      para.bullet = b.list === "ol" ? { type: "number" } : true;
      if (b.level) para.indentLevel = b.level;
    }
    if (b.align && b.align !== (el.align || "left")) para.align = b.align === "justify" ? "justify" : b.align;
    const parts = b.runs.filter((r) => r.text !== void 0 || r.br);
    if (!parts.length) parts.push({ text: "" });
    parts.forEach((r, j) => {
      const o = {};
      if (r.br) {
        runs.push({ text: "", options: { softBreakBefore: false, breakLine: true } });
        return;
      }
      if (r.b) o.bold = true;
      if (r.i) o.italic = true;
      if (r.u) o.underline = { style: "sng" };
      if (r.s) o.strike = "sngStrike";
      if (r.color) o.color = r.color;
      if (r.size) o.fontSize = r.size;
      if (r.href) o.hyperlink = { url: r.href };
      if (r.font) o.fontFace = r.font;
      if (j === parts.length - 1) Object.assign(o, para);
      else if (j === 0) {
        if (para.bullet) o.bullet = para.bullet;
        if (para.indentLevel) o.indentLevel = para.indentLevel;
        if (para.align) o.align = para.align;
      }
      runs.push({ text: r.text, options: o });
    });
  });
  if (!runs.length) runs.push({ text: "", options: {} });
  return runs;
}
function deckToPptx(deck2, PptxGenJS, { title = "" } = {}) {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_16x9";
  pptx.author = "WOrS Slides";
  if (title) pptx.title = title;
  const theme = themeOf(deck2);
  const inch = (px) => Math.round(px / 96 * 1e3) / 1e3;
  for (const slide2 of deck2.slides) {
    const s = pptx.addSlide();
    s.background = { color: hex6(slide2.bg || theme.bg) };
    for (const el of slide2.els) {
      if (isPlaceholder(el)) continue;
      const box = { x: inch(el.x), y: inch(el.y), w: inch(el.w), h: inch(el.h) };
      if (el.type === "text") {
        s.addText(textRuns(el, theme), {
          ...box,
          fontFace: el.font || theme.font,
          fontSize: el.size || 24,
          color: hex6(el.color || theme.fg),
          bold: !!el.bold,
          italic: !!el.italic,
          underline: el.underline ? { style: "sng" } : void 0,
          align: el.align || "left",
          valign: el.role === "title" && el.align === "center" ? "middle" : "top",
          margin: 4,
          fit: "none"
        });
      } else if (el.type === "image" && /^data:image\//.test(el.src || "")) {
        s.addImage({ ...box, data: el.src.slice(5) });
      } else if (el.type === "shape") {
        const fill2 = hex6(el.fill || theme.accent);
        s.addShape(el.shape === "ellipse" ? pptx.ShapeType.ellipse : pptx.ShapeType.rect, {
          ...box,
          fill: { color: fill2 },
          line: el.line ? { color: hex6(el.line), width: 1.5 } : { color: fill2, width: 0 }
        });
      }
    }
    if (slide2.notes) s.addNotes(slide2.notes);
  }
  return pptx;
}
var attr = (n, name) => n && n.attrs ? n.attrs[name] : void 0;
var child = (n, tag) => n && n.children ? n.children.find((c) => c.tag === tag) : void 0;
var path = (n, ...tags) => tags.reduce((x, t) => child(x, t), n);
var resolvePath = (base2, target) => {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base2.split("/").slice(0, -1);
  for (const p of target.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
};
function rels(xml, base2) {
  const out = {};
  if (!xml) return out;
  for (const r of findAll(parseMarkup(xml, { xml: true }), "Relationship")) out[r.attrs.Id] = { target: resolvePath(base2, r.attrs.Target), type: r.attrs.Type || "", external: r.attrs.TargetMode === "External" };
  return out;
}
var relsPath = (p) => p.replace(/([^/]+)$/, "_rels/$1.rels");
function srgb(n) {
  const fill2 = child(n, "a:solidFill");
  const c = child(fill2, "a:srgbClr");
  return c ? "#" + c.attrs.val.toLowerCase() : void 0;
}
async function pptxToDeck(zip2) {
  const text = async (p) => {
    const f = zip2.file(p);
    return f ? f.async("string") : null;
  };
  const presXml = await text("ppt/presentation.xml");
  if (!presXml) throw Object.assign(new Error("no ppt/presentation.xml: not a PowerPoint file"), { status: 415 });
  const pres = parseMarkup(presXml, { xml: true });
  const sz = findAll(pres, "p:sldSz")[0];
  const cx = +(attr(sz, "cx") || 12192e3), cy = +(attr(sz, "cy") || 6858e3);
  const scale2 = Math.min(W_PX / cx, H_PX / cy);
  const offX = (W_PX - cx * scale2) / 2, offY = (H_PX - cy * scale2) / 2;
  const presRels = rels(await text("ppt/_rels/presentation.xml.rels"), "ppt/presentation.xml");
  const order = findAll(pres, "p:sldId").map((s) => presRels[s.attrs["r:id"]]?.target).filter(Boolean);
  const deck2 = { format: "wors-slides", version: 1, theme: "light", slides: [] };
  const cache = /* @__PURE__ */ new Map();
  const load2 = async (p) => {
    if (!cache.has(p)) {
      const x = await text(p);
      cache.set(p, x ? { tree: parseMarkup(x, { xml: true }), rels: rels(await text(relsPath(p)), p) } : null);
    }
    return cache.get(p);
  };
  const phKey = (ph) => attr(ph, "type") || (attr(ph, "idx") ? "idx" + attr(ph, "idx") : "body");
  async function placeholderXfrm(part, ph) {
    for (let p = part, depth = 0; p && depth < 3; depth++) {
      const parentRel = Object.values(p.rels).find((r) => /\/(slideLayout|slideMaster)$/.test(r.type));
      if (!parentRel) return null;
      const parent = await load2(parentRel.target);
      if (!parent) return null;
      for (const sp of findAll(parent.tree, "p:sp")) {
        const pph = findAll(sp, "p:ph")[0];
        if (!pph) continue;
        const same = phKey(pph) === phKey(ph) || attr(ph, "idx") && attr(pph, "idx") === attr(ph, "idx") || /title/i.test(phKey(ph)) && /title/i.test(phKey(pph));
        const xfrm = findAll(sp, "a:xfrm")[0];
        if (same && xfrm) return xfrm;
      }
      p = parent;
    }
    return null;
  }
  const box = (xfrm) => {
    const off = child(xfrm, "a:off"), ext = child(xfrm, "a:ext");
    return {
      x: Math.round(offX + +(attr(off, "x") || 0) * scale2),
      y: Math.round(offY + +(attr(off, "y") || 0) * scale2),
      w: Math.max(4, Math.round(+(attr(ext, "cx") || 0) * scale2)),
      h: Math.max(4, Math.round(+(attr(ext, "cy") || 0) * scale2))
    };
  };
  for (const slidePath of order) {
    const part = await load2(slidePath);
    if (!part) continue;
    const slide2 = { id: newId(), notes: "", els: [] };
    const bg = findAll(part.tree, "p:bgPr")[0];
    if (bg && srgb(bg)) slide2.bg = srgb(bg);
    const walk2 = async (node) => {
      for (const n of node.children || []) {
        if (n.tag === "p:grpSp") {
          await walk2(n);
          continue;
        }
        if (n.tag === "p:pic") {
          const blip = findAll(n, "a:blip")[0];
          const rel = blip && part.rels[blip.attrs["r:embed"]];
          const xfrm2 = findAll(n, "a:xfrm")[0];
          if (!rel || !xfrm2 || !zip2.file(rel.target)) continue;
          const ext = (/\.([a-z]+)$/i.exec(rel.target) || [, "png"])[1].toLowerCase();
          const mime = { jpg: "jpeg", jpeg: "jpeg", png: "png", gif: "gif", bmp: "bmp", svg: "svg+xml", webp: "webp" }[ext];
          if (!mime) continue;
          slide2.els.push({ id: newId(), type: "image", ...box(xfrm2), src: `data:image/${mime};base64,${await zip2.file(rel.target).async("base64")}` });
          continue;
        }
        if (n.tag !== "p:sp") continue;
        const ph = findAll(n, "p:ph")[0];
        let xfrm = path(n, "p:spPr", "a:xfrm");
        if (!xfrm && ph) xfrm = await placeholderXfrm(part, ph);
        if (!xfrm) continue;
        const b = box(xfrm);
        const spPr = child(n, "p:spPr");
        const geom = attr(child(spPr, "a:prstGeom"), "prst");
        const fill2 = srgb(spPr);
        if (fill2 && (geom === "rect" || geom === "ellipse" || geom === "roundRect")) {
          const ln = child(spPr, "a:ln");
          slide2.els.push({ id: newId(), type: "shape", shape: geom === "ellipse" ? "ellipse" : "rect", ...b, fill: fill2, line: ln ? srgb(ln) : void 0 });
        }
        const tx = child(n, "p:txBody");
        if (!tx) continue;
        const type = ph ? phKey(ph) : "";
        const isTitle = /title/i.test(type) && !/sub/i.test(type);
        const bulletsByDefault = ph && (type === "body" || /^idx/.test(type));
        let html = "", firstSize = 0, firstColor, align2;
        let list = null;
        const closeList = () => {
          if (list) {
            html += `</${list}>`;
            list = null;
          }
        };
        for (const p of tx.children.filter((c) => c.tag === "a:p")) {
          const pPr = child(p, "a:pPr");
          const pAlign = { ctr: "center", r: "right", just: "justify" }[attr(pPr, "algn")];
          if (align2 === void 0) align2 = pAlign || "left";
          const bullet = child(pPr, "a:buNone") ? null : child(pPr, "a:buAutoNum") ? "ol" : child(pPr, "a:buChar") || bulletsByDefault ? "ul" : null;
          let inner = "";
          for (const r of p.children) {
            if (r.tag === "a:br") {
              inner += "<br>";
              continue;
            }
            if (r.tag !== "a:r" && r.tag !== "a:fld") continue;
            const rPr = child(r, "a:rPr");
            const t = escapeText((child(r, "a:t")?.children || []).map((x) => x.text || "").join(""));
            if (!t) continue;
            const size = +(attr(rPr, "sz") || 0) / 100;
            const color = srgb(rPr);
            if (!firstSize && size) firstSize = size;
            if (firstColor === void 0) firstColor = color || null;
            let s = t;
            if (attr(rPr, "b") === "1") s = `<b>${s}</b>`;
            if (attr(rPr, "i") === "1") s = `<i>${s}</i>`;
            if (attr(rPr, "u") && attr(rPr, "u") !== "none") s = `<u>${s}</u>`;
            const style = [color && color !== firstColor ? `color:${color}` : "", size && firstSize && size !== firstSize ? `font-size:${size}pt` : ""].filter(Boolean).join(";");
            if (style) s = `<span style="${escapeAttr(style)}">${s}</span>`;
            const link = child(rPr, "a:hlinkClick");
            const href = link && part.rels[link.attrs["r:id"]];
            if (href && href.external) s = `<a href="${escapeAttr(href.target.replace(/^.*?(https?:)/, "$1"))}">${s}</a>`;
            inner += s;
          }
          if (bullet && inner) {
            if (list !== bullet) {
              closeList();
              html += `<${bullet}>`;
              list = bullet;
            }
            html += `<li>${inner}</li>`;
          } else {
            closeList();
            html += `<div${pAlign && pAlign !== align2 ? ` style="text-align:${pAlign}"` : ""}>${inner || "<br>"}</div>`;
          }
        }
        closeList();
        if (!html.replace(/<[^>]+>/g, "").trim() && !/<img/.test(html)) continue;
        slide2.els.push({
          id: newId(),
          type: "text",
          role: isTitle ? "title" : bulletsByDefault ? "body" : void 0,
          ...b,
          html,
          size: firstSize || (isTitle ? type === "ctrTitle" ? 44 : 36 : type === "subTitle" ? 24 : bulletsByDefault ? 22 : 18),
          bold: isTitle || void 0,
          align: align2 && align2 !== "left" ? align2 : void 0,
          color: firstColor || void 0
        });
      }
    };
    const tree = findAll(part.tree, "p:spTree")[0];
    if (tree) await walk2(tree);
    const notesRel = Object.values(part.rels).find((r) => /notesSlide/.test(r.type));
    if (notesRel) {
      const notes2 = await load2(notesRel.target);
      if (notes2) {
        const body = findAll(notes2.tree, "p:sp").find((sp) => attr(findAll(sp, "p:ph")[0], "type") === "body");
        if (body) slide2.notes = findAll(body, "a:p").map((p) => findAll(p, "a:t").map((t) => (t.children || []).map((x) => x.text || "").join("")).join("")).join("\n").trim();
      }
    }
    deck2.slides.push(slide2);
  }
  if (!deck2.slides.length) deck2.slides.push(blankSlide());
  const bg0 = hexColor(deck2.slides[0].bg);
  if (bg0 && parseInt(bg0.slice(0, 2), 16) + parseInt(bg0.slice(2, 4), 16) + parseInt(bg0.slice(4, 6), 16) < 240) deck2.theme = "dark";
  return deck2;
}
function slideHtml(slide2, deck2, { selected: selected2 = null, editing: editing2 = null, audience = false } = {}) {
  const t = themeOf(deck2);
  let html = `<div class="slide" style="background:${escapeAttr(slide2.bg || t.bg)};color:${escapeAttr(t.fg)};font-family:${escapeAttr(fontStack(t.font))}">`;
  for (const el of slide2.els) {
    if (audience && isPlaceholder(el)) continue;
    const pos = `left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px`;
    const sel = el.id === selected2 ? " sel" : "";
    const handle = el.id === selected2 ? '<span class="handle" aria-hidden="true"></span>' : "";
    if (el.type === "text") {
      const st = [
        pos,
        `font-size:${(el.size || 24) * 4 / 3}px`,
        el.color ? `color:${el.color}` : "",
        el.bold ? "font-weight:700" : "",
        el.italic ? "font-style:italic" : "",
        el.underline ? "text-decoration:underline" : "",
        el.align ? `text-align:${el.align}` : "",
        el.font ? `font-family:${fontStack(el.font)}` : "",
        el.role === "title" && el.align === "center" ? "display:flex;flex-direction:column;justify-content:center" : ""
      ].filter(Boolean).join(";");
      html += `<div class="el el-text${sel}${el.role ? " role-" + el.role : ""}${isPlaceholder(el) ? " placeholder" : ""}" data-id="${el.id}" style="${escapeAttr(st)}"${el.id === editing2 ? ' contenteditable="true"' : ""}>${el.html || ""}${el.id === editing2 ? "" : handle}</div>`;
    } else if (el.type === "image") {
      html += `<div class="el el-image${sel}" data-id="${el.id}" style="${pos}"><img src="${escapeAttr(el.src)}" alt="" draggable="false">${handle}</div>`;
    } else if (el.type === "shape") {
      const st = [pos, `background:${el.fill || t.accent}`, el.shape === "ellipse" ? "border-radius:50%" : "", el.line ? `border:2px solid ${el.line}` : ""].filter(Boolean).join(";");
      html += `<div class="el el-shape${sel}" data-id="${el.id}" style="${escapeAttr(st)}">${handle}</div>`;
    }
  }
  return html + "</div>";
}
var fontStack = (f) => `${/\s/.test(f) ? `'${f}'` : f}, Carlito, 'Segoe UI', system-ui, sans-serif`;

// apps/slides/slides.js
sdk_default.applyTheme("slides");
var stage = $("stage");
var holder = $("holder");
var rail = $("rail");
var notes = $("notes");
var show = $("show");
var doc = documentWindow({ name: "Slides", onSave: save, onSaveAs: saveAs, onOpen: openDialog, onPrint: print });
var deck = newDeck();
var cur = 0;
var selected = null;
var editing = null;
var scale = 1;
var saveSuggestion = "";
var history = [];
var future = [];
var slide = () => deck.slides[cur];
var elById = (id) => slide().els.find((e) => e.id === id);
$("theme").innerHTML = Object.entries(THEMES).map(([k, t]) => `<option value="${k}">${esc2(t.name)}</option>`).join("");
function fit() {
  const w = stage.clientWidth - 32, h = stage.clientHeight - 32;
  scale = Math.max(0.1, Math.min(w / W_PX, h / H_PX));
  holder.style.transform = `scale(${scale}) translate(-50%, -50%)`;
}
function renderStage() {
  holder.innerHTML = slideHtml(slide(), deck, { selected, editing });
}
function renderRail() {
  rail.innerHTML = deck.slides.map((s, i) => `<button class="thumb${i === cur ? " cur" : ""}" data-i="${i}" aria-label="Slide ${i + 1}" aria-current="${i === cur}"><span class="n">${i + 1}</span><span class="frame">${slideHtml(s, deck)}</span></button>`).join("");
}
function renderThumb(i = cur) {
  const f = rail.querySelector(`.thumb[data-i="${i}"] .frame`);
  if (f) f.innerHTML = slideHtml(deck.slides[i], deck);
  else renderRail();
}
function renderProps() {
  const el = selected && elById(selected);
  const t = themeOf(deck);
  $("theme").value = deck.theme;
  $("bg").value = "#" + (hexColor(slide().bg || t.bg) || "ffffff").toLowerCase();
  $("color").value = "#" + (hexColor(el && el.color || t.fg) || "000000").toLowerCase();
  $("fill").value = "#" + (hexColor(el && el.fill || t.accent) || "000000").toLowerCase();
  $("size").value = el && el.type === "text" ? String(el.size || "") : "";
  for (const [id, on2] of [["bold", el && el.bold], ["italic", el && el.italic], ["underline", el && el.underline], ["alignL", el && el.type === "text" && (!el.align || el.align === "left")], ["alignC", el && el.align === "center"], ["alignR", el && el.align === "right"]]) $(id).classList.toggle("on", !!on2);
  if (document.activeElement !== notes) notes.value = slide().notes || "";
}
function renderAll() {
  fit();
  renderStage();
  renderRail();
  renderProps();
}
function snapshot() {
  return JSON.stringify({ deck, cur });
}
function change(fn, { rail: redrawRail = false } = {}) {
  history.push(snapshot());
  if (history.length > 100) history.shift();
  future = [];
  fn();
  doc.markDirty();
  renderStage();
  if (redrawRail) renderRail();
  else renderThumb();
  renderProps();
}
function restore(s) {
  const x = JSON.parse(s);
  deck = x.deck;
  cur = Math.min(x.cur, deck.slides.length - 1);
  selected = null;
  editing = null;
  doc.markDirty();
  renderAll();
}
function undo() {
  if (!history.length) return;
  future.push(snapshot());
  restore(history.pop());
}
function redo() {
  if (!future.length) return;
  history.push(snapshot());
  restore(future.pop());
}
function go(i) {
  finishEditing();
  cur = Math.max(0, Math.min(deck.slides.length - 1, i));
  selected = null;
  renderStage();
  renderRail();
  renderProps();
  rail.querySelector(".thumb.cur")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
var drag = null;
stage.addEventListener("pointerdown", (e) => {
  const handle = e.target.closest(".handle");
  const node = e.target.closest(".el");
  if (editing && node && node.dataset.id === editing) return;
  finishEditing();
  if (!node) {
    selected = null;
    renderStage();
    renderProps();
    stage.focus();
    return;
  }
  e.preventDefault();
  stage.focus();
  if (selected !== node.dataset.id) {
    selected = node.dataset.id;
    renderStage();
    renderProps();
  }
  const el = elById(selected);
  drag = { id: el.id, mode: handle ? "resize" : "move", x0: e.clientX, y0: e.clientY, el0: { x: el.x, y: el.y, w: el.w, h: el.h }, before: snapshot(), moved: false };
});
document.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = (e.clientX - drag.x0) / scale, dy = (e.clientY - drag.y0) / scale;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
  drag.moved = true;
  const el = elById(drag.id);
  if (!el) return;
  if (drag.mode === "move") {
    el.x = Math.round(drag.el0.x + dx);
    el.y = Math.round(drag.el0.y + dy);
  } else {
    el.w = Math.max(16, Math.round(drag.el0.w + dx));
    el.h = Math.max(16, Math.round(drag.el0.h + dy));
  }
  const node = holder.querySelector(`.el[data-id="${el.id}"]`);
  if (node) node.style.cssText += `;left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px`;
});
document.addEventListener("pointerup", () => {
  if (!drag) return;
  if (drag.moved) {
    history.push(drag.before);
    future = [];
    doc.markDirty();
    renderThumb();
  }
  drag = null;
});
stage.addEventListener("dblclick", (e) => {
  const node = e.target.closest(".el-text");
  if (!node || editing === node.dataset.id) return;
  startEditing(node.dataset.id);
});
function startEditing(id) {
  selected = id;
  editing = id;
  renderStage();
  const node = holder.querySelector(`.el[data-id="${id}"]`);
  if (!node) return;
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = document.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}
function finishEditing() {
  if (!editing) return;
  const id = editing;
  const node = holder.querySelector(`.el[data-id="${id}"]`);
  editing = null;
  const el = elById(id);
  if (node && el) {
    const html = sanitizeHtml(node.innerHTML);
    if (html !== el.html) {
      history.push(snapshot());
      future = [];
      el.html = html;
      doc.markDirty();
    }
  }
  renderStage();
  renderThumb();
}
stage.addEventListener("keydown", (e) => {
  if (editing) {
    if (e.key === "Escape") {
      e.preventDefault();
      finishEditing();
      stage.focus();
    }
    return;
  }
  const ctrl = e.ctrlKey || e.metaKey;
  const el = selected && elById(selected);
  if (ctrl && e.key.toLowerCase() === "z") {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (ctrl && e.key.toLowerCase() === "y") {
    e.preventDefault();
    return redo();
  }
  if (ctrl && e.key.toLowerCase() === "d" && el) {
    e.preventDefault();
    return change(() => {
      const copy = { ...el, id: newId(), x: el.x + 20, y: el.y + 20 };
      slide().els.push(copy);
      selected = copy.id;
    });
  }
  if (el && (e.key === "Delete" || e.key === "Backspace")) {
    e.preventDefault();
    return deleteElement();
  }
  if (el && (e.key === "Enter" || e.key === "F2") && el.type === "text") {
    e.preventDefault();
    return startEditing(el.id);
  }
  if (el && el.type === "text" && e.key.length === 1 && !ctrl && !e.altKey) return startEditing(el.id);
  if (el && e.key.startsWith("Arrow")) {
    e.preventDefault();
    const d = e.shiftKey ? 10 : 1;
    return change(() => {
      if (e.key === "ArrowLeft") el.x -= d;
      if (e.key === "ArrowRight") el.x += d;
      if (e.key === "ArrowUp") el.y -= d;
      if (e.key === "ArrowDown") el.y += d;
    });
  }
  if (!el && (e.key === "PageDown" || e.key === "ArrowDown" || e.key === "ArrowRight")) {
    e.preventDefault();
    return go(cur + 1);
  }
  if (!el && (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "ArrowLeft")) {
    e.preventDefault();
    return go(cur - 1);
  }
  if (e.key === "Escape") {
    selected = null;
    renderStage();
    renderProps();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "F5" && show.hidden) {
    e.preventDefault();
    present(e.shiftKey ? cur : 0);
  }
});
rail.addEventListener("click", (e) => {
  const t = e.target.closest(".thumb");
  if (t) go(+t.dataset.i);
});
rail.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowRight") {
    e.preventDefault();
    go(cur + 1);
    rail.querySelector(".thumb.cur")?.focus();
  }
  if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
    e.preventDefault();
    go(cur - 1);
    rail.querySelector(".thumb.cur")?.focus();
  }
});
notes.addEventListener("input", () => {
  slide().notes = notes.value;
  doc.markDirty();
});
window.addEventListener("resize", () => {
  fit();
  if (!show.hidden) fitShow();
});
document.querySelector(".office-bar").addEventListener("mousedown", (e) => {
  if (editing && e.target.closest("button")) e.preventDefault();
});
$("layout").onchange = (e) => {
  const kind = e.target.value;
  e.target.value = "";
  if (!kind) return;
  finishEditing();
  change(() => {
    const s = kind === "title" ? titleSlide() : kind === "blank" ? blankSlide() : contentSlide();
    deck.slides.splice(cur + 1, 0, s);
    cur++;
    selected = null;
  }, { rail: true });
};
$("dup").onclick = () => {
  finishEditing();
  change(() => {
    const copy = JSON.parse(JSON.stringify(slide()));
    copy.id = newId();
    copy.els.forEach((x) => {
      x.id = newId();
    });
    deck.slides.splice(cur + 1, 0, copy);
    cur++;
    selected = null;
  }, { rail: true });
};
$("delSlide").onclick = () => {
  finishEditing();
  change(() => {
    deck.slides.splice(cur, 1);
    if (!deck.slides.length) deck.slides.push(blankSlide());
    cur = Math.min(cur, deck.slides.length - 1);
    selected = null;
  }, { rail: true });
};
$("up").onclick = () => {
  if (cur > 0) change(() => {
    const [s] = deck.slides.splice(cur, 1);
    deck.slides.splice(cur - 1, 0, s);
    cur--;
  }, { rail: true });
};
$("down").onclick = () => {
  if (cur < deck.slides.length - 1) change(() => {
    const [s] = deck.slides.splice(cur, 1);
    deck.slides.splice(cur + 1, 0, s);
    cur++;
  }, { rail: true });
};
function addElement(el) {
  finishEditing();
  change(() => {
    slide().els.push(el);
    selected = el.id;
  });
  stage.focus();
}
$("addText").onclick = () => {
  const el = { id: newId(), type: "text", x: 280, y: 220, w: 400, h: 80, html: "Text", size: 24 };
  addElement(el);
  startEditing(el.id);
};
$("addRect").onclick = () => addElement({ id: newId(), type: "shape", shape: "rect", x: 380, y: 190, w: 200, h: 140 });
$("addEllipse").onclick = () => addElement({ id: newId(), type: "shape", shape: "ellipse", x: 400, y: 190, w: 160, h: 160 });
$("addImage").onclick = async () => {
  const p = await fileDialog({ title: "Insert a picture", dir: "/home/user/Pictures", exts: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"], accept: "image/*" });
  if (!p) return;
  try {
    const ext = extOf2(p);
    const src = `data:${{ jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml" }[ext] || "image/" + ext};base64,${await blobToBase64(await fs.readBlob(p))}`;
    const size = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve({ w: 400, h: 300 });
      img.src = src;
    });
    const k = Math.min(1, 640 / size.w, 400 / size.h);
    const w = Math.round(size.w * k), h = Math.round(size.h * k);
    addElement({ id: newId(), type: "image", x: Math.round((W_PX - w) / 2), y: Math.round((H_PX - h) / 2), w, h, src });
  } catch (e) {
    fail2(doc, e, p);
  }
};
function deleteElement() {
  if (!selected) return;
  change(() => {
    slide().els = slide().els.filter((x) => x.id !== selected);
    selected = null;
  });
}
$("delEl").onclick = deleteElement;
$("front").onclick = () => {
  const el = selected && elById(selected);
  if (el) change(() => {
    slide().els = [...slide().els.filter((x) => x !== el), el];
  });
};
$("back").onclick = () => {
  const el = selected && elById(selected);
  if (el) change(() => {
    slide().els = [el, ...slide().els.filter((x) => x !== el)];
  });
};
$("theme").onchange = (e) => {
  finishEditing();
  change(() => {
    deck.theme = e.target.value;
  }, { rail: true });
};
$("bg").oninput = (e) => change(() => {
  slide().bg = e.target.value;
});
function format(cmd, prop) {
  const el = selected && elById(selected);
  if (editing) {
    document.execCommand(cmd, false, null);
    return;
  }
  if (el && el.type === "text") change(() => {
    el[prop] = !el[prop];
  });
}
$("bold").onclick = () => format("bold", "bold");
$("italic").onclick = () => format("italic", "italic");
$("underline").onclick = () => format("underline", "underline");
$("bullets").onclick = () => {
  if (editing) {
    document.execCommand("insertUnorderedList", false, null);
    return;
  }
  const el = selected && elById(selected);
  if (!el || el.type !== "text") return;
  change(() => {
    if (/<li/.test(el.html)) el.html = el.html.replace(/<\/?(ul|ol)>/g, "").replace(/<li>/g, "<div>").replace(/<\/li>/g, "</div>");
    else {
      const lines = el.html.split(/<br\s*\/?>|<\/div>\s*<div[^>]*>|<\/p>\s*<p[^>]*>/).map((l) => l.replace(/<\/?(div|p)[^>]*>/g, "")).filter((l) => l.trim());
      el.html = `<ul>${lines.map((l) => `<li>${l}</li>`).join("")}</ul>`;
    }
  });
};
var align = (a) => () => {
  const el = selected && elById(selected);
  if (el && el.type === "text") {
    finishEditing();
    change(() => {
      el.align = a === "left" ? void 0 : a;
    });
  }
};
$("alignL").onclick = align("left");
$("alignC").onclick = align("center");
$("alignR").onclick = align("right");
$("size").onchange = (e) => {
  const el = selected && elById(selected);
  if (el && el.type === "text" && e.target.value) {
    finishEditing();
    change(() => {
      el.size = +e.target.value;
    });
  }
};
$("color").oninput = (e) => {
  if (editing) {
    document.execCommand("foreColor", false, e.target.value);
    return;
  }
  const el = selected && elById(selected);
  if (el && el.type === "text") change(() => {
    el.color = e.target.value;
  });
};
$("fill").oninput = (e) => {
  const el = selected && elById(selected);
  if (el && el.type === "shape") change(() => {
    el.fill = e.target.value;
  });
};
var showing = -1;
function fitShow() {
  const k = Math.min(innerWidth / W_PX, innerHeight / H_PX);
  $("showHolder").style.transform = `scale(${k}) translate(-50%, -50%)`;
}
function showSlide(i) {
  showing = Math.max(0, Math.min(deck.slides.length, i));
  if (showing === deck.slides.length) {
    $("showHolder").innerHTML = '<div class="slide end" style="background:#000;display:grid;place-items:center">End of slide show. Click or press Esc to exit.</div>';
    $("showCount").textContent = "";
  } else {
    $("showHolder").innerHTML = slideHtml(deck.slides[showing], deck, { audience: true });
    $("showCount").textContent = `${showing + 1} / ${deck.slides.length}`;
  }
  show.dataset.slide = String(showing + 1);
}
function present(from = cur) {
  finishEditing();
  show.hidden = false;
  fitShow();
  showSlide(from);
  show.focus();
  try {
    const r = document.documentElement.requestFullscreen();
    if (r && r.catch) r.catch(() => {
    });
  } catch {
  }
}
function endShow() {
  if (show.hidden) return;
  show.hidden = true;
  if (document.fullscreenElement) {
    try {
      document.exitFullscreen();
    } catch {
    }
  }
  go(Math.min(showing, deck.slides.length - 1));
  stage.focus();
}
$("present").onclick = () => present(cur);
show.tabIndex = -1;
document.addEventListener("keydown", (e) => {
  if (show.hidden) return;
  const k = e.key;
  if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n", "N"].includes(k)) {
    e.preventDefault();
    if (showing >= deck.slides.length) endShow();
    else showSlide(showing + 1);
  } else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p", "P"].includes(k)) {
    e.preventDefault();
    showSlide(showing - 1);
  } else if (k === "Home") {
    e.preventDefault();
    showSlide(0);
  } else if (k === "End") {
    e.preventDefault();
    showSlide(deck.slides.length - 1);
  } else if (k === "Escape") {
    e.preventDefault();
    endShow();
  }
}, true);
show.addEventListener("click", (e) => {
  if (showing >= deck.slides.length) return endShow();
  if (e.clientX < innerWidth / 3) showSlide(showing - 1);
  else showSlide(showing + 1);
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && !show.hidden) endShow();
  else if (document.fullscreenElement && show.hidden) document.exitFullscreen().catch(() => {
  });
});
function setDeck(d) {
  deck = d;
  cur = 0;
  selected = null;
  editing = null;
  history = [];
  future = [];
  renderAll();
}
async function load(p) {
  p = norm(p);
  const ext = extOf2(p);
  doc.status(`Opening ${p}\u2026`);
  try {
    const st = await fs.stat(p);
    if (!st || !st.size) {
      setDeck(newDeck());
      doc.saw(p, st);
      doc.setPath(ext === "wslides" ? p : "");
      doc.markClean();
      doc.status(st ? `${p} is empty: a new presentation.` : `${p} doesn't exist yet.`);
      return;
    }
    if (ext === "pptx") {
      const JSZip = await lib("JSZip");
      const zip2 = await JSZip.loadAsync(await readBase64(p), { base64: true });
      setDeck(await pptxToDeck(zip2));
      doc.setPath("");
      saveSuggestion = dirName(p) + "/" + stem(p) + ".wslides";
      doc.markClean();
      doc.status(`Imported ${p}: ${deck.slides.length} slides (text, pictures, shapes and notes). Save keeps it as .wslides; Export .pptx makes a PowerPoint file.`);
    } else {
      setDeck(normalizeDeck(JSON.parse(await fs.read(p))));
      doc.saw(p, st);
      doc.setPath(p);
      doc.markClean();
      doc.status(`Opened ${p}: ${deck.slides.length} slide${deck.slides.length === 1 ? "" : "s"}.`);
    }
  } catch (e) {
    fail2(doc, e, `Couldn't open ${baseName(p)}`);
  }
  stage.focus();
}
async function save() {
  finishEditing();
  if (!doc.path) return saveAs();
  try {
    if (!await doc.mayReplace(doc.path)) return;
    const edits = doc.edits;
    await fs.write(doc.path, JSON.stringify(deck));
    await doc.saw(doc.path);
    doc.markClean(edits);
    doc.status(`Saved ${doc.path}.`);
  } catch (e) {
    fail2(doc, e, "Save failed");
  }
}
async function saveAs() {
  finishEditing();
  const name = doc.path ? baseName(doc.path) : saveSuggestion ? baseName(saveSuggestion) : "Untitled.wslides";
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : "/home/user/Documents";
  const r = await fileDialog({ mode: "save", title: "Save presentation as", dir, name, formats: [{ ext: "wslides", label: "WOrS Slides (.wslides)" }] });
  if (!r) return;
  await doc.saw(r.path);
  doc.setPath(r.path);
  await save();
}
async function exportPptx() {
  finishEditing();
  const name = (doc.path ? stem(doc.path) : saveSuggestion ? stem(saveSuggestion) : "Untitled") + ".pptx";
  const dir = doc.path ? dirName(doc.path) : saveSuggestion ? dirName(saveSuggestion) : "/home/user/Documents";
  const r = await fileDialog({ mode: "save", title: "Export as PowerPoint", dir, name, formats: [{ ext: "pptx", label: "PowerPoint (.pptx)" }] });
  if (!r) return;
  try {
    doc.status(`Exporting ${r.path}\u2026`);
    const PptxGenJS = await lib("PptxGenJS");
    const b64 = await deckToPptx(deck, PptxGenJS, { title: stem(r.path) }).write({ outputType: "base64" });
    await writeBase64(r.path, b64, MIME.pptx);
    doc.status(`Exported ${r.path} (${deck.slides.length} slides).`);
  } catch (e) {
    fail2(doc, e, "Export failed");
  }
}
async function openDialog() {
  if (!okToDiscard(doc)) return;
  const p = await fileDialog({ title: "Open a presentation", dir: doc.path ? dirName(doc.path) : "/home/user/Documents", exts: ["wslides", "pptx"], accept: ".pptx,.wslides" });
  if (p) await load(p);
}
function print() {
  finishEditing();
  $("printArea").innerHTML = deck.slides.map((s) => `<div class="print-page">${slideHtml(s, deck, { audience: true })}</div>`).join("");
  printWindow();
}
$("new").onclick = () => {
  if (!okToDiscard(doc)) return;
  setDeck(newDeck());
  doc.setPath("");
  saveSuggestion = "";
  doc.markClean();
  doc.status("New presentation.");
};
$("open").onclick = openDialog;
$("save").onclick = save;
$("saveas").onclick = saveAs;
$("export").onclick = exportPptx;
$("print").onclick = print;
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !editing && document.activeElement !== notes && !e.altKey) {
    if (e.key.toLowerCase() === "z" && document.activeElement !== stage) {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    }
  }
});
renderAll();
if (sdk_default.args.path) load(sdk_default.args.path);
else {
  doc.setPath("");
  doc.markClean();
}

})().catch(error => console.error('WOrS application failed', error));
