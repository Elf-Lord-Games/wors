# App isolation: the design

**Status: approved; all five steps built.** Apps marked `"isolated": true` run on their own origin in the desktop app, on bare metal and under `scripts/serve.mjs`. The kernel enforces grants, and the file picker and Open With grant files. Apps installed from the Store or from files are isolated by default. `sudo` from an isolated app asks the person first. Secrets are encrypted at rest, never served to an installed app, and left out of backups. [The plan](#the-plan) says what's done.

## The problem

Every WOrS app runs in a same-origin iframe. Same origin means the browser treats an app and the desktop as one program:

- An app can reach into the desktop page (`window.top`) and into any other app's window.
- An app can `fetch('/fs/...')` anything, so it can read your whole filesystem, including the GitHub token in `~/.config/gh/token`.
- An app can open the kernel's IndexedDB directly and skip the kernel altogether.
- `sudo` is a header any app can add.

The kernel can't fix this by checking who's asking. It sees a request's `clientId`, but a same-origin app can make the request from the desktop's window instead of its own. Per-app permissions need a wall the browser enforces, and in a browser that wall is the **origin**.

## The short version

1. **Each installed app gets its own origin:** `http://<app>.app.localhost:<port>/`. The browser then stops it from touching the desktop, other apps, or the kernel's storage, and gives it its own IndexedDB and `localStorage`.
2. **The app reaches the OS through the window manager.** The window manager hands each app window a private `MessageChannel` port. Requests that come in on that port can only be from that app, so the window manager knows who's asking. It forwards them to the kernel with an `X-WOrS-App: <app>` header that apps can't set themselves.
3. **Syscalls stay HTTP.** The app's origin runs a small service worker that forwards `fetch('/fs/...')` over the port. The app's code and the SDK don't change: requests, responses and status codes, exactly as now.
4. **The kernel checks grants.** An app gets its own folders. It gets anything else only when you grant it, usually by picking a file in a dialog the window manager draws.
5. **Secrets are walled off.** Files marked secret are never served to an app, whatever it's granted, and they're encrypted at rest.

Apps that ship with WOrS (everything under `/apps/` in this repository) stay where they are, on the system origin, trusted. Isolation is for apps you install.

## Why this way

We tried the alternatives in Chromium before writing this down:

| Approach | What happened | Verdict |
| --- | --- | --- |
| Same-origin iframe (today) | The frame can read the desktop's DOM, and its `fetch` goes to the kernel | No isolation |
| `sandbox="allow-scripts"` (an opaque origin) | The frame can't touch the desktop, but it also can't use IndexedDB, and the kernel never sees its requests, so its files can't be served to it | Isolated, but apps can't load their own files. Blob URLs and `srcdoc` break relative imports and CSS `url()`s |
| A separate origin, `app1.localhost` | The frame can't touch the desktop, it's a secure context, it has its own IndexedDB, and it can run its own service worker | **Works** |

Chromium resolves every `*.localhost` name to the loopback address on its own, with no DNS and no hosts file, and treats it as a secure context.

This is how other web-based systems did it too. Firefox OS gave every app its own `app://` origin, and Chrome OS runs each web app on its own origin.

## How it fits together

```
 desktop (system origin)                     app window (todo.app.localhost)
 ┌────────────────────────────┐              ┌───────────────────────────────┐
 │ window manager             │  port        │ app page:  fetch('/fs/...')   │
 │  - one MessageChannel per  │◄────────────►│        │                      │
 │    app window              │              │        ▼                      │
 │  - adds X-WOrS-App: todo   │              │ app's service worker (proxy)  │
 │  - draws pickers, prompts  │              └───────────────────────────────┘
 │        │                   │
 │        ▼                   │
 │ kernel (service worker)    │
 │  - checks /etc/grants/todo │
 └────────────────────────────┘
```

### Opening an app

1. The window manager asks `GET .wors/isolation` at boot. Servers that can do this answer `{"suffix": "app.localhost"}`. GitHub Pages answers 404, so on Lite isolated apps open the old way.
2. The window manager points the frame at `http://todo.app.localhost:<port>/.wors/boot.html?to=/fs/apps/todo/index.html`. The server serves exactly three files on app origins (`os/app/boot.html`, `client.js` and `sw.js`). Nothing else, and none of the host API.
3. `boot.html` registers the proxy service worker for the whole origin and waits for it to take control, then goes to `to`.
4. Every page of the app gets `client.js`: the proxy service worker adds it to each HTML page it serves. It asks the desktop for a port. `os/isolation.js` on the desktop finds which frame asked, checks that the message came from that frame's own app origin, and replies with a fresh `MessageChannel` port, sent only to that origin.

`os/isolation.js` runs as plain page JavaScript. The window manager runs in QuickJS, which has no `MessageChannel`. The frame's `data-app` attribute, which only the window manager writes, says which app a window belongs to.

### A syscall

The proxy service worker turns each request into a message `{ method, url, headers, body }`. It sends that message, with a reply port, to one of the app's windows, and `client.js` passes it on over that window's port. Going through a window means a service worker that the browser stopped and restarted loses nothing. `os/isolation.js` then:

1. refuses `_host/` and `hack/` (`403`), and anything outside WOrS;
2. drops every `X-WOrS-*` header the app sent (except `X-WOrS-Parents`), so `sudo` and a forged `X-WOrS-App` go nowhere;
3. adds `X-WOrS-App: todo`, and rewrites WebDAV's `Destination` from the app's origin to WOrS's;
4. calls the kernel with `fetch`, and sends back `{ status, headers, body }` on the reply port.

`GET /sys/whoami` says who the kernel thinks is asking: `{"app": "todo", "isolated": true}` for an isolated app, `{"app": null}` for the system.

The app sees an ordinary `Response`. A denied request is a `403 Forbidden` with a reason, like every other error in WOrS.

The kernel trusts `X-WOrS-App` because only system-origin code can reach it. App origins have their own service worker, so their requests never reach the kernel directly.

### What else changes in the SDK

The SDK calls `window.top.wors` for toasts, hotkeys and dialogs. That throws across origins, so in an isolated app those calls go over the same port as messages. `sdk.toast` sends `{ wors: 'toast' }`. `client.js` sends key presses with Alt, Ctrl or Meta, so WOrS's shortcuts (Alt+Q and the rest) work in any isolated app, even one that doesn't use the SDK. Dialogs are still to do.

### Where it runs

| Platform | Serves the app origins | Status |
| --- | --- | --- |
| Bare metal | The host, which already serves WOrS's files and checks which origin a request comes from | Adds `*.app.localhost:<port>` |
| Desktop app | `desktop/server.js`, which already checks `Host` | Adds `*.app.localhost:<port>` |
| WOrS kernel (stage 3) | The same host core | Comes free, if the engine treats `*.localhost` as loopback |
| WOrS Lite | GitHub Pages: one origin, no wildcard names | Can't isolate. See [decisions](#decisions) |

## App names

`<app>` is the app's folder in `/apps`. An app from npm runs from `/node_modules`, so it's `npm--<package>`, plus a hash when a host name can't hold the package's name exactly: `@a/b` and `a-b` stay two apps. `os/appid.js` decides, for the kernel, the window manager and Settings alike.

## Permissions

### What an app gets without asking

- Read-only: its own code, `/apps/<app>/`, every npm package in `/node_modules`, and the theme, `/etc/user.css`.
- Read and write: its own data folder, `/home/user/.local/share/<app>/`.
- Its own origin's IndexedDB, `localStorage` and cache, like any website.
- Public system files it needs to run: `/os/` (the SDK, the theme).

### Granting more

Grants live in `/etc/grants/<app>.json`. The kernel refuses every request from an app to `/etc/grants`, so an app can't grant itself anything.

```json
{ "paths": { "/home/user/Documents/report.docx": "rw", "/home/user/Pictures": "r" } }
```

You grant access in three ways:

1. **Picking a file or folder.** `sdk.pick({ mode: 'open' | 'save' | 'folder' })` asks the window manager to show its own file dialog. Whatever you pick is granted to that app. The app learns only what you picked. This is the browser's File System Access idea, and it needs no permission prompts.
2. **Open With.** Opening a file from Files with an app grants that file to the app.
3. **Settings > Apps.** Lists every app's grants. You can add or revoke them there.

Installing an app grants it nothing beyond its own folders. Apps get your files only through the picker and Open With. Asking for folders at install time could come later. Granting `~` as a whole is never offered.

The kernel checks grants on every request that carries `X-WOrS-App`: the longest granted prefix wins. Anything not granted is `403`.

### `sudo`

For an isolated app, `sudo` becomes a real permission. Instead of passing the header on, the window manager shows a prompt naming the app and what it wants to do. The app's frame is on another origin, so it can't click the prompt itself. System apps keep today's behavior until WOrS has users and passwords.

## Secrets

A secret is a file the OS needs but no installed app should see: the GitHub token, Chat's private keys, the Assistant's API key.

1. **Marked, not guessed.** The SDK writes secrets with `fs.write(path, value, { secret: true })`, which sends `X-WOrS-Secret: 1`. The kernel records that in the file's metadata.
2. **Never served to an app.** A request with `X-WOrS-App` gets `403` for a secret file, whatever the app's grants say. Granting a folder doesn't grant the secrets inside it.
3. **Encrypted at rest.** The kernel encrypts secret files with AES-GCM. The key is a non-extractable `CryptoKey` kept in its IndexedDB, so the raw bytes on disk and in backups are useless without that browser profile.
4. **Left out of backups and exports** unless you ask to include them.

Honestly, this protects secrets from installed apps and from someone copying the disk or a backup. It does not protect them from code running as the system, or from someone who can run code in your browser profile. A password-derived key can come later, with user accounts.

## What isn't covered

- **Network access.** An isolated app can still `fetch` the internet, as any website can. Limiting that would need the host's help, and is a later step.
- **Cross-app links.** Apps that want to talk to each other would need a channel the window manager brokers. Nothing asks for that yet.
- **Shipped apps.** They stay trusted. Moving Files, Terminal and the others onto their own origins is possible later, but they need broad access anyway.

## Known costs

- **A slower first load.** Every file of an isolated app crosses two `postMessage` hops. Both are in-process, and the proxy service worker can cache the app's code, since `/apps/<app>/` is read-only to it.
- **Service workers stop when idle.** When the proxy service worker restarts it has lost its port. It then asks one of its windows to request a new one from the window manager.
- **Uninstalling clears the app's origin.** `W.uninstall()` closes the app's windows, then removes its `.wapp`, its files and its grants. The desktop then opens the app's `/.wors/boot.html?forget` in a hidden frame, which deletes what the app kept there: IndexedDB, caches, local storage, its file system and its service workers. Another app could open that page too, so it does nothing until the desktop says yes. `~/.local/share/<app>` is an ordinary folder of yours and stays.
- **A changed port is a changed origin,** so an app's own IndexedDB stays with the port. That's already true of WOrS itself in the desktop app.

## The plan

Each step ends with tests that would fail without it.

1. **The bridge. Done.** `boot/host/wors-host.py`, `desktop/server.js` and `scripts/serve.mjs` serve the app origins. Apps whose `.wapp` says `"isolated": true` open there. `tests/browser/isolation.spec.js` checks, at the root and under a base path, that such an app:
   - can't reach the desktop's DOM;
   - is `iso-demo` to the kernel, even when it sends its own `X-WOrS-App`;
   - gets `403` for `_host/` and for `sudo`;
   - reads and writes files through the SDK;
   - shows a toast;
   - closes with Alt+Q.

   With the header filter removed, the `sudo` check fails. The host core for the WOrS kernel (`host/core/host.js`) doesn't serve app origins yet.
2. **Grants. Done.** For any request with `X-WOrS-App`, the kernel (`appGate` in `os/kernel.js`) allows:
   - reading the app's own code, and anything in its own data folder;
   - what `/etc/grants/<app>.json` grants, by the longest granted prefix (never `/`, `/home` or `~` as a whole);
   - `/sys` `whoami`, `time`, `uname` and `notify`, and its own processes;
   - reading `node_modules`.

   Everything else, `/etc/grants` and `/dev` included, is `403`. Spawning a process is system-only, and spawning an isolated app with `args.path` grants it that file (Open With). `tests/browser/isolation.spec.js` covers these; turning the gate off, or letting a read-only grant write, fails it. `sdk.pick({ mode: 'open' | 'save' | 'folder' })` in an isolated app asks the desktop, which shows its own dialog (the app can't see into it) and grants the app the path the person chose, read and write. The test picks one file and checks that the app can read it but not the file beside it.
3. **Installed apps open isolated. Done.** The Store's installer and `sdk.installFiles` write `"isolated": true`. `sdk.canIsolate()` asks the server's `.wors/isolation`. On Lite, the Store asks first (*"...will be able to read and change all your files"*). **Settings > App permissions** lists each installed app's grants, with Revoke, and says on Lite that apps aren't kept apart. Apps installed from a URL (`installUrl`) live on someone else's origin already, and the apps WOrS ships are unchanged.
4. **`sudo` prompts. Done.** When an isolated app sends `X-WOrS-Sudo`, `os/isolation.js` shows a prompt in the desktop: *"Allow Iso demo to delete /boot/kernel.js?"*, with **Allow once** and **Don't allow**, one prompt at a time. Only on Allow does it pass `X-WOrS-Sudo` on, for that one request, and the kernel then lets it past the grant checks. Nothing, prompt or not, lets an app change `/etc/grants`. The tests cover refusing, allowing once (the next request without `sudo` is `403` again) and `/etc/grants`. A desktop that doesn't ask, or a kernel that ignores the allowed `sudo`, fails them.
5. **Secrets. Done.**
   - `fs.write(path, value, { secret: true })` sends `X-WOrS-Secret: 1`, and a secret stays secret when it's overwritten.
   - The kernel encrypts the file with AES-GCM through two small native bindings, `__seal` and `__unseal` (`runtime/sealed.js`). Their key is non-extractable and lives in the `wors-keys` IndexedDB, so it never enters QuickJS.
   - Listings mark secrets with `"secret": true`.
   - An installed app gets `403` for a secret, whatever its grants say.
   - Settings' backup leaves secrets out unless you tick **Include keys and tokens**. When it includes them, it lists them in `.wors-secrets.json`, so a restore keeps them secret.
   - `gh`'s token, the Assistant's API keys and Chat's account (its private key) are marked as secrets. Files already written stay as they are until they're next saved.
   - `tests/browser/secrets.spec.js` covers all of this. Storing secrets in plain text, skipping the check for apps, or backing everything up each fails it.

Rough size: about 150 lines in the window manager, 100 in the kernel, 120 for `boot.html` and the proxy service worker, and 20 in each server.

## Decisions

Approved by the owner on 2026-12-22:

1. **WOrS Lite** installs apps the way it does today. It says at install time that the app can see all your files, and marks such apps in Settings. GitHub Pages serves one origin, so Lite can't give apps their own. A second domain would separate apps from the OS but not from each other.
2. **Apps get files only through the picker and Open With.** The installer doesn't offer folders.
3. **Shipped apps stay trusted** for now. They're part of the OS.
