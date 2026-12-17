#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: bash metal/browser/jsc/build.sh WPE_WEBKIT_ARCHIVE WORS_SYSROOT OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
archive="$(realpath "$1")"
sysroot="$(realpath "$2")"
mkdir -p "$3"
output="$(cd "$3" && pwd)"
printf '%s  %s\n' efa9bcc3cb891c2d88f50eec710d9ccee71cbdf1040420361eb98c17355eb452 "$archive" |
    sha256sum --check
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
tar -xf "$archive" -C "$work"
source="$work/wpewebkit-2.54.0"
git -C "$source" apply "$port/../wpe-2.54-wors.patch"

build="$work/build"
cmake -S "$source" -B "$build" -G Ninja \
    -DPORT=JSCOnly -DUSE_HEADER_MAPS=OFF -DENABLE_STATIC_JSC=ON -DENABLE_JIT=OFF \
    -DENABLE_WEBASSEMBLY=OFF -DENABLE_SAMPLING_PROFILER=OFF -DUSE_SYSTEM_MALLOC=ON \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_TOOLCHAIN_FILE="$port/../cxx/clang-toolchain.cmake" \
    -DWORS_SYSROOT="$sysroot"
cmake --build "$build" --target JavaScriptCore JavaScriptCoreJIT --parallel 4

clang++ --target=x86_64-unknown-none-elf --sysroot="$sysroot" \
    -D__wors__ -D_GNU_SOURCE -D_LIBCPP_PROVIDES_DEFAULT_RUNE_TABLE -fPIC -mcmodel=large -std=c++23 \
    -isystem "$sysroot/usr/include/c++/v1" -isystem "$sysroot/usr/include" \
    -I"$build/JavaScriptCore/Headers" -c "$port/smoke.cpp" -o "$work/smoke.o"
# WebKit exposes the separate bytecode/interpreter object target through its
# CMake link interface. Include those objects when linking the bare ELF.
mapfile -t objects < <(find "$build/Source/JavaScriptCore/CMakeFiles/JavaScriptCoreJIT.dir" \
    -name '*.o' ! -name '*pch*')
ld.lld -static -z max-page-size=4096 -T "$port/../mlibc/user.ld" -u frg_panic \
    -L"$sysroot/usr/lib" -L"$build/lib" "$sysroot/usr/lib/crt1.o" "$work/smoke.o" "${objects[@]}" \
    --start-group -lJavaScriptCore -lWTF -lbmalloc -licui18n -licuuc -licudata \
    -lc++ -lc++abi -lunwind -lc -lwors-builtins --end-group -o "$output/jsc-smoke.elf"
