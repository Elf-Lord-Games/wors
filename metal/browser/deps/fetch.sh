#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "Usage: bash metal/browser/deps/fetch.sh OUTPUT_DIRECTORY" >&2
    exit 2
fi
port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"
output="$(cd "$1" && pwd)"

download() {
    local name=$1 url=$2
    curl --fail --location --retry 2 --output "$output/$name.part" "$url"
    mv "$output/$name.part" "$output/$name"
}

khronos=https://raw.githubusercontent.com/KhronosGroup/EGL-Registry/aa39a34729e6d20b0b982e279c351976a5c91075/api
download eglplatform.h "$khronos/EGL/eglplatform.h"
download khrplatform.h "$khronos/KHR/khrplatform.h"
download expat-2.7.3.tar.xz https://github.com/libexpat/libexpat/releases/download/R_2_7_3/expat-2.7.3.tar.xz
download fontconfig-2.17.1.tar.xz https://gitlab.freedesktop.org/api/v4/projects/890/packages/generic/fontconfig/2.17.1/fontconfig-2.17.1.tar.xz
download libepoxy-1.5.10.tar.gz https://codeload.github.com/anholt/libepoxy/tar.gz/refs/tags/1.5.10
download libpsl-0.21.5.tar.gz https://github.com/rockdaboot/libpsl/releases/download/0.21.5/libpsl-0.21.5.tar.gz
download libsoup-3.6.6.tar.xz https://download.gnome.org/sources/libsoup/3.6/libsoup-3.6.6.tar.xz
download libtasn1-4.21.0.tar.gz https://ftp.gnu.org/gnu/libtasn1/libtasn1-4.21.0.tar.gz
download libwebp-1.6.0.tar.gz https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.6.0.tar.gz
download libxml2-2.14.6.tar.xz https://download.gnome.org/sources/libxml2/2.14/libxml2-2.14.6.tar.xz
download nghttp2-1.68.0.tar.gz https://codeload.github.com/nghttp2/nghttp2/tar.gz/refs/tags/v1.68.0
download sqlite-autoconf-3500400.tar.gz https://www.sqlite.org/2025/sqlite-autoconf-3500400.tar.gz
download xkbcommon-1.13.3.tar.gz https://codeload.github.com/xkbcommon/libxkbcommon/tar.gz/refs/tags/xkbcommon-1.13.3
download libjpeg-turbo-3.1.0.tar.gz https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.1.0/libjpeg-turbo-3.1.0.tar.gz
download libpng-1.6.47.tar.gz https://codeload.github.com/pnggroup/libpng/tar.gz/refs/tags/v1.6.47
(cd "$output" && sha256sum --check "$port/SHA256SUMS")
