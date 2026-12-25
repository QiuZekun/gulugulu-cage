# syntax=docker/dockerfile:1
# Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Pure Headless `gulugulu-engine` CLI & Toolchain Image Pipeline
#
# Reproducible multi-stage Debian Trixie arm64 headless micro-VM image:
# - Stage 1 (`toolchain`): fetches and checksum-verifies official `linux_arm64` Antigravity CLI (`agy`),
#   official Node.js LTS (`node` / `npm` / `npx` arm64), and static `hev-socks5-tunnel`, stripping headers/docs
#   so zero staging archives or extraction tools leak into the runtime rootfs.
# - Stage 2 (`rootfs`): installs 16KB-page Linux 6.12 arm64 kernel (`linux-image-arm64-16k`, aligned with
#   Apple Silicon pages for Virtio-Balloon reclamation), minimal systemd-free PID 1 (`engine-init` ->
#   `gulugulu-engined`), `agy` + Node LTS + Python 3 (`venv`/`pip`) + Git (`openssh-client`) + `ripgrep` (`rg`) +
#   `jq`/`less`/`file`, per-cage `/data/cages/<id>/home` skeleton, and `/etc/profile` `/usr/local/bin` PATH —
#   with ZERO graphical, Wayland, browser, font, DBus, IME, or compiler packages.
# - Stage 3 (`packager`): strips `/boot`, bare-metal DTBs, apt caches, docs/manpages/locales, and emits
#   deterministic `vmlinuz`, `initrd.img`, sparse `rootfs.ext4` (8192M), and package/component metadata.

# Stage 1: Fetch & checksum-verify reproducible arm64 binaries (`agy`, Node.js LTS, `hev-socks5-tunnel`)
FROM debian:trixie-slim AS toolchain

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        file \
        xz-utils \
    && rm -rf /var/lib/apt/lists/*

# 1. Static hev-socks5-tunnel (v2.21.0 linux-arm64, MIT, SHA-256 verified)
ARG HEV_VERSION=2.21.0
ARG HEV_SHA256=06d08f6f9f14a7531b929a80db46e7157c7fbf71ea633bee7c6e2592b0af69ca
RUN mkdir -p /opt/toolchain/bin /opt/toolchain/lib/node_modules \
    && curl -fsSL -o /opt/toolchain/bin/hev-socks5-tunnel \
        "https://github.com/heiher/hev-socks5-tunnel/releases/download/${HEV_VERSION}/hev-socks5-tunnel-linux-arm64" \
    && printf '%s  /opt/toolchain/bin/hev-socks5-tunnel\n' "${HEV_SHA256}" | sha256sum -c - \
    && chown 0:0 /opt/toolchain/bin/hev-socks5-tunnel \
    && chmod 0755 /opt/toolchain/bin/hev-socks5-tunnel \
    && file /opt/toolchain/bin/hev-socks5-tunnel | grep -q "ARM aarch64"

# 2. Official Google Antigravity CLI (`agy` linux_arm64, pinned release + dual SHA-512 & SHA-256 verification)
# Discovered via https://antigravity.google/cli/install.sh -> manifests/linux_arm64.json
ARG AGY_VERSION=1.5.30
ARG AGY_URL=https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm/cli_linux_arm64.tar.gz
ARG AGY_SHA256=7e03cd5ba796e4ee2c961e3085a1fe6561e7bb554e5f27f4c7535171c33ed192
ARG AGY_SHA512=9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83
RUN curl -fsSL -o /tmp/agy.tar.gz "${AGY_URL}" \
    && printf '%s  /tmp/agy.tar.gz\n' "${AGY_SHA256}" | sha256sum -c - \
    && printf '%s  /tmp/agy.tar.gz\n' "${AGY_SHA512}" | sha512sum -c - \
    && tar -xzf /tmp/agy.tar.gz -C /tmp antigravity \
    && mv /tmp/antigravity /opt/toolchain/bin/agy \
    && rm -f /tmp/agy.tar.gz \
    && chown 0:0 /opt/toolchain/bin/agy \
    && chmod 0755 /opt/toolchain/bin/agy \
    && file /opt/toolchain/bin/agy | grep -q "ARM aarch64" \
    && test "$(/opt/toolchain/bin/agy --version)" = "${AGY_VERSION}"

# 3. Official Node.js LTS (`linux-arm64`, SHA-256 verified against nodejs.org SHASUMS256.txt, C++ headers/docs stripped)
ARG NODE_VERSION=22.24.0
ARG NODE_SHA256=2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152
RUN curl -fsSL -o /tmp/node.tar.xz \
        "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.xz" \
    && printf '%s  /tmp/node.tar.xz\n' "${NODE_SHA256}" | sha256sum -c - \
    && mkdir -p /tmp/node-extract \
    && tar -xJf /tmp/node.tar.xz -C /tmp/node-extract --strip-components=1 \
    && rm -f /tmp/node.tar.xz \
    && mv /tmp/node-extract/bin/node /opt/toolchain/bin/node \
    && mv /tmp/node-extract/lib/node_modules/npm /opt/toolchain/lib/node_modules/npm \
    && rm -rf \
        /tmp/node-extract \
        /opt/toolchain/lib/node_modules/npm/docs \
        /opt/toolchain/lib/node_modules/npm/man \
    && ln -sf ../lib/node_modules/npm/bin/npm-cli.js /opt/toolchain/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /opt/toolchain/bin/npx \
    && chown -R 0:0 /opt/toolchain \
    && chmod 0755 \
        /opt/toolchain/bin/node \
        /opt/toolchain/lib/node_modules/npm/bin/npm-cli.js \
        /opt/toolchain/lib/node_modules/npm/bin/npx-cli.js \
    && file /opt/toolchain/bin/node | grep -q "ARM aarch64" \
    && test "$(/opt/toolchain/bin/node --version)" = "v${NODE_VERSION}" \
    && PATH="/opt/toolchain/bin:${PATH}" /opt/toolchain/bin/npm --version >/dev/null \
    && PATH="/opt/toolchain/bin:${PATH}" /opt/toolchain/bin/npx --version >/dev/null

# Stage 2: Assemble minimal headless `gulugulu-engine` rootfs
FROM debian:trixie-slim AS rootfs

ENV DEBIAN_FRONTEND=noninteractive
ARG HEV_VERSION=2.21.0
ARG AGY_VERSION=1.5.30
ARG NODE_VERSION=22.24.0

RUN apt-get update && apt-get install -y --no-install-recommends \
        linux-image-arm64-16k \
        initramfs-tools \
        kmod \
        iproute2 \
        nftables \
        e2fsprogs \
        util-linux \
        mount \
        procps \
        tzdata \
        ca-certificates \
        curl \
        python3 \
        python3-venv \
        python3-pip \
        git \
        openssh-client \
        ripgrep \
        jq \
        less \
        file \
        locales \
    && rm -f /usr/lib/locale/locale-archive \
    && for loc in en_US en_IN en_GB en_SG ja_JP tr_TR zh_TW zh_CN ko_KR de_DE fr_FR; do \
        localedef --no-archive -i "${loc}" -f UTF-8 "${loc}.UTF-8"; \
    done \
    && rm -f /usr/lib/locale/locale-archive \
    && python3 -c 'import hashlib, os; seen = {}; [((os.unlink(p), os.link(seen[h], p)) if h in seen else seen.setdefault(h, p)) for r, _, fs in os.walk("/usr/lib/locale") for f in sorted(fs) for p in [os.path.join(r, f)] if os.path.isfile(p) and not os.path.islink(p) for h in [hashlib.sha256(open(p, "rb").read()).hexdigest()]]' \
    && apt-get purge -y locales \
    && apt-get autoremove -y \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Install shared read-only `/usr/local/bin/{agy,node,npm,npx,hev-socks5-tunnel}` toolchain
COPY --from=toolchain /opt/toolchain/ /usr/local/

# Create non-root `cage` user (uid=1000, gid=1000), configure global `/usr/local/bin` PATH in `/etc/profile`,
# prepare `/etc/gulugulu/cage-home-skel` for per-cage `/data/cages/<id>/home` isolation, and replace
# `/etc/{localtime,timezone,machine-id,resolv.conf}` with regular files for clean per-cage mntns bind-mounts.
RUN (getent group 1000 >/dev/null || groupadd -g 1000 cage) \
    && (id -u 1000 >/dev/null 2>&1 || useradd -m -u 1000 -g 1000 -d /home/cage -s /bin/bash cage) \
    && usermod -s /bin/bash cage \
    && mkdir -p /etc/profile.d /etc/gulugulu/cage-home-skel/.gemini/antigravity-cli /etc/gulugulu/cage-home-skel/.gemini/config \
    && printf 'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"\nBROWSER="/usr/local/bin/gulugulu-open-url"\n' > /etc/environment \
    && printf '%s\n' \
        '# Ensure /usr/local/bin (shared agy & Node.js LTS) is always first in PATH' \
        'case ":${PATH:-}:" in' \
        '    *:/usr/local/bin:*) ;;' \
        '    *) PATH="/usr/local/bin:${PATH:-/usr/bin:/bin}" ;;' \
        'esac' \
        'export PATH' \
        ': "${BROWSER:=/usr/local/bin/gulugulu-open-url}"' \
        'export BROWSER' \
        > /etc/profile.d/gulugulu-toolchain.sh \
    && chmod 0644 /etc/environment /etc/profile.d/gulugulu-toolchain.sh \
    && if ! grep -q '/usr/local/bin' /etc/profile 2>/dev/null; then \
        printf '\n. /etc/profile.d/gulugulu-toolchain.sh\n' >> /etc/profile; \
    fi \
    && printf '%s\n' \
        '# Gulugulu Cage isolated home profile' \
        'if [ -f /etc/profile.d/gulugulu-toolchain.sh ]; then' \
        '    . /etc/profile.d/gulugulu-toolchain.sh' \
        'fi' \
        'if [ -n "${BASH_VERSION:-}" ] && [ -f "$HOME/.bashrc" ]; then' \
        '    . "$HOME/.bashrc"' \
        'fi' \
        > /etc/gulugulu/cage-home-skel/.profile \
    && printf '%s\n' \
        '# Gulugulu Cage isolated bashrc' \
        'if [ -f /etc/profile.d/gulugulu-toolchain.sh ]; then' \
        '    . /etc/profile.d/gulugulu-toolchain.sh' \
        'fi' \
        > /etc/gulugulu/cage-home-skel/.bashrc \
    && chmod 0644 /etc/gulugulu/cage-home-skel/.profile /etc/gulugulu/cage-home-skel/.bashrc \
    && chmod 0700 /etc/gulugulu/cage-home-skel/.gemini /etc/gulugulu/cage-home-skel/.gemini/antigravity-cli /etc/gulugulu/cage-home-skel/.gemini/config \
    && cp -a /etc/gulugulu/cage-home-skel/. /home/cage/ \
    && printf '%s\n' \
        '[safe]' \
        '	directory = /workspace/*' \
        > /etc/gitconfig \
    && chmod 0644 /etc/gitconfig \
    && rm -f /etc/localtime /etc/timezone /etc/machine-id \
    && cp /usr/share/zoneinfo/Etc/UTC /etc/localtime \
    && printf 'Etc/UTC\n' > /etc/timezone \
    && printf '00000000000000000000000000000000\n' > /etc/machine-id \
    && chmod 0644 /etc/localtime /etc/timezone /etc/machine-id \
    && mkdir -p /data/cages /var/lib/cages /run/gulugulu /run/gulugulu-cage /run/user/1000 /run/cages-empty /workspace \
    && chmod 0755 /data /data/cages /workspace \
    && chmod 0555 /run/cages-empty /run/gulugulu-cage \
    && chmod 0700 /home/cage /run/user/1000 /run/gulugulu \
    && chown -R 1000:1000 /home/cage /run/user/1000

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

# Install headless PID 1 init, vsock control daemon & same-cage OAuth URL forwarders
COPY overlay/sbin/engine-init /sbin/engine-init
COPY overlay/usr/local/bin/gulugulu-engined /usr/local/bin/gulugulu-engined
COPY overlay/usr/local/bin/gulugulu-open-url /usr/local/bin/gulugulu-open-url
COPY overlay/usr/local/bin/xdg-open /usr/local/bin/xdg-open
RUN chmod 0755 /sbin/engine-init /usr/local/bin/gulugulu-engined /usr/local/bin/gulugulu-open-url /usr/local/bin/xdg-open

# Build-time validation of mandatory headless kernel modules, zoneinfo presets, agy + developer toolchain,
# zero GUI/IME/compiler bloat, and export build metadata
ARG ENGINE_IMAGE_VERSION=0.2.2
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
    && ! test -e /usr/lib/locale/locale-archive \
    && LC_ALL=en_IN.UTF-8 LANG=en_IN.UTF-8 python3 -c "import locale; assert locale.setlocale(locale.LC_ALL, '')" \
    && LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8 python3 -c "import locale; assert locale.setlocale(locale.LC_ALL, '')" \
    && test -f /etc/ssl/certs/ca-certificates.crt \
    && test -x /usr/local/bin/agy \
    && test -x /usr/local/bin/gulugulu-open-url \
    && test -x /usr/local/bin/xdg-open \
    && test -x /usr/local/bin/node \
    && test -x /usr/local/bin/npm \
    && test -x /usr/local/bin/npx \
    && command -v git >/dev/null 2>&1 \
    && command -v ssh >/dev/null 2>&1 \
    && command -v rg >/dev/null 2>&1 \
    && command -v jq >/dev/null 2>&1 \
    && command -v less >/dev/null 2>&1 \
    && command -v file >/dev/null 2>&1 \
    && command -v mkfs.ext4 >/dev/null 2>&1 \
    && command -v e2fsck >/dev/null 2>&1 \
    && command -v blkid >/dev/null 2>&1 \
    && command -v dumpe2fs >/dev/null 2>&1 \
    && command -v pip3 >/dev/null 2>&1 \
    && su - cage -c 'command -v agy | grep -qx "/usr/local/bin/agy" && command -v xdg-open | grep -qx "/usr/local/bin/xdg-open" && test "$BROWSER" = "/usr/local/bin/gulugulu-open-url" && xdg-open --version >/dev/null && agy --version >/dev/null && node --version >/dev/null && npm --version >/dev/null && git --version >/dev/null && rg --version >/dev/null' \
    && ! command -v sway >/dev/null 2>&1 \
    && ! command -v seatd >/dev/null 2>&1 \
    && ! command -v chromium >/dev/null 2>&1 \
    && ! command -v fcitx5 >/dev/null 2>&1 \
    && ! command -v dbus-daemon >/dev/null 2>&1 \
    && ! command -v wtype >/dev/null 2>&1 \
    && ! command -v gcc >/dev/null 2>&1 \
    && ! command -v g++ >/dev/null 2>&1 \
    && ! command -v cc >/dev/null 2>&1 \
    && ! command -v clang >/dev/null 2>&1 \
    && ! test -e /usr/local/bin/cage-wl-secctx \
    && ! dpkg -s systemd-sysv >/dev/null 2>&1 \
    && dpkg-query -W -f='${Installed-Size}\t${Package}\t${Version}\n' | sort -nr | head -n 15 > /tmp/top-packages.txt \
    && python3 - "${ENGINE_IMAGE_VERSION}" "${KVER}" "${HEV_VERSION}" "${AGY_VERSION}" "${NODE_VERSION}" <<'PY'
import json, os, subprocess, sys

img_ver, kver, hev_ver, expected_agy_ver, expected_node_ver = sys.argv[1:6]

def pkg_ver(name: str) -> str:
    p = subprocess.run(["dpkg-query", "-W", "-f=${Version}", name], capture_output=True, text=True)
    return p.stdout.strip() if p.returncode == 0 else "unknown"

def cmd_out(argv: list[str]) -> str:
    p = subprocess.run(argv, capture_output=True, text=True, check=True)
    return p.stdout.strip()

agy_ver = cmd_out(["/usr/local/bin/agy", "--version"]).splitlines()[0].strip()
node_ver = cmd_out(["/usr/local/bin/node", "--version"]).splitlines()[0].strip().lstrip("v")
npm_ver = cmd_out(["/usr/local/bin/npm", "--version"]).splitlines()[0].strip()

if agy_ver != expected_agy_ver:
    raise SystemExit(f"agy version mismatch: expected {expected_agy_ver}, got {agy_ver}")
if node_ver != expected_node_ver:
    raise SystemExit(f"node version mismatch: expected {expected_node_ver}, got {node_ver}")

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
        "agy": agy_ver,
        "nodejs": node_ver,
        "npm": npm_ver,
        "git": pkg_ver("git"),
        "ripgrep": pkg_ver("ripgrep"),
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
with open("/etc/gulugulu-engine-version", "w", encoding="utf-8") as ver_out:
    ver_out.write(f"{img_ver}\n")
os.chmod("/etc/gulugulu-engine-version", 0o644)
os.makedirs("/etc/gulugulu", exist_ok=True)
with open("/etc/gulugulu/engine-release.json", "w", encoding="utf-8") as rel_out:
    json.dump({"imageVersion": img_ver, "kernelVersion": kver}, rel_out)
    rel_out.write("\n")
os.chmod("/etc/gulugulu/engine-release.json", 0o644)
PY

# Stage 3: Prune non-runtime files & assemble deterministic sparse rootfs.ext4 (8192M)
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
        /target-rootfs/root/.cache \
        /target-rootfs/root/.npm \
        /target-rootfs/home/cage/.cache \
        /target-rootfs/home/cage/.npm \
        /target-rootfs/home/cage/.bash_history \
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
        /target-rootfs/usr/share/i18n/* \
        /target-rootfs/usr/lib/locale/locale-archive \
        /target-rootfs/target-rootfs \
    && rm -f /target-rootfs/etc/resolv.conf \
    && touch /target-rootfs/etc/resolv.conf \
    && chmod 0644 /target-rootfs/etc/resolv.conf \
    && find /target-rootfs -type d -name "__pycache__" -prune -exec rm -rf {} + \
    && mkdir -p \
        /target-rootfs/proc \
        /target-rootfs/sys \
        /target-rootfs/dev \
        /target-rootfs/run \
        /target-rootfs/run/cages-empty \
        /target-rootfs/run/gulugulu-cage \
        /target-rootfs/run/gulugulu \
        /target-rootfs/tmp \
        /target-rootfs/data/cages \
        /target-rootfs/var/lib/cages \
        /target-rootfs/workspace \
    && chmod 0755 /target-rootfs/workspace \
    && chmod 0555 /target-rootfs/run/cages-empty /target-rootfs/run/gulugulu-cage \
    && chmod 0700 /target-rootfs/run/gulugulu \
    && du -sh /target-rootfs /target-rootfs/usr/local /target-rootfs/usr/local/bin/agy \
    && mke2fs -t ext4 -q -F \
        -L gulugulu-engine \
        -U 00000000-0000-4000-8000-000000000101 \
        -E lazy_itable_init=0,lazy_journal_init=0 \
        -d /target-rootfs \
        /artifacts/rootfs.ext4 \
        8192M
