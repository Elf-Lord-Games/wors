#!/usr/bin/env bash
# Builds host-client.c with the system compiler and runs it against the real
# host core under Node, with each connection marked as a guest.
#   bash metal/browser/mlibc/test/test-host-client.sh [HOST_CORE_JS]
# HOST_CORE_JS defaults to host/core/host.js in this checkout; it needs the
# engine's files (/_host/state/), from main.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
core="$(realpath "${1:-$here/../../../../host/core/host.js}")"
work="$(mktemp -d)"
trap 'kill "$host" 2>/dev/null || true; rm -rf -- "$work"' EXIT
cc -std=c11 -D_GNU_SOURCE -Wall -Wextra -Werror -O1 -fsanitize=address,undefined \
    -o "$work/test" "$here/test-host-client.c" "$here/../host-client.c"
port=$((20000 + RANDOM % 20000)); echo_port=$((port + 1))
node "$here/guest-host.mjs" "$core" "$work/state" "$port" "$echo_port" 2>"$work/host.log" & host=$!
for _ in $(seq 50); do (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null && break; sleep 0.1; done
"$work/test" "$port" "$echo_port"
test -f "$work/state/engine/WebKit/Cookies.db" || { echo "FAIL: nothing under STATE/engine"; exit 1; }
