# syntax=docker/dockerfile:1
# Gulugulu Cage - Milestone 1 (v0.1) Step 1.1 Formal `gulugulu-engine` Image Pipeline
#
# Reproducible multi-stage Debian Trixie arm64 micro-VM image:
# - Stage 1 (`secctx-builder`): compiles Wayland `wp-security-context-v1` socket isolator (`cage-wl-secctx`)
#   with zero compiler toolchain carried into final rootfs.
# - Stage 2 (`rootfs`): installs 16KB-page Linux 6.12 arm64 kernel (`linux-image-arm64-16k`), minimal
#   systemd-free PID 1 runtime, `hev-socks5-tunnel`, `nftables`, `udev` + `seatd` + `sway 1.10`
#   (XWayland disabled), `chromium` (non-root `cage` uid=1000 USER_NS sandbox), slim CJK Sans +
#   Liberation fonts, and `fcitx5` + `fcitx5-pinyin` Wayland native Chinese IME stack.
# - Stage 3 (`packager`): strips `/boot`, bare-metal DTBs, apt caches, docs/manpages/locales, and emits
#   deterministic `vmlinuz`, `initrd.img`, `rootfs.ext4`, and package size metadata.

# Stage 1: Compile lightweight Wayland wp-security-context-v1 helper
FROM debian:trixie-slim AS secctx-builder

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        gcc \
        libc6-dev \
        libwayland-bin \
        libwayland-dev \
        wayland-protocols \
    && rm -rf /var/lib/apt/lists/*

COPY src/cage-wl-secctx.c /tmp/cage-wl-secctx.c
RUN wayland-scanner client-header \
        /usr/share/wayland-protocols/staging/security-context/security-context-v1.xml \
        /tmp/security-context-v1-client-protocol.h \
    && wayland-scanner private-code \
        /usr/share/wayland-protocols/staging/security-context/security-context-v1.xml \
        /tmp/security-context-v1-protocol.c \
    && gcc -O2 -Wall -Wextra -I/tmp \
        /tmp/cage-wl-secctx.c \
        /tmp/security-context-v1-protocol.c \
        -o /usr/local/bin/cage-wl-secctx \
        -lwayland-client \
    && strip /usr/local/bin/cage-wl-secctx \
    && chmod 0755 /usr/local/bin/cage-wl-secctx

# Stage 2: Assemble minimal `gulugulu-engine` rootfs
FROM debian:trixie-slim AS rootfs

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        linux-image-arm64-16k \
        initramfs-tools \
        kmod \
        udev \
        iproute2 \
        nftables \
        util-linux \
        mount \
        procps \
        tzdata \
        ca-certificates \
        curl \
        bind9-dnsutils \
        python3 \
        seatd \
        sway \
        chromium \
        fontconfig \
        fonts-liberation2 \
        fonts-noto-cjk \
        fcitx5 \
        fcitx5-pinyin \
        fcitx5-frontend-gtk3 \
        fcitx5-frontend-gtk4 \
        dbus-daemon \
        wtype \
        wl-clipboard \
    && rm -f /usr/share/fonts/opentype/noto/NotoSerifCJK-*.ttc \
    && fc-cache -f \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Create non-root `cage` user (uid=1000, gid=1000) and replace /etc/{localtime,timezone,machine-id}
# symlinks with regular files so per-cage mntns bind-mounts work cleanly for glibc/ICU/V8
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

# Build lean initrd.img containing only Virtio & ext4 boot drivers for sub-second kernel boot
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
    && depmod -a "${KVER}" \
    && mkinitramfs -o /tmp/initrd.img "${KVER}" \
    && cp "/boot/vmlinuz-${KVER}" /tmp/vmlinuz

# Install Wayland security-context helper & engine overlays (PID 1 init, engined, Sway, IME, Chromium lock)
COPY --from=secctx-builder /usr/local/bin/cage-wl-secctx /usr/local/bin/cage-wl-secctx
COPY overlay/sbin/engine-init /sbin/engine-init
COPY overlay/usr/local/bin/gulugulu-engined /usr/local/bin/gulugulu-engined
COPY overlay/etc/profile.d/gulugulu-wayland-ime.sh /etc/profile.d/gulugulu-wayland-ime.sh
COPY overlay/etc/sway/config /etc/sway/config
COPY overlay/etc/skel/.config/fcitx5/profile /etc/skel/.config/fcitx5/profile
COPY overlay/etc/skel/.config/fcitx5/config /etc/skel/.config/fcitx5/config
COPY overlay/etc/skel/.config/fcitx5/conf/classicui.conf /etc/skel/.config/fcitx5/conf/classicui.conf
COPY overlay/etc/chromium/policies/managed/gulugulu_lock.json /etc/chromium/policies/managed/gulugulu_lock.json

RUN chmod 0755 \
        /usr/local/bin/cage-wl-secctx \
        /sbin/engine-init \
        /usr/local/bin/gulugulu-engined \
    && chmod 0755 \
        /etc/sway \
        /etc/chromium \
        /etc/chromium/policies \
        /etc/chromium/policies/managed \
        /etc/skel/.config \
        /etc/skel/.config/fcitx5 \
        /etc/skel/.config/fcitx5/conf \
    && chmod 0644 \
        /etc/profile.d/gulugulu-wayland-ime.sh \
        /etc/sway/config \
        /etc/skel/.config/fcitx5/profile \
        /etc/skel/.config/fcitx5/config \
        /etc/skel/.config/fcitx5/conf/classicui.conf \
        /etc/chromium/policies/managed/gulugulu_lock.json \
    && mkdir -p /home/cage/.config/fcitx5/conf /root/.config/fcitx5/conf \
    && cp /etc/skel/.config/fcitx5/profile /home/cage/.config/fcitx5/profile \
    && cp /etc/skel/.config/fcitx5/config /home/cage/.config/fcitx5/config \
    && cp /etc/skel/.config/fcitx5/conf/classicui.conf /home/cage/.config/fcitx5/conf/classicui.conf \
    && cp /etc/skel/.config/fcitx5/profile /root/.config/fcitx5/profile \
    && cp /etc/skel/.config/fcitx5/config /root/.config/fcitx5/config \
    && cp /etc/skel/.config/fcitx5/conf/classicui.conf /root/.config/fcitx5/conf/classicui.conf \
    && chown -R 1000:1000 /home/cage/.config \
    && printf '%s\n' \
        'XDG_SESSION_TYPE=wayland' \
        'GTK_IM_MODULE=fcitx' \
        'QT_IM_MODULE=fcitx' \
        'XMODIFIERS=@im=fcitx' \
        'SDL_IM_MODULE=fcitx' \
        'GLFW_IM_MODULE=ibus' \
        > /etc/environment

# Build-time validation of mandatory kernel modules, fonts, fcitx5-pinyin, and export build metadata
ARG ENGINE_IMAGE_VERSION=0.1.0
RUN KVER="$(ls -1 /lib/modules | sort -V | tail -n 1)" \
    && for mod in \
        virtio_balloon \
        vmw_vsock_virtio_transport \
        virtio_gpu \
        tun \
        virtio_blk \
        evdev \
        virtio_input \
        xhci_pci \
        xhci_hcd \
        usbhid \
        hid_generic \
        uinput \
        nf_tables \
        nf_conntrack \
        nft_ct \
        nft_reject \
        nft_reject_inet \
        nft_reject_ipv4 \
        nf_reject_ipv4; do \
        modinfo -k "${KVER}" "${mod}" >/dev/null || { echo "Missing kernel module: ${mod}" >&2; exit 1; }; \
    done \
    && test -f /usr/lib/aarch64-linux-gnu/fcitx5/libpinyin.so \
    && test -f /usr/lib/aarch64-linux-gnu/fcitx5/libwaylandim.so \
    && test -f /usr/share/fcitx5/inputmethod/pinyin.conf \
    && test -x /usr/bin/wtype \
    && test -x /usr/bin/wl-copy \
    && test -x /usr/bin/fcitx5-remote \
    && python3 -c "import json; d=json.load(open('/etc/chromium/policies/managed/gulugulu_lock.json')); assert d['DefaultGeolocationSetting']==2 and d['QuicAllowed'] is False and d['DnsOverHttpsMode']=='off' and d['BookmarkBarEnabled'] is True and len([b for b in d['ManagedBookmarks'] if 'url' in b])==4" \
    && test -n "$(fc-list :lang=zh)" \
    && test -f /usr/share/zoneinfo/Asia/Kolkata \
    && test -f /usr/share/zoneinfo/America/Los_Angeles \
    && test -f /usr/share/zoneinfo/Asia/Tokyo \
    && test -f /usr/share/zoneinfo/Asia/Singapore \
    && test -f /usr/share/zoneinfo/Europe/Istanbul \
    && test -f /usr/share/zoneinfo/Asia/Taipei \
    && ! command -v gcc >/dev/null 2>&1 \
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
    "kernelVersion": kver,
    "pageSizeBytes": 16384,
    "components": {
        "chromium": pkg_ver("chromium"),
        "sway": pkg_ver("sway"),
        "seatd": pkg_ver("seatd"),
        "fcitx5": pkg_ver("fcitx5"),
        "fcitx5Pinyin": pkg_ver("fcitx5-pinyin"),
        "hevSocks5Tunnel": hev_ver,
        "nftables": pkg_ver("nftables"),
    },
    "topPackages": top_pkgs[:10],
}
with open("/tmp/engine-meta.json", "w", encoding="utf-8") as out:
    json.dump(meta, out, indent=2)
PY

# Stage 3: Prune non-runtime files & assemble deterministic rootfs.ext4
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
        1792M
