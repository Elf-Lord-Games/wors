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
  const queue2 = Object.keys(world.explicit);
  while (queue2.length) {
    const n = queue2.pop();
    if (needed.has(n)) continue;
    needed.add(n);
    const pkg = await readPkg(`${ROOT}/${n}`);
    queue2.push(...Object.keys(pkg?.dependencies || {}));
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
  const queue2 = [...hits];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let h = queue2.shift(); h; h = queue2.shift()) {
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
var varRe = (name) => new RegExp(`(--${name}\\s*:\\s*)([^;]*)(;)`);
function getCssVar(css, name, fallback = "") {
  const m = String(css || "").match(varRe(name));
  return m ? m[2].trim().replace(/^["']|["']$/g, "") : fallback;
}
function setCssVar(css, name, value, comment = "") {
  let t = String(css || "");
  if (varRe(name).test(t)) return t.replace(varRe(name), (_, a, __, c) => `${a}${value}${c}`);
  const line = `${comment ? `  /* ${comment} */
` : ""}  --${name}: ${value};
`;
  if (/:root\s*\{/.test(t)) return t.replace(/:root\s*\{\n?/, (m) => `${m.endsWith("\n") ? m : m + "\n"}${line}`);
  return `${t}${t && !t.endsWith("\n") ? "\n" : ""}:root {
${line}}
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
var SCRIPTS_FILE = "/etc/user.d/scripts.json";
var SHORTCUTS_FILE = "/etc/shortcuts.json";
var STARTUP_FILE = "/etc/startup.json";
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
var SHELL_VARS = {
  "taskbar-position": { values: ["bottom", "top"], label: "Taskbar position" },
  "taskbar-height": { values: ["36px", "46px", "56px"], label: "Taskbar size" },
  "start-style": { values: ["list", "grid"], label: "Start menu style" },
  "window-radius": { values: ["0px", "6px", "10px", "16px"], label: "Window corners" },
  "window-shadow": { values: ["none", "0 18px 50px rgba(0, 0, 0, .45), 0 2px 8px rgba(0, 0, 0, .3)"], label: "Window shadows" },
  "title-buttons": { values: ["minimize maximize close", "close minimize maximize", "close"], label: "Title bar buttons" },
  "title-buttons-side": { values: ["right", "left"], label: "Title bar buttons side" },
  "desktop-icons": { values: ["show", "hide"], label: "Desktop icons" }
};
function readShell(css) {
  const b = getBlock(css, "shell") || "";
  const out = {};
  for (const k of Object.keys(SHELL_VARS)) {
    const v = getCssVar(b, `wors-${k}`);
    if (v) out[k] = v;
  }
  return out;
}
function setShell(css, settings) {
  const lines = Object.entries(settings).filter(([k, v]) => SHELL_VARS[k] && v).map(([k, v]) => `  --wors-${k}: ${v};`);
  return setBlock(css, "shell", lines.length ? `:root {
${lines.join("\n")}
}` : "", { before: ["a11y", "wallpaper"] });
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
function snippetInfo(file) {
  const m = String(file).match(/^(.+)\.(css|js)(\.off)?$/);
  if (!m) return null;
  return { name: m[1], kind: m[2], on: m[2] === "css" ? !m[3] : null, file };
}
async function sha256(text, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  const buf = await subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
var ASK_LEVELS = ["everything", "destructive", "nothing"];
var readAsk = (kernelCss) => {
  const v = getCssVar(kernelCss, "assistant-ask", "destructive");
  return ASK_LEVELS.includes(v) ? v : "destructive";
};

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

// apps/settings/host.js
var $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === void 0 || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== void 0 && kid !== false) e.append(kid);
  return e;
}
var clear = (node) => {
  node.textContent = "";
  return node;
};
var reboot = () => window.top.wors ? window.top.wors.reboot() : window.top.location.reload();
hostCan("network").then((ok) => {
  document.querySelector('nav button[data-tab="network"]').hidden = !ok;
});
function showNetError(msg) {
  $("netError").hidden = !msg;
  $("netError").textContent = msg || "";
}
function tellShell() {
  try {
    window.top.dispatchEvent(new Event("wors-network-changed"));
  } catch {
  }
}
async function loadNetwork(rescan = false) {
  if (!await hostCan("network")) {
    $("netStatus").textContent = "WOrS isn't running on bare metal here, so your browser or computer looks after the network.";
    $("netRescan").hidden = true;
    clear($("netList"));
    return;
  }
  await refreshStatus();
  await refreshList(rescan);
}
async function refreshStatus() {
  try {
    renderStatus(await hostCall("GET", "network"));
  } catch (e) {
    $("netStatus").textContent = `Couldn't read the network: ${e.message}`;
  }
}
function renderStatus(s) {
  const box = clear($("netStatus"));
  const name = s.state === "wired" ? "Wired" : s.state === "wifi" ? `Wi-Fi: ${s.wifi.ssid || "connected"}` : "Offline";
  box.append(el("h3", {}, `${networkGlyph(s)} ${name}`), el("div", {}, describeNetwork(s)));
}
async function refreshList(rescan = false) {
  const list = $("netList");
  if (rescan) list.setAttribute("aria-busy", "true");
  try {
    const { networks } = await hostCall("GET", `network/wifi${rescan ? "?rescan=1" : ""}`);
    clear(list);
    if (!networks.length) list.append(el("p", {}, "No Wi-Fi networks in range."));
    for (const n of networks) list.append(networkRow(n));
  } catch (e) {
    clear(list);
    list.append(el("p", {}, e.status === 404 || e.status === 501 ? "This computer has no Wi-Fi." : `Couldn't list Wi-Fi networks: ${e.message}`));
  } finally {
    list.removeAttribute("aria-busy");
  }
}
function networkRow(n) {
  const details = [n.security || "open", `${n.signal}%`, n.active ? "connected" : n.saved ? "saved" : ""].filter(Boolean).join(" \xB7 ");
  const row = el(
    "div",
    { class: `net${n.active ? " active" : ""}`, "data-ssid": n.ssid },
    el("div", { class: "net-name" }, `${n.secure ? "\u{1F512}" : "\u{1F4F6}"} ${n.ssid} `, el("small", {}, details))
  );
  if (n.active) {
    row.append(el("button", { type: "button", onclick: () => act(row, () => hostCall("POST", "network/disconnect"), `Disconnecting from ${n.ssid}\u2026`) }, "Disconnect"));
  } else {
    row.append(el("button", { type: "button", class: "primary", onclick: () => n.secure && !n.saved ? askPassword(row, n) : join(row, n) }, "Connect"));
  }
  if (n.saved) {
    row.append(el("button", { type: "button", onclick: () => {
      if (confirm(`Forget ${n.ssid}? WOrS will ask for its password next time.`)) act(row, () => hostCall("POST", "network/forget", { ssid: n.ssid }), `Forgetting ${n.ssid}\u2026`);
    } }, "Forget"));
  }
  return row;
}
function askPassword(row, n) {
  if (row.querySelector(".net-join")) return row.querySelector("input").focus();
  const input = el("input", { type: "password", placeholder: "Password", "aria-label": `Password for ${n.ssid}`, autocomplete: "off" });
  const go = () => join(row, n, input.value);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      go();
    }
  });
  row.append(el("div", { class: "net-join" }, input, el("button", { type: "button", class: "primary", onclick: go }, "Join")));
  input.focus();
}
async function join(row, n, password) {
  await act(row, () => hostCall("POST", "network/connect", password ? { ssid: n.ssid, password } : { ssid: n.ssid }), `Connecting to ${n.ssid}\u2026`, (e) => {
    if (e.status !== 401) return `Couldn't connect to ${n.ssid}: ${e.message}`;
    askPassword(row, { ...n, saved: false });
    return password ? `Wrong password for ${n.ssid}.` : `${n.ssid} needs a password.`;
  });
}
async function act(row, fn, busyText, explain = (e) => e.message) {
  showNetError("");
  row.querySelectorAll("button, input").forEach((b) => {
    b.disabled = true;
  });
  $("netStatus").textContent = busyText;
  try {
    await fn();
  } catch (e) {
    showNetError(explain(e));
    row.querySelectorAll("button, input").forEach((b) => {
      b.disabled = false;
    });
  }
  tellShell();
  await refreshStatus();
  if (!$("netError").textContent) await refreshList();
}
$("netRescan").onclick = () => loadNetwork(true);
async function loadHostStorage() {
  const box = $("hostStorage");
  if (!await hostCan("storage")) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.textContent = "Asking the host\u2026  GET /_host/storage";
  let s;
  try {
    s = await hostCall("GET", "storage");
  } catch (e) {
    box.textContent = `Couldn't read this computer's storage: ${e.message}`;
    return;
  }
  renderHostStorage(box, s);
}
var diskName = (o) => `${o.model || "disk"} (${o.device}, ${fmtBytes(o.size)})`;
function renderHostStorage(box, s) {
  clear(box).append(el("h3", {}, "This computer"));
  const note = (text) => box.append(el("div", {}, text));
  if (s.persistent) {
    const p = s.persistence;
    note(`\u2705 Your files and settings are kept across reboots, on ${p.device}${p.free != null ? ` (${fmtBytes(p.free)} free of ${fmtBytes(p.size)})` : ""}.`);
    box.dataset.state = "persistent";
    return;
  }
  if (s.pending) {
    note(`\u{1F501} Storage is ready on ${s.pending.device}. Reboot to start keeping your files. Files from this session aren't copied over, so back up anything you need first (below).`);
    box.append(el("div", { class: "row" }, el("button", { type: "button", class: "primary", onclick: reboot }, "Reboot now")));
    box.dataset.state = "pending";
    return;
  }
  if (!s.live) {
    note("WOrS is running from a disk here, so your files are kept on it.");
    box.dataset.state = "installed";
    return;
  }
  box.dataset.state = "live";
  note("\u26A0\uFE0F Live session: your files and settings are in memory, and they are lost when you power off.");
  if (!s.options.length) {
    note(s.medium && s.medium.removable ? "This USB stick has no free space left after WOrS. Plug in another USB stick or disk to keep your files on, then open this tab again." : "There is nowhere to keep them yet. Plug in a USB stick or disk to keep your files on, then open this tab again.");
    return;
  }
  for (const o of s.options) {
    const free = o.mode === "free-space";
    const text = free ? `Use the ${fmtBytes(o.free)} of empty space on this USB stick, ${diskName(o)}. WOrS adds a partition there; nothing already on the stick changes.` : `Erase ${diskName(o)}${o.removable ? ", a removable disk," : ""} and keep your files there. Everything on it is deleted.`;
    const btn = el(
      "button",
      { type: "button", class: free ? "primary" : "danger", "data-device": o.device, "data-mode": o.mode },
      free ? "Keep my files on this stick" : `Erase ${o.device} and use it\u2026`
    );
    btn.onclick = () => enable(box, o);
    box.append(el("div", { class: "row" }, el("span", { class: "grow" }, text), btn));
  }
  note("After the next reboot WOrS starts fresh and keeps everything from then on, Wi-Fi networks included. Files from this session aren't copied over: back them up first.");
}
async function enable(box, o) {
  if (o.mode === "free-space") {
    if (!confirm(`Keep your files on this USB stick?

WOrS will add a ${fmtBytes(o.free)} partition labelled "persistence" in the empty space on ${diskName(o)}. Nothing already on the stick changes.

Then reboot, and your files and settings are kept from then on.`)) return;
  } else {
    const name = o.device.split("/").pop();
    const typed = prompt(`This ERASES EVERYTHING on ${diskName(o)}.

Type ${name} to erase it and keep your WOrS files there.`);
    if (typed === null) return;
    if (typed.trim() !== name) {
      alert(`You typed "${typed}", not "${name}", so nothing was erased.`);
      return;
    }
  }
  box.querySelectorAll("button").forEach((b) => {
    b.disabled = true;
  });
  box.append(el("div", { class: "muted" }, `Setting up ${o.device}\u2026 POST /_host/storage/enable. This can take a minute.`));
  try {
    await hostCall("POST", "storage/enable", { mode: o.mode, device: o.device, confirm_token: o.confirm_token });
  } catch (e) {
    box.append(el("div", { class: "error" }, `Couldn't set up ${o.device}: ${e.message}`));
    box.querySelectorAll("button").forEach((b) => {
      b.disabled = false;
    });
    return;
  }
  await loadHostStorage();
}

// apps/settings/settings.js
sdk_default.applyTheme("settings");
var $2 = (id) => document.getElementById(id);
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("nav button, section").forEach((x) => x.classList.remove("active"));
  b.classList.add("active");
  $2(b.dataset.tab).classList.add("active");
  b.setAttribute("aria-current", "page");
  document.querySelectorAll("nav button").forEach((x) => {
    if (x !== b) x.removeAttribute("aria-current");
  });
  if (b.dataset.tab === "storage") {
    loadStorage();
    loadHostStorage();
  }
  if (b.dataset.tab === "network") loadNetwork();
  if (b.dataset.tab === "updates") loadUpdates();
  if (loaders[b.dataset.tab]) loaders[b.dataset.tab]();
}));
var queue = Promise.resolve();
var pending = 0;
var serial = (fn) => {
  pending++;
  const run2 = () => Promise.resolve().then(fn).finally(() => {
    pending--;
  });
  return queue = queue.then(run2, run2);
};
function liveEditor(textarea, path, savedEl, after) {
  let timer = null;
  textarea.addEventListener("input", () => {
    clearTimeout(timer);
    savedEl.textContent = "Editing...";
    timer = setTimeout(() => serial(async () => {
      timer = null;
      try {
        await fs.write(path, textarea.value);
        savedEl.textContent = `Saved: PUT /fs${path} at ${(/* @__PURE__ */ new Date()).toLocaleTimeString()}`;
        if (after) after(textarea.value);
      } catch (e) {
        savedEl.textContent = `${e.status || ""} ${e.message}`;
      }
    }), 350);
  });
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      document.execCommand("insertText", false, "  ");
    }
  });
  return async () => {
    if (timer) return;
    const text = await fs.read(path).catch(() => "");
    if (!timer && textarea.value !== text) textarea.value = text;
  };
}
var loadUser = liveEditor($2("userCss"), "/etc/user.css", $2("userSaved"));
var loadKernel = liveEditor($2("kernelCss"), "/etc/kernel.css", $2("kernelSaved"), syncMode);
function syncMode(text) {
  const m = text.match(/--wapp-mode:\s*([a-z]+)/);
  const mode = m ? m[1] : "bundled";
  document.querySelectorAll("input[name=mode]").forEach((r) => {
    r.checked = r.value === mode;
  });
  $2("phoneMode").value = (text.match(PHONE_RE) || [])[1] || "auto";
}
var PHONE_RE = /--phone-mode:\s*([a-z]+)\s*;/;
$2("phoneMode").addEventListener("change", async () => {
  const v = $2("phoneMode").value;
  await editKernelCss((t) => PHONE_RE.test(t) ? t.replace(PHONE_RE, `--phone-mode: ${v};`) : t.replace(/:root\s*\{/, `:root {
  /* Phone mode: auto | on | off */
  --phone-mode: ${v};
`));
  $2("kernelSaved").textContent = v === "on" ? "Phone mode on. Your windows have been told to take turns." : v === "off" ? "Phone mode off. Windows everywhere, even where they don't fit." : "Phone mode is automatic: on for small touch screens, off for everything else.";
});
document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", async () => {
  await editKernelCss((t) => /--wapp-mode:\s*[a-z]+/.test(t) ? t.replace(/--wapp-mode:\s*[a-z]+/, `--wapp-mode: ${r.value}`) : t.replace(/:root\s*\{/, `:root {
  --wapp-mode: ${r.value};`));
  $2("kernelSaved").textContent = r.value === "shared" ? "Shared mode on. New app windows will share this kernel. Your apps are now 2.4 GB lighter and slightly sadder." : "Bundled mode on. Every app gets its own WOrS again, as nature intended.";
}));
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
async function seedThemes() {
  if (await fs.exists(THEMES_DIR)) return;
  await fs.mkdir(THEMES_DIR, { parents: true });
  for (const [name, css] of Object.entries(PRESETS)) await fs.write(sdk_default.themes.path(slugOf2(name)), makeTheme(name, css));
}
var slugOf2 = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "snippet";
var editing = null;
var previewFrom = null;
var say = (t) => {
  $2("themeSaved").textContent = t;
};
var undoToast = (msg, undo) => sdk_default.toast(msg, { title: "Settings", actions: [{ label: "Undo", action: undo }] });
async function useTheme(slug, name) {
  const before = await sdk_default.themes.switch(slug);
  say(slug ? `Using "${name}". One PUT /fs/etc/user.css.` : "No theme: just /etc/user.css.");
  undoToast(slug ? `Switched to the ${name} theme.` : "Switched off the theme.", () => fs.write("/etc/user.css", before));
  loadThemes();
}
function themeRow({ slug, name, path, active, author }) {
  const row = document.createElement("div");
  row.className = "theme";
  row.setAttribute("role", "listitem");
  row.dataset.theme = slug;
  row.setAttribute("aria-current", String(!!active));
  const label2 = document.createElement("span");
  label2.className = "theme-name";
  label2.textContent = name;
  if (active || author) {
    const sm = document.createElement("small");
    sm.textContent = [active && "in use", author && `by ${author}`].filter(Boolean).join(" \xB7 ");
    label2.append(sm);
  }
  row.append(label2);
  const btn = (text, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.setAttribute("aria-label", `${text} ${name}`);
    b.onclick = () => Promise.resolve(fn()).catch((e) => say(`${e.status || ""} ${e.message}`));
    row.append(b);
  };
  if (!path) {
    if (!active) btn("Use", () => useTheme("", name));
    return row;
  }
  if (!active) btn("Use", () => useTheme(slug, name));
  if (!active) btn("Preview", async () => {
    if (previewFrom === null) previewFrom = await fs.read("/etc/user.css").catch(() => "");
    await sdk_default.themes.switch(slug);
    $2("previewBar").hidden = false;
    $2("previewText").textContent = `Previewing ${name}. Everything you see is using it.`;
    loadThemes();
  });
  btn("Edit", () => editTheme(slug, name));
  btn("Duplicate", async () => {
    const copy = `${name} copy`;
    const to = await sdk_default.themes.freeSlug(copy);
    const css = await fs.read(path);
    await fs.write(sdk_default.themes.path(to), setThemeMeta(css, { ...themeMeta(css, slug), name: copy }));
    say(`Made "${copy}".`);
    await loadThemes();
    editTheme(to, copy);
  });
  btn("Rename", async () => {
    const next = await sdk_default.ask("New name for this theme:", name);
    if (!next || next === name) return;
    const to = await sdk_default.themes.freeSlug(next);
    const css = await fs.read(path);
    await fs.write(sdk_default.themes.path(to), setThemeMeta(css, { ...themeMeta(css, slug), name: next }));
    await editUserCss((u) => activeTheme(u) === slug ? setActiveTheme(u, to) : u);
    await fs.rm(path);
    if (editing === path) editing = sdk_default.themes.path(to);
    say(`Renamed to "${next}" (${sdk_default.themes.path(to)}).`);
    loadThemes();
  });
  btn("Export", async () => {
    const css = await fs.read(path);
    const assets = `${THEMES_DIR}/${slug}`;
    if (await fs.exists(assets)) {
      const entries = [{ name: `${slug}.css`, blob: new Blob([css], { type: "text/css" }) }];
      for (const f of await sdk_default.walk(assets)) entries.push({ name: f.path.slice(THEMES_DIR.length + 1), blob: await fs.readBlob(f.path) });
      sdk_default.download(await sdk_default.zip(entries), `${slug}.zip`);
    } else sdk_default.download(new Blob([css], { type: "text/css" }), `${slug}.css`);
    say(`Exported ${name}.`);
  });
  btn("Delete", async () => {
    const before = await fs.read("/etc/user.css").catch(() => "");
    if (active) await sdk_default.themes.switch("");
    const trashed = await sdk_default.trash(path);
    if (editing === path) {
      editing = null;
      $2("themeCss").value = "";
    }
    undoToast(`Moved the ${name} theme to the Trash.`, async () => {
      await sdk_default.restoreFromTrash(trashed);
      await fs.write("/etc/user.css", before);
    });
    say(`Moved ${path} to the Trash.`);
    loadThemes();
  });
  return row;
}
async function loadThemes() {
  await seedThemes();
  const list = await sdk_default.themes.list();
  const active = await sdk_default.themes.active();
  const rows = [themeRow({ slug: "", name: "No theme (just /etc/user.css)", active: !active })];
  for (const t of list) rows.push(themeRow({ ...t, active: t.slug === active }));
  $2("themeList").replaceChildren(...rows);
  if (!editing && active) editTheme(active, (list.find((t) => t.slug === active) || {}).name || active);
}
async function editTheme(slug, name) {
  editing = sdk_default.themes.path(slug);
  $2("themeEditTitle").textContent = `Edit ${name} (${editing})`;
  $2("themeCss").value = await fs.read(editing).catch(() => "");
}
var themeTimer = null;
$2("themeCss").addEventListener("input", () => {
  clearTimeout(themeTimer);
  const path = editing;
  if (!path) return;
  themeTimer = setTimeout(() => serial(async () => {
    themeTimer = null;
    await fs.write(path, $2("themeCss").value);
    say(`Saved: PUT /fs${path} at ${(/* @__PURE__ */ new Date()).toLocaleTimeString()}`);
  }), 350);
});
$2("keepPreview").onclick = () => {
  previewFrom = null;
  $2("previewBar").hidden = true;
  say("Kept.");
  loadThemes();
};
$2("endPreview").onclick = async () => {
  if (previewFrom !== null) await fs.write("/etc/user.css", previewFrom);
  previewFrom = null;
  $2("previewBar").hidden = true;
  loadThemes();
};
$2("newTheme").onclick = async () => {
  const name = await sdk_default.ask("Name your theme:", "My theme");
  if (!name) return;
  const slug = await sdk_default.themes.freeSlug(name);
  await fs.write(sdk_default.themes.path(slug), makeTheme(name, `/* ${name}: change anything. The Assistant's theming guide lists every --wors-* property. */
:root {
  --wors-accent: #ff4fb8;
}
`), { parents: true });
  await loadThemes();
  editTheme(slug, name);
  say(`Made ${sdk_default.themes.path(slug)}. Press Use to switch to it.`);
};
$2("importTheme").onclick = () => $2("importInput").click();
$2("importInput").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    let css;
    let assets = [];
    if (/\.zip$/i.test(f.name)) {
      const entries = await sdk_default.unzip(f);
      const main = entries.find((x) => /^[^/]+\.css$/.test(x.name));
      if (!main) throw new Error("that zip has no theme .css at its top level");
      css = await main.blob.text();
      assets = entries.filter((x) => x !== main && x.name.includes("/") && !x.name.endsWith("/"));
    } else css = await f.text();
    const name = themeMeta(css, f.name.replace(/\.(css|zip)$/i, "")).name;
    const slug = await sdk_default.themes.freeSlug(name);
    const old = assets.length ? assets[0].name.split("/")[0] : "";
    if (old && old !== slug) css = css.split(`${old}/`).join(`${slug}/`);
    await fs.write(sdk_default.themes.path(slug), setThemeMeta(css, themeMeta(css, name)), { parents: true });
    for (const a of assets) await fs.write(`${THEMES_DIR}/${slug}/${a.name.split("/").slice(1).join("/")}`, a.blob, { parents: true });
    say(`Imported "${name}" as ${sdk_default.themes.path(slug)}${assets.length ? ` with ${assets.length} files` : ""}. Press Use to switch to it.`);
    loadThemes();
  } catch (err) {
    say(`Import failed: ${err.message}`);
  }
};
$2("toThemes").onclick = (e) => {
  e.preventDefault();
  document.querySelector('nav button[data-tab="themes"]').click();
};
var SHELL_LABELS = {
  bottom: "Bottom",
  top: "Top",
  "36px": "Small",
  "46px": "Medium",
  "56px": "Large",
  list: "List",
  grid: "Grid of icons",
  "0px": "Square",
  "6px": "Slightly rounded",
  "10px": "Rounded",
  "16px": "Very rounded",
  none: "None",
  right: "Right",
  left: "Left",
  "minimize maximize close": "Minimize, maximize, close",
  "close minimize maximize": "Close, minimize, maximize",
  close: "Close only",
  show: "Show",
  hide: "Hide"
};
for (const [key, { values, label: label2 }] of Object.entries(SHELL_VARS)) {
  const row = document.createElement("div");
  row.className = "setting";
  row.innerHTML = "<span><b></b><small></small></span><select></select>";
  row.querySelector("b").textContent = label2;
  row.querySelector("small").textContent = `--wors-${key}`;
  const sel = row.querySelector("select");
  sel.id = `shell-${key}`;
  sel.setAttribute("aria-label", label2);
  for (const v of ["", ...values]) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v ? SHELL_LABELS[v] || "Soft" : "Theme's choice";
    sel.append(o);
  }
  sel.onchange = async () => {
    const value = sel.value;
    await editUserCss((css) => setShell(css, { ...readShell(css), [key]: value }));
    $2("shellSaved").textContent = `${label2}: ${sel.value ? sel.selectedOptions[0].textContent : "the theme's choice"}. Saved in /etc/user.css.`;
  };
  $2("shellCard").append(row);
}
function jsonEditor(textarea, path, parse2, format) {
  let timer = null;
  textarea.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => serial(async () => {
      timer = null;
      let text;
      try {
        text = format(textarea.value);
      } catch (e) {
        $2("shellSaved").textContent = `Not saved yet: ${e.message}`;
        return;
      }
      await fs.write(path, text, { parents: true });
      $2("shellSaved").textContent = `Saved: PUT /fs${path}`;
    }), 500);
  });
  return async () => {
    if (!timer) textarea.value = parse2(await fs.read(path).catch(() => ""));
  };
}
var loadStartup = jsonEditor(
  $2("startup"),
  STARTUP_FILE,
  (t) => parseStartup(t).join("\n"),
  (v) => JSON.stringify(v.split("\n").map((x) => x.trim()).filter(Boolean), null, 2) + "\n"
);
var loadShortcuts = jsonEditor($2("shortcuts"), SHORTCUTS_FILE, (t) => t || "{\n}\n", (v) => {
  JSON.parse(v || "{}");
  return v;
});
var readScripts = async () => {
  try {
    return await fs.readJson(SCRIPTS_FILE) || {};
  } catch {
    return {};
  }
};
async function loadSnippetList() {
  const files2 = (await fs.list(SNIPPETS_DIR).catch(() => [])).filter((e) => e.type !== "dir").map((e) => snippetInfo(e.name)).filter(Boolean);
  const approved = await readScripts();
  const rows = [];
  for (const sn of files2.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${SNIPPETS_DIR}/${sn.file}`;
    const title = sn.kind === "css" ? `${sn.name}.css` : sn.file;
    const row = document.createElement("div");
    row.className = "snippet";
    row.setAttribute("role", "listitem");
    const label2 = document.createElement("span");
    label2.className = "theme-name";
    label2.textContent = title;
    row.append(label2);
    let on2 = sn.on;
    if (sn.kind === "js") {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "code";
      row.append(tag);
      on2 = !!approved[sn.file];
      if (on2 && approved[sn.file] !== await sha256(await fs.read(path).catch(() => ""))) {
        on2 = false;
        label2.textContent += " (changed since you turned it on, so it is off)";
      }
    }
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Edit";
    edit.setAttribute("aria-label", `Edit ${title}`);
    edit.onclick = () => sdk_default.run("notepad", { path });
    const sw = document.createElement("input");
    sw.type = "checkbox";
    sw.className = "switch";
    sw.checked = !!on2;
    sw.setAttribute("aria-label", `${title} on`);
    sw.onchange = () => serial(async () => {
      if (sn.kind === "css") {
        await fs.move(path, `${SNIPPETS_DIR}/${sn.name}.css${sw.checked ? "" : ".off"}`);
      } else if (sw.checked) {
        const text = await fs.read(path);
        const ok = await sdk_default.confirm(`${sn.file} is JavaScript. Turned on, it runs in the WOrS shell now and every time you sign in, with full access to your files and apps. Only turn on code you wrote or trust.

${text.length > 600 ? text.slice(0, 600) + "\u2026" : text}`, { title: "Run this code?", ok: "Turn on and run", danger: true });
        if (!ok) {
          sw.checked = false;
          return;
        }
        const a = await readScripts();
        a[sn.file] = await sha256(text);
        await fs.write(SCRIPTS_FILE, JSON.stringify(a, null, 2) + "\n", { parents: true });
      } else {
        const a = await readScripts();
        delete a[sn.file];
        await fs.write(SCRIPTS_FILE, JSON.stringify(a, null, 2) + "\n", { parents: true });
        $2("shellSaved").textContent = `${sn.file} is off. Whatever it already did lasts until you sign in again.`;
      }
      loadSnippetList();
    });
    row.append(edit, sw);
    rows.push(row);
  }
  if (!rows.length) {
    const p = document.createElement("p");
    p.textContent = "No snippets yet.";
    rows.push(p);
  }
  $2("snippetList").replaceChildren(...rows);
}
async function newSnippet(kind) {
  const name = await sdk_default.ask(`Name the ${kind.toUpperCase()} snippet:`, kind === "css" ? "bigger-titles" : "hello");
  if (!name) return;
  const file = `${slugOf2(name)}.${kind}`;
  const path = `${SNIPPETS_DIR}/${file}`;
  if (!await fs.exists(path) && !await fs.exists(`${path}.off`)) {
    await fs.write(path, kind === "css" ? "/* A CSS snippet: loads after /etc/user.css, everywhere. */\n.wors-titlebar { height: 40px; }\n" : `// A JS snippet. It runs in the WOrS shell when you sign in, once you turn it on in Settings.
// \`document\` is the desktop and \`wors\` the window manager.
wors.toast('Hello from ${path}');
`, { parents: true });
  }
  await loadSnippetList();
  sdk_default.run("notepad", { path });
}
$2("newCssSnippet").onclick = () => newSnippet("css");
$2("newJsSnippet").onclick = () => newSnippet("js");
async function loadShellTab() {
  const mine = readShell(await fs.read("/etc/user.css").catch(() => ""));
  for (const key of Object.keys(SHELL_VARS)) $2(`shell-${key}`).value = mine[key] || "";
  await Promise.all([loadStartup(), loadShortcuts(), loadSnippetList()]);
}
async function loadAsk() {
  const level = readAsk(await fs.read("/etc/kernel.css").catch(() => ""));
  document.querySelectorAll("input[name=ask]").forEach((r) => {
    r.checked = r.value === level;
  });
}
document.querySelectorAll("input[name=ask]").forEach((r) => r.addEventListener("change", async () => {
  if (!ASK_LEVELS.includes(r.value)) return;
  await setKernel("assistant-ask", r.value, "What the Assistant asks about before doing it: everything | destructive | nothing");
  $2("askSaved").textContent = { everything: "The Assistant will ask before every change.", destructive: "The Assistant will ask only before things that can't be undone.", nothing: "The Assistant will just do it. (JS snippets still ask.)" }[r.value];
}));
var WP_RE = /\/\* wors:wallpaper \*\/[\s\S]*?\/\* \/wors:wallpaper \*\/\n?/;
$2("wallpaper").onclick = () => $2("wallpaperInput").click();
$2("wallpaperInput").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const ext = (f.name.split(".").pop() || "png").toLowerCase();
  const path = `/home/user/Pictures/wallpaper.${ext}`;
  await fs.write(path, f, { parents: true });
  await editUserCss((css) => `${css.replace(WP_RE, "")}/* wors:wallpaper */
:root { --wors-bg: url("${fs.url(path)}?v=${Date.now()}") center / cover no-repeat, #111; }
/* /wors:wallpaper */
`);
  $2("userSaved").textContent = `Wallpaper saved to ${path} and wired up in /etc/user.css.`;
};
$2("noWallpaper").onclick = async () => {
  await editUserCss((css) => css.replace(WP_RE, ""));
  $2("userSaved").textContent = "Wallpaper removed.";
};
var SECRETS_LIST = ".wors-secrets.json";
$2("backup").onclick = async () => {
  $2("backupInfo").textContent = "Walking the filesystem with GET requests\u2026";
  try {
    const withSecrets = $2("backupSecrets").checked;
    const found = await sdk_default.walk("/", { includeDirs: true });
    const all = found.filter((f) => f.type !== "dir");
    const files2 = all.filter((f) => withSecrets || !f.secret);
    const entries = [];
    for (const f of files2) entries.push({ name: f.path.slice(1), blob: await fs.readBlob(f.path) });
    const parents = new Set(found.map((f) => f.path.slice(0, f.path.lastIndexOf("/"))));
    for (const f of found) if (f.type === "dir" && !parents.has(f.path)) entries.push({ name: f.path.slice(1) + "/", blob: new Blob([]) });
    const secrets = files2.filter((f) => f.secret).map((f) => f.path);
    if (secrets.length) entries.push({ name: SECRETS_LIST, blob: new Blob([JSON.stringify(secrets, null, 2)]) });
    $2("backupInfo").textContent = `Compressing ${files2.length} files\u2026`;
    const blob = await sdk_default.zip(entries);
    sdk_default.download(blob, `wors-backup-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.zip`);
    const left = all.length - files2.length;
    $2("backupInfo").textContent = `Backed up ${files2.length} files (${sdk_default.fmtBytes(blob.size)})${left ? `, leaving out ${left} keys and tokens` : ""}.`;
  } catch (e) {
    $2("backupInfo").textContent = `${e.status || ""} ${e.message}`;
  }
};
$2("restoreBackup").onclick = () => $2("restoreInput").click();
$2("restoreInput").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (!confirm("Restore this backup? Files in it overwrite files with the same path. Other files are left alone.")) return;
  try {
    const damaged = [];
    let entries = await sdk_default.unzip(f, { dirs: true, damaged });
    if (damaged.includes(SECRETS_LIST)) throw new Error("its list of keys and tokens is damaged, and without it they would come back readable by any app. Nothing was restored.");
    const list = entries.find((x) => x.name === SECRETS_LIST);
    const secrets = new Set(list ? JSON.parse(await list.blob.text()) : []);
    entries = entries.filter((x) => x !== list);
    let n = 0;
    sdk_default.sudo(true);
    try {
      for (const x of entries) {
        const path = "/" + x.name.replace(/^\/+/, "");
        if (x.dir) {
          if (!await fs.exists(path)) await fs.mkdir(path, { parents: true });
          continue;
        }
        await fs.write(path, x.blob, { parents: true, secret: secrets.has(path) });
        if (++n % 10 === 0) $2("backupInfo").textContent = `Restored ${n}/${entries.length}\u2026`;
      }
    } finally {
      sdk_default.sudo(false);
    }
    $2("backupInfo").textContent = `Restored ${n} files.${damaged.length ? ` Damaged in this backup, and not restored: ${sdk_default.someOf(damaged)}.` : ""} Reboot to see everything.`;
  } catch (err) {
    $2("backupInfo").textContent = `Restore failed: ${err.message}`;
  }
};
async function loadStorage() {
  const j = await (await req("GET", "sys/meminfo")).json();
  $2("storageInfo").innerHTML = `Used: ${sdk_default.fmtBytes(j.storage.usedBytes)} of ${sdk_default.fmtBytes(j.storage.quotaBytes)}<br>Kernels: ${j.kernels.running} (${j.kernels.bundled} bundled inside apps)<br>Swap: 4 KB of cookies`;
  if (navigator.storage && navigator.storage.persisted) {
    $2("persistInfo").textContent = await navigator.storage.persisted() ? "The browser has agreed not to delete your files. Probably." : "The browser may delete your files if it runs low on space.";
  }
}
$2("persist").onclick = async () => {
  if (!navigator.storage || !navigator.storage.persist) return alert("This browser has no way to ask.");
  const ok = await navigator.storage.persist();
  $2("persistInfo").textContent = ok ? "Granted. Your files are now slightly more permanent." : "The browser said no.";
};
$2("reset").onclick = async () => {
  if (!confirm("Factory reset deletes every file on this machine, including anything you installed, and reboots.\n\nContinue?")) return;
  sdk_default.sudo(true);
  try {
    await req("POST", "sys/reset");
  } finally {
    sdk_default.sudo(false);
  }
};
$2("aboutText").innerHTML = `WOrS ${VERSION}, the <b>W</b>eb <b>O</b>pe<b>r</b>ating <b>S</b>ystem, by Elf Lord Studios.<br><br>
Kernel: <code>os/kernel.js</code>, running in QuickJS/WebAssembly through a service worker. Machine: <code>${sdk_default.esc(sdk_default.machine)}</code>.<br>
Executable support: ARMv4T Linux ELF (static or dynamic/PIE with an installed guest linker; ARM and Thumb, soft-float).<br>
Everything is a web app. We took that literally.`;
$2("openHome").onclick = () => sdk_default.run("browser", { url: base + "os/home.html" });
$2("openKernel").onclick = () => sdk_default.run("notepad", { path: "/boot/kernel.js" });
var edits = 0;
function editUserCss(fn) {
  edits++;
  return serial(async () => {
    const css = await fs.read("/etc/user.css").catch(() => "");
    const next = fn(css);
    if (next !== css) await fs.write("/etc/user.css", next);
    $2("userCss").value = next;
    return next;
  });
}
function editKernelCss(fn) {
  return serial(async () => {
    const css = await fs.read("/etc/kernel.css").catch(() => ":root {\n}\n");
    const next = fn(css);
    if (next !== css) await fs.write("/etc/kernel.css", next);
    $2("kernelCss").value = next;
    return next;
  });
}
var setKernel = (name, value, comment) => editKernelCss((css) => setCssVar(css, name, value, comment));
function editLook(fn) {
  edits++;
  return serial(async () => {
    const file = await sdk_default.themes.lookFile();
    const css = await fs.read(file).catch(() => "");
    const next = fn(css);
    if (next !== css) await fs.write(file, next);
    if (file === editing) $2("themeCss").value = next;
    return next;
  });
}
var pressed = (group, attr, value) => group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset[attr] === value)));
for (const [name, color] of ACCENTS) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "swatch";
  b.dataset.color = color;
  b.title = name;
  b.setAttribute("aria-label", name);
  b.style.background = color;
  b.addEventListener("click", async () => {
    const accent = color === ACCENTS[0][1] ? "" : color;
    await editLook((css) => setTheme(css, { ...readTheme(css), accent }));
    loadLook();
  });
  $2("accents").append(b);
}
$2("modeSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", async () => {
  await editLook((css) => setTheme(css, { ...readTheme(css), mode: b.dataset.mode }));
  loadLook();
}));
for (const [v, label2] of TEXT_SIZES) {
  const o = document.createElement("option");
  o.value = String(v);
  o.textContent = `${label2} (${Math.round(v * 100)}%)`;
  $2("textSize").append(o);
}
var saveA11y = (key, value) => editUserCss((css) => setA11y(css, { ...readA11y(css), [key]: value }));
$2("textSize").onchange = () => saveA11y("scale", +$2("textSize").value);
$2("contrast").onchange = () => saveA11y("contrast", $2("contrast").checked);
$2("motion").onchange = () => saveA11y("motion", $2("motion").checked);
async function loadLook() {
  const before = edits;
  const [css, look] = await serial(async () => {
    const userCss = await fs.read("/etc/user.css").catch(() => "");
    return [userCss, await fs.read(await sdk_default.themes.lookFile()).catch(() => "")];
  });
  if (edits !== before) return;
  const t = readTheme(look);
  $2("modeNote").hidden = !activeTheme(css);
  pressed($2("modeSeg"), "mode", t.mode);
  const accent = t.accent || ACCENTS[0][1];
  $2("accents").querySelectorAll(".swatch").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.color.toLowerCase() === accent.toLowerCase())));
  const a = readA11y(css);
  $2("textSize").value = String(a.scale);
  if ($2("textSize").value !== String(a.scale)) $2("textSize").value = "1";
  $2("contrast").checked = a.contrast;
  $2("motion").checked = a.motion;
}
async function loadTime() {
  const css = await fs.read("/etc/kernel.css").catch(() => "");
  pressed($2("clockSeg"), "v", getCssVar(css, "clock-format", "24h"));
  $2("clockSeconds").checked = getCssVar(css, "clock-seconds", "off") === "on";
  $2("clockDate").checked = getCssVar(css, "clock-date", "on") !== "off";
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
  }
  const off = -(/* @__PURE__ */ new Date()).getTimezoneOffset();
  $2("tzInfo").textContent = `${tz || "Your device's time zone"} (UTC${off >= 0 ? "+" : "\u2212"}${String(Math.floor(Math.abs(off) / 60)).padStart(2, "0")}:${String(Math.abs(off) % 60).padStart(2, "0")}). WOrS uses your device's.`;
}
$2("clockSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", async () => {
  await setKernel("clock-format", b.dataset.v, "Clock: 24h | 12h");
  pressed($2("clockSeg"), "v", b.dataset.v);
}));
$2("clockSeconds").onchange = () => setKernel("clock-seconds", $2("clockSeconds").checked ? "on" : "off", "Show seconds in the taskbar clock: on | off");
$2("clockDate").onchange = () => setKernel("clock-date", $2("clockDate").checked ? "on" : "off", "Show the date under the taskbar clock: on | off");
async function loadSound() {
  const css = await fs.read("/etc/kernel.css").catch(() => "");
  $2("sounds").checked = getCssVar(css, "system-sounds", "on") !== "off";
  $2("volume").value = getCssVar(css, "volume", "60");
  $2("dnd").checked = getCssVar(css, "do-not-disturb", "off") === "on";
}
$2("sounds").onchange = () => setKernel("system-sounds", $2("sounds").checked ? "on" : "off", "System sounds: on | off");
$2("volume").onchange = () => setKernel("volume", $2("volume").value, "System sound volume, 0-100");
$2("dnd").onchange = () => setKernel("do-not-disturb", $2("dnd").checked ? "on" : "off", "Do not disturb: notifications wait in the notification center. on | off");
$2("testSound").onclick = async () => {
  await sdk_default.notify("Test notification", "This is what notifications look like. And sound like.", "\u{1F514}");
  $2("soundSaved").textContent = $2("dnd").checked ? "Sent. Do not disturb is on, so it went straight to the notification center." : "Sent.";
};
async function loadDefaults() {
  const d = await sdk_default.defaults.get();
  const rows = Object.entries(d).sort(([a], [b]) => a.localeCompare(b));
  const body = $2("defaultsList");
  body.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="3" class="muted">No choices yet: every type opens with the app WOrS picks. Change one from a file's Properties.</td>`;
    body.append(tr);
  }
  for (const [ext, app] of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = '<td class="mono"></td><td></td><td><button type="button">Reset</button></td>';
    tr.children[0].textContent = "." + ext;
    tr.children[1].textContent = app;
    tr.querySelector("button").setAttribute("aria-label", `Reset .${ext}`);
    tr.querySelector("button").onclick = async () => {
      await sdk_default.defaults.set("x." + ext, "");
      loadDefaults();
    };
    body.append(tr);
  }
}
async function loadAppPerms() {
  const apart = await sdk_default.canIsolate();
  if (!apart) $2("appPermsHow").textContent = "WOrS Lite runs every app on one origin, so the apps you install can read and change all your files. The desktop app and bare metal keep each app to its own files, plus what you give it.";
  const rows = [];
  const apps = [];
  for (const e of await fs.list("/apps").catch(() => [])) {
    if (!e.name.endsWith(".wapp")) continue;
    const w = await fs.readJson("/apps/" + e.name).catch(() => null);
    const id = w && w.isolated && appId(w.entry);
    if (id) apps.push({ name: w.name, icon: w.icon || "\u{1F4E6}", id });
  }
  const row = (cells, button) => {
    const tr = document.createElement("tr");
    for (const c of cells) {
      const td3 = document.createElement("td");
      td3.textContent = c;
      tr.append(td3);
    }
    const td2 = document.createElement("td");
    if (button) td2.append(button);
    tr.append(td2);
    rows.push(tr);
  };
  if (!apps.length) row(["No installed apps. The apps WOrS comes with are part of the system and can use every file.", ""]);
  for (const app of apps.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = `/etc/grants/${app.id}.json`;
    const paths = (await fs.readJson(file).catch(() => ({}))).paths || {};
    const entries = Object.entries(paths);
    if (!entries.length) row([`${app.icon} ${app.name}`, apart ? "Only its own files" : "Everything (WOrS Lite)"]);
    for (const [path, mode] of entries) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Revoke";
      b.setAttribute("aria-label", `Revoke ${app.name}'s access to ${path}`);
      b.onclick = async () => {
        delete paths[path];
        await fs.write(file, JSON.stringify({ paths }, null, 2) + "\n");
        loadAppPerms();
      };
      row([`${app.icon} ${app.name}`, `${path} (${mode === "rw" ? "read and change" : "read"})`], b);
    }
  }
  $2("appPermsList").replaceChildren(...rows);
}
async function loadAbout() {
  const rows = [["WOrS", `${VERSION} (the Web Operating System)`], ["Machine", sdk_default.machine]];
  let host = "Browser tab (WOrS Lite)";
  try {
    const b = top.document.body.classList;
    host = b.contains("wors-electron") ? "Desktop app (Electron)" : b.contains("wors-bare-metal") ? "Bare metal (bootable image)" : host;
  } catch {
  }
  rows.push(["Runs on", host], ["Kernel", "os/kernel.js in QuickJS/WebAssembly, behind a service worker"]);
  try {
    const j = await (await req("GET", "sys/meminfo")).json();
    rows.push(["Storage", `${sdk_default.fmtBytes(j.storage.usedBytes)} used of ${sdk_default.fmtBytes(j.storage.quotaBytes)}`]);
    rows.push(["Kernels running", `${j.kernels.running} (${j.kernels.bundled} bundled inside apps)`]);
  } catch {
  }
  try {
    rows.push(["Processes", String((await sdk_default.proc.list()).length)]);
  } catch {
  }
  rows.push(["Processor", `${navigator.hardwareConcurrency || "?"} cores (borrowed from your browser)`]);
  rows.push(["Display", `${screen.width} \xD7 ${screen.height}${devicePixelRatio !== 1 ? ` at ${devicePixelRatio}\xD7` : ""}`]);
  rows.push(["Browser", navigator.userAgent]);
  rows.push(["Language", navigator.language || "unknown"]);
  const dl = $2("sysInfo");
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    dl.append(dt, dd);
  }
}
var loaders = { themes: loadThemes, shell: loadShellTab, assistantPrefs: loadAsk, appearance: loadLook, accessibility: loadLook, datetime: loadTime, sound: loadSound, defaults: loadDefaults, appPerms: loadAppPerms, about: loadAbout };
loadUser();
loadKernel().then(() => syncMode($2("kernelCss").value));
var startTab = document.querySelector(`nav button[data-tab="${sdk_default.args.tab}"]`) || document.querySelector('nav button[data-tab="appearance"]');
startTab.click();
sdk_default.on((m) => {
  if (m.type !== "fs-change" || m.machine !== sdk_default.machine) return;
  if (pending) return;
  const paths = [m.path, m.to];
  if (paths.includes("/etc/user.css")) loadUser();
  if (paths.includes("/etc/kernel.css")) loadKernel().then(() => syncMode($2("kernelCss").value));
  const themesChanged = paths.some((p) => p && (p === THEMES_DIR || p.startsWith(THEMES_DIR + "/")));
  if (themesChanged && editing && paths.includes(editing) && !themeTimer) fs.read(editing).then((t) => {
    if ($2("themeCss").value !== t) $2("themeCss").value = t;
  }, () => {
  });
  const shellChanged = paths.some((p) => p && (p.startsWith(SNIPPETS_DIR) || p === STARTUP_FILE || p === SHORTCUTS_FILE));
  if (paths.includes("/etc/user.css") || paths.includes("/etc/kernel.css") || themesChanged || shellChanged) {
    const a = document.querySelector("nav button.active");
    if (a && loaders[a.dataset.tab]) loaders[a.dataset.tab]();
  }
});
var AUTO_RE = /--auto-update:\s*([a-z]+)\s*;/;
var latestUpdate = null;
async function loadUpdates() {
  const css = await fs.read("/etc/kernel.css").catch(() => "");
  $2("autoUpdate").value = (css.match(AUTO_RE) || [])[1] || "notify";
  checkForUpdates();
}
async function checkForUpdates() {
  $2("updateInfo").textContent = "Checking\u2026  GET /sys/update";
  $2("installUpdate").hidden = true;
  $2("updateNotes").hidden = true;
  try {
    const u = await sdk_default.update.check();
    latestUpdate = u;
    const when = u.latest.published ? u.latest.published.slice(0, 10) : "unknown date";
    $2("updateInfo").textContent = `Running WOrS ${u.current} (${u.host}).
Latest release: ${u.latest.tag}, ${when}.
${u.available ? "426 Upgrade Required: an update is available." : "200 OK: you are up to date."}`;
    $2("installUpdate").hidden = !u.available || !u.canInstall;
    $2("installUpdate").textContent = `Install ${u.latest.tag}`;
    if (u.available && u.latest.notes) {
      $2("updateNotes").hidden = false;
      $2("updateNotes").textContent = u.latest.notes;
    }
    let electron = false;
    try {
      electron = top.document.body.classList.contains("wors-electron");
    } catch {
    }
    $2("updateHostNote").textContent = u.host === "browser" ? 'This is WOrS Lite: it runs whatever the website serves, so "installing" just fetches the newest kernel from it.' : electron ? "In the desktop app, updates are downloaded into the app data folder and used from the next reboot. This updates WOrS, not the Electron app around it." : "On bare metal, updates are downloaded into /var/lib/wors. On the live USB that lives in memory, so it lasts until you power off, unless Settings > Storage keeps your files.";
  } catch (e) {
    $2("updateInfo").textContent = `Couldn't check: ${e.message}`;
  }
}
$2("checkUpdate").onclick = checkForUpdates;
$2("installUpdate").onclick = async () => {
  $2("installUpdate").disabled = true;
  $2("updateInfo").textContent += "\nInstalling\u2026  POST /sys/update (sudo)";
  try {
    const r = await sdk_default.update.install(latestUpdate && latestUpdate.latest.tag);
    $2("updateInfo").textContent += `
${r.note || "Installed."}`;
    $2("installUpdate").hidden = true;
    $2("rebootUpdate").hidden = !r.reboot;
  } catch (e) {
    $2("updateInfo").textContent += `
Failed: ${e.message}`;
  } finally {
    $2("installUpdate").disabled = false;
  }
};
$2("rebootUpdate").onclick = () => window.top.wors ? window.top.wors.reboot() : window.top.location.reload();
$2("autoUpdate").onchange = async () => {
  const v = $2("autoUpdate").value;
  await editKernelCss((css) => AUTO_RE.test(css) ? css.replace(AUTO_RE, `--auto-update: ${v};`) : css.replace(/:root\s*\{/, `:root {
  /* Updates: notify | install | off */
  --auto-update: ${v};
`));
};

})().catch(error => console.error('WOrS application failed', error));
