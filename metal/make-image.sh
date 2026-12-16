#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 5 || ! -f "$1" ]]; then
    echo 'Usage: bash metal/make-image.sh BOOTX64.EFI output.img [desktop-git-checkout] [--user-program program.elf]' >&2
    exit 2
fi
boot=$1
output=$2
shift 2
checkout=''
program=''
if [[ $# -gt 0 && "$1" != --user-program ]]; then
    checkout=$1
    shift
fi
if [[ $# == 2 && "$1" == --user-program && -f "$2" ]]; then
    program=$2
elif [[ $# != 0 ]]; then
    echo 'Expected --user-program followed by an ELF file.' >&2
    exit 2
fi

# Create a fresh image beside the destination. An interrupted build must not
# leave a partially formatted disk image at the requested output path.
image=$(mktemp -- "${output}.XXXXXXXX")
assets=''
trap 'rm -f -- "$image"; if [[ -n "$assets" ]]; then rm -r -- "$assets"; fi' EXIT
truncate -s 65M "$image"
sfdisk "$image" <<'EOF'
label: dos
start=2048, size=131072, type=ef
EOF

esp="$image@@1048576"
mformat -i "$esp" -F -T 131072 ::
mmd -i "$esp" ::/EFI ::/EFI/BOOT
mcopy -i "$esp" "$boot" ::/EFI/BOOT/BOOTX64.EFI
if [[ -n "$checkout" ]]; then
    assets=$(mktemp -d)
    git -C "$checkout" archive HEAD index.html sw.js os apps runtime/dist vendor examples | tar -x -C "$assets"
    mmd -i "$esp" ::/wors
    mcopy -s -i "$esp" "$assets"/* ::/wors/
fi
if [[ -n "$program" ]]; then
    mmd -i "$esp" ::/EFI/WORS
    mcopy -i "$esp" "$program" ::/EFI/WORS/USER.ELF
fi
mv -T -- "$image" "$output"
