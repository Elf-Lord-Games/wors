#!/usr/bin/env bash
set -euo pipefail
mkdir -p metal/.cache
as --64 metal/user-demo.S -o metal/.cache/user-demo.o
objects=()
for source in metal/user-display-demo.c metal/browser/frame.c metal/browser/guest-display.c; do
    object="metal/.cache/$(basename "${source%.c}").o"
    zig cc -target x86_64-linux-musl -O2 -ffreestanding -fpie -fno-stack-protector \
        -fno-asynchronous-unwind-tables -msse2 -mno-avx -c "$source" -o "$object"
    objects+=("$object")
done
ld -nostdlib -T metal/user-demo.ld metal/.cache/user-demo.o "${objects[@]}" \
    -o metal/.cache/user-demo.elf
as --64 metal/user-disk-demo.S -o metal/.cache/user-disk-demo.o
ld -nostdlib -T metal/user-demo.ld metal/.cache/user-disk-demo.o "${objects[@]}" \
    -o metal/.cache/user-disk-demo.elf
as --64 metal/user-worker-demo.S -o metal/.cache/user-worker-demo.o
ld -nostdlib -T metal/user-demo.ld metal/.cache/user-worker-demo.o -o metal/.cache/user-worker-demo.elf
