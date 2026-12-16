#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 4 ]]; then
    echo "Usage: bash metal/browser/glib/build.sh GLIB_ARCHIVE LIBICONV_ARCHIVE MLIBC_SYSROOT OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
glib="$(realpath "$1")"
iconv="$(realpath "$2")"
mlibc="$(realpath "$3")"
mkdir -p "$4"
output="$(cd "$4" && pwd)"
export MESON_PACKAGE_CACHE_DIR="$output/meson-package-cache"
mkdir -p "$MESON_PACKAGE_CACHE_DIR"
printf '%s  %s\n' \
    d4e2b5d791d5015ffd8c6971ad8e975a0a55c1a14926cdb25cf843ff00682260 "$glib" \
    3b08f5f4f9b4eb82f151a7040bfd6fe6c6fb922efe4b1659c66ea933276965e8 "$iconv" |
    sha256sum --check
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
sysroot="$work/sysroot"
cp -a "$mlibc" "$sysroot"
linker="$work/wors.ld"
cp "$port/../mlibc/user.ld" "$linker"
tar -xf "$iconv" -C "$work"
tar -xf "$glib" -C "$work"

(
    cd "$work/libiconv-1.18"
    export CC='clang --target=x86_64-unknown-none-elf'
    export CFLAGS="-O2 -fPIC --sysroot=$sysroot -isystem $sysroot/usr/include"
    export LDFLAGS="-fuse-ld=lld -nostdlib -static -Wl,-T,$linker -Wl,-u,frg_panic $sysroot/usr/lib/crt1.o -L$sysroot/usr/lib"
    export LIBS=-lc
    ./configure --build=x86_64-pc-linux-gnu --host=x86_64-unknown-none --prefix=/usr \
        --disable-shared --enable-static --disable-nls --disable-rpath
    make -j4 -C libcharset LDFLAGS=
    make -j4 -C lib LDFLAGS= CPPFLAGS="-I$PWD/libcharset/include"
    install -m644 lib/.libs/libiconv.a "$sysroot/usr/lib/"
    install -m644 include/iconv.h "$sysroot/usr/include/"
)

source="$work/glib-2.86.4"
build="$work/build"
(
    cd "$source"
    libffi_revision=83d0cfd00d7d37af4b4349511d29f1f0512621b3
    sed -i "s/^revision=.*/revision=$libffi_revision/" subprojects/libffi.wrap
    meson subprojects download libffi
    test "$(git -C subprojects/libffi rev-parse HEAD)" = "$libffi_revision"
    sed -i "s/\['darwin', 'ios', 'linux', 'android'\]/['darwin', 'ios', 'linux', 'android', 'wors']/" \
        subprojects/libffi/meson.build
)

cat > "$work/wors.ini" <<EOF
[binaries]
c = ['clang', '--target=x86_64-unknown-none-elf']
cpp = ['clang++', '--target=x86_64-unknown-none-elf']
ar = 'ar'
strip = 'strip'
pkg-config = 'pkg-config'

[host_machine]
system = 'wors'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'

[properties]
needs_exe_wrapper = true
sys_root = '$sysroot'
pkg_config_libdir = ['$sysroot/usr/lib/pkgconfig', '$sysroot/usr/share/pkgconfig']

[built-in options]
c_args = ['--sysroot=$sysroot', '-isystem', '$sysroot/usr/include', '-fPIC', '-mcmodel=large']
cpp_args = ['--sysroot=$sysroot', '-isystem', '$sysroot/usr/include', '-fPIC', '-mcmodel=large']
c_link_args = ['-fuse-ld=lld', '-nostdlib', '-static', '-Wl,-T,$linker', '-Wl,-u,frg_panic', '$sysroot/usr/lib/crt1.o', '-L$sysroot/usr/lib', '-lc']
cpp_link_args = ['-fuse-ld=lld', '-nostdlib', '-static', '-Wl,-T,$linker', '-Wl,-u,frg_panic', '$sysroot/usr/lib/crt1.o', '-L$sysroot/usr/lib', '-lc']
EOF
meson setup "$build" "$source" --cross-file "$work/wors.ini" \
    --prefix=/usr --libdir=lib -Ddefault_library=static -Dbuildtype=release \
    -Dtests=false -Dintrospection=disabled -Dnls=disabled -Dlibmount=disabled \
    -Dselinux=disabled -Dxattr=false -Dlibelf=disabled -Dsysprof=disabled
# Static archives do not build their link dependencies automatically.
ninja -C "$build" glib/libglib-2.0.a \
    subprojects/pcre2-10.44/libpcre2-8.a subprojects/proxy-libintl/libintl.a

clang --target=x86_64-unknown-none-elf --sysroot="$sysroot" -isystem "$sysroot/usr/include" \
    -I"$source/glib" -I"$build/glib" -I"$source" -I"$build" -fPIC \
    -c "$port/smoke.c" -o "$work/smoke.o"
ld.lld -static -z max-page-size=4096 -T "$linker" -u frg_panic \
    "$sysroot/usr/lib/crt1.o" "$work/smoke.o" "$build/glib/libglib-2.0.a" \
    "$build/subprojects/pcre2-10.44/libpcre2-8.a" "$build/subprojects/proxy-libintl/libintl.a" \
    "$sysroot/usr/lib/libiconv.a" "$sysroot/usr/lib/libc.a" \
    -o "$output/glib-smoke.elf"
