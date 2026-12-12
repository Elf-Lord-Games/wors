# WOrS, the desktop app

WOrS in Electron. The browser version is **WOrS Lite**; this is the full WOrS, which means it ships its own copy of Chromium, like every app installed in WOrS ships its own copy of WOrS. It was always going to end up here.

```sh
npm install
npm start        # WOrS, full window
npm run dev      # plus DevTools, and edits rebuild the bundles
npm run dist     # build installers into dist/ (electron-builder)
```

Builds for Windows (installer and portable `.exe`), Linux (`.AppImage`, `.tar.gz`) and macOS (`.dmg`, `.zip`) come from the **Desktop app (Electron)** workflow, and are attached to every `v*` release. They're unsigned, so Windows SmartScreen and macOS Gatekeeper will warn you. Fair enough.

## Flags

| Flag | Does |
| --- | --- |
| `--dev` | Turns off WOrS updates and serves the working tree (from source, `desktop/..`; when packaged, the current folder or `--root`), opens DevTools, and rebuilds the bundles (`scripts/build.mjs`, run with Electron's own Node) when files under `os/`, `apps/`, `runtime/` or `examples/` change. Needs `npm ci` in the repo root once. |
| `--root=<folder>` | Serve WOrS from another checkout. |
| `--port=<n>` | Listen on another port (default 9677). A different port is a different origin, which is a different disk. |
| `--profile=<folder>` | Keep Electron's data (your WOrS disk) in another folder. Also lets a second copy run. |

With npm, pass flags after `--`: `npm start -- --root=../../other-wors`.

## Hotkeys

These are the app's own. WOrS's hotkeys (Ctrl+Space, Alt+T, ...) work as usual.

| Hotkey | Does |
| --- | --- |
| F12, Ctrl+Shift+I | DevTools |
| Ctrl+Shift+R | Reload WOrS (a reboot), skipping the cache |
| F11 | Full screen |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom |

On macOS, use Cmd instead of Ctrl.

## How it works

Four files, kept thin on purpose. Features go in WOrS, not here.

- [`server.js`](server.js) serves the WOrS folder on `http://127.0.0.1:9677`, plus `_host/info`, `_host/poweroff` and `_host/reboot`, the same contract as [`boot/host/wors-host.py`](../boot/host/wors-host.py) on bare metal. The power endpoints need an `X-WOrS-Host: 1` header, which another origin can't send without a CORS preflight, and preflights are always refused. It also checks the `Host` header, so DNS rebinding can't reach it. `_host/info` says `"kind": "electron"`, and WOrS uses that to tell Electron from bare metal: the boot log, the start menu and the tray say so, and the body gets the `wors-electron` class (bare metal gets `wors-bare-metal`).
- [`update.js`](update.js) installs WOrS updates the way `wors-host.py` does on bare metal ([#6](https://github.com/Elf-Lord-Games/wors/pull/6)). `POST _host/update {"tag": "v1.2.3"}` downloads that release's tarball from GitHub, unpacks it into `<user data>/wors-updates/releases/<tag>`, and serves it instead of the built-in copy from the next reboot. It answers `{ok, installed, version}`, or 400 (bad tag), 409 (already installing) or 502 (download failed). `POST _host/rollback` goes back to the built-in copy. `_host/info` reports `version` (the WOrS being served), `builtin`, `updated` and `update: true`, which is how the kernel's `sys/update` knows it can install. Updates are off with `--dev` or `--root`, because then you're serving your own checkout, so `sys/update` answers 501 there. This updates WOrS, not the Electron shell: a new shell is a new download from the releases. (No electron-updater yet.)
- [`main.js`](main.js) creates the window and unchains it:
  - drops `X-Frame-Options`, and the `frame-ancestors` part of `Content-Security-Policy`, from every framed page;
  - adds CORS headers to the responses of requests WOrS makes to other origins, and answers their preflights, so `fetch()` from WOrS reaches any site. It never adds cookies a request didn't ask for;
  - does the privileged half of the WOrS Unchained protocol: fetching past CORS for the Browser, catching downloads from pages in the Browser so they land in `~/Downloads` in WOrS, and reporting load errors;
  - opens websites' new windows in your real browser, and stops framed pages from navigating WOrS away.
- [`preload.js`](preload.js) runs in every frame, like the WOrS Unchained extension's content scripts, and speaks the same `postMessage` protocol (`worsUnchained: 'hello'`, `'adopt'`, `'page'`, `'fetch'`, ...). To the Browser, Electron looks like WOrS with the extension installed, so the Browser needs no Electron-specific code.

### Why `http://127.0.0.1` and not a custom scheme

The kernel is a service worker, so WOrS needs a secure context. A privileged custom scheme (`wors://`) would work for that, but 127.0.0.1 was the better fit:

- It's what bare metal does (`wors-host.py` on `127.0.0.1:8080`), so `_host/*` and everything else work the same way in both.
- The WOrS Unchained protocol trusts WOrS by origin, and recognizes `http://localhost` and `http://127.0.0.1`. A custom scheme would need changes in the Browser and the extension.
- Service workers, `fetch()` and IndexedDB on a custom scheme each have their own Electron edge cases. On `http://127.0.0.1` they're just Chromium.

The cost is a real TCP port. The server listens on 127.0.0.1 only, serves nothing but the WOrS folder, and treats `_host/*` like `wors-host.py` does.

## Limits

- Sites that check `window.top` in JavaScript can still refuse to run in a frame.
- Signing in to some sites inside the Browser can fail: third-party cookie rules still apply to framed pages. Framed sites can ask for storage access, which helps some of them.
- Framed sites get only harmless permissions (full screen, pointer lock, clipboard write, notifications, storage access). WOrS itself gets everything.
- A download is matched to the Browser tab by origin, falling back to the tab that reported last. With several Browser tabs open on different sites, a download from a CDN can land in the wrong tab's queue (it still lands in `~/Downloads`).

## Screenshots

The Browser from [#3](https://github.com/Elf-Lord-Games/wors/pull/3) loading Google inside WOrS (desktop app), and the start menu saying where it's running:

![Google in the WOrS Browser](docs/browser-google.jpg)

![The start menu: WOrS 0.3.0 · Electron](docs/start-menu.jpg)
