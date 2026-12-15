#!/usr/bin/env python3
"""Boot the standalone x86-64 image and check input, video, and persistent storage."""

import argparse
import datetime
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
CLOCK = "WORS_METAL: UTC milliseconds "
QUEUE = "WORS_METAL: block queue size "
JS = "WORS_METAL: QuickJS evaluated JavaScript"
STORED = "WORS_METAL: storage write verified"
PERSISTED = "WORS_METAL: storage survived reboot"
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
            return reply["return"]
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


def check_boot(work, storage_marker, quickjs):
    serial_path = work / "serial.log"
    boot_log = serial_path.read_text(errors="replace")
    markers = [line for line in boot_log.splitlines() if line.startswith("WORS_METAL:")]
    before_clock = [EXITED, STACK, MEMORY, CPU, HEAP, PAINTED, TIMER]
    after_clock = [JS, QUEUE, storage_marker, READY] if quickjs else [QUEUE, storage_marker, READY]
    clock_index = len(before_clock)
    queue_index = clock_index + 1 + after_clock.index(QUEUE)
    if (len(markers) != clock_index + 1 + len(after_clock) or markers[:clock_index] != before_clock or
            not markers[clock_index].startswith(CLOCK) or not markers[queue_index].startswith(QUEUE) or
            [marker for index, marker in enumerate(markers[clock_index + 1:], clock_index + 1)
             if index != queue_index] != [marker for marker in after_clock if marker != QUEUE]):
        raise RuntimeError(f"Unexpected boot marker sequence: {markers}")
    epoch_ms = int(markers[clock_index].removeprefix(CLOCK))
    expected_ms = int(RTC_START.timestamp()) * 1000
    if not expected_ms <= epoch_ms <= expected_ms + 45_000:
        raise RuntimeError(f"Guest RTC time {epoch_ms} did not match the configured QEMU UTC clock")
    return int(markers[queue_index].removeprefix(QUEUE))


def check_queue(stream, guest_size):
    """The guest must drive the queue at the size QEMU itself reports."""
    status = qmp_command(stream, "x-query-virtio-queue-status",
                         {"path": "/machine/peripheral/scratch-disk/virtio-backend", "queue": 0})
    if status["vring-num"] != guest_size:
        raise RuntimeError(f"Guest used a {guest_size}-entry queue, QEMU has {status['vring-num']}")
    if status["used-idx"] == 0:
        raise RuntimeError("QEMU completed no block requests on the guest's queue")


def check_display_and_keyboard(stream, process, work):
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


def smoke_test(args, work, scratch, queue_size, reboot=False):
    vars_path = work / "vars.fd"
    shutil.copyfile(args.ovmf_vars, vars_path)
    qmp = work / "qmp.sock"
    serial_path = work / "serial.log"
    command = [
        "qemu-system-x86_64", "-machine", f"{args.machine},accel=tcg", "-m", "256",
        "-drive", f"if=pflash,format=raw,readonly=on,file={args.ovmf_code}",
        "-drive", f"if=pflash,format=raw,file={vars_path}",
        "-drive", f"if=ide,format=raw,snapshot=on,file={args.image.resolve()}",
        "-drive", f"if=none,format=raw,id=scratch,file={scratch}",
        "-device", f"virtio-blk-pci,id=scratch-disk,drive=scratch,disable-modern=on,"
        f"queue-size={queue_size}",
        "-boot", "order=c", "-vga", "std", "-display", "none", "-monitor", "none",
        "-serial", f"file:{serial_path}", "-qmp", f"unix:{qmp},server=on,wait=off",
        "-nic", "none", "-no-reboot",
        "-rtc", f"base={RTC_START:%Y-%m-%dT%H:%M:%S},clock=vm",
    ]
    with (work / "qemu.log").open("wb") as log, subprocess.Popen(command, stderr=log) as process:
        try:
            wait_for_marker(process, serial_path, READY, timeout=45)
            guest_size = check_boot(work, PERSISTED if reboot else STORED, args.quickjs)
            with socket.socket(socket.AF_UNIX) as sock:
                sock.settimeout(8)
                sock.connect(str(qmp))
                with sock.makefile("rwb") as stream:
                    greeting = json.loads(stream.readline())
                    if "QMP" not in greeting:
                        raise RuntimeError("QEMU did not open a QMP session")
                    qmp_command(stream, "qmp_capabilities")
                    check_queue(stream, guest_size)
                    if not reboot:
                        check_display_and_keyboard(stream, process, work)
            return guest_size
        finally:
            if process.poll() is None:
                process.kill()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--ovmf-code", type=Path, default=Path("/usr/share/OVMF/OVMF_CODE_4M.fd"))
    parser.add_argument("--ovmf-vars", type=Path, default=Path("/usr/share/OVMF/OVMF_VARS_4M.fd"))
    parser.add_argument("--machine", default="q35", help="QEMU machine type, such as pc-q35-10.0")
    parser.add_argument("--quickjs", action="store_true", help="require a JavaScript evaluation marker")
    parser.add_argument("--queue-sizes", default="1024,256",
                        help="VirtIO block queue sizes for the first and the cold-reboot boot")
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="wors-metal-") as temp:
        work = Path(temp)
        scratch = work / "scratch.img"
        with scratch.open("wb") as disk:
            disk.truncate(64 * 1024 * 1024)
        subprocess.run(["mformat", "-i", scratch, "-F", "::"], check=True)
        fixture = work / "state.bin"
        fixture.write_bytes(STATE)
        subprocess.run(["mcopy", "-i", scratch, fixture, "::/STATE.BIN"], check=True)
        reboot = work / "reboot"
        reboot.mkdir()
        requested = [int(size) for size in args.queue_sizes.split(",")]
        try:
            first_size = smoke_test(args, work, scratch, requested[0])
            reboot_size = smoke_test(args, reboot, scratch, requested[1], reboot=True)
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
    print("WOrS handled timer and keyboard events, drew the framebuffer, and verified a FAT32 file update across two cold boots "
          f"with VirtIO queues of {first_size} and {reboot_size} entries "
          f"(requested {requested[0]} and {requested[1]}).")


if __name__ == "__main__":
    main()
