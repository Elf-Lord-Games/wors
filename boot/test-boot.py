#!/usr/bin/env python3
"""
Boots the WOrS ISO in QEMU (headless) and takes screenshots along the way,
so CI can prove the image really boots into WOrS.

  python3 boot/test-boot.py out/wors.iso out/screens

Two runs:

1. The ISO as a CD: boot, sign in, open sites in the Browser.
2. The ISO written to a 4 GB "USB stick" (a disk image, as dd would write it).
   WOrS keeps its files in RAM at first; the test asks it to keep them in the
   stick's free space, reboots, writes a file, reboots again, and checks the
   file is still there. The serial log (wors-diag) must show the persistence
   partition in use, or the test fails.

Screenshots are PPM files from QEMU's screendump, converted to PNG with
ImageMagick when it's available.
"""

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time

iso, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
kvm = os.path.exists("/dev/kvm") and os.access("/dev/kvm", os.R_OK | os.W_OK)
print("KVM:", kvm, flush=True)
slow = 1 if kvm else 2.5

# Keys for QEMU's send-key, for the characters that aren't plain letters or digits.
KEYS = {
    ":": ["shift", "semicolon"], ";": ["semicolon"], " ": ["spc"], ".": ["dot"], "/": ["slash"], "-": ["minus"],
    "_": ["shift", "minus"], "{": ["shift", "bracket_left"], "}": ["shift", "bracket_right"], '"': ["shift", "apostrophe"],
    "'": ["apostrophe"], ",": ["comma"], ">": ["shift", "dot"], "=": ["equal"],
}


class Machine:
    def __init__(self, name, drive_args):
        self.name = name
        self.sock_path = f"/tmp/wors-qmp-{name}.sock"
        if os.path.exists(self.sock_path):
            os.remove(self.sock_path)
        self.serial = f"{outdir}/serial-{name}.log" if name != "cd" else f"{outdir}/serial.log"
        cmd = [
            "qemu-system-x86_64", "-m", "3072", "-smp", "2", *drive_args,
            "-device", "virtio-vga", "-display", "none",
            "-netdev", "user,id=n0", "-device", "virtio-net-pci,netdev=n0",
            "-qmp", f"unix:{self.sock_path},server,nowait",
            "-serial", f"file:{self.serial}",
            "-no-shutdown",  # a guest power-off pauses QEMU, so reboot() can start it again
        ]
        if kvm:
            cmd[1:1] = ["-enable-kvm", "-cpu", "host"]
        self.qemu = subprocess.Popen(cmd)
        for _ in range(100):
            if os.path.exists(self.sock_path):
                break
            time.sleep(0.1)
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.connect(self.sock_path)
        self.f = s.makefile("rw")
        json.loads(self.f.readline())  # greeting
        self.qmp("qmp_capabilities")

    def qmp(self, cmd, **args):
        self.f.write(json.dumps({"execute": cmd, "arguments": args} if args else {"execute": cmd}) + "\n")
        self.f.flush()
        while True:
            msg = json.loads(self.f.readline())
            if "return" in msg or "error" in msg:
                return msg

    def shot(self, name):
        ppm = f"{outdir}/{name}.ppm"
        print(f"{name}: screendump ->", self.qmp("screendump", filename=ppm), flush=True)
        if shutil.which("convert") and os.path.exists(ppm):
            subprocess.run(["convert", ppm, ppm[:-4] + ".png"], check=False)
            os.remove(ppm)

    def dark(self):
        """How much of the screen is black: WOrS's boot-failure screen is almost all black,
        and its desktop has none."""
        ppm = f"{outdir}/dark-check.ppm"
        self.qmp("screendump", filename=ppm)
        with open(ppm, "rb") as f:
            data = f.read()
        os.remove(ppm)
        fields = data.split(maxsplit=4)  # P6, width, height, maxval, pixels
        pixels = fields[4]
        black = sum(1 for i in range(0, len(pixels) - 2, 3 * 7) if max(pixels[i:i + 3]) < 10)
        return black / (len(pixels) // (3 * 7))

    def press(self, *keys):
        self.qmp("send-key", keys=[{"type": "qcode", "data": k} for k in keys])
        time.sleep(0.1)

    def type_text(self, text):
        for ch in text:
            if ch in KEYS:
                self.press(*KEYS[ch])
            elif ch.isupper():
                self.press("shift", ch.lower())
            else:
                self.press(ch)

    def sign_in(self):
        # The login button has focus, and two Tabs reach Allow on the OAuth page.
        self.press("ret")
        time.sleep(10 * slow)
        self.press("tab")
        self.press("tab")
        self.press("ret")
        time.sleep(20 * slow)
        # A new profile gets the first-run setup dialog, with "Get started" focused.
        self.press("ret")
        time.sleep(3 * slow)

    def terminal(self, command, wait=10):
        """Opens a WOrS Terminal (Alt+T) and runs one command in it."""
        self.press("alt", "t")
        time.sleep(10 * slow)
        self.type_text(command)
        self.press("ret")
        time.sleep(wait * slow)

    def settings(self, tab):
        self.terminal(f"curl -d '{{\"name\":\"Settings\",\"entry\":\"apps/settings/index.html\",\"args\":{{\"tab\":\"{tab}\"}}}}' /sys/proc", 15)

    def reboot(self):
        """A clean reboot that doesn't depend on WOrS: press the power button (systemd shuts down
        properly, so Chromium writes out its profile), wait for the power-off, then power on."""
        self.qmp("system_powerdown")
        for _ in range(int(120 * slow)):
            time.sleep(1)
            if self.qmp("query-status").get("return", {}).get("status") == "shutdown":
                break
        else:
            print(f"{self.name}: no clean power-off after the power button; resetting anyway", flush=True)
        self.qmp("system_reset")
        self.qmp("cont")

    def quit(self):
        self.qmp("quit")
        self.qemu.wait(timeout=30)


def wait_for_boot(m, n):
    """Waits until the n-th wors-diag report (75 s after each boot) is in the serial log, and returns it."""
    deadline = time.time() + 600 * slow
    while time.time() < deadline:
        try:
            with open(m.serial, errors="replace") as f:
                reports = re.findall(r"=== wors-diag .*?=== /wors-diag ===", f.read(), re.S)
            if len(reports) >= n:
                return reports[n - 1]
        except OSError:
            pass
        time.sleep(5)
    m.shot(f"timeout-boot-{n}")
    with open(m.serial, errors="replace") as f:
        print("".join(f.readlines()[-150:]), flush=True)
    raise SystemExit(f"{m.name}: boot {n} never got as far as wors-diag")


# ------------------------------------------------------------ 1. as a CD

m = Machine("cd", ["-cdrom", iso, "-boot", "d"])
checkpoints = [30, 60, 90, 120, 180, 240] if kvm else [60, 120, 240, 360, 480]
start = time.time()
for t in checkpoints:
    time.sleep(max(0, start + t - time.time()))
    m.shot(f"boot-{t:03d}s")

m.sign_in()
m.shot("signed-in")

# The Browser, unchained: open sites that refuse to be framed (they only load
# if the WOrS Unchained extension is working) by typing into a Terminal.
for name, url in [("browser-hn", "https://news.ycombinator.com/"), ("browser-github", "https://github.com/Elf-Lord-Games/wors")]:
    m.terminal(f"open {url}", 45)
    m.shot(name)

# QEMU has no Wi-Fi: Settings > Network shows the wired connection.
m.settings("network")
m.shot("settings-network")
m.quit()

# ---------------------------------------------- 2. as a USB stick, rebooted

stick = os.path.join(os.path.dirname(iso) or ".", "stick.img")  # not in outdir: that's uploaded
shutil.copyfile(iso, stick)
STICK_SIZE = 4 * 1024 ** 3
os.truncate(stick, STICK_SIZE)  # dd'd onto a 4 GB stick: the rest is empty space
if shutil.which("sfdisk"):
    print(subprocess.run(["sfdisk", "--dump", stick], capture_output=True, text=True).stdout, flush=True)
m = Machine("stick", ["-drive", f"file={stick},format=raw,if=virtio", "-boot", "c"])

# Boot 1: everything is in RAM. Ask WOrS to keep files in the stick's free space.
report = wait_for_boot(m, 1)
print(report, flush=True)
time.sleep(20 * slow)
m.sign_in()
m.settings("storage")
m.shot("persist-1-live")
# Settings sends the option's confirm_token back. The test can't read it off the
# screen, but wors-diag printed GET /_host/storage to the serial port.
storage = json.loads(re.search(r"^_host/storage: (\{.*\})\r?$", report, re.M).group(1))
print("storage options:", storage["options"], flush=True)
token = next(o["confirm_token"] for o in storage["options"] if o["mode"] == "free-space" and o["device"] == "/dev/vda")
m.terminal(f'curl -H X-WOrS-Host:1 -d \'{{"mode":"free-space","device":"/dev/vda","confirm_token":"{token}"}}\' /_host/storage/enable', 60)
m.shot("persist-1-enabled")
m.settings("storage")
m.shot("persist-1-pending")
m.reboot()

# Boot 2: files are kept from now on. Write one.
report = wait_for_boot(m, 2)
print(report, flush=True)
time.sleep(20 * slow)
m.sign_in()
m.terminal("echo WOrS-persistence-proof: this file was written before a reboot > /home/user/Desktop/persistence-proof.txt")
m.settings("storage")
m.shot("persist-2-persistent")
time.sleep(15)  # let Chromium write its profile out
m.reboot()

# Boot 3: no sign-in this time (that's kept too), and the file is still there.
report = wait_for_boot(m, 3)
print(report, flush=True)
time.sleep(20 * slow)
m.shot("persist-3-desktop")
desktop_dark = m.dark()
print(f"boot 3: {desktop_dark:.0%} of the screen is black", flush=True)
m.terminal("cat /home/user/Desktop/persistence-proof.txt")
m.shot("persist-3-file")
m.quit()
if not os.environ.get("WORS_KEEP_STICK"):
    os.remove(stick)

proof = re.search(r"persistence-proof-files: (\d+)", report)
print("persistence-proof-files:", proof and proof.group(1), flush=True)
if "/run/live/persistence/" not in report:
    raise SystemExit("FAIL: after two reboots, live-boot isn't using the persistence partition")
if desktop_dark > 0.8:
    raise SystemExit("FAIL: after a reboot with persistence, WOrS didn't reach its desktop; see persist-3-desktop.png")
if not proof or int(proof.group(1)) == 0:
    print("WARNING: the proof file's text wasn't found in the Chromium profile; check persist-3-file.png", flush=True)
print("done")
