#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || ! -f "$1" ]]; then
    echo 'Usage: bash metal/make-image.sh BOOTX64.EFI output.img' >&2
    exit 2
fi

# Create a fresh image beside the destination. An interrupted build must not
# leave a partially formatted disk image at the requested output path.
image=$(mktemp -- "${2}.XXXXXXXX")
trap 'rm -f -- "$image"' EXIT
truncate -s 65M "$image"
sfdisk "$image" <<'EOF'
label: dos
start=2048, size=131072, type=ef
EOF

esp="$image@@1048576"
mformat -i "$esp" -F -T 131072 ::
mmd -i "$esp" ::/EFI ::/EFI/BOOT
mcopy -i "$esp" "$1" ::/EFI/BOOT/BOOTX64.EFI
mv -T -- "$image" "$2"
