#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || ! -f "$1/quickjs.h" ]]; then
    echo 'Usage: bash metal/test-quickjs.sh path/to/quickjs-ng' >&2
    exit 2
fi

quickjs="$1"
zig test metal/javascript.zig -O ReleaseFast -lc -I "$quickjs" \
    -cflags -DNDEBUG -D_GNU_SOURCE -- metal/quickjs_embed.c \
    "$quickjs/quickjs.c" "$quickjs/dtoa.c" "$quickjs/libregexp.c" "$quickjs/libunicode.c"
