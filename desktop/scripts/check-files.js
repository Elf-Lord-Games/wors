// Fails if the packaged app would be missing a file it requires. electron-builder
// only packs what package.json's build.files lists, and `npm start` runs from the
// source folder, so a forgotten entry only shows up in the installed app.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const files = new Set(require(path.join(root, 'package.json')).build.files);
const missing = [];
const seen = new Set();
(function walk(file) {
  if (seen.has(file)) return;
  seen.add(file);
  if (!files.has(file)) missing.push(file);
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  for (const [, spec] of source.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
    let dep = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
    if (!path.extname(dep)) dep += '.js';
    walk(dep);
  }
})('main.js');
for (const file of ['preload.js']) if (!files.has(file)) missing.push(file);

if (missing.length) {
  console.error(`desktop/package.json build.files is missing: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`packaged files OK (${[...seen].join(', ')})`);
