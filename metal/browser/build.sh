#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
    echo 'Usage: bash metal/browser/build.sh WPE_WEBKIT_ARCHIVE WORS_SYSROOT OUTPUT_DIRECTORY' >&2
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
git -C "$source" apply "$port/wpe-2.54-wors.patch"

cc -std=gnu99 -O2 "$source/Source/ThirdParty/unifdef/unifdef.c" -o "$work/unifdef"
build="$work/build"
cmake -S "$source" -B "$build" -G Ninja \
    -DPORT=WPE -DUSE_HEADER_MAPS=OFF -DCMAKE_BUILD_TYPE=Release \
    -DWORS_BROWSER_SOURCE_DIR="$port" \
    -DCMAKE_TOOLCHAIN_FILE="$port/cxx/clang-toolchain.cmake" -DWORS_SYSROOT="$sysroot" \
    -DENABLE_JIT=OFF -DENABLE_WEBASSEMBLY=OFF -DENABLE_SAMPLING_PROFILER=OFF -DUSE_SYSTEM_MALLOC=ON \
    -DENABLE_WPE_LEGACY_API=OFF -DENABLE_WPE_PLATFORM_DRM=OFF -DENABLE_WPE_PLATFORM_WAYLAND=OFF \
    -DENABLE_INTROSPECTION=OFF -DENABLE_DOCUMENTATION=OFF -DENABLE_JOURNALD_LOG=OFF \
    -DENABLE_VIDEO=OFF -DENABLE_WEB_AUDIO=OFF -DENABLE_MEDIA_STREAM=OFF -DENABLE_WEB_CODECS=OFF \
    -DUSE_GSTREAMER=OFF -DENABLE_SPELLCHECK=OFF -DENABLE_XSLT=OFF -DENABLE_SPEECH_SYNTHESIS=OFF \
    -DENABLE_GAMEPAD=OFF -DENABLE_WEBGL=OFF -DENABLE_WEBDRIVER=OFF -DUSE_ATK=OFF -DUSE_AVIF=OFF \
    -DUSE_LCMS=OFF -DUSE_JPEGXL=OFF -DUSE_WOFF2=OFF -DUSE_LIBHYPHEN=OFF -DUSE_LIBBACKTRACE=OFF \
    -DUSE_SYSPROF_CAPTURE=OFF -DUSE_SYSTEM_UNIFDEF=ON -DUNIFDEF_EXECUTABLE="$work/unifdef" \
    -DUSE_GBM=OFF -DUSE_LIBDRM=OFF
cmake --build "$build" --target WORSBrowserSmoke WebProcess NetworkProcess --parallel "${WORS_BUILD_JOBS:-4}"

install -m755 "$build/bin/WORSBrowserSmoke" "$output/wors-browser.elf"
install -m755 "$build/bin/WPEWebProcess" "$build/bin/WPENetworkProcess" "$output/"
