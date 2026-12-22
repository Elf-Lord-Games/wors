#!/usr/bin/env python3
"""
wors-host: the only native code in WOrS.

On bare metal, something has to serve WOrS to the browser over localhost
(service workers need a secure context) and something has to be able to
actually switch the computer off. This is that something. It is deliberately
tiny, uses only the Python standard library, and listens on 127.0.0.1 only.

  GET  /*                       static files from WORS_ROOT (default /opt/wors)
  GET  /_host/info              what machine this is, and what this host can do
  POST /_host/poweroff          power off
  POST /_host/reboot            reboot
  POST /_host/update            install a WOrS release from GitHub {"tag": "v1.2.3"}
  POST /_host/rollback          go back to the WOrS this image shipped with
  GET  /_host/storage           are files kept across reboots, and where they could be
  POST /_host/storage/enable    keep files: {"mode": "free-space" | "erase-disk",
                                "device": "/dev/sdb", "confirm_token": "<from the option>"}
  GET  /_host/network           wired, Wi-Fi or offline
  GET  /_host/network/wifi      Wi-Fi networks in range (?rescan=1 to look again)
  POST /_host/network/connect   join a Wi-Fi network {"ssid": "...", "password": "..."}
  POST /_host/network/disconnect  leave the current Wi-Fi network
  POST /_host/network/forget    delete a saved Wi-Fi network {"ssid": "..."}

Everything under /_host/ except info needs the X-WOrS-Host: 1 header (info
answers 404 without it). docs/host-api.md is the full contract, for anyone
writing another host.

Updates are downloaded into WORS_STATE (default /var/lib/wors) and served
from there instead of WORS_ROOT. They're plain release tarballs of the repo:
WOrS is a static site, so installing it means unpacking it.

The custom header matters: a web page on another origin can't send it without
a CORS preflight, and this server never approves a preflight, so random
websites open in the WOrS browser can't turn your computer off.

Storage: the live image keeps everything in RAM. Files survive a reboot once
live-boot finds a partition labelled "persistence" (the image boots with the
`persistence` option). POST /_host/storage/enable makes one, either in the
empty space after WOrS on the boot USB stick (nothing else on it changes) or
by erasing another disk, and only after the user has confirmed it in WOrS.

Network: Wi-Fi goes through NetworkManager's nmcli, run without a shell.
"""

import hashlib
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import tarfile
import tempfile
import threading
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.environ.get("WORS_ROOT", "/opt/wors")
PORT = int(os.environ.get("WORS_PORT", "8080"))
ALLOWED_ORIGINS = {f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"}
APP_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.app\.localhost:" + str(PORT))
APP_FILES = {"/.wors/boot.html": "boot.html", "/.wors/client.js": "client.js", "/.wors/sw.js": "sw.js"}
STATE = os.environ.get("WORS_STATE", "/var/lib/wors")
REPO = os.environ.get("WORS_UPDATE_REPO", "Elf-Lord-Games/wors")
TAG_RE = re.compile(r"^v\d+\.\d+\.\d+$")
MAX_DOWNLOAD = 300 * 1024 * 1024
update_lock = threading.Lock()


def child_path(root, *parts):
    root = os.path.realpath(root)
    path = os.path.realpath(os.path.join(root, *parts))
    try:
        inside_root = os.path.commonpath((root, path)) == root
    except ValueError:
        inside_root = False
    if not inside_root:
        raise ValueError("path escapes its root")
    return path


def served_root():
    """The installed update if there is a usable one, else the built-in WOrS."""
    try:
        with open(os.path.join(STATE, "current")) as f:
            tag = f.read().strip()
        path = child_path(child_path(STATE, "releases"), tag)
        if TAG_RE.fullmatch(tag) and os.path.isfile(child_path(path, "index.html")):
            return path
    except (OSError, ValueError):
        pass
    return ROOT


def version_of(root):
    try:
        with open(child_path(root, "os", "kernel.js"), encoding="utf-8") as f:
            m = re.search(r"KERNEL_VERSION = '([^']+)'", f.read())
            if m:
                return m.group(1)
    except (OSError, ValueError):
        pass
    try:
        with open(child_path(root, "package.json"), encoding="utf-8") as f:
            return json.load(f).get("version")
    except (OSError, ValueError):
        return None


def install_release(tag):
    """Download a release tarball from GitHub and make it the served WOrS."""
    if not TAG_RE.fullmatch(tag):
        raise ValueError("invalid release tag")
    url = f"https://codeload.github.com/{REPO}/tar.gz/refs/tags/{tag}"
    releases = child_path(STATE, "releases")
    os.makedirs(releases, exist_ok=True)
    work = tempfile.mkdtemp(prefix="update-", dir=STATE)
    try:
        archive = child_path(work, "release.tar.gz")
        with urllib.request.urlopen(url, timeout=60) as r, open(archive, "wb") as out:
            total = 0
            while chunk := r.read(1 << 16):
                total += len(chunk)
                if total > MAX_DOWNLOAD:
                    raise ValueError("release is unreasonably large")
                out.write(chunk)
        unpacked = child_path(work, "wors")
        os.makedirs(unpacked)
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar.getmembers():
                # GitHub tarballs have one top-level folder; drop it, and skip
                # anything that isn't a plain file or folder inside it.
                parts = member.name.split("/", 1)
                if len(parts) < 2 or not parts[1]:
                    continue
                rel = os.path.normpath(parts[1])
                if not (member.isfile() or member.isdir()):
                    continue
                try:
                    dest = child_path(unpacked, rel)
                except ValueError:
                    continue
                if member.isdir():
                    os.makedirs(dest, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with tar.extractfile(member) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
        if not os.path.isfile(child_path(unpacked, "index.html")):
            raise ValueError("that release doesn't look like WOrS")
        final = child_path(releases, tag)
        shutil.rmtree(final, ignore_errors=True)
        os.replace(unpacked, final)
        tmp = child_path(STATE, "current.tmp")
        with open(tmp, "w") as f:
            f.write(tag)
        os.replace(tmp, child_path(STATE, "current"))
        # Keep only the new release: rollback goes to the built-in WOrS.
        for old in os.listdir(releases):
            if old != tag:
                shutil.rmtree(child_path(releases, old), ignore_errors=True)
        return version_of(final)
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ------------------------------------------------------------ native tools


class HostError(Exception):
    """An error with the HTTP status the client should see."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def run(args, timeout=60, input=None):
    """Run a program (never through a shell). Returns (exit code, stdout, stderr)."""
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=timeout, input=input,
                           stdin=subprocess.DEVNULL if input is None else None,
                           env={**os.environ, "LC_ALL": "C"})
    except FileNotFoundError:
        raise HostError(501, f"{args[0]} isn't installed on this machine")
    except subprocess.TimeoutExpired:
        raise HostError(504, f"{args[0]} took too long")
    return p.returncode, p.stdout, p.stderr


def run_ok(args, timeout=60, input=None):
    """Run a program; a non-zero exit becomes a 500 with its stderr."""
    code, out, err = run(args, timeout, input)
    if code != 0:
        raise HostError(500, f"{args[0]} failed: {(err or out).strip()[:300]}")
    return out


# ---------------------------------------------------------------- storage

MIN_FREE = 512 * 1024 * 1024   # smaller than this isn't worth a partition
MIN_DISK = 1024 * 1024 * 1024
LIVE_MEDIUM = "/run/live/medium"
LIVE_PERSISTENCE = "/run/live/persistence/"
PERSISTENCE_LABEL = "persistence"
# What survives a reboot: your files and settings (Chromium's profile, where
# IndexedDB lives), WOrS updates, and saved Wi-Fi networks. Not the whole root
# filesystem, so a newer WOrS image on the same stick still boots cleanly.
# Each folder must exist in the image (boot/build.sh makes them): live-boot
# can't overlay a missing folder, and won't boot at all.
PERSISTENCE_CONF = (
    "/home union\n"
    "/var/lib/wors union\n"
    "/etc/NetworkManager/system-connections union\n"
)
storage_lock = threading.Lock()


def read_mounts(path="/proc/mounts"):
    """[(source, mountpoint)], with the octal escapes in /proc/mounts undone."""
    out = []
    try:
        with open(path) as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2:
                    unesc = [re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), p) for p in parts[:2]]
                    out.append((unesc[0], unesc[1]))
    except OSError:
        pass
    return out


def block_devices():
    """Every block device lsblk knows about, flattened, keyed by path.

    Each one gets "_disks": the top-level disks it sits on. A device-mapper or
    RAID volume appears under every disk it spans, so it lists all of them.
    """
    out = run_ok(["lsblk", "-J", "-b", "-o",
                  "NAME,PATH,PKNAME,TYPE,SIZE,RM,RO,MODEL,SERIAL,WWN,TRAN,LABEL,FSTYPE,MOUNTPOINT,MOUNTPOINTS,LOG-SEC"])
    devices = {}

    def walk(nodes, top):
        for d in nodes or []:
            d = devices.setdefault(d["path"], d)
            disk = top or d["path"]
            d.setdefault("_disks", set()).add(disk)
            walk(d.get("children"), disk)
    walk(json.loads(out).get("blockdevices"), None)
    return devices


def active_swaps(path="/proc/swaps"):
    try:
        with open(path) as f:
            return {line.split()[0] for line in f.readlines()[1:] if line.strip()}
    except OSError:
        return set()


def busy(d, swaps):
    """Mounted (anywhere), active swap, or a volume built on top (LUKS, LVM, RAID): hands off."""
    points = [d.get("mountpoint"), *(d.get("mountpoints") or [])]
    if any(points) or d["path"] in swaps:
        return True
    return d.get("type") in ("crypt", "lvm", "dm", "md", "mpath") or str(d.get("type", "")).startswith("raid")


def flag(v):
    return v in (True, 1, "1", "true")


def disk_of(devices, path):
    """The whole disk a partition (or disk) belongs to."""
    d = devices.get(path)
    tops = sorted(d.get("_disks") or ()) if d else ()
    return devices.get(tops[0]) if len(tops) == 1 else d


def describe(d):
    return {
        "device": d["path"],
        "model": (d.get("model") or "").strip() or None,
        "size": int(d.get("size") or 0),
        "removable": flag(d.get("rm")),
        "transport": d.get("tran"),
    }


def confirm_token(mode, d):
    """What a person agreed to: this mode, on this very disk.

    The API treats it as opaque. Here it hashes the path with the disk's
    identity (its WWN, else serial, model and size; erase-disk is only offered
    for disks with a WWN or serial), so if the stick is
    swapped for another between listing and confirming, the token no longer
    matches and nothing is touched.
    """
    ident = str(d.get("wwn") or "").strip() or "|".join(str(d.get(k) or "").strip() for k in ("serial", "model"))
    blob = json.dumps([mode, d["path"], ident, int(d.get("size") or 0)])
    return hashlib.sha256(blob.encode()).hexdigest()[:20]


def free_space(disk):
    """(first free sector, sector size, free bytes) after the last partition on a disk."""
    code, out, _ = run(["sfdisk", "--json", disk["path"]])
    if code != 0:
        return None  # no partition table we understand: leave the disk alone
    table = json.loads(out).get("partitiontable", {})
    sector = int(table.get("sectorsize") or disk.get("log-sec") or 512)
    end = max([int(p["start"]) + int(p["size"]) for p in table.get("partitions", [])] or [0])
    align = max(1, (1024 * 1024) // sector)
    start = -(-end // align) * align
    total = int(disk.get("size") or 0) // sector
    if table.get("label") == "gpt":
        total -= 34  # the backup GPT lives at the end
    return start, sector, max(0, total - start) * sector


def storage_status():
    mounts = read_mounts()
    devices = block_devices()
    medium_src = next((src for src, mnt in mounts if mnt == LIVE_MEDIUM), None)
    in_use = next((src for src, mnt in mounts if mnt.startswith(LIVE_PERSISTENCE)), None)
    medium = disk_of(devices, medium_src) if medium_src else None
    status = {
        "live": medium_src is not None or os.path.isdir(LIVE_MEDIUM),
        "persistent": in_use is not None,
        "medium": describe(medium) if medium else None,
        "persistence": None,
        "pending": None,
        "options": [],
    }
    if in_use:
        info = {"device": in_use}
        mnt = next(m for s, m in mounts if s == in_use and m.startswith(LIVE_PERSISTENCE))
        try:
            st = os.statvfs(mnt)
            info["size"] = st.f_blocks * st.f_frsize
            info["free"] = st.f_bavail * st.f_frsize
        except (OSError, AttributeError):  # AttributeError: no statvfs (not Linux)
            pass
        status["persistence"] = info
        return status
    labelled = [d for d in devices.values() if d.get("label") == PERSISTENCE_LABEL and d.get("type") in ("part", "disk")]
    if labelled:
        # Made, but live-boot only picks it up when it boots.
        status["pending"] = {"device": labelled[0]["path"], "reboot": True}
        return status
    if medium and medium.get("type") == "disk" and not flag(medium.get("ro")):
        fs_ = free_space(medium)
        if fs_ and fs_[2] >= MIN_FREE:
            status["options"].append({**describe(medium), "mode": "free-space", "free": fs_[2], "erases": False,
                                      "confirm_token": confirm_token("free-space", medium)})
    medium_path = medium["path"] if medium else None
    swaps = active_swaps()
    for d in devices.values():
        if d.get("type") != "disk" or d["path"] == medium_path or flag(d.get("ro")):
            continue
        if re.match(r"^(loop|zram|ram|sr|fd)", d.get("name", "")) or int(d.get("size") or 0) < MIN_DISK:
            continue
        # Anything anywhere on it in use, at any depth, and it isn't offered.
        if any(busy(x, swaps) for x in devices.values() if d["path"] in x.get("_disks", ())):
            continue
        if not (str(d.get("wwn") or "").strip() or str(d.get("serial") or "").strip()):
            continue  # no WWN or serial: two identical disks would look the same, so never erase it
        status["options"].append({**describe(d), "mode": "erase-disk", "erases": True,
                                  "confirm_token": confirm_token("erase-disk", d)})
    return status


def partition_node(disk_path, start):
    out = run_ok(["sfdisk", "--json", disk_path])
    for p in json.loads(out).get("partitiontable", {}).get("partitions", []):
        if int(p["start"]) == start:
            return p["node"]
    raise HostError(500, "the new partition didn't show up")


def wait_for(path, seconds=10):
    run(["udevadm", "settle", "--timeout", str(seconds)])
    for _ in range(seconds * 10):
        if os.path.exists(path):
            return
        time.sleep(0.1)
    raise HostError(500, f"{path} didn't appear")


def make_persistence(part):
    """Format a partition as WOrS's persistence and write persistence.conf.

    The label goes on last: live-boot (and storage_status) only look for a
    partition labelled "persistence", so a failure before that leaves an
    unlabelled partition nobody uses, and the user can try again.
    """
    run_ok(["mkfs.ext4", "-F", "-q", part], timeout=600)
    mnt = tempfile.mkdtemp(prefix="wors-persistence-")
    try:
        run_ok(["mount", part, mnt])
        try:
            with open(os.path.join(mnt, "persistence.conf"), "w") as f:
                f.write(PERSISTENCE_CONF)
                f.flush()
                os.fsync(f.fileno())
        except BaseException:
            run(["umount", mnt])
            raise
        run_ok(["umount", mnt])  # a failed unmount or sync stops us before the label
    finally:
        try:
            os.rmdir(mnt)
        except OSError:
            pass
    run_ok(["sync"])
    run_ok(["e2label", part, PERSISTENCE_LABEL])
    run(["sync"])


def enable_persistence(mode, device, token):
    """Make the persistence partition the user picked in WOrS. Returns its device."""
    if mode not in ("free-space", "erase-disk"):
        raise HostError(400, 'mode must be "free-space" or "erase-disk"')
    if not isinstance(device, str) or not isinstance(token, str) or not token:
        raise HostError(400, "send the option's confirm_token, to show a person agreed to this")
    if not storage_lock.acquire(blocking=False):
        raise HostError(409, "storage is already being set up")
    try:
        status = storage_status()
        if status["persistent"] or status["pending"]:
            raise HostError(409, "files are already kept" if status["persistent"] else "reboot to start keeping files")
        option = next((o for o in status["options"] if o["device"] == device and o["mode"] == mode), None)
        if not option:
            raise HostError(404, f"{device} isn't offered for {mode}")
        if option["confirm_token"] != token:
            raise HostError(409, f"{device} isn't the disk you agreed to any more (was it swapped?). Look again and confirm.")
        if mode == "free-space":
            disk = block_devices()[device]
            start, _, _ = free_space(disk)
            # Add one partition in the empty space. The disk is in use (WOrS is
            # running from it), so tell the kernel about only the new one.
            run_ok(["sfdisk", "--append", "--force", "--no-reread", "--no-tell-kernel",
                    "--wipe", "never", "--wipe-partitions", "never", device], input=f"start={start}, type=L\n")
            part = partition_node(device, start)
            nr = re.search(r"(\d+)$", part).group(1)
            try:
                run_ok(["partx", "--add", "--nr", nr, device])
                wait_for(part)
                make_persistence(part)
            except Exception:
                # Give the space back, so trying again starts from where we were.
                run(["partx", "--delete", "--nr", nr, device])
                run(["sfdisk", "--delete", "--force", "--no-reread", "--no-tell-kernel", device, nr])
                raise
        else:
            run(["wipefs", "--all", device])
            run_ok(["sfdisk", "--wipe", "always", device], input="label: dos\nstart=2048, type=L\n")
            run(["partx", "--update", device])
            part = partition_node(device, 2048)
            wait_for(part)
            make_persistence(part)
        return part
    finally:
        storage_lock.release()


# ---------------------------------------------------------------- network

# nmcli's exit codes, as HTTP statuses.
NMCLI_STATUS = {2: 400, 3: 504, 4: 502, 5: 502, 6: 409, 7: 500, 8: 503, 10: 404}


def nm_split(line):
    """Split one line of nmcli -t output: fields end at ':' unless it's escaped."""
    fields, cur, esc = [], [], False
    for ch in line:
        if esc:
            cur.append(ch)
            esc = False
        elif ch == "\\":
            esc = True
        elif ch == ":":
            fields.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    fields.append("".join(cur))
    return fields


def nmcli(*args, timeout=60):
    code, out, err = run(["nmcli", *args], timeout=timeout)
    if code != 0:
        msg = (err or out).strip().removeprefix("Error: ") or f"nmcli exited with {code}"
        status = NMCLI_STATUS.get(code, 500)
        if code == 4 and re.search(r"secrets|password|psk", msg, re.I):
            status = 401
        raise HostError(status, msg[:300])
    return out


def nm_rows(*args):
    return [nm_split(l) for l in nmcli("-t", *args).splitlines() if l]


def wifi_saved():
    """{name: [uuid, ...]} of saved Wi-Fi connections. WOrS names them after the SSID."""
    saved = {}
    for name, uuid, kind in nm_rows("-f", "NAME,UUID,TYPE", "connection", "show"):
        if kind == "802-11-wireless":
            saved.setdefault(name, []).append(uuid)
    return saved


def wifi_networks(rescan=False):
    networks = {}
    try:
        rows = nm_rows("-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "yes" if rescan else "auto")
    except HostError:
        if not rescan:
            raise
        # "Scanning not allowed immediately following previous scan": use the last one.
        rows = nm_rows("-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "no")
    saved = wifi_saved()
    for in_use, ssid, signal, security in rows:
        if not ssid:
            continue  # hidden network
        n = {
            "ssid": ssid,
            "signal": int(signal) if signal.isdigit() else 0,
            "security": security.strip() if security.strip() not in ("", "--") else "",
            "active": in_use.strip() == "*",
            "saved": ssid in saved,
        }
        n["secure"] = bool(n["security"])
        old = networks.get(ssid)
        if not old or n["active"] or (not old["active"] and n["signal"] > old["signal"]):
            networks[ssid] = n
    return sorted(networks.values(), key=lambda n: (not n["active"], not n["saved"], -n["signal"], n["ssid"].lower()))


def network_status():
    devices = nm_rows("-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status")
    try:
        connectivity = nmcli("-t", "-f", "CONNECTIVITY", "general").strip() or "unknown"
    except HostError:
        connectivity = "unknown"
    wired = next(({"device": d, "connection": c} for d, t, s, c in devices
                  if t == "ethernet" and s.startswith("connected")), None)
    wifi_dev = next(((d, s) for d, t, s, c in devices if t == "wifi"), None)
    wifi = None
    if wifi_dev:
        wifi = {"device": wifi_dev[0], "connected": wifi_dev[1].startswith("connected"), "ssid": None, "signal": None}
        if wifi["connected"]:
            try:
                active = next((n for n in wifi_networks() if n["active"]), None)
            except HostError:
                active = None
            if active:
                wifi.update(ssid=active["ssid"], signal=active["signal"], security=active["security"])
    state = "wired" if wired else "wifi" if wifi and wifi["connected"] else "offline"
    return {"state": state, "connectivity": connectivity, "internet": connectivity == "full", "wired": wired, "wifi": wifi}


def clean_text(value, name, max_bytes):
    if not isinstance(value, str) or not value or len(value.encode()) > max_bytes or re.search(r"[\x00-\x1f\x7f]", value):
        raise HostError(400, f"{name} must be 1 to {max_bytes} bytes of printable text")
    return value


def wifi_forget(ssid, missing_ok=False):
    uuids = wifi_saved().get(ssid, [])
    if not uuids and not missing_ok:
        raise HostError(404, f"no saved network called {ssid}")
    for uuid in uuids:
        nmcli("connection", "delete", "uuid", uuid)
    return len(uuids)


def wifi_connect(ssid, password=None):
    ssid = clean_text(ssid, "ssid", 32)
    if password is not None and password != "":
        password = clean_text(password, "password", 64)
    else:
        password = None
    saved = wifi_saved().get(ssid, [])
    if saved and password is None:
        nmcli("--wait", "45", "connection", "up", "id", ssid, timeout=60)
        return
    if saved:
        # A new password for a saved network: try it on a copy, and only
        # replace the saved profile once the copy has connected. A typo
        # leaves the old one exactly as it was.
        trial = "wors-trial-" + os.urandom(4).hex()
        nmcli("connection", "clone", "uuid", saved[0], trial)
        try:
            nmcli("connection", "modify", "id", trial, "wifi-sec.psk", password)
            nmcli("--wait", "45", "connection", "up", "id", trial, timeout=60)
        except HostError as e:
            try:
                nmcli("connection", "delete", "id", trial)
            except HostError:
                pass
            if e.status == 401:
                raise HostError(401, "wrong password")
            raise
        # Promote the copy first, so there's always a saved profile by this name,
        # then delete the old ones (saved was listed before the copy existed).
        nmcli("connection", "modify", "id", trial, "connection.id", ssid)
        for uuid in saved:
            nmcli("connection", "delete", "uuid", uuid)
        return
    args = ["--wait", "45", "device", "wifi", "connect", ssid]
    if password is not None:
        args += ["password", password]
    try:
        nmcli(*args, timeout=60)
    except HostError as e:
        # Nothing was saved before, and a failed attempt isn't kept: nmcli saves it anyway.
        try:
            wifi_forget(ssid, missing_ok=True)
        except HostError:
            pass
        if e.status == 401 or (e.status == 502 and password is None):
            raise HostError(401, "wrong password" if password else "this network needs a password")
        raise


def wifi_disconnect():
    wifi = network_status()["wifi"]
    if not wifi:
        raise HostError(404, "this computer has no Wi-Fi")
    if wifi["connected"]:
        nmcli("device", "disconnect", wifi["device"])

# ------------------------------------------------------------- hardware


class RealHardware:
    """The machine itself: lsblk, sfdisk, nmcli and systemctl."""

    fake = False

    def versions(self):
        root = served_root()
        return version_of(root), version_of(ROOT), root != ROOT

    def install(self, tag):
        return install_release(tag)

    def rollback(self):
        try:
            os.remove(os.path.join(STATE, "current"))
        except OSError:
            pass
        return version_of(ROOT)

    def power(self, action):
        cmd = ["systemctl", action]
        threading.Timer(0.5, lambda: subprocess.run(cmd, check=False)).start()

    # Late-bound, so the unit tests can swap the module's functions.
    def storage_status(self):
        return storage_status()

    def enable_persistence(self, mode, device, token):
        return enable_persistence(mode, device, token)

    def network_status(self):
        return network_status()

    def wifi_networks(self, rescan):
        return wifi_networks(rescan)

    def wifi_connect(self, ssid, password):
        return wifi_connect(ssid, password)

    def wifi_disconnect(self):
        return wifi_disconnect()

    def wifi_forget(self, ssid):
        return wifi_forget(ssid)


GiB = 1024 ** 3
FAKE_PASSWORD = "correct horse"
FAKE_SCENARIOS = {
    "storage": ("live", "persistent", "installed"),
    "network": ("wifi", "wired", "no-wifi", "no-networkmanager"),
    "disks": ("original", "swapped"),
}


class FakeHardware:
    """The fake machine of docs/host-api.md ("Test mode"): WORS_HOST_FAKE=1.

    Nothing here touches a disk, a network or the power. Every host that
    implements the contract implements this same fake world, so the
    conformance suite in tests/host-api/ can check any of them.
    """

    fake = True

    def __init__(self):
        self.lock = threading.Lock()
        self.reset({})

    # ----------------------------------------------------------- scenario
    def reset(self, body):
        scenario = {"storage": "live", "network": "wifi", "disks": "original"}
        for key, value in body.items():
            if key not in FAKE_SCENARIOS or value not in FAKE_SCENARIOS[key]:
                raise HostError(400, f"unknown fake scenario {key}={value!r}")
            scenario[key] = value
        with self.lock:
            self.scenario = scenario
            self.power_log = []
            self.installed = None
            self.pending = None
            net = scenario["network"]
            self.wifi_device = None if net == "no-wifi" else "wlan0"
            self.wired = {"device": "eth0", "connection": "Wired connection 1"} if net == "wired" else None
            self.active = "Home" if net == "wifi" else None
            # ssid: (signal, security); "Faraway" never connects.
            self.in_range = {"Home": (72, "WPA2"), "Office": (55, "WPA2"), "Cafe": (40, ""), "Faraway": (8, "")} \
                if self.wifi_device else {}
            self.saved = {"Home": FAKE_PASSWORD, "Old Place": FAKE_PASSWORD} if self.wifi_device else {}
        return self.state()

    def state(self):
        return {"ok": True, "scenario": dict(self.scenario), "power": list(self.power_log)}

    # ----------------------------------------------------- power, updates
    def versions(self):
        builtin = version_of(ROOT)
        return (self.installed or builtin), builtin, self.installed is not None

    def install(self, tag):
        time.sleep(1)  # long enough for the suite to see a second install get 409
        if tag == "v0.0.0":
            raise HostError(502, "there's no release v0.0.0")
        self.installed = tag[1:]
        return self.installed

    def rollback(self):
        self.installed = None
        return version_of(ROOT)

    def power(self, action):
        self.power_log.append(action)

    # ------------------------------------------------------------ storage
    def _disks(self):
        stick = {"device": "/dev/sdb", "model": "WOrS Fake Stick", "size": 32 * GiB, "removable": True, "transport": "usb"}
        ssd = {"device": "/dev/sda", "model": "WOrS Fake SSD", "size": 512 * GiB, "removable": False, "transport": "sata"}
        if self.scenario["disks"] == "swapped":
            ssd = {**ssd, "model": "WOrS Fake SSD (another one)", "size": 256 * GiB}
        return stick, ssd

    def _token(self, mode, d):
        return hashlib.sha256(json.dumps([mode, d["device"], d["model"], d["size"]]).encode()).hexdigest()[:20]

    def storage_status(self):
        stick, ssd = self._disks()
        kind = self.scenario["storage"]
        status = {"live": kind != "installed", "persistent": kind == "persistent",
                  "medium": stick if kind != "installed" else None,
                  "persistence": None, "pending": None, "options": []}
        if kind == "persistent":
            status["persistence"] = {"device": "/dev/sdb3", "size": 30 * GiB, "free": 29 * GiB}
        elif self.pending:
            status["pending"] = {"device": self.pending, "reboot": True}
        elif kind == "live":
            status["options"] = [
                {**stick, "mode": "free-space", "free": 30 * GiB, "erases": False,
                 "confirm_token": self._token("free-space", stick)},
                {**ssd, "mode": "erase-disk", "erases": True, "confirm_token": self._token("erase-disk", ssd)},
            ]
        return status

    def enable_persistence(self, mode, device, token):
        if mode not in ("free-space", "erase-disk"):
            raise HostError(400, 'mode must be "free-space" or "erase-disk"')
        if not isinstance(device, str) or not isinstance(token, str) or not token:
            raise HostError(400, "send the option's confirm_token, to show a person agreed to this")
        with self.lock:
            status = self.storage_status()
            if status["persistent"] or status["pending"]:
                raise HostError(409, "files are already kept" if status["persistent"] else "reboot to start keeping files")
            option = next((o for o in status["options"] if o["device"] == device and o["mode"] == mode), None)
            if not option:
                raise HostError(404, f"{device} isn't offered for {mode}")
            if option["confirm_token"] != token:
                raise HostError(409, f"{device} isn't the disk you agreed to any more (was it swapped?). Look again and confirm.")
            self.pending = device + ("3" if mode == "free-space" else "1")
            return self.pending

    # ------------------------------------------------------------ network
    def _nm(self):
        if self.scenario["network"] == "no-networkmanager":
            raise HostError(503, "NetworkManager is not running.")

    def _no_wifi(self):
        if not self.wifi_device:
            raise HostError(404, "this computer has no Wi-Fi")

    def network_status(self):
        self._nm()
        wifi = None
        if self.wifi_device:
            wifi = {"device": self.wifi_device, "connected": self.active is not None, "ssid": None, "signal": None}
            if self.active:
                signal, security = self.in_range[self.active]
                wifi.update(ssid=self.active, signal=signal, security=security)
        online = self.wired or self.active
        return {"state": "wired" if self.wired else "wifi" if self.active else "offline",
                "connectivity": "full" if online else "none", "internet": bool(online),
                "wired": self.wired, "wifi": wifi}

    def wifi_networks(self, rescan):
        self._nm()
        self._no_wifi()
        nets = [{"ssid": s, "signal": sig, "security": sec, "secure": bool(sec),
                 "active": s == self.active, "saved": s in self.saved} for s, (sig, sec) in self.in_range.items()]
        return sorted(nets, key=lambda n: (not n["active"], not n["saved"], -n["signal"], n["ssid"].lower()))

    def wifi_connect(self, ssid, password):
        ssid = clean_text(ssid, "ssid", 32)
        password = clean_text(password, "password", 64) if password not in (None, "") else None
        self._nm()
        with self.lock:
            self._no_wifi()
            if ssid not in self.in_range:
                raise HostError(404, f"No network with SSID '{ssid}' found.")
            if ssid == "Faraway":
                raise HostError(502, "Connection activation failed: the network didn't answer.")
            secure = bool(self.in_range[ssid][1])
            key = password if password is not None else self.saved.get(ssid)
            if secure and key is None:
                raise HostError(401, "this network needs a password")
            if secure and key != FAKE_PASSWORD:
                raise HostError(401, "wrong password")  # and the saved profile, if any, is untouched
            self.saved[ssid] = key
            self.active = ssid

    def wifi_disconnect(self):
        self._nm()
        self._no_wifi()
        self.active = None

    def wifi_forget(self, ssid):
        self._nm()
        with self.lock:
            if ssid not in self.saved:
                raise HostError(404, f"no saved network called {ssid}")
            del self.saved[ssid]
            if self.active == ssid:
                self.active = None
            return 1


FAKE = os.environ.get("WORS_HOST_FAKE") == "1"
hardware = FakeHardware() if FAKE else RealHardware()

if FAKE:
    def run(args, timeout=60, input=None):  # noqa: F811: belt and braces, the fake never runs a tool
        raise HostError(500, f"test mode: refusing to run {args[0]}")


GET_ROUTES = ("/_host/info", "/_host/storage", "/_host/network", "/_host/network/wifi")
POST_ROUTES = ("/_host/poweroff", "/_host/reboot", "/_host/update", "/_host/rollback", "/_host/storage/enable",
               "/_host/network/connect", "/_host/network/disconnect", "/_host/network/forget")
if FAKE:
    GET_ROUTES += ("/_host/fake",)
    POST_ROUTES += ("/_host/fake/reset",)


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".json": "application/json",
        ".wasm": "application/wasm",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=served_root(), **kwargs)

    def log_message(self, fmt, *args):  # keep the journal quiet
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Server", "wors-host")
        super().end_headers()

    def parse_request(self):
        """Answers only to localhost, 127.0.0.1 and [::1] on this port (or none), and app hosts.

        Anything else is 421, whatever the method, so a page whose own name was
        re-pointed at 127.0.0.1 (DNS rebinding) never shares an origin with WOrS.
        """
        if not super().parse_request():
            return False
        host = self.headers.get("Host") or ""
        port = self.server.server_address[1]
        if host in {h + p for h in ("localhost", "127.0.0.1", "[::1]") for p in ("", f":{port}")} or APP_HOST.fullmatch(host):
            return True
        self.close_connection = True
        self._json(421, {"error": "misdirected request: this host answers only to localhost, 127.0.0.1 and [::1]"})
        return False

    def _trusted(self):
        if self.headers.get("X-WOrS-Host") != "1":
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in ALLOWED_ORIGINS

    def _json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        # Never approve a cross-origin preflight. That's the whole security model.
        self.send_response(403)
        self.end_headers()

    def _body(self):
        """The request's JSON object, or a HostError(400)."""
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(min(length, 4096)) or b"{}")
        except ValueError:
            raise HostError(400, "send a JSON object")
        if not isinstance(body, dict):
            raise HostError(400, "send a JSON object")
        return body

    def _call(self, fn, status=200):
        try:
            return self._json(status, fn())
        except HostError as e:
            return self._json(e.status, {"error": str(e)})
        except Exception as e:  # report it to WOrS rather than crash the host
            return self._json(500, {"error": f"{type(e).__name__}: {e}"})

    def _app_file(self):
        """An isolated app's origin serves only these three files (docs/app-isolation.md)."""
        name = APP_FILES.get(self.path.split("?")[0])
        path = os.path.join(served_root(), "os", "app", name) if name else None
        if not path or not os.path.isfile(path):
            return self._json(404, {"error": "not found"})
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8" if name.endswith(".html") else "text/javascript")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Service-Worker-Allowed", "/")
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self):
        if APP_HOST.fullmatch(self.headers.get("Host") or ""):
            self.send_response(404)
            return self.end_headers()
        return super().do_HEAD()

    def do_GET(self):
        if APP_HOST.fullmatch(self.headers.get("Host") or ""):
            return self._app_file()
        if self.path.split("?")[0] == "/.wors/isolation":
            return self._json(200, {"suffix": "app.localhost"})
        if not self.path.startswith("/_host/"):
            return super().do_GET()
        path, _, query = self.path.partition("?")
        if path not in GET_ROUTES:
            return self._json(404, {"error": "not found"})
        if not self._trusted():
            # info pretends not to exist, so a page can't even tell it's on WOrS.
            return self._json(404 if path == "/_host/info" else 403, {"error": "not found" if path == "/_host/info" else "forbidden"})
        if path == "/_host/info":
            version, builtin, updated = hardware.versions()
            info = {
                "name": "WOrS Live",
                "kind": "bare-metal",
                "hostname": socket.gethostname(),
                "linux": platform.release(),
                "arch": platform.machine(),
                "version": version,
                "builtin": builtin,
                "updated": updated,
                "update": True,
                "storage": True,
                "network": True,
            }
            if hardware.fake:
                info["fake"] = True
            return self._json(200, info)
        if path == "/_host/storage":
            return self._call(hardware.storage_status)
        if path == "/_host/network":
            return self._call(hardware.network_status)
        if path == "/_host/network/wifi":
            rescan = "rescan=1" in query.split("&")
            return self._call(lambda: {"networks": hardware.wifi_networks(rescan)})
        if path == "/_host/fake":
            return self._json(200, hardware.state())

    def do_POST(self):
        action = self.path.split("?")[0]
        if action not in POST_ROUTES or APP_HOST.fullmatch(self.headers.get("Host") or ""):
            return self._json(404, {"error": "not found"})
        if not self._trusted():
            return self._json(403, {"error": "forbidden"})
        if action == "/_host/update":
            return self._update()
        if action == "/_host/rollback":
            return self._json(200, {"ok": True, "version": hardware.rollback()})
        if action == "/_host/storage/enable":
            def enable():
                b = self._body()
                part = hardware.enable_persistence(b.get("mode"), b.get("device"), b.get("confirm_token"))
                return {"ok": True, "device": part, "reboot": True}
            return self._call(enable, 202)
        if action == "/_host/network/connect":
            def connect():
                b = self._body()
                hardware.wifi_connect(b.get("ssid"), b.get("password"))
                return {"ok": True, **hardware.network_status()}
            return self._call(connect)
        if action == "/_host/network/disconnect":
            def disconnect():
                hardware.wifi_disconnect()
                return {"ok": True, **hardware.network_status()}
            return self._call(disconnect)
        if action == "/_host/network/forget":
            return self._call(lambda: {"ok": True, "forgotten": hardware.wifi_forget(clean_text(self._body().get("ssid"), "ssid", 32))})
        if action == "/_host/fake/reset":
            return self._call(lambda: hardware.reset(self._body()))
        action = action.rsplit("/", 1)[1]
        self._json(202, {"ok": True, "action": action})
        hardware.power(action)

    def _update(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(min(length, 4096)) or b"{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return self._json(400, {"error": 'send JSON: {"tag": "v1.2.3"}'})
        tag = body.get("tag")
        if not isinstance(tag, str) or not TAG_RE.fullmatch(tag):
            return self._json(400, {"error": "tag must look like v1.2.3"})
        if not update_lock.acquire(blocking=False):
            return self._json(409, {"error": "an update is already being installed"})
        try:
            version = hardware.install(tag)
        except Exception as e:  # report it to WOrS rather than crash the host
            return self._json(502, {"error": f"couldn't install {tag}: {e}"})
        finally:
            update_lock.release()
        return self._json(200, {"ok": True, "installed": tag, "version": version})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
