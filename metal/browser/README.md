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
with Clang available and `WORS_SYSROOT` pointing to the target libraries
and headers.

```sh
patch -d /path/to/wpewebkit-2.54.0 -p1 < metal/browser/wpe-2.54-wors.patch
mkdir -p .cache/wpe-wors-tools
cc -std=gnu99 -O2 /path/to/wpewebkit-2.54.0/Source/ThirdParty/unifdef/unifdef.c \
  -o .cache/wpe-wors-tools/unifdef
cmake -S /path/to/wpewebkit-2.54.0 -B .cache/wpe-wors -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DPORT=WPE -DUSE_HEADER_MAPS=OFF \
  -DCMAKE_TOOLCHAIN_FILE="$PWD/metal/browser/cxx/clang-toolchain.cmake" \
  -DWORS_SYSROOT=/path/to/wors-sysroot \
  -DENABLE_JIT=OFF -DENABLE_WEBASSEMBLY=OFF -DENABLE_SAMPLING_PROFILER=OFF -DUSE_SYSTEM_MALLOC=ON \
  -DENABLE_WPE_LEGACY_API=OFF -DENABLE_WPE_PLATFORM_DRM=OFF \
  -DENABLE_WPE_PLATFORM_WAYLAND=OFF -DENABLE_INTROSPECTION=OFF -DENABLE_DOCUMENTATION=OFF \
  -DENABLE_JOURNALD_LOG=OFF -DENABLE_VIDEO=OFF -DENABLE_WEB_AUDIO=OFF -DENABLE_MEDIA_STREAM=OFF \
  -DENABLE_WEB_CODECS=OFF -DUSE_GSTREAMER=OFF -DENABLE_SPELLCHECK=OFF -DENABLE_XSLT=OFF \
  -DENABLE_SPEECH_SYNTHESIS=OFF -DENABLE_GAMEPAD=OFF -DENABLE_WEBGL=OFF -DENABLE_WEBDRIVER=OFF \
  -DUSE_ATK=OFF -DUSE_AVIF=OFF -DUSE_LCMS=OFF -DUSE_JPEGXL=OFF -DUSE_WOFF2=OFF \
  -DUSE_LIBHYPHEN=OFF -DUSE_LIBBACKTRACE=OFF -DUSE_SYSPROF_CAPTURE=OFF -DUSE_SYSTEM_UNIFDEF=ON \
  -DUNIFDEF_EXECUTABLE="$PWD/.cache/wpe-wors-tools/unifdef" -DUSE_GBM=OFF -DUSE_LIBDRM=OFF
cmake --build .cache/wpe-wors --target WebKit --parallel 4
```

The CMake toolchain selects freestanding x86-64 and restricts target dependency
lookups to the WOrS sysroot. The WPE engine test currently runs on Linux. The
standalone guest runs the framebuffer adapter compiled against the WOrS ABI.
The cross-configure recognizes WOrS and finds the native GLib, HarfBuzz,
ICU, JPEG, Epoxy, LibGcrypt, libsoup, LibTASN1, libxkbcommon, libxml2,
PNG, SQLite, WebP, Fontconfig and Expat packages in the target sysroot. The initial native
build uses the low-level JavaScript interpreter and disables the optional
sampling profiler and JIT while native machine-context support is developed.
The full WPE configuration succeeds with these options. WebKit is built as
a static library for WOrS, with headless WPEPlatform support enabled.

## Software-only engine

WPE WebKit 2.54 can run WOrS with no OpenGL, no JIT, and no executable memory.
Stock WPE opens an EGL display in every web process and crashes when it can't.
`wpe-2.54-software-only.patch` opens it only when hardware acceleration is on,
as the GTK port already does, and adds the `WPE_SOFTWARE_ONLY` environment
variable, which turns acceleration off. It also fixes two build errors that
appear with video or libdrm disabled.

```sh
patch -d /path/to/wpewebkit-2.54.0 -p1 < metal/browser/wpe-2.54-software-only.patch
cmake -C metal/browser/wpe-software-only.cmake -S /path/to/wpewebkit-2.54.0 \
  -B .cache/wpe-software -G Ninja -DPORT=WPE -DCMAKE_BUILD_TYPE=Release
```

Measured on Linux (Debian 13, Clang 19) with a small headless WPEPlatform
browser and every EGL driver hidden: WOrS passed the engine probe's boot test,
5 of 5, including the reload and the restart. The desktop appeared in 6.8 s,
the browser's processes used 255 MB, every frame arrived in shared memory, and
the web process had no anonymous executable memory. It has not run on the WOrS
kernel. Epoxy is still linked, but no EGL or GLES library is loaded, so Mesa
isn't needed for a first boot.

Video, audio, WebGL, AVIF, and accessibility are off for a first boot only.
WOrS uses Web Audio, so it has to come back.

[os-calls.md](os-calls.md) lists what this build asks of the kernel, measured.

`linux-test` holds the programs behind those results:

- `browser.c`: the small headless browser. With `MINI_LIBEXEC` set to the folder
  that holds `WPEWebProcess`, it starts WebKit's processes itself through
  `WPEProcessManager`.
- `host-connect.c`: a preloaded library that stands in for the WOrS libc and
  sends every TCP connection to the host at `WORS_HOST_SOCKET`.
- `host.mjs`: stands in for the JavaScript host, and opens loopback connections
  only.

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

The native process-launch fixture checks argument passing and exit status
collection for two independently scheduled child executables:

```sh
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-process.img . \
    --user-program .cache/metal/mlibc/process-parent.elf \
    --auxiliary-program .cache/metal/mlibc/process-child.elf
python3 metal/test-boot.py .cache/metal/wors-process.img .cache/metal/process-smoke \
    --packaged-assets --program-marker WORS_PROCESS_SPAWN_PASSED
```

The IPC fixture verifies connected UNIX packet sockets, scatter/gather
messages, shared-memory and socket descriptor transfer, and cross-process
poll wakeups. Shared mappings remain valid after the original descriptor
has been closed.

```sh
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-socket.img . \
    --user-program .cache/metal/mlibc/socket-parent.elf \
    --auxiliary-program .cache/metal/mlibc/socket-child.elf
python3 metal/test-boot.py .cache/metal/wors-socket.img .cache/metal/socket-smoke \
    --packaged-assets --program-marker WORS_PROCESS_SOCKET_PASSED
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

The GLib fixture reads a file through GLib and GIO, checks the boot mount,
converts Latin-1 to UTF-8 in a GLib thread, and runs a timed source through
the GLib main loop. The build exports the GLib, GIO, GObject, GModule,
and GThread development files in its output sysroot. It uses the mlibc
sysroot from above and requires GNU Make, pkg-config, bzip2, XZ, unzip,
and the same Clang and Meson toolchain.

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

## Build the C++ runtime

Use LLVM 20.1.8 with CMake and the same Clang toolchain. The fixture links
libc++, libc++abi, libunwind, and freestanding compiler-rt builtins. It
exercises C++ strings, containers, a thread, and 128-bit arithmetic in the guest.

```sh
git clone --depth 1 --filter=blob:none --sparse --branch llvmorg-20.1.8 \
    https://github.com/llvm/llvm-project.git .cache/metal/llvm
git -C .cache/metal/llvm sparse-checkout set cmake runtimes llvm/cmake libc libcxx libcxxabi libunwind compiler-rt
bash metal/browser/cxx/build.sh .cache/metal/llvm .cache/metal/mlibc/sysroot .cache/metal/cxx
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-cxx.img . \
    --user-program .cache/metal/cxx/cxx-smoke.elf
python3 metal/test-boot.py .cache/metal/wors-cxx.img .cache/metal/cxx-smoke \
    --packaged-assets --program-marker WORS_CXX_SMOKE_PASSED
```

## Build the text libraries

The text SDK combines the WOrS GLib sysroot and C++ runtime with ICU 77.1,
FreeType 2.13.3, and HarfBuzz 10.4.0. The guest fixture checks case
conversion, Swedish collation, HarfBuzz’s ICU integration, and FreeType
initialization.

```sh
mkdir -p .cache/metal/text-archives
curl -fL https://github.com/unicode-org/icu/releases/download/release-77-1/icu4c-77_1-src.tgz \
    -o .cache/metal/text-archives/icu4c-77_1-src.tgz
curl -fL https://download.savannah.gnu.org/releases/freetype/freetype-2.13.3.tar.xz \
    -o .cache/metal/text-archives/freetype-2.13.3.tar.xz
curl -fL https://github.com/harfbuzz/harfbuzz/releases/download/10.4.0/harfbuzz-10.4.0.tar.xz \
    -o .cache/metal/text-archives/harfbuzz-10.4.0.tar.xz
bash metal/browser/text/build.sh .cache/metal/text-archives .cache/metal/glib/sysroot \
    .cache/metal/cxx .cache/metal/text
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-text.img . \
    --user-program .cache/metal/text/text-smoke.elf
python3 metal/test-boot.py .cache/metal/wors-text.img .cache/metal/text-smoke \
    --packaged-assets --program-marker WORS_TEXT_SMOKE_PASSED
```

## Build the cryptography libraries

Libgpg-error 1.55 uses the lock layout emitted by its upstream generator in
the mlibc guest. LibGcrypt 1.11.1 uses mlibc's native `getentropy()` path.
The fixture verifies the lock initializer against a native pthread mutex,
checks a known SHA-256 digest and requests strong random bytes twice.

```sh
mkdir -p .cache/metal/crypto-archives
curl -fL https://gnupg.org/ftp/gcrypt/libgpg-error/libgpg-error-1.55.tar.bz2 \
    -o .cache/metal/crypto-archives/libgpg-error-1.55.tar.bz2
curl -fL https://gnupg.org/ftp/gcrypt/libgcrypt/libgcrypt-1.11.1.tar.bz2 \
    -o .cache/metal/crypto-archives/libgcrypt-1.11.1.tar.bz2
bash metal/browser/crypto/build.sh .cache/metal/crypto-archives .cache/metal/mlibc/sysroot .cache/metal/crypto
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-crypto.img . \
    --user-program .cache/metal/crypto/crypto-smoke.elf
python3 metal/test-boot.py .cache/metal/wors-crypto.img .cache/metal/crypto-smoke \
    --packaged-assets --cpu max --program-marker WORS_CRYPTO_SMOKE_PASSED
```

## Build the remaining WPE dependencies

The next SDK adds the image codecs, EGL headers and Epoxy, XML and database
libraries, HTTP/2 and libsoup, keyboard handling, and Fontconfig. It combines
the text and cryptography sysroots with the current mlibc headers and libraries.
The initial libsoup build uses its GLib TLS interface; a native TLS backend
is still needed for HTTPS.

```sh
bash metal/browser/deps/fetch.sh .cache/metal/wpe-archives
bash metal/browser/deps/build.sh .cache/metal/wpe-archives \
    .cache/metal/text/sysroot .cache/metal/crypto/sysroot .cache/metal/mlibc/sysroot .cache/metal/wpe-deps
```

## Boot JavaScriptCore directly

The JavaScriptCore fixture statically links WebKit 2.54.0 and the native
runtime. WOrS provides the thread suspension and saved-register API used by
WebKit's garbage collector. The fixture evaluates JavaScript and ICU-backed
collation in the guest.

```sh
curl -fL https://wpewebkit.org/releases/wpewebkit-2.54.0.tar.xz \
    -o .cache/metal/wpewebkit-2.54.0.tar.xz
bash metal/browser/jsc/build.sh .cache/metal/wpewebkit-2.54.0.tar.xz \
    .cache/metal/wpe-deps/sysroot .cache/metal/jsc
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-jsc.img . \
    --user-program .cache/metal/jsc/jsc-smoke.elf
python3 metal/test-boot.py .cache/metal/wors-jsc.img .cache/metal/jsc-smoke \
    --packaged-assets --cpu max --program-marker WORS_JSC_SMOKE_PASSED
```

## Package browser fonts

Native Fontconfig reads a minimal configuration and the DejaVu font files from
the guest's boot volume. Supply the matching font license along with the font
directory. Fontconfig can discover and use these fonts with its in-memory cache
when the FAT filesystem is read-only.

On a Debian build host with `fonts-dejavu-core` installed:

```sh
bash metal/browser/runtime-root.sh /usr/share/fonts/truetype/dejavu \
    /usr/share/doc/fonts-dejavu-core/copyright .cache/metal/browser-root
```

Pass `--guest-root .cache/metal/browser-root` to `metal/make-image.sh` so the
font configuration and font files are available at their native guest paths.

## Build and exercise native WPE

The WPE port statically links the browser, WebProcess, and NetworkProcess
against the WOrS SDK. It uses the WPE headless view, software Skia rendering,
native process launch, and a shared-memory framebuffer transport.

```sh
bash metal/browser/build.sh .cache/metal/wpewebkit-2.54.0.tar.xz \
    .cache/metal/wpe-deps/sysroot .cache/metal/wpe-browser
bash metal/make-image.sh .cache/metal/runtime.efi .cache/metal/wors-browser.img . \
    --user-program .cache/metal/wpe-browser/wors-browser.elf \
    --auxiliary-program .cache/metal/wpe-browser/WPEWebProcess \
    --auxiliary-program .cache/metal/wpe-browser/WPENetworkProcess \
    --guest-root .cache/metal/browser-root
python3 metal/test-boot.py .cache/metal/wors-browser.img .cache/metal/browser-smoke \
    --packaged-assets --cpu max --memory 1024 --native-browser
```

The test requires the browser to execute JavaScript that creates a styled DOM
element, present its pixels to the native framebuffer, and change the pixels
in response to a keyboard event delivered by QEMU.
