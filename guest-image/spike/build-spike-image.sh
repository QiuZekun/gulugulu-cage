#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${1:-${REPO_ROOT}/.build/guest}"
IMAGE_TAG="gulugulu-cage/spike-guest-builder:0.3"

echo "==> [guest-image] Building Debian Trixie arm64 micro-VM artifacts..."
docker build --platform linux/arm64 -t "${IMAGE_TAG}" "${SCRIPT_DIR}"

mkdir -p "${OUT_DIR}"
CID="$(docker create --platform linux/arm64 "${IMAGE_TAG}" /bin/true)"
cleanup() {
    docker rm -f "${CID}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker cp "${CID}:/artifacts/vmlinuz" "${OUT_DIR}/vmlinuz"
docker cp "${CID}:/artifacts/initrd.img" "${OUT_DIR}/initrd.img"
docker cp "${CID}:/artifacts/rootfs.ext4" "${OUT_DIR}/rootfs.ext4"
touch "${OUT_DIR}/vmlinuz" "${OUT_DIR}/initrd.img" "${OUT_DIR}/rootfs.ext4"

echo "==> [guest-image] Artifacts exported to ${OUT_DIR}:"
ls -lh "${OUT_DIR}/vmlinuz" "${OUT_DIR}/initrd.img" "${OUT_DIR}/rootfs.ext4"
file "${OUT_DIR}/vmlinuz"
