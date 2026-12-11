#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${1:-${REPO_ROOT}/.build/engine}"
ENGINE_IMAGE_VERSION="${ENGINE_IMAGE_VERSION:-0.1.0}"
IMAGE_TAG="gulugulu-cage/engine-image-builder:${ENGINE_IMAGE_VERSION}"
ARCHIVE_NAME="gulugulu-engine-arm64.tar.zst"
ZSTD_LEVEL="${ZSTD_LEVEL:-19}"

echo "==> [engine-image] Building reproducible Debian Trixie arm64 gulugulu-engine (${ENGINE_IMAGE_VERSION})..."
docker build \
    --platform linux/arm64 \
    --build-arg "ENGINE_IMAGE_VERSION=${ENGINE_IMAGE_VERSION}" \
    -t "${IMAGE_TAG}" \
    "${SCRIPT_DIR}"

mkdir -p "${OUT_DIR}"
OUT_DIR="$(cd "${OUT_DIR}" && pwd)"
WORK_TMP="$(mktemp -d "${OUT_DIR}/.tmp-engine-build.XXXXXX")"
CID=""
cleanup() {
    if [[ -n "${CID}" ]]; then
        docker rm -f "${CID}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_TMP}"
}
trap cleanup EXIT

CID="$(docker create --platform linux/arm64 "${IMAGE_TAG}" /bin/true)"

echo "==> [engine-image] Exporting bootable artifacts (vmlinuz, initrd.img, rootfs.ext4)..."
docker cp "${CID}:/artifacts/vmlinuz" "${OUT_DIR}/vmlinuz"
docker cp "${CID}:/artifacts/initrd.img" "${OUT_DIR}/initrd.img"
docker cp "${CID}:/artifacts/rootfs.ext4" "${OUT_DIR}/rootfs.ext4"
docker cp "${CID}:/artifacts/engine-meta.json" "${WORK_TMP}/engine-meta.json"
docker cp "${CID}:/artifacts/top-packages.txt" "${WORK_TMP}/top-packages.txt"

chmod 0644 "${OUT_DIR}/vmlinuz" "${OUT_DIR}/initrd.img" "${OUT_DIR}/rootfs.ext4"
touch "${OUT_DIR}/vmlinuz" "${OUT_DIR}/initrd.img" "${OUT_DIR}/rootfs.ext4"

echo "==> [engine-image] Packing standard distribution archive ${ARCHIVE_NAME} (zstd -T0 -${ZSTD_LEVEL})..."
TAR_EXTRA_ARGS=()
if COPYFILE_DISABLE=1 /usr/bin/tar --version 2>/dev/null | grep -qi "bsdtar"; then
    TAR_EXTRA_ARGS+=(--no-mac-metadata --uid 0 --gid 0 --uname root --gname root)
else
    TAR_EXTRA_ARGS+=(--owner=0 --group=0 --numeric-owner)
fi

if command -v zstd >/dev/null 2>&1; then
    (
        cd "${OUT_DIR}"
        COPYFILE_DISABLE=1 tar "${TAR_EXTRA_ARGS[@]}" -cf - vmlinuz initrd.img rootfs.ext4 \
            | zstd -T0 -"${ZSTD_LEVEL}" -f -o "${WORK_TMP}/${ARCHIVE_NAME}"
    )
else
    docker run --rm --platform linux/arm64 \
        -v "${OUT_DIR}:/out:ro" \
        -v "${WORK_TMP}:/work" \
        debian:trixie-slim sh -c "
            apt-get update -qq && apt-get install -y -qq --no-install-recommends zstd >/dev/null &&
            tar --owner=0 --group=0 --numeric-owner -C /out -cf - vmlinuz initrd.img rootfs.ext4 \
                | zstd -T0 -${ZSTD_LEVEL} -f -o /work/${ARCHIVE_NAME}
        "
fi

mv -f "${WORK_TMP}/${ARCHIVE_NAME}" "${OUT_DIR}/${ARCHIVE_NAME}"
chmod 0644 "${OUT_DIR}/${ARCHIVE_NAME}"

echo "==> [engine-image] Generating SHA-256 verification manifest (${OUT_DIR}/manifest.json)..."
python3 - "${OUT_DIR}" "${WORK_TMP}/engine-meta.json" "${ARCHIVE_NAME}" <<'PY'
import datetime
import hashlib
import json
import os
import sys

out_dir, meta_path, archive_name = sys.argv[1:4]

with open(meta_path, "r", encoding="utf-8") as f:
    meta = json.load(f)

def file_entry(filename: str) -> dict:
    full_path = os.path.join(out_dir, filename)
    h = hashlib.sha256()
    size = 0
    with open(full_path, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            h.update(chunk)
    return {
        "filename": filename,
        "sizeBytes": size,
        "sha256": h.hexdigest(),
    }

archive_info = file_entry(archive_name)
archive_info["compression"] = "zstd"

manifest = {
    "schemaVersion": 1,
    "name": "gulugulu-engine",
    "imageVersion": meta["imageVersion"],
    "architecture": "arm64",
    "baseDistribution": "debian:trixie-slim",
    "kernelVersion": meta["kernelVersion"],
    "pageSizeBytes": int(meta["pageSizeBytes"]),
    "builtAtUTC": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "archive": archive_info,
    "artifacts": {
        "vmlinuz": file_entry("vmlinuz"),
        "initrd": file_entry("initrd.img"),
        "rootfs": file_entry("rootfs.ext4"),
    },
    "components": meta.get("components", {}),
    "topPackages": meta.get("topPackages", []),
}

manifest_path = os.path.join(out_dir, "manifest.json")
with open(manifest_path, "w", encoding="utf-8") as mf:
    json.dump(manifest, mf, indent=2)
    mf.write("\n")

arch_mb_dec = archive_info["sizeBytes"] / 1_000_000.0
arch_mib = archive_info["sizeBytes"] / (1024.0 * 1024.0)
print(f"    Kernel Version : {manifest['kernelVersion']} (pageSize={manifest['pageSizeBytes']}B)")
print(f"    Archive Size   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB / {archive_info['sizeBytes']} bytes)")
print(f"    Archive SHA256 : {archive_info['sha256']}")
print("    Top 10 Installed Packages (KB):")
for idx, pkg in enumerate(manifest.get("topPackages", [])[:10], start=1):
    print(f"      {idx:2d}. {pkg['package']:<36s} {pkg['installedSizeKB']:>8d} KB  ({pkg['version']})")
PY

chmod +x "${SCRIPT_DIR}/build-engine-image.sh" 2>/dev/null || true
echo "==> [engine-image] All artifacts ready in ${OUT_DIR}:"
ls -lh \
    "${OUT_DIR}/vmlinuz" \
    "${OUT_DIR}/initrd.img" \
    "${OUT_DIR}/rootfs.ext4" \
    "${OUT_DIR}/${ARCHIVE_NAME}" \
    "${OUT_DIR}/manifest.json"
