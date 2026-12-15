#!/bin/sh
# Builds wors-qjs: QuickJS-ng plus main.c, one static binary.
#
#   sh boot/stage2/host/build.sh [out-dir]       (needs cc, make-free: just a C compiler and curl or git)
#
# Output: <out-dir>/wors-qjs (default out/stage2).

set -eu

QJS_VERSION="${QJS_VERSION:-v0.18.0}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-out/stage2}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
SRC="$OUT/quickjs-$QJS_VERSION"

if [ ! -f "$SRC/quickjs.c" ]; then
  rm -rf "$SRC" && mkdir -p "$SRC"
  curl -fsSL "https://github.com/quickjs-ng/quickjs/archive/refs/tags/$QJS_VERSION.tar.gz" | tar -xz -C "$SRC" --strip-components=1
fi

CC="${CC:-cc}"
# -static: the image has no dynamic loader to spare for this. dlopen (for
# QuickJS .so modules, unused) only warns when linked statically.
$CC -O2 -static -D_GNU_SOURCE -DQJS_BUILD_LIBC -I"$SRC" -o "$OUT/wors-qjs" \
  "$HERE/main.c" "$SRC/quickjs.c" "$SRC/quickjs-libc.c" "$SRC/libregexp.c" "$SRC/libunicode.c" "$SRC/dtoa.c" \
  -lm -lpthread 2>&1 | grep -v 'statically linked applications requires at runtime' || true
strip "$OUT/wors-qjs"
ls -l "$OUT/wors-qjs"
