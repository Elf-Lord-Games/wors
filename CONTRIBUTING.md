# Contributing to WOrS

Thanks for helping make the **W**eb **O**pe**r**ating **S**ystem worse. Better. Worse.

## How work happens

- `main` is what's live on GitHub Pages. Every push to it redeploys https://elf-lord-games.github.io/wors/.
- Work on a branch and open a pull request. Name branches by what they do: `feat/tabs-in-browser`, `fix/media-seek`, `boot/uefi`.
- Keep a PR to one idea. Two ideas, two PRs.
- The **Checks** workflow runs on every PR (syntax of every JS, Python and shell file, plus the App Store catalog). It must pass.
- PRs that touch `boot/` also build and boot the ISO in QEMU (**Bootable ISO** workflow, about 20 minutes). Its boot screenshots and `serial.log` are under the run's artifacts.
- Someone other than the author reviews and merges.

## Running it

There are two editions, built from the same files: **WOrS**, the Electron desktop app in [`desktop/`](desktop), and **WOrS Lite**, the plain browser version that GitHub Pages serves. A change to WOrS itself works in both. Check it in both when it touches the Browser, networking, or power.

### WOrS (desktop app)

Install Node.js 22+, then:

```sh
cd desktop
npm install
npm run dev
```

`npm run dev` serves your working tree, opens DevTools, and rebuilds the bundles whenever you save a file under `os/`, `apps/`, `runtime/` or `examples/` (run `npm ci` in the repo root once, for esbuild). Press Ctrl+Shift+R to reload WOrS and see the change. F12 or Ctrl+Shift+I toggles DevTools. `npm start` is the same without the extras.

Keep the Electron side thin. `desktop/` only does what a web page can't: serve WOrS, answer `_host/*`, unblock frames and CORS, and the privileged half of the WOrS Unchained protocol. New features go in WOrS, where WOrS Lite gets them too. PRs that touch `desktop/` also build the app for Windows, Linux and macOS (**Desktop app (Electron)** workflow); the builds are under the run's artifacts.

### WOrS Lite (browser)

Generated bundles and the QuickJS WASM engine are checked in, so the folder can be served directly over localhost (service workers need `localhost` or HTTPS):

```sh
python -m http.server 8000
```

Then open http://localhost:8000. To start from a clean machine, use Settings > Storage > Factory reset, or clear the site's data.

For source changes, install Node.js 22+, run `npm ci`, and regenerate the bundles with `npm run build`. Commit the generated assets with the source. Run `npm test` and `npm run test:browser`; the README describes browser setup. On CI a failed browser test is retried once, and one that passes on the retry is reported as flaky: fix it rather than relying on the retry.

The kernel source is `os/kernel.js`; `sw.js` is its generated service-worker host. If you change the kernel, bump `KERNEL_VERSION` and run `npm run build`. The build fingerprints the inner kernel in the host loader so existing installs pick up the change.

## House rules

WOrS is a joke that has to actually work. A change should keep both halves true:

- **Everything is a web app**, including the OS. New features go in the web layer: the kernel (`os/kernel.js`), the window manager (`os/wm.js`), or an app in `apps/`. WOrS code runs inside QuickJS/WebAssembly, with browser APIs supplied by `runtime/`. The only host code is `boot/host/wors-host.py` on bare metal and `desktop/` in Electron, and both should stay tiny.
- **Every error is an HTTP status code.** Syscalls are HTTP requests to `fs/`, `sys/` and `dev/`. Pick the funniest status code that is still correct.
- **Everything visible is CSS-themeable** through `/etc/user.css`. Use the `--wors-*` variables and `wors-` class names in `os/theme.css`, not hard-coded colors.
- **All paths are relative.** WOrS is hosted at a subpath (`/wors/`), so never use a leading `/` for files in the repo.
- **No external requests by default.** The OS shouldn't phone anywhere until the user opens a website or an app that does.
- **It should be usable.** Idiotic is fine; broken is not.

## Adding an app to the App Store

Add an entry to [`apps/store/catalog.js`](apps/store/catalog.js). The app must allow being embedded in an iframe: no `X-Frame-Options` and no CSP `frame-ancestors` that excludes other sites. Check with:

```sh
curl -sI https://example.com/ | grep -iE 'x-frame-options|content-security-policy'
```

Then open it in the WOrS Browser to make sure it actually renders.

## Writing a WOrS app

A plain web app needs nothing from WOrS: install it from a URL or a folder. To talk to the OS, import [`os/sdk.js`](os/sdk.js) and use `fs`, `proc`, `open`, `run`, `notify` and `applyTheme`. The built-in apps in `apps/` are the examples.

## License

By contributing, you agree that your contributions are licensed under the MIT License.
