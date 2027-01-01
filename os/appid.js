/*
 * Which isolated app a program is, from its entry (docs/app-isolation.md). The kernel, the window
 * manager, Settings and uninstall must all agree: the id is the app's origin, its name in
 * /etc/grants and the name its requests carry. os/kernel.js has its own copy.
 */
export const APP_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const label = (s, max = 63) => s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');

function hash(s) {
  let h = 0xcbf29ce484222325n;
  for (const c of new TextEncoder().encode(s)) h = BigInt.asUintN(64, (h ^ BigInt(c)) * 0x100000001b3n);
  return h.toString(36);
}

/**
 * fs:/apps/<app>/... is <app>. fs:/node_modules/<pkg>/... is npm--<pkg>, with a hash of the name
 * when a DNS label can't hold it exactly, so @a/b and a-b stay two apps. Anything else is null.
 */
export function appId(entry) {
  const s = String(entry);
  const dir = (s.match(/^fs:\/apps\/([^/]+)\//) || [])[1];
  if (dir) return label(dir) || null;
  const pkg = (s.match(/^fs:\/node_modules\/((?:@[^/]+\/)?[^/@][^/]*)\//) || [])[1];
  if (!pkg) return null;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pkg) && pkg.length <= 58 ? `npm--${pkg}` : `npm--${label(pkg, 40) || 'x'}--${hash(pkg)}`;
}
