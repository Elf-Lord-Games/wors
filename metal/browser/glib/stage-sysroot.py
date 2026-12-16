"""Install the built GLib libraries and development files into a WOrS sysroot."""

import json
from pathlib import Path
import shutil
import sys


def main():
    sysroot, output = map(Path, sys.argv[1:])
    installed = json.load(sys.stdin)
    libraries = {
        "libffi.a", "libgio-2.0.a", "libglib-2.0.a", "libgmodule-2.0.a",
        "libgobject-2.0.a", "libgthread-2.0.a", "libintl.a", "libpcre2-8.a", "libz.a",
    }
    packages = {
        "gio-2.0.pc", "gio-unix-2.0.pc", "glib-2.0.pc", "gmodule-2.0.pc",
        "gmodule-export-2.0.pc", "gmodule-no-export-2.0.pc", "gobject-2.0.pc",
        "gthread-2.0.pc", "libffi.pc", "libpcre2-8.pc", "zlib.pc",
    }
    for source, destination in installed.items():
        path = Path(destination)
        needed = (
            path.is_relative_to("/usr/include")
            or path.is_relative_to("/usr/lib/glib-2.0/include")
            or (path.parent == Path("/usr/lib") and path.name in libraries)
            or (path.parent == Path("/usr/lib/pkgconfig") and path.name in packages)
        )
        if needed and Path(source).is_file():
            target = sysroot / path.relative_to("/")
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)

    required = [sysroot / "usr/lib" / name for name in libraries] + [
        sysroot / "usr/lib/pkgconfig" / name for name in packages
    ]
    for path in required:
        if not path.is_file():
            raise FileNotFoundError(path)

    shutil.copytree(sysroot, output, dirs_exist_ok=True)


if __name__ == "__main__":
    main()
