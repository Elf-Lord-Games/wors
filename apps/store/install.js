/*
 * Installing apps for real: download every file of a static web app into
 * /apps/<slug>/ and run it from the WOrS filesystem, offline.
 *
 * An install source is { gh: 'owner/repo', ref, path, entry, exclude } or
 * { npm: 'package', version, path, entry, exclude }, either with `add`,
 * files of ours to write next to the app's. Files come from jsDelivr,
 * which mirrors GitHub and npm with CORS headers and lists a package's files.
 * jsDelivr won't serve GitHub repositories over 50 MB, so for those the list
 * comes from GitHub's API and the files from raw.githubusercontent.com, both
 * of which also send CORS headers.
 *
 * Errors are HTTP status codes, like everything else in WOrS.
 */
import { fs, enc, fmtBytes } from '../../os/sdk.js';

export const JSDELIVR = 'https://cdn.jsdelivr.net';
export const JSDELIVR_DATA = 'https://data.jsdelivr.com/v1/packages';
export const GITHUB_API = 'https://api.github.com';
export const GITHUB_RAW = 'https://raw.githubusercontent.com';

// Things a running app never needs.
const ALWAYS_SKIP = [/(^|\/)\.[^/]+/, /(^|\/)node_modules\//, /\.(map|gz|br|zip)$/i];

export class InstallError extends Error {
  constructor(status, statusText, message) {
    super(`${status} ${statusText}: ${message}`);
    this.status = status;
    this.statusText = statusText;
  }
}

export const slugOf = (app) => app.slug || app.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
const trimSlashes = (p) => String(p || '').replace(/^\/+|\/+$/g, '');

/** "gh:owner/repo@ref/path" or "npm:name@version/path": what was installed, exactly. */
export function sourceId(src) {
  const path = trimSlashes(src.path);
  return src.gh ? `gh:${src.gh}@${src.ref}${path ? '/' + path : ''}` : `npm:${src.npm}@${src.version}${path ? '/' + path : ''}`;
}

/** Where a person can read the source (and its license). */
export function sourceUrl(src) {
  const path = trimSlashes(src.path);
  return src.gh ? `https://github.com/${src.gh}/tree/${src.ref}${path ? '/' + path : ''}` : `https://www.npmjs.com/package/${src.npm}/v/${src.version}`;
}

async function getJson(url, what) {
  let r;
  try { r = await fetch(url); } catch (e) { throw new InstallError(503, 'Service Unavailable', `couldn't reach ${new URL(url).host} for ${what} (are you offline?)`); }
  const text = await r.text();
  if (!r.ok) {
    let detail = '';
    try { detail = JSON.parse(text).message || ''; } catch { /* not json */ }
    throw new InstallError(r.status, r.statusText || 'Error', `${what}${detail ? ': ' + detail : ''}`);
  }
  return JSON.parse(text);
}

function wanted(rel, src) {
  if (!rel) return false;
  if (ALWAYS_SKIP.some((re) => re.test(rel))) return false;
  for (const x of src.exclude || []) {
    if (x.endsWith('/') ? rel.startsWith(x) : rel === x || rel.startsWith(x + '/')) return false;
  }
  return true;
}

/**
 * Every file the app needs: [{ path (relative to the app), size, urls: [first choice, fallback] }].
 * `via` says where the list came from.
 */
export async function listFiles(src) {
  const base = trimSlashes(src.path);
  const pre = base ? base + '/' : '';
  const kind = src.gh ? 'gh' : 'npm';
  const name = src.gh || src.npm;
  const ref = src.gh ? src.ref : src.version;
  const pick = (all) => all
    .filter((f) => f.path.startsWith(pre))
    .map((f) => ({ ...f, rel: f.path.slice(pre.length) }))
    .filter((f) => wanted(f.rel, src));
  const jsd = (p) => `${JSDELIVR}/${kind}/${name}@${ref}/${enc(p)}`;
  const raw = (p) => `${GITHUB_RAW}/${src.gh}/${ref}/${enc(p)}`;
  try {
    const j = await getJson(`${JSDELIVR_DATA}/${kind}/${name}@${ref}?structure=flat`, `the file list of ${name}@${ref}`);
    const files = pick(j.files.map((f) => ({ path: f.name.replace(/^\//, ''), size: f.size })));
    return { via: 'jsDelivr', files: files.map((f) => ({ path: f.rel, size: f.size, urls: src.gh ? [jsd(f.path), raw(f.path)] : [jsd(f.path)] })) };
  } catch (e) {
    // 403: "Package size exceeded the configured limit of 50 MB." Ask GitHub instead.
    if (!src.gh || e.status !== 403) throw e;
  }
  const tree = await getJson(`${GITHUB_API}/repos/${src.gh}/git/trees/${ref}?recursive=1`, `the file tree of ${src.gh}@${ref.slice(0, 12)}`);
  if (tree.truncated) throw new InstallError(507, 'Insufficient Storage', `${src.gh} has too many files for GitHub to list in one go`);
  const files = pick(tree.tree.filter((t) => t.type === 'blob').map((t) => ({ path: t.path, size: t.size || 0 })));
  return { via: 'GitHub', files: files.map((f) => ({ path: f.rel, size: f.size, urls: [raw(f.path)] })) };
}

// The kernel picks a Content-Type from the extension. raw.githubusercontent.com
// says text/plain for everything, so tell it about the rest ourselves.
async function download(file) {
  let last;
  for (const url of file.urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try { r = await fetch(url); } catch (e) { last = new InstallError(503, 'Service Unavailable', `couldn't download ${file.path}`); continue; }
      if (r.ok) return r.blob();
      last = new InstallError(r.status, r.statusText || 'Error', `couldn't download ${file.path}`);
      if (r.status < 500 && r.status !== 429) break; // 403/404: try the next mirror, not the same one again
    }
  }
  throw last;
}

/**
 * Install an app from the catalog. Calls onProgress({ done, total, bytes, totalBytes, file, via }).
 * Writes the .wapp last, so a half-finished install never shows up on the desktop.
 */
export async function install(app, { bundled = true, onProgress = () => {}, concurrency = 6 } = {}) {
  const src = app.install;
  const slug = slugOf(app);
  const root = `/apps/${slug}`;
  const entry = trimSlashes(src.entry || 'index.html');
  const { via, files } = await listFiles(src);
  if (!files.length) throw new InstallError(404, 'Not Found', `no files at ${sourceId(src)}`);
  const add = Object.entries(src.add || {});
  if (!files.some((f) => f.path === entry) && !add.some(([p]) => p === entry)) throw new InstallError(404, 'Not Found', `${entry} isn't in ${sourceId(src)}, so there's nothing to open`);
  const totalBytes = files.reduce((a, f) => a + f.size, 0);
  const progress = { done: 0, total: files.length, bytes: 0, totalBytes, file: '', via };
  onProgress({ ...progress });

  if (await fs.exists(root)) await fs.rm(root, { recursive: true });
  const queue = files.slice();
  try {
    const worker = async () => {
      while (queue.length) {
        const f = queue.shift();
        const blob = await download(f);
        await fs.write(`${root}/${f.path}`, blob, { parents: true });
        progress.done++;
        progress.bytes += f.size;
        progress.file = f.path;
        onProgress({ ...progress });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
    for (const [p, body] of add) await fs.write(`${root}/${p}`, body, { parents: true });
  } catch (e) {
    queue.length = 0;
    await fs.rm(root, { recursive: true }).catch(() => {});
    throw e;
  }

  const wapp = {
    name: app.name,
    icon: app.icon || '📦',
    entry: `fs:${root}/${entry}`,
    bundled,
    isolated: true, // its own origin, where WOrS can give it one (docs/app-isolation.md)
    size: bundled ? `${(2.4 + totalBytes / 1e9).toFixed(1)} GB (${fmtBytes(totalBytes)} of app, the rest is WOrS)` : fmtBytes(totalBytes),
    installed: new Date().toISOString(),
    description: app.desc,
    store: { id: slug, source: sourceId(src), url: sourceUrl(src), license: app.license, via, files: files.length, bytes: totalBytes },
  };
  await fs.write(`/apps/${slug}.wapp`, JSON.stringify(wapp, null, 2));
  return `/apps/${slug}.wapp`;
}

/** Remove the .wapp and, for apps that live in the filesystem, their files. */
export async function uninstall(wappPath) {
  let w = null;
  try { w = await fs.readJson(wappPath); } catch { /* already half gone */ }
  await fs.rm(wappPath).catch((e) => { if (e.status !== 404) throw e; });
  if (w && typeof w.entry === 'string' && w.entry.startsWith('fs:/apps/')) {
    const dir = '/apps/' + w.entry.slice('fs:/apps/'.length).split('/')[0];
    await fs.rm(dir, { recursive: true }).catch(() => {});
  }
}

/** Every installed .wapp: [{ path, wapp }]. */
export async function installedApps() {
  const out = [];
  for (const e of await fs.list('/apps').catch(() => [])) {
    if (!e.name.endsWith('.wapp')) continue;
    try { out.push({ path: `/apps/${e.name}`, wapp: await fs.readJson(`/apps/${e.name}`) }); } catch { /* broken .wapp */ }
  }
  return out;
}
