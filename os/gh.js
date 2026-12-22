/*
 * libgh: GitHub, spoken over plain HTTP. Clone, status, diff, commit, push
 * and pull request, without git.
 *
 * Git's own protocol (smart HTTP) has no CORS headers, so a web page can't
 * speak it to GitHub. GitHub's REST API does have CORS, so we use that:
 *   clone  = GET git/refs + git/commits + git/trees, then each file from
 *            raw.githubusercontent.com (or git/blobs when signed in)
 *   commit = POST git/blobs, git/trees, git/commits, then git/refs
 *   PR     = POST pulls
 *
 * A clone keeps what it came from in <dir>/.git/wors.json: the repository,
 * the commit and tree it is based on, and the git blob SHA of every file.
 * `status` hashes the working files the way git does and compares.
 *
 * The token lives in /home/user/.config/gh/token. It is only ever sent to
 * api.github.com in an Authorization header, never put in a URL, a log or
 * a commit.
 */

import { fs, req, norm } from './sdk.js';

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
export const TOKEN_FILE = '/home/user/.config/gh/token';
export const META = '.git/wors.json';
export const DEFAULT_REPO = 'Elf-Lord-Games/wors';
export const DEFAULT_DIR = '/home/user/src/wors';

export class GhError extends Error {
  constructor(status, statusText, message) {
    super(message);
    this.status = status;
    this.statusText = statusText;
  }
}

/* ----------------------------------------------------------------- auth */

export async function token() {
  try { return (await fs.read(TOKEN_FILE)).trim() || null; } catch { return null; }
}
export async function setToken(t) {
  await fs.write(TOKEN_FILE, t.trim() + '\n', { parents: true, secret: true });
}
export async function clearToken() {
  await fs.rm(TOKEN_FILE).catch(() => {});
}

/* ------------------------------------------------------------------ api */

/** Call the GitHub REST API. Returns { data, headers }. Errors keep GitHub's status. */
export async function api(method, path, body, { tok } = {}) {
  const t = tok === undefined ? await token() : tok;
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (t) headers.Authorization = `Bearer ${t}`;
  const r = await req(method, API + path, { body, headers });
  if (r.status === 0) throw new GhError(0, 'Network Error', 'could not reach api.github.com (offline, or blocked by something)');
  let data = null;
  const text = await r.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) {
    let msg = (data && data.message) || r.statusText;
    if (data && Array.isArray(data.errors)) msg += ': ' + data.errors.map((e) => e.message || e.code || JSON.stringify(e)).join('; ');
    if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
      msg = `GitHub rate limit reached${t ? '' : ' (60 requests an hour without a token; `gh auth login` makes it 5,000)'}.`;
    }
    if (r.status === 401) msg += t ? ' (the token in ' + TOKEN_FILE + ' was refused; run `gh auth login` again)' : ' (run `gh auth login` first)';
    throw new GhError(r.status, r.statusText, msg);
  }
  return { data, headers: r.headers };
}
const get = async (path) => (await api('GET', path)).data;
const post = async (path, body) => (await api('POST', path, body)).data;

export function parseRepo(s) {
  const m = String(s || DEFAULT_REPO).trim().replace(/\.git$/, '').match(/(?:github\.com[/:])?([\w.-]+)\/([\w.-]+)\/?$/);
  if (!m) throw new GhError(400, 'Bad Request', `'${s}' is not owner/repo`);
  return `${m[1]}/${m[2]}`;
}

/* -------------------------------------------------------------- hashing */

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The SHA-1 git would give this blob: sha1("blob <size>\0" + bytes). */
export async function blobSha(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  return subtle ? hex(await subtle.digest('SHA-1', all)) : sha1(all);
}

/** SHA-1 in plain JavaScript, for engines without crypto.subtle (QuickJS has none). */
export function sha1(bytes) {
  const n = bytes.length;
  const words = new Uint32Array((((n + 8) >> 6) + 1) * 16);
  for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
  words[n >> 2] |= 0x80 << (24 - (n % 4) * 8);
  words[words.length - 1] = (n * 8) >>> 0;
  words[words.length - 2] = Math.floor(n / 0x20000000);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  const rol = (x, c) => (x << c) | (x >>> (32 - c));
  for (let o = 0; o < words.length; o += 16) {
    for (let t = 0; t < 16; t++) w[t] = words[o + t];
    for (let t = 16; t < 80; t++) w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (b & c) | (~b & d) : t < 40 ? b ^ c ^ d : t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const tmp = (rol(a, 5) + f + e + k + w[t]) >>> 0;
      e = d; d = c; c = rol(b, 30) >>> 0; b = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((x) => x.toString(16).padStart(8, '0')).join('');
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64) {
  const s = atob(b64.replace(/\s/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  });
  await Promise.all(workers);
}

const rawUrl = (repo, sha, path) => `${RAW}/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;

/** Fetch one file of a commit: the blobs API when signed in (works for private repos), raw otherwise. */
async function fetchBlob(repo, commit, path, sha, tok) {
  if (tok) {
    const b = await get(`/repos/${repo}/git/blobs/${sha}`);
    return new Blob([fromBase64(b.content)]);
  }
  const r = await req('GET', rawUrl(repo, commit, path));
  if (!r.ok) throw new GhError(r.status || 502, r.statusText || 'Bad Gateway', `could not download ${path}`);
  return r.blob;
}

/* ---------------------------------------------------------------- clone */

async function resolveRef(repo, ref) {
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref;
  for (const kind of ['heads', 'tags']) {
    try {
      const r = await get(`/repos/${repo}/git/ref/${kind}/${ref.split('/').map(encodeURIComponent).join('/')}`);
      if (r.object.type === 'commit') return r.object.sha;
      if (r.object.type === 'tag') return (await get(`/repos/${repo}/git/tags/${r.object.sha}`)).object.sha;
    } catch (e) { if (e.status !== 404) throw e; }
  }
  throw new GhError(404, 'Not Found', `no branch or tag '${ref}' in ${repo}`);
}

/** Copy a repository into the WOrS filesystem. */
export async function clone(repoArg, dir = DEFAULT_DIR, { ref, onProgress = () => {} } = {}) {
  const repo = parseRepo(repoArg);
  dir = norm(dir);
  const existing = await fs.stat(dir);
  if (existing) {
    const list = existing.type === 'dir' ? await fs.list(dir) : [1];
    if (list.length) throw new GhError(409, 'Conflict', `${dir} already exists and is not empty`);
  }
  const info = await get(`/repos/${repo}`);
  const base = ref || info.default_branch;
  const commit = await resolveRef(repo, base);
  const c = await get(`/repos/${repo}/git/commits/${commit}`);
  const tree = await get(`/repos/${repo}/git/trees/${c.tree.sha}?recursive=1`);
  if (tree.truncated) throw new GhError(507, 'Insufficient Storage', `${repo} is too big for GitHub to list in one request`);
  const files = tree.tree.filter((e) => e.type === 'blob' && e.mode !== '120000');
  onProgress(`${repo}@${base} (${commit.slice(0, 7)}): ${files.length} files`);
  const tok = await token();
  let done = 0;
  await pool(files, 8, async (f) => {
    const blob = await fetchBlob(repo, commit, f.path, f.sha, tok);
    await fs.write(`${dir}/${f.path}`, blob, { parents: true });
    done++;
    if (done % 10 === 0 || done === files.length) onProgress(`  ${done}/${files.length} files`);
  });
  const meta = {
    note: 'Not a git repository. This is how gh (the WOrS one) remembers where this folder came from.',
    repo, base, commit, tree: c.tree.sha, pushRepo: null, branch: null, pr: null,
    files: Object.fromEntries(files.map((f) => [f.path, { sha: f.sha, mode: f.mode }])),
  };
  await writeMeta(dir, meta);
  return { repo, base, commit, files: files.length, dir };
}

/* --------------------------------------------------------------- status */

export async function findRoot(from) {
  let d = norm(from);
  for (;;) {
    if (await fs.exists(`${d}/${META}`)) return d;
    if (d === '/') return null;
    d = d.slice(0, d.lastIndexOf('/')) || '/';
  }
}
async function needRoot(from) {
  const root = await findRoot(from);
  if (!root) throw new GhError(404, 'Not Found', `not inside a clone (no ${META} here or above). Try \`gh repo clone\`.`);
  return root;
}
export async function readMeta(root) { return fs.readJson(`${root}/${META}`); }
async function writeMeta(root, meta) { await fs.write(`${root}/${META}`, JSON.stringify(meta, null, 2), { parents: true }); }

/**
 * The clone's top-level .gitignore, as a test: the common forms only (`name`,
 * `dir/`, `/anchored`, `*.ext`, `**`), and no negation. Enough to keep
 * node_modules/ (from npm install) out of a pull request.
 */
export function gitignore(text) {
  const rules = String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!')).map((l) => {
    const dir = l.endsWith('/'), anchored = l.startsWith('/') || l.slice(0, -1).includes('/');
    const body = l.replace(/^\//, '').replace(/\/$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\0').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\0/g, '.*');
    return new RegExp(`${anchored ? '^' : '(^|/)'}${body}${dir ? '/' : '(/|$)'}`);
  });
  return (path) => rules.some((r) => r.test(path));
}

/** What changed since the clone (or the last push): [{ path, status: 'M'|'A'|'D' }]. Ignored files don't count, unless the commit has them. */
export async function status(from) {
  const root = await needRoot(from);
  const meta = await readMeta(root);
  const ignored = gitignore(await fs.read(`${root}/.gitignore`).catch(() => ''));
  // Folders the commit has files in, so an ignored folder is skipped without being listed
  // (node_modules/ can hold thousands of files) unless something in it is tracked.
  const trackedDirs = new Set(Object.keys(meta.files).flatMap((f) => f.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))));
  const local = [];
  const visit = async (dir) => {
    const entries = await fs.list(dir ? `${root}/${dir}` : root).catch(() => []);
    await Promise.all(entries.map(async (e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (path === '.git') return;
      if (e.type === 'dir') { if (trackedDirs.has(path) || !ignored(path + '/')) await visit(path); }
      else if (meta.files[path] || !ignored(path)) local.push({ path: `${root}/${path}` });
    }));
  };
  await visit('');
  const seen = new Set();
  const changes = [];
  await pool(local, 8, async (f) => {
    const path = f.path.slice(root.length + 1);
    seen.add(path);
    const known = meta.files[path];
    const sha = await blobSha(await fs.readBlob(f.path));
    if (!known) changes.push({ path, status: 'A', sha });
    else if (known.sha !== sha) changes.push({ path, status: 'M', sha });
  });
  for (const path of Object.keys(meta.files)) if (!seen.has(path)) changes.push({ path, status: 'D' });
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return { root, meta, changes };
}

/* ----------------------------------------------------------------- diff */

/** A unified diff of two texts, 3 lines of context. */
export function unifiedDiff(a, b, name) {
  const lines = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));
  const A = lines(a); const B = lines(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a2 = A.slice(pre, A.length - suf); const b2 = B.slice(pre, B.length - suf);
  if ((a2.length + 1) * (b2.length + 1) > 4e6) return `--- a/${name}\n+++ b/${name}\n(too many changes to diff in a browser tab, which is saying something)`;
  // Longest common subsequence of the middle, the textbook way.
  const W = b2.length + 1;
  const L = new Uint32Array((a2.length + 1) * W);
  for (let i = a2.length - 1; i >= 0; i--) {
    for (let j = b2.length - 1; j >= 0; j--) {
      L[i * W + j] = a2[i] === b2[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
  }
  const ops = A.slice(0, pre).map((l) => [' ', l]);
  for (let i = 0, j = 0; i < a2.length || j < b2.length;) {
    if (i < a2.length && j < b2.length && a2[i] === b2[j]) { ops.push([' ', a2[i]]); i++; j++; } else if (i < a2.length && (j === b2.length || L[(i + 1) * W + j] >= L[i * W + j + 1])) { ops.push(['-', a2[i]]); i++; } else { ops.push(['+', b2[j]]); j++; }
  }
  for (const l of A.slice(A.length - suf)) ops.push([' ', l]);

  const out = [`--- a/${name}`, `+++ b/${name}`];
  const CTX = 3;
  const aAt = []; const bAt = []; // line number (1-based) each op starts at
  for (let k = 0, an = 1, bn = 1; k < ops.length; k++) {
    aAt.push(an); bAt.push(bn);
    if (ops[k][0] !== '+') an++;
    if (ops[k][0] !== '-') bn++;
  }
  let k = 0;
  while (k < ops.length) {
    if (ops[k][0] === ' ') { k++; continue; }
    const start = Math.max(0, k - CTX);
    let end = k; let t = k;
    while (t < ops.length) {
      if (ops[t][0] !== ' ') { end = ++t; continue; }
      let run = 0;
      while (t + run < ops.length && ops[t + run][0] === ' ') run++;
      if (t + run >= ops.length || run > CTX * 2) break;
      t += run;
    }
    const stop = Math.min(ops.length, end + CTX);
    const hunk = ops.slice(start, stop);
    const aLen = hunk.filter((o) => o[0] !== '+').length;
    const bLen = hunk.filter((o) => o[0] !== '-').length;
    out.push(`@@ -${aLen ? aAt[start] : aAt[start] - 1},${aLen} +${bLen ? bAt[start] : bAt[start] - 1},${bLen} @@`);
    for (const [op, l] of hunk) out.push(op + l);
    k = stop;
  }
  return out.join('\n');
}

/** Diffs of the changed files (all of them, or the paths given, relative to the clone). */
export async function diff(from, paths = []) {
  const { root, meta, changes } = await status(from);
  const want = paths.map((p) => norm(p, from).slice(root.length + 1));
  const tok = await token();
  const src = meta.pushRepo || meta.repo;
  const out = [];
  for (const c of changes) {
    if (want.length && !want.some((w) => c.path === w || c.path.startsWith(w + '/'))) continue;
    const before = c.status === 'A' ? '' : await (await fetchBlob(src, meta.commit, c.path, meta.files[c.path].sha, tok)).text();
    const after = c.status === 'D' ? '' : await fs.read(`${root}/${c.path}`);
    if (before.includes('\0') || after.includes('\0')) { out.push(`Binary file ${c.path} ${c.status === 'A' ? 'added' : c.status === 'D' ? 'deleted' : 'changed'}`); continue; }
    out.push(`diff --wors a/${c.path} b/${c.path}`, unifiedDiff(before, after, c.path));
  }
  return out.join('\n');
}

/* ------------------------------------------------------- commit, push, PR */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'change';

/**
 * Commit every change in the clone, push it to a branch (on the repository
 * itself if you can push there, otherwise on your fork) and open a pull
 * request, or add to the one already open for this clone.
 */
export async function pullRequest(from, { title, body = '', branch, draft = false, onProgress = () => {} } = {}) {
  const tok = await token();
  if (!tok) throw new GhError(401, 'Unauthorized', 'no GitHub token. Run `gh auth login` first.');
  const { root, meta, changes } = await status(from);
  if (!title && !meta.pr) throw new GhError(400, 'Bad Request', 'a pull request needs a title: gh pr create -t "what it does"');
  if (!changes.length) {
    if (meta.pr) return { pr: meta.pr, pushed: 0, branch: meta.branch };
    throw new GhError(304, 'Not Modified', 'nothing to commit: every file matches ' + meta.commit.slice(0, 7));
  }
  const me = await get('/user');
  let pushRepo = meta.pushRepo;
  if (!pushRepo) {
    const info = await get(`/repos/${meta.repo}`);
    if (info.permissions && info.permissions.push) pushRepo = meta.repo;
    else {
      onProgress(`You can't push to ${meta.repo}, so forking it to ${me.login}/...`);
      const f = await post(`/repos/${meta.repo}/forks`, { default_branch_only: true });
      pushRepo = f.full_name;
      for (let i = 0; ; i++) {
        try { await get(`/repos/${pushRepo}/git/commits/${meta.commit}`); break; } catch (e) {
          if (i > 30) throw new GhError(504, 'Gateway Timeout', `GitHub is still making the fork ${pushRepo}. Try again in a minute.`);
          await sleep(2000);
        }
      }
    }
  }
  const br = meta.branch || branch || `wors/${slug(title)}`;
  const message = (title || `Update ${meta.pr ? '#' + meta.pr.number : ''}`.trim()) + (body ? `\n\n${body}` : '');

  onProgress(`Uploading ${changes.filter((c) => c.status !== 'D').length} blob(s) to ${pushRepo}`);
  const entries = [];
  await pool(changes, 4, async (c) => {
    const mode = (meta.files[c.path] && meta.files[c.path].mode) || '100644';
    if (c.status === 'D') { entries.push({ path: c.path, mode, type: 'blob', sha: null }); return; }
    const bytes = new Uint8Array(await (await fs.readBlob(`${root}/${c.path}`)).arrayBuffer());
    const b = await post(`/repos/${pushRepo}/git/blobs`, { content: toBase64(bytes), encoding: 'base64' });
    entries.push({ path: c.path, mode, type: 'blob', sha: b.sha });
  });
  const tree = await post(`/repos/${pushRepo}/git/trees`, { base_tree: meta.tree, tree: entries });
  const commit = await post(`/repos/${pushRepo}/git/commits`, { message, tree: tree.sha, parents: [meta.commit] });
  onProgress(`Committed ${commit.sha.slice(0, 7)} (${changes.length} file${changes.length === 1 ? '' : 's'})`);
  if (meta.branch) {
    await api('PATCH', `/repos/${pushRepo}/git/refs/heads/${br}`, { sha: commit.sha, force: false });
  } else {
    try {
      await post(`/repos/${pushRepo}/git/refs`, { ref: `refs/heads/${br}`, sha: commit.sha });
    } catch (e) {
      if (e.status === 422) throw new GhError(409, 'Conflict', `branch '${br}' already exists on ${pushRepo}. Pick another with --branch.`);
      throw e;
    }
  }
  onProgress(`Pushed ${pushRepo}:${br}`);

  // The clone now sits on the commit we just made.
  meta.commit = commit.sha;
  meta.tree = tree.sha;
  meta.pushRepo = pushRepo;
  meta.branch = br;
  for (const c of changes) {
    if (c.status === 'D') delete meta.files[c.path];
    else meta.files[c.path] = { sha: c.sha, mode: (meta.files[c.path] && meta.files[c.path].mode) || '100644' };
  }
  await writeMeta(root, meta);

  if (!meta.pr) {
    const owner = pushRepo.split('/')[0];
    // Source that gets bundled changed: were the bundles (runtime/dist/, sw.js) rebuilt with it?
    const built = (c) => c.path.startsWith('runtime/dist/') || c.path === 'sw.js';
    const source = meta.files['scripts/build.mjs'] && changes.some((c) => /\.(js|mjs|html)$/.test(c.path) && !built(c));
    const footer = '_Sent from WOrS, by WOrS._' + (!source ? '' : changes.some(built)
      ? ' Bundles rebuilt in WOrS with `npm run build` (esbuild-wasm).'
      : ' It changes source that gets bundled, and the bundles weren\'t rebuilt: run `npm run build` (in WOrS or out) and commit the result before merging.');
    const pr = await post(`/repos/${meta.repo}/pulls`, {
      title, body: body + (body ? '\n\n' : '') + footer, head: pushRepo === meta.repo ? br : `${owner}:${br}`, base: meta.base, draft,
    });
    meta.pr = { number: pr.number, url: pr.html_url };
    await writeMeta(root, meta);
    return { pr: meta.pr, pushed: changes.length, branch: br, commit: commit.sha, created: true };
  }
  return { pr: meta.pr, pushed: changes.length, branch: br, commit: commit.sha, created: false };
}
