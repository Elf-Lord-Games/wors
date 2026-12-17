#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
    echo "Usage: bash metal/browser/mlibc/build.sh MLIBC_ARCHIVE OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
archive="$(realpath "$1")"
mkdir -p "$2"
output="$(cd "$2" && pwd)"
version=7.0.0
checksum=56d62366a6a15bc3fd8741bebcb311ca543553f7b734b1e780aeae33691bd621
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
tar -xf "$archive" -C "$work"
source="$work/mlibc-$version"

# Reuse the upstream demo port's POSIX ABI headers and startup entry routine.
cp -a "$source/sysdeps/demo" "$source/sysdeps/wors"
cp "$port/sysdeps.cpp" "$port/memory-advice.cpp" "$port/crt1.S" "$port/../../user-api.h" "$source/sysdeps/wors/"
cp "$port/sysdeps.hpp" "$source/sysdeps/wors/include/mlibc/"
cp "$source/options/linux/include/malloc.h" "$source/sysdeps/wors/include/"
mkdir -p "$source/sysdeps/wors/include/wors"
cp "$port/memory.h" "$port/thread.h" "$port/process.h" "$port/shared.h" "$source/sysdeps/wors/include/wors/"
for header in ioctls.h route.h; do
    cp -a "$source/sysdeps/linux/include/abi-bits/$header" "$source/sysdeps/wors/include/abi-bits/"
    sed -i "/'include\/abi-bits\/sched_param.h',/a\\\t'include/abi-bits/$header'," "$source/sysdeps/wors/meson.build"
done
sed -i "/'posix': true,/a\\\t'glibc': true,\n\t'bsd': true," "$source/sysdeps/wors/meson.build"
sed -i "/'syscall.cpp',/d" "$source/sysdeps/wors/meson.build"
printf "\nlibc_sources += files('memory-advice.cpp')\n" >> "$source/sysdeps/wors/meson.build"
printf "if not no_headers\n    install_headers('include/wors/memory.h', 'include/wors/thread.h', 'include/wors/process.h', 'include/wors/shared.h', subdir: 'wors')\nendif\n" >> "$source/sysdeps/wors/meson.build"
printf "if not no_headers\n    install_headers('include/malloc.h')\nendif\n" >> "$source/sysdeps/wors/meson.build"
sed -i "/^elif host_machine.system() == 'demo'/i elif host_machine.system() == 'wors'\n\tsubdir('sysdeps/wors')" "$source/meson.build"
sed -i "/^int munmap(/r $port/memory-advice.h" "$source/options/posix/include/sys/mman.h"
# mlibc 7.0.0 must propagate failure from the kernel's bounded thread table.
sed -i 's/sysdep_or_panic<Clone>(new_tcb, \&tid, stack);/if (int clone_error = sysdep_or_panic<Clone>(new_tcb, \&tid, stack)) return clone_error;/' \
    "$source/options/internal/generic/threads.cpp"

meson setup "$work/build" "$source" --cross-file "$port/cross.ini" \
    --prefix=/usr --libdir=lib -Ddefault_library=static -Dbuildtype=release \
    -Duse_freestnd_hdrs=enabled -Dlibgcc_dependency=false
meson compile -C "$work/build"
DESTDIR="$output/sysroot" meson install -C "$work/build" --no-rebuild
sysroot="$output/sysroot"
for fixture in smoke process-parent process-child socket-parent socket-child; do
    clang --target=x86_64-unknown-none-elf --sysroot="$sysroot" \
        -isystem "$sysroot/usr/include" -D__wors__ -fno-stack-protector -fno-pie -mcmodel=large \
        -c "$port/$fixture.c" -I"$port/../.." -o "$work/$fixture.o"
    name=$fixture
    if [[ "$fixture" == smoke ]]; then
        name=mlibc-smoke
    fi
    ld.lld -static -z max-page-size=4096 -T "$port/user.ld" -u frg_panic \
        "$sysroot/usr/lib/crt1.o" "$work/$fixture.o" "$sysroot/usr/lib/libc.a" \
        -o "$output/$name.elf"
done
