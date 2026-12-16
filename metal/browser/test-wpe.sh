#!/usr/bin/env bash
set -euo pipefail

if ! pkg-config --atleast-version=2.54 wpe-webkit-2.0; then
    echo 'WPE WebKit 2.54+ with WPEPlatform development files is required.' >&2
    exit 1
fi
read -r -a flags <<< "$(pkg-config --cflags --libs wpe-webkit-2.0 wpe-platform-headless-2.0)"
build=$(mktemp -d)
trap 'rm -r -- "$build"' EXIT
cc -std=c11 -Wall -Wextra -Werror metal/browser/frame.c metal/browser/wpe-display.c \
    metal/browser/test-wpe.c "${flags[@]}" -o "$build/test-wpe"
"$build/test-wpe"
