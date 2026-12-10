# syntax=docker/dockerfile:1
# Gulugulu Cage - Step 0.1 & Step 0.2 Minimal Debian Trixie arm64 Micro-VM Guest Builder

FROM debian:trixie-slim AS rootfs

ENV DEBIAN_FRONTEND=noninteractive

# Install Linux 6.12 arm64 16K-page kernel + Step 0.2 netns/nftables/DNS/HTTP tools
RUN apt-get update && apt-get install -y --no-install-recommends \
        linux-image-arm64-16k \
        initramfs-tools \
        kmod \
        iproute2 \
        nftables \
        ca-certificates \
        curl \
        bind9-dnsutils \
        procps \
        mount \
        python3 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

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

# Overlay custom /sbin/spike-init and /usr/local/bin/spike-agent
COPY overlay/sbin/spike-init /sbin/spike-init
COPY overlay/usr/local/bin/spike-agent /usr/local/bin/spike-agent
RUN chmod 0755 /sbin/spike-init /usr/local/bin/spike-agent

# Verify mandatory loadable modules exist in /lib/modules/<kver>
RUN KVER="$(ls -1 /lib/modules | sort -V | tail -n 1)" \
    && for mod in \
        virtio_balloon \
        vmw_vsock_virtio_transport \
        virtio_gpu \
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
    done

# Second stage assembles clean rootfs.ext4 (without /boot duplication, docs, or build tmp)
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
    && mke2fs -t ext4 -q -F -L gulugulu-root -d /target-rootfs /artifacts/rootfs.ext4 896M
