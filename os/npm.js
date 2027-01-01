/*
 * npm, for WOrS: apt for a web operating system.
 *
 * Packages come from the real npm registry (it sends CORS headers, bless it),
 * as the real tarballs, checked against the registry's sha512 integrity, and
 * unpacked into /node_modules in the WOrS filesystem.
 *
 *   - Libraries stay in /node_modules. GET node_modules/<pkg> is a kernel route
 *     that redirects to the file `import x from '<pkg>'` means, so a WOrS app
 *     can `import confetti from '/node_modules/canvas-confetti'`.
 *   - Web apps (a "wors" field in package.json, or an index.html at the top)
 *     also get a .wapp in /apps, so they're on the desktop. docs/npm.md says how
 *     to publish one.
 *
 * Errors are HTTP status codes, like everything else here: 404 for a package
 * that doesn't exist, 416 Range Not Satisfiable for a version that doesn't,
 * 422 when a tarball fails its integrity check, 501 for things only Node does.
 */

import { fs, prefix, fmtBytes, uninstall as uninstallApp } from './sdk.js';

export const WORLD = '/var/lib/npm/world.json';
export const ROOT = '/node_modules';
const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';

const STATUS = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict', 416: 'Range Not Satisfiable', 422: 'Unprocessable Content', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable' };
const fail = (status, message) => Object.assign(new Error(message), { status, statusText: STATUS[status] || '' });

/* ---------------------------------------------------------------- semver */

const FULL = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL = /^v?(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const ver = (major, minor, patch, pre = []) => ({ major, minor, patch, pre });

function parse(v) {
  const m = FULL.exec(String(v).trim());
  return m && ver(+m[1], +m[2], +m[3], m[4] ? m[4].split('.') : []);
}
function partial(s) {
  const m = PARTIAL.exec(s);
  if (!m) return null;
  const n = (x) => (x === undefined || /^[xX*]$/.test(x) ? null : +x);
  return ver(n(m[1]), n(m[2]), n(m[3]), m[4] ? m[4].split('.') : []);
}
const fill = (p) => ver(p.major ?? 0, p.minor ?? 0, p.patch ?? 0, p.pre);

export function compare(a, b) {
  if (typeof a === 'string') a = parse(a);
  if (typeof b === 'string') b = parse(b);
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] - b[k];
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; ; i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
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
    out.push(['>=', fill(lo)]);
    if (hi.major === null) return out;
    if (hi.minor === null) out.push(['<', ver(hi.major + 1, 0, 0)]);
    else if (hi.patch === null) out.push(['<', ver(hi.major, hi.minor + 1, 0)]);
    else out.push(['<=', hi]);
    return out;
  }
  for (const token of range.replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, '$1').split(/\s+/).filter(Boolean)) {
    const m = /^(>=|<=|>|<|=|\^|~>?|)(.*)$/.exec(token);
    const op = m[1], p = partial(m[2]);
    if (!p) throw fail(400, `invalid range: ${range}`);
    if (p.major === null) { if (op === '<' || op === '>') out.push(['<', ver(0, 0, 0)]); continue; }
    const full = p.minor !== null && p.patch !== null;
    const next = p.minor === null ? ver(p.major + 1, 0, 0) : ver(p.major, p.minor + 1, 0);
    if (op === '^') {
      const hi = p.major > 0 || p.minor === null ? ver(p.major + 1, 0, 0)
        : p.minor > 0 || p.patch === null ? ver(0, p.minor + 1, 0) : ver(0, 0, p.patch + 1);
      out.push(['>=', fill(p)], ['<', hi]);
    } else if (op === '~' || op === '~>') out.push(['>=', fill(p)], ['<', next]);
    else if (op === '>') out.push(full ? ['>', p] : ['>=', next]);
    else if (op === '>=') out.push(['>=', fill(p)]);
    else if (op === '<') out.push(['<', fill(p)]);
    else if (op === '<=') out.push(full ? ['<=', p] : ['<', next]);
    else out.push(...(full ? [['=', p]] : [['>=', fill(p)], ['<', next]]));
  }
  return out;
}

export function satisfies(version, range = '*') {
  const v = parse(version);
  if (!v) return false;
  return String(range).split('||').some((part) => {
    const cs = comparators(part.trim() || '*');
    // Prereleases only match a range that names a prerelease of the same version.
    if (v.pre.length && !cs.some(([, c]) => c.pre.length && c.major === v.major && c.minor === v.minor && c.patch === v.patch)) return false;
    return cs.every(([op, c]) => {
      const d = compare(v, c);
      return op === '>=' ? d >= 0 : op === '>' ? d > 0 : op === '<' ? d < 0 : op === '<=' ? d <= 0 : d === 0;
    });
  });
}

/* -------------------------------------------------------------- registry */

const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** "left-pad", "left-pad@^1", "@scope/pkg@latest" -> { name, range } */
export function parseSpec(spec) {
  spec = String(spec).trim();
  const at = spec.lastIndexOf('@');
  const name = at > 0 ? spec.slice(0, at) : spec;
  const range = at > 0 ? spec.slice(at + 1) || 'latest' : 'latest';
  if (!NAME.test(name)) {
    if (/^(https?:|git[+:]|github:|file:|\.{0,2}\/)/.test(spec)) throw fail(501, `${spec}: WOrS installs from the registry only. (It has fetch(), not git.)`);
    throw fail(400, `${spec}: not a valid package name`);
  }
  if (/^(https?:|git[+:]|github:|file:|npm:)/.test(range)) throw fail(501, `${spec}: WOrS installs from the registry only`);
  return { name, range };
}

export async function registry() {
  try {
    const m = /^\s*registry\s*=\s*(\S+)/m.exec(await fs.read('/etc/npmrc'));
    if (m) return m[1].endsWith('/') ? m[1] : m[1] + '/';
  } catch { /* no /etc/npmrc: the default */ }
  return DEFAULT_REGISTRY;
}

async function get(url, what, init = {}) {
  let r;
  // The registry rate-limits bursts (a big install is hundreds of requests),
  // and its 429 has no CORS header, so the browser reports "Failed to fetch".
  // Back off and try again before believing it's down.
  for (let attempt = 0; ; attempt++) {
    try {
      r = await fetch(url, { cache: 'no-store', ...init });
      if ((r.status !== 429 && r.status < 500) || attempt >= 4) break;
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
    const url = ctx.registry + name.replace('/', '%2f');
    // The abbreviated document: everything install needs, much smaller.
    ctx.packuments.set(name, get(url, `'${name}'`, { headers: { Accept: 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8' } }).then((r) => r.json()));
  }
  return ctx.packuments.get(name);
}

export function pickVersion(doc, range) {
  const tags = doc['dist-tags'] || {};
  const versions = doc.versions || {};
  if (tags[range] && versions[tags[range]]) return versions[tags[range]];
  if (versions[range]) return versions[range];
  if (tags.latest && versions[tags.latest] && satisfies(tags.latest, range)) return versions[tags.latest];
  const best = Object.keys(versions).filter((v) => satisfies(v, range)).sort(compare).pop();
  if (!best) throw fail(416, `no version of ${doc.name} satisfies '${range}' (latest is ${tags.latest || 'nothing'})`);
  return versions[best];
}

/* ------------------------------------------------------------------ tar */

const td = new TextDecoder();

/**
 * Unpack a .tgz. The bytes stay in Blobs, sliced per file, so in a WOrS app
 * only the 512-byte tar headers cross into the QuickJS VM, not the package.
 */
export async function untgz(tgz) {
  const tar = await new Response(tgz.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  const files = [];
  let off = 0, longName = null, paxPath = null;
  while (off + 512 <= tar.size) {
    const h = new Uint8Array(await tar.slice(off, off + 512).arrayBuffer());
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => { const s = td.decode(h.subarray(a, b)); const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z); };
    const size = parseInt(str(124, 136).trim() || '0', 8) || 0;
    const type = h[156];
    const data = off + 512;
    off = data + Math.ceil(size / 512) * 512;
    if (type === 76 /* L */) { longName = (await tar.slice(data, data + size).text()).replace(/\0[\s\S]*$/, ''); continue; }
    if (type === 120 /* x */) { const m = /\d+ path=([^\n]*)\n/.exec(await tar.slice(data, data + size).text()); paxPath = m ? m[1] : null; continue; }
    if (type === 103 /* g */) continue;
    let name = str(0, 100);
    const ustarPrefix = str(345, 500);
    if (ustarPrefix) name = `${ustarPrefix}/${name}`;
    if (paxPath) name = paxPath; else if (longName) name = longName;
    paxPath = longName = null;
    if (type !== 0 && type !== 48 /* 0 */ && type !== 55 /* 7 */) continue; // dirs, links, devices
    files.push({ name, blob: tar.slice(data, data + size) });
  }
  return files;
}

/** A Blob's "sha512-…". Throws if this page can't work one out. */
export async function sha512(blob) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw fail(501, "there's no SubtleCrypto here (not a secure context), so nothing can be checked");
  // Hashed on the host side, as in verify().
  const digest = new Uint8Array(await blob.arrayBuffer().then(subtle.digest.bind(subtle, 'SHA-512')));
  return `sha512-${btoa(String.fromCharCode(...digest))}`;
}

async function verify(blob, dist, name) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  const sri = String(dist.integrity || '').split(/\s+/).find((s) => s.startsWith('sha512-'));
  if (!subtle) return 'unchecked (no SubtleCrypto here: not a secure context)';
  if (!sri && !dist.shasum) return 'unchecked (the registry sent no checksum)';
  const algo = sri ? 'SHA-512' : 'SHA-1';
  // Hash on the host side: the bytes go straight from the Blob to SubtleCrypto
  // and only the 64-byte digest comes back, even inside the QuickJS VM.
  const digest = new Uint8Array(await blob.arrayBuffer().then(subtle.digest.bind(subtle, algo)));
  let ok;
  if (sri) ok = btoa(String.fromCharCode(...digest)) === sri.slice(7);
  else ok = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('') === dist.shasum;
  if (!ok) throw fail(422, `${name}: integrity check failed. The tarball is not what the registry promised. Not installing it.`);
  return algo.toLowerCase();
}

/* -------------------------------------------------------------- install */

async function readPkg(dir) { try { return JSON.parse(await fs.read(`${dir}/package.json`)); } catch { return null; } }
async function readWorld() { try { return { explicit: {}, added: {}, ...JSON.parse(await fs.read(WORLD)) }; } catch { return { explicit: {}, added: {} }; } }
const writeWorld = (w) => fs.write(WORLD, JSON.stringify(w, null, 2), { parents: true });

// "npm:real-name@range": an alias. The package is installed under the alias's name.
const unalias = (range) => (String(range).startsWith('npm:') ? parseSpec(range.slice(4)) : null);

/** fs.write, again if the service worker was restarted under it (a big install is thousands of writes). */
async function writeHard(path, blob) {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.write(path, blob, { parents: true }); } catch (e) {
      if (e.status || attempt >= 3) throw e; // a real answer from the kernel: don't argue with it
      await new Promise((ok) => setTimeout(ok, 300 * 2 ** attempt));
    }
  }
}

async function place(ctx, name, range, root, top) {
  const dir = `${root}/${name}`;
  const alias = unalias(range);
  if (alias) range = alias.range;
  // Pinned: this exact version or nothing, and whatever is there already is replaced, not trusted.
  const pin = ctx.pins && ctx.pins[name];
  if (ctx.pins && !(pin && !alias && pin.version === range)) throw fail(422, `${name}@${range} isn't on the list of packages to install. Not installing it.`);
  const doc = await packument(ctx, alias ? alias.name : name);
  if (pin && !(doc.versions && doc.versions[pin.version])) throw fail(404, `${name}@${pin.version} is no longer in the registry`);
  const v = pickVersion(doc, range);
  const existing = await readPkg(dir);
  if (existing && !pin && (existing.version === v.version || (!top && satisfies(existing.version, range)))) {
    ctx.claimed.set(dir, existing.version);
    return { name, version: existing.version, dir, pkg: existing, fresh: false };
  }
  ctx.claimed.set(dir, v.version);
  const dist = v.dist || {};
  if (!dist.tarball) throw fail(502, `${name}@${v.version} has no tarball`);
  // The person was told which server this comes from, so it can't send us to another.
  if (pin && new URL(dist.tarball).origin !== new URL(ctx.registry).origin) throw fail(502, `${name}@${v.version}: the registry points to another server, ${new URL(dist.tarball).host}. Not downloading it.`);
  ctx.log(`GET ${dist.tarball}`);
  const tgz = await (await get(dist.tarball, `${name}@${v.version}`)).blob();
  const checked = await verify(tgz, dist, `${name}@${v.version}`);
  if (pin && await sha512(tgz) !== pin.integrity) throw fail(422, `${name}@${v.version} isn't the copy WOrS checked: its sha512 is different. Not installing it.`);
  const files = await untgz(tgz);
  if (existing) await fs.rm(dir, { recursive: true });
  let pkg = null;
  for (const f of files) {
    // Tarballs keep everything in one top folder (usually "package/").
    const rel = f.name.replace(/^\/*[^/]+\//, '');
    if (!rel || rel.split('/').includes('..')) continue;
    await writeHard(`${dir}/${rel}`, f.blob);
    if (rel === 'package.json') pkg = JSON.parse(await f.blob.text());
  }
  pkg = pkg || { name, version: v.version };
  ctx.added.push({ name, version: v.version, dir, size: tgz.size, integrity: checked });
  ctx.log(`+ ${name}@${v.version}  ${fmtBytes(tgz.size)}  integrity: ${checked}${v.deprecated ? `  (deprecated: ${v.deprecated})` : ''}`);
  // A site that ships its build (dist/index.html and friends, no "wors" field)
  // already has its dependencies bundled in. Installing them again would be
  // hundreds of packages for nothing, so don't.
  const rels = new Set(files.map((f) => f.name.replace(/^\/*[^/]+\//, '')));
  const built = top && !pkg.wors && !rels.has('index.html') && APP_DIRS.slice(1).some((d) => d !== 'public/' && rels.has(`${d}index.html`));
  if (built && (Object.keys(v.dependencies || {}).length || Object.keys(v.peerDependencies || {}).length)) {
    ctx.log(`  ${name} ships a built site, with its dependencies bundled in: not installing them`);
    return { name, version: v.version, dir, pkg, fresh: true };
  }
  if (pin && pin.complete) return { name, version: v.version, dir, pkg, fresh: true };
  // Peer dependencies too, as npm 7+ does: a React component library needs React.
  const optionalPeer = (d) => v.peerDependenciesMeta && v.peerDependenciesMeta[d] && v.peerDependenciesMeta[d].optional;
  const peers = Object.entries(v.peerDependencies || {}).filter(([d]) => !optionalPeer(d) && !(v.dependencies && d in v.dependencies));
  for (const [dep, depRange] of [...Object.entries(v.dependencies || {}), ...peers]) {
    const topDir = `${ctx.root}/${dep}`;
    const claimed = ctx.claimed.get(topDir) || (await readPkg(topDir))?.version;
    if (claimed && satisfies(claimed, unalias(depRange)?.range || depRange)) continue;
    // Flat like npm 3+: at the top if that spot is free, nested if it's taken.
    await place(ctx, dep, depRange, claimed ? `${dir}/node_modules` : ctx.root, false);
  }
  return { name, version: v.version, dir, pkg, fresh: true };
}

const slugOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';

/**
 * Sites built for the root of a domain say src='/assets/app.js'. In WOrS the
 * page lives in /node_modules/<pkg>/dist/, so "/" is the wrong place. Point
 * every root-relative reference that names a file the package has back at
 * the package.
 */
async function rootRelative(file) {
  const html = await fs.read(file);
  const here = file.slice(0, file.lastIndexOf('/'));
  const refs = new Set();
  for (const m of html.matchAll(/\b(?:src|href|content)=["'](\/(?!\/)[^"'?#]*)/gi)) refs.add(m[1]);
  const ours = new Set();
  for (const ref of refs) if (ref !== '/' && await fs.exists(here + ref)) ours.add(ref);
  const out = html.replace(/\b((?:src|href|content)=["'])(\/(?!\/)[^"'?#]*)/gi, (m, attr, ref) => (ours.has(ref) ? `${attr}.${ref}` : m));
  if (out !== html) await fs.write(file, out);
}

/** Find the .wapp an npm package installed, if any. */
async function appFor(name) {
  for (const e of await fs.list('/apps').catch(() => [])) {
    if (!e.name.endsWith('.wapp')) continue;
    try { const w = await fs.readJson(`/apps/${e.name}`); if (w.npm && w.npm.replace(/@[^@]*$/, '') === name) return `/apps/${e.name}`; } catch { /* skip */ }
  }
  return null;
}

/*
 * Most web apps on npm never heard of WOrS: they just ship their built site,
 * at the top or in a build folder. These are where to look, best first.
 */
export const APP_DIRS = ['', 'dist/', 'build/', 'public/', 'www/', 'app/', 'site/', 'out/'];

/** The page a package's file list suggests running, or null. paths: 'dist/index.html' style, or with a leading slash. */
export function appEntryIn(paths) {
  const have = new Set([...paths].map((p) => String(p).replace(/^\/+/, '')));
  for (const d of APP_DIRS) if (have.has(`${d}index.html`)) return `${d}index.html`;
  return null;
}

/** Source, not a build: a page that only works after a bundler has been at it. */
const UNBUILT = /%PUBLIC_URL%|<script[^>]+src=["'][^"']*\.(tsx?|jsx|vue|svelte)["']|<script[^>]+src=["']\/?src\/main\.[jt]s["']/i;

/** An import map with addresses relative to the page at `file`, so it holds on the app's own origin too. */
function relativeMap(map, file) {
  const up = '../'.repeat(file.split('/').length - 1);
  const rel = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => f(k, v)));
  const at = (u) => (u.startsWith(prefix) ? up + u.slice(prefix.length) : u);
  const out = { imports: rel(map.imports, (k, v) => [k, at(v)]) };
  if (map.scopes) out.scopes = rel(map.scopes, (k, v) => [at(k), rel(v, (n, u) => [n, at(u)])]);
  return out;
}

/** If a package is a web app, put it on the desktop. Returns the .wapp path, or null for a library. */
async function makeApp(pkg, dir) {
  let w = pkg.wors;
  if (w === true) w = {};
  if (typeof w === 'string') w = { entry: w };
  if (!w || typeof w !== 'object') {
    // No "wors" field: a built site in a usual place still counts.
    let found = null;
    for (const d of APP_DIRS) {
      const p = `${dir}/${d}index.html`;
      if (await fs.exists(p) && !UNBUILT.test(await fs.read(p))) { found = `${d}index.html`; break; }
    }
    if (!found) return null;
    w = { entry: found };
  }
  const entry = String(w.entry || 'index.html').replace(/^\.?\/+/, '');
  if (!(await fs.exists(`${dir}/${entry}`))) throw fail(422, `${pkg.name}'s package.json says its WOrS entry is ${entry}, and the package has no such file`);
  if (/\.html?$/i.test(entry)) await rootRelative(`${dir}/${entry}`);
  const appName = String(w.name || pkg.name);
  const path = (await appFor(pkg.name)) || `/apps/${slugOf(appName)}.wapp`;
  const other = await fs.readJson(path).catch(() => null);
  if (other && !other.npm) throw fail(409, `${path} already exists and wasn't installed by npm. Uninstall ${other.name} first.`);
  // Bare imports in the app (import x from 'its-dependency', and whatever that
  // imports) resolve through the kernel's node_modules route, with an import
  // map we add to its page.
  const deps = Object.keys(pkg.dependencies || {});
  if (deps.length && /\.html?$/i.test(entry)) {
    const file = `${dir}/${entry}`;
    const html = await fs.read(file);
    if (!/type=["']?importmap/i.test(html)) {
      const tag = `<script type="importmap">${JSON.stringify(relativeMap(await importMap(), file))}</script>`;
      await fs.write(file, /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`) : tag + '\n' + html);
    }
  }
  const bundled = !/--wapp-mode:\s*shared/.test(await fs.read('/etc/kernel.css').catch(() => ''));
  const wapp = {
    name: appName, icon: String(w.icon || '📦'), entry: `fs:${dir}/${entry}`, bundled, isolated: true,
    size: bundled ? '2.4 GB (node_modules not included)' : 'see node_modules',
    npm: `${pkg.name}@${pkg.version}`, description: pkg.description || '', installed: new Date().toISOString(),
  };
  await fs.write(path, JSON.stringify(wapp, null, 2));
  return path;
}

/**
 * npm install. specs: ["left-pad", "is-odd@^3"]. Resolves to
 * { added: [{name, version, dir}], packages: [{name, version, dir, app}] }.
 *
 * pins: { name: { version, integrity, complete } } installs only what's listed,
 * at that exact version, if its sha512 matches ours as well as the registry's.
 * `complete` says the package needs no dependencies. One that isn't pinned is
 * refused. Nothing pinned becomes an app.
 */
export async function install(specs, { log = () => {}, pins = null } = {}) {
  if (typeof specs === 'string') specs = [specs];
  if (!specs.length) throw fail(400, 'usage: npm install <package>[@version] ...');
  const t0 = performance.now();
  const ctx = { registry: await registry(), packuments: new Map(), claimed: new Map(), added: [], log, root: ROOT, pins };
  const world = await readWorld();
  const packages = [];
  for (const spec of specs) {
    const { name, range } = parseSpec(spec);
    const placed = await place(ctx, name, range, ROOT, true);
    const app = pins ? null : await makeApp(placed.pkg, placed.dir);
    world.explicit[name] = { version: placed.version, range: range === 'latest' ? `^${placed.version}` : range, ...(app ? { app } : {}) };
    packages.push({ name, version: placed.version, dir: placed.dir, app, fresh: placed.fresh });
  }
  for (const a of ctx.added) if (a.dir.split('/node_modules/').length === 2) world.added[a.name] = a.version;
  await writeWorld(world);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  log(ctx.added.length ? `added ${ctx.added.length} package${ctx.added.length === 1 ? '' : 's'} in ${secs}s` : `up to date in ${secs}s`);
  return { added: ctx.added, packages };
}

/**
 * npm install, in a project: every dependency (and devDependency, unless dev is
 * false) in <dir>/package.json, into <dir>/node_modules, as npm does. Nothing goes
 * on the desktop and the world file isn't touched: the project owns these.
 * Optional dependencies are skipped (they're mostly native binaries, which WOrS
 * can't run), and so are install scripts, as everywhere in WOrS.
 */
export async function installProject(dir, { log = () => {}, dev = true } = {}) {
  const pkg = await readPkg(dir);
  if (!pkg) throw fail(404, `no package.json in ${dir}. Name a package to install it for everyone: npm install <pkg>`);
  const t0 = performance.now();
  const root = `${dir}/node_modules`;
  const ctx = { registry: await registry(), packuments: new Map(), claimed: new Map(), added: [], log, root };
  const wanted = { ...(pkg.dependencies || {}), ...(dev ? pkg.devDependencies || {} : {}) };
  const packages = [];
  for (const [name, range] of Object.entries(wanted)) {
    const placed = await place(ctx, name, range, root, true);
    packages.push({ name, version: placed.version, dir: placed.dir, fresh: placed.fresh });
  }
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  log(ctx.added.length ? `added ${ctx.added.length} package${ctx.added.length === 1 ? '' : 's'} to ${root} in ${secs}s` : `up to date in ${secs}s`);
  return { added: ctx.added, packages };
}

/** Top-level packages in /node_modules, with what's in the world file. */
export async function ls() {
  const world = await readWorld();
  const out = [];
  const names = [];
  for (const e of await fs.list(ROOT).catch(() => [])) {
    if (e.type !== 'dir' || e.name.startsWith('.')) continue;
    if (e.name.startsWith('@')) for (const s of await fs.list(`${ROOT}/${e.name}`).catch(() => [])) names.push(`${e.name}/${s.name}`);
    else names.push(e.name);
  }
  for (const name of names) {
    const pkg = await readPkg(`${ROOT}/${name}`);
    if (!pkg) continue;
    out.push({ name, version: pkg.version, description: pkg.description || '', explicit: !!world.explicit[name], app: world.explicit[name]?.app || null, dependencies: pkg.dependencies || {} });
  }
  return out;
}

/** npm uninstall, plus any dependency nothing needs any more. */
export async function uninstall(names, { log = () => {} } = {}) {
  if (typeof names === 'string') names = [names];
  if (!names.length) throw fail(400, 'usage: npm uninstall <package> ...');
  const world = await readWorld();
  const removed = [];
  for (const name of names) {
    const { name: n } = parseSpec(name);
    if (!(await fs.exists(`${ROOT}/${n}`))) throw fail(404, `${n} is not installed`);
    const app = world.explicit[n]?.app || (await appFor(n));
    if (app) await uninstallApp(app).catch(() => {});
    await fs.rm(`${ROOT}/${n}`, { recursive: true });
    delete world.explicit[n]; delete world.added[n];
    removed.push(n);
    log(`- ${n}${app ? ` (and ${app})` : ''}`);
  }
  // Prune: dependencies npm added that no remaining package needs.
  const needed = new Set();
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
    await fs.rm(`${ROOT}/${n}`, { recursive: true }).catch(() => {});
    delete world.added[n];
    removed.push(n);
    log(`- ${n} (nothing needs it now)`);
  }
  await writeWorld(world);
  log(`removed ${removed.length} package${removed.length === 1 ? '' : 's'}`);
  return { removed };
}

/** npm search, from the registry's search API. */
export async function search(text, { size = 20 } = {}) {
  if (!String(text || '').trim()) throw fail(400, 'usage: npm search <words>');
  const r = await get(`${await registry()}-/v1/search?text=${encodeURIComponent(text)}&size=${size}`, `search '${text}'`);
  return ((await r.json()).objects || []).map((o) => ({
    name: o.package.name, version: o.package.version, description: o.package.description || '', keywords: o.package.keywords || [],
  }));
}

/*
 * Finding apps. Hardly anything on npm says "wors-app" yet, so look at what
 * packages contain instead: jsDelivr lists any npm package's files (with CORS),
 * and a package with a built index.html is a web app WOrS can run, whatever
 * its author meant it for. Without words, the curated list of npm apps WOrS
 * has been checked against comes first.
 */
export const KNOWN_APPS = [
  // Checked by scripts/npm-survey.mjs --apps: installs, opens, works from /node_modules.
  { name: '@jeremyckahn/farmhand', title: 'Farmhand', icon: '🧑‍🌾', note: 'A farming game. Plant, harvest, sell, repeat.' },
];
const LISTING = 'https://data.jsdelivr.com/v1/packages/npm/';

/** The files in a published package, from jsDelivr. */
export async function files(name, version = 'latest') {
  const r = await get(`${LISTING}${name}@${version}?structure=flat`, `jsDelivr's list of ${name}'s files`);
  return ((await r.json()).files || []).map((f) => f.name);
}

/**
 * Search npm for things WOrS can run as apps. Resolves to
 * [{ name, version, description, entry, why }], where why is 'wors' (made for
 * WOrS), 'checked' (on WOrS's list of npm apps that work) or 'page' (ships a
 * built web page; untested, but probably).
 */
export async function discover(text = '', { size = 40, onProgress = () => {} } = {}) {
  const words = String(text || '').trim();
  const reg = await registry();
  if (reg !== DEFAULT_REGISTRY) throw fail(501, `finding apps reads jsDelivr's copy of the public registry, and /etc/npmrc points at ${reg}. Use npm search.`);
  const known = new Map(KNOWN_APPS.map((k) => [k.name, k]));
  const hits = [];
  const add = (h) => { if (!hits.some((x) => x.name === h.name)) hits.push(h); };
  for (const h of await search(words ? `${words} keywords:wors-app` : 'keywords:wors-app', { size })) add(h);
  if (!words) for (const k of KNOWN_APPS) add({ name: k.name, version: 'latest', description: k.note, keywords: [] });
  else for (const h of await search(words, { size })) add(h);
  const out = [];
  let checked = 0;
  // A few at a time: one listing request per package.
  const queue = [...hits];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let h = queue.shift(); h; h = queue.shift()) {
      const k = known.get(h.name);
      const made = h.keywords.includes('wors-app');
      let entry = null;
      try { entry = appEntryIn(await files(h.name, h.version)); } catch { /* not listed: skip */ }
      onProgress(++checked, hits.length);
      if (!entry && !made) continue;
      out.push({ name: h.name, version: h.version, description: h.description, entry, why: made ? 'wors' : k ? 'checked' : 'page', title: k?.title, icon: k?.icon });
    }
  }));
  const rank = { wors: 0, checked: 1, page: 2 };
  return out.sort((a, b) => rank[a.why] - rank[b.why] || hits.indexOf(hits.find((h) => h.name === a.name)) - hits.indexOf(hits.find((h) => h.name === b.name)));
}

/** The URL to import an installed package from (the kernel redirects it to the right file). */
export const url = (spec) => `${prefix}node_modules/${spec}`;

/**
 * An import map for every installed package, for a page you write yourself.
 * Scopes cover the rest of how Node resolves: a package installed nested
 * (node_modules/a/node_modules/b, because a needs another version of b) is
 * what a's files get, and a package's own "#name" imports work inside it.
 */
export async function importMap() {
  const imports = {};
  const scopes = {};
  for (const p of await ls()) { imports[p.name] = url(p.name); imports[p.name + '/'] = url(p.name) + '/'; }
  const scope = (dir) => (scopes[`${prefix}fs${dir}/`] ||= {});
  const walk = async (root, at) => {
    for (const e of await fs.list(root).catch(() => [])) {
      if (e.type !== 'dir' || e.name.startsWith('.')) continue;
      const names = e.name.startsWith('@') ? (await fs.list(`${root}/${e.name}`).catch(() => [])).map((x) => `${e.name}/${x.name}`) : [e.name];
      for (const name of names) {
        const dir = `${root}/${name}`;
        const pkg = await readPkg(dir);
        if (!pkg) continue;
        const route = `${at}${name}`; // its node_modules route, e.g. a/node_modules/b
        if (root !== ROOT) { const s = scope(root.slice(0, -'/node_modules'.length)); s[name] = url(route); s[name + '/'] = url(route) + '/'; }
        if (pkg.imports && typeof pkg.imports === 'object') for (const k of Object.keys(pkg.imports)) if (k.startsWith('#') && !k.includes('*')) scope(dir)[k] = url(`${route}/%23${k.slice(1)}`);
        await walk(`${dir}/node_modules`, `${route}/node_modules/`);
      }
    }
  };
  await walk(ROOT, '');
  return Object.keys(scopes).length ? { imports, scopes } : { imports };
}

export const npm = { install, installProject, uninstall, ls, search, discover, files, appEntryIn, KNOWN_APPS, APP_DIRS, url, importMap, parseSpec, satisfies, compare, pickVersion, untgz, sha512, registry, ROOT, WORLD };
export default npm;
