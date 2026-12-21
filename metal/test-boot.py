#!/usr/bin/env python3
"""Boot the standalone x86-64 image and check input, video, and persistent storage."""

import argparse
from contextlib import contextmanager
import datetime
import http.client
import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time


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
USER_MODE = "WORS_METAL: user mode exit, page permissions, and ELF load verified"
USER_WRITE = "WORS_METAL: user syscall write verified"
USER_READ = "WORS_METAL: user syscall file read verified"
USER_INPUT_READY = "WORS_METAL: user input ready"
CLOCK = "WORS_METAL: UTC milliseconds "
JS = "WORS_METAL: QuickJS timers survived separate kernel events"
JS_INPUT = "WORS_METAL: QuickJS handled keyboard event"
JS_EXTENDED = "WORS_METAL: QuickJS handled extended key event"
JS_SPACE = "WORS_METAL: QuickJS handled space transition"
JS_POINTER = "WORS_METAL: QuickJS handled pointer event"
QUEUE = "WORS_METAL: block queue size "
STORED = "WORS_METAL: storage write verified"
PERSISTED = "WORS_METAL: storage survived reboot"
ASSET = "WORS_METAL: FAT32 asset read verified"
JS_ASSET = "WORS_METAL: QuickJS read files through the platform hooks"
DESKTOP = "WORS_METAL: QuickJS read WOrS desktop files from the boot disk"
DISK_PROGRAM_STARTED = "WORS_METAL: disk program reached user mode"
DISK_PROGRAM_SPINNING = "WORS_METAL: disk program polling without yielding"
DISK_PROGRAM_EXITED = "WORS_METAL: executed user program from EFI disk"
NATIVE_BROWSER_FRAME = "WORS_NATIVE_BROWSER_FRAME_VERIFIED"
NATIVE_BROWSER_INPUT = "WORS_NATIVE_BROWSER_INPUT_VERIFIED"
WORKER_STARTED = "WORS_METAL: background program reached user mode"
WORKER_EXITED = "WORS_METAL: executed background program from EFI disk"
HOST = "WORS_METAL: host core served the WOrS desktop through an in-memory connection"
HOST_TCP = "WORS_METAL: host core listening on TCP port 8765"
NETWORK = "WORS_METAL: net: DHCP "
READY = "WORS_METAL: keyboard ready"
INVERTED = "WORS_METAL: colors inverted"
RESTORED = "WORS_METAL: colors restored"
RELEASED = "WORS_METAL: space released"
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


@contextmanager
def open_qmp(path):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(8)
        sock.connect(str(path))
        with sock.makefile("rwb") as stream:
            greeting = json.loads(stream.readline())
            if "QMP" not in greeting:
                raise RuntimeError("QEMU did not open a QMP session")
            qmp_command(stream, "qmp_capabilities")
            yield stream


def read_framebuffer(path):
    magic, dimensions, depth, pixels = path.read_bytes().split(b"\n", 3)
    width, height = map(int, dimensions.split())
    if magic != b"P6" or depth != b"255" or min(width, height) < 4 or len(pixels) != width * height * 3:
        raise RuntimeError("QEMU did not produce a valid RGB screenshot")
    return width, height, pixels


def pixel_at(pixels, width, x, y):
    offset = 3 * (y * width + x)
    return tuple(pixels[offset:offset + 3])


def check_framebuffer(path, inverted=False):
    width, height, pixels = read_framebuffer(path)
    for column, row, expected in EXPECTED:
        if inverted:
            expected = tuple(255 - channel for channel in expected)
        x, y = width * column // 4, height * row // 4
        actual = pixel_at(pixels, width, x, y)
        if actual != expected:
            raise RuntimeError(f"Pixel ({x}, {y}) was {actual}, expected {expected}")


def wait_for_marker(process, serial_path, marker, timeout=5, count=1):
    deadline = time.monotonic() + timeout
    log = ""
    while time.monotonic() < deadline:
        log = serial_path.read_text(errors="replace") if serial_path.exists() else ""
        if log.count(marker) >= count:
            return log
        if ("WORS_METAL: boot failed:" in log
                or "WORS_METAL: optional disk program exited with status " in log
                or process.poll() is not None):
            raise RuntimeError(f"QEMU stopped before {marker!r}:\n{log}")
        time.sleep(0.1)
    raise RuntimeError(f"Timed out waiting for {marker!r}:\n{log}")


def set_key(stream, code, pressed):
    key = {"type": "qcode", "data": code}
    event = {"type": "key", "data": {"down": pressed, "key": key}}
    qmp_command(stream, "input-send-event", {"events": [event]})


def check_pointer(stream, process, serial_path, original):
    width, height, pixels = read_framebuffer(original)
    center = (width // 2, height // 2)
    white = (255, 255, 255)
    if pixel_at(pixels, width, *center) != white:
        raise RuntimeError("The pointer was not drawn at the center of the framebuffer")
    motion = [
        {"type": "rel", "data": {"axis": "x", "value": 14}},
        {"type": "rel", "data": {"axis": "y", "value": -7}},
    ]
    qmp_command(stream, "input-send-event", {"events": motion})
    wait_for_marker(process, serial_path, "WORS_METAL: pointer moved 14 -7, buttons 0")
    picture = original.with_name("framebuffer-pointer.ppm")
    qmp_command(stream, "screendump", {"filename": str(picture)})
    _, _, pixels = read_framebuffer(picture)
    moved = (center[0] + 14, center[1] - 7)
    if pixel_at(pixels, width, *center) != (98, 82, 206) or pixel_at(pixels, width, *moved) != white:
        raise RuntimeError("Moving the pointer did not restore its old pixels and draw at the new location")
    for down in (True, False):
        button = {"type": "btn", "data": {"button": "left", "down": down}}
        qmp_command(stream, "input-send-event", {"events": [button]})
        wait_for_marker(process, serial_path, f"WORS_METAL: pointer moved 0 0, buttons {int(down)}")
        qmp_command(stream, "screendump", {"filename": str(picture)})
        _, _, pixels = read_framebuffer(picture)
        if pixel_at(pixels, width, *moved) != ((128, 128, 128) if down else white):
            raise RuntimeError("The visible pointer did not reflect the left mouse button")


def check_network_host(port, image):
    def get(path, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            connection.request("GET", path, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.read()
        except OSError as err:
            raise RuntimeError(f"TCP request failed for {path}: {err}") from err
        finally:
            connection.close()

    for url, filename in (("/", "index.html"), ("/runtime/dist/browser.js", "runtime/dist/browser.js")):
        expected = subprocess.check_output(["mtype", "-i", f"{image}@@1048576", f"::/wors/{filename}"])
        status, content = get(url)
        if status != 200 or content != expected:
            raise RuntimeError(f"Unexpected TCP response for {url}: {status}, {len(content)} bytes")
    status, body = get("/_host/info", {"X-WOrS-Host": "1"})
    if status != 200:
        raise RuntimeError(f"Unexpected TCP response for /_host/info: {status}")
    info = json.loads(body)
    if info["arch"] != "x86_64" or info["kind"] != "bare-metal" or "linux" in info:
        raise RuntimeError(f"Unexpected standalone system information: {info}")


def check_boot(work, reboot, quickjs):
    serial_path = work / "serial.log"
    boot_log = serial_path.read_text(errors="replace")
    markers = [line for line in boot_log.splitlines() if line.startswith("WORS_METAL:")]
    before_clock = [EXITED, STACK, MEMORY, CPU, HEAP, PAINTED, TIMER]
    after_queue = [PERSISTED if reboot else STORED, ASSET, USER_WRITE, USER_READ, USER_INPUT_READY, USER_MODE]
    if quickjs:
        after_queue += [JS_ASSET, READY, JS]
        if "WOrS platform log verified" not in boot_log.splitlines():
            raise RuntimeError("QuickJS platform.log did not write to the serial console")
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


def check_display_and_input(stream, process, work, quickjs):
    serial_path = work / "serial.log"
    original = work / "framebuffer.ppm"
    qmp_command(stream, "screendump", {"filename": str(original)})
    check_framebuffer(original)
    width, _, pixels = read_framebuffer(original)
    if pixel_at(pixels, width, 0, 0) != (193, 82, 34) or pixel_at(pixels, width, 1, 0) != (19, 51, 92):
        raise RuntimeError("The guest browser adapter did not present its ARGB8888 software frame")
    for y in range(8, 14):
        for x in range(8, 16):
            expected = (247, 43, 129) if x % 2 == 0 else (23, 212, 252)
            if pixel_at(pixels, width, x, y) != expected:
                raise RuntimeError(f"Incorrect pixel from the user-mode program at ({x}, {y})")
    if pixel_at(pixels, width, 8, 14) != (35, 246, 88):
        raise RuntimeError("The user-mode program did not redraw after receiving keyboard and pointer input")
    check_pointer(stream, process, serial_path, original)
    if quickjs:
        wait_for_marker(process, serial_path, JS_POINTER, count=3)
        for code, marker in (("a", JS_INPUT), ("left", JS_EXTENDED)):
            set_key(stream, code, True)
            wait_for_marker(process, serial_path, marker)
            set_key(stream, code, False)
            wait_for_marker(process, serial_path, marker, count=2)

    set_key(stream, "spc", True)
    wait_for_marker(process, serial_path, INVERTED)
    inverted = work / "framebuffer-inverted.ppm"
    qmp_command(stream, "screendump", {"filename": str(inverted)})
    check_framebuffer(inverted, inverted=True)

    set_key(stream, "spc", False)
    released_log = wait_for_marker(process, serial_path, RELEASED)
    if released_log.count(INVERTED) != 1 or RESTORED in released_log:
        raise RuntimeError("Space changed the colors more than once before the second press")

    set_key(stream, "spc", True)
    wait_for_marker(process, serial_path, RESTORED)
    restored = work / "framebuffer-restored.ppm"
    qmp_command(stream, "screendump", {"filename": str(restored)})
    check_framebuffer(restored)
    set_key(stream, "spc", False)
    wait_for_marker(process, serial_path, RELEASED, count=2)
    if quickjs:
        wait_for_marker(process, serial_path, JS_SPACE, count=4)


def smoke_test(args, work, scratch=None, reboot=False, state=None, boot_number=1):
    vars_path = work / "vars.fd"
    shutil.copyfile(args.ovmf_vars, vars_path)
    qmp = work / "qmp.sock"
    serial_path = work / "serial.log"
    command = [
        "qemu-system-x86_64", "-machine", f"{args.machine},accel=tcg", "-m", str(args.memory),
        "-drive", f"if=pflash,format=raw,readonly=on,file={args.ovmf_code}",
        "-drive", f"if=pflash,format=raw,file={vars_path}",
        "-boot", "order=c", "-vga", "std", "-display", "none", "-monitor", "none",
        "-serial", f"file:{serial_path}", "-qmp", f"unix:{qmp},server=on,wait=off",
        "-nic", "none", "-no-reboot",
        "-rtc", f"base={RTC_START:%Y-%m-%dT%H:%M:%S},clock=vm",
    ]
    if args.cpu:
        command += ["-cpu", args.cpu]
    if scratch is None:
        command += [
            "-drive", f"if=none,format=raw,snapshot=on,id=boot,file={args.image.resolve()}",
            "-device", "virtio-blk-pci,drive=boot,disable-modern=on,bootindex=1",
        ]
        if state is not None:
            command += [
                "-drive", f"if=none,format=raw,id=state,file={state}",
                "-device", "virtio-blk-pci,drive=state,disable-modern=on",
            ]
    else:
        command += [
            "-drive", f"if=ide,format=raw,snapshot=on,file={args.image.resolve()}",
            "-drive", f"if=none,format=raw,id=scratch,file={scratch}",
            "-device", f"virtio-blk-pci,drive=scratch,disable-modern=on,queue-size={1024 if reboot else 256}",
        ]
    if args.network:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        command += [
            "-netdev", f"user,id=wors,hostfwd=tcp:127.0.0.1:{port}-:8765",
            "-device", "virtio-net-pci,netdev=wors,disable-modern=on",
        ]
    with (work / "qemu.log").open("wb") as log, subprocess.Popen(command, stderr=log) as process:
        try:
            if scratch is None:
                wait_for_marker(process, serial_path, JS, timeout=45)
                wait_for_marker(process, serial_path, DESKTOP)
                if args.user_program:
                    wait_for_marker(process, serial_path, DISK_PROGRAM_STARTED)
                    wait_for_marker(process, serial_path, DISK_PROGRAM_SPINNING)
                if args.worker_program:
                    wait_for_marker(process, serial_path, WORKER_STARTED)
                if args.network:
                    wait_for_marker(process, serial_path, NETWORK, timeout=10)
                if args.host_core:
                    wait_for_marker(process, serial_path, HOST_TCP if args.network else HOST)
                    if args.network:
                        check_network_host(port, args.image.resolve())
                if state is not None:
                    log = wait_for_marker(process, serial_path, f"WORS_METAL: state boot {boot_number}\n")
                    if ("making an empty one" in log) != (boot_number == 1) or "no saved state this time" in log:
                        raise RuntimeError(f"The state disk was not opened as expected on boot {boot_number}:\n{log}")
                if args.worker_program:
                    wait_for_marker(process, serial_path, WORKER_EXITED)
                if args.native_browser:
                    wait_for_marker(process, serial_path, NATIVE_BROWSER_FRAME, timeout=90)
                    picture = work / "framebuffer-native-browser.ppm"
                    with open_qmp(qmp) as stream:
                        set_key(stream, "b", True)
                        set_key(stream, "b", False)
                        wait_for_marker(process, serial_path, NATIVE_BROWSER_INPUT, timeout=30)
                        wait_for_marker(process, serial_path, DISK_PROGRAM_EXITED)
                        qmp_command(stream, "screendump", {"filename": str(picture)})
                    width, _, pixels = read_framebuffer(picture)
                    if pixel_at(pixels, width, 8, 14) != (51, 177, 83) or pixel_at(pixels, width, 80, 14) != (19, 51, 92):
                        raise RuntimeError("Native WPE did not present the expected post-input CSS colors")
                program_marker = args.program_marker
                if args.mlibc:
                    program_marker = "mlibc guest passed"
                if args.glib:
                    program_marker = "GLib guest passed"
                if program_marker:
                    wait_for_marker(process, serial_path, program_marker, timeout=args.program_timeout)
                    wait_for_marker(process, serial_path, DISK_PROGRAM_EXITED)
                if args.user_program:
                    if DISK_PROGRAM_EXITED in serial_path.read_text(errors="replace"):
                        raise RuntimeError("The disk program exited before it received input")
                    picture = work / "framebuffer-disk-program.ppm"
                    with open_qmp(qmp) as stream:
                        set_key(stream, "b", True)
                        set_key(stream, "b", False)
                        wait_for_marker(process, serial_path, DISK_PROGRAM_EXITED)
                        qmp_command(stream, "screendump", {"filename": str(picture)})
                    width, _, pixels = read_framebuffer(picture)
                    if pixel_at(pixels, width, 8, 14) != (51, 177, 83):
                        raise RuntimeError("The disk-loaded program did not draw its pixel")
                return
            wait_for_marker(process, serial_path, USER_INPUT_READY, timeout=45)
            with open_qmp(qmp) as stream:
                set_key(stream, "a", True)
                set_key(stream, "a", False)
                qmp_command(stream, "input-send-event", {"events": [
                    {"type": "rel", "data": {"axis": "x", "value": 14}},
                    {"type": "rel", "data": {"axis": "y", "value": -7}},
                ]})
                wait_for_marker(process, serial_path, JS if args.quickjs else READY, timeout=15)
                check_boot(work, reboot, args.quickjs)
                if not reboot:
                    check_display_and_input(stream, process, work, args.quickjs)
        finally:
            if process.poll() is None:
                process.kill()


def fragment_asset(image, path):
    """Move the second cluster of the scratch asset away from its neighbors."""
    layout = subprocess.check_output(["mshowfat", "-i", image, path], text=True)
    first, _ = layout.rsplit("<", 1)[1].strip().removesuffix(">").split("-")
    head = int(first)
    old, new = head + 1, head + 1024
    with image.open("r+b") as disk:
        boot = disk.read(512)
        cluster_size = boot[13] * 512
        reserved = int.from_bytes(boot[14:16], "little") * 512
        copies = boot[16]
        fat_size = int.from_bytes(boot[36:40], "little") * 512
        data = reserved + copies * fat_size

        def read_at(offset, length):
            disk.seek(offset)
            return disk.read(length)

        def write_at(offset, contents):
            disk.seek(offset)
            disk.write(contents)

        original = read_at(data + (old - 2) * cluster_size, cluster_size)
        write_at(data + (new - 2) * cluster_size, original)
        for copy in range(copies):
            fat = reserved + copy * fat_size
            if read_at(fat + head * 4, 4) != old.to_bytes(4, "little") or read_at(fat + new * 4, 4) != bytes(4):
                raise RuntimeError("Unexpected cluster allocation in the FAT32 scratch disk")
            write_at(fat + new * 4, read_at(fat + old * 4, 4))
            write_at(fat + head * 4, new.to_bytes(4, "little"))
            write_at(fat + old * 4, bytes(4))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--ovmf-code", type=Path, default=Path("/usr/share/OVMF/OVMF_CODE_4M.fd"))
    parser.add_argument("--ovmf-vars", type=Path, default=Path("/usr/share/OVMF/OVMF_VARS_4M.fd"))
    parser.add_argument("--machine", default="q35", help="QEMU machine type, such as pc-q35-10.0")
    parser.add_argument("--cpu", help="QEMU CPU model, such as max")
    parser.add_argument("--memory", type=int, default=256, help="guest physical memory in MiB")
    parser.add_argument("--quickjs", action="store_true", help="require a JavaScript evaluation marker")
    parser.add_argument("--packaged-assets", action="store_true", help="boot only the VirtIO disk and check its desktop files")
    startup = parser.add_mutually_exclusive_group()
    startup.add_argument("--user-program", action="store_true", help="require the disk-loaded user program demo")
    startup.add_argument("--mlibc", action="store_true", help="require the disk-loaded mlibc smoke test")
    startup.add_argument("--glib", action="store_true", help="require the disk-loaded GLib smoke test")
    startup.add_argument("--native-browser", action="store_true", help="verify native WPE rendering and keyboard-driven DOM updates")
    startup.add_argument("--program-marker", help="require this serial message and a successful startup program exit")
    parser.add_argument("--program-timeout", type=float, default=5, help="seconds to wait for a startup program marker")
    parser.add_argument("--worker-program", action="store_true", help="require the disk-loaded background program demo")
    parser.add_argument("--host-core", action="store_true", help="also require the WOrS HTTP host check")
    parser.add_argument("--network", action="store_true", help="use a QEMU VirtIO NIC with loopback-only forwarding")
    parser.add_argument("--state-disk", action="store_true", help="attach a blank state disk and check a saved file survives a reboot")
    args = parser.parse_args()
    if args.user_program and not args.packaged_assets:
        parser.error("--user-program requires --packaged-assets")
    if args.mlibc and not args.packaged_assets:
        parser.error("--mlibc requires --packaged-assets")
    if args.glib and not args.packaged_assets:
        parser.error("--glib requires --packaged-assets")
    if args.program_marker and not args.packaged_assets:
        parser.error("--program-marker requires --packaged-assets")
    if args.native_browser and not args.packaged_assets:
        parser.error("--native-browser requires --packaged-assets")
    if args.worker_program and not args.packaged_assets:
        parser.error("--worker-program requires --packaged-assets")
    if args.host_core and not args.packaged_assets:
        parser.error("--host-core requires --packaged-assets")
    if args.network and not args.packaged_assets:
        parser.error("--network requires --packaged-assets")
    if args.state_disk and not (args.network and args.host_core):
        parser.error("--state-disk requires --network and --host-core")
    args.artifacts.mkdir(parents=True, exist_ok=True)
    if args.packaged_assets:
        args.quickjs = True
        with tempfile.TemporaryDirectory(prefix="wors-metal-") as temp:
            work = Path(temp)
            again = work / "again"
            try:
                state = None
                if args.state_disk:
                    state = work / "state.img"
                    with state.open("wb") as disk:
                        disk.truncate(8 * 1024 * 1024)
                smoke_test(args, work, state=state)
                if state is not None:
                    again.mkdir()
                    smoke_test(args, again, state=state, boot_number=2)
            finally:
                for pattern in ("*.log", "framebuffer*.ppm"):
                    for source in work.glob(pattern):
                        shutil.copyfile(source, args.artifacts / source.name)
                    for source in again.glob(pattern):
                        shutil.copyfile(source, args.artifacts / f"again-{source.name}")
        print("QuickJS read the WOrS desktop files from the standalone VirtIO boot disk.")
        if args.mlibc:
            print("The standalone guest ran the statically linked mlibc program to completion.")
        if args.glib:
            print("The standalone guest ran the GLib event loop, thread, and encoding test to completion.")
        if args.native_browser:
            print("Native WPE rendered JavaScript-generated DOM and CSS, then changed the guest framebuffer in response to keyboard input.")
        if args.network and args.host_core:
            print("The standalone host served the WOrS desktop files and host info over TCP.")
        if args.state_disk:
            print("A file the host saved on the state disk came back after a reboot.")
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
        asset_path = "::/runtime/dist/Standalone Test Asset.html"
        subprocess.run(["mcopy", "-i", scratch, asset, asset_path], check=True)
        fragment_asset(scratch, asset_path)
        if subprocess.check_output(["mtype", "-i", scratch, asset_path]) != asset.read_bytes():
            raise RuntimeError("Fragmented FAT32 scratch file does not match its original contents")
        reboot = work / "reboot"
        reboot.mkdir()
        try:
            smoke_test(args, work, scratch)
            smoke_test(args, reboot, scratch, reboot=True)
            persisted = subprocess.check_output(["mtype", "-i", scratch, "::/STATE.BIN"])
            expected = STATE.replace(b"\x00", b"\x01", 1)
            if persisted != expected:
                raise RuntimeError(f"Unexpected data in persisted FAT32 file: {persisted!r}")
        finally:
            for pattern in ("*.log", "framebuffer*.ppm"):
                for source in work.glob(pattern):
                    shutil.copyfile(source, args.artifacts / source.name)
            for source in reboot.glob("*.log"):
                shutil.copyfile(source, args.artifacts / f"reboot-{source.name}")
    print("WOrS verified timer, keyboard, pointer, and framebuffer output. A FAT32 file update survived a cold reboot.")


if __name__ == "__main__":
    main()
