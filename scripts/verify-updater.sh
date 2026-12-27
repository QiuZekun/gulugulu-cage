#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_NATIVE_BIN="${DESKTOP_DIR}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
MAIN_BUNDLE="${DESKTOP_DIR}/dist/main/index.cjs"
PRELOAD_BUNDLE="${DESKTOP_DIR}/dist/preload/index.cjs"

E2E_APP_DIR="/tmp/gulu-updater-e2e"
E2E_APP_BUNDLE="${E2E_APP_DIR}/Gulugulu Cage.app"

KEEP_REPORT_DIR="${GULUGULU_UPDATER_REPORT_DIR:-}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --report-dir)
            KEEP_REPORT_DIR="$2"
            shift 2
            ;;
        --report-dir=*)
            KEEP_REPORT_DIR="${1#*=}"
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo "======================================================================"
echo " Gulugulu Cage — Dual-Layer In-App & Headless Engine Atomic Updater"
echo " Standalone .app 1.0.0 -> 1.0.1 E2E Hot-Upgrade & Tamper Defense Suite"
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi
if [[ ! -x "${ELECTRON_NATIVE_BIN}" ]]; then
    echo "ERROR: Native Electron binary not found at ${ELECTRON_NATIVE_BIN}. Run 'make build-desktop' first." >&2
    exit 1
fi

echo "==> [1/6] Syntax-checking bundles (node --check) & verifying virtualization entitlements..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
/usr/bin/codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(/usr/bin/codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: node --check & com.apple.security.virtualization entitlement verified."

WORK_DIR="$(mktemp -d /tmp/gulu-updater-work.XXXXXX)"
DEV_USERDATA="${WORK_DIR}/dev-userdata"
E2E_USERDATA="${WORK_DIR}/e2e-userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
DEV_KEYCHAIN="${KEYCHAIN_DIR}/updater-dev.keychain-db"
E2E_KEYCHAIN="${KEYCHAIN_DIR}/updater-e2e.keychain-db"
DEV_REPORT_JSON="${WORK_DIR}/updater-dev-report.json"
UPGRADE_REPORT_JSON="${WORK_DIR}/updater-upgrade-1.0.0-report.json"
RELAUNCH_REPORT_JSON="${WORK_DIR}/updater-relaunch-1.0.1-report.json"

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.updater.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-updater-kc-$$"

detach_any_test_dmgs() {
    python3 - "${WORK_DIR}" "${E2E_USERDATA}" <<'PY' 2>/dev/null || true
import plistlib
import subprocess
import sys

markers = [m for m in sys.argv[1:] if m]
out = subprocess.check_output(["/usr/bin/hdiutil", "info", "-plist"], timeout=10)
info = plistlib.loads(out)
for img in info.get("images", []):
    img_path = str(img.get("image-path", ""))
    if any(m in img_path for m in markers) or "Gulugulu-Cage-1.0.1-arm64.dmg" in img_path:
        for ent in img.get("system-entities", []):
            target = ent.get("mount-point") or ent.get("dev-entry")
            if target:
                subprocess.run(
                    ["/usr/bin/hdiutil", "detach", str(target), "-force"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
                break
PY
}

cleanup() {
    detach_any_test_dmgs
    pkill -9 -f "${E2E_APP_DIR}" >/dev/null 2>&1 || true
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${DEV_KEYCHAIN}" ]]; then
        security delete-keychain "${DEV_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    if [[ -f "${E2E_KEYCHAIN}" ]]; then
        security delete-keychain "${E2E_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    if [[ -n "${KEEP_REPORT_DIR}" ]]; then
        mkdir -p "${KEEP_REPORT_DIR}"
        for f in "${DEV_REPORT_JSON}" "${UPGRADE_REPORT_JSON}" "${RELAUNCH_REPORT_JSON}"; do
            [[ -f "${f}" ]] && cp -f "${f}" "${KEEP_REPORT_DIR}/" || true
        done
    fi
    rm -rf "${E2E_APP_DIR}" "${WORK_DIR}"
}
trap cleanup EXIT

rm -rf "${E2E_APP_DIR}"
mkdir -p "${E2E_APP_DIR}" "${DEV_USERDATA}" "${E2E_USERDATA}" "${KEYCHAIN_DIR}"

echo "==> [2/6] Building standalone v1.0.0 'Gulugulu Cage.app' into '${E2E_APP_BUNDLE}' (outside repo)..."
APP_VERSION="1.0.0" \
PACKAGE_SKIP_REBUILD="1" \
PACKAGE_SKIP_DMG="1" \
PACKAGE_BUILD_ROOT="${WORK_DIR}/pkg-1.0.0" \
    "${REPO_ROOT}/scripts/package-dmg.sh" >/dev/null

ditto "${WORK_DIR}/pkg-1.0.0/Gulugulu Cage.app" "${E2E_APP_BUNDLE}"
rm -rf "${WORK_DIR}/pkg-1.0.0"
/usr/bin/codesign --verify --deep --strict "${E2E_APP_BUNDLE}"
echo "    PASS: Standalone v1.0.0 app deployed at '${E2E_APP_BUNDLE}'."

echo "==> [3/6] Building signed v1.0.1 Release .dmg, SHA256SUMS.txt & tampered .dmg test fixture..."
REL_101_DIR="${WORK_DIR}/rel-1.0.1"
APP_VERSION="1.0.1" \
PACKAGE_SKIP_REBUILD="1" \
DMG_ZLIB_LEVEL="1" \
PACKAGE_BUILD_ROOT="${WORK_DIR}/pkg-1.0.1" \
RELEASE_DIR="${REL_101_DIR}" \
    "${REPO_ROOT}/scripts/package-dmg.sh" >/dev/null
rm -rf "${WORK_DIR}/pkg-1.0.1"

VALID_101_DMG="${REL_101_DIR}/Gulugulu-Cage-1.0.1-arm64.dmg"
if [[ ! -f "${VALID_101_DMG}" || ! -f "${REL_101_DIR}/SHA256SUMS.txt" ]]; then
    echo "FAIL: Expected v1.0.1 DMG or SHA256SUMS.txt missing in ${REL_101_DIR}" >&2
    exit 1
fi
(cd "${REL_101_DIR}" && /usr/bin/shasum -a 256 -c SHA256SUMS.txt >/dev/null)

# Construct a tampered/corrupted v1.0.1 .dmg (same byte length, flipped payload bytes in middle)
TAMPERED_DIR="${WORK_DIR}/tampered"
mkdir -p "${TAMPERED_DIR}"
TAMPERED_101_DMG="${TAMPERED_DIR}/Gulugulu-Cage-1.0.1-arm64.dmg"
cp -f "${VALID_101_DMG}" "${TAMPERED_101_DMG}"
python3 - "${TAMPERED_101_DMG}" <<'PY'
import os
import sys

p = sys.argv[1]
sz = os.path.getsize(p)
offset = max(4096, sz // 2)
with open(p, "r+b") as fp:
    fp.seek(offset)
    orig = fp.read(64)
    fp.seek(offset)
    fp.write(bytes((b ^ 0xFF) for b in orig))
PY

# Seed <E2E_USERDATA>/engine using instant APFS CoW clone (`cp -c` fallback `cp -f`) so v1.0.0 boots with current engine deployed
mkdir -p "${E2E_USERDATA}/engine"
for artifact in manifest.json vmlinuz initrd.img rootfs.ext4; do
    cp -c "${ENGINE_DIR}/${artifact}" "${E2E_USERDATA}/engine/${artifact}" 2>/dev/null || \
        cp -f "${ENGINE_DIR}/${artifact}" "${E2E_USERDATA}/engine/${artifact}"
done
echo "    PASS: Signed v1.0.1 DMG, SHA256SUMS.txt, tampered DMG & APFS CoW engine seeded."

echo "==> [4/6] Running E2E Updater Suite (Dev-Mode Guard + Tamper Defense + 1.0.0 -> 1.0.1 Atomic Swap & Auto-Relaunch + Dynamic Engine Patch Hot Upgrade)..."
python3 - \
    "${ELECTRON_NATIVE_BIN}" \
    "${DESKTOP_DIR}" \
    "${REPO_ROOT}" \
    "${E2E_APP_BUNDLE}" \
    "${REL_101_DIR}" \
    "${TAMPERED_101_DMG}" \
    "${DEV_USERDATA}" \
    "${DEV_KEYCHAIN}" \
    "${DEV_REPORT_JSON}" \
    "${E2E_USERDATA}" \
    "${E2E_KEYCHAIN}" \
    "${UPGRADE_REPORT_JSON}" \
    "${RELAUNCH_REPORT_JSON}" <<'PY'
from __future__ import annotations

import http.server
import json
import os
import plistlib
import re
import urllib.parse
import signal
import socket
import socketserver
import subprocess
import sys
import threading
import time

(
    electron_bin,
    desktop_dir,
    repo_root,
    e2e_app_bundle,
    rel_101_dir,
    tampered_dmg_path,
    dev_userdata,
    dev_keychain,
    dev_report_json,
    e2e_userdata,
    e2e_keychain,
    upgrade_report_json,
    relaunch_report_json,
) = sys.argv[1:14]

valid_dmg_name = "Gulugulu-Cage-1.0.1-arm64.dmg"
valid_dmg_path = os.path.join(rel_101_dir, valid_dmg_name)
valid_sums_path = os.path.join(rel_101_dir, "SHA256SUMS.txt")
valid_manifest_path = os.path.join(rel_101_dir, "manifest.json")
valid_engine_archive_path = os.path.join(rel_101_dir, "gulugulu-engine-arm64.tar.zst")

dmg_size = os.path.getsize(valid_dmg_path)
sums_size = os.path.getsize(valid_sums_path)

base_manifest = json.load(open(valid_manifest_path, "r", encoding="utf-8"))

def bump_patch_version(ver: str) -> str:
    clean = (ver or "0.2.2").strip().lstrip("v")
    parts = clean.split(".")
    if len(parts) >= 3 and parts[2].isdigit():
        return f"{parts[0]}.{parts[1]}.{int(parts[2]) + 1}"
    return f"{clean}.1"

base_engine_version = str(base_manifest.get("imageVersion") or "0.2.2").strip()
bumped_engine_version = bump_patch_version(base_engine_version)

# Build genuine bumped engine fixture (patching Guest /etc/gulugulu-engine-version to bumped_engine_version
# so P1-01 `built_image_version === expectedVersion` cold-boot verification passes authentically!)
bumped_engine_fixture_dir = os.path.join(os.path.dirname(rel_101_dir), f"sim-engine-{bumped_engine_version}")
subprocess.run(
    [
        sys.executable,
        os.path.join(repo_root, "scripts", "make-test-engine-bump-fixture.py"),
        os.path.join(repo_root, ".build", "engine"),
        bumped_engine_fixture_dir,
        bumped_engine_version,
    ],
    check=True,
)
bumped_engine_archive_path = os.path.join(
    bumped_engine_fixture_dir, "gulugulu-engine-arm64.tar.zst"
)
bump_manifest = json.load(
    open(os.path.join(bumped_engine_fixture_dir, "manifest.json"), "r", encoding="utf-8")
)
# Ensure manifest.json served after 302 CDN redirect strictly omits archive.downloadUrl (matching GitHub Releases!)
bump_manifest["archive"].pop("downloadUrl", None)

sha_changed_manifest = json.loads(json.dumps(base_manifest))
orig_sha = sha_changed_manifest["archive"]["sha256"].lower()
sha_changed_manifest["archive"]["sha256"] = (
    ("f" if orig_sha[0] != "f" else "e") + orig_sha[1:]
)

bump_manifest_bytes = (json.dumps(bump_manifest, indent=2) + "\n").encode("utf-8")
sha_changed_manifest_bytes = (json.dumps(sha_changed_manifest, indent=2) + "\n").encode("utf-8")

metrics_lock = threading.Lock()
redirect_metrics = {
    "manifest_302_hits": 0,
    "cdn_manifest_blob_hits": 0,
    "release_archive_hits": 0,
    "release_archive_range_headers": [],
    "cdn_archive_206_hits": 0,
    "forbidden_cdn_archive_requests": [],
    "dropped_first_archive_attempt": False,
}
cdn_base_origin = ""


class BaseAssetHTTPHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send_json_bytes(self, payload: bytes, status: int = 200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(payload)

    def _send_redirect_302(self, target_url: str):
        self.send_response(302)
        self.send_header("Location", target_url)
        self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()

    def _send_file_with_range(
        self,
        file_path: str,
        content_type: str = "application/octet-stream",
        simulate_drop_first_non_range: bool = False,
    ):
        if not os.path.isfile(file_path):
            self.send_error(404, "Not found")
            return
        file_size = os.path.getsize(file_path)
        range_hdr = self.headers.get("Range")
        start = 0
        end = file_size - 1
        is_partial = False
        if range_hdr:
            m = re.match(r"bytes=(\d+)-(\d*)", range_hdr.strip())
            if m:
                s = int(m.group(1))
                e = int(m.group(2)) if m.group(2) else file_size - 1
                if 0 <= s <= e < file_size:
                    start, end, is_partial = s, e, True

        should_drop = False
        if simulate_drop_first_non_range and not is_partial:
            with metrics_lock:
                if not redirect_metrics["dropped_first_archive_attempt"]:
                    redirect_metrics["dropped_first_archive_attempt"] = True
                    should_drop = True

        if is_partial and simulate_drop_first_non_range:
            with metrics_lock:
                redirect_metrics["cdn_archive_206_hits"] += 1

        length = end - start + 1
        self.send_response(206 if is_partial else 200)
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", '"gulu-updater-engine-etag"')
        if is_partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(length))
        self.send_header("Connection", "close")
        self.end_headers()

        max_to_send = (file_size // 4) if should_drop else length
        with open(file_path, "rb") as fp:
            fp.seek(start)
            rem = max_to_send
            while rem > 0:
                chunk = fp.read(min(1024 * 1024, rem))
                if not chunk:
                    break
                self.wfile.write(chunk)
                rem -= len(chunk)

        if should_drop:
            try:
                self.wfile.flush()
            except OSError:
                pass
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.close_connection = True


class CdnObjectStorageHandler(BaseAssetHTTPHandler):
    """Simulates cross-origin GitHub Releases object storage (`release-assets.githubusercontent.com`)."""

    def do_GET(self):
        p, _, q = self.path.partition("?")
        if p == "/cdn-blob/random-uuid-12345" and q == "sig=abc":
            with metrics_lock:
                redirect_metrics["cdn_manifest_blob_hits"] += 1
            self._send_json_bytes(bump_manifest_bytes)
            return
        if p == "/cdn-blob/dmg-uuid-101" and q == "sig=dmg":
            self._send_file_with_range(valid_dmg_path, "application/x-apple-diskimage")
            return
        if p == "/cdn-blob/sums-uuid-101" and q == "sig=sums":
            self._send_file_with_range(valid_sums_path, "text/plain; charset=utf-8")
            return
        if p == "/cdn-blob/engine-archive-uuid-67890" and q == "sig=def":
            self._send_file_with_range(
                bumped_engine_archive_path,
                "application/zstd",
                simulate_drop_first_non_range=True,
            )
            return
        if p.startswith("/cdn-blob/") and p.endswith(".tar.zst"):
            with metrics_lock:
                redirect_metrics["forbidden_cdn_archive_requests"].append(f"cdn:{self.path}")
            self.send_error(404, "Forbidden sibling archive request on CDN blob path")
            return
        self.send_error(404, f"Unknown CDN route: {self.path}")


class ReleaseAPIHandler(BaseAssetHTTPHandler):
    def do_GET(self):
        host = self.headers.get("Host", f"127.0.0.1:{self.server.server_address[1]}")
        base = f"http://{host}"
        p, _, q = self.path.partition("?")

        if p == "/api/test-metrics":
            with metrics_lock:
                snap_bytes = json.dumps(redirect_metrics).encode("utf-8")
            self._send_json_bytes(snap_bytes)
            return

        if p in (
            "/api/releases/latest",
            "/api/releases/tampered",
            "/api/releases/engine-bump",
            "/api/releases/engine-sha-changed",
            "/api/releases/engine-malformed-digest",
        ):
            dmg_route = (
                f"{base}/assets/tampered/{valid_dmg_name}"
                if p == "/api/releases/tampered"
                else f"{base}/releases/download/v1.0.1/{valid_dmg_name}"
            )
            if p == "/api/releases/engine-bump":
                manifest_route = f"{base}/releases/latest/download/manifest.json"
            elif p == "/api/releases/engine-sha-changed":
                manifest_route = f"{base}/assets/engine-sha-changed/manifest.json"
            elif p == "/api/releases/engine-malformed-digest":
                manifest_route = (
                    f"{base}/assets/engine-malformed-digest/manifest.json?{q}"
                    if q
                    else f"{base}/assets/engine-malformed-digest/manifest.json"
                )
            else:
                manifest_route = f"{base}/assets/valid/manifest.json"

            release_obj = {
                "tag_name": "v1.0.1",
                "name": "Gulugulu Cage v1.0.1",
                "body": "### v1.0.1 更新亮点\n- 修复 GitHub Releases 跨域名 302 跳转归档解析与支持 macOS 系统代理\n- SHA-256 防篡改校验与失败自动回滚",
                "published_at": "2026-12-18T10:00:00Z",
                "html_url": "https://github.com/QiuZekun/gulugulu-cage/releases/tag/v1.0.1",
                "assets": [
                    {
                        "name": valid_dmg_name,
                        "size": dmg_size,
                        "browser_download_url": dmg_route,
                    },
                    {
                        "name": "SHA256SUMS.txt",
                        "size": sums_size,
                        "browser_download_url": f"{base}/releases/download/v1.0.1/SHA256SUMS.txt",
                    },
                    {
                        "name": "manifest.json",
                        "size": os.path.getsize(valid_manifest_path),
                        "browser_download_url": manifest_route,
                    },
                ],
            }
            self._send_json_bytes(json.dumps(release_obj).encode("utf-8"))
            return

        # Cross-origin 302 redirect routes simulating GitHub Releases -> release-assets.githubusercontent.com
        if p == f"/releases/download/v1.0.1/{valid_dmg_name}":
            self._send_redirect_302(f"{cdn_base_origin}/cdn-blob/dmg-uuid-101?sig=dmg")
            return
        if p == "/releases/download/v1.0.1/SHA256SUMS.txt":
            self._send_redirect_302(f"{cdn_base_origin}/cdn-blob/sums-uuid-101?sig=sums")
            return
        if p == "/releases/latest/download/manifest.json":
            with metrics_lock:
                redirect_metrics["manifest_302_hits"] += 1
            self._send_redirect_302(f"{cdn_base_origin}/cdn-blob/random-uuid-12345?sig=abc")
            return
        if p == "/releases/latest/download/gulugulu-engine-arm64.tar.zst":
            rng = self.headers.get("Range")
            with metrics_lock:
                redirect_metrics["release_archive_hits"] += 1
                if rng and rng.startswith("bytes="):
                    redirect_metrics["release_archive_range_headers"].append(rng)
            self._send_redirect_302(f"{cdn_base_origin}/cdn-blob/engine-archive-uuid-67890?sig=def")
            return
        if p.startswith("/cdn-blob/") and p.endswith(".tar.zst"):
            with metrics_lock:
                redirect_metrics["forbidden_cdn_archive_requests"].append(f"release:{self.path}")
            self.send_error(404, "Forbidden sibling archive request on CDN blob path")
            return

        if p == f"/assets/valid/{valid_dmg_name}":
            self._send_file_with_range(valid_dmg_path, "application/x-apple-diskimage")
            return
        if p == f"/assets/tampered/{valid_dmg_name}":
            self._send_file_with_range(tampered_dmg_path, "application/x-apple-diskimage")
            return
        if p == "/assets/valid/SHA256SUMS.txt":
            self._send_file_with_range(valid_sums_path, "text/plain; charset=utf-8")
            return
        if p == "/assets/valid/manifest.json":
            self._send_file_with_range(valid_manifest_path, "application/json; charset=utf-8")
            return
        if p == "/assets/engine-bump/gulugulu-engine-arm64.tar.zst":
            self._send_file_with_range(bumped_engine_archive_path, "application/zstd")
            return
        if p in (
            "/assets/valid/gulugulu-engine-arm64.tar.zst",
            "/assets/engine-sha-changed/gulugulu-engine-arm64.tar.zst",
        ):
            self._send_file_with_range(valid_engine_archive_path, "application/zstd")
            return
        if p == "/assets/engine-bump/manifest.json":
            self._send_json_bytes(bump_manifest_bytes)
            return
        if p == "/assets/engine-sha-changed/manifest.json":
            self._send_json_bytes(sha_changed_manifest_bytes)
            return
        if p == "/assets/engine-malformed-digest/manifest.json":
            qs = urllib.parse.parse_qs(q, keep_blank_values=True)
            bad_digest = qs.get("digest", ["unknown"])[0]
            malformed_manifest = json.loads(json.dumps(sha_changed_manifest))
            malformed_manifest["imageVersion"] = "0.2.2"
            malformed_manifest["sourceDigest"] = bad_digest
            self._send_json_bytes(
                (json.dumps(malformed_manifest, indent=2) + "\n").encode("utf-8")
            )
            return

        self.send_error(404, f"Unknown route: {p}")


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


cdn_httpd = ThreadedHTTPServer(("127.0.0.1", 0), CdnObjectStorageHandler)
cdn_port = cdn_httpd.server_address[1]
cdn_base_origin = f"http://127.0.0.1:{cdn_port}"
cdn_thread = threading.Thread(target=cdn_httpd.serve_forever, daemon=True)
cdn_thread.start()

httpd = ThreadedHTTPServer(("127.0.0.1", 0), ReleaseAPIHandler)
port = httpd.server_address[1]
srv_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
srv_thread.start()
feed_url = f"http://127.0.0.1:{port}/api/releases/latest"

try:
    # -------------------------------------------------------------------------
    # Sub-test A: Unpacked Dev-Mode Protection (!app.isPackaged)
    # -------------------------------------------------------------------------
    dev_env = os.environ.copy()
    dev_env["GULUGULU_UPDATE_FEED_URL"] = feed_url
    dev_env["GULUGULU_VERIFY_APP_VERSION"] = "1.0.0"
    dev_env["GULUGULU_VERIFY_TIMEOUT_MS"] = "90000"
    dev_cmd = [
        electron_bin,
        desktop_dir,
        "--repo-root",
        repo_root,
        "--verify-updater",
        "--verify-phase",
        "dev-mode",
        "--user-data-dir",
        dev_userdata,
        "--keychain-path",
        dev_keychain,
        "--verify-output",
        dev_report_json,
    ]
    dev_proc = subprocess.Popen(dev_cmd, env=dev_env, start_new_session=True)
    try:
        dev_rc = dev_proc.wait(timeout=100.0)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(dev_proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        raise RuntimeError("Dev-mode updater protection test timed out after 100s")
    finally:
        try:
            os.killpg(dev_proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    assert dev_rc == 0 and os.path.isfile(dev_report_json), f"Dev-mode check failed rc={dev_rc}"
    dev_rep = json.load(open(dev_report_json, "r", encoding="utf-8"))
    assert dev_rep.get("ok") is True, f"Dev-mode report error: {json.dumps(dev_rep, indent=2)}"
    dev_sd = dev_rep["devModeAudit"]["sourceDigestRegressionAudit"]
    assert dev_sd["malformedFallbackToArchiveSha256"] is True
    assert dev_sd["identicalValid64HexDeduplicated"] is True
    assert dev_sd["distinctValid64HexDetectedUpdate"] is True
    assert os.path.isfile(electron_bin), "Dev-mode Electron binary must remain untouched!"

    # -------------------------------------------------------------------------
    # Sub-test B: Standalone '/tmp/gulu-updater-e2e/Gulugulu Cage.app' 1.0.0 -> 1.0.1
    # -------------------------------------------------------------------------
    standalone_exec = os.path.join(e2e_app_bundle, "Contents", "MacOS", "Gulugulu Cage")
    e2e_env = os.environ.copy()
    e2e_env["PATH"] = "/usr/bin:/bin"
    e2e_env["GULUGULU_UPDATE_FEED_URL"] = feed_url
    e2e_env["GULUGULU_VERIFY_TIMEOUT_MS"] = "150000"

    upgrade_cmd = [
        standalone_exec,
        "--verify-updater",
        "--verify-phase",
        "upgrade",
        "--user-data-dir",
        e2e_userdata,
        "--keychain-path",
        e2e_keychain,
        "--verify-output",
        upgrade_report_json,
        "--verify-post-relaunch-output",
        relaunch_report_json,
    ]

    # Note: Do NOT killpg in finally right after v1.0.0 exits because the detached updater helper
    # was deliberately spawned in its own session to swap 1.0.0 -> 1.0.1 and relaunch via `open -n`!
    proc_100 = subprocess.Popen(upgrade_cmd, cwd="/tmp", env=e2e_env, start_new_session=True)
    try:
        rc_100 = proc_100.wait(timeout=130.0)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc_100.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        raise RuntimeError("Standalone v1.0.0 upgrade trigger timed out after 130s")

    assert rc_100 == 0 and os.path.isfile(upgrade_report_json), (
        f"Standalone v1.0.0 exited with rc={rc_100}"
    )
    up_rep = json.load(open(upgrade_report_json, "r", encoding="utf-8"))
    assert up_rep.get("ok") is True, f"v1.0.0 upgrade report failed:\n{json.dumps(up_rep, indent=2)}"
    assert up_rep["appVersion"] == "1.0.0"
    assert up_rep["tamperCheck"]["intercepted"] is True
    assert up_rep["tamperCheck"]["errorCode"] == "DMG_SHA256_MISMATCH"
    assert len(up_rep["tamperCheck"]["remainingDmgOrPartFiles"]) == 0
    assert up_rep["uiAndAppOnlyCheck"]["engineUpdateAvailableOnAppOnlyBump"] is False
    assert up_rep["uiAndAppOnlyCheck"]["topbarDotRendered"] is True
    assert up_rep["uiAndAppOnlyCheck"]["restartingTriggered"] is True
    old_pid_100 = int(up_rep["pid"])

    # Wait for detached atomic swap helper + `open -n` relaunched v1.0.1 process to finish its audit
    deadline = time.monotonic() + 140.0
    while time.monotonic() < deadline:
        if os.path.isfile(relaunch_report_json):
            break
        time.sleep(0.25)

    if not os.path.isfile(relaunch_report_json):
        helper_log_path = os.path.join(e2e_userdata, "updates", "last-update.log")
        helper_log = (
            open(helper_log_path, "r", encoding="utf-8").read()
            if os.path.isfile(helper_log_path)
            else "<no last-update.log>"
        )
        raise RuntimeError(
            f"Timed out waiting for relaunched v1.0.1 report ({relaunch_report_json}).\nHelper log:\n{helper_log}"
        )

    rel_rep = json.load(open(relaunch_report_json, "r", encoding="utf-8"))
    assert rel_rep.get("ok") is True, (
        f"Relaunched v1.0.1 report failed:\n{json.dumps(rel_rep, indent=2)}"
    )
    new_pid_101 = int(rel_rep["pid"])
    assert new_pid_101 != old_pid_100, "Relaunched v1.0.1 must run in a brand-new PID"
    assert rel_rep["isPackaged"] is True
    assert rel_rep["appVersion"] == "1.0.1"

    # Wait up to 15s for v1.0.1 PID to finish graceful shutdownAllAndExit(0)
    exit_deadline = time.monotonic() + 15.0
    while time.monotonic() < exit_deadline:
        try:
            os.kill(new_pid_101, 0)
            time.sleep(0.15)
        except ProcessLookupError:
            break

    pa = rel_rep["postRelaunchAudit"]
    assert pa["upgradedTo101"] is True
    assert pa["leftoverStagingOrBackupBundles"] == []
    assert pa["leftoverUpdateDmgFiles"] == []
    assert pa["persistedCageFound"] is True
    assert pa["persistedKeychainSecretMatched"] is True
    assert pa["persistedCustomBookmarkFound"] is True
    assert pa["engineIntegrityOk"] is True
    assert pa["vmRunningOnBoot"] is True
    assert pa["upToDateAfterUpgrade"] is True
    assert pa["topbarDotClearedWhenUpToDate"] is True
    assert pa["engineShaChangedDetected"] is True
    sd_audit = pa["sourceDigestRegressionAudit"]
    assert sd_audit["malformedFallbackToArchiveSha256"] is True
    assert sd_audit["identicalValid64HexDeduplicated"] is True
    assert sd_audit["distinctValid64HexDetectedUpdate"] is True
    assert sd_audit["liveHttpMalformedFallbackVerified"] is True
    assert pa["engineVersionBumpDetected"] is True
    assert pa["engineHotUpgradedTo021"] is True
    assert pa["allFourSha256VerifiedAfterUpgrade"] is True
    assert pa["vmRunningAfterEngineHotUpgrade"] is True
    r302 = pa["githubRedirect302Audit"]
    assert r302["manifest302Hits"] >= 2 and r302["cdnManifestBlobHits"] >= 2
    assert r302["forbiddenCdnArchiveRequests"] == []
    assert r302["releaseArchiveHits"] >= 2 and len(r302["releaseArchiveRangeHeaders"]) >= 1
    assert r302["cdnArchive206Hits"] >= 1 and r302["resumedFromPartBytes"] > 0

    # Verify disk Info.plist of '/tmp/gulu-updater-e2e/Gulugulu Cage.app' is genuinely 1.0.1
    info_plist_path = os.path.join(e2e_app_bundle, "Contents", "Info.plist")
    with open(info_plist_path, "rb") as rf:
        pl = plistlib.load(rf)
    assert pl.get("CFBundleIdentifier") == "com.gulugulu.cage"
    assert pl.get("CFBundleShortVersionString") == "1.0.1", pl.get("CFBundleShortVersionString")
    assert pl.get("CFBundleVersion") == "1.0.1", pl.get("CFBundleVersion")

    print("----------------------------------------------------------------------")
    print(
        f"  Dev-Mode Guard (!pkg) : phase={dev_rep['devModeAudit']['phase']} | "
        f"canOpenDmg={dev_rep['devModeAudit']['canOpenDmg']} | Electron.app=UNTOUCHED"
    )
    print(
        f"  Assertion 1 (Tamper)  : intercepted={up_rep['tamperCheck']['intercepted']} "
        f"({up_rep['tamperCheck']['errorCode']}) | leftoverCorruptFiles=0 | v1.0.0=UNHARMED"
    )
    print(
        f"  Assertion 2 (Hot Swap): PID {old_pid_100} (v1.0.0) -> Atomic Swap & open -n -> "
        f"PID {new_pid_101} (v{rel_rep['appVersion']}) | Info.plist=1.0.1 | staging/backup=0"
    )
    print(
        f"  100% Data Preserved   : cage=e2e-persist-jp(JP/Asia/Tokyo) | KeychainSecret=OK | "
        f"Bookmarks=OK | HeadlessVM=RUNNING"
    )
    print(
        f"  Assertion 3 (Engine)  : appOnlySkipsEngine=True | shaChangeDetected=True | "
        f"malformedSourceDigestFallback=True ({sd_audit['testedMalformedValues'][:3]}) | "
        f"valid64HexDedup={sd_audit['identicalValid64HexDeduplicated']} | "
        f"302Redirect+Range206=OK (forbiddenCdnReqs=0) | 4/4_SHA256=True | "
        f"hotUpgradedEngine=v{base_engine_version}->v{bumped_engine_version} (VM hot-rebooted=True)"
    )
    print("----------------------------------------------------------------------")
finally:
    httpd.shutdown()
    httpd.server_close()
    cdn_httpd.shutdown()
    cdn_httpd.server_close()
PY

echo "==> [5/6] Verifying upgraded on-disk codesign & embedded com.apple.security.virtualization..."
UPGRADED_ENGINE_HOST="${E2E_APP_BUNDLE}/Contents/Resources/bin/gulugulu-engine-host"
/usr/bin/codesign --verify --strict "${UPGRADED_ENGINE_HOST}"
UPGRADED_ENT_XML="$(/usr/bin/codesign -d --entitlements - --xml "${UPGRADED_ENGINE_HOST}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${UPGRADED_ENT_XML}"; then
    echo "FAIL: Upgraded v1.0.1 embedded gulugulu-engine-host lost com.apple.security.virtualization!" >&2
    exit 1
fi
/usr/bin/codesign --verify --deep --strict "${E2E_APP_BUNDLE}"
echo "    PASS: Upgraded v1.0.1 bundle deep codesign & virtualization entitlement verified."

echo "==> [6/6] Verifying zero orphan processes & zero leftover mounted DMG volumes..."
sleep 0.5
for marker in "${E2E_APP_DIR}" "${DEV_USERDATA}" "${E2E_USERDATA}"; do
    if pgrep -f "${marker}" >/dev/null 2>&1; then
        echo "FAIL: Orphan process detected referencing ${marker}!" >&2
        pgrep -fl "${marker}" >&2 || true
        exit 1
    fi
done
if mount | grep -Fq "${WORK_DIR}"; then
    echo "FAIL: Leftover mounted DMG volume referencing ${WORK_DIR}!" >&2
    mount | grep -F "${WORK_DIR}" >&2 || true
    exit 1
fi

echo "======================================================================"
echo " ALL UPDATER E2E VERIFICATIONS (1.0.0 -> 1.0.1 HOT UPGRADE) PASSED!"
echo "======================================================================"
