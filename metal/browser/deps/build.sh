#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 5 ]]; then
    echo "Usage: bash metal/browser/deps/build.sh SOURCE_ARCHIVES TEXT_SYSROOT CRYPTO_SYSROOT MLIBC_SYSROOT OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
archives="$(realpath "$1")"
text="$(realpath "$2")"
crypto="$(realpath "$3")"
mlibc="$(realpath "$4")"
mkdir -p "$5"
output="$(cd "$5" && pwd)"
(cd "$archives" && sha256sum --check "$port/SHA256SUMS")
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
sysroot="$work/sysroot"
cp -a "$text" "$sysroot"
cp -a "$crypto/usr/." "$sysroot/usr/"
cp -a "$mlibc/usr/." "$sysroot/usr/"
while read -r checksum archive; do
    if [[ "$archive" == *.tar.* ]]; then
        tar -xf "$archives/$archive" -C "$work"
    fi
done < "$port/SHA256SUMS"

install -Dm644 "$archives/eglplatform.h" "$sysroot/usr/include/EGL/eglplatform.h"
install -Dm644 "$archives/khrplatform.h" "$sysroot/usr/include/KHR/khrplatform.h"
sed -i 's/^#if defined(EGL_NO_PLATFORM_SPECIFIC_TYPES)$/& || defined(__wors__)/' \
    "$sysroot/usr/include/EGL/eglplatform.h"

linker="$port/../mlibc/user.ld"
toolchain="$port/../cxx/clang-toolchain.cmake"
cmake_flags=(-G Ninja -DCMAKE_TOOLCHAIN_FILE="$toolchain" -DWORS_SYSROOT="$sysroot"
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr -DCMAKE_INSTALL_LIBDIR=lib -DBUILD_SHARED_LIBS=OFF)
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

cmake_project() {
    local source=$1
    shift
    local build="$work/$source-build"
    cmake -S "$work/$source" -B "$build" "${cmake_flags[@]}" "$@"
    cmake --build "$build" --parallel 4
    DESTDIR="$sysroot" cmake --install "$build"
}

meson_project() {
    local source=$1
    shift
    local build="$work/$source-build"
    meson setup "$build" "$work/$source" --cross-file "$work/wors.ini" --prefix=/usr --libdir=lib \
        -Ddefault_library=static -Dbuildtype=release "$@"
    meson compile -C "$build" -j4
    DESTDIR="$sysroot" meson install -C "$build" --no-rebuild
}

jpeg="$work/libjpeg-turbo-3.1.0"
cmake -S "$jpeg" -B "$work/jpeg-build" "${cmake_flags[@]}" \
    -DENABLE_SHARED=OFF -DENABLE_STATIC=ON -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF
cmake --build "$work/jpeg-build" --target jpeg-static --parallel 4
install -m644 "$jpeg/src"/{jpeglib.h,jmorecfg.h,jerror.h} "$work/jpeg-build/jconfig.h" "$sysroot/usr/include/"
install -m644 "$work/jpeg-build/libjpeg.a" "$sysroot/usr/lib/"
install -Dm644 "$work/jpeg-build/pkgscripts/libjpeg.pc" "$sysroot/usr/lib/pkgconfig/libjpeg.pc"
cmake_project libpng-1.6.47 -DPNG_SHARED=OFF -DPNG_STATIC=ON -DPNG_TESTS=OFF -DPNG_TOOLS=OFF \
    -DPNG_HARDWARE_OPTIMIZATIONS=OFF
meson_project libepoxy-1.5.10 -Degl=yes -Dglx=no -Dx11=false -Dtests=false

sqlite="$work/sqlite-autoconf-3500400"
clang --target=x86_64-unknown-none-elf --sysroot="$sysroot" -isystem "$sysroot/usr/include" \
    -D__wors__ -D_GNU_SOURCE -DSQLITE_OS_UNIX=1 -DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION \
    -DSQLITE_ENABLE_COLUMN_METADATA -DSQLITE_ENABLE_FTS5 -O2 -fPIC -mcmodel=large \
    -c "$sqlite/sqlite3.c" -o "$work/sqlite3.o"
ar rcs "$sysroot/usr/lib/libsqlite3.a" "$work/sqlite3.o"
install -m644 "$sqlite/sqlite3.h" "$sqlite/sqlite3ext.h" "$sysroot/usr/include/"
cat > "$sysroot/usr/lib/pkgconfig/sqlite3.pc" <<'EOF'
prefix=/usr
libdir=${prefix}/lib
includedir=${prefix}/include
Name: SQLite
Description: SQL database engine
Version: 3.50.4
Libs: -L${libdir} -lsqlite3
Libs.private: -lm -lpthread
Cflags: -I${includedir}
EOF

cmake_project libxml2-2.14.6 -DLIBXML2_WITH_PYTHON=OFF -DLIBXML2_WITH_TESTS=OFF \
    -DLIBXML2_WITH_PROGRAMS=OFF -DLIBXML2_WITH_LZMA=OFF -DLIBXML2_WITH_ZLIB=ON -DLIBXML2_WITH_ICONV=ON
cmake_project expat-2.7.3 -DEXPAT_BUILD_TOOLS=OFF -DEXPAT_BUILD_EXAMPLES=OFF -DEXPAT_BUILD_TESTS=OFF \
    -DEXPAT_SHARED_LIBS=OFF -DEXPAT_BUILD_DOCS=OFF
(
    cd "$work/libtasn1-4.21.0"
    export CC='clang --target=x86_64-unknown-none-elf'
    export CPPFLAGS="--sysroot=$sysroot -isystem $sysroot/usr/include -D__wors__ -D_GNU_SOURCE"
    export CFLAGS='-O2 -fPIC -mcmodel=large'
    export LDFLAGS="-fuse-ld=lld -nostdlib -static -Wl,-T,$linker -Wl,-u,frg_panic $sysroot/usr/lib/crt1.o -L$sysroot/usr/lib"
    export LIBS=-lc
    ./configure --build=x86_64-pc-linux-gnu --host=x86_64-unknown-none --prefix=/usr \
        --disable-shared --enable-static --disable-doc
    make -C lib -j4 LDFLAGS=
    make -C lib install DESTDIR="$sysroot" LDFLAGS=
)
cmake_project libwebp-1.6.0 -DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_CWEBP=OFF -DWEBP_BUILD_DWEBP=OFF \
    -DWEBP_BUILD_GIF2WEBP=OFF -DWEBP_BUILD_IMG2WEBP=OFF -DWEBP_BUILD_VWEBP=OFF \
    -DWEBP_BUILD_WEBPINFO=OFF -DWEBP_BUILD_WEBPMUX=OFF -DWEBP_BUILD_EXTRAS=OFF
cmake_project nghttp2-1.68.0 -DENABLE_LIB_ONLY=ON -DBUILD_STATIC_LIBS=ON -DBUILD_TESTING=OFF -DENABLE_DOC=OFF
meson_project libxkbcommon-xkbcommon-1.13.3 -Denable-tools=false -Denable-x11=false -Denable-wayland=false \
    -Denable-xkbregistry=false -Denable-bash-completion=false -Dxkb-config-root=/usr/share/X11/xkb \
    -Dx-locale-root=/usr/share/X11/locale
meson_project libpsl-0.21.5 -Druntime=libicu -Dtests=false -Ddocs=false
meson_project libsoup-3.6.6 -Dgssapi=disabled -Dntlm=disabled -Dbrotli=disabled -Dtls_check=false \
    -Dintrospection=disabled -Dvapi=disabled -Ddocs=disabled -Dtests=false -Dautobahn=disabled \
    -Dsysprof=disabled -Dpkcs11_tests=disabled
meson_project fontconfig-2.17.1 -Dxml-backend=libxml2 -Ddoc=disabled -Dnls=disabled -Dtests=disabled \
    -Dtools=disabled -Dcache-build=disabled -Ddefault-fonts-dirs=/usr/share/fonts -Dadditional-fonts-dirs=/wors/fonts

mkdir -p "$output/sysroot"
cp -aL "$sysroot/." "$output/sysroot/"
