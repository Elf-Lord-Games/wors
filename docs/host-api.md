# The host API

WOrS is a web app. Everything it can't do from a web page (switch the computer off, join a Wi-Fi network, keep files on a disk) it asks of a **host**: a small local server under `_host/`, next to WOrS itself. This document is the contract. Anything that implements it can run WOrS as an operating system.

Hosts today:

| Host | Where | Implements |
| --- | --- | --- |
| [`boot/host/wors-host.py`](../boot/host/wors-host.py) | Bare metal: the bootable image, Debian live underneath | everything below |
| [`desktop/server.js`](../desktop/server.js) | The Electron app | `info`, `poweroff`, `reboot`, `update`, `rollback` |
| none | WOrS Lite in a browser tab | nothing: `_host/info` doesn't answer, and WOrS knows it's in a tab |

The long-term plan is to drop Linux. A future host written for something else only has to answer these endpoints the same way, and WOrS won't notice.

## Rules for every endpoint

- **Local only.** Listen on `127.0.0.1`, and serve WOrS itself from the same origin (`http://localhost:<port>/`), because service workers need a secure context.
- **The header guard.** Every request must carry `X-WOrS-Host: 1`. A web page on another origin can't send a custom header without a CORS preflight, and a host **never approves a preflight** (`OPTIONS` answers 403), so websites open in the WOrS Browser can't reach the host. If a request has an `Origin` header, it must be the host's own origin. Without the header: `GET /_host/info` answers **404** (a page can't even tell it's on WOrS), everything else **403**.
- **JSON in, JSON out.** Request bodies are JSON objects (at most 4 KB). Every answer is `application/json`. Errors are `{"error": "a sentence a person can read"}` with an HTTP status that says what kind of error it is:

| Status | Meaning |
| --- | --- |
| 400 | The request is wrong: bad JSON, a missing or invalid field |
| 401 | Wi-Fi: wrong password, or the network needs one |
| 403 | No `X-WOrS-Host` header, or another origin |
| 404 | No such endpoint, or the thing named doesn't exist (a network out of range, a disk that isn't offered) |
| 409 | Not now: something is already in progress, or already done |
| 500 | A tool the host ran failed; the message says what it said |
| 501 | This machine can't do that (a tool isn't installed) |
| 502 | Something outside the host failed (a download, a network that wouldn't connect) |
| 503 | A service the host needs isn't running (NetworkManager) |
| 504 | A tool took too long |

- Unknown fields in answers are fine: WOrS ignores what it doesn't know. Add fields, don't rename them.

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

- `kind`: `"bare-metal"` or `"electron"`. WOrS adds the `wors-bare-metal` or `wors-electron` class to the page.
- `version`: the WOrS being served. `builtin`: the one the host shipped with. `updated`: they differ.
- `update`, `storage`, `network`: feature flags for the sections below. Leave one out (or `false`) and WOrS hides that feature.

## Power

### `POST /_host/poweroff`, `POST /_host/reboot`

Answer **202** `{"ok": true, "action": "reboot"}` first, then do it half a second later, so the answer gets out.

## Updates

### `POST /_host/update`

`{"tag": "v1.2.3"}`. Downloads that GitHub release of WOrS, unpacks it, and serves it instead of the built-in copy from the next reboot. **200** `{"ok": true, "installed": "v1.2.3", "version": "1.2.3"}`; **400** for a tag that doesn't look like `v1.2.3`; **409** while another install runs; **502** when the download fails. The kernel's `sys/update` is the only caller.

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

## Testing a host

- [`boot/host/test_wors_host.py`](../boot/host/test_wors_host.py) runs wors-host's logic with `nmcli`, `lsblk`, `sfdisk` and friends faked: `python3 -m unittest discover -s boot/host -p 'test_*.py'`.
- [`tests/browser/host.spec.js`](../tests/browser/host.spec.js) fakes the whole API in Playwright and drives Settings and the tray.
- [`boot/test-boot.py`](../boot/test-boot.py) boots the real image in QEMU, written to a virtual USB stick: it keeps files, reboots twice, and checks they're still there.
