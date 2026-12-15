#!/usr/bin/env python3
"""
Boots the stage-2 image in QEMU (UEFI, headless), checks that it reaches the
WOrS desktop, and measures how long that takes. Optionally does the same for
the Debian ISO, on the same machine, for comparison.

  python3 boot/stage2/test-boot.py out/stage2/wors-stage2.img out/stage2/screens [--compare out/wors.iso]

"Booted" is measured two ways, from the moment QEMU starts:

- screen: the first moment the screen shows what it will keep showing: no
  longer mostly dark, and unchanged (under 0.5% of pixels) from then until the
  end of the run. Works for any image, so it's the one compared.
- host: (stage 2 only) wors-host prints when WOrS first asks it for
  /_host/info, which WOrS does once its shell has started.

Then it signs in with the keyboard, as boot/test-boot.py does, and takes
<outdir>/<name>-signed-in.png: the desktop. On the stage-2 image it then
powers off from WOrS's Terminal (curl to /_host/poweroff), and QEMU must exit. Writes <outdir>/<name>-desktop.png
(the settled screen: WOrS's sign-in), a few frames along the way, the serial
logs, and <outdir>/boot-times.json. Fails if the stage-2 image doesn't show a
settled, bright screen, or wors-host never saw WOrS ask for /_host/info.
"""

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time

args = [a for a in sys.argv[1:] if not a.startswith("--")]
image, outdir = args[0], args[1]
compare = sys.argv[sys.argv.index("--compare") + 1] if "--compare" in sys.argv else None
os.makedirs(outdir, exist_ok=True)
kvm = os.path.exists("/dev/kvm") and os.access("/dev/kvm", os.R_OK | os.W_OK)
print("KVM:", kvm, flush=True)
LIMIT = 150 if kvm else 420       # seconds to watch a boot for
STABLE = 25                        # a screen this long unchanged counts as settled


# Keys for QEMU's send-key, for the characters that aren't plain letters or digits (as in boot/test-boot.py).
KEYS = {
    ":": ["shift", "semicolon"], " ": ["spc"], ".": ["dot"], "/": ["slash"], "-": ["minus"], "_": ["shift", "minus"],
    "{": ["shift", "bracket_left"], "}": ["shift", "bracket_right"], "'": ["apostrophe"],
}


def ovmf():
    for p in ("/usr/share/ovmf/OVMF.fd", "/usr/share/qemu/OVMF.fd", "/usr/share/OVMF/OVMF.fd"):
        if os.path.exists(p):
            return ["-bios", p]
    for code, vars_ in (("/usr/share/OVMF/OVMF_CODE_4M.fd", "/usr/share/OVMF/OVMF_VARS_4M.fd"),
                        ("/usr/share/OVMF/OVMF_CODE.fd", "/usr/share/OVMF/OVMF_VARS.fd")):
        if os.path.exists(code):
            local = os.path.join(outdir, "ovmf-vars.fd")
            shutil.copyfile(vars_, local)
            return ["-drive", f"if=pflash,format=raw,readonly=on,file={code}", "-drive", f"if=pflash,format=raw,file={local}"]
    raise SystemExit("no OVMF firmware found (apt-get install ovmf)")


def read_ppm(path):
    """(width, height, bytes) of a binary PPM (P6), as QEMU's screendump writes it."""
    with open(path, "rb") as f:
        data = f.read()
    fields, pos = [], 0
    while len(fields) < 4:
        while data[pos:pos + 1].isspace():
            pos += 1
        if data[pos:pos + 1] == b"#":
            pos = data.index(b"\n", pos)
            continue
        end = pos
        while not data[end:end + 1].isspace():
            end += 1
        fields.append(data[pos:end])
        pos = end
    assert fields[0] == b"P6", fields[0]
    return int(fields[1]), int(fields[2]), data[pos + 1:]


def sample(path):
    """Every 4th pixel of every 4th row, as (r, g, b) tuples, plus the image size."""
    w, h, px = read_ppm(path)
    out = []
    for y in range(0, h, 4):
        row = y * w * 3
        for x in range(0, w, 4):
            i = row + x * 3
            out.append((px[i], px[i + 1], px[i + 2]))
    return (w, h), out


def differs(a, b):
    if a[0] != b[0]:
        return 1.0
    n = sum(1 for p, q in zip(a[1], b[1]) if abs(p[0] - q[0]) + abs(p[1] - q[1]) + abs(p[2] - q[2]) > 48)
    return n / max(1, len(a[1]))


def bright(s):
    return sum(1 for r, g, b in s[1] if r + g + b > 120) / max(1, len(s[1]))


class Machine:
    def __init__(self, name, drive_args):
        self.name = name
        self.sock_path = f"/tmp/wors-stage2-qmp-{name}.sock"
        if os.path.exists(self.sock_path):
            os.remove(self.sock_path)
        self.serial = os.path.join(outdir, f"serial-{name}.log")
        cmd = ["qemu-system-x86_64", "-m", "3072", "-smp", "2", *drive_args,
               "-device", "virtio-vga", "-display", "none",
               "-netdev", "user,id=n0", "-device", "virtio-net-pci,netdev=n0",
               "-qmp", f"unix:{self.sock_path},server,nowait", "-serial", f"file:{self.serial}"]
        if kvm:
            cmd[1:1] = ["-enable-kvm", "-cpu", "host"]
        print(" ".join(cmd), flush=True)
        self.start = time.time()
        self.qemu = subprocess.Popen(cmd)
        for _ in range(100):
            if os.path.exists(self.sock_path):
                break
            time.sleep(0.1)
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.connect(self.sock_path)
        self.f = s.makefile("rw")
        json.loads(self.f.readline())
        self.qmp("qmp_capabilities")

    def qmp(self, cmd, **kw):
        self.f.write(json.dumps({"execute": cmd, "arguments": kw} if kw else {"execute": cmd}) + "\n")
        self.f.flush()
        while True:
            msg = json.loads(self.f.readline())
            if "return" in msg or "error" in msg:
                return msg

    def screendump(self, path):
        self.qmp("screendump", filename=path)
        for _ in range(50):
            if os.path.exists(path) and os.path.getsize(path) > 0:
                return True
            time.sleep(0.05)
        return False

    def serial_text(self):
        try:
            with open(self.serial, errors="replace") as f:
                return f.read()
        except OSError:
            return ""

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

    def quit(self):
        self.qmp("quit")
        self.qemu.wait(timeout=30)


def png(ppm, dest):
    if shutil.which("convert"):
        subprocess.run(["convert", ppm, dest], check=False)
    else:
        shutil.copyfile(ppm, dest[:-4] + ".ppm")


def watch(name, drive_args, marker=None, poweroff=False):
    """Boots, takes a frame a second, and returns the boot times."""
    m = Machine(name, drive_args)
    frames = []  # (seconds, sample)
    tmp = os.path.join(outdir, f".{name}-frame.ppm")
    host_at = None
    keep = {10, 20, 30, 45, 60, 90}
    while True:
        t = time.time() - m.start
        if os.path.exists(tmp):
            os.remove(tmp)
        if m.screendump(tmp):
            try:
                s = sample(tmp)
                frames.append((t, s))
                if int(t) in keep:
                    keep.discard(int(t))
                    png(tmp, os.path.join(outdir, f"{name}-{int(t):03d}s.png"))
            except (AssertionError, ValueError, IndexError):
                pass
        if marker and host_at is None and re.search(marker, m.serial_text()):
            host_at = time.time() - m.start
            print(f"{name}: host marker at {host_at:.1f}s", flush=True)
        # Stop once the screen has been bright and unchanged for STABLE seconds (and the marker, if any, is in).
        last = frames[-1][1] if frames else None
        steady = [f for f in frames if f[0] >= t - STABLE]
        if (last and t > STABLE + 5 and bright(last) > 0.2 and all(differs(f[1], last) < 0.005 for f in steady)
                and (marker is None or host_at is not None)):
            break
        if t > LIMIT:
            print(f"{name}: still changing (or dark) after {LIMIT}s", flush=True)
            break
        time.sleep(max(0, 1 - (time.time() - m.start - t)))
    png(tmp, os.path.join(outdir, f"{name}-desktop.png"))
    os.remove(tmp)
    final = frames[-1][1]
    settled = None
    for t, s in reversed(frames):
        if differs(s, final) >= 0.005:
            break
        settled = t
    result = {
        "screen_settled_s": round(settled, 1) if settled is not None and bright(final) > 0.2 else None,
        "host_info_s": round(host_at, 1) if host_at is not None else None,
        "final_bright_fraction": round(bright(final), 3),
        "resolution": list(final[0]),
    }
    up = re.search(r"WOrS asked for /_host/info ([\d.]+)s after boot", m.serial_text())
    if up:
        result["host_info_guest_uptime_s"] = float(up.group(1))
    # Sign in with the keyboard, as boot/test-boot.py does: proves input works, and shows the desktop.
    # The sign-in button has focus, and two Tabs reach Allow on the OAuth page.
    slow = 1 if kvm else 2.5
    m.press("ret")
    time.sleep(10 * slow)
    m.press("tab")
    m.press("tab")
    m.press("ret")
    time.sleep(20 * slow)
    m.screendump(tmp)
    signed_in = sample(tmp)
    png(tmp, os.path.join(outdir, f"{name}-signed-in.png"))
    os.remove(tmp)
    result["sign_in_changed_screen"] = round(differs(signed_in, final), 3)
    if poweroff:
        # Power off from WOrS: a Terminal (Alt+T) asks the host, the host asks init, and QEMU exits.
        m.press("alt", "t")
        time.sleep(10 * slow)
        m.type_text("curl -H X-WOrS-Host:1 -d {} /_host/poweroff")
        m.press("ret")
        asked = time.time()
        try:
            m.qemu.wait(timeout=60 * slow)
            result["poweroff_s"] = round(time.time() - asked, 1)
        except subprocess.TimeoutExpired:
            result["poweroff_s"] = None
            m.screendump(tmp)
            png(tmp, os.path.join(outdir, f"{name}-no-poweroff.png"))
            m.quit()
    else:
        m.quit()
    print(name, json.dumps(result), flush=True)
    return result


results = {"kvm": kvm}
size = os.path.getsize(image)
results["stage2"] = {"image": os.path.basename(image), "bytes": size,
                     **watch("stage2", [*ovmf(), "-drive", f"file={image},format=raw,if=virtio,snapshot=on"],
                             marker=r"WOrS asked for /_host/info", poweroff=True)}
if compare:
    results["debian"] = {"image": os.path.basename(compare), "bytes": os.path.getsize(compare),
                         **watch("debian", ["-cdrom", compare, "-boot", "d"])}

with open(os.path.join(outdir, "boot-times.json"), "w") as f:
    json.dump(results, f, indent=2)
print(json.dumps(results, indent=2), flush=True)

s2 = results["stage2"]
if s2["host_info_s"] is None:
    print(open(os.path.join(outdir, "serial-stage2.log"), errors="replace").read()[-6000:])
    raise SystemExit("FAIL: WOrS never asked the stage-2 host for /_host/info")
if s2["screen_settled_s"] is None:
    raise SystemExit("FAIL: the stage-2 screen never settled on something bright (see stage2-desktop.png)")
if s2.get("poweroff_s") is None:
    raise SystemExit("FAIL: POST /_host/poweroff from WOrS's Terminal didn't power the stage-2 image off")
if s2["sign_in_changed_screen"] < 0.05:
    raise SystemExit("FAIL: signing in with the keyboard didn't change the screen (see stage2-signed-in.png): is input working?")
print("done")
