#!/usr/bin/env python3
"""
Unit tests for wors-host's storage and network logic, with lsblk, sfdisk,
nmcli and friends faked: nothing here touches a disk or a network.

  python3 -m unittest discover -s boot/host -p 'test_*.py'
"""

import importlib.util
import json
import os
import socket
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("wors_host", os.path.join(HERE, "wors-host.py"))
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)

GiB = 1024 ** 3


class FakeTools:
    """Stands in for host.run: answers by the program name and arguments."""

    def __init__(self):
        self.calls = []
        self.handlers = []

    def on(self, prefix, result):
        self.handlers.insert(0, (tuple(prefix), result))

    def __call__(self, args, timeout=60, input=None):
        self.calls.append((list(args), input))
        for prefix, result in self.handlers:
            if tuple(args[:len(prefix)]) == prefix:
                r = result(args, input) if callable(result) else result
                return r if isinstance(r, tuple) else (0, r, "")
        raise AssertionError(f"unexpected command: {args}")

    def ran(self, *prefix):
        return [a for a, _ in self.calls if tuple(a[:len(prefix)]) == prefix]


class HostTestCase(unittest.TestCase):
    def setUp(self):
        self.tools = FakeTools()
        self._saved = {k: getattr(host, k) for k in ("run", "read_mounts", "wait_for", "active_swaps")}
        host.run = self.tools
        host.wait_for = lambda path, seconds=10: None
        self.mounts = []
        host.read_mounts = lambda path="/proc/mounts": list(self.mounts)
        self.swaps = set()
        host.active_swaps = lambda path="/proc/swaps": set(self.swaps)

    def tearDown(self):
        for k, v in self._saved.items():
            setattr(host, k, v)


# ------------------------------------------------------------------ network

DEVICES_WIRED = "enp0s3:ethernet:connected:Wired connection 1\nwlp2s0:wifi:disconnected:\nlo:loopback:unmanaged:\n"
DEVICES_WIFI = "enp0s3:ethernet:unavailable:\nwlp2s0:wifi:connected:Home\\: Upstairs\nlo:loopback:unmanaged:\n"
DEVICES_NONE = "enp0s3:ethernet:unavailable:\nlo:loopback:unmanaged:\n"
WIFI_LIST = (
    " :Cafe:40:\n"
    "*:Home\\: Upstairs:72:WPA2\n"
    " :Home\\: Upstairs:30:WPA2\n"
    " ::55:WPA2\n"
    " :Neighbours:81:WPA1 WPA2\n"
    " :Office:20:WPA3\n"
)
SAVED = "Home\\: Upstairs:1111-aaaa:802-11-wireless\nOffice:2222-bbbb:802-11-wireless\nWired connection 1:3333-cccc:802-3-ethernet\n"


class NetworkTests(HostTestCase):
    def setUp(self):
        super().setUp()
        t = self.tools
        t.on(["nmcli", "-t", "-f", "CONNECTIVITY", "general"], "full\n")
        t.on(["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"], DEVICES_WIRED)
        t.on(["nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list"], WIFI_LIST)
        t.on(["nmcli", "-t", "-f", "NAME,UUID,TYPE", "connection", "show"], SAVED)

    def test_split_handles_escaped_colons_and_backslashes(self):
        self.assertEqual(host.nm_split(r"a\:b:c\\d:"), ["a:b", "c\\d", ""])

    def test_wifi_list_dedupes_hides_hidden_and_sorts(self):
        nets = host.wifi_networks()
        self.assertEqual([n["ssid"] for n in nets], ["Home: Upstairs", "Office", "Neighbours", "Cafe"])
        home = nets[0]
        self.assertEqual(home, {"ssid": "Home: Upstairs", "signal": 72, "security": "WPA2", "active": True, "saved": True, "secure": True})
        self.assertFalse(nets[3]["secure"])
        self.assertEqual(nets[3]["security"], "")

    def test_rescan_falls_back_to_the_last_scan(self):
        def wifi(args, _):
            return (1, "", "Error: Scanning not allowed immediately following previous scan.") if args[-1] == "yes" else WIFI_LIST
        self.tools.on(["nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list"], wifi)
        self.assertEqual(len(host.wifi_networks(rescan=True)), 4)
        self.assertEqual([a[-1] for a in self.tools.ran("nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY")], ["yes", "no"])

    def test_status_wired(self):
        s = host.network_status()
        self.assertEqual(s["state"], "wired")
        self.assertTrue(s["internet"])
        self.assertEqual(s["wired"], {"device": "enp0s3", "connection": "Wired connection 1"})
        self.assertEqual(s["wifi"], {"device": "wlp2s0", "connected": False, "ssid": None, "signal": None})

    def test_status_wifi(self):
        self.tools.on(["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"], DEVICES_WIFI)
        s = host.network_status()
        self.assertEqual(s["state"], "wifi")
        self.assertEqual(s["wifi"]["ssid"], "Home: Upstairs")
        self.assertEqual(s["wifi"]["signal"], 72)

    def test_status_offline_without_wifi_hardware(self):
        self.tools.on(["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"], DEVICES_NONE)
        self.tools.on(["nmcli", "-t", "-f", "CONNECTIVITY", "general"], "none\n")
        s = host.network_status()
        self.assertEqual((s["state"], s["internet"], s["wifi"]), ("offline", False, None))

    def test_networkmanager_not_running_is_503(self):
        self.tools.on(["nmcli"], (8, "", "Error: NetworkManager is not running."))
        with self.assertRaises(host.HostError) as e:
            host.network_status()
        self.assertEqual(e.exception.status, 503)

    def test_connect_with_password_passes_it_as_one_argument(self):
        self.tools.on(["nmcli", "--wait"], "Device 'wlp2s0' successfully activated.\n")
        self.tools.on(["nmcli", "connection", "delete"], "")
        host.wifi_connect("Neighbours", "p@ss word; rm -rf ~")
        self.assertEqual(self.tools.ran("nmcli", "--wait"),
                         [["nmcli", "--wait", "45", "device", "wifi", "connect", "Neighbours", "password", "p@ss word; rm -rf ~"]])
        self.assertEqual(self.tools.ran("nmcli", "connection", "delete"), [])

    def trial_tools(self, up_result):
        """nmcli for a saved network getting a new password: the trial copy's fate is up_result."""
        saved = {"value": SAVED}
        self.tools.on(["nmcli", "-t", "-f", "NAME,UUID,TYPE", "connection", "show"], lambda a, i: saved["value"])
        self.tools.on(["nmcli", "connection", "clone"], "")
        self.tools.on(["nmcli", "connection", "modify"], "")
        self.tools.on(["nmcli", "connection", "delete"], "")
        self.tools.on(["nmcli", "--wait"], up_result)
        return saved

    def test_new_password_replaces_the_saved_one_once_it_works(self):
        self.trial_tools("ok\n")
        host.wifi_connect("Office", "new-password")
        clone = self.tools.ran("nmcli", "connection", "clone")[0]
        trial = clone[-1]
        self.assertEqual(clone, ["nmcli", "connection", "clone", "uuid", "2222-bbbb", trial])
        self.assertEqual([a for a, _ in self.tools.calls if a[:2] == ["nmcli", "connection"] or a[:2] == ["nmcli", "--wait"]], [
            clone,
            ["nmcli", "connection", "modify", "id", trial, "wifi-sec.psk", "new-password"],
            ["nmcli", "--wait", "45", "connection", "up", "id", trial],
            ["nmcli", "connection", "modify", "id", trial, "connection.id", "Office"],
            ["nmcli", "connection", "delete", "uuid", "2222-bbbb"],
        ])

    def test_a_failed_promotion_keeps_the_old_profile(self):
        self.trial_tools("ok\n")
        self.tools.on(["nmcli", "connection", "modify"], lambda a, i: (1, "", "Error: failed to modify") if "connection.id" in a else "")
        with self.assertRaises(host.HostError):
            host.wifi_connect("Office", "new-password")
        self.assertEqual(self.tools.ran("nmcli", "connection", "delete"), [])

    def test_saved_network_without_password_reconnects(self):
        self.tools.on(["nmcli", "--wait"], "ok\n")
        host.wifi_connect("Office")
        self.assertEqual(self.tools.ran("nmcli", "--wait"), [["nmcli", "--wait", "45", "connection", "up", "id", "Office"]])

    def test_a_typo_keeps_the_saved_profile_exactly_as_it_was(self):
        self.trial_tools((4, "", "Error: Connection activation failed: (7) Secrets were required, but not provided."))
        with self.assertRaises(host.HostError) as e:
            host.wifi_connect("Office", "wrong")
        self.assertEqual((e.exception.status, e.exception.args[0]), (401, "wrong password"))
        trial = self.tools.ran("nmcli", "connection", "clone")[0][-1]
        # Only the trial copy is deleted; the saved profile is never modified or deleted.
        self.assertEqual(self.tools.ran("nmcli", "connection", "delete"), [["nmcli", "connection", "delete", "id", trial]])
        self.assertTrue(all(a[4] == trial for a in self.tools.ran("nmcli", "connection", "modify")))
        self.assertFalse([a for a, _ in self.tools.calls if "2222-bbbb" in a and a[2] != "clone"])

    def test_wrong_password_for_a_new_network_is_401_and_not_kept(self):
        self.tools.on(["nmcli", "--wait"], (4, "", "Error: Connection activation failed: (7) Secrets were required, but not provided."))
        saved = {"value": SAVED}
        self.tools.on(["nmcli", "-t", "-f", "NAME,UUID,TYPE", "connection", "show"], lambda a, i: saved["value"])

        def made(args, _):  # nmcli saves the profile even though it failed
            saved["value"] = SAVED + "Neighbours:4444-dddd:802-11-wireless\n"
            return (4, "", "Error: Connection activation failed: (7) Secrets were required, but not provided.")
        self.tools.on(["nmcli", "--wait"], made)
        self.tools.on(["nmcli", "connection", "delete"], "")
        with self.assertRaises(host.HostError) as e:
            host.wifi_connect("Neighbours", "wrong")
        self.assertEqual((e.exception.status, e.exception.args[0]), (401, "wrong password"))
        self.assertEqual(self.tools.ran("nmcli", "connection", "delete"), [["nmcli", "connection", "delete", "uuid", "4444-dddd"]])

    def test_secured_network_without_password_is_401(self):
        self.tools.on(["nmcli", "--wait"], (4, "", "Error: Connection activation failed: (7) Secrets were required, but not provided."))
        self.tools.on(["nmcli", "connection", "delete"], "")
        with self.assertRaises(host.HostError) as e:
            host.wifi_connect("Neighbours")
        self.assertEqual((e.exception.status, e.exception.args[0]), (401, "this network needs a password"))

    def test_network_out_of_range_is_404(self):
        self.tools.on(["nmcli", "--wait"], (10, "", "Error: No network with SSID 'Gone' found."))
        with self.assertRaises(host.HostError) as e:
            host.wifi_connect("Gone", "password1")
        self.assertEqual(e.exception.status, 404)

    def test_bad_input_is_400(self):
        for ssid, password in [("", None), ("x" * 33, None), ("ok", "line\nbreak"), (None, None), ("ok", "p" * 65)]:
            with self.assertRaises(host.HostError) as e:
                host.wifi_connect(ssid, password)
            self.assertEqual(e.exception.status, 400)
        self.assertEqual(self.tools.ran("nmcli", "--wait"), [])

    def test_forget(self):
        self.tools.on(["nmcli", "connection", "delete"], "")
        self.assertEqual(host.wifi_forget("Home: Upstairs"), 1)
        self.assertEqual(self.tools.ran("nmcli", "connection", "delete"), [["nmcli", "connection", "delete", "uuid", "1111-aaaa"]])
        with self.assertRaises(host.HostError) as e:
            host.wifi_forget("Cafe")
        self.assertEqual(e.exception.status, 404)

    def test_disconnect(self):
        self.tools.on(["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"], DEVICES_WIFI)
        self.tools.on(["nmcli", "device", "disconnect"], "")
        host.wifi_disconnect()
        self.assertEqual(self.tools.ran("nmcli", "device", "disconnect"), [["nmcli", "device", "disconnect", "wlp2s0"]])


# ------------------------------------------------------------------ storage

def lsblk(*devices):
    return json.dumps({"blockdevices": list(devices)})


def disk(name, size, children=(), rm=False, ro=False, model="Disk"):
    return {"name": name, "path": f"/dev/{name}", "pkname": None, "type": "disk", "size": size, "rm": rm, "ro": ro,
            "model": model, "tran": "usb" if rm else "sata", "label": None, "fstype": None, "mountpoint": None,
            "log-sec": 512, "children": list(children)}


def part(name, parent, size, label=None, fstype=None, mountpoint=None):
    return {"name": name, "path": f"/dev/{name}", "pkname": parent, "type": "part", "size": size, "rm": False, "ro": False,
            "model": None, "tran": None, "label": label, "fstype": fstype, "mountpoint": mountpoint, "log-sec": 512}


# A 4 GiB USB stick with a 1 GiB WOrS ISO written to it with dd: the ISO's
# partition starts at 0 and the EFI partition sits inside it.
ISO_SECTORS = GiB // 512
STICK = disk("sdb", 4 * GiB, [part("sdb1", "sdb", GiB, fstype="iso9660", mountpoint="/run/live/medium"),
                               part("sdb2", "sdb", 10016 * 512, fstype="vfat")], rm=True, model="Stick")
STICK_TABLE = {"partitiontable": {"label": "dos", "device": "/dev/sdb", "unit": "sectors", "sectorsize": 512, "partitions": [
    {"node": "/dev/sdb1", "start": 0, "size": ISO_SECTORS, "type": "0", "bootable": True},
    {"node": "/dev/sdb2", "start": 4476, "size": 10016, "type": "ef"}]}}
INTERNAL = {**disk("sda", 128 * GiB, [part("sda1", "sda", 128 * GiB - 2 ** 20, fstype="ntfs")], model="Internal SSD"), "serial": "S3Z9NB0K123456"}
BUSY = disk("sdc", 16 * GiB, [part("sdc1", "sdc", 16 * GiB, fstype="ext4", mountpoint="/mnt/x")])
CDROM = {**disk("sr0", GiB, ro=True), "type": "rom"}


class StorageTests(HostTestCase):
    def setUp(self):
        super().setUp()
        self.mounts = [("/dev/sdb1", "/run/live/medium"), ("overlay", "/")]
        self.devices = [STICK, INTERNAL, BUSY, CDROM]
        self.tools.on(["lsblk"], lambda a, i: lsblk(*self.devices))
        self.table = json.loads(json.dumps(STICK_TABLE))
        self.tools.on(["sfdisk", "--json"], (1, "", "does not contain a recognized partition table"))
        self.tools.on(["sfdisk", "--json", "/dev/sdb"], lambda a, i: json.dumps(self.table))

    def test_live_usb_offers_its_free_space_and_other_idle_disks(self):
        s = host.storage_status()
        self.assertTrue(s["live"])
        self.assertFalse(s["persistent"])
        self.assertEqual(s["medium"]["device"], "/dev/sdb")
        self.assertEqual([(o["device"], o["mode"], o["erases"]) for o in s["options"]],
                         [("/dev/sdb", "free-space", False), ("/dev/sda", "erase-disk", True)])
        self.assertEqual(s["options"][0]["free"], 3 * GiB)

    def test_a_cd_offers_no_free_space(self):
        self.mounts = [("/dev/sr0", "/run/live/medium")]
        self.devices = [CDROM, INTERNAL]
        s = host.storage_status()
        self.assertEqual([o["mode"] for o in s["options"]], ["erase-disk"])

    def test_a_full_stick_offers_no_free_space(self):
        self.devices = [{**STICK, "size": GiB + 100 * 2 ** 20}, CDROM]
        self.assertEqual(host.storage_status()["options"], [])

    def test_persistent(self):
        self.mounts.append(("/dev/sdb3", "/run/live/persistence/sdb3"))
        s = host.storage_status()
        self.assertTrue(s["persistent"])
        self.assertEqual(s["persistence"]["device"], "/dev/sdb3")
        self.assertEqual(s["options"], [])

    def test_pending_until_reboot(self):
        stick = json.loads(json.dumps(STICK))
        stick["children"].append(part("sdb3", "sdb", 3 * GiB, label="persistence", fstype="ext4"))
        self.devices = [stick, INTERNAL]
        s = host.storage_status()
        self.assertEqual(s["pending"], {"device": "/dev/sdb3", "reboot": True})
        with self.assertRaises(host.HostError) as e:
            host.enable_persistence("free-space", "/dev/sdb", "anything")
        self.assertEqual(e.exception.status, 409)

    def token(self, mode, device):
        return next(o["confirm_token"] for o in host.storage_status()["options"] if o["mode"] == mode and o["device"] == device)

    def fake_format(self):
        written = {}
        self.tools.on(["mkfs.ext4"], "")
        self.tools.on(["mount"], "")

        def umount(args, _):
            conf = os.path.join(args[1], "persistence.conf")
            with open(conf) as f:
                written["conf"] = f.read()
            os.remove(conf)
            return ""
        self.tools.on(["umount"], umount)
        self.tools.on(["sync"], "")
        self.tools.on(["e2label"], "")
        return written

    def test_enable_in_free_space_appends_one_partition(self):
        written = self.fake_format()

        def append(args, script):
            self.table["partitiontable"]["partitions"].append({"node": "/dev/sdb3", "start": ISO_SECTORS, "size": 3 * ISO_SECTORS, "type": "83"})
            return ""
        self.tools.on(["sfdisk", "--append"], append)
        self.tools.on(["partx"], "")
        self.assertEqual(host.enable_persistence("free-space", "/dev/sdb", self.token("free-space", "/dev/sdb")), "/dev/sdb3")
        appends = [c for c in self.tools.calls if c[0][:2] == ["sfdisk", "--append"]]
        self.assertEqual(len(appends), 1)
        args, script = appends[0]
        self.assertEqual(script, f"start={ISO_SECTORS}, type=L\n")
        for opt in ("--no-reread", "--no-tell-kernel", "--force"):
            self.assertIn(opt, args)
        self.assertEqual(args[-1], "/dev/sdb")
        self.assertEqual(args[args.index("--wipe") + 1], "never")
        self.assertEqual(self.tools.ran("partx"), [["partx", "--add", "--nr", "3", "/dev/sdb"]])
        self.assertEqual(self.tools.ran("mkfs.ext4"), [["mkfs.ext4", "-F", "-q", "/dev/sdb3"]])
        # Labelled last, after persistence.conf is safely written.
        order = [a[0] for a, _ in self.tools.calls if a[0] in ("mkfs.ext4", "mount", "umount", "e2label")]
        self.assertEqual(order, ["mkfs.ext4", "mount", "umount", "e2label"])
        self.assertEqual(self.tools.ran("e2label"), [["e2label", "/dev/sdb3", "persistence"]])
        self.assertEqual(self.tools.ran("wipefs"), [])
        self.assertIn("/home union", written["conf"])
        self.assertIn("/etc/NetworkManager/system-connections union", written["conf"])

    def test_enable_on_another_disk_erases_only_that_disk(self):
        self.fake_format()
        tables = {}

        def label(args, script):
            tables["/dev/sda"] = {"partitiontable": {"label": "dos", "sectorsize": 512, "partitions": [{"node": "/dev/sda1", "start": 2048, "size": 100, "type": "83"}]}}
            return ""
        self.tools.on(["wipefs"], "")
        self.tools.on(["sfdisk", "--wipe", "always"], label)
        self.tools.on(["partx"], "")
        self.tools.on(["sfdisk", "--json", "/dev/sda"], lambda a, i: json.dumps(tables["/dev/sda"]))
        self.assertEqual(host.enable_persistence("erase-disk", "/dev/sda", self.token("erase-disk", "/dev/sda")), "/dev/sda1")
        self.assertEqual(self.tools.ran("wipefs"), [["wipefs", "--all", "/dev/sda"]])
        self.assertEqual(self.tools.ran("mkfs.ext4")[0][-1], "/dev/sda1")

    def test_enable_refuses_what_it_did_not_offer(self):
        stick, internal = self.token("free-space", "/dev/sdb"), self.token("erase-disk", "/dev/sda")
        cases = [
            (("free-space", "/dev/sdb", None), 400),
            (("free-space", "/dev/sdb", ""), 400),
            (("format", "/dev/sdb", stick), 400),
            (("free-space", "/dev/sdb", internal), 409),     # agreed to something else
            (("erase-disk", "/dev/sdb", stick), 404),        # never erase the stick WOrS runs from
            (("erase-disk", "/dev/sdc", internal), 404),     # something on it is mounted
            (("erase-disk", "/dev/sr0", internal), 404),
            (("free-space", "/dev/sda", internal), 404),
        ]
        self.tools.calls.clear()
        for args, status in cases:
            with self.assertRaises(host.HostError, msg=args) as e:
                host.enable_persistence(*args)
            self.assertEqual(e.exception.status, status, args)
        for tool in ("mkfs.ext4", "wipefs", "partx"):
            self.assertEqual(self.tools.ran(tool), [])
        self.assertEqual([c for c in self.tools.calls if c[0][:2] != ["sfdisk", "--json"] and c[0][0] != "lsblk"], [])

    # Volumes built on a disk sit below its partitions in lsblk's tree, and
    # they're what carries the mountpoint. Any of them in use: hands off.
    def offered(self, *devices):
        self.devices = [STICK, *devices]
        return [o["device"] for o in host.storage_status()["options"] if o["mode"] == "erase-disk"]

    def test_luks_volume_mounted_is_not_offered(self):
        crypt = {**part("luks-1234", None, 64 * GiB, fstype="ext4", mountpoint="/home"), "type": "crypt", "path": "/dev/mapper/luks-1234"}
        luks = {**part("sda2", "sda", 64 * GiB, fstype="crypto_LUKS"), "children": [crypt]}
        laptop = disk("sda", 128 * GiB, [part("sda1", "sda", 2 ** 30, fstype="vfat"), luks])
        self.assertEqual(self.offered(laptop), [])

    def test_lvm_root_mounted_is_not_offered(self):
        root = {**part("vg-root", None, 100 * GiB, fstype="ext4"), "type": "lvm", "path": "/dev/mapper/vg-root",
                "mountpoint": None, "mountpoints": ["/"]}
        pv = {**part("nvme0n1p2", "nvme0n1", 100 * GiB, fstype="LVM2_member"), "children": [root]}
        self.assertEqual(self.offered(disk("nvme0n1", 128 * GiB, [pv])), [])

    def test_raid_spanning_two_disks_keeps_both(self):
        md = {**part("md127", None, 500 * GiB, fstype="ext4", mountpoint="/srv"), "type": "raid1", "path": "/dev/md127"}
        a = disk("sdc", 500 * GiB, [{**part("sdc1", "sdc", 500 * GiB, fstype="linux_raid_member"), "children": [md]}])
        b = disk("sdd", 500 * GiB, [{**part("sdd1", "sdd", 500 * GiB, fstype="linux_raid_member"), "children": [json.loads(json.dumps(md))]}])
        self.assertEqual(self.offered(a, b, INTERNAL), ["/dev/sda"])

    def test_active_swap_is_not_offered(self):
        swap = disk("sde", 8 * GiB, [part("sde1", "sde", 8 * GiB, fstype="swap")])
        self.swaps = {"/dev/sde1"}
        self.assertEqual(self.offered(swap), [])
        self.swaps = set()
        self.assertEqual(self.offered({**swap, "children": [part("sde1", "sde", 8 * GiB, fstype="swap", mountpoint="[SWAP]")]}), [])

    def test_an_unmounted_volume_on_top_still_counts(self):
        idle = {**part("vg-data", None, 10 * GiB, fstype="ext4"), "type": "lvm", "path": "/dev/mapper/vg-data"}
        self.assertEqual(self.offered(disk("sdf", 16 * GiB, [{**part("sdf1", "sdf", 16 * GiB), "children": [idle]}])), [])

    def test_erasing_a_busy_disk_is_refused(self):
        root = {**part("vg-root", None, 100 * GiB, fstype="ext4", mountpoint="/"), "type": "lvm", "path": "/dev/mapper/vg-root"}
        self.devices = [STICK, disk("sda", 128 * GiB, [{**part("sda1", "sda", 100 * GiB), "children": [root]}])]
        with self.assertRaises(host.HostError) as e:
            host.enable_persistence("erase-disk", "/dev/sda", "anything")
        self.assertEqual(e.exception.status, 404)
        self.assertEqual(self.tools.ran("wipefs"), [])

    def test_a_swapped_disk_is_not_erased(self):
        token = self.token("erase-disk", "/dev/sda")
        # Someone pulls that disk out and plugs in another, which becomes /dev/sda too.
        self.devices = [STICK, {**INTERNAL, "model": "Someone else's backup drive", "serial": "XYZ987"}, BUSY, CDROM]
        self.fake_format()
        self.tools.on(["wipefs"], "")
        self.tools.on(["sfdisk", "--wipe", "always"], "")
        with self.assertRaises(host.HostError) as e:
            host.enable_persistence("erase-disk", "/dev/sda", token)
        self.assertEqual(e.exception.status, 409)
        self.assertEqual(self.tools.ran("wipefs") + self.tools.ran("mkfs.ext4"), [])

    def test_a_disk_without_wwn_or_serial_is_never_erased(self):
        anonymous = {**INTERNAL, "serial": None, "wwn": None}
        self.assertEqual(self.offered(anonymous), [])
        self.assertEqual(self.offered({**anonymous, "serial": "  "}), [])
        self.assertEqual(self.offered({**anonymous, "wwn": "0x5002538e40a1b2c3"}), ["/dev/sda"])
        # The stick WOrS runs from has neither here, and its free space is still offered.
        self.devices = [STICK, anonymous]
        self.assertEqual([o["mode"] for o in host.storage_status()["options"]], ["free-space"])

    def test_a_failed_unmount_stops_before_the_label(self):
        self.fake_format()
        self.tools.on(["umount"], (32, "", "umount: target is busy"))
        with self.assertRaises(host.HostError):
            host.make_persistence("/dev/sdb3")
        self.assertEqual(self.tools.ran("e2label"), [])

    def test_a_failed_sync_stops_before_the_label(self):
        written = self.fake_format()
        self.tools.on(["sync"], (1, "", "sync: I/O error"))
        with self.assertRaises(host.HostError):
            host.make_persistence("/dev/sdb3")
        self.assertEqual(self.tools.ran("e2label"), [])
        self.assertIn("/home union", written["conf"])

    def test_tokens_follow_the_wwn_when_there_is_one(self):
        a = {**INTERNAL, "wwn": "0x5002538e40a1b2c3", "serial": "S1"}
        self.assertEqual(host.confirm_token("erase-disk", a), host.confirm_token("erase-disk", {**a, "serial": "S2"}))
        self.assertNotEqual(host.confirm_token("erase-disk", a), host.confirm_token("erase-disk", {**a, "wwn": "0x5002538e40ffffff"}))
        self.assertNotEqual(host.confirm_token("erase-disk", a), host.confirm_token("free-space", a))

    def test_a_failed_setup_leaves_no_label_and_can_be_retried(self):
        self.fake_format()
        self.tools.on(["mount"], (32, "", "mount: wrong fs type"))

        def append(args, script):
            self.table["partitiontable"]["partitions"].append({"node": "/dev/sdb3", "start": ISO_SECTORS, "size": 3 * ISO_SECTORS, "type": "83"})
            return ""

        def delete(args, script):
            self.table["partitiontable"]["partitions"].pop()
            return ""
        self.tools.on(["sfdisk", "--append"], append)
        self.tools.on(["sfdisk", "--delete"], delete)
        self.tools.on(["partx"], "")
        with self.assertRaises(host.HostError) as e:
            host.enable_persistence("free-space", "/dev/sdb", self.token("free-space", "/dev/sdb"))
        self.assertEqual(e.exception.status, 500)
        self.assertEqual(self.tools.ran("e2label"), [])
        self.assertEqual(self.tools.ran("partx", "--delete"), [["partx", "--delete", "--nr", "3", "/dev/sdb"]])
        self.assertIn(["sfdisk", "--delete", "--force", "--no-reread", "--no-tell-kernel", "/dev/sdb", "3"], self.tools.ran("sfdisk", "--delete"))
        s = host.storage_status()
        self.assertIsNone(s["pending"])
        self.assertEqual([o["mode"] for o in s["options"]][:1], ["free-space"])
        self.assertEqual(s["options"][0]["free"], 3 * GiB)

    def test_already_persistent_is_409(self):
        self.mounts.append(("/dev/sdb3", "/run/live/persistence/sdb3"))
        with self.assertRaises(host.HostError) as e:
            host.enable_persistence("free-space", "/dev/sdb", "anything")
        self.assertEqual(e.exception.status, 409)


# --------------------------------------------------------------------- HTTP

class HttpTests(HostTestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), host.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        super().setUp()
        self.tools.on(["nmcli", "-t", "-f", "CONNECTIVITY", "general"], "full\n")
        self.tools.on(["nmcli", "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"], DEVICES_WIRED)
        self.tools.on(["nmcli", "-t", "-f", "NAME,UUID,TYPE", "connection", "show"], SAVED)

    def call(self, method, path, body=None, headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(r) as res:
                return res.status, json.loads(res.read() or b"null")
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read() or b"null")

    H = {"X-WOrS-Host": "1"}

    def test_header_guard(self):
        self.assertEqual(self.call("GET", "/_host/info")[0], 404)
        self.assertEqual(self.call("GET", "/_host/network")[0], 403)
        self.assertEqual(self.call("GET", "/_host/storage")[0], 403)
        self.assertEqual(self.call("POST", "/_host/network/connect", {"ssid": "x"})[0], 403)
        self.assertEqual(self.call("POST", "/_host/storage/enable", {}, {**self.H, "Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.tools.calls, [])

    def test_info_advertises_storage_and_network(self):
        status, info = self.call("GET", "/_host/info", headers=self.H)
        self.assertEqual(status, 200)
        self.assertEqual((info["kind"], info["storage"], info["network"]), ("bare-metal", True, True))

    def test_network_status(self):
        status, body = self.call("GET", "/_host/network", headers=self.H)
        self.assertEqual((status, body["state"]), (200, "wired"))

    def test_errors_keep_their_status(self):
        self.assertEqual(self.call("POST", "/_host/network/connect", b"not json", self.H), (400, {"error": "send a JSON object"}))
        self.assertEqual(self.call("POST", "/_host/network/forget", {"ssid": "Cafe"}, self.H)[0], 404)
        self.tools.on(["nmcli"], (8, "", "Error: NetworkManager is not running."))
        self.assertEqual(self.call("GET", "/_host/network/wifi", headers=self.H), (503, {"error": "NetworkManager is not running."}))
        self.assertEqual(self.call("GET", "/_host/nope", headers=self.H)[0], 404)

    def raw(self, method, path, host_header, headers=""):
        """One request with exactly this Host (None: no Host at all). Returns (status, body)."""
        port = self.server.server_address[1]
        head = f"{method} {path} HTTP/1.1\r\n" + (f"Host: {host_header}\r\n" if host_header is not None else "") + headers
        with socket.create_connection(("127.0.0.1", port)) as s:
            s.sendall((head + "Content-Length: 0\r\nConnection: close\r\n\r\n").encode())
            data = b""
            while chunk := s.recv(65536):
                data += chunk
        status = int(data.split(b" ", 2)[1])
        return status, data.split(b"\r\n\r\n", 1)[1]

    def test_rebinding_hosts_get_421(self):
        """DNS rebinding: evil.com re-pointed at 127.0.0.1 must never be same-origin with WOrS."""
        port = self.server.server_address[1]
        rebound = ["evil.com", f"evil.com:{port}", "127.0.0.1.nip.io", f"127.0.0.1.nip.io:{port}",
                   "localhost.evil.com", f"localhost.evil.com:{port}", "localhost:1", f"localhost:{port}0",
                   "127.0.0.1:80", "[::1]:1", f"localhost.:{port}", f"localhost:{port}.evil.com",
                   f"user@localhost:{port}", "::1", f"0.0.0.0:{port}", f"127.0.0.2:{port}", f"notepad.app.localhost:{port}0", "", None]
        T = "X-WOrS-Host: 1\r\n"
        for host_header in rebound:
            for method, path, headers in [("GET", "/", ""), ("HEAD", "/", ""), ("GET", "/.wors/isolation", ""),
                                          ("GET", "/_host/info", T), ("GET", "/_host/network", T),
                                          ("POST", "/_host/poweroff", T), ("OPTIONS", "/_host/info", ""), ("PUT", "/x", "")]:
                with self.subTest(host=host_header, method=method, path=path):
                    status, body = self.raw(method, path, host_header, headers)
                    self.assertEqual(status, 421)
                    if method != "HEAD":
                        self.assertIn("this host answers only to localhost, 127.0.0.1 and [::1]", json.loads(body)["error"])
        self.assertEqual(self.tools.calls, [])

    def test_own_hosts_are_served(self):
        port = self.server.server_address[1]
        for name in ("localhost", "127.0.0.1", "[::1]"):
            for host_header in (name, f"{name}:{port}"):
                with self.subTest(host=host_header):
                    self.assertEqual(self.raw("GET", "/.wors/isolation", host_header)[0], 200)
                    self.assertEqual(self.raw("GET", "/_host/info", host_header, "X-WOrS-Host: 1\r\n")[0], 200)
        # App hosts too (wors-host.py's app hosts carry its configured port).
        self.assertEqual(self.raw("GET", "/_host/info", f"notepad.app.localhost:{host.PORT}", "X-WOrS-Host: 1\r\n")[0], 404)


if __name__ == "__main__":
    unittest.main()
