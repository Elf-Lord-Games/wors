# Host hooks: running the WOrS host on anything

[`host-api.md`](host-api.md) is what WOrS asks of a host. This document is what the host asks of the machine underneath it. The host in [`host/`](../host) is split along that line:

- **The core** ([`host/core/`](../host/core)) is plain JavaScript. It holds HTTP parsing, the header and origin guard, routing, static files, validation, every error status, which disks are offered and their confirm tokens, how Wi-Fi networks are deduplicated and sorted, and how updates are downloaded, gunzipped, untarred and served. It imports nothing but itself, and uses no engine-specific API: no `std`, no `os`, no Node modules, not even `TextEncoder`.
- **The hooks** are two objects passed to `startHost()`. `platform` covers the socket, timers, files and system info. `machine` covers power, disks, network and downloads. They're everything the core knows about the machine.

A new platform, such as the WOrS kernel, implements these hooks and runs the core unchanged. Two implementations are in the repository:

| | `platform` | `machine` |
| --- | --- | --- |
| Linux | [`host/hooks/quickjs.js`](../host/hooks/quickjs.js): QuickJS-ng's `std` and `os`, plus `wors-qjs`'s socket calls | [`host/hooks/linux.js`](../host/hooks/linux.js): lsblk, sfdisk, partx, mkfs.ext4 and live-boot, nmcli, systemctl, curl, the same as [`boot/host/wors-host.py`](../boot/host/wors-host.py) |
| Test mode | (any platform) | [`host/hooks/fake.js`](../host/hooks/fake.js): the fake machine of [`host-api.md`](host-api.md#test-mode), plain JavaScript |

[`host/wors-host.js`](../host/wors-host.js) wires them together. Because `fake.js` is plain JavaScript too, a new platform can pass the whole [conformance suite](../tests/host-api/run.mjs) with only `platform` written, before it has a single real driver.

## The engine

**QuickJS-ng [v0.18.0](https://github.com/quickjs-ng/quickjs/releases/tag/v0.18.0), commit `d7215b0ad3fc2c562e8317fd9bca058fd4863804`.** On Linux, `wors-qjs` ([`host/native/main.c`](../host/native/main.c), built by [`host/build.sh`](../host/build.sh)) is that release, unmodified, plus three native calls (`listen`, `accept` and `uname`) and two errno values (`EAGAIN`, `EINTR`). It's one static binary.

The core needs, from the engine:

- **ES2023:** classes, async/await, `Map`, `Set`, typed arrays, `DataView`, `Math.imul`, and `unescape`/`encodeURIComponent` (used for UTF-8).
- **ES modules with relative imports:** `./bytes.js`, `../core/host.js`.
- **A job queue:** promises must resolve, so the embedder runs pending jobs, the way `js_std_loop` does.

Nothing else. A host that embeds QuickJS-ng the same way (the kernel's plan) runs it as is.

## Conventions

- **Bytes are `Uint8Array`, paths are absolute strings with `/`, sizes are bytes.**
- **Any machine hook may return a value or a Promise.** The core awaits them all, so a slow tool or driver doesn't block the server.
- **Errors:** a hook fails by throwing (or rejecting with) an object with a numeric `status` and a `message`, for example `Object.assign(new Error('NetworkManager is not running.'), {status: 503})`. The core answers with that status and message. Anything thrown without a status becomes **500**. The statuses mean what [`host-api.md`](host-api.md) says they mean: **501** the machine can't do this at all, **503** a service it needs isn't running, **504** too slow, **401**, **404** and **502** as listed for Wi-Fi.
- **Platform hooks are synchronous**, except `listen`, which calls back. They report failure by returning `null` (lookups) or throwing (writes).

## `platform`

```js
platform = {
  listen(host, port, onConnection) → {close()}
  setTimeout(fn, ms) → handle
  clearTimeout(handle)
  files: { stat, realpath, readFile, writeFile, mkdir, remove, rename, list },
  system() → {hostname, arch, os, release}
  log(text)
}
```

### `listen(host, port, onConnection)`

The core always passes `'127.0.0.1'` and the configured port. A TCP socket listens there. For each accepted connection, it calls `onConnection(conn)` with:

| Member | |
| --- | --- |
| `conn.onData` | Set by the core, inside `onConnection`. Call it with each chunk of bytes received (`Uint8Array`), and with `null` when the client closes its side. |
| `conn.write(bytes)` | Send all of these bytes (the core sends at most 4096 at a time). It may queue a copy and return at once, or block until they're sent. The core may reuse `bytes` afterwards. It returns `false` if the connection is gone or closing, or if its queue is full. Either way the bytes were taken, and the core writes nothing more until `conn.onWritable()`. |
| `conn.onWritable` | Set by the core. A platform whose `write` returns `false` for a full queue calls it once there's room again. |
| `conn.close()` | Close the connection, **after** sending everything written to it. Calling it twice is harmless. |
| `conn.guest` | Set by the platform, before `onConnection`. `true` only when the connection comes from a program on this machine that the platform vouches for: on the WOrS kernel, a stream a native program opened with `WORS_HOST_CONNECT`. Never set it for a TCP client. It unlocks `CONNECT`, `GET /_host/dns` and the engine's files under `/_host/state/`, and skips the `Host` check against DNS rebinding ([host-api.md](host-api.md#rules-for-every-endpoint)), as guests send `Host: wors-host` or a `CONNECT` target. It never does this on an isolated app's host (`<app>.app.localhost`): there the core serves only the three files in [Isolated apps](host-api.md#isolated-apps), from `os/app/` through `files`, and nothing else. |

Two ordering rules follow from how the core uses a connection:

1. **No data before `onConnection` returns.** The core sets `onData` inside `onConnection`, so the platform must not deliver the first chunk until `onConnection` has returned. Queue it, or start reading only afterwards.
2. **`close()` drains before the FIN.** That includes a chunk taken by a `write` that returned `false`. The core writes a whole response and calls `close()` straight away. If `write` queues, `close()` must send the queued bytes first and only then close the socket. It stops reading at once, though. A platform may give up on a client that won't take the bytes, after a timeout of its own. The QuickJS platform uses 30 s.

So a guest's kernel never holds more than one chunk from the core, which is what `WORS_HOST_CONNECT` needs. In a `CONNECT` tunnel the core also calls `remote.pause()` when the guest is full and `remote.resume()` when it drains, if the machine's connections have them.

`host/hooks/quickjs.js` works this way. Its sockets are non-blocking, `write` queues a copy and sends what the socket takes, and the rest goes out when the socket is writable. `close` finishes the queue, and reading starts after `onConnection` returns.

The core does all of HTTP/1.1 itself: one request per connection, `Connection: close`, request bodies up to 4 KB (32 MB for the engine's files). A platform with a TCP stack needs nothing more.

### `files`

| Hook | |
| --- | --- |
| `stat(path)` | `{type: 'file' \| 'dir' \| 'other', size}`, following symlinks, or `null` if there's nothing there |
| `realpath(path)` | The absolute path with symlinks, `.` and `..` resolved, or `null` if it doesn't exist. The core uses it so static files can't escape WOrS's folder through a symlink. A platform without symlinks returns the normalized path. |
| `readFile(path)` | The whole file as a `Uint8Array`, or `null` |
| `writeFile(path, bytes)` | Create or replace the file. Throws on failure. |
| `mkdir(path)` | Make the folder and any missing parents. It's fine if it already exists. |
| `remove(path)` | Delete a file, or a folder and everything in it. It's fine if it doesn't exist. |
| `rename(from, to)` | Rename a file or folder within one filesystem, atomically, replacing a file at `to`. Throws on failure. |
| `list(path)` | The names in a folder, without `.` and `..`, or `null` |

Files are read from the WOrS folder (`config.root`) and read and written under the state folder (`config.state`, where updates and the engine's files go). Nothing else. The engine's files rely on `rename` being atomic: the core writes a new file in full, then renames it over the old one. A platform whose state folder is its own disk, such as the WOrS kernel, must keep that true across a power cut.

### `system()`

`{hostname, arch, os, release}`, for `GET /_host/info`. `arch` is a machine name such as `x86_64`. `info` reports `linux: release` only when `os` is `'Linux'`, so a WOrS kernel answers `os: 'WOrS'` and its own version.

### Timers and logging

`setTimeout` and `clearTimeout` work like the browser's. The core uses them for the 30-second idle timeout on connections and the half-second delay before power actions. `log(text)` writes a line wherever the platform's logs go.

## `machine`

```js
machine = {
  name: 'linux',
  features: {update, storage, network},   // GET /_host/info's flags
  power(action),                          // 'poweroff' | 'reboot'
  download(url, maxBytes) → Uint8Array,
  // storage
  storageState() → {live, medium, persistence},
  blockDevices() → [Disk],
  freeSpace(device) → {start, bytes} | null,
  addPartition(device, start) → partition,
  removePartition(device, partition),
  eraseAndPartition(device) → partition,
  formatPersistence(partition),
  // network
  networkStatus() → {connectivity, wired, wifi},
  wifiScan(rescan) → [{ssid, signal, security, active}],
  wifiSaved() → [ssid],
  wifiConnect(ssid, password | null),
  wifiDisconnect(device),
  wifiForget(ssid) → count,
  // the engine's network, optional
  dial(host, port) → conn,
  resolve(name) → [address],
  // test mode only
  fake: { reset(scenario), state() → {scenario, power} },
}
```

A machine that can't do something sets its feature flag to `false`, so WOrS hides it, and throws **501** from the hooks behind it.

### Power

`power('poweroff' | 'reboot')`. The core has already answered **202**, then waits half a second before calling it. It may never return.

### Updates

`download(url, maxBytes)`: the bytes at an HTTPS URL, up to `maxBytes` (300 MB). The core calls it with GitHub's tarball URL for a release tag, then unpacks the result itself (gzip and tar, in JavaScript) through `files`. Throw **501** if this machine can't download at all (no network stack, no TLS), or **502** if the download failed.

### Storage

Disks are named by a stable path the machine chooses (`/dev/sdb` on Linux). The core decides what to offer. The machine describes its disks honestly and carries out exactly what it's told.

**`storageState()`** returns:

| Field | |
| --- | --- |
| `live` | WOrS was started from a live medium (its files are in RAM) |
| `medium` | The `device` of the disk WOrS started from, or `null` |
| `persistence` | When files are being kept right now: `{device, size, free}` (`size` and `free` in bytes, optional). Otherwise `null`. |

**`blockDevices()`** lists the whole disks. Leave out RAM disks, loop devices, optical drives and floppies. Each `Disk` is:

| Field | |
| --- | --- |
| `device` | Its path |
| `model`, `serial`, `wwn` | Strings or `null`. The core's confirm token hashes the mode, `device`, and `wwn` (or `serial` and `model`) with `size`. A disk with neither `wwn` nor `serial` is never offered for erasing, because two identical disks couldn't be told apart. |
| `size` | Bytes |
| `removable`, `transport` | Shown to the person: `true`/`false`, and `'usb'`, `'sata'`, `'nvme'` or `null` |
| `readOnly` | Never offered if `true` |
| `inUse` | **Fail closed.** `true` if anything on this disk, at any depth, is mounted, is active swap, or is part of an encrypted, LVM, RAID or other volume, mounted or not. A volume spanning several disks makes all of them in use. When in doubt, `true`. An in-use disk is never offered for erasing. |
| `volumes` | `[{device, label}]` for the disk and every partition on it. The core treats a volume labelled `persistence` as storage that's set up and waiting for a reboot (`pending`). |

**`freeSpace(device)`**: the empty space after the last partition, as `{start, bytes}`. `start` is wherever `addPartition` should put a new partition (on Linux, a sector aligned to 1 MiB). Return `null` when the partition table isn't one the machine understands. The core offers `free-space` on the medium only with at least 512 MB.

**`addPartition(device, start)`** adds one partition at `start`, filling the free space, without touching the others (WOrS is running from this disk), and returns its device. **`removePartition(device, partition)`** undoes that; the core calls it if formatting fails. **`eraseAndPartition(device)`** wipes the disk and makes one partition filling it, then returns its device.

**`formatPersistence(partition)`** formats the partition so that from the next boot it holds WOrS's files. It writes whatever the boot process needs (on Linux, `persistence.conf` for live-boot) and makes sure it's on the disk. **Only then** does it label the volume `persistence`, so a failure part-way leaves nothing that looks set up.

The core checks the person's confirm token and the 400, 404 and 409 cases (`host-api.md`), and allows one setup at a time, before calling any of these.

### Network

**`networkStatus()`** returns:

| Field | |
| --- | --- |
| `connectivity` | `'full'` (on the internet), `'limited'`, `'portal'` (a sign-in page is in the way), `'none'` or `'unknown'` |
| `wired` | `{device, connection}` when a cable is connected, else `null` |
| `wifi` | `null` when there's no Wi-Fi hardware. Otherwise `{device, connected}`, plus `{ssid, signal, security}` when connected. |

The core works out `state` and `internet` from this. It answers **404** for Wi-Fi requests when `wifi` is `null`, and calls `wifiDisconnect` only when connected.

**`wifiScan(rescan)`**: the networks in range, as the radio sees them: `{ssid, signal (0 to 100), security ('' for open, e.g. 'WPA2'), active}`. Duplicates and hidden networks (empty `ssid`) are fine; the core keeps the strongest of each and sorts them. With `rescan`, scan again first if the hardware allows it.

**`wifiSaved()`**: the SSIDs of saved networks, in range or not.

**`wifiConnect(ssid, password)`**: join a network, and save it. `password` is `null` to use the saved one, or for an open network. The core has already validated both. The machine guarantees what `host-api.md` promises:

- An attempt that fails saves nothing.
- A new password for a saved network replaces the saved one **only once it has connected**. A typo leaves the saved network exactly as it was.

Throw **401** `'wrong password'` or `'this network needs a password'`, **404** if no network by that name is in range, **502** if it wouldn't connect, and **504** if that took more than 45 seconds.

**`wifiDisconnect(device)`** leaves the current network; it stays saved. **`wifiForget(ssid)`** deletes the saved network and returns how many profiles were deleted. The core answers **404** for `0`. Forgetting the connected network disconnects it.

### The engine's network

A browser engine running as native programs on this machine, as on the WOrS kernel, has no network of its own. It opens connections and looks up names through the host, which calls these. Both are optional: without them the core answers **501**.

**`dial(host, port)`** opens a TCP connection and returns it once it's established, as an object shaped like a `listen` connection: the core sets `onData`, and calls `write` and `close`. `host` is an IPv4 or IPv6 address, or a name the machine resolves itself. Throw **502** if it was refused, **503** with no network, **504** if it took too long, and **403** for an address the machine won't connect to.

**`resolve(name)`** returns the name's addresses as strings, IPv4 first. The core has already checked the name and made it lower case, without a final dot. Return `[]` if it has none (the core answers **404**), and throw **503** with no network or DNS server, **504** if no server answered.

### Test mode

When `config.fake` is set and the machine has a `fake` member, the core adds `/_host/fake` and `/_host/fake/reset` and puts `"fake": true` in `info`. `fake.reset(scenario)` validates the scenario (throws **400**) and puts the machine back as it started. `fake.state()` returns `{scenario, power}`. The core also rolls back any installed update on reset and at start. [`host/hooks/fake.js`](../host/hooks/fake.js) is the reference, and any platform can use it as it is.

## Config

`startHost({platform, machine, config})` takes `config`:

| Field | |
| --- | --- |
| `root` | The built-in WOrS folder |
| `state` | Where updates and the engine's files are kept |
| `port` | The port, on 127.0.0.1 |
| `fake` | Test mode |
| `repo` | Where updates come from (default `Elf-Lord-Games/wors`) |
| `name` | `info.name` (default `WOrS Live`) |

## Checking a new platform

1. Implement `platform`. Run the core with `createFakeMachine(platform)` and `fake: true`.
2. Run `node tests/host-api/run.mjs --base http://127.0.0.1:<port>` from any machine that can reach it. The test-mode suite checks everything the core does on top of your platform.
3. Implement `machine` for the real hardware. On a disposable machine, run the suite with `--readonly`.
