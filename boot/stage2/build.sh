#!/bin/bash
# Builds the experimental stage-2 WOrS image: the Linux kernel and one
# initramfs holding init, the QuickJS host, cage and Chromium. No Debian
# userland, systemd, shell or Python is in it (docs/stage2.md).
#
# Run it in a Debian container from the repository root:
#   docker run --rm -v "$PWD:/src" -w /src debian:bookworm bash boot/stage2/build.sh
#
# Debian is only the parts bin: the kernel, Chromium, cage and the libraries
# they need are copied out of it, and nothing else.
#
# Output, in out/stage2/:
#   wors-stage2.img    a disk image with one EFI partition: dd it to a USB
#                      stick, or boot it in QEMU with OVMF. UEFI only.
#   wors.efi           the same thing as one file: kernel, command line and
#                      initramfs in a unified kernel image (UKI)
#   vmlinuz, initrd.zst  the two halves, for qemu -kernel/-initrd
#   sizes.txt

set -euo pipefail

SRC="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$SRC/out/stage2"
R=/tmp/wors-stage2-root
mkdir -p "$OUT"

PACKAGES="linux-image-amd64 chromium cage xwayland seatd udev kmod
  fonts-noto-color-emoji fonts-dejavu-core fonts-liberation2 fontconfig xkb-data libinput-bin ca-certificates
  build-essential curl cpio zstd systemd-boot-efi binutils mtools dosfstools fdisk rsync file"
export DEBIAN_FRONTEND=noninteractive
# shellcheck disable=SC2086
if ! dpkg -s $PACKAGES >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends $PACKAGES >/dev/null
fi

KVER="$(ls /lib/modules | sort -V | tail -n 1)"
echo "kernel $KVER, $(dpkg-query -W -f '${Package} ${Version}' chromium), $(dpkg-query -W -f '${Package} ${Version}' cage)"

# ------------------------------------------------------------ our own code
sh "$SRC/boot/stage2/host/build.sh" "$OUT/build"
cc -O2 -static -Wall -o "$OUT/build/init" "$SRC/boot/stage2/init.c"
strip "$OUT/build/init"

# ------------------------------------------------------------------- root
rm -rf "$R"
mkdir -p "$R"/{usr/bin,usr/sbin,usr/lib,usr/lib64,etc,proc,sys,dev,run,tmp,var/lib/wors,opt/wors-host,home/user,root}
# Merged /usr, as in Debian, so library paths from ldd work as they are.
ln -s usr/bin "$R/bin"; ln -s usr/sbin "$R/sbin"; ln -s usr/lib "$R/lib"; ln -s usr/lib64 "$R/lib64"
# The kernel gives init /dev/console before anything is mounted.
mknod -m 600 "$R/dev/console" c 5 1
mknod -m 666 "$R/dev/null" c 1 3

install -m 0755 "$OUT/build/init" "$R/init"
install -m 0755 "$OUT/build/wors-qjs" "$R/usr/bin/wors-qjs"
install -m 0644 "$SRC/boot/stage2/host/wors-host.js" "$R/opt/wors-host/wors-host.js"

mkdir -p "$R/opt/wors"
rsync -a --delete \
  --exclude '.git' --exclude '.github' --exclude 'boot' --exclude 'out' --exclude '.claude' \
  --exclude 'node_modules' --exclude '.cache' --exclude 'test-results' --exclude 'playwright-report' --exclude 'tests' \
  "$SRC/" "$R/opt/wors/"

# Copies a file to the same path in the image, following symlinks.
put() { mkdir -p "$R$(dirname "$2")"; cp -L "$1" "$R$2"; }

# Programs, at the paths init runs them from.
put "$(readlink -f /usr/bin/cage)" /usr/bin/cage
put "$(command -v seatd)" /usr/sbin/seatd
# cage refuses to start without Xwayland, though only X11 programs would start it, and there are none.
put /usr/bin/Xwayland /usr/bin/Xwayland
put /usr/bin/udevadm /usr/bin/udevadm
put /usr/lib/systemd/systemd-udevd /usr/lib/systemd/systemd-udevd

# Chromium: its folder, minus every translation but English.
mkdir -p "$R/usr/lib/chromium"
cp -a /usr/lib/chromium/. "$R/usr/lib/chromium/"
find "$R/usr/lib/chromium/locales" -type f ! -name 'en-US.pak' -delete

# Libraries: everything the dynamic programs above need, transitively.
ldd_all() {
  find "$R/usr" -type f \( -perm -u+x -o -name '*.so*' \) -print0 | xargs -0 file -N | grep -E 'ELF.*dynamic' | cut -d: -f1 |
    xargs -r -n 50 ldd 2>/dev/null | awk '/=> \//{print $3} /^\t\/lib64\//{print $1}' | sort -u
}
# NSS loads these at run time (Chromium's certificate store), and gdk-pixbuf etc. are not needed.
for f in /usr/lib/x86_64-linux-gnu/nss/*.so /usr/lib/x86_64-linux-gnu/lib{softokn3,freebl3,freeblpriv3,nssckbi,nssdbm3}.so; do
  [ -e "$f" ] && put "$f" "$f"
done
for pass in 1 2 3; do
  ldd_all | while read -r lib; do
    dest="$(readlink -f "$(dirname "$lib")")/$(basename "$lib")"
    [ -e "$R$dest" ] || put "$lib" "$dest"
  done
done
put /lib64/ld-linux-x86-64.so.2 /usr/lib64/ld-linux-x86-64.so.2
put /lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 /usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2

# Data: keyboard layouts, input quirks, udev rules and hardware database, fonts, certificates.
mkdir -p "$R/usr/share/X11" "$R/usr/share/libinput" "$R/usr/lib/udev" "$R/etc/udev" "$R/usr/share/fonts" "$R/etc/ssl/certs"
cp -a /usr/share/X11/xkb "$R/usr/share/X11/"
cp -a /usr/share/libinput/. "$R/usr/share/libinput/"
cp -a /usr/lib/udev/rules.d "$R/usr/lib/udev/"
cp -a /usr/lib/udev/*_id "$R/usr/lib/udev/" 2>/dev/null || true
udevadm hwdb --update --root="$R" 2>/dev/null || cp /usr/lib/udev/hwdb.bin "$R/usr/lib/udev/" 2>/dev/null || true
for d in truetype/dejavu truetype/liberation2 truetype/noto; do
  [ -d "/usr/share/fonts/$d" ] && mkdir -p "$R/usr/share/fonts/$d" && cp -a "/usr/share/fonts/$d/." "$R/usr/share/fonts/$d/"
done
cp -a /etc/fonts "$R/etc/"
mkdir -p "$R/usr/share/fontconfig" && cp -a /usr/share/fontconfig/. "$R/usr/share/fontconfig/"
fc-cache -s -y "$R" >/dev/null 2>&1 || true
cp -L /etc/ssl/certs/ca-certificates.crt "$R/etc/ssl/certs/"

# Kernel modules: graphics, input, USB, storage and virtio; not wireless, media or the rest.
M="/lib/modules/$KVER"
mkdir -p "$R$M/kernel"
cp -a "$M"/modules.order "$M"/modules.builtin* "$R$M/"
for d in drivers/gpu drivers/input drivers/hid drivers/usb drivers/virtio drivers/i2c drivers/video drivers/char \
         drivers/platform drivers/acpi drivers/block drivers/ata drivers/scsi drivers/nvme drivers/mmc drivers/firmware \
         drivers/net/ethernet drivers/net/virtio_net.ko drivers/net/net_failover.ko drivers/net/mii.ko drivers/media/cec \
         drivers/dma-buf drivers/iommu drivers/mfd drivers/pci net/core net/ipv6 net/packet lib crypto arch fs/fat fs/nls fs/ext4 fs/jbd2 fs/mbcache.ko; do
  [ -e "$M/kernel/$d" ] && mkdir -p "$R$M/kernel/$(dirname "$d")" && cp -a "$M/kernel/$d" "$R$M/kernel/$(dirname "$d")/"
done
depmod -b "$R" "$KVER"

# Who's who. udev rules use these group names.
cat > "$R/etc/passwd" <<'EOF'
root:x:0:0:root:/root:/nonexistent
user:x:1000:1000:WOrS:/home/user:/nonexistent
EOF
cat > "$R/etc/group" <<'EOF'
root:x:0:
tty:x:5:
disk:x:6:
audio:x:29:user
video:x:44:user
kvm:x:103:
input:x:104:user
render:x:105:user
sgx:x:106:
user:x:1000:
EOF
echo 'wors' > "$R/etc/hostname"
printf 'NAME="WOrS"\nID=wors\nPRETTY_NAME="WOrS (stage 2)"\n' > "$R/etc/os-release"
echo 'hosts: files' > "$R/etc/nsswitch.conf"
printf '127.0.0.1 localhost wors\n::1 localhost\n' > "$R/etc/hosts"
head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$R/etc/machine-id"
# Chromium policy: no first-run nags, no default-browser prompts (as in boot/build.sh).
mkdir -p "$R/etc/chromium/policies/managed"
cat > "$R/etc/chromium/policies/managed/wors.json" <<'EOF'
{
  "DefaultBrowserSettingEnabled": false,
  "MetricsReportingEnabled": false,
  "PromotionalTabsEnabled": false,
  "BrowserSignin": 0,
  "TranslateEnabled": false,
  "PasswordManagerEnabled": false
}
EOF
chown -R 1000:1000 "$R/home/user"
chmod 0700 "$R/root"

# ---------------------------------------------------------------- images
(cd "$R" && find . -print0 | sort -z | cpio --null -o -H newc --quiet) > "$OUT/initrd.cpio"
zstd -q -f -19 -T0 "$OUT/initrd.cpio" -o "$OUT/initrd.zst"
cp "/boot/vmlinuz-$KVER" "$OUT/vmlinuz"

# The last console= is /dev/console, where init and the programs it starts write: the serial port, not the screen.
CMDLINE="quiet loglevel=3 console=tty0 console=ttyS0,115200 vt.global_cursor_default=0"
echo -n "$CMDLINE" > "$OUT/build/cmdline.txt"
cp "$R/etc/os-release" "$OUT/build/os-release"
STUB=/usr/lib/systemd/boot/efi/linuxx64.efi.stub
# The classic UKI layout: the stub, then the sections it looks for.
objcopy \
  --add-section .osrel="$OUT/build/os-release" --change-section-vma .osrel=0x20000 \
  --add-section .cmdline="$OUT/build/cmdline.txt" --change-section-vma .cmdline=0x30000 \
  --add-section .linux="$OUT/vmlinuz" --change-section-vma .linux=0x2000000 \
  --add-section .initrd="$OUT/initrd.zst" --change-section-vma .initrd=0x3000000 \
  "$STUB" "$OUT/wors.efi"

# A GPT disk with one EFI system partition holding \EFI\BOOT\BOOTX64.EFI.
EFI_BYTES=$(stat -c %s "$OUT/wors.efi")
PART_MB=$(( EFI_BYTES / 1048576 + 16 ))
IMG="$OUT/wors-stage2.img"
rm -f "$IMG" "$OUT/build/esp.img"
truncate -s "${PART_MB}M" "$OUT/build/esp.img"
mformat -i "$OUT/build/esp.img" -F -v WORS ::
mmd -i "$OUT/build/esp.img" ::/EFI ::/EFI/BOOT
mcopy -i "$OUT/build/esp.img" "$OUT/wors.efi" ::/EFI/BOOT/BOOTX64.EFI
truncate -s $(( (PART_MB + 2) * 1048576 )) "$IMG"
echo "label: gpt
start=2048, size=$(( PART_MB * 2048 )), type=C12A7328-F81F-11D2-BA4B-00A0C93EC93B, name=WOrS" | sfdisk -q "$IMG"
dd if="$OUT/build/esp.img" of="$IMG" bs=1M seek=1 conv=notrunc status=none

{
  echo "kernel:            $(stat -c %s "$OUT/vmlinuz") bytes ($KVER)"
  echo "initramfs:         $(stat -c %s "$OUT/initrd.zst") bytes compressed (zstd -19), $(stat -c %s "$OUT/initrd.cpio") uncompressed"
  echo "wors.efi (UKI):    $EFI_BYTES bytes"
  echo "wors-stage2.img:   $(stat -c %s "$IMG") bytes"
  echo "chromium:          $(du -sb "$R/usr/lib/chromium" | cut -f1) bytes"
  echo "libraries:         $(du -sb --exclude=chromium --exclude=modules "$R/usr/lib" "$R/usr/lib64" | awk '{s+=$1} END {print s}') bytes"
  echo "kernel modules:    $(du -sb "$R/lib/modules" | cut -f1) bytes"
  echo "WOrS:              $(du -sb "$R/opt/wors" | cut -f1) bytes"
  echo "host:              $(stat -c %s "$R/usr/bin/wors-qjs") bytes wors-qjs + $(stat -c %s "$R/opt/wors-host/wors-host.js") bytes wors-host.js"
  echo "init:              $(stat -c %s "$R/init") bytes"
} | tee "$OUT/sizes.txt"
rm -f "$OUT/initrd.cpio"
