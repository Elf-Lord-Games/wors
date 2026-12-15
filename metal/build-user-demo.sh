#!/usr/bin/env bash
set -euo pipefail
mkdir -p metal/.cache
as --64 metal/user-demo.S -o metal/.cache/user-demo.o
ld -nostdlib -T metal/user-demo.ld metal/.cache/user-demo.o -o metal/.cache/user-demo.elf
