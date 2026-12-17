/*
 * Gets a backend ready to use: finds its npm package, checks it, and runs it.
 * os/chat/catalog.js says which packages, and docs/chat.md what a backend is.
 *
 * Errors are HTTP statuses, and each says what to do:
 *   424 Failed Dependency      the package isn't there
 *   422 Unprocessable Content  it's there, but it isn't the copy WOrS checked
 *   426 Upgrade Required       it's a version this WOrS doesn't know
 * Installing adds os/npm.js's own: 503 when the registry can't be reached, 404, 502.
 */
import { problem } from './store.js';
import catalog from './catalog.js';

/**
 * The part of a backend that's ours, each a download of its own. An adapter has
 *   check(answers)  looks over what someone typed, before anything is installed
 *   default(lib)    makes the backend, given what the package exports
 */
const adapters = { nostr: () => import('./nostr.js') };

const clean = (e) => (e.status ? e : problem(503, `Part of Chat couldn't be loaded (${e.message}). Try again when you're online.`));

/** `fs` and `npm` are the SDK's. (Not imported: the desktop and the Chat window each have their own.) */
export function chatBackends({ fs, npm, entries = catalog, parts = adapters }) {
  const dirOf = (e) => `${npm.ROOT}/${e.package}`;
  const entry = (name) => entries[name] || (() => { throw problem(404, `There's no way to chat called "${name}".`); })();
  const part = async (name) => { try { return parts[name] ? await parts[name]() : null; } catch (e) { throw clean(e); } };
  const loaded = new Map(); // "name version" -> the backend

  /** What's installed: {version, code}, where code is the checked text of the file that runs. Throws 424, 422 or 426. */
  async function installed(name) {
    const e = entry(name), dir = dirOf(e);
    // Listed from the top, so a missing package doesn't log a 404.
    let at = '';
    for (const step of `${dir}/${e.file}`.split('/').slice(1)) {
      if (!(await fs.list(at || '/').catch(() => [])).some((x) => x.name === step)) throw problem(424, `${e.package} isn't installed. ${e.name} needs it.`);
      at += `/${step}`;
    }
    let version = null;
    try { version = JSON.parse(await fs.read(`${dir}/package.json`)).version; } catch { /* broken: the next check says so */ }
    const known = e.versions.find((v) => v.version === version);
    if (!known) throw problem(426, `${e.package} ${version || '(no version)'} is installed, and this WOrS works with ${e.versions[0].version}.`);
    const blob = await fs.readBlob(`${dir}/${e.file}`);
    if (await npm.sha512(blob) !== known.fileIntegrity) throw problem(422, `${e.package} ${version} has been changed since WOrS checked it, so it won't be used.`);
    return { version, code: await blob.text() };
  }

  return {
    names: Object.keys(entries),

    /** What turning it on would download, for the person to agree to. */
    async offer(name) {
      const e = entry(name), [{ version, size, unpacked }] = e.versions;
      const there = (await npm.ls()).find((p) => p.name === e.package)?.version;
      return { title: e.name, package: e.package, version, size, unpacked, host: new URL(await npm.registry()).host, replaces: there && there !== version ? there : null };
    },

    /** {ok, version, update, problem}: is it ready to use, and is there a newer one to agree to? */
    async look(name) {
      try {
        const { version } = await installed(name);
        return { ok: true, version, update: version !== entry(name).versions[0].version };
      } catch (e) { return { ok: false, problem: e }; }
    },

    async check(name, answers) { const p = await part(name); return p?.check ? p.check(answers) : answers; },

    /** The backend itself, from local files. Nothing is contacted. */
    async load(name) {
      const { version, code } = await installed(name);
      const id = `${name} ${version}`;
      if (!loaded.has(id)) {
        const p = await part(name);
        const lib = run(code, entry(name).global);
        loaded.set(id, p ? p.default(lib) : lib.default || lib);
      }
      return loaded.get(id);
    },

    /** Downloads it. Only ever call this after someone has agreed to exactly what offer() said. */
    async install(name, { log } = {}) {
      const e = entry(name), [{ version, integrity }] = e.versions;
      await npm.install([`${e.package}@${version}`], { log, pins: { [e.package]: { version, integrity, complete: true } } });
      await installed(name);
      return version;
    },
  };
}

/** Runs a script in a function of its own, and gives back what it exports. */
function run(code, global) {
  const module = { exports: {} };
  const name = /^[A-Za-z_$][\w$]*$/.test(global || '') ? global : null;
  return new Function('module', 'exports', `${code}\n;return ${name ? `typeof ${name} !== 'undefined' ? ${name} : ` : ''}module.exports;`)(module, module.exports);
}
