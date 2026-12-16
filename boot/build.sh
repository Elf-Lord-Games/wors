#!/bin/bash
# Builds a bootable WOrS ISO with Debian live-build.
#
# Run it in a privileged Debian container from the repository root:
#   docker run --rm --privileged -v "$PWD:/src" -w /src debian:bookworm bash boot/build.sh
#
# Output: out/wors.iso, a hybrid ISO you can boot in a VM or write to a USB stick.

set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-/tmp/wors-live}"
OUT="$SRC/out"

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends live-build debootstrap ca-certificates rsync

rm -rf "$WORK"
mkdir -p "$WORK" "$OUT"
cd "$WORK"

lb config \
  --distribution bookworm \
  --archive-areas "main contrib non-free-firmware" \
  --binary-images iso-hybrid \
  --debian-installer none \
  --memtest none \
  --apt-recommends false \
  --iso-application "WOrS" \
  --iso-publisher "Elf Lord Studios" \
  --iso-volume "WOrS" \
  --bootappend-live "boot=live components persistence quiet splash hostname=wors username=user user-fullname=WOrS loglevel=3 vt.global_cursor_default=0 console=ttyS0,115200 console=tty0"

# `persistence` above: when a partition labelled "persistence" exists (Settings >
# Storage makes one, see docs/host-api.md), live-boot keeps the folders its
# persistence.conf lists across reboots. Without one, everything lives in RAM.

# ---------------------------------------------------------------- packages
cat > config/package-lists/wors.list.chroot <<'EOF'
live-boot
live-config
user-setup
sudo
live-config-systemd
systemd-sysv
linux-image-amd64
firmware-linux-free
firmware-misc-nonfree
firmware-realtek
firmware-iwlwifi
firmware-amd-graphics
network-manager
fdisk
e2fsprogs
dbus-user-session
libpam-systemd
cage
xwayland
chromium
python3
pipewire
pipewire-pulse
wireplumber
fonts-noto-color-emoji
fonts-dejavu-core
fonts-liberation2
ca-certificates
EOF

# ------------------------------------------------------------ WOrS itself
mkdir -p config/includes.chroot/opt/wors config/includes.chroot/opt/wors-host
rsync -a --delete \
  --exclude '.git' --exclude '.github' --exclude 'boot' --exclude 'out' --exclude '.claude' \
  --exclude 'node_modules' --exclude '.cache' --exclude 'test-results' --exclude 'playwright-report' \
  "$SRC/" config/includes.chroot/opt/wors/
install -m 0755 "$SRC/boot/host/wors-host.py" config/includes.chroot/opt/wors-host/wors-host.py
install -D -m 0644 "$SRC/boot/host/wors-host.service" config/includes.chroot/etc/systemd/system/wors-host.service
install -D -m 0755 "$SRC/boot/host/wors-session" config/includes.chroot/usr/local/bin/wors-session
# WOrS Unchained, so the Browser can load any site. Debian's chromium wrapper
# passes --load-extension for everything in this folder (/etc/chromium.d/extensions).
install -d config/includes.chroot/usr/share/chromium/extensions
ln -sfn /opt/wors/extension config/includes.chroot/usr/share/chromium/extensions/wors-unchained

# Log straight in on tty1 and start the WOrS session.
install -d config/includes.chroot/etc/systemd/system/getty@tty1.service.d
cat > config/includes.chroot/etc/systemd/system/getty@tty1.service.d/autologin.conf <<'EOF'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin user --noclear --skip-login --nohostname --noissue %I $TERM
EOF
install -d config/includes.chroot/etc/skel
cat > config/includes.chroot/etc/skel/.bash_profile <<'EOF'
if [ -z "$WAYLAND_DISPLAY" ] && [ "$(tty)" = "/dev/tty1" ]; then
  exec /usr/local/bin/wors-session
fi
EOF

# At shutdown, quit Chromium cleanly before systemd stops the login session.
install -D -m 0755 "$SRC/boot/host/wors-quit" config/includes.chroot/usr/local/bin/wors-quit
install -D -m 0644 "$SRC/boot/host/wors-quit.service" config/includes.chroot/etc/systemd/system/wors-quit.service
install -d config/includes.chroot/etc/systemd/system/session-.scope.d
printf '[Unit]\nBefore=wors-quit.service\n' > config/includes.chroot/etc/systemd/system/session-.scope.d/wors-quit.conf

# Boot diagnostics, written only to the serial port (CI reads it; you never see it).
install -D -m 0755 "$SRC/boot/host/wors-diag" config/includes.chroot/usr/local/bin/wors-diag
install -D -m 0644 "$SRC/boot/host/wors-diag.service" config/includes.chroot/etc/systemd/system/wors-diag.service

# A quiet console: the only boot messages you should see are WOrS's own.
install -d config/includes.chroot/etc/sysctl.d
echo 'kernel.printk = 3 3 3 3' > config/includes.chroot/etc/sysctl.d/20-quiet.conf
echo 'wors' > config/includes.chroot/etc/hostname

cat > config/hooks/live/0100-wors.hook.chroot <<'EOF'
#!/bin/sh
set -e
systemctl enable wors-host.service
systemctl enable wors-diag.service
systemctl enable wors-quit.service
# The account WOrS runs as. live-config only creates it when user-setup is
# installed, so make it here and don't depend on that.
id user >/dev/null 2>&1 || useradd -m -s /bin/bash -c WOrS user
for g in audio video input render netdev; do
  getent group "$g" >/dev/null && usermod -aG "$g" user
done
passwd -d user
systemctl enable NetworkManager.service || true
# Every folder persistence.conf lists (wors-host.py, PERSISTENCE_CONF) must exist
# in the image: live-boot can't overlay a folder that isn't there, and drops to
# an initramfs shell instead. /var/lib/wors is otherwise only made at runtime.
install -d -m 0755 /var/lib/wors /etc/NetworkManager/system-connections
# Chromium policy: no first-run nags, no default-browser prompts.
mkdir -p /etc/chromium/policies/managed
cat > /etc/chromium/policies/managed/wors.json <<'POL'
{
  "DefaultBrowserSettingEnabled": false,
  "MetricsReportingEnabled": false,
  "PromotionalTabsEnabled": false,
  "BrowserSignin": 0,
  "TranslateEnabled": false,
  "PasswordManagerEnabled": false
}
POL
EOF
chmod +x config/hooks/live/0100-wors.hook.chroot

# Don't sit at the boot menu: boot WOrS after 1 second (BIOS and UEFI).
cat > config/hooks/live/0200-boot-timeout.hook.binary <<'EOF'
#!/bin/sh
for f in $(find . -path '*isolinux*' -name '*.cfg'); do
  sed -i -e 's/^\([[:space:]]*\)timeout .*/\1timeout 10/I' "$f"
done
for f in $(find . -name 'isolinux.cfg' -path '*isolinux*'); do
  grep -qi '^timeout' "$f" || sed -i '1i timeout 10' "$f"
done
for f in $(find . -name 'grub.cfg' -path '*boot/grub*'); do
  if grep -q 'set timeout=' "$f"; then sed -i 's/set timeout=.*/set timeout=1/' "$f"; else sed -i '1i set timeout=1' "$f"; fi
done
echo "wors: boot menu timeouts:"; grep -ri 'timeout' $(find . -name '*.cfg' \( -path '*isolinux*' -o -path '*grub*' \)) || true
EOF
chmod +x config/hooks/live/0200-boot-timeout.hook.binary

lb build 2>&1 | tail -n 200

ISO="$(ls -1 ./*.iso | head -n 1)"
cp "$ISO" "$OUT/wors.iso"
ls -lh "$OUT/wors.iso"
