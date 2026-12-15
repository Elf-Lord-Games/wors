#!/bin/sh
# Install one candidate engine on Debian 13 (trixie), x86_64, as root.
#   tests/engines/install.sh chromium|cog|servo|ladybird [DIR]
# Binaries land in DIR (default /opt/wors-engines). Versions are pinned here
# and recorded in docs/engines.md: bump both together.
set -eu
ENGINE=${1:?usage: install.sh chromium|cog|servo|ladybird [DIR]}
DIR=${2:-/opt/wors-engines}
SERVO_TAG=v0.9.0
LADYBIRD_COMMIT=47d74fb350a1afe1aeb6814015e4220c94cb5810
mkdir -p "$DIR"
export DEBIAN_FRONTEND=noninteractive
case "$ENGINE" in
  chromium)
    apt-get install -y -q chromium fonts-dejavu-core >/dev/null
    chromium --version ;;
  cog)
    # WPE WebKit through cog, the reference WPE launcher. Its headless
    # platform plugin draws nothing and needs no compositor.
    apt-get install -y -q cog fonts-dejavu-core >/dev/null
    cog --version ;;
  servo)
    apt-get install -y -q curl ca-certificates libegl1 libgl1 libfontconfig1 libfreetype6 \
      libgstreamer1.0-0 libgstreamer-plugins-base1.0-0 libgstreamer-plugins-bad1.0-0 \
      libharfbuzz0b libssl3t64 libunwind8 libxkbcommon0 libwayland-client0 libwayland-egl1 libx11-6 \
      fonts-dejavu-core >/dev/null
    url=https://github.com/servo/servo/releases/download/$SERVO_TAG/servo-x86_64-linux-gnu.tar.gz
    curl -fsSL "$url" -o "$DIR/servo.tar.gz"
    curl -fsSL "$url.sha256" -o "$DIR/servo.tar.gz.sha256"
    (cd "$DIR" && echo "$(cut -d' ' -f1 servo.tar.gz.sha256)  servo.tar.gz" | sha256sum -c -)
    rm -rf "$DIR/servo" && mkdir -p "$DIR/servo" && tar -xzf "$DIR/servo.tar.gz" -C "$DIR/servo"
    find "$DIR/servo" -maxdepth 3 -name servoshell -type f ;;
  ladybird)
    # No binary releases: build the pinned commit. It wants Qt 6.10 (Debian 13
    # has 6.8), so vcpkg builds Qt too, and Rust (rustup installs the version
    # rust-toolchain.toml pins). Two to three hours on 20 cores the first
    # time. The probe runs Build/release/bin/ladybird --headless=manual.
    apt-get install -y -q autoconf autoconf-archive automake build-essential ccache cmake curl \
      fonts-liberation2 git glslang-tools libdrm-dev libgl1-mesa-dev libglvnd-dev libncurses-dev \
      libpipewire-0.3-dev libpulse-dev libssl-dev libtool libwayland-dev nasm ninja-build pkg-config \
      python3-venv tar unzip zip zlib1g-dev bison flex gperf perl clang-19 lld-19 \
      libx11-dev libx11-xcb-dev libxext-dev libxfixes-dev libxi-dev libxrender-dev libxrandr-dev \
      libxcursor-dev libxkbcommon-dev libxkbcommon-x11-dev libxcb1-dev libxcb-glx0-dev libxcb-icccm4-dev \
      libxcb-image0-dev libxcb-keysyms1-dev libxcb-randr0-dev libxcb-render-util0-dev libxcb-shape0-dev \
      libxcb-shm0-dev libxcb-sync-dev libxcb-util-dev libxcb-xfixes0-dev libxcb-xinerama0-dev \
      libxcb-xkb-dev libxcb-cursor-dev libxcb-xinput-dev libxcb-dri3-dev libxcb-present-dev libxshmfence-dev \
      libegl1-mesa-dev libfontconfig1-dev libfreetype-dev libdbus-1-dev libatspi2.0-dev >/dev/null
    # ladybird.py refuses to run as root: build as an unprivileged user.
    id wors-build >/dev/null 2>&1 || useradd -m -s /bin/sh wors-build
    mkdir -p "$DIR/ladybird" && chown wors-build "$DIR/ladybird"
    runuser -u wors-build -- sh -eu -c '
      cd "$1"
      [ -x "$HOME/.cargo/bin/rustup" ] || curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain none
      export PATH="$HOME/.cargo/bin:$PATH"
      [ -d .git ] || git clone -q https://github.com/LadybirdBrowser/ladybird.git .
      git fetch -q origin "$2" && git checkout -q "$2"
      mkdir -p Build/release
      if grep -q "^LADYBIRD_BUILD_QT:" Build/release/CMakeCache.txt 2>/dev/null; then
        sed -i "s/^LADYBIRD_BUILD_QT:.*/LADYBIRD_BUILD_QT:BOOL=ON/" Build/release/CMakeCache.txt
      else
        echo "LADYBIRD_BUILD_QT:BOOL=ON" >> Build/release/CMakeCache.txt
      fi
      # Debian 13'"'"'s GCC 14 can'"'"'t compile this commit, so build with
      # clang 19 (the oldest Ladybird accepts; its CI uses clang 22), and keep
      # newer compilers'"'"' warnings from failing an older one.
      sed -i "s/^add_cxx_compile_options(-Werror)$/# add_cxx_compile_options(-Werror)  # off for clang 19 (WOrS probe)/" Meta/CMake/compile_options.cmake
      BUILD_PRESET=Release ./Meta/ladybird.py build --cc clang-19 --cxx clang++-19' sh "$DIR/ladybird" "$LADYBIRD_COMMIT"
    ls -l "$DIR/ladybird/Build/release/bin/ladybird" ;;
  *) echo "unknown engine: $ENGINE" >&2; exit 2 ;;
esac
