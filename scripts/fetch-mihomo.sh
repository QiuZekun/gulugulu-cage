#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Pinned official MetaCubeX/mihomo darwin-arm64 release & hardcoded SHA-256 digests
MIHOMO_VERSION="v1.19.35"
MIHOMO_ARCHIVE_NAME="mihomo-darwin-arm64-${MIHOMO_VERSION}.gz"
MIHOMO_UPSTREAM_URL="https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${MIHOMO_ARCHIVE_NAME}"
MIHOMO_ARCHIVE_SHA256="82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7"
MIHOMO_BINARY_SHA256="059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05"
MIHOMO_BINARY_SIZE="56733090"

OUT_DIR="${REPO_ROOT}/.build/mihomo"
CHECK_ONLY=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --check-cache)
            CHECK_ONLY=1
            shift
            ;;
        --out-dir)
            OUT_DIR="$2"
            shift 2
            ;;
        --out-dir=*)
            OUT_DIR="${1#*=}"
            shift
            ;;
        *)
            OUT_DIR="$1"
            shift
            ;;
    esac
done

TARGET_BIN="${OUT_DIR}/mihomo"
MANIFEST_JSON="${OUT_DIR}/manifest.json"

compute_sha256() {
    /usr/bin/shasum -a 256 "$1" | awk '{print tolower($1)}'
}

write_manifest() {
    local tmp_manifest="${MANIFEST_JSON}.$$.tmp"
    cat > "${tmp_manifest}" <<EOF
{
  "name": "mihomo",
  "version": "${MIHOMO_VERSION}",
  "platform": "darwin",
  "arch": "arm64",
  "sha256": "${MIHOMO_BINARY_SHA256}",
  "size": ${MIHOMO_BINARY_SIZE},
  "archiveName": "${MIHOMO_ARCHIVE_NAME}",
  "archiveSha256": "${MIHOMO_ARCHIVE_SHA256}",
  "license": "GPL-3.0",
  "upstreamRepo": "https://github.com/MetaCubeX/mihomo",
  "upstreamReleaseUrl": "https://github.com/MetaCubeX/mihomo/releases/tag/${MIHOMO_VERSION}"
}
EOF
    chmod 0644 "${tmp_manifest}"
    mv -f "${tmp_manifest}" "${MANIFEST_JSON}"
}

verify_cached_binary() {
    if [[ ! -x "${TARGET_BIN}" || ! -f "${MANIFEST_JSON}" ]]; then
        return 1
    fi
    local actual_size
    actual_size="$(stat -f '%z' "${TARGET_BIN}" 2>/dev/null || echo 0)"
    if [[ "${actual_size}" != "${MIHOMO_BINARY_SIZE}" ]]; then
        return 1
    fi
    local actual_sha
    actual_sha="$(compute_sha256 "${TARGET_BIN}")"
    if [[ "${actual_sha}" != "${MIHOMO_BINARY_SHA256}" ]]; then
        return 1
    fi
    python3 - "${MANIFEST_JSON}" "${MIHOMO_VERSION}" "${MIHOMO_BINARY_SHA256}" "${MIHOMO_BINARY_SIZE}" <<'PY' >/dev/null 2>&1 || return 1
import json
import sys

manifest_path, exp_ver, exp_sha, exp_size = sys.argv[1:5]
data = json.load(open(manifest_path, "r", encoding="utf-8"))
if data.get("version") != exp_ver:
    sys.exit(1)
if str(data.get("sha256", "")).lower() != exp_sha.lower():
    sys.exit(1)
if int(data.get("size", -1)) != int(exp_size):
    sys.exit(1)
PY
    return 0
}

if verify_cached_binary; then
    echo "==> [mihomo] Cache HIT: ${TARGET_BIN} (${MIHOMO_VERSION}, sha256=${MIHOMO_BINARY_SHA256:0:16}...)"
    exit 0
fi

if [[ "${CHECK_ONLY}" -eq 1 ]]; then
    echo "ERROR: Cached mihomo binary missing or SHA-256 mismatch at ${TARGET_BIN}" >&2
    exit 1
fi

mkdir -p "${OUT_DIR}"
STAGE_DIR="$(mktemp -d "${OUT_DIR}/.fetch-stage.XXXXXX")"
cleanup() {
    rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT

STAGED_GZ="${STAGE_DIR}/${MIHOMO_ARCHIVE_NAME}"
STAGED_BIN="${STAGE_DIR}/mihomo"

resolve_download_source() {
    local mirror="${GULUGULU_MIHOMO_MIRROR_URL:-}"
    if [[ -z "${mirror}" ]]; then
        echo "${MIHOMO_UPSTREAM_URL}"
        return 0
    fi
    # Support direct local file path, file:// URL, full .gz URL, or mirror base directory/URL
    if [[ -f "${mirror}" ]]; then
        echo "file://${mirror}"
        return 0
    fi
    if [[ -d "${mirror}" && -f "${mirror}/${MIHOMO_ARCHIVE_NAME}" ]]; then
        echo "file://${mirror}/${MIHOMO_ARCHIVE_NAME}"
        return 0
    fi
    if [[ "${mirror}" == *.gz ]]; then
        echo "${mirror}"
        return 0
    fi
    mirror="${mirror%/}"
    echo "${mirror}/${MIHOMO_ARCHIVE_NAME}"
}

# Optional local uncompressed binary override (still strictly verified against MIHOMO_BINARY_SHA256!)
if [[ -n "${GULUGULU_MIHOMO_LOCAL_BIN:-}" ]]; then
    if [[ ! -f "${GULUGULU_MIHOMO_LOCAL_BIN}" ]]; then
        echo "ERROR: GULUGULU_MIHOMO_LOCAL_BIN does not exist: ${GULUGULU_MIHOMO_LOCAL_BIN}" >&2
        exit 1
    fi
    echo "==> [mihomo] Copying from GULUGULU_MIHOMO_LOCAL_BIN (${GULUGULU_MIHOMO_LOCAL_BIN})..."
    cp -f "${GULUGULU_MIHOMO_LOCAL_BIN}" "${STAGED_BIN}"
else
    if [[ -n "${GULUGULU_MIHOMO_LOCAL_ARCHIVE:-}" ]]; then
        if [[ ! -f "${GULUGULU_MIHOMO_LOCAL_ARCHIVE}" ]]; then
            echo "ERROR: GULUGULU_MIHOMO_LOCAL_ARCHIVE does not exist: ${GULUGULU_MIHOMO_LOCAL_ARCHIVE}" >&2
            exit 1
        fi
        echo "==> [mihomo] Copying archive from GULUGULU_MIHOMO_LOCAL_ARCHIVE (${GULUGULU_MIHOMO_LOCAL_ARCHIVE})..."
        cp -f "${GULUGULU_MIHOMO_LOCAL_ARCHIVE}" "${STAGED_GZ}"
    else
        DOWNLOAD_URL="$(resolve_download_source)"
        echo "==> [mihomo] Fetching ${MIHOMO_ARCHIVE_NAME} (${MIHOMO_VERSION}) from ${DOWNLOAD_URL}..."
        if [[ "${DOWNLOAD_URL}" == file://* ]]; then
            LOCAL_SRC="${DOWNLOAD_URL#file://}"
            cp -f "${LOCAL_SRC}" "${STAGED_GZ}"
        else
            if ! /usr/bin/curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 --max-time 300 \
                -o "${STAGED_GZ}" "${DOWNLOAD_URL}"; then
                # Fallback: check macOS scutil System Proxy if env proxy wasn't exported in shell
                SYS_PROXY="$(python3 - <<'PY' 2>/dev/null || true
import re
import subprocess

out = subprocess.check_output(["/usr/sbin/scutil", "--proxy"], text=True, timeout=5)
def val(key: str) -> str:
    m = re.search(rf"^\s*{re.escape(key)}\s*:\s*(\S+)\s*$", out, re.M)
    return m.group(1) if m else ""

if val("HTTPSEnable") == "1" and val("HTTPSProxy") and val("HTTPSPort"):
    print(f"http://{val('HTTPSProxy')}:{val('HTTPSPort')}")
elif val("HTTPEnable") == "1" and val("HTTPProxy") and val("HTTPPort"):
    print(f"http://{val('HTTPProxy')}:{val('HTTPPort')}")
elif val("SOCKSEnable") == "1" and val("SOCKSProxy") and val("SOCKSPort"):
    print(f"socks5h://{val('SOCKSProxy')}:{val('SOCKSPort')}")
PY
)"
                if [[ -n "${SYS_PROXY}" ]]; then
                    echo "==> [mihomo] Retrying fetch via macOS system proxy (${SYS_PROXY})..."
                    /usr/bin/curl -fL --proxy "${SYS_PROXY}" --retry 3 --retry-delay 2 \
                        --connect-timeout 20 --max-time 300 -o "${STAGED_GZ}" "${DOWNLOAD_URL}"
                else
                    echo "ERROR: Failed to download mihomo from ${DOWNLOAD_URL}" >&2
                    exit 1
                fi
            fi
        fi
    fi

    ACTUAL_ARCHIVE_SHA="$(compute_sha256 "${STAGED_GZ}")"
    if [[ "${ACTUAL_ARCHIVE_SHA}" != "${MIHOMO_ARCHIVE_SHA256}" ]]; then
        echo "ERROR: mihomo archive SHA-256 verification FAILED!" >&2
        echo "  Expected : ${MIHOMO_ARCHIVE_SHA256}" >&2
        echo "  Actual   : ${ACTUAL_ARCHIVE_SHA}" >&2
        exit 1
    fi
    echo "    Verified archive SHA-256: ${ACTUAL_ARCHIVE_SHA}"
    /usr/bin/gzip -dc "${STAGED_GZ}" > "${STAGED_BIN}"
fi

ACTUAL_BIN_SHA="$(compute_sha256 "${STAGED_BIN}")"
if [[ "${ACTUAL_BIN_SHA}" != "${MIHOMO_BINARY_SHA256}" ]]; then
    echo "ERROR: Unpacked mihomo binary SHA-256 verification FAILED!" >&2
    echo "  Expected : ${MIHOMO_BINARY_SHA256}" >&2
    echo "  Actual   : ${ACTUAL_BIN_SHA}" >&2
    exit 1
fi

ACTUAL_BIN_SIZE="$(stat -f '%z' "${STAGED_BIN}")"
if [[ "${ACTUAL_BIN_SIZE}" != "${MIHOMO_BINARY_SIZE}" ]]; then
    echo "ERROR: Unpacked mihomo binary size mismatch (expected ${MIHOMO_BINARY_SIZE}, got ${ACTUAL_BIN_SIZE})" >&2
    exit 1
fi

chmod 0755 "${STAGED_BIN}"
xattr -cr "${STAGED_BIN}" 2>/dev/null || true

# Smoke-check Mach-O arm64 execution
VERSION_OUT="$("${STAGED_BIN}" -v)"
if [[ "${VERSION_OUT}" != *"${MIHOMO_VERSION}"* ]]; then
    echo "ERROR: mihomo -v output did not match ${MIHOMO_VERSION}: ${VERSION_OUT}" >&2
    exit 1
fi

mv -f "${STAGED_BIN}" "${TARGET_BIN}"
write_manifest

echo "==> [mihomo] Ready at ${TARGET_BIN} (${MIHOMO_VERSION}, ${MIHOMO_BINARY_SIZE} bytes, sha256=${MIHOMO_BINARY_SHA256})"
