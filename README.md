# WOrS: the Web Operating (r) System

> You know how everything these days seems to be a web app?
> So let's take that a step further.

WOrS is an operating system where **everything is a web app**, including the operating system. It takes the web app trend as far as it will go, and then keeps going. It's also fully usable, even though no reasonable person would want to use it.

**Try it:** https://elf-lord-games.github.io/wors/

## The philosophy, implemented

| Normal OS | WOrS |
|---|---|
| Kernel | A **service worker** ([`sw.js`](sw.js)). Its source is at `/boot/kernel.js` in your filesystem, and you can delete it (`sudo rm /boot/kernel.js`). |
| Syscalls | **HTTP requests.** Reading a file is `GET /fs/etc/motd`. Spawning a process is `POST /sys/proc`. Killing one is `DELETE /sys/proc/42`. Open DevTools > Network and watch your OS think. |
| Error codes | **HTTP status codes.** File not found is a real `404`. Permission denied is `403`. A non-empty directory is `409`. Deleting the kernel or killing init gets you `418 I'm a teapot`. |
| Filesystem | **IndexedDB**, accessed over (mostly) **WebDAV**: `PUT`, `DELETE`, `MKCOL`, `MOVE`, `COPY`, `Depth: infinity`. `GET /fs/` returns an Apache-style directory index. |
| Processes | **iframes.** Every process is also a DOM element (`div.process`). |
| Scheduler | **CSS.** `.process[data-name="Calculator"] { display: none; }` in `/etc/kernel.css` really suspends Calculator, and `z-index` is process priority. |
| Kernel config | **CSS custom properties** in `/etc/kernel.css`: `--scheduler-quantum`, `--clock-poll-interval`, `--max-processes`, `--wapp-mode`. |
| Theming | **Everything** is a DOM element with a class, from the boot screen through the login, windows, taskbar and terminal to the kernel panic. `/etc/user.css` is injected into all of it, and changes apply live when you save. |
| Login | **OAuth 2.0.** Logging into your own computer is "Sign in with WOrS", complete with a consent screen asking for access to your soul. |
| The clock | Polls `GET /sys/time` every second. Time is an API now. |
| Swap | 4 KB of cookies. |
| `sudo` | Adds an `X-WOrS-Sudo: please` header. |
| Apps | **Electron-style.** Every installed app ships with its **own complete copy of WOrS**. Launching Calculator boots a whole second WOrS (with its own kernel instance, filesystem and window manager) in kiosk mode, then runs Calculator inside it. Task Manager lists the bloat. |
| Shutting down | Closing the tab. You'll be asked "Leave site? Changes you made may not be saved." |

## Running existing web apps

WOrS runs ordinary web apps without modification, because of course it does, they're web apps:

- **From a URL:** open it in Browser and click **Install**, or run `install https://example.com MyApp` in Terminal. (Sites that send `X-Frame-Options: DENY` refuse to become WOrS processes. Their loss.)
- **From files:** in Files, click **Install app** and pick a folder or a `.zip` containing an `index.html`. The app is copied into `/apps/<name>/` and served out of the filesystem by the kernel, so relative paths, CSS, JS, images and `fetch()` of its own files all work.
- **The included Calculator** ([`examples/calculator`](examples/calculator)) is a plain web app that knows nothing about WOrS. It's installed into the filesystem on first boot.

Installed apps bundle their own WOrS by default (`--wapp-mode: bundled`). To make them share the kernel, set `--wapp-mode: shared` in `/etc/kernel.css` or flip the switch in Settings > Kernel. You'll be judged for it.

## What's in the box

- **Terminal** (`wsh`): `ls cd cat head tail grep wc sort echo touch mkdir rm mv cp ps kill open curl wget ping install uninstall sudo uname date uptime free df dmesg neofetch panic reboot shutdown`, with pipes, `>` and `>>`, history and tab completion. `http on` prints every syscall each command makes, with its status code and timing.
- **Files**: browse, create, rename, delete, upload (or drag and drop), and install apps.
- **Notepad**: edit any file. Editing `/etc/user.css` restyles the OS when you save.
- **Browser**: an iframe with an address bar. It can open WOrS inside WOrS.
- **Task Manager**: processes, fake memory usage, real disk usage, and every machine (kernel) that's running, including the ones apps left behind.
- **Settings**: live theme editor with presets (WOrS 95, Phosphor, Comic Sans Enterprise, Frosted Glass), kernel config, storage, and factory reset.

## Syscall reference

All paths are relative to wherever WOrS is hosted. A bundled app's machine lives under `vm/<machine>/...`.

```
GET    fs/<path>                 read a file, or list a directory (JSON; HTML for browsers)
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
POST   sys/panic                 exactly what it sounds like
POST   sys/reset                 factory reset (needs sudo)
POST   sys/oauth/token           exchange an authorization code for a token

GET    dev/null | dev/zero | dev/random | dev/urandom
```

Writing your own WOrS-aware app? Import [`os/sdk.js`](os/sdk.js) (`fs`, `proc`, `open`, `run`, `applyTheme`, ...). Plain web apps don't need it.

## Running it locally

It's static files, with no build step and no dependencies. Service workers need `localhost` or HTTPS:

```sh
python -m http.server 8000
# then open http://localhost:8000
```

To start fresh: Settings > Storage > Factory reset, or clear the site's data in your browser.

## Honest limitations

WOrS can't fake everything a browser won't allow: there's no real bootloader, no real hardware drivers, and process isolation is only as strong as an iframe. Everything else is real: the files persist, the processes are separate documents, the status codes are genuine HTTP responses, and the CSS does schedule your processes.

## License

MIT. See [LICENSE](LICENSE).
