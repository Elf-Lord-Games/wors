# The host API

WOrS is a web app. Everything it can't do from a web page (switch the computer off, join a Wi-Fi network, keep files on a disk) it asks of a **host**: a small local server under `_host/`, next to WOrS itself. This document is the contract. Anything that implements it can run WOrS as an operating system.

Hosts today:

| Host | Where | Implements |
| --- | --- | --- |
| [`boot/host/wors-host.py`](../boot/host/wors-host.py) | Bare metal: the bootable image, Debian live underneath | everything below |
| [`host/`](../host) | The host in JavaScript on QuickJS-ng: a plain-JavaScript core over native [hooks](host-hooks.md), for Linux and for the WOrS kernel | everything below |
| [`desktop/server.js`](../desktop/server.js) | The Electron app | `info`, `poweroff`, `reboot`, `update`, `rollback` |
| none | WOrS Lite in a browser tab | nothing: `_host/info` doesn't answer, and WOrS knows it's in a tab |

The long-term plan is to drop Linux. A future host written for something else only has to answer these endpoints the same way, and WOrS won't notice. The easiest way: reuse the JavaScript host's core, and implement only its [hooks](host-hooks.md) (sockets, files, disks, Wi-Fi, power).

## Rules for every endpoint

- **Local only.** Listen on `127.0.0.1`, and serve WOrS itself from the same origin (`http://localhost:<port>/`), because service workers need a secure context.
- **Only its own names.** The `Host` header must be `localhost`, `127.0.0.1` or `[::1]`, alone or with the host's own port (`localhost:8080`), or an [app host](#isolated-apps). Anything else, a missing `Host` included, is **421 Misdirected Request** with `{"error": "misdirected request: this host answers only to localhost, 127.0.0.1 and [::1]"}`, for every path and method, before anything else is looked at. This stops DNS rebinding: a page on `evil.com` that re-points `evil.com` at `127.0.0.1` would otherwise be same-origin with the host, and could read WOrS's files and call `/_host/` without a preflight. Names that merely start or end like a local one (`localhost.evil.com`, `127.0.0.1.nip.io`) and other ports (`localhost:1`) are 421 too. A [guest connection](#the-engines-network) is exempt: it comes from a program on this machine through the platform, never over TCP, so no page can rebind a name onto it. The kernel's C client sends `Host: wors-host`, and a `CONNECT` names its target. The JavaScript host core and `wors-host.py` do all of this. `desktop/server.js` (Electron) is stricter: only `localhost:<port>` and `127.0.0.1:<port>`. `scripts/serve.mjs`, a dev server, checks nothing.
- **The header guard.** Every request must carry `X-WOrS-Host: 1`. A web page on another origin can't send a custom header without a CORS preflight, and a host **never approves a preflight** (`OPTIONS` answers 403), so websites open in the WOrS Browser can't reach the host. If a request has an `Origin` header, it must be the host's own origin. Without the header: `GET /_host/info` answers **404** (a page can't even tell it's on WOrS), everything else **403**.
- **JSON in, JSON out.** Request bodies are JSON objects (at most 4 KB). Every answer is `application/json`. Errors are `{"error": "a sentence a person can read"}` with an HTTP status that says what kind of error it is:

| Status | Meaning |
| --- | --- |
| 400 | The request is wrong: bad JSON, a missing or invalid field |
| 401 | Wi-Fi: wrong password, or the network needs one |
| 403 | No `X-WOrS-Host` header, or another origin |
| 404 | No such endpoint, or the thing named doesn't exist (a network out of range, a disk that isn't offered) |
| 409 | Not now: something is already in progress, or already done |
| 421 | The `Host` header isn't one of the host's own names (see "Only its own names") |
| 500 | A tool the host ran failed; the message says what it said |
| 501 | This machine can't do that (a tool isn't installed) |
| 502 | Something outside the host failed (a download, a network that wouldn't connect) |
| 503 | A service the host needs isn't running (NetworkManager) |
| 504 | A tool took too long |

- Unknown fields in answers are fine: WOrS ignores what it doesn't know. Add fields, don't rename them.
- An unknown path under `/_host/` is **404**, with or without the header. So is a known one with the wrong method (**405** is fine too).
- No answer ever carries an `Access-Control-Allow-*` header.

## Static files

Everything outside `/_host/` is WOrS itself, a static site, served from the host's WOrS folder to anyone, with no header or origin check:

- `GET` and `HEAD`. `/` is `index.html`. The query string is ignored (WOrS adds `?v=` to bust caches).
- `Cache-Control: no-cache` (or `no-store`) on every file, so an update shows up at the next load.
- Content types by extension, at least: `.html` `text/html`, `.js` and `.mjs` `text/javascript`, `.css` `text/css`, `.json` `application/json`, `.svg` `image/svg+xml`, `.wasm` `application/wasm` (WebAssembly streaming compilation refuses anything else).
- A missing file is **404**. Nothing outside the folder is ever served, whatever the path says (`..`, `%2e%2e`, `%2f`): **404**, **400** or **403**.

## Isolated apps

An app marked `"isolated": true` runs on its own origin, `http://<app>.app.localhost:<port>/` ([app-isolation.md](app-isolation.md)). The host tells the two apart by the `Host` header:

- **An app host** is one DNS label (`a-z`, `0-9` and `-`, 1 to 63 characters, not starting or ending with `-`), then `.app.localhost`, then optionally `:<port>`, the host's own port: `^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.app\.localhost(?::<port>)?$`. It serves exactly three files, from the served WOrS folder's `os/app/`: `GET /.wors/boot.html`, `GET /.wors/client.js` and `GET /.wors/sw.js`, each with `Service-Worker-Allowed: /`. **Everything else there is 404**: other paths, other methods (`HEAD` and `POST` included), all of `/_host/`, and the guest-only routes even on a guest connection. An app host never unlocks anything.
- **The host's own names** (`localhost`, `127.0.0.1`, `[::1]`, on its port or none) are the main host, as before. Every other `Host` (`evil.com`, `a.b.app.localhost`, a 64-character label) is **421** (see [Rules for every endpoint](#rules-for-every-endpoint)), except on a guest connection, where it is the main host. The main host answers `GET /.wors/isolation` with `{"suffix": "app.localhost"}`, so WOrS knows this host can give apps their own origins.

The JavaScript host core does this. `wors-host.py`, `desktop/server.js` and `scripts/serve.mjs` do too, with app isolation's first step (#57): the first two require the port, and `serve.mjs`, a dev server, takes any port.

## `GET /_host/info`

What this host is and what it can do. WOrS calls it at boot, and only uses the other endpoints when this says they exist.

```json
{
  "name": "WOrS Live",
  "kind": "bare-metal",
  "hostname": "wors",
  "linux": "6.1.0-28-amd64",
  "arch": "x86_64",
  "version": "0.5.0",
  "builtin": "0.5.0",
  "updated": false,
  "update": true,
  "storage": true,
  "network": true
}
```

- `linux`: the Linux kernel's release, on hosts that run on Linux. A host that doesn't leaves it out.
- `fake`: `true` only in test mode (below). A real host leaves it out.
- `kind`: `"bare-metal"` or `"electron"`. WOrS adds the `wors-bare-metal` or `wors-electron` class to the page.
- `version`: the WOrS being served. `builtin`: the one the host shipped with. `updated`: they differ.
- `update`, `storage`, `network`: feature flags for the sections below. Leave one out (or `false`) and WOrS hides that feature.

## Power

### `POST /_host/poweroff`, `POST /_host/reboot`

Answer **202** `{"ok": true, "action": "reboot"}` first, then do it half a second later, so the answer gets out.

## Updates

### `POST /_host/update`

`{"tag": "v1.2.3"}`. Downloads that GitHub release of WOrS, unpacks it, and serves it instead of the built-in copy from the next reboot. **200** `{"ok": true, "installed": "v1.2.3", "version": "1.2.3"}`; **400** for a body that isn't a JSON object, or a tag that isn't a string exactly like `v1.2.3`; **409** while another install runs; **502** when the download fails. The kernel's `sys/update` is the only caller.

### `POST /_host/rollback`

Goes back to the built-in copy. **200** `{"ok": true, "version": "0.5.0"}`.

## Storage

On the live image, WOrS's files (IndexedDB in Chromium's profile) live in RAM and vanish at power-off. These endpoints tell WOrS whether files are kept, and set up somewhere to keep them, **only after a person has confirmed it in WOrS**.

### `GET /_host/storage`

```json
{
  "live": true,
  "persistent": false,
  "medium": { "device": "/dev/sdb", "model": "SanDisk 3.2Gen1", "size": 30765219840, "removable": true, "transport": "usb" },
  "persistence": null,
  "pending": null,
  "options": [
    { "device": "/dev/sdb", "model": "SanDisk 3.2Gen1", "size": 30765219840, "removable": true, "transport": "usb",
      "mode": "free-space", "free": 29360128000, "erases": false, "confirm_token": "9f2c41d07ab35e88c613" },
    { "device": "/dev/sda", "model": "Samsung SSD 870", "size": 500107862016, "removable": false, "transport": "sata",
      "mode": "erase-disk", "erases": true, "confirm_token": "4be0a9c17d2f6e5310aa" }
  ]
}
```

- `live`: WOrS was started from a live medium. `false` means it's installed, and files are kept anyway.
- `persistent`: files are kept across reboots right now. Then `persistence` is `{"device", "size", "free"}` and `options` is empty.
- `pending`: storage has been set up but is only used from the next boot: `{"device": "/dev/sdb3", "reboot": true}`. `options` is empty.
- `medium`: the disk WOrS started from, or `null`.
- `options`: where files could be kept, in the order WOrS shows them:
  - `free-space`: the empty space after WOrS on the disk it started from. Nothing already on it changes. Only offered with at least 512 MB free.
  - `erase-disk`: another disk of at least 1 GB with nothing on it in use. **Everything on it is erased.** The disk WOrS started from is never offered, and neither is a disk where anything, at any depth, is mounted, is active swap, or is a LUKS, LVM, RAID or other device-mapper volume (mounted or not). A volume spanning several disks rules out all of them. So does a disk the host can't tell apart from an identical one (on Linux: no WWN and no serial number), because its `confirm_token` couldn't tell them apart either. Fail closed: when in doubt, don't offer it.
  - `confirm_token`: an opaque string the host makes for this option, this disk and this mode. WOrS never looks inside it: it sends it back unchanged with the person's confirmation.

### `POST /_host/storage/enable`

```json
{ "mode": "free-space", "device": "/dev/sdb", "confirm_token": "9f2c41d07ab35e88c613" }
```

WOrS sends this only after the person agreed: a confirmation dialog for `free-space`, and typing the disk's name for `erase-disk`. `confirm_token` is the option's token, echoed back. The host works out its options again, and acts only if `device` and `mode` are still offered **and** the token still matches. A token must change when the disk behind `device` does, so if a USB disk is swapped for another that takes over its name between listing and confirming, nothing is touched. How a host makes tokens is up to it.

**202** `{"ok": true, "device": "/dev/sdb3", "reboot": true}`. **400** bad `mode`, or no `confirm_token`. **404** that device isn't offered for that mode. **409** the token doesn't match (a different disk, or a stale screen: list again and ask again), already persistent, pending, or another setup is running. **500** a tool failed.

How wors-host does it (a non-Linux host does whatever its platform needs):

0. The token is a hash of the mode, the device path and the disk's identity: its WWN, or else its serial number and model, plus its size (all from `lsblk`).
1. `free-space`: `sfdisk --append` adds one Linux partition, aligned to 1 MiB, after the last partition (`--no-reread --wipe never`, because WOrS is running from that disk), and `partx --add` tells the kernel about just that partition. `erase-disk`: `wipefs --all`, then a new MBR with one partition.
2. `mkfs.ext4` with no label, then mount it, write a `persistence.conf` (fsynced), unmount, sync, and only then `e2label` it `persistence`. A failed unmount or sync stops it before the label:

   ```
   /home union
   /var/lib/wors union
   /etc/NetworkManager/system-connections union
   ```

   That's Chromium's profile (your files and settings), installed WOrS updates, and saved Wi-Fi networks. Not the whole root filesystem, so a newer WOrS image written to the same stick still boots cleanly.
3. The label goes on last because it's what live-boot and `GET /_host/storage` look for. If anything fails before then, there's no half-made `persistence` partition: on the stick, the new partition is deleted again, so trying again starts from scratch.
4. The image boots with live-boot's `persistence` option, so at the next boot live-boot finds the partition labelled `persistence` and overlays those folders.

Files from the RAM session aren't copied over: after the reboot, WOrS starts fresh and keeps everything from then on. Settings says so, next to Back up.

## Network

Bare metal only. wors-host runs NetworkManager's `nmcli` with an argument list, never a shell. Saved networks are NetworkManager connections named after their SSID, and they survive reboots once storage does.

### `GET /_host/network`

```json
{
  "state": "wifi",
  "connectivity": "full",
  "internet": true,
  "wired": null,
  "wifi": { "device": "wlp2s0", "connected": true, "ssid": "Home", "signal": 72, "security": "WPA2" }
}
```

- `state`: `"wired"` (a cable is connected, which wins), `"wifi"` or `"offline"`.
- `connectivity`: NetworkManager's check: `full`, `limited`, `portal` (a sign-in page is in the way), `none` or `unknown`. `internet` is `connectivity == "full"`.
- `wired`: `{"device", "connection"}` when a cable is connected, else `null`.
- `wifi`: `null` when the computer has no Wi-Fi. Otherwise `{"device", "connected", "ssid", "signal"}`, with `ssid` and `signal` `null` when not connected.

The shell's tray icon (and the phone status bar) polls this every 15 seconds.

### `GET /_host/network/wifi`

Networks in range, one entry per SSID (the strongest), hidden networks left out. Add `?rescan=1` to scan again first.

```json
{ "networks": [
  { "ssid": "Home", "signal": 72, "security": "WPA2", "secure": true, "active": true, "saved": true },
  { "ssid": "Cafe", "signal": 40, "security": "", "secure": false, "active": false, "saved": false }
] }
```

Sorted: the connected one, then saved ones, then by signal. **404**/**501** when there's no Wi-Fi.

### `POST /_host/network/connect`

`{"ssid": "Home", "password": "..."}`. The password is optional: leave it out for an open network, or a saved one. A new password for a saved network replaces the saved one only once it has connected: a typo leaves the saved network exactly as it was. (wors-host clones the saved profile, sets the new password on the copy, brings the copy up, and only then renames the copy to the SSID and deletes the old one, in that order, so there's always a saved profile by that name.) **200** with the new `GET /_host/network` body plus `"ok": true`. **400** an SSID of 1 to 32 bytes or a password of up to 64 printable characters, please. **401** `"wrong password"` or `"this network needs a password"`; a failed attempt isn't saved. **404** no such network in range. **502** it wouldn't connect. **504** it took more than 45 seconds.

The password is passed to `nmcli` as an argument, so it's briefly visible in the process list. On a single-user WOrS machine that's nobody else.

### `POST /_host/network/disconnect`

Leaves the current Wi-Fi network (it stays saved). **200** with the `GET /_host/network` body. **404** when there's no Wi-Fi.

### `POST /_host/network/forget`

`{"ssid": "Home"}`. Deletes the saved network. **200** `{"ok": true, "forgotten": 1}`. **404** nothing saved by that name.

## The engine's network

On the WOrS kernel, the browser engine is native programs, and they reach the network through the host. These answer **only connections the platform marks as coming from such a program** ([`conn.guest`](host-hooks.md#listenhost-port-onconnection)), and need no `X-WOrS-Host` header. Anything else gets **403** for `CONNECT` (**501** from a host without them) and **404** for `/_host/dns`, as if they weren't there. Web pages can't send `CONNECT` at all: `fetch()` forbids it. A host without the hooks behind them answers **501**.

### `CONNECT host:port`

`CONNECT 93.184.215.14:443 HTTP/1.1`, with an IPv4 address, `[IPv6]` or a name. **200 Connection Established**, then the connection carries bytes both ways unchanged until either side closes it. TLS stays inside the engine; the host never sees what's in it. **400** not `host:port` with a port from 1 to 65535, **403** the machine won't connect there, **502** refused, **503** no network, **504** no answer.

### `GET /_host/dns?name=example.org`

**200** `{"name": "example.org", "addresses": ["93.184.215.14"]}`, IPv4 first. **400** not a host name, **404** the name has no address, **503** no network or DNS server, **504** no DNS server answered.

## The engine's files

The engine keeps its own data (cookies, caches, IndexedDB's SQLite files) on the host, so it lasts across reboots on a machine whose only writable storage the host owns. Like the engine's network, these answer **only guest connections**. Anything else gets **404**, as if they weren't there.

Paths are under `/_host/state/`, percent-encoded, with up to 32 parts of up to 255 characters, and no `.`, `..`, `\` or empty parts (**400**). A final `/` names a folder. The host keeps them in a folder of its own, `engine` in its state folder, apart from updates.

| Request | Answer |
| --- | --- |
| `GET /_host/state/<path>` | **200** with the bytes, `application/octet-stream`. **404** no such file. |
| `HEAD /_host/state/<path>` | **200** with the size as `Content-Length`, and no body. |
| `GET /_host/state/<folder>/` | **200** `{"entries": [{"name": "Cookies.db", "type": "file", "size": 4096}, {"name": "IndexedDB", "type": "dir", "size": 0}]}`, sorted by name. `GET /_host/state/` always answers, `[]` before anything is written. |
| `PUT /_host/state/<path>` | Creates or replaces the whole file: **201** new, **200** replaced, `{"ok": true}`. Up to 32 MB. The file is written whole or not at all, even across a power cut, so a guest that `PUT`s on `fsync()` gets what SQLite expects. Missing folders are made. |
| `PUT /_host/state/<folder>/` | Makes the folder and its parents: **201**, or **200** if it was there. |
| `DELETE /_host/state/<path>` | Deletes a file, or a folder and everything in it. **404** nothing there. |
| `MOVE /_host/state/<path>` with `Destination: /_host/state/<new path>` | Renames a file or folder, replacing one of the same kind (**201** new, **200** replaced). The `Destination` may also be a full URL, as in WebDAV. |

**409** a file and a folder in each other's way, or a folder moved into itself. **403** deleting or moving the whole store. **405** any other method. **413** a body over 32 MB. **507** the disk is full.

## Test mode

Power, disks and Wi-Fi can't be used for real in CI, and nobody wants a test to erase their disk. So every host has a **test mode**: the same HTTP API, guard and static files, in front of a **fake machine** that never touches hardware, runs no tool, and behaves exactly as described here. Any host that implements the fake machine can be checked by the same conformance suite, [`tests/host-api/run.mjs`](../tests/host-api/run.mjs):

```sh
WORS_HOST_FAKE=1 WORS_PORT=8090 WORS_ROOT=. python3 boot/host/wors-host.py &
node tests/host-api/run.mjs --base http://127.0.0.1:8090
```

- **Turning it on.** The environment variable `WORS_HOST_FAKE=1` when the host starts. A host that can't read environment variables (a kernel) finds its own way, such as a boot option. Nothing at run time turns it on or off.
- **Saying so.** `GET /_host/info` adds `"fake": true`, with `kind` `"bare-metal"` and `update`, `storage` and `network` all `true`. The suite refuses to run against a host without it, unless it's given `--readonly`, which only checks the guard, static files and the shapes of `GET` answers.
- Everything else (guard, origins, preflights, request bodies, static files) is exactly as on a real host.

### Controlling the fake machine

Two endpoints exist only in test mode (a real host answers **404**). They need the `X-WOrS-Host` header like the rest.

- `POST /_host/fake/reset` `{"storage": "live", "network": "wifi", "disks": "original"}` puts the fake machine back as it started, in the scenario given. Every field is optional and defaults to the value shown. Any other field or value is **400**. **200** with the state below.
- `GET /_host/fake` **200** `{"ok": true, "scenario": {...}, "power": ["reboot"]}`: the current scenario, and every power action asked for since the last reset, in order.

| Field | Values |
| --- | --- |
| `storage` | `live`, `persistent`, `installed` |
| `network` | `wifi`, `wired`, `no-wifi`, `no-networkmanager` |
| `disks` | `original`, `swapped` |

### The fake machine

**Power.** `poweroff` and `reboot` answer **202** as usual, then only append `"poweroff"` or `"reboot"` to `power`.

**Updates.** Nothing is downloaded. Which files are served while a fake update is installed is up to the host (wors-host.py keeps serving the same ones; the JavaScript host serves a two-file stub release); the suite doesn't look. Each install takes about a second, so a second `POST /_host/update` meanwhile is **409**. Tag `v0.0.0` fails with **502**. Any other valid tag `vX.Y.Z` succeeds with version `X.Y.Z`: `info` then has `"version": "X.Y.Z"`, `"updated": true`, `builtin` unchanged. `rollback` undoes it. Reset forgets it.

**Storage.** Sizes in bytes; GiB is 1024³.

- The stick: `{"device": "/dev/sdb", "model": "WOrS Fake Stick", "size": 32 GiB, "removable": true, "transport": "usb"}`.
- The SSD: `{"device": "/dev/sda", "model": "WOrS Fake SSD", "size": 512 GiB, "removable": false, "transport": "sata"}`. With `disks: swapped`, a different disk has taken its name: model `"WOrS Fake SSD (another one)"`, 256 GiB, so its `confirm_token` is different.
- `storage: live`: `live` true, `medium` the stick, options in this order: `free-space` on the stick with `"free"` 30 GiB, then `erase-disk` on the SSD. Tokens are stable across listings and different for each option. Enabling either answers **202** with `device` `/dev/sdb3` (free space) or `/dev/sda1` (erased SSD); from then on `pending` is `{"device": that, "reboot": true}`, `options` is empty, and enabling again is **409**. The checks and statuses are the ones above: **400**, **404**, **409** in that order.
- `storage: persistent`: `live` and `persistent` true, `medium` the stick, `persistence` `{"device": "/dev/sdb3", "size": 30 GiB, "free": 29 GiB}`, no options.
- `storage: installed`: `live` and `persistent` false, `medium` null, no options.

**Network.** Every secured network's password is `correct horse`.

- In range, as `[ssid, signal, security]`: `Home` 72 `WPA2`, `Office` 55 `WPA2`, `Cafe` 40 open (`""`), `Faraway` 8 open. Saved: `Home` and `Old Place` (out of range). Connectivity is `full` while wired or on Wi-Fi, else `none`. The Wi-Fi device is `wlan0`.
- `network: wifi`: connected to `Home`, no cable.
- `network: wired`: a cable, `{"device": "eth0", "connection": "Wired connection 1"}`, and Wi-Fi not connected.
- `network: no-wifi`: no Wi-Fi device, no cable, nothing saved or in range: `wifi` is `null`, and `wifi`, `connect`, `disconnect` and `forget` are **404**.
- `network: no-networkmanager`: every network endpoint is **503** (after a valid body's **400** checks).
- Connecting: an SSID not in range (`Old Place` included) is **404**. `Faraway` is **502**. A secured network with no password and none saved is **401** `"this network needs a password"`; a wrong one is **401** `"wrong password"`, and then nothing is saved and a saved password is kept as it was. Otherwise it connects, and the network is saved with that password.
- Disconnecting leaves Wi-Fi not connected, even if it already wasn't. Forgetting deletes a saved network (in range or not), and forgetting the connected one disconnects too.

## Testing a host

- [`tests/host-api/run.mjs`](../tests/host-api/run.mjs) is the conformance suite: this whole document, checked over HTTP against a host in test mode. Node 18 or later, no dependencies. CI runs it against wors-host in test mode.
- [`boot/host/test_wors_host.py`](../boot/host/test_wors_host.py) runs wors-host's real logic with `nmcli`, `lsblk`, `sfdisk` and friends faked: `python3 -m unittest discover -s boot/host -p 'test_*.py'`.
- [`tests/browser/host.spec.js`](../tests/browser/host.spec.js) fakes the whole API in Playwright and drives Settings and the tray.
- [`boot/test-boot.py`](../boot/test-boot.py) boots the real image in QEMU, written to a virtual USB stick: it keeps files, reboots twice, and checks they're still there.
