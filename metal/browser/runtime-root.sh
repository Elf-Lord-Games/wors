#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || ! -f "$1/DejaVuSans.ttf" || ! -f "$2" ]]; then
    echo 'Usage: bash metal/browser/runtime-root.sh DEJAVU_FONT_DIRECTORY FONT_LICENSE OUTPUT_DIRECTORY' >&2
    exit 2
fi

port="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fonts="$1"
license="$2"
root="$3"
install -Dm644 "$port/fonts.conf" "$root/etc/fonts/fonts.conf"
mkdir -p "$root/home/wors"
printf '%s\n' 'wors:x:1000:1000:WOrS desktop user:/home/wors:/bin/sh' > "$root/etc/passwd"
printf '%s\n' 'wors:x:1000:' > "$root/etc/group"
install -Dm644 "$license" "$root/usr/share/licenses/dejavu/LICENSE"
font_dir="$root/usr/share/fonts/truetype/dejavu"
mkdir -p "$font_dir"
install -m644 "$fonts"/DejaVuSans.ttf "$font_dir/"
for font in DejaVuSerif.ttf DejaVuSansMono.ttf; do
    if [[ -f "$fonts/$font" ]]; then
        install -m644 "$fonts/$font" "$font_dir/"
    fi
done
