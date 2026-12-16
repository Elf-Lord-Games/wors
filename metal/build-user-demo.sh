#!/usr/bin/env bash
set -euo pipefail
mkdir -p metal/.cache
as --64 metal/user-demo.S -o metal/.cache/user-demo.o
zig cc -target x86_64-linux-musl -O2 -ffreestanding -fpie -fno-stack-protector \
    -fno-asynchronous-unwind-tables -mgeneral-regs-only \
    -c metal/user-display-demo.c -o metal/.cache/user-display-demo.o
ld -nostdlib -T metal/user-demo.ld metal/.cache/user-demo.o metal/.cache/user-display-demo.o \
    -o metal/.cache/user-demo.elf
