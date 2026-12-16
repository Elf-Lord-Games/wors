#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: bash metal/browser/crypto/build.sh SOURCE_ARCHIVES MLIBC_SYSROOT OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
archives="$(realpath "$1")"
mlibc="$(realpath "$2")"
mkdir -p "$3"
output="$(cd "$3" && pwd)"
printf '%s  %s\n' \
    95b178148863f07d45df0cea67e880a79b9ef71f5d230baddc0071128516ef78 "$archives/libgpg-error-1.55.tar.bz2" \
    24e91c9123a46c54e8371f3a3a2502f1198f2893fbfbf59af95bc1c21499b00e "$archives/libgcrypt-1.11.1.tar.bz2" |
    sha256sum --check

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
sysroot="$work/sysroot"
cp -a "$mlibc" "$sysroot"
for archive in libgpg-error-1.55.tar.bz2 libgcrypt-1.11.1.tar.bz2; do
    tar -xf "$archives/$archive" -C "$work"
done
mkdir "$work/tools"
ln -s "$(command -v objdump)" "$work/tools/x86_64-unknown-none-objdump"
export PATH="$work/tools:$PATH"
export CC='clang --target=x86_64-unknown-none-elf'
export CPPFLAGS="--sysroot=$sysroot -D__wors__ -D_GNU_SOURCE -isystem $sysroot/usr/include"
export CFLAGS='-O2 -fPIC -mcmodel=large'
linker="$port/../mlibc/user.ld"
export LDFLAGS="-fuse-ld=lld -nostdlib -static -Wl,-T,$linker -Wl,-u,frg_panic $sysroot/usr/lib/crt1.o -L$sysroot/usr/lib"
export LIBS=-lc

(
    cd "$work/libgpg-error-1.55"
    ./configure --build=x86_64-pc-linux-gnu --host=x86_64-unknown-none --prefix=/usr \
        --disable-nls --disable-doc --disable-tests --disable-shared --enable-static
    install -m644 "$port/lock-obj-pub.none.h" src/syscfg/lock-obj-pub.none.h
    make -C src -j4 gpg-error.h code-to-errno.h code-from-errno.h errnos-sym.h LDFLAGS=
    make -C src -j4 libgpg-error.la LDFLAGS=
    install -Dm644 src/.libs/libgpg-error.a "$sysroot/usr/lib/libgpg-error.a"
    install -Dm644 src/gpg-error.h "$sysroot/usr/include/gpg-error.h"
    install -Dm644 src/gpg-error.h "$sysroot/usr/include/gpgrt.h"
    install -Dm644 src/gpg-error.pc "$sysroot/usr/lib/pkgconfig/gpg-error.pc"
    install -Dm755 src/gpgrt-config "$sysroot/usr/bin/gpgrt-config"
)

(
    cd "$work/libgcrypt-1.11.1"
    export GPGRT_CONFIG="$sysroot/usr/bin/gpgrt-config"
    export PKG_CONFIG_SYSROOT_DIR="$sysroot" PKG_CONFIG_LIBDIR="$sysroot/usr/lib/pkgconfig"
    # mlibc exposes getrusage(), but WOrS does not collect process usage yet.
    ac_cv_func_getrusage=no ./configure --build=x86_64-pc-linux-gnu --host=x86_64-unknown-none --prefix=/usr \
        --disable-doc --disable-shared --enable-static --disable-asm \
        --enable-random=getentropy --with-libgpg-error-prefix="$sysroot/usr"
    for component in compat mpi cipher random; do
        make -C "$component" -j4 LDFLAGS=
    done
    make -C src -j4 libgcrypt.la LDFLAGS=
    install -Dm644 src/.libs/libgcrypt.a "$sysroot/usr/lib/libgcrypt.a"
    install -Dm644 src/gcrypt.h "$sysroot/usr/include/gcrypt.h"
    install -Dm644 src/libgcrypt.pc "$sysroot/usr/lib/pkgconfig/libgcrypt.pc"
)

$CC $CPPFLAGS $CFLAGS -c "$port/smoke.c" -o "$work/smoke.o"
ld.lld -static -z max-page-size=4096 -T "$linker" -u frg_panic -L"$sysroot/usr/lib" \
    "$sysroot/usr/lib/crt1.o" "$work/smoke.o" --start-group -lgcrypt -lgpg-error -lc --end-group \
    -o "$output/crypto-smoke.elf"
mkdir -p "$output/sysroot"
cp -a "$sysroot/." "$output/sysroot/"
