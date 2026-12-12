#!/usr/bin/env python3
"""
Boots the WOrS ISO in QEMU (headless) and takes screenshots along the way,
so CI can prove the image really boots into WOrS.

  python3 boot/test-boot.py out/wors.iso out/screens

Screenshots are PPM files from QEMU's screendump, converted to PNG with
ImageMagick when it's available.
"""

import json
import os
import shutil
import socket
import subprocess
import sys
import time

iso, outdir = sys.argv[1], sys.argv[2]
os.makedirs(outdir, exist_ok=True)
sock_path = "/tmp/wors-qmp.sock"
if os.path.exists(sock_path):
    os.remove(sock_path)

kvm = os.path.exists("/dev/kvm") and os.access("/dev/kvm", os.R_OK | os.W_OK)
cmd = [
    "qemu-system-x86_64", "-m", "3072", "-smp", "2",
    "-cdrom", iso, "-boot", "d",
    "-device", "virtio-vga", "-display", "none",
    "-netdev", "user,id=n0", "-device", "virtio-net-pci,netdev=n0",
    "-qmp", f"unix:{sock_path},server,nowait",
    "-serial", f"file:{outdir}/serial.log",
]
if kvm:
    cmd[1:1] = ["-enable-kvm", "-cpu", "host"]
print("KVM:", kvm, flush=True)
qemu = subprocess.Popen(cmd)

for _ in range(100):
    if os.path.exists(sock_path):
        break
    time.sleep(0.1)

s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sock_path)
f = s.makefile("rw")


def qmp(cmd, **args):
    f.write(json.dumps({"execute": cmd, "arguments": args} if args else {"execute": cmd}) + "\n")
    f.flush()
    while True:
        msg = json.loads(f.readline())
        if "return" in msg or "error" in msg:
            return msg


json.loads(f.readline())  # greeting
qmp("qmp_capabilities")

def shot(name):
    ppm = f"{outdir}/{name}.ppm"
    print(f"{name}: screendump ->", qmp("screendump", filename=ppm), flush=True)
    if shutil.which("convert") and os.path.exists(ppm):
        subprocess.run(["convert", ppm, ppm[:-4] + ".png"], check=False)
        os.remove(ppm)


checkpoints = [30, 60, 90, 120, 180, 240] if kvm else [60, 120, 240, 360, 480]
start = time.time()
for t in checkpoints:
    time.sleep(max(0, start + t - time.time()))
    shot(f"boot-{t:03d}s")

# The Browser, unchained: open sites that refuse to be framed (they only load
# if the WOrS Unchained extension is working) by typing into a Terminal.
KEYS = {":": ["shift", "semicolon"], " ": ["spc"], ".": ["dot"], "/": ["slash"], "-": ["minus"]}


def press(*keys):
    qmp("send-key", keys=[{"type": "qcode", "data": k} for k in keys])
    time.sleep(0.1)


def type_text(text):
    for ch in text:
        if ch in KEYS:
            press(*KEYS[ch])
        elif ch.isupper():
            press("shift", ch.lower())
        else:
            press(ch)


# Sign in: the login button has focus, and two Tabs reach Allow on the OAuth page.
press("ret")
time.sleep(10 if kvm else 25)
press("tab")
press("tab")
press("ret")
time.sleep(20 if kvm else 45)
shot("signed-in")

for name, url in [("browser-hn", "https://news.ycombinator.com/"), ("browser-github", "https://github.com/Elf-Lord-Games/wors")]:
    press("alt", "t")
    time.sleep(10 if kvm else 25)
    type_text(f"open {url}")
    press("ret")
    time.sleep(45 if kvm else 90)
    shot(name)

qmp("quit")
qemu.wait(timeout=30)
print("done")
