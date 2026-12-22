// One platform.files for the host (docs/host-hooks.md): the read-only boot
// disk everywhere, and the store from store.js at `mount`, where the host keeps
// updates and the engine's files. Without a state disk, `mount` is missing and
// writing there is 503.

import { splitPath } from './store.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

export function createFiles({ boot, store = null, mount = '/state' }) {
  const top = splitPath(mount);
  /** The path inside the store, or null for one on the boot disk. */
  const inStore = (path) => {
    const parts = splitPath(path);
    return top.every((p, i) => parts[i] === p) ? '/' + parts.slice(top.length).join('/') : null;
  };
  const write = (name) => (path, ...rest) => {
    const sub = inStore(path);
    if (sub === null) throw fail(403, 'the boot disk is read-only');
    if (!store) throw fail(503, 'this machine has no state disk');
    return store[name](sub, ...rest);
  };
  const read = (name, missing) => (path) => {
    const sub = inStore(path);
    if (sub === null) return boot[name](path);
    return store ? store[name](sub) : missing(sub);
  };

  return {
    stat: read('stat', () => null),
    readFile: read('readFile', () => null),
    list(path) {
      const sub = inStore(path);
      if (sub !== null) return store ? store.list(sub) : null;
      const names = boot.list(path);
      const parts = splitPath(path);
      // Show the mount point in the folder that holds it.
      if (store && names && parts.length === top.length - 1 && parts.every((p, i) => p === top[i]) && !names.includes(top[top.length - 1])) {
        return [...names, top[top.length - 1]];
      }
      return names;
    },
    realpath(path) {
      const sub = inStore(path);
      if (sub === null) return boot.realpath(path);
      const real = store ? store.realpath(sub) : null;
      return real === null ? null : '/' + [...top, ...splitPath(real)].join('/');
    },
    writeFile: write('writeFile'),
    mkdir: write('mkdir'),
    remove: write('remove'),
    rename(from, to) {
      const a = inStore(from);
      const b = inStore(to);
      if (a === null || b === null) throw fail(403, 'the boot disk is read-only');
      if (!store) throw fail(503, 'this machine has no state disk');
      return store.rename(a, b);
    },
  };
}
