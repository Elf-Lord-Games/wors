# Developing WOrS in WOrS

WOrS is a web app, and you can develop it with web apps, inside WOrS. This page walks through the loop: get the source, edit it, build it, boot your edited copy, and send the change back as a pull request, without leaving the OS.

```text
user@wors:~$ gh repo clone                         # Elf-Lord-Games/wors -> ~/src/wors
user@wors:~$ cd ~/src/wors
user@wors:~/src/wors$ npm install                  # esbuild-wasm and the build's other dependencies
user@wors:~/src/wors$ code os/wm.js                # edit in Code
user@wors:~/src/wors$ hack                         # boot your copy from source
user@wors:~/src/wors$ npm run build                # rebuild runtime/dist/ and sw.js, in WOrS
user@wors:~/src/wors$ hack --bundles               # boot it exactly as it would ship
user@wors:~/src/wors$ gh status                    # what you changed
user@wors:~/src/wors$ gh diff sw.js
user@wors:~/src/wors$ gh auth login                # paste a GitHub token (hidden, not kept in history)
user@wors:~/src/wors$ gh pr create -t "Make the kernel worse"
Opened pull request #42: https://github.com/Elf-Lord-Games/wors/pull/42
```

Code's **▶ Run** button (Ctrl+Shift+B) does the same as `hack`, and **Changes** opens `gh status` in Terminal.

## 1. Getting the source: `gh repo clone`

Git's own protocol over HTTP ("smart HTTP") has no CORS headers, so a web page can't talk it to GitHub, and GitHub's tarball downloads (codeload.github.com) only allow GitHub's own origins. GitHub's REST API does allow any origin, and so does `raw.githubusercontent.com`, so `gh repo clone` uses those and no git:

1. `GET repos/{repo}/git/ref/heads/{branch}`, then `git/commits/{sha}`: the commit and its tree.
2. `GET repos/{repo}/git/trees/{tree}?recursive=1`: every file, with its git blob SHA and mode.
3. Each file from `raw.githubusercontent.com/{repo}/{commit}/{path}`, 8 at a time. That doesn't count against the API's rate limit (60 requests an hour without a token). When you're signed in, files come from `git/blobs/{sha}` instead, which works for private repositories too.

The clone remembers where it came from in `.git/wors.json`, which is not a git repository but a JSON file: the repository, branch, commit, tree, and every file's blob SHA and mode. `gh status` hashes your files the way git does (`sha1("blob <size>\0" + bytes)`, with `crypto.subtle`) and compares them, so it knows what's modified, added or deleted without a git index. `gh diff` fetches the original of each changed file and diffs it in the tab.

We considered isomorphic-git, a real git in JavaScript. It needs a CORS proxy for every fetch and push, which means either a server WOrS doesn't have or sending your token through someone else's, and it would be the biggest file in the repository. The REST API covers clone, commit, push and pull request, which is the whole loop.

## 2. Editing: Code

`apps/code/` is a code editor: a file tree, line numbers, syntax highlighting for JavaScript, CSS, HTML, JSON, Markdown, Python, shell, YAML and diffs, auto-indent, Tab and Shift+Tab to indent a selection, and Ctrl+S to save. When the folder is a clone, files you've changed are marked **M** (modified) or **A** (added) in the tree.

The highlighter is [Prism](https://prismjs.com) 1.30.0 (MIT), vendored unmodified in `apps/code/vendor/` so the OS makes no external requests. The editor is a transparent `<textarea>` over a highlighted `<pre>`, so typing, selection, undo and IME are the browser's own. The colours are `--wors-code-*` variables, so `/etc/user.css` can restyle them:

```css
body[data-app="code"] { --wors-code-keyword: hotpink; --wors-code-font: 15px/1.6 "Comic Sans MS"; }
```

Code is the default app for source files (`.js`, `.css`, `.json`, `.py`, ...). Notepad is still there, and still opens `.txt` and `.md` (Code opens them too: right-click > Open with, or `code <file>`).

Like every WOrS app, Code runs inside QuickJS (WebAssembly), where highlighting a 1,000-line file takes a few hundred milliseconds. So when highlighting is slow, Code shows the plain text while you type and highlights it when you pause.

## 3. Running your copy: dev machines (`hack`)

Two things stand in the way of simply opening `~/src/wors/index.html` in a window:

- **The kernel.** Your copy's `wm.js` would register `~/src/wors/sw.js` as its service worker, but browsers fetch service worker scripts straight from the network, never through a service worker, so a kernel that only exists in IndexedDB can't be registered. Running only the edited pages against the current kernel would test half the OS.
- **The build.** WOrS's pages don't run their source. `npm run build` bundles each page's scripts with esbuild into `runtime/dist/`, and the page runs the bundle in QuickJS. Editing `os/wm.js` doesn't change the bundle until you build again (see [Building](#building-npm-run-build)). Code that most people never need goes in a bundle of its own: write `await import('./chat.js')`, and the build makes `runtime/dist/os-chat.js`, fetched the first time that line runs. Chat's cryptography isn't in a bundle at all: it's [installed from npm](chat.md#where-a-backend-comes-from) when someone turns Chat on.

So the running kernel runs the edited kernel for you, and serves the edited pages from source. `hack` (or `POST sys/hack/<name> {"src": "/home/user/src/wors"}`) makes a **dev machine** at `hack/<name>/`:

- The host kernel reads your copy's `os/kernel.js` (or `sw.js`, in copies from before the QuickJS runtime) and evaluates it inside itself, so it runs in the host's QuickJS. It gets a borrowed `self`: its own scope (`hack/<name>/`), its own IndexedDB database (`hack-<name>:wors`, so a separate disk), and only its own windows as clients, so its broadcasts and the host's don't cross.
- Every request under `hack/<name>/` goes to the dev kernel's fetch handler first. Anything it doesn't answer (the OS's own HTML, JS and CSS) is served from the source folder in the filesystem.
- In **source mode** (the default), the host rewrites the copy's HTML as it serves it: each built `<script type="application/wors">` goes back to a `<script type="module">` of the source it was built from, and the QuickJS loader is left out. Edit `os/wm.js`, reload the dev machine, and your edit is running, with no build step. The catch is that in this mode the copy's apps run on the browser's own JavaScript engine, not in QuickJS, so a QuickJS-only bug won't show up.
- `hack --bundles` (`"mode": "bundles"`) serves the copy exactly as it would ship: its `runtime/dist/` bundles, each in its own QuickJS. Use it after `npm run build` to check what you're about to send.
- The copy's `wm.js` sees the `X-WOrS-Hosted-By` header on its first syscall and skips registering a service worker.
- Save the kernel and the next request boots the new one (the host compares the file's modification time). If it doesn't parse or it crashes, you get `502 Bad Gateway`, and the details are in the host's `dmesg`.

`hack ls` lists dev machines and `hack rm <name>` deletes one and its disk (not the source). In theory a dev machine can make dev machines of its own. Please don't.

### Limits

- **Your copy has to be new enough.** A copy from before this change registers a service worker and fails to boot. Clone a branch that has it (`gh repo clone -b <branch>`) if you're testing an old one.
- **The host's kernel decides what a kernel can do.** The dev kernel's code is yours, but it runs inside the host's service worker: its install and activate events never fire, `registration.update()` does nothing, and if it caches with the Cache API it shares the host's caches.
- **Isolation is by convention.** A dev machine has its own disk and its own messages, but it's the same origin as the host, so its pages could open the host's IndexedDB directly if they wanted to. `localStorage` (window positions, terminal history, the sign-in) is shared.
- **Changing the database schema** while a dev machine is running can block on the old kernel's open connection. `hack` again, or `hack rm` and start over.
- **Changes to `runtime/` and `scripts/build.mjs`** (the QuickJS bridge and the build) only take effect in `--bundles` mode, after `npm run build`.
- **Bare metal and ISO changes** (`boot/`) can be edited and sent back, but not run: they need QEMU, which the CI workflow does for you.

## 4. Building: `npm run build`

`npm install` in the clone installs the project's dependencies from its `package.json` into `~/src/wors/node_modules/`, the way npm does: dependencies and devDependencies, with optional ones (native binaries) skipped. The one the build needs is `esbuild-wasm`, esbuild compiled to WebAssembly by esbuild's author. `npm run build` then runs `node scripts/build.mjs`, and WOrS has a small `node` for it:

- [`os/node/worker.js`](../os/node/worker.js) runs in a Web Worker. It bundles the script with esbuild-wasm itself (Node's builtins are mapped to shims in [`os/node/builtins.js`](../os/node/builtins.js), and `import 'esbuild'` to esbuild-wasm), then runs the bundle on the browser's JavaScript engine.
- `fs` and `fs/promises` are the WOrS filesystem over HTTP, so `build.mjs` reads and writes `~/src/wors` with ordinary syscalls. `path`, `url`, `crypto` (`sha1` and `sha256` hashes), `process`, `Buffer`, `events`, `os` and `util` cover what the build uses.
- esbuild's Go code reads source files through a Node-style `fs` too ([`os/node/gofs.js`](../os/node/gofs.js)), so it resolves imports and reads files itself, the same way it does under Node.
- Builtins a build tool shouldn't need (`child_process`, `http`, `net`, `worker_threads`, `zlib`, ...) fail with `501 Not Implemented`, naming the module. `node` is for build scripts, not servers.

The result is **byte-identical** to `npm run build` under Node: every bundle in `runtime/dist/`, `sw.js`, the third-party notices and the HTML pages. A test (`tests/browser/self-build.spec.js`) checks that on every run, then edits `os/wm.js`, rebuilds, and boots the result with `hack --bundles`. A full build takes about 6 seconds in Chromium on a laptop.

`node` runs build scripts on the browser's JavaScript and WebAssembly engines, in a worker, rather than in QuickJS like WOrS's apps, for the same reasons as [WASI programs](wasi.md#why-this-is-still-a-web-app): it's plain web platform, its only way out is WOrS's HTTP syscalls, and a build in QuickJS would take minutes instead of seconds.

`npm run <script>` runs `package.json` scripts made of `node ...` commands joined by `&&`. Pipes, redirects and `;` in a script are `501 Not Implemented`, and so is `npm exec` (`npx` still launches WOrS app packages). Plain `node script.mjs args...` works in Terminal too.

## 5. Sending it back: `gh pr create`

`gh auth login` asks for a GitHub token in a hidden prompt. A classic token with the `public_repo` scope works, and so does a fine-grained one with Contents and Pull requests (read and write). It's saved to `/home/user/.config/gh/token`, outside the clone, so it can't be committed. It's never put in a URL or a log: the only place it goes is an `Authorization` header to `api.github.com`. The answer to the prompt isn't echoed or added to the terminal's history.

`gh pr create -t <title> [-b <body>] [--branch <name>] [--draft]` then uses GitHub's Git Data API:

1. If you can push to the repository, the branch goes there; otherwise GitHub forks it to your account first (`POST repos/{repo}/forks`) and the branch goes on the fork.
2. `POST git/blobs` for each added or modified file (base64, so binary files work).
3. `POST git/trees` with the clone's tree as `base_tree`, the new blobs, and `sha: null` for deleted files. File modes are kept, so executable scripts stay executable.
4. `POST git/commits` with the clone's commit as the parent, then `POST git/refs` for the branch (`wors/<title>` unless you pick one).
5. `POST pulls` against the branch you cloned.

The pull request includes everything `gh status` lists, so run `npm run build` first and the rebuilt `runtime/dist/` and `sw.js` go with your source change, as they do in a pull request made outside WOrS. `node_modules/` is left out, because the clone's `.gitignore` says so (`gh status` reads it). If you changed source and didn't rebuild, the pull request body says the bundles still need `npm run build`.

The clone then sits on the new commit. Edit more and run `gh pr create` again to push another commit to the same branch, which updates the same pull request. `gh pr view [--web]` shows it.

Commits are authored by the account the token belongs to, with GitHub's privacy settings applied to its email.

### Limits

- **No merging, rebasing or pulling.** A clone starts from one commit, and pushes add commits on top of it. If `main` moves on, GitHub shows the conflicts on the pull request; or clone again.
- **One branch per clone.** For a second pull request, clone again into another folder: `gh repo clone Elf-Lord-Games/wors ~/src/wors-2`.
- **The token is stored in plain text** in IndexedDB, like everything else in WOrS. Anything that can read this site's storage (other same-origin pages, browser extensions, someone at your computer) can read it. Use a fine-grained token limited to the repositories you need, and `gh auth logout` when you're done.
- **Big repositories** are slow: one request per file, and GitHub stops listing trees at 100,000 entries (you get `507 Insufficient Storage`).

## Errors

As everywhere in WOrS, every error is an HTTP status code: GitHub's own (`401` for a bad token, `403`/`429` when rate limited, `422` when GitHub disagrees), plus `304 Not Modified` when there's nothing to commit, `409 Conflict` when the folder or branch already exists, `424 Failed Dependency` when `hack` can't find a WOrS in the folder, `502 Bad Gateway` when your kernel doesn't boot, and `501 Not Implemented` if you type `git`.
