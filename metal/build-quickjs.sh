#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 || ! -f "$1/quickjs.h" || ! -f "$2/src/internal/libm.h" ]]; then
    echo 'Usage: bash metal/build-quickjs.sh path/to/quickjs-ng path/to/musl [host-source-checkout]' >&2
    exit 2
fi

quickjs="$1"
musl="$2"
out=".cache/metal/runtime-build"
mkdir -p "$out" metal/.cache
bash metal/build-user-demo.sh
if [[ $# == 3 ]]; then
    cp -- "$3/host/core/host.js" "$3/host/core/bytes.js" metal/.cache/
    cat > metal/.cache/host-smoke.zig <<'EOF'
pub const enabled = true;
pub const host = @embedFile("host.js");
pub const bytes = @embedFile("bytes.js");
EOF
else
    printf 'pub const enabled = false;\n' > metal/.cache/host-smoke.zig
fi
base_flags=(-target x86_64-linux-musl -O2 -fno-pie -fno-stack-protector -mno-red-zone)
objects=()

# Use a separate Zig cache so the only libc archives belong to this target.
# The executable seeds the archives; neither it nor its startup code is shipped.
(
    cache_key=$(zig env | sha256sum)
    cache_key=${cache_key%% *}
    export ZIG_GLOBAL_CACHE_DIR="$PWD/$out/zig-global-$cache_key"
    export ZIG_LOCAL_CACHE_DIR="$PWD/$out/zig-local-$cache_key"
    printf '%s\n' 'int main(void) { return 0; }' |
        zig cc "${base_flags[@]}" -static -x c - -o "$out/seed"

    sources=(metal/quickjs_native.c metal/quickjs_embed.c "$quickjs/quickjs.c"
             "$quickjs/dtoa.c" "$quickjs/libregexp.c" "$quickjs/libunicode.c")
    for file in "${sources[@]}"; do
        object="$out/$(basename "${file%.c}").o"
        zig cc "${base_flags[@]}" -c -DNDEBUG -D_GNU_SOURCE -D__STDC_NO_ATOMICS__=1 \
            -ffunction-sections -fdata-sections -I "$quickjs" "$file" -o "$object"
        objects+=("$object")
    done

    # Zig supplies these symbols from its own compiler during a normal link.
    # This no-CRT link uses their upstream musl implementations instead.
    supplements=(math/frexp math/acos math/asin math/atan math/cosh math/tanh math/cbrt math/hypot
                 math/frexpl math/copysignl string/strrchr string/memchr string/strcmp
                 string/strchr string/strnlen string/strchrnul string/memrchr)
    for source in "${supplements[@]}"; do
        object="$out/musl-${source##*/}.o"
        zig cc "${base_flags[@]}" -c -fno-builtin \
            -I "$musl/src/include" -I "$musl/src/internal" -I "$musl/arch/x86_64" \
            -I "$musl/arch/generic" "$musl/src/$source.c" -o "$object"
        objects+=("$object")
    done

    mapfile -t libc < <(find "$ZIG_GLOBAL_CACHE_DIR/o" -name libc.a)
    mapfile -t compiler_rt < <(find "$ZIG_GLOBAL_CACHE_DIR/o" -name libcompiler_rt.a)
    if [[ ${#libc[@]} != 1 || ${#compiler_rt[@]} != 1 ]]; then
        echo 'Could not identify the Zig static runtime archives for x86_64-linux-musl.' >&2
        exit 1
    fi
    ld -s -static --no-undefined --gc-sections --wrap=__errno_location --wrap=___errno_location \
        -Ttext-segment=0x4000000 -e wors_quickjs_entry "${objects[@]}" \
        --start-group "${libc[0]}" "${compiler_rt[0]}" --end-group \
        -o metal/.cache/quickjs-native.elf
)

zig build-exe metal/runtime-image.zig -target x86_64-uefi -O ReleaseSafe -femit-bin=.cache/metal/runtime.efi
cp "$quickjs/LICENSE" "$out/QuickJS-NG-LICENSE.txt"
cp "$musl/COPYRIGHT" "$out/musl-COPYRIGHT.txt"
