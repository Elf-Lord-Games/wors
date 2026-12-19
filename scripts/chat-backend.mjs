// Prints an entry for os/chat/catalog.js: node scripts/chat-backend.mjs nostr-tools@2.26.1 lib/nostr.bundle.js
// It downloads the package with npm, and runs nothing from it. Read the code before you trust the numbers.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const [spec, file] = process.argv.slice(2);
if (!/^(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+[\w.-]*$/.test(spec || '') || !file) {
  console.error('usage: node scripts/chat-backend.mjs <package>@<exact version> <file in it>');
  process.exit(2);
}
const sri = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const dir = mkdtempSync(path.join(tmpdir(), 'wors-backend-'));
try {
  const [{ filename }] = JSON.parse(execSync(`npm pack ${spec} --json --ignore-scripts --pack-destination "${dir}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
  const tgz = readFileSync(path.join(dir, filename)), tar = gunzipSync(tgz);
  let found = null, unpacked = 0;
  for (let at = 0; at + 512 <= tar.length && tar[at];) {
    const text = (a, b) => tar.toString('utf8', at + a, at + b).replace(/\0[\s\S]*$/, '');
    const size = parseInt(text(124, 136), 8) || 0;
    const name = [text(345, 500), text(0, 100)].filter(Boolean).join('/');
    if (name.replace(/^[^/]+\//, '') === file) found = tar.subarray(at + 512, at + 512 + size);
    unpacked += size;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (!found) throw new Error(`${spec} has no ${file}`);
  console.log(`{\n  version: '${spec.slice(spec.lastIndexOf('@') + 1)}', size: ${tgz.length}, unpacked: ${unpacked},\n  integrity: '${sri(tgz)}',\n  fileIntegrity: '${sri(found)}',\n},`);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { rmSync(dir, { recursive: true, force: true }); }
