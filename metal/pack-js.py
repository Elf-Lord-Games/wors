#!/usr/bin/env python3
"""Pack ES modules into the archive the kernel embeds (metal/quickjs_system.c).

Each entry is the module's path from the repository root, NUL, its size as a
32-bit little-endian number, the source, and NUL (JS_Eval wants one). An empty
name ends the archive. Relative imports resolve against these paths.

    python3 metal/pack-js.py OUTPUT DIR_OR_FILE...
"""

import struct
import sys
from pathlib import Path


def modules(paths):
    for path in paths:
        path = Path(path)
        if path.is_dir():
            yield from sorted(p for p in path.glob("*.js"))
        elif path.suffix == ".js":
            yield path
        else:
            raise SystemExit(f"{path}: not a .js file or a folder")


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    out = bytearray()
    names = []
    for path in modules(sys.argv[2:]):
        name = path.as_posix()
        source = path.read_bytes()
        if b"\0" in source:
            raise SystemExit(f"{name}: contains a NUL byte")
        out += name.encode() + b"\0" + struct.pack("<I", len(source)) + source + b"\0"
        names.append(name)
    out += b"\0"
    Path(sys.argv[1]).write_bytes(out)
    print(f"Packed {len(names)} modules, {len(out)} bytes: {' '.join(names)}")


if __name__ == "__main__":
    main()
