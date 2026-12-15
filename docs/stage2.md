# Stage 2: WOrS without a Linux distribution (experimental)

[The roadmap](roadmap.md) drops Linux in three stages. This is the first working prototype of stage 2: **the Linux kernel as a driver layer, and nothing else from Linux**. No Debian userland, no systemd, no shell, no Python, no live-boot. The Debian ISO (`boot/build.sh`) is still the image that ships; this one is built and boot-tested beside it.

## What's in the image

One file, `wors.efi`, which UEFI firmware boots directly, on a disk image with a single EFI partition (`wors-stage2.img`). Inside it:

| Part | What | From |
| --- | --- | --- |
| Kernel | Linux, Debian's generic `linux-image-amd64` | Debian |
| `/init` | [`boot/stage2/init.c`](../boot/stage2/init.c): about 300 lines of C, static. Mounts `/proc`, `/sys`, `/dev`, `/run`, `/tmp`, brings up loopback, starts udevd, seatd, the host and the kiosk, restarts them if they stop, powers off or reboots on request | WOrS |
| The host | [`boot/stage2/host/wors-host.js`](../boot/stage2/host/wors-host.js), the host API in JavaScript, run by `wors-qjs` ([`main.c`](../boot/stage2/host/main.c)): QuickJS-ng plus `listen`, `accept` and `uname`, about 150 lines of C, static | WOrS, QuickJS-ng |
| Kiosk | cage (a one-window Wayland compositor, drawing with pixman) running Chromium | Debian, copied with their libraries |
| Devices | systemd-udevd and udevadm (only these two binaries), to load drivers and set device permissions; seatd, so the kiosk runs as `user`, not root | Debian |
| Data | Kernel modules (graphics, input, USB, storage, virtio, Ethernet), fonts, keyboard layouts, udev rules, certificates | Debian |
| WOrS | The same files the ISO serves from `/opt/wors` | WOrS |

Everything lives in RAM, unpacked from the initramfs at boot.

### Why cage and Chromium, not Chromium or WPE straight on DRM/KMS

- **Chromium can't draw on DRM/KMS by itself** outside Chrome OS. Its `ozone=drm` backend isn't in Debian's (or most distributions') builds, and building Chromium is hours of CI per change. A compositor in between is the price of an unmodified Chromium.
- **WPE WebKit with cog's DRM backend** would remove the compositor, but WOrS is developed and tested on Chromium (service workers, IndexedDB, the WOrS Unchained extension the Browser needs), and switching engines is its own project. The roadmap keeps it as a later option.
- **cage is the smallest compositor that does the job** (Chromium full screen, input, VT switching), it's what the Debian image already runs, and it needs no GPU: `WLR_RENDERER=pixman` draws in software, so it works on any display the kernel can drive, including QEMU's.

So the simplest path that works without a distribution is: copy cage and Chromium out of Debian with exactly the libraries `ldd` says they need, and start them from a tiny init.

## What's left of Linux

- **The kernel**, with the drivers as modules. That's the point of stage 2.
- **udevd**: it reads the kernel's device events, loads the right modules and gives `/dev/dri` and `/dev/input` their group. A JavaScript replacement (read `/sys`, `modprobe` by modalias) is possible, but udevd is two files.
- **seatd** (one small binary): hands the screen and input devices to the kiosk without running it as root.
- **glibc and the shared libraries** Chromium and cage link against (about 140 of them), and their data: fonts, fontconfig, xkb keyboard layouts, libinput quirks.
- **The `user` and group files** (`/etc/passwd`, `/etc/group`) that udev rules and Chromium expect.

No shell is in the image at all. `init`, `wors-qjs` and the host are the only code written for it.

## What's missing compared to the Debian ISO

These are stubbed. The host says so honestly, so WOrS hides the features (`/_host/info` has `"update": false, "storage": false, "network": false`):

| Feature | Debian ISO | Stage 2 |
| --- | --- | --- |
| Keeping files across reboots | live-boot persistence, set up from Settings > Storage | **None.** Files live in RAM. `GET /_host/storage` says so (`live: true`, `persistent: false`, no options), and `enable` is 404. Making a partition needs partitioning and `mkfs.ext4`, and live-boot's overlay needs a replacement |
| Wi-Fi | NetworkManager | **None.** `/_host/network/wifi`, `connect`, `disconnect` and `forget` answer 501. Needs wpa_supplicant (or iwd), firmware and a DHCP client |
| Wired network | NetworkManager, DHCP | **Not configured.** The card is detected and `GET /_host/network` reports it, but nothing asks for an address, so there's no internet. Needs a DHCP client (a few hundred lines of JavaScript on a raw socket, or udhcpc) |
| Updates | Downloads a release from GitHub | **501.** The host has no TLS. Needs an HTTPS client in the host, or Chromium to download the release and hand it over |
| Power button | systemd-logind | **Ignored.** `/_host/poweroff` and `reboot` work; the ACPI button isn't watched yet |
| Firmware for GPUs and Wi-Fi cards | `firmware-*` packages | Not included. Fine in QEMU and on hardware that needs none; Intel and AMD GPUs may fall back to a basic framebuffer |
| Sound | PipeWire | None |
| BIOS (non-UEFI) PCs | ISOLINUX | UEFI only |

## Size and boot time

Both images measured back to back with [`boot/stage2/test-boot.py`](../boot/stage2/test-boot.py) `--compare`, in QEMU with KVM (2 CPUs, 3 GB, virtio-vga, 1280x800), on the same machine. The Debian ISO is the last one CI built on `main` (December 12, 2026). "WOrS on screen" is the moment the screen first shows what it then keeps showing, the WOrS sign-in screen in both cases, timed from the moment QEMU starts, firmware included.

| | Debian ISO (stage 1) | Stage 2 |
| --- | --- | --- |
| Image | 1,003 MB (`wors.iso`) | 211 MB (`wors-stage2.img`) |
| WOrS on screen | 37.1 s | 6.1 s |
| Kernel start to WOrS asking the host for `/_host/info` | | 2.2 s |
| Power off from WOrS to the machine off | | 1.8 s |

The stage-2 image boots with UEFI (OVMF) and the ISO with QEMU's BIOS (SeaBIOS), which is the ISO test's setup, so the firmware differs. Without KVM (CI runners without it), everything is a few times slower. CI repeats the measurement on every change to `boot/stage2/` and puts it in the job summary.

Where the 211 MB goes (`out/stage2/sizes.txt`), uncompressed, then compressed with zstd into a 182 MB initramfs:

| | Uncompressed |
| --- | --- |
| Chromium | 364 MB |
| Kernel modules | 160 MB |
| Shared libraries | 58 MB |
| WOrS | 7 MB |
| The host (`wors-qjs` 2.3 MB, `wors-host.js` 26 KB) | 2.4 MB |
| `init` | 0.7 MB |
| Kernel | 8 MB |

The obvious next cuts: kernel modules (most are drivers for hardware a WOrS machine won't have) and Chromium's own bundled libraries.

![The stage-2 image after signing in: the WOrS desktop](stage2-desktop.png)

## Building and testing it

```sh
docker run --rm -v "$PWD:/src" -w /src debian:bookworm bash boot/stage2/build.sh
python3 boot/stage2/test-boot.py out/stage2/wors-stage2.img out/stage2/screens [--compare out/wors.iso]
```

Or without the disk image: `qemu-system-x86_64 -m 3072 -kernel out/stage2/vmlinuz -initrd out/stage2/initrd.zst -append console=ttyS0 -device virtio-vga`.

The host on its own, against the conformance suite ([`host-api.md`](host-api.md)):

```sh
sh boot/stage2/host/build.sh out/stage2/build
WORS_HOST_FAKE=1 WORS_PORT=8090 WORS_ROOT=. out/stage2/build/wors-qjs boot/stage2/host/wors-host.js &
node tests/host-api/run.mjs --base http://127.0.0.1:8090
```

Booting with `wors.fake=1` on the kernel command line starts the host in test mode.
