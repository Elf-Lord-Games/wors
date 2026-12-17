// nostr-tools for the tests: the same package WOrS installs, from this repo's
// devDependencies, so no test needs the npm registry.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import catalog from '../../os/chat/catalog.js';
import nostr from '../../os/chat/nostr.js';

export const entry = catalog.nostr;
export const current = entry.versions[0];
const dir = new URL(`../../node_modules/${entry.package}/`, import.meta.url);
export const packageFile = (name) => readFileSync(new URL(name, dir));
export const sri = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

export const code = packageFile(entry.file).toString();
export const tools = new Function(`${code}\nreturn ${entry.global};`)();
export default nostr(tools);
