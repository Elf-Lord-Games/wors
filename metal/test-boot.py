#!/usr/bin/env python3
"""Boot the standalone x86-64 image and check input, video, persistent storage and,
with --quickjs, the JavaScript network stack over QEMU's user-mode network."""

import argparse
import datetime
import http.server
import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request


EXPECTED = (
    (1, 1, (24, 38, 64)),
    (3, 1, (45, 212, 191)),
    (1, 3, (250, 180, 60)),
    (3, 3, (98, 82, 206)),
)
EXITED = "WORS_METAL: boot services exited"
STACK = "WORS_METAL: kernel stack active"
MEMORY = "WORS_METAL: physical frames verified"
CPU = "WORS_METAL: kernel CPU tables active"
HEAP = "WORS_METAL: kernel heap verified"
PAINTED = "WORS_METAL: framebuffer painted"
TIMER = "WORS_METAL: timer interrupts verified"
CLOCK = "WORS_METAL: UTC milliseconds "
JS = "WORS_METAL: QuickJS timers survived separate kernel events"
JS_INPUT = "WORS_METAL: QuickJS handled keyboard event"
QUEUE = "WORS_METAL: block queue size "
STORED = "WORS_METAL: storage write verified"
PERSISTED = "WORS_METAL: storage survived reboot"
ASSET = "WORS_METAL: FAT32 asset read verified"
JS_ASSET = "WORS_METAL: QuickJS read files through the platform hooks"
DESKTOP = "WORS_METAL: QuickJS read WOrS desktop files from the boot disk"
READY = "WORS_METAL: keyboard ready"
INVERTED = "WORS_METAL: colors inverted"
RESTORED = "WORS_METAL: colors restored"
RELEASED = "WORS_METAL: space released"
NET = "WORS_METAL: net: "
NET_PORT = 8081  # where the guest serves the test pattern (metal/system/main.js)
BLOB_SIZE = 1024 * 1024
STATE = b"WORS-TEST-DISK-1\x00preserve this data\n"
RTC_START = datetime.datetime(2026, 1, 2, 3, 4, 5, tzinfo=datetime.timezone.utc)


def qmp_command(stream, command, arguments=None):
    request = {"execute": command}
    if arguments is not None:
        request["arguments"] = arguments
    stream.write(json.dumps(request).encode() + b"\n")
    stream.flush()
    for line in stream:
        reply = json.loads(line)
        if "return" in reply:
            return
        if "error" in reply:
            raise RuntimeError(f"{command}: {reply['error']}")
    raise RuntimeError(f"QEMU disconnected during {command}")


def check_framebuffer(path, inverted=False):
    magic, dimensions, depth, pixels = path.read_bytes().split(b"\n", 3)
    width, height = map(int, dimensions.split())
    if magic != b"P6" or depth != b"255" or min(width, height) < 4 or len(pixels) != width * height * 3:
        raise RuntimeError("QEMU did not produce a valid RGB screenshot")
    for column, row, expected in EXPECTED:
        if inverted:
            expected = tuple(255 - channel for channel in expected)
        x, y = width * column // 4, height * row // 4
        offset = 3 * (y * width + x)
        actual = tuple(pixels[offset:offset + 3])
        if actual != expected:
            raise RuntimeError(f"Pixel ({x}, {y}) was {actual}, expected {expected}")


def wait_for_marker(process, serial_path, marker, timeout=5, count=1):
    deadline = time.monotonic() + timeout
    log = ""
    while time.monotonic() < deadline:
        log = serial_path.read_text(errors="replace") if serial_path.exists() else ""
        if log.count(marker) >= count:
            return log
        if "WORS_METAL: boot failed:" in log or process.poll() is not None:
            raise RuntimeError(f"QEMU stopped before {marker!r}:\n{log}")
        time.sleep(0.1)
    raise RuntimeError(f"Timed out waiting for {marker!r}:\n{log}")


def set_space(stream, pressed):
    key = {"type": "qcode", "data": "spc"}
    event = {"type": "key", "data": {"down": pressed, "key": key}}
    qmp_command(stream, "input-send-event", {"events": [event]})


def check_boot(work, reboot, quickjs):
    serial_path = work / "serial.log"
    boot_log = serial_path.read_text(errors="replace")
    # Network markers arrive whenever the network gets to them; check_network reads those.
    markers = [line for line in boot_log.splitlines() if line.startswith("WORS_METAL:") and not line.startswith(NET)]
    before_clock = [EXITED, STACK, MEMORY, CPU, HEAP, PAINTED, TIMER]
    after_queue = [PERSISTED if reboot else STORED, ASSET]
    if quickjs:
        after_queue += [JS_ASSET, READY, JS]
    else:
        after_queue.append(READY)
    clock_index = len(before_clock)
    queue_index = clock_index + 1
    if (len(markers) != queue_index + 1 + len(after_queue) or markers[:clock_index] != before_clock or
            not markers[clock_index].startswith(CLOCK) or
            not markers[queue_index].startswith(QUEUE) or markers[queue_index + 1:] != after_queue):
        raise RuntimeError(f"Unexpected boot marker sequence: {markers}")
    epoch_ms = int(markers[clock_index].removeprefix(CLOCK))
    expected_ms = int(RTC_START.timestamp()) * 1000
    if not expected_ms <= epoch_ms <= expected_ms + 45_000:
        raise RuntimeError(f"Guest RTC time {epoch_ms} did not match the configured QEMU UTC clock")
    if reboot and int(markers[queue_index].removeprefix(QUEUE)) < 1024:
        raise RuntimeError("Cold reboot did not exercise a VirtIO queue of at least 1024 entries")


def check_display_and_keyboard(stream, process, work, quickjs):
    serial_path = work / "serial.log"
    original = work / "framebuffer.ppm"
    qmp_command(stream, "screendump", {"filename": str(original)})
    check_framebuffer(original)

    set_space(stream, True)
    wait_for_marker(process, serial_path, INVERTED)
    inverted = work / "framebuffer-inverted.ppm"
    qmp_command(stream, "screendump", {"filename": str(inverted)})
    check_framebuffer(inverted, inverted=True)

    set_space(stream, False)
    released_log = wait_for_marker(process, serial_path, RELEASED)
    if released_log.count(INVERTED) != 1 or RESTORED in released_log:
        raise RuntimeError("Space changed the colors more than once before the second press")

    set_space(stream, True)
    wait_for_marker(process, serial_path, RESTORED)
    restored = work / "framebuffer-restored.ppm"
    qmp_command(stream, "screendump", {"filename": str(restored)})
    check_framebuffer(restored)
    set_space(stream, False)
    wait_for_marker(process, serial_path, RELEASED, count=2)
    if quickjs:
        wait_for_marker(process, serial_path, JS_INPUT, count=4)


def fnv1a(data):
    h = 0x811C9DC5
    for byte in data:
        h = ((h ^ byte) * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def pattern(length):
    return bytes((i * 7 + (i >> 8)) & 0xFF for i in range(length))


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class BlobServer:
    """A local HTTP server for the guest to fetch from, at 10.0.2.2 inside QEMU's user network."""

    def __init__(self):
        self.blob = bytes(random_bytes(BLOB_SIZE))
        self.requests = []
        server = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                server.requests.append((self.path, self.headers.get("User-Agent")))
                self.send_response(200)
                self.send_header("Content-Length", str(len(server.blob)))
                self.end_headers()
                self.wfile.write(server.blob)

            def log_message(self, *args):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()


def random_bytes(length):
    state = 0x2545F491
    for _ in range(length):
        state = (state * 1103515245 + 12345) & 0x7FFFFFFF
        yield state >> 16 & 0xFF


def wait_for_network(process, serial_path, timeout=120):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        log = serial_path.read_text(errors="replace")
        if f"{NET}failed" in log or "WORS_METAL: boot failed:" in log or process.poll() is not None:
            raise RuntimeError(f"The network did not come up:\n{log}")
        if f"{NET}ready" in log:
            return [line.removeprefix(NET) for line in log.splitlines() if line.startswith(NET)]
        time.sleep(0.2)
    raise RuntimeError(f"Timed out waiting for the network:\n{serial_path.read_text(errors='replace')}")


def check_network(process, work, net, reboot, results):
    serial_path = work / "serial.log"
    lines = wait_for_network(process, serial_path)
    if "DHCP 10.0.2.15 mask 255.255.255.0 via 10.0.2.2" not in lines:
        raise RuntimeError(f"No DHCP lease from QEMU's user network: {lines}")
    if reboot:
        # Without boot settings the kernel only asks DHCP: no other request.
        if len(net["server"].requests) != 1 or any(line.startswith(("fetched", "ping")) for line in lines):
            raise RuntimeError(f"The kernel made a network request nobody asked for: {lines}")
        return
    if not any(line.startswith("ping 10.0.2.2 answered in ") for line in lines):
        raise RuntimeError(f"No echo reply from the gateway: {lines}")
    url = f"http://10.0.2.2:{net['server'].port}/blob"
    fetched = [line for line in lines if line.startswith(f"fetched {url}: ")]
    expected = f"fetched {url}: 200, {BLOB_SIZE} bytes, fnv1a {fnv1a(net['server'].blob)}, "
    if len(fetched) != 1 or not fetched[0].startswith(expected):
        raise RuntimeError(f"The guest's fetch didn't match the served bytes: {fetched}, expected {expected}")
    if net["server"].requests != [("/blob", "WOrS-metal")]:
        raise RuntimeError(f"Unexpected requests to the host: {net['server'].requests}")
    results.append(f"guest {fetched[0].removeprefix(expected).strip()} receiving")

    started = time.monotonic()
    with urllib.request.urlopen(f"http://127.0.0.1:{net['forward']}/pattern", timeout=60) as response:
        body = response.read()
    seconds = time.monotonic() - started
    if body != pattern(BLOB_SIZE):
        raise RuntimeError(f"The guest served {len(body)} bytes that don't match the test pattern")
    served = wait_for_marker(process, serial_path, f"{NET}served {BLOB_SIZE} bytes", timeout=30)
    results.append(f"host {BLOB_SIZE / 1024 / seconds:.0f} KB/s from the guest "
                   f"({[line for line in served.splitlines() if 'served' in line][0].removeprefix(NET)})")


def smoke_test(args, work, scratch=None, reboot=False, net=None, results=None):
    vars_path = work / "vars.fd"
    shutil.copyfile(args.ovmf_vars, vars_path)
    qmp = work / "qmp.sock"
    serial_path = work / "serial.log"
    command = [
        "qemu-system-x86_64", "-machine", f"{args.machine},accel=tcg", "-m", "256",
        "-drive", f"if=pflash,format=raw,readonly=on,file={args.ovmf_code}",
        "-drive", f"if=pflash,format=raw,file={vars_path}",
        "-boot", "order=c", "-vga", "std", "-display", "none", "-monitor", "none",
        "-serial", f"file:{serial_path}", "-qmp", f"unix:{qmp},server=on,wait=off",
        *network_options(work, net, reboot), "-no-reboot",
        "-rtc", f"base={RTC_START:%Y-%m-%dT%H:%M:%S},clock=vm",
    ]
    if scratch is None:
        command += [
            "-drive", f"if=none,format=raw,snapshot=on,id=boot,file={args.image.resolve()}",
            "-device", "virtio-blk-pci,drive=boot,disable-modern=on,bootindex=1",
        ]
    else:
        command += [
            "-drive", f"if=ide,format=raw,snapshot=on,file={args.image.resolve()}",
            "-drive", f"if=none,format=raw,id=scratch,file={scratch}",
            "-device", f"virtio-blk-pci,drive=scratch,disable-modern=on,queue-size={1024 if reboot else 256}",
        ]
    with (work / "qemu.log").open("wb") as log, subprocess.Popen(command, stderr=log) as process:
        try:
            wait_for_marker(process, serial_path, JS if args.quickjs else READY, timeout=45)
            if scratch is None:
                wait_for_marker(process, serial_path, DESKTOP)
                return
            check_boot(work, reboot, args.quickjs)
            if net:
                check_network(process, work, net, reboot, results)
            if reboot:
                return
            with socket.socket(socket.AF_UNIX) as sock:
                sock.settimeout(8)
                sock.connect(str(qmp))
                with sock.makefile("rwb") as stream:
                    greeting = json.loads(stream.readline())
                    if "QMP" not in greeting:
                        raise RuntimeError("QEMU did not open a QMP session")
                    qmp_command(stream, "qmp_capabilities")
                    check_display_and_keyboard(stream, process, work, args.quickjs)
        finally:
            if process.poll() is None:
                process.kill()


def network_options(work, net, reboot):
    if not net:
        return ["-nic", "none"]
    options = [
        "-netdev", f"user,id=net0,hostfwd=tcp:127.0.0.1:{net['forward']}-:{NET_PORT}",
        "-device", "virtio-net-pci,netdev=net0,disable-modern=on",
    ]
    if not reboot:
        config = work / "config.json"
        config.write_text(json.dumps({
            "ping": "10.0.2.2",
            "fetch": f"http://10.0.2.2:{net['server'].port}/blob",
            "serve": {"port": NET_PORT, "bytes": BLOB_SIZE},
        }))
        options += ["-fw_cfg", f"name=opt/wors/config,file={config}"]
    return options


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--ovmf-code", type=Path, default=Path("/usr/share/OVMF/OVMF_CODE_4M.fd"))
    parser.add_argument("--ovmf-vars", type=Path, default=Path("/usr/share/OVMF/OVMF_VARS_4M.fd"))
    parser.add_argument("--machine", default="q35", help="QEMU machine type, such as pc-q35-10.0")
    parser.add_argument("--quickjs", action="store_true", help="require a JavaScript evaluation marker")
    parser.add_argument("--packaged-assets", action="store_true", help="boot only the VirtIO disk and check its desktop files")
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    if args.packaged_assets:
        args.quickjs = True
        with tempfile.TemporaryDirectory(prefix="wors-metal-") as temp:
            work = Path(temp)
            try:
                smoke_test(args, work)
            finally:
                for log in work.glob("*.log"):
                    shutil.copyfile(log, args.artifacts / log.name)
        print("QuickJS read the WOrS desktop files from the standalone VirtIO boot disk.")
        return
    with tempfile.TemporaryDirectory(prefix="wors-metal-") as temp:
        work = Path(temp)
        scratch = work / "scratch.img"
        with scratch.open("wb") as disk:
            disk.truncate(64 * 1024 * 1024)
        subprocess.run(["mformat", "-i", scratch, "-F", "::"], check=True)
        fixture = work / "state.bin"
        fixture.write_bytes(STATE)
        subprocess.run(["mcopy", "-i", scratch, fixture, "::/STATE.BIN"], check=True)
        asset = work / "asset.bin"
        asset.write_bytes(bytes((index * 17 + 3) % 256 for index in range(8123)))
        subprocess.run(["mmd", "-i", scratch, "::/runtime", "::/runtime/dist"], check=True)
        empty = work / "empty"
        empty.touch()
        # Dot entries and twelve short names place the long-name records at
        # the end of a directory sector and its short alias in the next one.
        for index in range(12):
            subprocess.run(["mcopy", "-i", scratch, empty, f"::/runtime/dist/FILL{index:02}.TXT"], check=True)
        subprocess.run(["mcopy", "-i", scratch, asset, "::/runtime/dist/Standalone Test Asset.html"], check=True)
        reboot = work / "reboot"
        reboot.mkdir()
        net = {"server": BlobServer(), "forward": free_port()} if args.quickjs else None
        results = []
        try:
            smoke_test(args, work, scratch, net=net, results=results)
            smoke_test(args, reboot, scratch, reboot=True, net=net, results=results)
            persisted = subprocess.check_output(["mtype", "-i", scratch, "::/STATE.BIN"])
            expected = STATE.replace(b"\x00", b"\x01", 1)
            if persisted != expected:
                raise RuntimeError(f"Unexpected data in persisted FAT32 file: {persisted!r}")
        finally:
            for glob in ("*.log", "framebuffer*.ppm"):
                for source in work.glob(glob):
                    shutil.copyfile(source, args.artifacts / source.name)
            for source in reboot.glob("*.log"):
                shutil.copyfile(source, args.artifacts / f"reboot-{source.name}")
    print("WOrS handled timer and keyboard events, drew the framebuffer, and verified a FAT32 file update across two cold boots.")
    if args.quickjs:
        print("The JavaScript network stack took a DHCP lease, answered the gateway's echo, fetched "
              f"{BLOB_SIZE} bytes from the host and served {BLOB_SIZE} back, and made no request "
              "without boot settings: " + "; ".join(results) + ".")


if __name__ == "__main__":
    main()
