#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: bash metal/browser/cxx/build.sh LLVM_SOURCE MLIBC_SYSROOT OUTPUT_DIRECTORY" >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
llvm="$(realpath "$1")"
sysroot="$(realpath "$2")"
mkdir -p "$3"
output="$(cd "$3" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
stage="$work/stage"

cmake -S "$llvm/runtimes" -B "$work/build" -G Ninja \
    -DCMAKE_TOOLCHAIN_FILE="$port/clang-toolchain.cmake" -DWORS_SYSROOT="$sysroot" \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr \
    -DLLVM_ENABLE_RUNTIMES='libcxx;libcxxabi;libunwind' -DLLVM_INCLUDE_TESTS=OFF \
    -DLLVM_ENABLE_PER_TARGET_RUNTIME_DIR=OFF -DLIBCXXABI_USE_LLVM_UNWINDER=ON \
    -DLIBCXX_ENABLE_SHARED=OFF -DLIBCXXABI_ENABLE_SHARED=OFF -DLIBUNWIND_ENABLE_SHARED=OFF \
    -DLIBCXX_SHARED_OUTPUT_NAME=cxx-unused -DLIBCXXABI_SHARED_OUTPUT_NAME=cxxabi-unused \
    -DLIBUNWIND_SHARED_OUTPUT_NAME=unwind-unused \
    -DLIBCXX_INCLUDE_TESTS=OFF -DLIBCXXABI_INCLUDE_TESTS=OFF -DLIBUNWIND_INCLUDE_TESTS=OFF \
    -DLIBCXX_INCLUDE_BENCHMARKS=OFF -DLIBCXX_HAS_PTHREAD_API=ON \
    -DLIBCXX_INSTALL_MODULES=OFF -DLIBCXX_INCLUDE_DOCS=OFF -DLIBUNWIND_INCLUDE_DOCS=OFF
cmake --build "$work/build"
DESTDIR="$stage" cmake --install "$work/build"

cmake -S "$llvm/compiler-rt/lib/builtins" -B "$work/builtins" -G Ninja \
    -DCMAKE_TOOLCHAIN_FILE="$port/clang-toolchain.cmake" -DWORS_SYSROOT="$sysroot" \
    -DCMAKE_BUILD_TYPE=Release -DCOMPILER_RT_DEFAULT_TARGET_ONLY=ON \
    -DCOMPILER_RT_BAREMETAL_BUILD=ON -DCOMPILER_RT_INCLUDE_TESTS=OFF -DLLVM_RUNTIMES_BUILD=ON
cmake --build "$work/builtins" --parallel 4
install -m644 "$work/builtins/lib/wors/libclang_rt.builtins-x86_64.a" "$stage/usr/lib/libwors-builtins.a"

clang++ --target=x86_64-unknown-none-elf --sysroot="$sysroot" \
    -isystem "$stage/usr/include/c++/v1" -isystem "$sysroot/usr/include" \
    -D__wors__ -D_GNU_SOURCE -D_LIBCPP_PROVIDES_DEFAULT_RUNE_TABLE -fPIC -mcmodel=large \
    -std=c++23 -c "$port/smoke.cpp" -o "$work/smoke.o"
ld.lld -static -z max-page-size=4096 -T "$port/../mlibc/user.ld" -u frg_panic -L "$sysroot/usr/lib" \
    "$sysroot/usr/lib/crt1.o" "$work/smoke.o" --start-group \
    "$stage/usr/lib/libc++.a" "$stage/usr/lib/libc++abi.a" "$stage/usr/lib/libunwind.a" \
    "$sysroot/usr/lib/libc.a" "$stage/usr/lib/libwors-builtins.a" --end-group -o "$work/cxx-smoke.elf"
cp -a "$stage/usr" "$output/"
cp "$work/cxx-smoke.elf" "$output/"
