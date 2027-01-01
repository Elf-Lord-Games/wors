# npm in WOrS

WOrS's package manager is npm. Not an npm-like thing: the npm registry, the real
tarballs, checked against the registry's sha512 integrity hashes, unpacked into
`/node_modules` in the WOrS filesystem. apt for a web operating system.

```
npm install canvas-confetti      # a library: lands in /node_modules
npx wors-dice                    # a WOrS app: installs, goes on the desktop, opens
npm ls
npm search confetti
npm apps game                    # packages with a web page WOrS can run (see Finding apps)
npm uninstall wors-dice          # takes canvas-confetti with it, if nothing else needs it
```

The App Store has a **From npm** section that finds apps the same way. Code can
use it too: `WOrS.npm.install(['pkg'])`, `WOrS.npm.ls()`,
`WOrS.npm.uninstall(['pkg'])`, `WOrS.npm.search('words')`,
`WOrS.npm.discover('words')`.

## Finding apps

Almost nothing on npm was made for WOrS, so the `wors-app` keyword alone would
find almost nothing. Instead, WOrS looks at what packages contain. jsDelivr lists
the files of any npm package (with CORS), and a package with a built
`index.html` (at the top, or in `dist/`, `build/`, `public/`, `www/`,
`app/`, `site/` or `out/`) is a web app WOrS can run, whatever its author
meant it for. `npm apps <words>` and the store search npm for the words, look
inside each result, and list the ones with a page:

- **made for WOrS**: the `wors-app` keyword.
- **checked**: on `KNOWN_APPS` in `os/npm.js`, which have been installed and
  opened in WOrS by `node scripts/npm-survey.mjs --apps <pkg>`.
- **has a page**: everything else. Probably works; nobody's checked.

Installing one makes a `.wapp` for its page. A site built to live at the root of a
domain (`src="/assets/app.js"`) gets those paths pointed back at the package, and a
page that's still source (`%PUBLIC_URL%`, `<script src="/src/main.tsx">`) doesn't
count, because it needs a bundler first.

Honestly, though: finished apps on npm are rare. Most of what ships a page is a
demo or a template. npm's real gift to WOrS is the libraries to build apps with.

Everything happens in the browser: the registry and its tarballs send CORS headers,
`DecompressionStream` does the gunzip, and a small tar reader in
`os/npm.js` does the rest. It works the same in WOrS Lite, the desktop
app and on bare metal.

## Pinning

Code that installs a package for you can insist on one exact copy:

```js
WOrS.npm.install(['nostr-tools@2.26.1'], {
  pins: { 'nostr-tools': { version: '2.26.1', integrity: 'sha512-…', complete: true } },
});
```

The tarball then has to match that sha512 as well as the registry's. Anything that
isn't listed, dependencies included, is refused with a `422`. `complete` says the
package works without its dependencies, so none are installed. [Chat](chat.md#where-a-backend-comes-from)
gets its backend this way.

## Projects: `npm install` and `npm run`

In a folder with a `package.json` (a clone of WOrS, say), `npm install` with no
package names installs that project's dependencies into its own `node_modules/`,
next to the `package.json`, rather than into `/node_modules`. It installs
`dependencies` and `devDependencies` (`--omit=dev` or `--production` skips the
second), skips `optionalDependencies` (they're nearly always native binaries),
and doesn't touch `world.json` or the desktop. `npm ci` does the same.

`npm run` lists the project's scripts, and `npm run <name> [-- args]`, `npm start`
and `npm test` run one. WOrS has no shell to hand them to, so a script can be
`node <file>` commands joined with `&&`, run by WOrS's own `node`, which is
enough for `npm run build` in WOrS's own repository. See
[self-hosting.md](self-hosting.md#4-building-npm-run-build).

## Errors are status codes

| You did                             | WOrS says                      |
| ----------------------------------- | ------------------------------ |
| `npm install not-a-real-package`    | 404 Not Found                  |
| `npm install left-pad@^99`          | 416 Range Not Satisfiable      |
| a tarball that fails its integrity  | 422 Unprocessable Content      |
| `npm install github:user/repo`      | 501 Not Implemented            |
| `npm exec`, or a script with a pipe | 501 Not Implemented            |
| the registry is down                | 503 Service Unavailable        |
| `import 'pkg'` before installing it | 404, "Try: npm install pkg"    |

## Importing packages

The kernel has a route for it. `GET node_modules/<pkg>[/<subpath>]` answers with a
302 to the file that `import '<pkg>/<subpath>'` means, read from the package's
`exports` (the `browser`, `import`, `module` and `default` conditions), then
`module`, `browser` and `main`. So in any page in WOrS:

```js
const { default: confetti } = await import('/node_modules/canvas-confetti');
```

(With WOrS hosted at a subpath, it's that subpath plus `node_modules/...`;
`WOrS.npm.url('canvas-confetti')` builds the URL for you, and
`WOrS.npm.importMap()` gives an import map of everything installed.)

### CommonJS

Most of npm is still CommonJS (`require`, `module.exports`), which browsers can't
run. When the file a package resolves to is CommonJS, the kernel does what Node
does: it wraps each file in a function with `require`, `module` and `exports`,
bundles everything the entry `require`s (relative files, JSON, other packages,
looked up through `node_modules` folders the way Node does, honouring the
`browser` field), and answers with an ES module. The export names come from
reading the source, as Node's own cjs-module-lexer does, so
`import { useState } from 'react'` works. `process.env.NODE_ENV` is
`"production"`. A Node built-in (`fs`, `path`...) that no installed package
replaces is an empty object, so code that only mentions it still loads.

### What else resolves

- Packages installed nested (`node_modules/a/node_modules/b`, because `a` needs
  another version of `b`) and a package's own `"#private"` imports, through the
  import map's `scopes` (`WOrS.npm.importMap()`, and the map npm puts in app pages).
- Peer dependencies are installed, as npm 7+ does.
- npm aliases (`"x": "npm:other-package@^1"`).

### How much of npm works

`node scripts/npm-survey.mjs` installs the most-downloaded packages in a real WOrS
and imports each one. On December 13, 2026, with the
200 most-downloaded packages that npm's search turns up:

| Of the 62 that installed in both runs | Before CommonJS etc. | After |
| ------------------------------------- | -------------------- | ----- |
| Import and work                       | 19 (31%)             | 47 (76%) |

The rest are mostly things that only make sense in Node: eslint, esbuild, glob
(it reads the disk with `fs`), `@esbuild/linux-x64` (a native binary), plus one
package that is only TypeScript types. React, chalk, debug and the Radix UI
primitives went from not working to working.

Why only 62 of 200: npm's registry sits behind Cloudflare, which stops answering a
headless browser after it has installed about 65 packages in a row, for minutes at
a time. A person installing things won't meet it. The script retries, then records
those as `install-failed`; run it again later for the rest.

## Making a WOrS app package

A package is a WOrS app if its `package.json` has a `wors` field, or it has an
`index.html` at the top. `examples/npm-dice` is a complete one.

```json
{
  "name": "wors-dice",
  "version": "1.0.0",
  "keywords": ["wors-app"],
  "wors": {
    "name": "Dice",
    "icon": "🎲",
    "entry": "index.html"
  },
  "dependencies": { "canvas-confetti": "^1.9.0" }
}
```

| `wors` field | Means                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| `name`       | The app's name on the desktop. Defaults to the package name.           |
| `icon`       | An emoji. Defaults to 📦.                                               |
| `entry`      | The page to open, relative to the package. Defaults to `index.html`.   |

`"wors": true` and `"wors": "app.html"` (just the entry) work too.

Installing one writes `/apps/<name>.wapp`, with an `npm` field saying which
package it came from, so `npm uninstall` can take it off the desktop again. Like
every WOrS app, it ships with its own complimentary copy of WOrS (2.4 GB), unless
Settings > Kernel says shared.

If the app has `dependencies`, npm installs them, and adds an import map to the
entry page so its bare imports (`import confetti from 'canvas-confetti'`) resolve
through the kernel route. The page itself is an ordinary web page: it runs as-is,
with every browser API, and can `import` WOrS's SDK from `/os/sdk.js` if it wants
syscalls. Where WOrS can, it runs the app on [its own origin](app-isolation.md), where
it reads and writes only its own folder (`~/.local/share/<app>`) and the files you
open with it or pick in its dialogs. Its package, `/node_modules` and `/etc/user.css`
are read-only to it. To pick up the user's
`/etc/user.css`, link `../../etc/user.css` from the entry page (it lives at
`fs/node_modules/<pkg>/`).

Add the `wors-app` keyword so the App Store finds it, then publish it the usual way,
from a computer with Node: `npm publish`. (WOrS's own `npm publish` is a 501: it
would need your npm token, and WOrS keeps no secrets.)

## Where things live

| Path                      | What                                                             |
| ------------------------- | ---------------------------------------------------------------- |
| `/node_modules/<pkg>`     | Installed packages, flat like npm 3+, nested only on a conflict. |
| `/var/lib/npm/world.json` | What you asked for, and what came along as a dependency.         |
| `/etc/npmrc`              | `registry=https://...` to use another registry.                  |
| `/apps/<name>.wapp`       | Desktop entries for app packages.                                |
