/*
 * WOrS updates for the Electron host: the same contract as wors-host.py on
 * bare metal (PR #6). A release is a GitHub tarball of the repo; WOrS is a
 * static site, so installing it means unpacking it into the user-data folder
 * and serving that instead of the built-in copy, from the next reboot.
 *
 *   <state>/current            the installed tag, e.g. v0.4.0
 *   <state>/releases/<tag>/    that release, unpacked
 *
 * This updates WOrS, not the Electron shell around it.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const TAG_RE = /^v\d+\.\d+\.\d+$/;
const MAX_DOWNLOAD = 300 * 1024 * 1024;

function createUpdater({ builtin, state, repo = 'Elf-Lord-Games/wors', fetch = globalThis.fetch }) {
  const releases = path.join(state, 'releases');
  const currentFile = path.join(state, 'current');
  let busy = false;

  /** The installed update if there is a usable one, else the built-in WOrS. */
  function root() {
    try {
      const tag = fs.readFileSync(currentFile, 'utf8').trim();
      const dir = path.join(releases, tag);
      if (TAG_RE.test(tag) && fs.existsSync(path.join(dir, 'index.html'))) return dir;
    } catch { /* no update installed */ }
    return builtin;
  }

  async function install(tag) {
    if (!TAG_RE.test(tag)) throw Object.assign(new Error('tag must look like v1.2.3'), { status: 400 });
    if (busy) throw Object.assign(new Error('an update is already being installed'), { status: 409 });
    busy = true;
    const work = path.join(state, `update-${Date.now().toString(36)}`);
    try {
      const res = await fetch(`https://codeload.github.com/${repo}/tar.gz/refs/tags/${tag}`);
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const parts = [];
      let total = 0;
      for await (const chunk of res.body) {
        total += chunk.length;
        if (total > MAX_DOWNLOAD) throw new Error('release is unreasonably large');
        parts.push(chunk);
      }
      const tar = zlib.gunzipSync(Buffer.concat(parts.map((p) => Buffer.from(p))));
      const unpacked = path.join(work, 'wors');
      untar(tar, unpacked);
      if (!fs.existsSync(path.join(unpacked, 'index.html'))) throw new Error("that release doesn't look like WOrS");
      fs.mkdirSync(releases, { recursive: true });
      const final = path.join(releases, tag);
      fs.rmSync(final, { recursive: true, force: true });
      fs.renameSync(unpacked, final);
      fs.writeFileSync(`${currentFile}.tmp`, tag);
      fs.renameSync(`${currentFile}.tmp`, currentFile);
      // Keep only the new release: rollback goes to the built-in WOrS.
      for (const old of fs.readdirSync(releases)) if (old !== tag) fs.rmSync(path.join(releases, old), { recursive: true, force: true });
      return versionOf(final);
    } catch (err) {
      if (!err.status) err.status = 502;
      throw err;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
      busy = false;
    }
  }

  function rollback() {
    fs.rmSync(currentFile, { force: true });
    return versionOf(builtin);
  }

  return { root, install, rollback, versionOf };
}

/** The WOrS version in a folder: KERNEL_VERSION (os/kernel.js, or sw.js before 0.3), else package.json. */
function versionOf(dir) {
  for (const file of [['os', 'kernel.js'], ['sw.js']]) {
    try {
      const m = fs.readFileSync(path.join(dir, ...file), 'utf8').match(/KERNEL_VERSION = '([^']+)'/);
      if (m) return m[1];
    } catch { /* next */ }
  }
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || null; } catch { return null; }
}

/**
 * Unpack a tar (ustar, with pax and GNU long names) into dest, dropping the
 * top-level folder GitHub adds. Only plain files and folders, and nothing
 * that would land outside dest.
 */
function untar(buf, dest) {
  dest = path.resolve(dest);
  fs.mkdirSync(dest, { recursive: true });
  const str = (o, n) => { const s = buf.toString('utf8', o, o + n); const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z); };
  let off = 0;
  let longName = null;
  while (off + 512 <= buf.length) {
    if (buf[off] === 0) break; // end of archive
    const size = parseInt(str(off + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(buf[off + 156] || 48);
    const prefix = str(off + 345, 155);
    let name = longName || (prefix ? `${prefix}/${str(off, 100)}` : str(off, 100));
    longName = null;
    const data = off + 512;
    off = data + Math.ceil(size / 512) * 512;
    if (type === 'x') { // pax header for the next entry
      const m = buf.toString('utf8', data, data + size).match(/\d+ path=([^\n]*)\n/);
      if (m) longName = m[1];
      continue;
    }
    if (type === 'L') { longName = buf.toString('utf8', data, data + size).replace(/\0+$/, ''); continue; }
    if (type !== '0' && type !== '5' && type !== '\0') continue; // pax globals, links, devices
    const slash = name.indexOf('/');
    if (slash < 0) continue;
    name = name.slice(slash + 1);
    if (!name) continue;
    const target = path.resolve(dest, name);
    if (target !== dest && !target.startsWith(dest + path.sep)) continue;
    if (type === '5') { fs.mkdirSync(target, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf.subarray(data, data + size));
  }
}

module.exports = { createUpdater, versionOf, untar, TAG_RE };
