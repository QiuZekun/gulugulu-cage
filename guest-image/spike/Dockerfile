# syntax=docker/dockerfile:1
# Gulugulu Cage - Step 0.1 / 0.2 / 0.3 Debian Trixie arm64 Micro-VM Guest Builder

# Stage 1: Compile lightweight Wayland wp-security-context-v1 socket helper (zero compiler bloat in rootfs)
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

# Stage 2: Assemble minimal Guest rootfs with Linux 6.12, netns/nftables, seatd, Sway 1.10, Chromium & slim CJK fonts
FROM debian:trixie-slim AS rootfs

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        linux-image-arm64-16k \
        initramfs-tools \
        kmod \
        udev \
        iproute2 \
        nftables \
        ca-certificates \
        curl \
        bind9-dnsutils \
        procps \
        mount \
        util-linux \
        python3 \
        tzdata \
        seatd \
        sway \
        chromium \
        fontconfig \
        fonts-liberation2 \
        fonts-noto-cjk \
    && rm -f /usr/share/fonts/opentype/noto/NotoSerifCJK-*.ttc \
    && fc-cache -f \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Create non-root cage user (uid=1000, gid=1000) and ensure /etc/{localtime,timezone,machine-id}
# exist as regular files (not symlinks) so per-cage mntns bind-mounts work cleanly for glibc/ICU/V8
RUN (getent group 1000 >/dev/null || groupadd -g 1000 cage) \
    && (id -u 1000 >/dev/null 2>&1 || useradd -m -u 1000 -g 1000 -d /home/cage -s /bin/sh cage) \
    && rm -f /etc/localtime /etc/timezone /etc/machine-id \
    && cp /usr/share/zoneinfo/Etc/UTC /etc/localtime \
    && printf 'Etc/UTC\n' > /etc/timezone \
    && printf '00000000000000000000000000000000\n' > /etc/machine-id \
    && chmod 0644 /etc/localtime /etc/timezone /etc/machine-id \
    && mkdir -p /var/lib/cages /run/user/1000 \
    && chown 1000:1000 /home/cage /run/user/1000

# Install static hev-socks5-tunnel (v2.21.0 linux-arm64, MIT, ~450 KB, <1 MB RSS per cage)
ARG HEV_VERSION=2.21.0
ARG HEV_SHA256=06d08f6f9f14a7531b929a80db46e7157c7fbf71ea633bee7c6e2592b0af69ca
RUN curl -fsSL -o /usr/local/bin/hev-socks5-tunnel \
        "https://github.com/heiher/hev-socks5-tunnel/releases/download/${HEV_VERSION}/hev-socks5-tunnel-linux-arm64" \
    && printf '%s  /usr/local/bin/hev-socks5-tunnel\n' "${HEV_SHA256}" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/hev-socks5-tunnel

# Build a lean initrd.img containing only Virtio & ext4 boot drivers (fast <1s cold boot)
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

# Install Wayland security-context helper, custom init/agent, borderless Sway config & locked Chromium policies
COPY --from=secctx-builder /usr/local/bin/cage-wl-secctx /usr/local/bin/cage-wl-secctx
COPY overlay/sbin/spike-init /sbin/spike-init
COPY overlay/usr/local/bin/spike-agent /usr/local/bin/spike-agent
COPY overlay/etc/sway/config /etc/sway/config
COPY overlay/etc/chromium/policies/managed/spike_lock.json /etc/chromium/policies/managed/spike_lock.json
RUN chmod 0755 /usr/local/bin/cage-wl-secctx /sbin/spike-init /usr/local/bin/spike-agent \
    && chmod 0755 /etc/sway /etc/chromium /etc/chromium/policies /etc/chromium/policies/managed \
    && chmod 0644 /etc/sway/config /etc/chromium/policies/managed/spike_lock.json

# Verify mandatory loadable modules & zoneinfo files exist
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
        nf_tables \
        nf_conntrack \
        nft_ct \
        nft_reject \
        nft_reject_inet \
        nft_reject_ipv4 \
        nf_reject_ipv4; do \
        modinfo -k "${KVER}" "${mod}" >/dev/null || { echo "Missing kernel module: ${mod}" >&2; exit 1; }; \
    done \
    && test -f /usr/share/zoneinfo/Asia/Kolkata \
    && test -f /usr/share/zoneinfo/America/Los_Angeles

# Stage 3: Assemble clean rootfs.ext4 (without /boot duplication, docs, or build tmp)
FROM debian:trixie-slim AS packager

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends e2fsprogs file \
    && rm -rf /var/lib/apt/lists/*

COPY --from=rootfs / /target-rootfs

RUN mkdir -p /artifacts \
    && mv /target-rootfs/tmp/vmlinuz /artifacts/vmlinuz \
    && mv /target-rootfs/tmp/initrd.img /artifacts/initrd.img \
    && file /artifacts/vmlinuz | grep -q "ARM64 boot executable Image" \
    && rm -rf \
        /target-rootfs/boot/* \
        /target-rootfs/tmp/* \
        /target-rootfs/var/cache/apt/* \
        /target-rootfs/var/lib/apt/lists/* \
        /target-rootfs/usr/share/doc/* \
        /target-rootfs/usr/share/man/* \
        /target-rootfs/usr/share/locale/* \
        /target-rootfs/target-rootfs \
    && mkdir -p /target-rootfs/proc /target-rootfs/sys /target-rootfs/dev /target-rootfs/run /target-rootfs/tmp \
    && du -sh /target-rootfs \
    && mke2fs -t ext4 -q -F -L gulugulu-root -d /target-rootfs /artifacts/rootfs.ext4 1792M
