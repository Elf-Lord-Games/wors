# Experimental WOrS boot image

This x86-64 image boots a freestanding Zig kernel through UEFI. The kernel owns
its stack, descriptor tables, page tables, and physical frame allocator. It
logs through COM1 and draws directly into the framebuffer. Periodic PIT
interrupts wake the kernel to poll QEMU's PS/2 keyboard. Press Space to invert
the colors and press it again to restore them.
The image is intended for QEMU with OVMF and standard VGA. The Linux-based
desktop ISO is built separately.

On Ubuntu, install Zig 0.16.0 and the `qemu-system-x86`, `ovmf`, `fdisk`, and
`mtools` packages. Build and test from the repository root.

```sh
mkdir -p .cache/metal
zig test metal/memory.zig
zig build-exe metal/boot.zig -target x86_64-uefi -O ReleaseSafe -femit-bin=.cache/metal/bootx64.efi
bash metal/make-image.sh .cache/metal/bootx64.efi .cache/metal/wors-metal.img
python3 metal/test-boot.py .cache/metal/wors-metal.img .cache/metal/smoke
```

The smoke test verifies the serial markers for the firmware handoff, memory,
heap, and timer. It sends Space events and checks the framebuffer colors. It
also attaches a temporary FAT32 disk via VirtIO. The kernel updates and flushes
a preallocated test file, reads it again after a fresh QEMU boot, and the host
checks its final contents. The guest also lists a nested directory and reads a
long-named asset across multiple clusters, including a name whose directory
records cross a sector boundary. Logs and screenshots are saved in the output
directory. Use `--ovmf-code` and `--ovmf-vars` for firmware outside the default
Ubuntu paths.

The QuickJS-NG host test exercises evaluation, relative ES module imports,
promise jobs, exceptions, and cleanup using the kernel heap. A second image
embeds the statically linked engine. The guest imports a module with top-level
`await`, checks a regular expression and the kernel's UTC clock, and retains
the module while the kernel loop delivers timer and keyboard events through a
bounded queue. The guest checks JavaScript `setTimeout` and `clearTimeout`
against the kernel's monotonic clock. Timer interrupts use a separate stack
while QuickJS waits for the block device. The trusted bootstrap script uses
`platform.files` to read and list the FAT32 fixture and `platform.system()` to
identify the guest as WOrS. The filesystem hooks are read-only. HTTP service
and the browser engine remain future work.

```sh
git clone --depth 1 --branch v0.18.0 https://github.com/quickjs-ng/quickjs .cache/metal/quickjs-ng
git clone --depth 1 --branch v1.2.5 https://github.com/ifduyue/musl .cache/metal/musl
bash metal/test-quickjs.sh .cache/metal/quickjs-ng
bash metal/build-quickjs.sh .cache/metal/quickjs-ng .cache/metal/musl
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-runtime.img
python3 metal/test-boot.py .cache/metal/wors-runtime.img .cache/metal/runtime-smoke --quickjs
```

To package the desktop and verify access from QuickJS, pass the Git checkout
that contains the desktop assets. The builder copies the committed shell and
app files from that checkout's `HEAD` into `/wors` on the EFI System Partition.
The test boots this image as the only VirtIO disk.

```sh
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-desktop.img .
python3 metal/test-boot.py .cache/metal/wors-desktop.img .cache/metal/desktop-smoke --packaged-assets
```

The runtime build uses GNU binutils. Distribute runtime images with the
QuickJS-NG and musl notices in `.cache/metal/runtime-build/`.

## Networking

The network stack is plain JavaScript in `net/`: Ethernet, ARP, IPv4 (no
fragments), ICMP echo, UDP, DHCP, TCP and an HTTP/1.1 `fetch`. The TCP has
listen and connect, retransmission with an RFC 6298 timer, fast retransmit,
slow start, flow control and an orderly close. It runs under Node with a
simulated network, including loss:

```sh
node --test metal/net/test/
```

Native code only moves frames. `virtio.zig` drives a legacy VirtIO queue,
`net.zig` the VirtIO network card. The runtime image starts the stack in its
own QuickJS runtime, `system/main.js`, which imports `wors:metal` for the
serial log, a microsecond clock, the boot settings and the card. Its heap is
`pool.zig`, a size-class allocator. The general-purpose kernel heap was too
slow for TCP. `pack-js.py` bundles `system/` and `net/` into the image. The
kernel calls the loop whenever it wakes and keeps polling while frames arrive.
It sleeps until the next timer tick after 20 ms without traffic.

Without boot settings the kernel asks DHCP for an address and makes no other
request. Settings come from QEMU's `fw_cfg` as JSON:

```sh
-netdev user,id=net0,hostfwd=tcp:127.0.0.1:8081-:8081
-device virtio-net-pci,netdev=net0,disable-modern=on
-fw_cfg name=opt/wors/config,file=config.json
```

```json
{"ping": "10.0.2.2", "fetch": "http://10.0.2.2:8000/blob", "serve": {"port": 8081, "bytes": 1048576}}
```

`ping` and `fetch` report the answer on the serial port. `serve` answers every
HTTP request on the port with a test pattern. The `--quickjs` boot test does all
three against a local server it starts. It checks the bytes both ways, then
boots again without settings and checks that no request reaches the server.
Failures are logged as status codes, such as `WORS_METAL: net: failed: 504 no
DHCP server answered`.

Measured in QEMU 10.0 with user-mode networking, 1 to 2 MiB transfers:

| | TCG (CI) | KVM |
|---|---|---|
| guest receives (`fetch`) | 1.3 to 4 MB/s | about 30 MB/s |
| guest sends (`serve`) | 1.7 to 2.9 MB/s | 16 to 18 MB/s |

Not done yet: DNS, TLS (`https` gives 501), IP fragments, lease renewal and
out-of-order TCP segments, which are dropped and resent. The card is polled,
not interrupt-driven.

## What standalone means for WOrS

The release target is a bootable system with its own kernel and userspace. It
must run the existing desktop, Terminal, Browser, and apps. Verify that files
survive a cold reboot, keyboard and mouse input work, the Browser can reach
external sites, and an update can be rolled back. Run those checks in QEMU and
on one reference machine before changing the default ISO.

Kernel work starts with memory ownership, interrupts, timers, and device I/O.
In parallel, test candidate browser engines against the existing shell and
measure the native services each port would need. Use the same `/_host`
conformance tests for the current and replacement hosts so the desktop keeps
the same API contract.

Native code provides hardware access and the runtime needed to start WOrS.
The desktop and user-facing applications stay HTML, CSS, and JavaScript, and
WOrS talks to the host through HTTP. The FAT32 test file exercises block
persistence. User files remain in WOrS's web filesystem.
