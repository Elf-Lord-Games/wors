# App isolation: the design

**Status: a proposal, not built.** Nothing here is decided until the owner approves it. [Decisions needed](#decisions-needed) lists the open questions.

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

1. The window manager points the frame at `http://todo.app.localhost:<port>/.wors/boot.html`. The host serves exactly two files on app origins, `boot.html` and the proxy service worker. Nothing else, and none of the host API (`/_host/...`).
2. `boot.html` registers the proxy service worker and waits for it to take control.
3. The window manager creates a `MessageChannel` and posts one end to the frame with `targetOrigin` set to `http://todo.app.localhost:<port>`, so no other page can receive it. `boot.html` passes the port to the service worker.
4. `boot.html` navigates to the app's entry page. The proxy service worker answers by asking the window manager for `/apps/todo/index.html`, and so on for each file.

### A syscall

The proxy service worker turns each request into a message `{ id, method, url, headers, body }` and sends it on the port. The window manager:

1. drops any `X-WOrS-Sudo` and `X-WOrS-App` the app sent;
2. adds `X-WOrS-App: todo`;
3. calls the kernel with `fetch`, and sends back `{ id, status, headers, body }`.

The app sees an ordinary `Response`. A denied request is a `403 Forbidden` with a reason, like every other error in WOrS.

The kernel trusts `X-WOrS-App` because only system-origin code can reach it. App origins have their own service worker, so their requests never reach the kernel directly.

### What else changes in the SDK

The SDK calls `window.top.wors` for toasts, hotkeys and dialogs. That throws across origins, so in an isolated app those calls go over the same port as messages (`{ wors: 'toast', ... }`). The SDK already falls back when the window manager isn't reachable. This adds a third path.

### Where it runs

| Platform | Serves the app origins | Status |
| --- | --- | --- |
| Bare metal | The host, which already serves WOrS's files and checks which origin a request comes from | Adds `*.app.localhost:<port>` |
| Desktop app | `desktop/server.js`, which already checks `Host` | Adds `*.app.localhost:<port>` |
| WOrS kernel (stage 3) | The same host core | Comes free, if the engine treats `*.localhost` as loopback |
| WOrS Lite | GitHub Pages: one origin, no wildcard names | Can't isolate. See [decisions](#decisions-needed) |

## Permissions

### What an app gets without asking

- Read-only: its own code, `/apps/<app>/`.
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

An app's manifest can say what it would like (`"wants": ["~/Pictures:r"]`). The installer shows that list, and you choose what to grant. Granting `~` as a whole is never offered.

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
- **Uninstalling must clear the app's origin.** The host serves `Clear-Site-Data: "*"` on that origin when an app is removed.
- **A changed port is a changed origin,** so an app's own IndexedDB stays with the port. That's already true of WOrS itself in the desktop app.

## The plan

Each step ends with tests that would fail without it.

1. **The bridge.** The host and `desktop/server.js` serve `boot.html` and the proxy service worker on `*.app.localhost`, and the window manager opens one example app there. Test: the app works, `window.top.document` throws, and its requests reach the kernel with `X-WOrS-App`.
2. **Grants.** The kernel checks `/etc/grants`, and the window manager adds `sdk.pick` and Open With. Test: the example app can read a picked file, and gets `403` for `~/.config/gh/token` and for `/etc/grants`.
3. **Installed apps open isolated** on bare metal and in the desktop app. The store shows what an app asks for. Settings > Apps shows and revokes grants.
4. **`sudo` prompts** for isolated apps.
5. **Secrets.** The `secret` flag, encryption at rest, and backups that leave them out. `gh`, Chat and the Assistant mark their secrets.

Rough size: about 150 lines in the window manager, 100 in the kernel, 120 for `boot.html` and the proxy service worker, and 20 in each server.

## Decisions needed

1. **WOrS Lite.** GitHub Pages serves one origin, so Lite can't give apps their own. The options:
   - **(a) Recommended:** Lite installs apps the way it does today, says at install time that the app can see all your files, and marks such apps in Settings. It's honest, and it costs nothing.
   - **(b)** A second domain just for apps. That separates apps from the OS, but not from each other, and someone has to own the domain.
2. **Granting at install.** Should the installer offer the folders an app asks for, or should apps get files only through the picker and Open With? The picker alone is safer and simpler. Asking at install is friendlier for apps like a photo viewer.
3. **Shipped apps stay trusted?** Recommended yes for now. They're part of the OS.
