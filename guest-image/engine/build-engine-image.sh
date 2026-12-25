#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

MODE="build"
if [[ "${1:-}" == "--check-cache" ]]; then
    MODE="check"
    shift
elif [[ "${1:-}" == "--ensure" ]]; then
    MODE="ensure"
    shift
fi

OUT_DIR="${1:-${REPO_ROOT}/.build/engine}"
ENGINE_IMAGE_VERSION="${ENGINE_IMAGE_VERSION:-0.2.2}"
IMAGE_TAG="gulugulu-cage/engine-image-builder:${ENGINE_IMAGE_VERSION}"
ARCHIVE_NAME="gulugulu-engine-arm64.tar.zst"
ZSTD_LEVEL="${ZSTD_LEVEL:-19}"

check_engine_cache() {
    python3 - "${SCRIPT_DIR}" "${OUT_DIR}" "${ENGINE_IMAGE_VERSION}" <<'PY'
import hashlib
import json
import os
import sys
import time

t0 = time.monotonic()
src_dir, out_dir, expected_img_ver = sys.argv[1:4]
manifest_path = os.path.join(out_dir, "manifest.json")

def sha256_file(path: str) -> tuple[int, str]:
    h = hashlib.sha256()
    total = 0
    with open(path, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            h.update(chunk)
    return total, h.hexdigest()

def compute_source_digest(root: str) -> str:
    entries: list[tuple[str, str]] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in ("__pycache__", ".git"))
        for fname in filenames:
            if fname == ".DS_Store" or fname.endswith(".pyc"):
                continue
            full_path = os.path.join(dirpath, fname)
            if not os.path.isfile(full_path) or os.path.islink(full_path):
                continue
            rel_path = os.path.relpath(full_path, root).replace(os.sep, "/")
            _, digest = sha256_file(full_path)
            entries.append((rel_path, digest))
    entries.sort(key=lambda item: item[0])
    canonical = "".join(f"{digest}  {rel_path}\n" for rel_path, digest in entries)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

if not os.path.isfile(manifest_path):
    print(f"missing manifest.json at {manifest_path}")
    sys.exit(1)

try:
    with open(manifest_path, "r", encoding="utf-8") as mf:
        manifest = json.load(mf)
except Exception as exc:
    print(f"invalid manifest.json ({exc})")
    sys.exit(1)

if not manifest.get("headless", False):
    print("manifest.json is not a headless engine build (headless != true)")
    sys.exit(1)

actual_img_ver = str(manifest.get("imageVersion") or "").strip()
if actual_img_ver != expected_img_ver:
    print(f"imageVersion mismatch (manifest={actual_img_ver or 'missing'} vs expected={expected_img_ver})")
    sys.exit(1)

components = manifest.get("components") or {}
missing_components = [k for k in ("agy", "nodejs", "npm", "git", "ripgrep") if not str(components.get(k, "")).strip()]
if missing_components:
    print(f"manifest.json missing toolchain components: {missing_components}")
    sys.exit(1)

expected_src_digest = str(manifest.get("sourceDigest", "")).lower()
actual_src_digest = compute_source_digest(src_dir)
if not expected_src_digest or actual_src_digest != expected_src_digest:
    print(
        f"sourceDigest mismatch (manifest={expected_src_digest[:16] or 'none'}... vs current={actual_src_digest[:16]}...)"
    )
    sys.exit(1)

targets: list[tuple[str, dict]] = []
if "archive" not in manifest or "artifacts" not in manifest:
    print("manifest.json missing archive or artifacts entries")
    sys.exit(1)

targets.append(("archive", manifest["archive"]))
for key in ("vmlinuz", "initrd", "rootfs"):
    if key not in manifest["artifacts"]:
        print(f"manifest.json missing artifacts.{key}")
        sys.exit(1)
    targets.append((key, manifest["artifacts"][key]))

for label, entry in targets:
    fname = entry.get("filename", "")
    fpath = os.path.join(out_dir, fname)
    if not fname or not os.path.isfile(fpath):
        print(f"missing artifact {fname or label} in {out_dir}")
        sys.exit(1)
    st_size = os.path.getsize(fpath)
    expected_size = int(entry.get("sizeBytes", -1))
    if st_size != expected_size:
        print(f"{fname} size mismatch (manifest={expected_size} vs actual={st_size})")
        sys.exit(1)
    actual_size, actual_sha = sha256_file(fpath)
    expected_sha = str(entry.get("sha256", "")).lower()
    if actual_size != expected_size or actual_sha != expected_sha:
        print(
            f"{fname} SHA-256 mismatch (manifest={expected_sha[:16]}... vs actual={actual_sha[:16]}...)"
        )
        sys.exit(1)

elapsed_ms = (time.monotonic() - t0) * 1000.0
print(
    f"==> [ensure-engine] Cache HIT in {elapsed_ms:.0f}ms: sourceDigest={actual_src_digest[:16]}... & 4/4 artifact SHA-256 verified; skipping Docker rebuild."
)
sys.exit(0)
PY
}

if [[ "${MODE}" == "check" ]]; then
    check_engine_cache
    exit $?
fi

if [[ "${MODE}" == "ensure" ]]; then
    if CACHE_MSG="$(check_engine_cache 2>&1)"; then
        echo "${CACHE_MSG}"
        exit 0
    else
        echo "==> [ensure-engine] Cache MISS (${CACHE_MSG}); triggering reproducible Docker build..."
    fi
fi

echo "==> [engine-image] Building reproducible headless Debian Trixie arm64 gulugulu-engine (${ENGINE_IMAGE_VERSION})..."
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
docker cp "${CID}:/artifacts/rootfs.ext4" "${WORK_TMP}/rootfs.raw.ext4"
docker cp "${CID}:/artifacts/engine-meta.json" "${WORK_TMP}/engine-meta.json"
docker cp "${CID}:/artifacts/top-packages.txt" "${WORK_TMP}/top-packages.txt"

# Materialize rootfs.ext4 as a true APFS sparse file (punching holes over 1 MiB zero runs while preserving 100% identical logical size & SHA-256)
python3 - "${WORK_TMP}/rootfs.raw.ext4" "${OUT_DIR}/rootfs.ext4" <<'PY'
import os, sys

src_path, dst_path = sys.argv[1:3]
chunk_size = 1024 * 1024
zero_chunk = b"\x00" * chunk_size
logical_size = os.path.getsize(src_path)

with open(src_path, "rb") as rf, open(dst_path, "wb") as wf:
    offset = 0
    while True:
        buf = rf.read(chunk_size)
        if not buf:
            break
        if buf == zero_chunk:
            offset += len(buf)
            wf.seek(offset, os.SEEK_SET)
        else:
            wf.write(buf)
            offset += len(buf)
    wf.truncate(logical_size)
os.unlink(src_path)
st = os.stat(dst_path)
print(
    f"    Sparse rootfs.ext4 : logical={st.st_size / (1024*1024):.0f} MiB, APFS allocated={st.st_blocks * 512 / (1024*1024):.1f} MiB"
)
PY

chmod 0644 "${OUT_DIR}/vmlinuz" "${OUT_DIR}/initrd.img" "${OUT_DIR}/rootfs.ext4"

echo "==> [engine-image] Packing standard distribution archive ${ARCHIVE_NAME} (zstd -T0 -${ZSTD_LEVEL})..."
TAR_EXTRA_ARGS=()
if COPYFILE_DISABLE=1 /usr/bin/tar --version 2>/dev/null | grep -qi "bsdtar"; then
    TAR_EXTRA_ARGS+=(--format gnutar --no-mac-metadata --uid 0 --gid 0 --uname root --gname root)
else
    TAR_EXTRA_ARGS+=(--format=gnu --owner=0 --group=0 --numeric-owner)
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
            tar --format=gnu --owner=0 --group=0 --numeric-owner -C /out -cf - vmlinuz initrd.img rootfs.ext4 \
                | zstd -T0 -${ZSTD_LEVEL} -f -o /work/${ARCHIVE_NAME}
        "
fi

mv -f "${WORK_TMP}/${ARCHIVE_NAME}" "${OUT_DIR}/${ARCHIVE_NAME}"
chmod 0644 "${OUT_DIR}/${ARCHIVE_NAME}"

echo "==> [engine-image] Generating sourceDigest & SHA-256 verification manifest (${OUT_DIR}/manifest.json)..."
python3 - "${SCRIPT_DIR}" "${OUT_DIR}" "${WORK_TMP}/engine-meta.json" "${ARCHIVE_NAME}" <<'PY'
import datetime
import hashlib
import json
import os
import sys

src_dir, out_dir, meta_path, archive_name = sys.argv[1:5]

with open(meta_path, "r", encoding="utf-8") as f:
    meta = json.load(f)

def sha256_file(full_path: str) -> tuple[int, str]:
    h = hashlib.sha256()
    size = 0
    with open(full_path, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            h.update(chunk)
    return size, h.hexdigest()

def compute_source_digest(root: str) -> str:
    entries: list[tuple[str, str]] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in ("__pycache__", ".git"))
        for fname in filenames:
            if fname == ".DS_Store" or fname.endswith(".pyc"):
                continue
            full_path = os.path.join(dirpath, fname)
            if not os.path.isfile(full_path) or os.path.islink(full_path):
                continue
            rel_path = os.path.relpath(full_path, root).replace(os.sep, "/")
            _, digest = sha256_file(full_path)
            entries.append((rel_path, digest))
    entries.sort(key=lambda item: item[0])
    canonical = "".join(f"{digest}  {rel_path}\n" for rel_path, digest in entries)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

def file_entry(filename: str) -> dict:
    full_path = os.path.join(out_dir, filename)
    size, digest = sha256_file(full_path)
    return {
        "filename": filename,
        "sizeBytes": size,
        "sha256": digest,
    }

source_digest = compute_source_digest(src_dir)
archive_info = file_entry(archive_name)
archive_info["compression"] = "zstd"

manifest = {
    "schemaVersion": 2,
    "name": "gulugulu-engine",
    "imageVersion": meta["imageVersion"],
    "headless": True,
    "architecture": "arm64",
    "baseDistribution": "debian:trixie-slim",
    "kernelVersion": meta["kernelVersion"],
    "pageSizeBytes": int(meta["pageSizeBytes"]),
    "sourceDigest": source_digest,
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
comps = manifest.get("components", {})
print(f"    Source Digest  : {source_digest}")
print(f"    Kernel Version : {manifest['kernelVersion']} (pageSize={manifest['pageSizeBytes']}B, headless=True)")
print(f"    Toolchain      : agy={comps.get('agy')} | node={comps.get('nodejs')} (npm={comps.get('npm')}) | python3={comps.get('python3')} | git={comps.get('git')} | rg={comps.get('ripgrep')}")
print(f"    Archive Size   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB / {archive_info['sizeBytes']} bytes)")
print(f"    Archive SHA256 : {archive_info['sha256']}")
print("    Top 10 Installed Packages (KB):")
for idx, pkg in enumerate(manifest.get("topPackages", [])[:10], start=1):
    print(f"      {idx:2d}. {pkg['package']:<36s} {pkg['installedSizeKB']:>8d} KB  ({pkg['version']})")
PY

echo "==> [engine-image] All headless artifacts ready in ${OUT_DIR}:"
ls -lh \
    "${OUT_DIR}/vmlinuz" \
    "${OUT_DIR}/initrd.img" \
    "${OUT_DIR}/rootfs.ext4" \
    "${OUT_DIR}/${ARCHIVE_NAME}" \
    "${OUT_DIR}/manifest.json"
