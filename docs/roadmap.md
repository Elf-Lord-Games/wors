# Where WOrS is going, and what's missing

WOrS ships in three forms, and they don't matter equally:

| | Role |
|---|---|
| **WOrS (bare metal)** | **The product.** WOrS as the computer's operating system. Everything on this page is in service of it. |
| **WOrS (desktop app)** | Exists because we can, because it's more capable than the browser version, and because it proves WOrS is still a web app. |
| **WOrS Lite** | A fun demo in a browser tab. Nice to keep working; not where the hard problems are solved. |

The long-term goal is **WOrS on bare metal with no Linux at all**. Today the bootable image is Debian, Linux, a Wayland kiosk compositor and Chromium, with WOrS as the only thing you ever see. Linux does the work WOrS can't do yet. This page is the honest list of what that work is, and the plan for taking it over, bit by bit.

## Is it an operating system yet?

An operating system does two jobs. It gives programs a platform (processes, files, installing, updating, permissions), and it manages the machine (CPU, memory, devices). WOrS does the first job for real and borrows the second.

| What an OS does | WOrS today | Status |
|---|---|---|
| Processes and syscalls | Processes are iframes; syscalls are HTTP requests; errors are real HTTP status codes | Real |
| Filesystem | Persistent, in IndexedDB, over WebDAV, with permissions on system paths, trash and backup | Real |
| Installing software | App Store, apps that install onto the device, `.wapp` files, npm as the package manager | Real |
| Updating itself | From GitHub releases, with rollback on bare metal | Real |
| Running other programs | Web apps natively; WASI programs on the browser's WebAssembly engine ([wasi.md](wasi.md)); 32-bit ARM Linux programs in an interpreter | Real but narrow |
| Developing itself | `gh repo clone`, Code, `npm run build` with esbuild-wasm, `hack` boots an edited copy, `gh pr create` ([self-hosting.md](self-hosting.md)) | Real |
| CPU scheduling | The browser's. The CSS "scheduler" can suspend a process and set priority, but doesn't allot CPU time | Borrowed |
| Memory management | The browser's, and Linux's under it | Borrowed |
| Hardware drivers | Linux's, through Chromium | Borrowed |
| Security between programs | In the desktop app and on bare metal, each installed app has its own origin and reads only what you grant it. In Lite, and among the apps WOrS comes with, isolation is iframe-deep | Partial |
| Users | One | Missing |

## Shortcomings, by area

### Bare metal (the product)

- **Files only persist if you ask.** The image is live: your files start out in RAM. Settings > Storage can keep them in the free space on the USB stick (live-boot persistence), or on another disk it erases. There's no install-to-disk yet.
- **Wi-Fi is basic.** Settings > Network joins WPA-Personal and open networks through the host API (NetworkManager underneath). There's no enterprise Wi-Fi, hidden networks or VPN yet.
- **No hardware settings.** No display resolution or scaling, no choice of sound device, no Bluetooth, no printers, no battery or brightness on laptops, no keyboard layout.
- **Hardware support is whatever Debian's kernel and firmware packages cover.** It's tested in QEMU on every build, and on real hardware by hand.

### Security

- **WOrS Lite can't keep apps apart.** GitHub Pages serves one origin, so there every installed app can read and write the whole filesystem. The desktop app and bare metal give each one [its own origin](app-isolation.md), and only the files it's granted.
- `sudo` adds an `X-WOrS-Sudo: please` header. An isolated app's request asks you first. The apps WOrS comes with, and every app in Lite, can just add it, so there it's a confirmation, not a permission.
- The QuickJS bridge is an execution layer, not a sandbox (see the README).
- [Secrets](app-isolation.md#secrets), such as the GitHub token, are encrypted at rest, but with a key kept in the same browser profile. Whoever can run code in that profile can read them.

### Platform

- **One user.** No accounts, no per-user home folders, no switching users.
- **The Browser can't load every site in WOrS Lite.** Sites that refuse to be framed can't be shown in a browser tab. The desktop app and bare metal don't have this problem. This is Lite's limit, not WOrS's.
- **Missing everyday apps:** email, and printing from any app.
- **More ways to chat:** Chat only speaks Nostr so far. [The design](chat.md) has room for a relay of your own, Matrix and, on a phone, text messages.

## The plan to drop Linux

You can't remove Linux in one step, because WOrS needs a browser engine and a browser engine needs an operating system. Each stage below takes over one more piece, and each ends with something that boots and works.

### Stage 1: make today's bare metal livable

Still Debian underneath, but you could use it as your computer.

- Persistence and install-to-disk.
- Network, display, sound, power and keyboard settings inside WOrS.
- Every one of these goes through `wors-host`'s `/_host` API, never through anything else. That API is written down as the contract between WOrS and whatever it runs on ([`docs/host-api.md`](host-api.md)), so later stages can replace the host without touching WOrS.

### Stage 2: shrink Linux to a driver layer

Linux stays, but only as the code that talks to hardware; there's no Debian left to see.

- Replace the Debian userland (systemd, bash, Python, live-boot) with a single initramfs: the Linux kernel, a tiny init, the host, and the browser engine.
- Rewrite `wors-host` in JavaScript on a native QuickJS build. Then the only native code WOrS ships is QuickJS itself, and the host is written in the same language as the rest of the OS. Started: [`host/`](../host) is the host API in plain JavaScript over a small set of native [hooks](host-hooks.md), which the stage-3 kernel can implement to reuse it unchanged.
- Drive the display directly (DRM/KMS) instead of through a Wayland compositor, and consider a smaller engine built for this (WPE WebKit) alongside Chromium.
- Result: an image that's a kernel, one JavaScript runtime and one browser engine.

### Stage 3: a WOrS kernel on the metal

Linux is gone. WOrS boots on its own kernel.

- A small kernel that boots through UEFI and provides memory, threads, a framebuffer (UEFI GOP), input, storage, a network stack, and the host API. Following WOrS's style, keep the native core tiny and write the drivers in JavaScript where speed allows. The archived runtime.js project ran a JavaScript kernel on bare metal, so this has been done before.
- **Start with QEMU's virtual hardware only** (virtio-gpu, virtio-blk, virtio-net, virtio-input). It's well documented and is what CI already boots. Then choose one real reference machine and support exactly that.
- **Status (December 2026).** On the `feat/standalone-metal-qemu` branch, the kernel boots in QEMU through UEFI. It runs QuickJS with the host core unchanged, has a virtio-net driver with a TCP/IP stack and DNS in JavaScript, and runs native programs on mlibc with threads, processes, pipes and UNIX sockets. The engine is WPE WebKit. JavaScriptCore runs natively, and WPE's web and network processes start but stop early in their setup, while the kernel learns to reserve the large address ranges JavaScriptCore asks for. Next, the engine will reach the network and keep its files through the host ([the host API](host-api.md)'s `CONNECT` and `/_host/dns`, and `/_host/state/`), with those files on a second disk in a power-safe store written in JavaScript. The host side of that is written; the kernel calls that connect them are not.
- **The browser engine has to come along.** WOrS's own pages could run on a renderer we write, since they already run in QuickJS with the DOM supplied by a host adapter. But the Browser app and third-party web apps need a real engine. That means porting one (Ladybird is the most portable candidate) onto the WOrS kernel through a small POSIX-like layer. SerenityOS, its own kernel with its own browser, proves this is possible for a small team, and also shows how much work it is. [Browser engines](engines.md) measures the candidates: what each one needs from the OS, and how far each one gets running WOrS today.

### What will stay hard

- **Drivers.** They're where hobby operating systems stall. Wi-Fi and GPU acceleration in particular may only ever cover a few devices, with software rendering everywhere else.
- **A full browser engine on a new kernel.** This is the single biggest piece of work on the page.
- These are reasons to keep stages 1 and 2 good on their own: each one is a usable WOrS even if the next takes years.

## WebAssembly: power when we need it

**The rule: WOrS stays a web app.** The OS, its shell and its apps are HTML, CSS and JavaScript, their syscalls are HTTP requests, and every one of them is a web page you can inspect. WebAssembly doesn't replace any of that. It's a web standard every browser runs, and WOrS already depends on it: the kernel and the built-in apps run in QuickJS compiled to WebAssembly. We use it the way a web app would, for the parts where JavaScript is too slow or where good code already exists in another language. If a change would make WOrS stop being a web app, it's the wrong change.

Where it helps:

- **Programs that aren't web apps.** WASI, WebAssembly's standard system interface, could be WOrS's format for command-line programs, the way 32-bit ARM ELF is today but at near-native speed. WOrS would implement WASI's calls on top of its own HTTP syscalls and filesystem, so tools compiled for WASI (SQLite, CPython, coreutils, compilers) run in the Terminal. A `.wasm` program would run unchanged in WOrS Lite, the desktop app, today's bare metal and a future WOrS kernel, so it never needs porting.
- **Building WOrS inside WOrS.** esbuild has an official WebAssembly build (`esbuild-wasm`), which would let `npm run build` run inside WOrS and close the biggest self-hosting gap.
- **Hot spots.** Moving the ARM interpreter into WebAssembly (or translating ARM code to WebAssembly), and heavy work in apps such as image filters, office file conversion and compression, where a WebAssembly library is faster.
- **A smaller stage 3.** If the WOrS kernel's core is a WebAssembly runtime (small ones exist, such as WAMR and wasm3), it mostly has to provide WASI and drivers rather than a whole POSIX layer. Porting a browser engine then becomes compiling it to WASI. Drivers could be WebAssembly modules too, sandboxed by the runtime and given only the hardware they're granted, so a broken driver can't take the kernel down.

Limits to plan around:

- **Threads** need `SharedArrayBuffer`, which browsers only allow on cross-origin-isolated pages (COOP and COEP headers). GitHub Pages can't send those, but WOrS's service-worker kernel can add them to what it serves.
- **No hardware access of its own.** Drivers in WebAssembly still need a small native core underneath that hands them device memory and interrupts.
- **Speed.** Roughly 1.2 to 2 times slower than native code. A browser engine compiled to WebAssembly would have to run JavaScript without a JIT, a trade WOrS already makes with QuickJS.
- **Memory.** 32-bit WebAssembly can address 4 GB per program. 64-bit memory exists but not every runtime supports it.

First steps, done: a WASI runner in the Terminal (`wasm ./program.wasm`, alongside the ARM runner; see [wasi.md](wasi.md)) and `esbuild-wasm` for building WOrS inside WOrS (`npm run build`; see [self-hosting.md](self-hosting.md#4-building-npm-run-build)).

## How we work through it

The issues are fixed one at a time, each as its own pull request, and this page is updated as each one lands. Bare-metal work comes before Lite-only features. If you want to help, pick a line from the shortcomings above and open a pull request; see [CONTRIBUTING.md](../CONTRIBUTING.md).
