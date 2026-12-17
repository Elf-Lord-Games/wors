#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || ! -f "$1" ]]; then
    echo 'Usage: bash metal/make-image.sh BOOTX64.EFI output.img [desktop-git-checkout] [--user-program program.elf] [--worker-program worker.elf] [--auxiliary-program child.elf]' >&2
    exit 2
fi
boot=$1
output=$2
shift 2
checkout=''
program=''
worker=''
auxiliary=()
if [[ $# -gt 0 && "$1" != --* ]]; then
    checkout=$1
    shift
fi
while [[ $# -gt 0 ]]; do
    if [[ $# -lt 2 || ! -f "$2" ]]; then
        echo "Expected an ELF file after $1." >&2
        exit 2
    fi
    case "$1" in
        --user-program) program=$2 ;;
        --worker-program) worker=$2 ;;
        --auxiliary-program) auxiliary+=("$2") ;;
        *) echo "Unknown option $1." >&2; exit 2 ;;
    esac
    shift 2
done

# Create a fresh image beside the destination. An interrupted build must not
# leave a partially formatted disk image at the requested output path.
image=$(mktemp -- "${output}.XXXXXXXX")
assets=''
trap 'rm -f -- "$image"; if [[ -n "$assets" ]]; then rm -r -- "$assets"; fi' EXIT

payload=$(stat -c %s "$boot")
for executable in "$program" "$worker" "${auxiliary[@]}"; do
    if [[ -n "$executable" ]]; then
        payload=$((payload + $(stat -c %s "$executable")))
    fi
done
if [[ -n "$checkout" ]]; then
    assets=$(mktemp -d)
    git -C "$checkout" archive HEAD index.html sw.js os apps runtime/dist vendor examples | tar -x -C "$assets"
    payload=$((payload + $(du -sb "$assets" | cut -f1)))
fi
# Retain the original 64 MiB ESP for small fixtures. Allow room for FAT
# metadata, directory entries and cluster rounding when packaging WebKit.
esp_mib=$(((payload + 1048575) / 1048576 + 8))
if ((esp_mib < 64)); then
    esp_mib=64
fi
esp_sectors=$((esp_mib * 2048))
truncate -s "$((esp_mib + 1))M" "$image"
printf 'label: dos\nstart=2048, size=%s, type=ef\n' "$esp_sectors" | sfdisk "$image"

esp="$image@@1048576"
mformat -i "$esp" -F -T "$esp_sectors" ::
mmd -i "$esp" ::/EFI ::/EFI/BOOT
mcopy -i "$esp" "$boot" ::/EFI/BOOT/BOOTX64.EFI
if [[ -n "$checkout" ]]; then
    mmd -i "$esp" ::/wors
    mcopy -s -i "$esp" "$assets"/* ::/wors/
fi
if [[ -n "$program" || -n "$worker" || ${#auxiliary[@]} -gt 0 ]]; then
    mmd -i "$esp" ::/EFI/WORS
fi
if [[ -n "$program" ]]; then
    mcopy -i "$esp" "$program" ::/EFI/WORS/USER.ELF
fi
if [[ -n "$worker" ]]; then
    mcopy -i "$esp" "$worker" ::/EFI/WORS/WORKER.ELF
fi
for executable in "${auxiliary[@]}"; do
    name=$(basename -- "$executable")
    case "${name,,}" in
        user.elf|worker.elf) echo "Reserved startup program name: $name" >&2; exit 2 ;;
    esac
    mcopy -i "$esp" "$executable" "::/EFI/WORS/$name"
done
mv -T -- "$image" "$output"
