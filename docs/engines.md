# Browser engines for WOrS

WOrS is a set of web pages, so the operating system under it has to carry a browser engine. Today that's Chromium on Linux. The [roadmap](roadmap.md) ends with the WOrS kernel and no Linux, and then an engine has to be ported onto that kernel. This page compares the candidates on two scores, kept apart on purpose:

- **Web compatibility:** does the engine run WOrS as it is today? The probe checks the features the shell uses, then a boot test boots WOrS and checks that a file survives a reload and a restart. WOrS is not changed to make an engine pass.
- **Native port cost:** what the engine asks of the operating system under it, and so what the WOrS kernel would have to provide.

The engines are Chromium (the baseline), WPE WebKit (through cog), Servo and Ladybird.

## The probe

[`tests/engines/`](../tests/engines) holds four pieces:

- **`probe.html`** checks the features the shell uses, one at a time. [`probe.js`](../tests/engines/probe.js) has the full list. Each check is rated by what breaks without the feature:
  - **boot:** WOrS doesn't reach the desktop;
  - **apps:** the desktop starts, but some apps or features break;
  - **looks:** only the look suffers;
  - **unused:** WOrS doesn't use it, and it is listed for comparison only.
- **The boot test** comes next: [`drive.js`](../tests/engines/drive.js) drives WOrS from inside the page, so it works in engines that have no WebDriver.
  1. It signs in through the OAuth page and waits for the desktop.
  2. It opens Terminal with Alt+T and runs `echo <token> > /home/user/probe.txt`.
  3. It reloads the page and checks that `cat` shows the token in a new Terminal.
  4. The runner stops the engine and starts it again on the same profile, a reboot as far as the browser can tell, and the test runs `cat` once more. WOrS must not ask to sign in again. It stops the engine the way quitting it would: SIGTERM to the browser process alone, then up to 15 s for it to exit. Signalling every process at once instead loses Chromium's localStorage written in the last few seconds, because its storage is killed before it saves.
- **[`serve.mjs`](../tests/engines/serve.mjs)** serves the checkout and adds `drive.js` to WOrS's own `index.html` and `os/oauth.html` while a test runs. Every other file is served unchanged. Each step is reported to the server, so a run that hangs still says how far it got. A heartbeat every 5 s says what the screen shows.
- **[`run.mjs`](../tests/engines/run.mjs)** runs each engine headless, with a fresh profile and its own port. When the desktop and a Terminal are up, it samples the engine's processes, threads and memory. Results go to `.cache/engines/results.json` and a table.

```sh
sudo sh tests/engines/install.sh chromium     # or cog, servo, ladybird (Debian 13)
node tests/engines/run.mjs                     # every installed engine
node tests/engines/run.mjs cog servo           # some of them
node tests/engines/serve.mjs 8100              # by hand: open /tests/engines/probe.html
```

**Where it runs.** The results below come from WSL 2 running Debian 13, on an x86-64 machine with 20 threads and 15 GB of RAM. The [Engine probe workflow](../.github/workflows/engines.yml) runs the same thing in a `debian:trixie` container. It is optional: it runs when `tests/engines/` changes or by hand, and it never blocks a merge. It does fail, visibly, if Chromium (the baseline) fails, because then the probe itself is broken. The container can't create namespaces, so the engines run without their sandboxes there (`WORS_ENGINES_NO_SANDBOX=1`). Chromium, WPE WebKit and Servo install in minutes, so CI always probes them. Ladybird has no binary releases. It builds from source, together with its own Qt and Rust toolchain, in two to three hours, so CI builds it only on request (Run workflow, then tick "ladybird").

**Versions.** `install.sh` pins every version; change it and this page together.

| Engine | Version | Source |
|---|---|---|
| Chromium | 156.0.8078.149 | Debian 13 `chromium` |
| WPE WebKit | 2.48.3, through cog 0.18.4 | Debian 13 `cog`, `libwpewebkit-2.0-1` |
| Servo | 0.9.0 (d3c09dcb1) | [servo/servo release](https://github.com/servo/servo/releases/tag/v0.9.0), sha256 checked |
| Ladybird | `47d74fb350a1` (2026-12-15) | built from [LadybirdBrowser/ladybird](https://github.com/LadybirdBrowser/ladybird) |

## Web compatibility

### Results

Measured on 2026-12-15. A run takes 16 to 20 seconds when an engine passes (48 s for Ladybird, whose failing read-back waits 30 s before it gives up); one that hangs is stopped after its waits time out.

| Engine | Boot features | Boot test | How far, and the exact failure |
|---|---|---|---|
| **Chromium** 156 | 16/16 | **5/5** | Desktop at 3.6 s, file written, read back after the reload and after the restart. Nothing fails. |
| **WPE WebKit** 2.48.3 (cog) | 16/16 | **5/5** | Desktop at 5.7 s, and all the rest. It fails only on features WOrS can live without (below). |
| **Servo** 0.9.0, default prefs | 12/16 | 0/5 | Stops before sign-in. With no `navigator.serviceWorker` (and no `indexedDB`), WOrS shows its own boot error: *"FATAL: this browser has no service workers, so WOrS has no kernel."* |
| **Servo** 0.9.0, experimental prefs | 13/16 | 0/5 | Stops before sign-in. `navigator.serviceWorker` exists now, and the worker script runs, but its global scope has no `clients` object. `self.clients.claim()` throws, so the page is never controlled and nothing reaches the kernel. Before that, WOrS's window manager stops at `navigator.serviceWorker.startMessages()` (`runtime/dist/index-0.js:1078`), which Servo doesn't define, so the desktop module fails to load. |
| **Ladybird** `47d74fb` | 16/16 | 4/5 | Desktop at 3.5 s, file written, read back after the reload. **After the restart the file is gone**: `cat` and `GET /fs/home/user/probe.txt` both give 404, though the sign-in survived. IndexedDB written before the engine stopped didn't come back. |

"Boot features" counts the checks WOrS can't start without. The boot test has five stages: desktop visible, Terminal open, file written, read back after a reload, and read back after a restart.

Servo's "experimental prefs" run adds `--enable-experimental-web-platform-features --pref dom_serviceworker_enabled --pref dom_indexeddb_enabled`. Those turn on its service worker and IndexedDB work in progress.

### Every check

✓ passes, ✗ fails, – not reached. The **Needed** column gives each check's rating (see "The probe" above).

| Check | Needed | Chromium | WPE WebKit | Servo | Servo (exp.) | Ladybird |
|---|---|---|---|---|---|---|
| ES module scripts, top-level await | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `import()` | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| ES2022 syntax, BigInt | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| WebAssembly instantiate and call | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| WebAssembly memory growth to 256 MB | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| Service worker: register, claim, intercept `fetch` | boot | ✓ | ✓ | ✗ missing | ✗ no `clients` in the worker | ✓ |
| Inside the worker: `importScripts`, WebAssembly, IndexedDB, `fetch` | boot | ✓ | ✓ | – | – | ✓ |
| Worker to page `postMessage` (`clients.matchAll`) | boot | ✓ | ✓ | – | – | ✓ |
| Worker answers an iframe navigation | apps | ✓ | ✓ | – | – | ✓ |
| IndexedDB in the page | boot | ✓ | ✓ | ✗ missing | ✓ | ✓ |
| `localStorage`, `sessionStorage` | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `navigator.storage.estimate()` | apps | ✓ | ✗ | ✗ | ✓ | ✓ |
| Same-origin iframes and `postMessage` | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `inert` | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| Constructed keyboard and mouse events | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `fetch` with byte bodies, `Request`, `Response` | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `crypto.getRandomValues` | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `crypto.subtle` | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| `CompressionStream`, `DecompressionStream` | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| `DOMParser` | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| Copy and paste events | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| `AudioContext` | apps | ✓ | ✓ | ✓ | ✓ | ✓ |
| CSS grid | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| CSS custom properties | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `inset`, `gap`, `position: fixed` | boot | ✓ | ✓ | ✓ | ✓ | ✓ |
| `color-mix()` | looks | ✓ | ✓ | ✓ | ✓ | ✓ |
| `backdrop-filter: blur()` | looks | ✓ | ✗ only `-webkit-` | ✗ | ✓ | ✓ |
| Cross-origin isolation, `SharedArrayBuffer` | unused | ✗ | ✗ | ✗ | ✗ | ✗ |
| Async Clipboard API | unused | ✓ | ✗ | ✗ | ✓ | ✓ |
| Notification API | unused | ✓ | ✓ | ✗ | ✓ | ✓ |

The last three rows are "unused" on purpose:

- **Cross-origin isolation.** WOrS sends no COOP or COEP headers, and QuickJS runs on one thread, so no engine is isolated here, and WOrS doesn't need it.
- **Clipboard.** Sheets and Writer use copy and paste events, not `navigator.clipboard`.
- **Notifications.** WOrS draws its own notification centre.

### Notes on each engine

- **Chromium** is the baseline, and the engine the Debian image ships today. It passes everything, so any failure elsewhere is the other engine's, not the probe's.
- **WPE WebKit** runs WOrS unchanged, restart included. It misses three things WOrS can live without:
  - **`backdrop-filter`.** 2.48 takes only the `-webkit-` prefixed form, and WOrS writes only the standard one, so panels draw without blur. Adding the prefixed line to `os/theme.css` would fix the look. Making engines pass isn't this probe's job, so it's left as a follow-up.
  - **`navigator.storage.estimate()`.** Missing, so Settings shows no quota.
  - **The async Clipboard API.** Missing, and WOrS doesn't use it.
- **Servo** has everything in WOrS's page-side list except service workers. Its WebAssembly, CSS and storage all pass, and with experimental prefs so do IndexedDB, `backdrop-filter`, the Clipboard API and Notification API. But WOrS's kernel *is* a service worker, so nothing else matters until Servo has the parts below. The service worker work is behind a pref and still in progress.
  - **`ServiceWorkerGlobalScope.clients`**, with `claim()` and `matchAll()`.
  - **Fetch interception for controlled pages.**
  - **`ServiceWorkerContainer.startMessages()`.**
  - Both Servo runs also log `uncaught exception: undefined` while probe.js runs. Every check still reported, so it didn't stop the probe; where it comes from wasn't tracked down.
- **Ladybird** passes every check WOrS uses, and is the only engine besides Chromium that does, unprefixed `backdrop-filter` included. It boots WOrS unchanged, as fast as Chromium, and survives a reload. It loses one thing: **IndexedDB doesn't survive the browser stopping.** A separate experiment wrote IndexedDB from a page and from a service worker, stopped Ladybird with SIGTERM or with SIGINT, even 20 s after the writes, and found both empty on the next start. While it ran, the profile's SQLite database (`data/Ladybird.db`) had a 173 KB write-ahead log but no IndexedDB rows on disk. WOrS's files live in IndexedDB, so on Ladybird they last until the browser stops. The sign-in token survived, so it isn't storage as a whole. Whether some cleaner quit flushes it wasn't found.
- **Building Ladybird.** It has no binary releases, so it is built from source at the pinned commit. It needs Qt 6.10 (Debian 13 has 6.8, so vcpkg builds Qt) and Rust 1.98. Debian 13's GCC 14 can't compile this commit, so the build uses clang 19 with `-Werror` off.

## Native port cost

Everything here is what an engine asks of the OS beneath it. Some of it was measured here: process and thread counts while WOrS ran, binary sizes, linked libraries, and Ladybird's line counts from the pinned checkout. The rest comes from each project's source and documentation, and is marked as such.

| | Chromium | WPE WebKit | Servo | Ladybird |
|---|---|---|---|---|
| **Language, size** | C++ (plus some Rust); tens of millions of lines (not measured). One 331 MB binary plus 67 MB of data | C++; `libWPEWebKit` alone is 118 MB, 120 MB installed | Rust, plus SpiderMonkey (C++) through `mozjs`; one 135 MB binary | C++ (about 0.66 M lines) and Rust (about 0.84 M lines), measured at the pin (no tests or tools) |
| **Processes** | Several, required: browser, GPU, network, renderers, zygote. `--single-process` exists only for testing | Several, required (WebKit2): UI, `WPEWebProcess`, `WPENetworkProcess`, and optionally `WPEGPUProcess` | **One** by default; `-M` turns on multiprocess | Several, required: UI, `WebContent` per tab, `RequestServer`, `ImageDecoder`, and more |
| **IPC** | Mojo over Unix sockets, with shared memory | Unix sockets, with fd passing and shared memory | In-process channels; IPC only with `-M` | LibIPC over Unix sockets, with fd passing and anonymous shared memory |
| **Threads** | Many per process (measured below) | Many; the GLib main loop in each process | Many: constellation, script, layout, net, WebRender | Many; the LibCore event loop and a thread pool |
| **Memory** | Large virtual reservations (V8's pointer cage and sandbox), commit on demand, `mprotect` | Reserve, commit and protect for JavaScriptCore's heap and JIT | SpiderMonkey's reserve and commit; jemalloc or the system allocator | mimalloc; `mmap` and shared memory for IPC buffers |
| **JIT** | V8 can run `--jitless`, but without a JIT it loses WebAssembly unless the newer Wasm interpreter is turned on (from V8 documentation, not tried) | JavaScriptCore runs without a JIT (the C-loop interpreter) on CPUs it doesn't support. Whether WebAssembly survives that build wasn't tested | SpiderMonkey's JITs can be turned off with prefs. As far as its documentation goes, its WebAssembly needs at least the baseline compiler (not tried) | JIT optional (`ENABLE_JS_JIT`, off outside x86-64 and AArch64); JavaScript and WebAssembly both have interpreters |
| **Graphics** | Skia; Ozone platforms (headless, X11, Wayland, DRM/GBM); GL through ANGLE, or SwiftShader in software | Skia (since 2.46), CPU or GL ES; output through a libwpe backend or the WPE Platform API (headless, DRM, Wayland) | WebRender, which needs OpenGL or GL ES (through surfman); software GL works (Mesa) | Skia, CPU raster or GPU (Vulkan, GL through ANGLE) |
| **Fonts** | fontconfig, FreeType, HarfBuzz | fontconfig, FreeType, HarfBuzz | fontconfig and FreeType on Linux, plus HarfBuzz | fontconfig, FreeType, HarfBuzz |
| **Networking** | Its own stack (`//net`, BoringSSL, its own DNS resolver) over sockets | libsoup 3 on GLib (other WebKit ports use curl instead) | Rust: hyper and rustls over sockets | libcurl in `RequestServer`, its own DNS (LibDNS), OpenSSL |
| **Other dependencies** | GLib, NSS, D-Bus, ALSA or PulseAudio, X11 libraries even when headless | GLib, GStreamer, ICU, SQLite, libxml2, libseccomp, bubblewrap | GStreamer (media), EGL/GL, fontconfig | Built with vcpkg (75 packages: Skia, ffmpeg, ICU, curl, OpenSSL, Qt for the UI); a Rust toolchain |
| **Ports to other systems** | Android, ChromeOS, Windows, macOS, iOS, and Fuchsia (Google's own OS: years of work by a large team) | Embedded Linux is its purpose. WebKit also runs on PlayStation (Sony's FreeBSD-based OS) and Haiku (HaikuWebKit, a small team) | Android and OpenHarmony (the v0.9.0 release ships a `.hap`), Windows, macOS. It is also an embeddable Rust crate | Born on SerenityOS, a hobby kernel with its own libc; it left SerenityOS in 2024 and now targets Linux, macOS and Windows |

### Measured while WOrS ran

The engine's process group was sampled when WOrS's desktop and a Terminal were up. Servo never got there, so its numbers are for the probe page. Memory is resident memory summed over the processes, so pages they share are counted more than once.

| | Chromium | WPE WebKit | Servo | Ladybird |
|---|---|---|---|---|
| Processes | 9 | 8 (cog, `WPEWebProcess`, `WPENetworkProcess`, and the `bwrap` and `xdg-dbus-proxy` sandbox) | 1 | 6 (`ladybird-hub`, two `ladybird-render`, two `ladybird-net`, `ladybird-gpu`) |
| Threads | 147 | 128 | 89 (probe page) | 103 |
| Resident memory | 1,064 MB | 620 MB | 245 MB (probe page) | 668 MB |
| On disk | 398 MB (binary and data) | 120 MB library, plus GLib, GStreamer, ICU and others from Debian | 135 MB, one file | 227 MB stripped: executables and the libraries it builds, Qt (for its UI) included |

### What the WOrS kernel would have to provide

All four engines want the same base from a kernel, and none of them can skip it:

- POSIX threads;
- `mmap` with reserve and commit, and `mprotect` (and executable pages, if the JIT is kept);
- monotonic timers, and a poll or epoll style event loop;
- files;
- TCP sockets with DNS;
- a font source.

Beyond that base they differ on three things that weigh most for a new kernel:

1. **One process or several.** Servo runs in one process by default. Chromium, WebKit and Ladybird all need several, so the kernel would also need process creation, Unix-socket IPC with descriptor passing, and shared memory. Building those means building a large part of a POSIX kernel.
2. **JIT or not.** WOrS's own JavaScript runs in QuickJS on WebAssembly, so the engine's JIT only speeds up the engine's own JavaScript (the Browser app, web apps). Ladybird is the only one whose JavaScript and WebAssembly both have interpreters as a supported setup. For V8, JavaScriptCore and SpiderMonkey, running WebAssembly without a JIT is either missing or not the usual setup.
3. **Graphics.** Chromium, WebKit and Ladybird can draw with Skia on the CPU into a plain framebuffer, which a UEFI kernel has from the start. Servo's WebRender needs OpenGL, which means a software GL (Mesa) or a GPU driver.

## What it means for WOrS

- **For the Linux image (stage 2), WPE WebKit is ready now.** It runs WOrS unchanged, restart included, in about 60% of Chromium's memory, with a library a third of Chromium's size. The roadmap's stage-2 idea of using WPE WebKit beside Chromium holds up. The one visible difference is the missing blur behind panels, a one-line CSS prefix away.
- **For the WOrS kernel (stage 3), Ladybird is the strongest candidate, with one bug to watch.**
  - Today it runs every part of WOrS that the probe checks, as fast as Chromium, in 6 processes.
  - Its JavaScript and WebAssembly both have interpreters, it can draw with Skia on the CPU, and it grew up on a hobby kernel.
  - Its costs are a multiprocess design, which needs process creation, Unix-socket IPC and shared memory, and the largest Rust and vcpkg build of the four.
  - The IndexedDB loss on restart is the one thing standing between it and a full pass. That's a bug in a young engine, not a missing feature: worth reporting upstream with the experiment above, and re-probing as Ladybird moves.
- **Servo asks the least of the OS and runs the least of WOrS.**
  - It is one process, with a Rust standard library and GL.
  - But it fails the one thing WOrS can't do without, a working service worker, and its WebRender needs OpenGL.
  - It is worth re-probing as its service worker work lands, because everything else WOrS checks already passes with experimental prefs.
- **Chromium and WebKit** are the safe engines on Linux and the costliest to port. Both need several processes and bring the largest dependency trees: GLib, GStreamer and libsoup for WebKit; Chromium's own platform layer.
- **WOrS's real requirement is the service worker, and the storage under it.** Every failure in this probe was either the service worker or IndexedDB not persisting. That's the API surface any engine, or a renderer of WOrS's own, has to get right:
  - `register()`, `skipWaiting()`, `clients.claim()`;
  - `clients.matchAll()` with `postMessage()`, and `ServiceWorkerContainer.startMessages()` on the page side;
  - `fetch` events with `respondWith()` for same-origin requests and iframe navigations;
  - `importScripts()`;
  - IndexedDB and WebAssembly inside the worker, with IndexedDB that lasts across restarts.

  The rest of the page side (WebAssembly, modules, iframes, CSS grid and custom properties) passed in every engine probed.
