# WPE WebKit on standalone WOrS

The browser adapter uses the WPEPlatform headless view and subscribes to
completed software frames. It converts WPE's ARGB8888 buffers to the RGBX
rows accepted by the WOrS framebuffer syscall. It checks the buffer length
and stride, clips to the display, and splits rows into syscall-sized spans.
The current presentation path expects opaque frames.

Run `bash metal/browser/test-wpe.sh` on a development system with WPE WebKit
2.54 or newer and its WPEPlatform headless headers. The test uses the actual
engine to run JavaScript, construct a DOM element, and render two exact CSS
colors. The standalone QEMU smoke test also compiles the guest side of the
adapter and checks both colors in the guest screenshot.

## Upstream cross-build

Apply `wpe-2.54-wors.patch` to the upstream WPE WebKit 2.54.0 source tree.
The patch adds a WOrS target to WebKit's CMake and platform checks. Configure
with Zig available and `WORS_SYSROOT` pointing to the target libraries and
headers.

```sh
patch -d /path/to/wpewebkit-2.54.0 -p1 < metal/browser/wpe-2.54-wors.patch
cmake -S /path/to/wpewebkit-2.54.0 -B .cache/wpe-wors -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DPORT=WPE \
  -DCMAKE_TOOLCHAIN_FILE="$PWD/metal/browser/wors-toolchain.cmake" \
  -DWORS_SYSROOT=/path/to/wors-sysroot \
  -DENABLE_WPE_LEGACY_API=OFF -DENABLE_WPE_PLATFORM_DRM=OFF \
  -DENABLE_WPE_PLATFORM_WAYLAND=OFF -DUSE_GBM=OFF -DUSE_LIBDRM=OFF
```

The CMake toolchain selects freestanding x86-64 and restricts target dependency
lookups to the WOrS sysroot. The WPE engine test currently runs on Linux. The
standalone guest runs the framebuffer adapter compiled against the WOrS ABI.
The current cross-configure recognizes the WOrS target and passes compiler
checks. It stops when WPE looks for target GLib 2.70 or newer. The kernel's
existing C syscall wrapper supplies the first libc services for the mlibc
port below.

## Build the WOrS mlibc sysroot

Use a Linux build environment with Clang, LLD, binutils, Meson, Ninja, and
Git. The build uses a verified mlibc 7.0.0 source archive and fetches the
dependencies pinned in that release. From the repository root:

```sh
mkdir -p .cache/metal
curl -fL https://codeload.github.com/managarm/mlibc/tar.gz/refs/tags/v7.0.0 \
    -o .cache/metal/mlibc-7.0.0.tar.gz
bash metal/browser/mlibc/build.sh .cache/metal/mlibc-7.0.0.tar.gz .cache/metal/mlibc
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-mlibc.img . \
    --user-program .cache/metal/mlibc/mlibc-smoke.elf
python3 metal/test-boot.py .cache/metal/wors-mlibc.img .cache/metal/mlibc-smoke \
    --packaged-assets --mlibc
```

Build `runtime.efi` with the QuickJS build in [the boot image
instructions](../README.md) before making the disk image. The guest test
checks memory allocation, console output, monotonic time, thread-local
storage across a scheduler yield, read-only file descriptors, and anonymous
memory mapping. The sysroot contains the static C library and headers.
The file APIs currently support regular files on the boot disk and basic
metadata. The mapping APIs support private anonymous mappings, including
protection changes and partial unmapping. The guest test also exercises
pthread creation and joining, condition-variable notifications, and
timed futex waits. It uses thread IDs scoped to each process.
The test also verifies pipe readiness, polling timeouts, and shared seek
positions through duplicate descriptors. The sysroot includes the BSD
resolver headers required by GIO. Native DNS still needs socket support.

## Boot GLib in the guest

The GLib fixture reads a file through GLib, converts Latin-1 to UTF-8 in a
GLib thread, and runs a timed source through the GLib main loop. The build
uses the mlibc sysroot from above and requires GNU Make, pkg-config, bzip2,
XZ, unzip, and the same Clang and Meson toolchain.

```sh
curl -fL https://download.gnome.org/sources/glib/2.86/glib-2.86.4.tar.xz \
    -o .cache/metal/glib-2.86.4.tar.xz
curl -fL https://ftp.gnu.org/gnu/libiconv/libiconv-1.18.tar.gz \
    -o .cache/metal/libiconv-1.18.tar.gz
bash metal/browser/glib/build.sh .cache/metal/glib-2.86.4.tar.xz \
    .cache/metal/libiconv-1.18.tar.gz .cache/metal/mlibc/sysroot .cache/metal/glib
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-glib.img . \
    --user-program .cache/metal/glib/glib-smoke.elf
python3 metal/test-boot.py .cache/metal/wors-glib.img .cache/metal/glib-smoke \
    --packaged-assets --glib
```
