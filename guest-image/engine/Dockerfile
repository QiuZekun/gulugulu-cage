# syntax=docker/dockerfile:1
# Gulugulu Cage - Milestone 1 (v0.1, PRD v1.3) Pure Headless `gulugulu-engine` CLI Image Pipeline
#
# Reproducible multi-stage Debian Trixie arm64 headless micro-VM image:
# - Stage 1 (`rootfs`): installs 16KB-page Linux 6.12 arm64 kernel (`linux-image-arm64-16k`, aligned
#   with Apple Silicon pages for Virtio-Balloon reclamation), minimal systemd-free PID 1 (`engine-init`
#   -> `gulugulu-engined`), static `hev-socks5-tunnel`, `nftables`, `iproute2`, `util-linux`, `tzdata`,
#   `ca-certificates`, `curl`, `python3`, `procps`, `kmod`, and `mount` — with ZERO graphical, Wayland,
#   browser, font, DBus, IME, or compiler packages.
# - Stage 2 (`packager`): strips `/boot`, bare-metal DTBs, apt caches, docs/manpages/locales, and emits
#   deterministic `vmlinuz`, `initrd.img`, `rootfs.ext4`, and package size metadata (~80-120 MB zstd).

# Stage 1: Assemble minimal headless `gulugulu-engine` rootfs
FROM debian:trixie-slim AS rootfs

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        linux-image-arm64-16k \
        initramfs-tools \
        kmod \
        iproute2 \
        nftables \
        util-linux \
        mount \
        procps \
        tzdata \
        ca-certificates \
        curl \
        python3 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Create non-root `cage` user (uid=1000, gid=1000) and replace /etc/{localtime,timezone,machine-id}
# symlinks with regular files so per-cage mntns bind-mounts work cleanly for glibc/Python/Node/agy
RUN (getent group 1000 >/dev/null || groupadd -g 1000 cage) \
    && (id -u 1000 >/dev/null 2>&1 || useradd -m -u 1000 -g 1000 -d /home/cage -s /bin/sh cage) \
    && rm -f /etc/localtime /etc/timezone /etc/machine-id \
    && cp /usr/share/zoneinfo/Etc/UTC /etc/localtime \
    && printf 'Etc/UTC\n' > /etc/timezone \
    && printf '00000000000000000000000000000000\n' > /etc/machine-id \
    && chmod 0644 /etc/localtime /etc/timezone /etc/machine-id \
    && mkdir -p /data/cages /var/lib/cages /run/user/1000 \
    && chown 1000:1000 /home/cage /run/user/1000

# Install static hev-socks5-tunnel (v2.21.0 linux-arm64, MIT, SHA-256 verified)
ARG HEV_VERSION=2.21.0
ARG HEV_SHA256=06d08f6f9f14a7531b929a80db46e7157c7fbf71ea633bee7c6e2592b0af69ca
RUN curl -fsSL -o /usr/local/bin/hev-socks5-tunnel \
        "https://github.com/heiher/hev-socks5-tunnel/releases/download/${HEV_VERSION}/hev-socks5-tunnel-linux-arm64" \
    && printf '%s  /usr/local/bin/hev-socks5-tunnel\n' "${HEV_SHA256}" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/hev-socks5-tunnel

# Prune bare-metal hardware driver trees (GPU/Media/Sound/Wi-Fi/100GbE/Infiniband/USB/HID/Bluetooth)
# unused by headless Apple Virtualization.framework micro-VMs, then regenerate clean depmod & lean initrd.img
RUN printf 'MODULES=list\nCOMPRESS=gzip\n' > /etc/initramfs-tools/initramfs.conf \
    && printf 'RESUME=none\n' > /etc/initramfs-tools/conf.d/noresume.conf \
    && printf '%s\n' \
        virtio_pci \
        virtio_mmio \
        virtio_blk \
        virtio_console \
        virtio_rng \
        ext4 \
        > /etc/initramfs-tools/modules \
    && KVER="$(ls -1 /lib/modules | sort -V | tail -n 1)" \
    && KMOD_DIR="/lib/modules/${KVER}/kernel" \
    && rm -rf \
        "${KMOD_DIR}/sound" \
        "${KMOD_DIR}/drivers/media" \
        "${KMOD_DIR}/drivers/gpu" \
        "${KMOD_DIR}/drivers/iio" \
        "${KMOD_DIR}/drivers/infiniband" \
        "${KMOD_DIR}/drivers/bluetooth" \
        "${KMOD_DIR}/drivers/staging" \
        "${KMOD_DIR}/drivers/mmc" \
        "${KMOD_DIR}/drivers/mtd" \
        "${KMOD_DIR}/drivers/usb" \
        "${KMOD_DIR}/drivers/hid" \
        "${KMOD_DIR}/drivers/net/wireless" \
        "${KMOD_DIR}/drivers/net/ethernet" \
        "${KMOD_DIR}/drivers/net/usb" \
        "${KMOD_DIR}/drivers/net/can" \
        "${KMOD_DIR}/drivers/net/dsa" \
        "${KMOD_DIR}/drivers/net/wwan" \
        "${KMOD_DIR}/drivers/net/ieee802154" \
        "${KMOD_DIR}/drivers/net/hamradio" \
        "${KMOD_DIR}/drivers/net/fddi" \
    && depmod -a "${KVER}" \
    && mkinitramfs -o /tmp/initrd.img "${KVER}" \
    && cp "/boot/vmlinuz-${KVER}" /tmp/vmlinuz

# Install headless PID 1 init & vsock control daemon overlays
COPY overlay/sbin/engine-init /sbin/engine-init
COPY overlay/usr/local/bin/gulugulu-engined /usr/local/bin/gulugulu-engined
RUN chmod 0755 /sbin/engine-init /usr/local/bin/gulugulu-engined

# Build-time validation of mandatory headless kernel modules, zoneinfo presets, zero GUI/IME/compiler bloat,
# and export build metadata
ARG ENGINE_IMAGE_VERSION=0.1.0
RUN KVER="$(ls -1 /lib/modules | sort -V | tail -n 1)" \
    && for mod in \
        virtio_balloon \
        vmw_vsock_virtio_transport \
        tun \
        virtio_blk \
        nf_tables \
        nf_conntrack \
        nft_ct \
        nft_reject \
        nft_reject_inet \
        nft_reject_ipv4 \
        nf_reject_ipv4; do \
        modinfo -k "${KVER}" "${mod}" >/dev/null || { echo "Missing kernel module: ${mod}" >&2; exit 1; }; \
    done \
    && test -f /usr/share/zoneinfo/Etc/UTC \
    && test -f /usr/share/zoneinfo/Asia/Kolkata \
    && test -f /usr/share/zoneinfo/America/Los_Angeles \
    && test -f /usr/share/zoneinfo/Asia/Tokyo \
    && test -f /usr/share/zoneinfo/Asia/Singapore \
    && test -f /usr/share/zoneinfo/Europe/Istanbul \
    && test -f /usr/share/zoneinfo/Asia/Taipei \
    && test -f /etc/ssl/certs/ca-certificates.crt \
    && ! command -v sway >/dev/null 2>&1 \
    && ! command -v seatd >/dev/null 2>&1 \
    && ! command -v chromium >/dev/null 2>&1 \
    && ! command -v fcitx5 >/dev/null 2>&1 \
    && ! command -v dbus-daemon >/dev/null 2>&1 \
    && ! command -v wtype >/dev/null 2>&1 \
    && ! command -v gcc >/dev/null 2>&1 \
    && ! test -e /usr/local/bin/cage-wl-secctx \
    && ! dpkg -s systemd-sysv >/dev/null 2>&1 \
    && dpkg-query -W -f='${Installed-Size}\t${Package}\t${Version}\n' | sort -nr | head -n 15 > /tmp/top-packages.txt \
    && python3 - "${ENGINE_IMAGE_VERSION}" "${KVER}" "${HEV_VERSION}" <<'PY'
import json, subprocess, sys

img_ver, kver, hev_ver = sys.argv[1:4]

def pkg_ver(name: str) -> str:
    p = subprocess.run(["dpkg-query", "-W", "-f=${Version}", name], capture_output=True, text=True)
    return p.stdout.strip() if p.returncode == 0 else "unknown"

top_pkgs = []
with open("/tmp/top-packages.txt", "r", encoding="utf-8") as f:
    for line in f:
        parts = line.strip().split("\t")
        if len(parts) >= 3:
            top_pkgs.append({
                "package": parts[1],
                "version": parts[2],
                "installedSizeKB": int(parts[0]),
            })

meta = {
    "imageVersion": img_ver,
    "headless": True,
    "kernelVersion": kver,
    "pageSizeBytes": 16384,
    "components": {
        "hevSocks5Tunnel": hev_ver,
        "nftables": pkg_ver("nftables"),
        "iproute2": pkg_ver("iproute2"),
        "utilLinux": pkg_ver("util-linux"),
        "tzdata": pkg_ver("tzdata"),
        "caCertificates": pkg_ver("ca-certificates"),
        "curl": pkg_ver("curl"),
        "python3": pkg_ver("python3"),
        "procps": pkg_ver("procps"),
        "kmod": pkg_ver("kmod"),
    },
    "topPackages": top_pkgs[:10],
}
with open("/tmp/engine-meta.json", "w", encoding="utf-8") as out:
    json.dump(meta, out, indent=2)
PY

# Stage 2: Prune non-runtime files & assemble deterministic sparse rootfs.ext4
FROM debian:trixie-slim AS packager

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends e2fsprogs file findutils \
    && rm -rf /var/lib/apt/lists/*

COPY --from=rootfs / /target-rootfs

RUN mkdir -p /artifacts \
    && mv /target-rootfs/tmp/vmlinuz /artifacts/vmlinuz \
    && mv /target-rootfs/tmp/initrd.img /artifacts/initrd.img \
    && mv /target-rootfs/tmp/engine-meta.json /artifacts/engine-meta.json \
    && mv /target-rootfs/tmp/top-packages.txt /artifacts/top-packages.txt \
    && file /artifacts/vmlinuz | grep -q "ARM64 boot executable Image" \
    && rm -rf \
        /target-rootfs/boot/* \
        /target-rootfs/usr/lib/linux-image-* \
        /target-rootfs/tmp/* \
        /target-rootfs/var/cache/apt/* \
        /target-rootfs/var/lib/apt/lists/* \
        /target-rootfs/var/log/apt/* \
        /target-rootfs/var/log/dpkg.log \
        /target-rootfs/var/log/alternatives.log \
        /target-rootfs/usr/share/doc/* \
        /target-rootfs/usr/share/man/* \
        /target-rootfs/usr/share/info/* \
        /target-rootfs/usr/share/lintian/* \
        /target-rootfs/usr/share/locale/* \
        /target-rootfs/target-rootfs \
    && find /target-rootfs -type d -name "__pycache__" -prune -exec rm -rf {} + \
    && mkdir -p \
        /target-rootfs/proc \
        /target-rootfs/sys \
        /target-rootfs/dev \
        /target-rootfs/run \
        /target-rootfs/tmp \
        /target-rootfs/data/cages \
        /target-rootfs/var/lib/cages \
    && du -sh /target-rootfs \
    && mke2fs -t ext4 -q -F \
        -L gulugulu-engine \
        -U 00000000-0000-4000-8000-000000000101 \
        -E lazy_itable_init=0,lazy_journal_init=0 \
        -d /target-rootfs \
        /artifacts/rootfs.ext4 \
        512M
