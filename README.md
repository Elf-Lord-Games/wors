# WOrS: the **W**eb **O**pe**r**ating **S**ystem

> You know how everything these days seems to be a web app?
> So let's take that a step further.

WOrS is an operating system where **everything is a web app**, including the operating system. It takes the web app trend as far as it will go, and then keeps going. It's also fully usable, even though no reasonable person would want to use it.

**Try it:** https://elf-lord-games.github.io/wors/ (that's **WOrS Lite**), or get **WOrS** for Windows, Linux or macOS from the [releases](../../releases).

![How WOrS works: apps are iframes, the SDK turns their calls into HTTP requests, the service-worker kernel answers them with status codes, and files live in IndexedDB over WebDAV. Underneath, it runs in a browser tab, in Electron, or on bare metal.](docs/how-it-works.svg)

WOrS comes in three forms. The same WOrS runs in all of them:

| | **WOrS** (bare metal) | **WOrS** (desktop app) | **WOrS Lite** (browser) |
|---|---|---|---|
| What it is | The computer's operating system: Debian, booting straight into one full-screen Chromium running WOrS | WOrS inside Electron, so it ships its own copy of Chromium | WOrS in a browser tab |
| Where | `wors.iso` from the releases; see [Booting it for real](#booting-it-for-real) | [`desktop/`](desktop), `npm start`, or a download from the releases | https://elf-lord-games.github.io/wors/, or any static file server |
| The Browser | Every site loads (WOrS Unchained is built in) | Every site loads, Google and GitHub included | Sites that refuse to be framed get an error page |
| `fetch()` from WOrS to other sites | Only sites that send CORS headers | No CORS: git smart HTTP to GitHub works | Only sites that send CORS headers |
| Shut down | Powers off the machine | Quits the app | "It is now safe to close your tab." |
| Install size | The ISO, Debian and Chromium included | About 250 MB, most of it Chromium | 0 bytes |

Bare metal is the one that matters most: [the roadmap](docs/roadmap.md) is about making it a real computer, and eventually dropping Linux for a kernel of WOrS's own.

Yes, the full edition of an OS whose running joke is that every app bundles its own copy of WOrS, Electron-style, is itself an Electron app. Every app you install in it bundles a copy of WOrS, which ships its own copy of Chromium. We regret nothing.

WOrS now runs its JavaScript inside **QuickJS compiled to WebAssembly**. The
kernel, desktop, built-in apps, and included Calculator execute in the inner
engine. A small host adapter supplies the browser's DOM, IndexedDB, network,
events, and timers. Embedded websites and user-installed web apps still use
the outer browser's engine.

Terminal runs **WASI programs** (`.wasm` command-line tools) on the browser's
own WebAssembly engine, with their file calls going through WOrS's HTTP syscalls.
There is also an **ARMv4T Linux executable runner**. Its ARM/Thumb interpreter
is JavaScript running inside QuickJS. Yes: ARM machine code → JavaScript →
QuickJS → WebAssembly → the browser.

## The philosophy, implemented

| Normal OS | WOrS |
|---|---|
| Kernel | JavaScript in **QuickJS/WebAssembly**, hosted by a service worker ([`os/kernel.js`](os/kernel.js), with [`sw.js`](sw.js) as its host loader). Its source is at `/boot/kernel.js` in your filesystem, and you can delete it (`sudo rm /boot/kernel.js`). |
| Syscalls | **HTTP requests.** Reading a file is `GET /fs/etc/motd`. Spawning a process is `POST /sys/proc`. Killing one is `DELETE /sys/proc/42`. Open DevTools > Network and watch your OS think. |
| Error codes | **HTTP status codes.** File not found is a real `404`. Permission denied is `403`. A non-empty directory is `409`. Deleting the kernel or killing init gets you `418 I'm a teapot`. |
| Filesystem | **IndexedDB**, accessed over (mostly) **WebDAV**: `PUT`, `DELETE`, `MKCOL`, `MOVE`, `COPY`, `Depth: infinity`. `GET /fs/` returns an Apache-style directory index. |
| Processes | **iframes.** Every process is also a DOM element (`div.process`). |
| Scheduler | **CSS.** `.process[data-name="Calculator"] { display: none; }` in `/etc/kernel.css` really suspends Calculator, and `z-index` is process priority. |
| Kernel config | **CSS custom properties** in `/etc/kernel.css`: `--scheduler-quantum`, `--clock-poll-interval`, `--max-processes`, `--wapp-mode`. |
| Theming | **Everything** is a DOM element with a class, from the boot screen through the login, windows, taskbar and terminal to the kernel panic. `/etc/user.css` is injected into all of it, and changes apply live when you save. Saved themes live in `/etc/themes/` (switch, duplicate, export and import them in Settings, or ask the Assistant for one), and the taskbar, title-bar buttons, icons, sounds, shortcuts and startup apps are files too. See [docs/customizing.md](docs/customizing.md). |
| Login | **OAuth 2.0.** Logging into your own computer is "Sign in with WOrS", complete with a consent screen asking for access to your soul. |
| The clock | Polls `GET /sys/time` every second. Time is an API now. |
| Swap | 4 KB of cookies. |
| `sudo` | Adds an `X-WOrS-Sudo: please` header. For an installed app, the desktop asks you first. |
| Apps | **Electron-style.** Every installed app ships with its **own complete copy of WOrS**. Launching Calculator boots a whole second WOrS (with its own kernel instance, filesystem and window manager) in kiosk mode, then runs Calculator inside it. Task Manager lists the bloat. WOrS itself is also an Electron app now; see above. |
| Shutting down | Closing the tab. You'll be asked "Leave site? Changes you made may not be saved." (On bare metal, it actually powers off. In the desktop app, it quits.) |

## Running existing web apps

WOrS runs ordinary web apps without modification, because of course it does, they're web apps:

- **From the App Store, installed for real:** open-source, static web apps whose files are downloaded into your filesystem and run from it, offline: KeeWeb (passwords), Luckysheet (spreadsheets), ZenPen (writing), miniPaint, JS Paint, Piskel, AudioMass, Foliate (e-books), CyberChef, 2048, Tetris, A Dark Room, Pac-Man and Floppy Bird. Each comes from its authors' own repository or npm package, pinned to a commit or version, with its license on its card. See [Installing apps for real](#installing-apps-for-real).
- **From the App Store, as websites:** a curated catalog of existing web apps checked to allow embedding: Photopea, Excalidraw, tldraw, JS Paint, Squoosh, draw.io, StackEdit, CyberChef, Desmos, GeoGebra, Webamp, Radio Garden, Wikipedia, Project Gutenberg, the Internet Archive, v86, Windows 93, and WOrS itself. Each install ships with its own 2.4 GB copy of WOrS. The catalog is [`apps/store/catalog.js`](apps/store/catalog.js); pull requests welcome.
- **From a URL:** open it in Browser and click **Install**, or run `install https://example.com MyApp` in Terminal. (Sites that send `X-Frame-Options: DENY` refuse to become WOrS processes. Their loss.)
- **From files:** in Files, click **Install app** and pick a folder or a `.zip` containing an `index.html`. The app is copied into `/apps/<name>/` and served out of the filesystem by the kernel, so relative paths, CSS, JS, images and `fetch()` of its own files all work.
- **From npm:** `npx wors-dice` in Terminal, or the App Store's **From npm** section. npm is WOrS's package manager: the real registry, real tarballs, sha512-checked, unpacked into `/node_modules`. Libraries are importable (`import('/node_modules/canvas-confetti')`), and packages with a `"wors"` field in `package.json` land on the desktop. See [docs/npm.md](docs/npm.md) to publish your own; [`examples/npm-dice`](examples/npm-dice) is one.
- **The included Calculator** ([`examples/calculator`](examples/calculator)) is a plain web app that knows nothing about WOrS. It's installed into the filesystem on first boot.

Installed apps bundle their own WOrS by default (`--wapp-mode: bundled`). To make them share the kernel, set `--wapp-mode: shared` in `/etc/kernel.css` or flip the switch in Settings > Kernel. You'll be judged for it.

## Installing apps for real

The App Store's **Installs on your device** section downloads an app into `/apps/<name>/` and writes `/apps/<name>.wapp` pointing at its entry page, so it runs from the WOrS filesystem through the kernel, offline. Its catalog is [`apps/store/installable.js`](apps/store/installable.js), and each entry names a source:

```js
{ name: 'Piskel', icon: '👾', category: 'Create', license: 'Apache-2.0',
  install: { gh: 'piskelapp/piskel', ref: 'f8c61cf…', path: '', entry: 'index.html', exclude: ['dev/'] } }
{ name: 'Luckysheet', …, install: { npm: 'luckysheet', version: '2.1.13', path: 'dist' } }
```

[`apps/store/install.js`](apps/store/install.js) asks [jsDelivr](https://www.jsdelivr.com) for the file list (`data.jsdelivr.com/v1/packages/gh/<repo>@<ref>?structure=flat`) and downloads each file from `cdn.jsdelivr.net`, six at a time, with `PUT fs/apps/<name>/<file>` for each. jsDelivr won't serve a GitHub repository over 50 MB (it answers `403`), so for those the list comes from GitHub's API (`git/trees/<ref>?recursive=1`) and the files from `raw.githubusercontent.com`. All three send CORS headers, so it works in WOrS Lite too. Refs are commits or versions, so an install today gets the same bytes as one next year. The store shows progress in files and bytes, and failures as status codes (`404 Not Found: the file list of …`). `store ls` and `store install <app>` do the same from the Terminal, and `uninstall <app>` removes the `.wapp` and the files.

### Apps are kept apart

On bare metal and in the desktop app, every app you install, from the Store or from a folder or `.zip`, runs on **its own origin**, `http://<app>.app.localhost:<port>`. The browser itself then keeps it away from the desktop, from other apps and from WOrS's storage ([docs/app-isolation.md](docs/app-isolation.md)). Its requests still work as before: `fetch('/fs/...')` reaches the kernel through the window manager, which marks who's asking. Such an app sees:

- **its own files**: its code in `/apps/<app>/` (read-only) and its data in `~/.local/share/<app>/`;
- **what you give it**: a file you open with it, or pick in its Open or Save dialog (`sdk.pick()`, drawn by the desktop where the app can't reach). **Settings › App permissions** lists these, with **Revoke**;
- **`sudo`, only if you say so**: the desktop asks *"Allow Todo to delete /boot/kernel.js?"*, once per request;
- **never a secret**: the GitHub token, the Assistant's API keys and Chat's private key are written with `{ secret: true }`. They're encrypted at rest with a key the browser won't export, refused to every installed app, and left out of backups unless you ask.

Everything else is `403`. **WOrS Lite** can't do this, because GitHub Pages serves one origin. There, installed apps can read your WOrS files, as the Store says before you install one. The apps WOrS comes with are part of the system and can use every file.

## What's in the box

- **Terminal** (`wsh`): `ls cd pwd cat head tail grep wc sort find echo edit touch mkdir rm mv cp trash zip unzip ps top kill open apps curl wget ping install uninstall store chat notify sudo uname date uptime free df dmesg whoami hostname neofetch update panic reboot shutdown gh hack code wasm arm node npm npx`, with pipes, `>` and `>>`, `;`, `&&` and `||`, history and tab completion. `http on` prints every syscall each command makes, with its status code and timing.
- **Files**: places sidebar, thumbnails, Open with, Trash (with restore), zip and unzip, upload or drag and drop, download, and install apps.
- **Notepad**: edit any file. Editing `/etc/user.css` restyles the OS when you save.
- **Code**: a code editor with syntax highlighting, a file tree, and a **▶ Run** button that boots the folder you're editing as a WOrS inside WOrS. WOrS is developed in WOrS: `gh repo clone`, edit in Code, `npm install` and `npm run build` (esbuild-wasm, byte-identical to the Node build), `hack --bundles` to boot your copy, `gh pr create` to send it back. See [docs/self-hosting.md](docs/self-hosting.md).
- **Photos** and **Media Player**: view images (zoom, rotate, set as wallpaper) and play audio and video, with seeking, served out of the filesystem by the kernel with real `206 Partial Content` responses.
- **App Store**: see above. Every card says whether it **installs on your device** or **opens a website**.
- **Calendar**: month and agenda views, repeating events, and your contacts' birthdays. Events live in `~/Calendar/calendar.ics`, which is plain iCalendar, so any other calendar can read it (and Calendar opens any `.ics` you give it).
- **Contacts**: an address book of vCard files, one per person, in `~/Contacts/`. Import a `.vcf` with lots of people in it, export everyone to one.
- **Writer**, **Sheets** and **Slides**: an office suite that keeps your work in real formats. Writer writes `.docx` (and opens `.odt`, HTML, Markdown and text), Sheets does formulas over several sheets and opens and saves `.xlsx`, `.ods` and `.csv`, and Slides presents full screen, exports `.pptx` and imports it again. Double-click a document in Files to open it; Print / PDF in each. Their file-format libraries (SheetJS, mammoth, docx, PptxGenJS, JSZip, all permissively licensed) load only when a file needs them. See [docs/office.md](docs/office.md).
- **Clock**: the time here and in other cities, alarms (that ring while Clock is open), a timer and a stopwatch. Settings in `~/.config/clock/clock.json`.
- **Chat**: messages between people, encrypted, with no account. It's off until you turn it on. Messages travel over [Nostr](https://github.com/nostr-protocol/nips), through public relays you pick, and Chat tells you what those can see first. The Nostr code isn't part of WOrS: turning Chat on installs it from npm, after showing you what it is. Conversations are files in `~/Chat`, and `chat ada "hello"` works in Terminal. [How it works](docs/chat.md).
- **Weather**: forecasts from [Open-Meteo](https://open-meteo.com) (no account, no key). Your places are in `~/.config/weather/places.json`, and the last forecast for each is kept in `~/.cache/weather/`, so it still says something when you're offline.
- **Calculator**: a perfectly ordinary web app ([`examples/calculator`](examples/calculator)), installed on first boot.
- **Browser**: a web browser that is a web app in a web OS in a web browser. Tabs you can drag, restore and middle-click open, an address bar that searches and suggests from history and bookmarks, a new-tab page, find in page, zoom per site, print, full screen, private windows, a choice of search engine and the usual shortcuts, with history, bookmarks, settings and tabs kept as documented JSON in the WOrS filesystem (`~/.config/browser/`) and downloads in `~/Downloads` (see [docs/browser.md](docs/browser.md)). Pages are iframes, and most big sites (Google, GitHub, Hacker News) refuse to be framed, so on its own the Browser is *chained*: those sites get a 403 page with a button to open them in a real tab, searches go to [Marginalia](https://search.marginalia.nu/) unless you pick an engine that allows framing (Browser settings, or `--browser-search` in `/etc/kernel.css`) and YouTube plays through the embeddable player. Install the [WOrS Unchained](extension) extension and it loads every site, follows you around inside pages, opens new-window links as tabs and saves downloads to `~/Downloads`. The bootable image has it built in, and the [desktop app](desktop) speaks the same protocol, so every site loads there too.
- **Task Manager**: processes, fake memory usage, real disk usage, and every machine (kernel) that's running, including the ones apps left behind.
- **Settings**: live theme editor with presets (WOrS 95, Phosphor, Comic Sans Enterprise, Frosted Glass), wallpaper, kernel config, storage, backup to .zip and restore, and factory reset.
- **Assistant**: an AI agent that operates the OS for you. See [The Assistant](#the-assistant).

The desktop has the things you'd expect from an operating system:

- A start menu that searches apps, files, Settings pages and actions ("lock", "dark mode"), with account and power menus: Lock, Sleep, Sign out, Restart, Shut down.
- A notification center with quick settings (click the clock, or Alt+N; on a phone, tap the status bar): dark mode, Do not disturb, sounds, volume, brightness, network and battery, a calendar, and the notifications you missed.
- A lock screen (Alt+L). WOrS has no passwords, so it's a privacy screen, and it stays locked across a reload.
- A window switcher (hold Alt, press `), and snapping to halves, quarters (drag to a corner) or the whole screen (drag to the top).
- Right-click menus, Properties for any file, default apps per file type, Undo after Move to Trash, and drag and drop between Files and the Desktop.
- Settings for appearance (dark, light or automatic, and an accent colour), accessibility (text size, high contrast, animations), date and time, and sounds, all written to `/etc/user.css` and `/etc/kernel.css`, plus a first-run setup that asks for the important ones.
- Your windows come back after a reboot (`/var/lib/session.json`).

| Hotkey | Does |
| --- | --- |
| Ctrl+Space | Open the start menu and search |
| Alt+/ | Show every keyboard shortcut |
| Alt+N | Notifications and quick settings |
| Alt+L | Lock |
| Alt+T / Alt+E | Terminal / Files |
| Alt+A | Summon the Assistant |
| Alt+Left / Right / Up / Down | Snap left / right, maximize, restore |
| Alt+Q | Close the window |
| Alt+` (Alt+Shift+` backwards) | Switch windows. Alt+Tab belongs to your real OS. |

## The Assistant

It's 2026, so every piece of software has to have an AI agent built in, and an operating system without one is legally a toaster. WOrS's is called **Assistant** (🤖, Alt+A), named the way every other WOrS app is named: after what it is.

It runs on whatever model you pick from the menu at the top of its window, and works out of the box without any of them:

| Provider | Account? | Notes |
|---|---|---|
| **ELIZA** (the default) | No | Runs in the window, with no network and no model. About 30 sentence patterns (`list my desktop`, `open notepad`, `write "hi" to note.txt`, `delete note.txt`, `run ls -l /etc`, `is there an update?`) become the same tool calls a real model would make, with the same confirmation cards. Anything else gets the 1966 treatment. It is not very bright, and it's honest about it. |
| [Pollinations](https://pollinations.ai) | No | `openai-fast`. Free and anonymous, with unpublished limits and a prompt cap of about 16,000 characters, so long chats run out of room. |
| [Kilo Gateway](https://kilo.ai) free models | No | The `:free` models (Nemotron and friends), about 200 requests an hour per IP. Kilo may route free models to providers that log prompts. |
| [Google Gemini](https://aistudio.google.com/apikey) | Free key | The free tier of the Gemini API. Google may use free-tier prompts to improve its products. |
| [OpenRouter](https://openrouter.ai/settings/keys) free models | Free key | Models ending in `:free` that support tools. Daily limits. |
| Claude | Paid key | Claude Sonnet 5.5 (default) or Opus 5.5, from a [Claude API key](https://console.anthropic.com/settings/keys). The one that actually knows what it's doing. |

The no-account services are opt-in: choosing one shows what it will see (everything you type, and every file, command output and process list the Assistant reads for you) and where it goes, and nothing is sent until you say "use it anyway". On a `429 Too Many Requests` from a free service, the Assistant waits as long as `Retry-After` says (up to a minute) and tries again, three times. Every provider is called from the browser with `fetch()` and server-sent events (there's no server to hide behind; for Claude that means sending `anthropic-dangerous-direct-browser-access: true`, the most honest header name in this repository). Claude gets the Messages API; the others get the OpenAI-style Chat Completions API, translated both ways, so you can switch providers in the middle of a chat and the new one sees the whole conversation.

Keys are saved in your WOrS filesystem: `~/.config/assistant/api-key` for Claude, `~/.config/assistant/<provider>-key` for the rest. A key is sent only to its own provider, in a header, never in a URL or a log. Anything that can read your files can read them, as with `~/.ssh` anywhere else, and Settings > Back up includes them. Which provider and model you picked, and which free services you opted into, are in `~/.config/assistant/settings.json`.

Its tools are WOrS syscalls, and every result it gets back starts with the HTTP status line the kernel answered with, so it gets a real `404 Not Found` when it guesses a path wrong:

| Tool | Syscalls | Asks you first? |
|---|---|---|
| `list_directory`, `read_file` | `GET fs/<path>` | No |
| `write_file`, `make_directory` | `PUT` / `MKCOL fs/<path>` | Only to replace an existing file |
| `move` | `MOVE fs/<path>` | Only if the destination exists |
| `delete` | `MOVE` to `~/.Trash`, or a real `DELETE` | Always |
| `list_processes`, `kill_process` | `GET` / `DELETE sys/proc/<pid>` | Killing, always |
| `open`, `launch_app` | `POST sys/proc` (the SDK's `open` and `run`) | No |
| `run_command` | Opens a Terminal, runs one `wsh` line, and reads the output back from `~/.cache/assistant/` (IPC is a `PUT` and a `GET`) | Unless every command in it only looks (`ls`, `cat`, `grep`, `ps`, ...) and nothing is redirected |
| `syscall` | Any method, any path | Anything but `GET`/`HEAD`, and anything with `X-WOrS-Sudo` |
| `power` | Shut down or reboot | Always |

Changes it can undo (files, themes, settings) just happen, with an Undo button under the reply; Settings > Assistant decides what else it asks first (everything, destructive actions only, or nothing). Confirmation cards show the exact requests that will be sent, with Deny focused. If you deny, the model gets `403 Forbidden`. Other errors are status codes too: a bad key is the API's `401`, a refusal is `451 Unavailable For Legal Reasons`, and an agent that goes round in circles stops with `508 Loop Detected`. Like everything else, it restyles from `/etc/user.css` (every class starts with `assistant-`). Conversations live only in the window; New chat forgets them.

## WOrS, the desktop app

[`desktop/`](desktop) runs WOrS in Electron, without a browser's limits. It's the same WOrS, from the same files: the shell is about 800 lines of main process, server, preload and updater, and every feature still lives in WOrS itself.

```sh
cd desktop
npm install
npm start          # WOrS, full window
npm run dev        # the same, plus DevTools, and edits rebuild the bundles
```

What Electron adds:

- **The Browser loads everything.** `X-Frame-Options` and CSP `frame-ancestors` are dropped for pages framed inside WOrS, so Google, GitHub and the rest load in the Browser and as installed apps. The app answers the Browser's WOrS Unchained hello, so the Browser behaves exactly as it does with the extension: the address bar follows you, downloads go to `~/Downloads` in WOrS, and load errors become status codes.
- **No CORS for WOrS.** Requests WOrS makes to other sites get CORS headers added, preflights included. Git's smart HTTP to GitHub works from inside WOrS. Cookies are never added to a request that didn't already ask for them.
- **A host.** The app answers `_host/info`, `_host/poweroff` and `_host/reboot`, the same endpoints [`wors-host.py`](boot/host/wors-host.py) has on bare metal, so Shut down quits the app and Reboot relaunches it. It also answers `_host/update` and `_host/rollback`, so WOrS can install a newer WOrS release into the app's user-data folder. The Electron shell itself doesn't update itself. `_host/info` says `"kind": "electron"`, which is how WOrS tells it from bare metal.

WOrS is served from `http://127.0.0.1:9677` (9677 is WORS on a phone keypad). The port is part of the origin, and the origin owns your files, so don't change it unless you want a fresh disk. Details, flags and hotkeys are in [`desktop/README.md`](desktop/README.md).

## Booting it for real

WOrS can be your actual operating system. [`boot/`](boot) builds a bootable ISO: a minimal Debian that logs straight in and starts a kiosk Wayland compositor ([cage](https://github.com/cage-kiosk/cage)) running one full-screen Chromium, pointed at WOrS. There is no other desktop. The only native code is [`wors-host.py`](boot/host/wors-host.py), about a thousand lines of Python that serves WOrS on `127.0.0.1`, lets the Shut down and Reboot buttons actually power off the machine, installs updates, joins Wi-Fi networks and sets up somewhere to keep your files. (Those endpoints need a custom header that cross-origin pages can't send, so websites in the WOrS browser can't turn your computer off.)

Download `wors.iso` from the [releases](../../releases) or the latest [Bootable ISO](../../actions/workflows/iso.yml) run, then boot it in a VM, or write it to a USB stick (with Etcher, Rufus in DD mode, or `dd`). CI also boots every build in QEMU and uploads screenshots.

To build it yourself, on any machine with Docker:

```sh
docker run --rm --privileged -v "$PWD:/src" -w /src debian:bookworm bash boot/build.sh
# -> out/wors.iso
```

It's a live image, so at first your WOrS filesystem lives in RAM and is gone when you power off. (Ironically, the web-only version is the one that keeps your files.) WOrS says so when it starts, with a **507 Insufficient Storage** notice. To keep your files:

1. Write `wors.iso` to a USB stick bigger than the ISO, and boot from it.
2. Open **Settings > Storage**. Under *This computer*, **Keep my files on this stick** uses the empty space after WOrS on the stick, and confirms first. Nothing already on the stick changes. (It can also erase another disk to keep files on, after you type that disk's name.)
3. Reboot. From then on, your files, settings, installed WOrS updates and Wi-Fi networks survive reboots. Files from the RAM session aren't copied over, so back them up first (Settings > Storage > Back up).

Under the hood that's Debian live-boot's `persistence`: a partition labelled `persistence` with a `persistence.conf`. [docs/host-api.md](docs/host-api.md) has the details.

**Wi-Fi**: Settings > Network lists networks and joins them, and the tray (or the phone status bar) shows wired, Wi-Fi or offline. Click it for Settings > Network.

Everything WOrS asks of the machine goes through `wors-host`'s small HTTP API, `_host/*`. [docs/host-api.md](docs/host-api.md) is the contract another host (one that isn't Linux, one day) would implement, and [`tests/host-api/run.mjs`](tests/host-api/run.mjs) checks a host against it, in a test mode with a fake machine.

There is a second host, written in JavaScript: [`host/`](host) is the same API as a plain-JavaScript core on QuickJS-ng, over a few native [hooks](docs/host-hooks.md) (sockets, files, disks, Wi-Fi, power). It passes the same suite. It's meant for the WOrS kernel, which only has to supply the hooks. For the browser engine's own native programs, the host also answers `CONNECT host:port` and `GET _host/dns` (the engine's way onto the network) and `_host/state/` (somewhere to keep its cookies and caches). Those answer only connections the platform marks as coming from the engine, never web pages.

## Updates

WOrS updates itself from [GitHub releases](../../releases). The kernel checks with `GET sys/update`, which answers **426 Upgrade Required** when there's a newer release and 200 when you're current. `POST sys/update` (with sudo) installs it:

- **WOrS Lite** (in a browser) always runs whatever the website serves, so installing just asks the browser for the newest kernel. Reboot to use it.
- **Bare metal**: `wors-host` downloads the release, unpacks it into `/var/lib/wors`, and serves it from there after a reboot. `POST _host/rollback` goes back to the version the image shipped with. On the live USB, `/var/lib` lives in RAM, so an update lasts until you power off, unless your files are kept (Settings > Storage), which keeps updates too.

Use Settings > Updates or `update` / `update install` in the Terminal. Automatic updates are configured in CSS, obviously: `--auto-update: notify | install | off` in `/etc/kernel.css` (default `notify`).

## Syscall reference

All paths are relative to wherever WOrS is hosted. A bundled app's machine lives under `vm/<machine>/...`.

```
GET    fs/<path>                 read a file (Range supported), or list a directory (JSON; HTML for browsers)
HEAD   fs/<path>                 stat
PUT    fs/<path>                 write (X-WOrS-Parents: 1 to create parent dirs)
DELETE fs/<path>                 delete (Depth: infinity for non-empty dirs)
MKCOL  fs/<path>                 mkdir
MOVE   fs/<path>                 rename (Destination: <url>)
COPY   fs/<path>                 copy   (Destination: <url>)

POST   sys/boot                  boot this machine (seeds the rootfs on first boot)
GET    sys/proc                  list processes
POST   sys/proc                  spawn  {name, entry, icon, args, bundled}
GET    sys/proc/<pid>            process info
PATCH  sys/proc/<pid>            {title, state, priority}
DELETE sys/proc/<pid>?signal=X   kill (pid 1 panics the kernel)
GET    sys/time | sys/uname | sys/meminfo | sys/dmesg | sys/machines
POST   sys/notify                show a notification {title, body}
GET    sys/update                check for a newer release (426 Upgrade Required if there is one)
POST   sys/update                install it (needs sudo) {tag}
POST   sys/panic                 exactly what it sounds like
POST   sys/reset                 factory reset (needs sudo)
POST   sys/oauth/token           exchange an authorization code for a token
GET    sys/hack                  list dev machines (WOrS booted from a source folder)
POST   sys/hack/<name>           make one {src: "/home/user/src/wors"}; it runs at hack/<name>/
DELETE sys/hack/<name>           delete it, and its disk

GET    dev/null | dev/zero | dev/random | dev/urandom
GET    node_modules/<pkg>[/sub]  302 to the file `import '<pkg>/sub'` means (404 if not installed: npm install it)
```

Writing your own WOrS-aware app? Import [`os/sdk.js`](os/sdk.js) (`fs`, `proc`, `open`, `run`, `applyTheme`, ...). Plain web apps don't need it.

## Running it locally

The quickest way, with Node 18 or later:

```sh
npx wors            # serves WOrS on 127.0.0.1:8000 and opens your browser
npx wors --port 9000 --no-open
```

Writing a WOrS app? `npm install wors` and `import W, { fs, proc } from 'wors/sdk'` (with TypeScript types). The SDK runs in a page inside WOrS, where its syscalls reach the kernel.

For the desktop app, see [WOrS, the desktop app](#wors-the-desktop-app). For WOrS Lite: the checkout includes generated runtime assets and the WASM engine, so it can
be served directly as static files without installing dependencies. Service
workers need `localhost` or HTTPS:

```sh
python -m http.server 8000
# then open http://localhost:8000
```

To start fresh: Settings > Storage > Factory reset, or clear the site's data in your browser.

To change the source and regenerate the checked-in bundles, use Node.js 22+:

```sh
npm ci
npm run build
npm test
npm run serve
```

Then open `http://127.0.0.1:8000`. `npm run test:browser` exercises boot, OAuth,
the desktop, ARM executables, WASI programs, building WOrS inside WOrS, pipes, redirects, cancellation, Files, Notepad, and the Assistant (in ELIZA mode, and against fake Claude, Pollinations and Gemini APIs, so no key or network is needed).
On Windows it uses installed Edge; elsewhere run `npx playwright install chromium`
first. Nothing is downloaded by WOrS at runtime. The engine's WASM bytes are
bundled locally, so GitHub Pages and the bootable image both work.

The sources for browser API adaptation and VM startup are in [`runtime/`](runtime).
Scripts marked `application/wors` are inert to the outer browser; the host loader
fetches their generated bundles and evaluates them in QuickJS. Inline app source
stays in the HTML for editing. Rebuild after changing app, kernel, or runtime code.
The build fingerprints the inner kernel in `sw.js` so service-worker updates
also notice changes to the inner kernel. Third-party licenses are recorded in
[`runtime/THIRD_PARTY_NOTICES.md`](runtime/THIRD_PARTY_NOTICES.md).

## WASI programs

```sh
wasi-hello one "two words"
cat WASI-demos.md | wasi-wc
wasi-cp -u WASI-demos.md LOUD.md
qjs -e "console.log(6 * 7)"      # QuickJS-ng's own WASI build, unmodified
wasm ./program.wasm args...      # any wasm32-wasip1 program; ./program.wasm works too
```

Programs built for WASI preview 1 (Clang with wasi-libc, Rust's
`wasm32-wasip1`, Go, Zig) run in a Web Worker on the browser's WebAssembly
engine. Their file calls become WOrS's HTTP syscalls, with the current folder
and your home preopened; stdin, stdout and stderr work with pipes and
redirects; Ctrl+C, `kill` and Task Manager stop them. Unsupported calls
(sockets, symlinks, timestamps) return `ENOSYS` and are listed when the program
exits. How it works, why it still counts as a web app, and the full list of
calls are in [docs/wasi.md](docs/wasi.md); the demos and their source are in
[examples/wasi](examples/wasi/README.md).

## ARMv4T Linux programs

Open Terminal and try the included, compiler-produced static executable:

```sh
arm-hello hello inception
arm-hello -f
cat arm-output.txt
arm-hello | wc -l
arm-dynamic-hello
arm-pie-hello
arm-thumb-pie
```

Upload a binary through Files, then run `arm ./program.elf arg1 arg2` or
`./program.elf arg1 arg2`. Commands without a slash are searched in `/bin` and
`/usr/bin`; ELF files opened from Files launch Terminal automatically. Programs
appear in Task Manager and `ps`. Ctrl+C or killing their process cancels execution.
Closing their Terminal also ends execution. Pipes provide stdin as bytes, stdout
supports piping and redirection, and stderr appears in Terminal.

The supported format is **32-bit, little-endian ARM Linux ELF**, using
ARMv4T/ARM7TDMI instructions and the soft-float ABI. Static `ET_EXEC` programs
and dynamically linked `ET_EXEC`/PIE (`ET_DYN`) programs with `PT_INTERP` are
accepted.
Both ARM and Thumb code, including BX interworking, are supported. EABI uses
`svc 0` with the syscall number in `r7`; legacy ARM OABI SWIs are also decoded.
The adapter supplies a Linux argc/argv/envp/auxv stack, heap, memory mappings,
TLS helpers, and filesystem access backed by the same WOrS IndexedDB filesystem.

For dynamic programs, install the ARM dynamic linker at the exact absolute path
named by the executable's `PT_INTERP` (for example, `/lib/ld-linux.so.3`), along
with its matching shared libraries in the WOrS filesystem. The runner maps the
program and interpreter, starts the interpreter, and supplies `AT_BASE`,
`AT_ENTRY`, and the relocated program headers. The **guest linker** handles
relocations, library search paths (including `LD_LIBRARY_PATH` in the guest
environment), and `DT_NEEDED` dependencies through Linux file/mapping syscalls.
The bundled demos use a small purpose-built interpreter and shared ELF file
in `/lib/wors`; see [the demo guide](examples/arm/README.md). No system linker
or libc is bundled or downloaded automatically. Missing interpreters
are reported before execution. Static PIE without `PT_INTERP` is not supported.

This is an initial Linux **user ABI subset**: basic file operations, read/write
and readv/writev, pread64, open/openat, seeks, stat/stat64, cwd, brk/mmap2/munmap/mprotect,
identity, time, uname, random bytes, and exit. Unsupported syscalls return
`-ENOSYS` and are listed after the program finishes. Libc-linked tools and linkers
work only when their instructions and syscall requirements fit this subset;
general BusyBox/glibc/musl compatibility is not established. Dynamic-loading
tests use small ARM/Thumb fixtures, not a distribution's libc/linker. There is
no FPU, networking, fork/exec, threads, signal
delivery, or interactive terminal/PTY emulation yet. This does not boot an ARM
Linux kernel and does not emulate GBA peripherals.

Each process is bounded to 128 MiB of guest memory, 4 MiB of output, 50 million
instructions, and 30 seconds. The CPU interpreter yields between instruction
batches so the desktop can handle input and cancellation. This is intentionally
slower than running ARM emulation directly in the browser's native JS engine.

See [`examples/arm/`](examples/arm) for a freestanding C demo (the included
`hello.elf`) and a libc-based example for a suitable ARM cross toolchain. A
typical GCC command for the libc example is:

```sh
arm-linux-gnueabi-gcc -march=armv4t -mfloat-abi=soft -static -no-pie -O1 examples/arm/hello.c -o hello.elf
```

The provided freestanding demo is tested. To rebuild it with Zig 0.16:

```sh
zig cc -target arm-linux-musleabi -mcpu=arm7tdmi -mfloat-abi=soft -marm -nostdlib -ffreestanding -fno-builtin -fno-stack-protector -static -fno-pie -O1 '-Wl,-e,_start' examples/arm/hello-syscalls.c -o examples/arm/hello.elf
```

## Honest limitations

The full list, and the plan for taking over each piece from Linux until WOrS runs on bare metal by itself, is in [docs/roadmap.md](docs/roadmap.md).

**The WOrS kernel** is the last stage of that plan, and it isn't in a release. As of December 2026, on the `feat/standalone-metal-qemu` branch, it boots in QEMU through UEFI, runs QuickJS with the JavaScript host's core unchanged, has a network driver and a TCP/IP stack written in JavaScript, and runs native programs. The browser engine (WPE WebKit) starts on it but doesn't get far enough to show WOrS yet. Until it does, bare metal means Debian and Chromium.

WOrS can't fake everything a browser won't allow: there's no hardware drivers of its own (the bootable image borrows Linux's), and the apps WOrS comes with, like every app in WOrS Lite, share one origin, so they're only as separate as iframes are. Installed apps on bare metal and in the desktop app get [their own origins](#apps-are-kept-apart). Everything else is real: the files persist, the processes are separate documents, the status codes are genuine HTTP responses, and the CSS does schedule your processes.

The QuickJS API bridge deliberately grants browser access; it is an execution
layer, not a security sandbox. It retains bridged references for the lifetime
of each VM, so long sessions can grow memory usage; reloading releases the page
VMs, and a suspended service worker recreates its kernel VM on the next request.
Browser rendering and I/O remain host operations. WOrS does not ship an entire
browser inside WebAssembly.

## Contributing

Pull requests welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how work happens and the house rules.

## License

MIT. See [LICENSE](LICENSE).
