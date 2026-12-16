#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 4 ]]; then
    echo "Usage: bash metal/browser/text/build.sh SOURCE_ARCHIVES GLIB_SYSROOT CXX_RUNTIME OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
archives="$(realpath "$1")"
glib="$(realpath "$2")"
cxx="$(realpath "$3")"
mkdir -p "$4"
output="$(cd "$4" && pwd)"
printf '%s  %s\n' \
    588e431f77327c39031ffbb8843c0e3bc122c211374485fa87dc5f3faff24061 "$archives/icu4c-77_1-src.tgz" \
    0550350666d427c74daeb85d5ac7bb353acba5f76956395995311a9c6f063289 "$archives/freetype-2.13.3.tar.xz" \
    480b6d25014169300669aa1fc39fb356c142d5028324ea52b3a27648b9beaad8 "$archives/harfbuzz-10.4.0.tar.xz" |
    sha256sum --check
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
sysroot="$work/sysroot"
cp -a "$glib" "$sysroot"
cp -a "$cxx/usr/." "$sysroot/usr/"
linker="$work/wors.ld"
cp "$port/../mlibc/user.ld" "$linker"
for archive in icu4c-77_1-src.tgz freetype-2.13.3.tar.xz harfbuzz-10.4.0.tar.xz; do
    tar -xf "$archives/$archive" -C "$work"
done

mkdir "$work/icu-host" "$work/icu-target"
(
    cd "$work/icu-host"
    CC=clang CXX=clang++ "$work/icu/source/configure" --disable-tests --disable-samples --disable-extras
    make -j4
)
(
    cd "$work/icu-target"
    export CC='clang --target=x86_64-unknown-none-elf'
    export CXX='clang++ --target=x86_64-unknown-none-elf'
    export CFLAGS="--sysroot=$sysroot -D__wors__ -D_GNU_SOURCE -isystem $sysroot/usr/include -O2 -fPIC -mcmodel=large"
    export CXXFLAGS="-isystem $sysroot/usr/include/c++/v1 $CFLAGS -D_LIBCPP_PROVIDES_DEFAULT_RUNE_TABLE"
    export LDFLAGS="-fuse-ld=lld -nostdlib -static -Wl,-T,$linker -Wl,-u,frg_panic $sysroot/usr/lib/crt1.o -L$sysroot/usr/lib"
    export LIBS="-lc++ -lc++abi -lunwind -lc"
    # Use ICU's GNU ELF make rules with the WOrS compiler target and sysroot.
    export icu_cv_host_frag=mh-linux
    "$work/icu/source/configure" --build=x86_64-pc-linux-gnu --host=x86_64-unknown-none \
        --prefix=/usr --with-cross-build="$work/icu-host" --with-data-packaging=static \
        --disable-shared --enable-static --disable-tests --disable-samples --disable-extras --disable-tools
    make -j4
    make install DESTDIR="$sysroot"
)

cmake -S "$work/freetype-2.13.3" -B "$work/freetype-build" -G Ninja \
    -DCMAKE_TOOLCHAIN_FILE="$port/../cxx/clang-toolchain.cmake" -DWORS_SYSROOT="$sysroot" \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr -DCMAKE_INSTALL_LIBDIR=lib \
    -DBUILD_SHARED_LIBS=OFF -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_PNG=ON \
    -DFT_DISABLE_BROTLI=ON -DFT_DISABLE_BZIP2=ON -DFT_REQUIRE_ZLIB=ON
cmake --build "$work/freetype-build" --parallel 4
DESTDIR="$sysroot" cmake --install "$work/freetype-build"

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
c_args = ['--sysroot=$sysroot', '-isystem', '$sysroot/usr/include', '-D__wors__', '-D_GNU_SOURCE', '-fPIC', '-mcmodel=large']
cpp_args = ['--sysroot=$sysroot', '-isystem', '$sysroot/usr/include/c++/v1', '-isystem', '$sysroot/usr/include', '-D__wors__', '-D_GNU_SOURCE', '-D_LIBCPP_PROVIDES_DEFAULT_RUNE_TABLE', '-fPIC', '-mcmodel=large']
c_link_args = ['-fuse-ld=lld', '-nostdlib', '-static', '-Wl,-T,$linker', '-Wl,-u,frg_panic', '$sysroot/usr/lib/crt1.o', '-L$sysroot/usr/lib', '-lc']
cpp_link_args = ['-fuse-ld=lld', '-nostdlib', '-static', '-Wl,-T,$linker', '-Wl,-u,frg_panic', '$sysroot/usr/lib/crt1.o', '-L$sysroot/usr/lib', '-lc++', '-lc++abi', '-lunwind', '-lc']
EOF
meson setup "$work/harfbuzz-build" "$work/harfbuzz-10.4.0" --cross-file "$work/wors.ini" --wrap-mode=nodownload \
    --prefix=/usr --libdir=lib -Ddefault_library=static -Dbuildtype=release \
    -Dicu=enabled -Dfreetype=enabled -Dglib=enabled -Dgobject=disabled \
    -Dcairo=disabled -Dchafa=disabled -Dtests=disabled -Ddocs=disabled -Dutilities=disabled -Dintrospection=disabled
meson compile -C "$work/harfbuzz-build" -j 4
DESTDIR="$sysroot" meson install -C "$work/harfbuzz-build" --no-rebuild

clang++ --target=x86_64-unknown-none-elf --sysroot="$sysroot" \
    -isystem "$sysroot/usr/include/c++/v1" -isystem "$sysroot/usr/include" \
    -isystem "$sysroot/usr/include/freetype2" -isystem "$sysroot/usr/include/harfbuzz" \
    -D__wors__ -D_GNU_SOURCE -D_LIBCPP_PROVIDES_DEFAULT_RUNE_TABLE -DU_STATIC_IMPLEMENTATION \
    -fPIC -mcmodel=large -std=c++23 -c "$port/smoke.cpp" -o "$work/smoke.o"
lib="$sysroot/usr/lib"
ld.lld -static -z max-page-size=4096 -T "$linker" -u frg_panic -L "$lib" \
    "$lib/crt1.o" "$work/smoke.o" --start-group \
    -lharfbuzz-icu -lharfbuzz -lfreetype -licui18n -licuuc -licudata -lz -lglib-2.0 -liconv -lintl -lpcre2-8 \
    -lc++ -lc++abi -lunwind -lc --end-group -o "$work/text-smoke.elf"
mkdir -p "$output/sysroot"
cp -a "$sysroot/." "$output/sysroot/"
cp "$work/text-smoke.elf" "$output/"
