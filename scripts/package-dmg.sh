#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

APP_DISPLAY_NAME="Gulugulu Cage"
APP_BUNDLE_ID="com.gulugulu.cage"
DEFAULT_PKG_VERSION="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"].strip())' "${REPO_ROOT}/desktop/package.json")"
APP_VERSION="${APP_VERSION:-${DEFAULT_PKG_VERSION}}"
MIN_MACOS_VERSION="14.0"
ICON_BASENAME="GuluguluCage"

ICNS_SOURCE="${REPO_ROOT}/Resources/${ICON_BASENAME}.icns"
VZ_ENTITLEMENTS="${REPO_ROOT}/Resources/GuluguluCage.entitlements"
ELECTRON_APP_ENTITLEMENTS="${REPO_ROOT}/Resources/ElectronApp.entitlements"
ELECTRON_HELPER_ENTITLEMENTS="${REPO_ROOT}/Resources/ElectronHelper.entitlements"

ENGINE_DIR="${ENGINE_DIR:-${REPO_ROOT}/.build/engine}"
ENGINE_HOST_RELEASE_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
MIHOMO_DIR="${REPO_ROOT}/.build/mihomo"
MIHOMO_BIN="${MIHOMO_DIR}/mihomo"
THIRD_PARTY_LICENSES_SOURCE="${REPO_ROOT}/THIRD_PARTY_LICENSES"
LICENSE_SOURCE="${REPO_ROOT}/LICENSE"
ELECTRON_TEMPLATE_APP="${REPO_ROOT}/desktop/node_modules/electron/dist/Electron.app"

PACKAGE_BUILD_ROOT="${PACKAGE_BUILD_ROOT:-${REPO_ROOT}/.build/package}"
STAGED_APP="${PACKAGE_BUILD_ROOT}/${APP_DISPLAY_NAME}.app"
RELEASE_DIR="${RELEASE_DIR:-${REPO_ROOT}/dist/release}"
DMG_ZLIB_LEVEL="${DMG_ZLIB_LEVEL:-9}"
PACKAGE_SKIP_REBUILD="${PACKAGE_SKIP_REBUILD:-0}"
PACKAGE_SKIP_ENGINE_REBUILD="${PACKAGE_SKIP_ENGINE_REBUILD:-0}"
PACKAGE_SKIP_DMG="${PACKAGE_SKIP_DMG:-0}"
DMG_FILENAME="Gulugulu-Cage-${APP_VERSION}-arm64.dmg"
DMG_OUTPUT="${RELEASE_DIR}/${DMG_FILENAME}"

SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
IS_DEVELOPER_ID=0
if [[ -n "${SIGNING_IDENTITY}" && "${SIGNING_IDENTITY}" != "-" ]]; then
    IS_DEVELOPER_ID=1
fi

echo "======================================================================"
echo " Gulugulu Cage v${APP_VERSION} — macOS arm64 .app + .dmg Release Builder"
if [[ "${IS_DEVELOPER_ID}" -eq 1 ]]; then
    echo " Signing Mode : Developer ID Hardened Runtime (${SIGNING_IDENTITY})"
else
    echo " Signing Mode : Local Ad-hoc Self-Signing (-)"
fi
echo "======================================================================"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
    echo "ERROR: Gulugulu Cage packaging requires Apple Silicon macOS (arm64)." >&2
    exit 1
fi

DMG_TMP_DIR="$(mktemp -d /tmp/gulugulu-dmg-stage.XXXXXX)"
cleanup() {
    rm -rf "${DMG_TMP_DIR}"
}
trap cleanup EXIT

# 1. Ensure custom macOS .icns icon exists
if [[ ! -f "${ICNS_SOURCE}" ]]; then
    echo "==> [1/7] Generating custom macOS ${ICON_BASENAME}.icns icon..."
    "${REPO_ROOT}/scripts/generate-app-icon.sh" "${ICNS_SOURCE}"
else
    echo "==> [1/7] Verified custom macOS icon: ${ICNS_SOURCE}"
fi

# 2. Ensure headless engine distribution artifacts (.tar.zst + manifest.json) & pinned mihomo binary
"${REPO_ROOT}/scripts/fetch-mihomo.sh" "${MIHOMO_DIR}"

verify_prebuilt_engine_distribution() {
    python3 - "${REPO_ROOT}/guest-image/engine" "${ENGINE_DIR}" <<'PY'
import hashlib
import json
import os
import re
import sys

src_dir, engine_dir = sys.argv[1:3]
manifest_path = os.path.join(engine_dir, "manifest.json")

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
    return total, h.hexdigest().lower()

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
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest().lower()

if not os.path.isfile(manifest_path) or os.path.islink(manifest_path):
    raise SystemExit(f"ERROR: Missing prebuilt engine manifest.json at {manifest_path}")

with open(manifest_path, "r", encoding="utf-8") as mf:
    manifest = json.load(mf)

if manifest.get("headless") is not True:
    raise SystemExit("ERROR: Engine manifest.json must have headless=true")
if str(manifest.get("architecture", "")).strip() != "arm64":
    raise SystemExit(f"ERROR: Engine manifest architecture must be arm64 (got {manifest.get('architecture')!r})")

img_ver = str(manifest.get("imageVersion", "")).strip().lstrip("vV")
m_ver = re.match(r"^(\d+)\.(\d+)\.(\d+)", img_ver)
if not m_ver or (int(m_ver.group(1)), int(m_ver.group(2)), int(m_ver.group(3))) < (0, 2, 2):
    raise SystemExit(f"ERROR: Engine imageVersion '{img_ver}' is below minimum persistent-data-disk requirement 0.2.2")

components = manifest.get("components") or {}
missing_components = [k for k in ("agy", "nodejs", "npm", "git", "ripgrep") if not str(components.get(k, "")).strip()]
if missing_components:
    raise SystemExit(f"ERROR: Engine manifest missing required toolchain components: {missing_components}")

expected_src_digest = str(manifest.get("sourceDigest", "")).strip().lower()
actual_src_digest = compute_source_digest(src_dir)
if not expected_src_digest or expected_src_digest != actual_src_digest:
    raise SystemExit(
        f"ERROR: Prebuilt engine sourceDigest mismatch (manifest={expected_src_digest[:16] or 'none'}... vs repo={actual_src_digest[:16]}...)"
    )

artifacts = manifest.get("artifacts") or {}
for key in ("vmlinuz", "initrd", "rootfs"):
    entry = artifacts.get(key) or {}
    sha = str(entry.get("sha256", "")).strip().lower()
    sz = int(entry.get("sizeBytes", 0))
    if not re.fullmatch(r"[0-9a-f]{64}", sha) or sz <= 0:
        raise SystemExit(f"ERROR: Invalid manifest.artifacts.{key} metadata in {manifest_path}")

archive_meta = manifest.get("archive") or {}
archive_name = str(archive_meta.get("filename", "")).strip()
if archive_name != "gulugulu-engine-arm64.tar.zst":
    raise SystemExit(f"ERROR: Unexpected engine archive filename {archive_name!r}")
expected_sha = str(archive_meta.get("sha256", "")).strip().lower()
expected_size = int(archive_meta.get("sizeBytes", -1))
if not re.fullmatch(r"[0-9a-f]{64}", expected_sha) or expected_size <= 0:
    raise SystemExit("ERROR: Invalid manifest.archive sha256 or sizeBytes")

archive_path = os.path.join(engine_dir, archive_name)
if not os.path.isfile(archive_path) or os.path.islink(archive_path):
    raise SystemExit(f"ERROR: Prebuilt engine archive missing at {archive_path}")

st_size = os.path.getsize(archive_path)
if st_size != expected_size:
    raise SystemExit(f"ERROR: {archive_name} size mismatch (manifest={expected_size} vs actual={st_size})")

actual_size, actual_sha = sha256_file(archive_path)
if actual_size != expected_size or actual_sha != expected_sha:
    raise SystemExit(
        f"ERROR: {archive_name} SHA-256 mismatch (manifest={expected_sha[:16]}... vs actual={actual_sha[:16]}...)"
    )

print(
    f"    PASS: Verified prebuilt engine distribution v{img_ver} ({archive_name}: {actual_size} bytes, sha256={actual_sha[:16]}..., sourceDigest={actual_src_digest[:16]}...)."
)
PY
}

if [[ "${PACKAGE_SKIP_REBUILD}" != "1" ]]; then
    if [[ "${PACKAGE_SKIP_ENGINE_REBUILD}" == "1" ]]; then
        echo "==> [2/7] Verifying prebuilt headless engine archive & manifest (PACKAGE_SKIP_ENGINE_REBUILD=1)..."
        verify_prebuilt_engine_distribution
    else
        echo "==> [2/7] Ensuring headless engine distribution package (${ENGINE_DIR})..."
        "${REPO_ROOT}/guest-image/engine/build-engine-image.sh" --ensure "${ENGINE_DIR}"
        verify_prebuilt_engine_distribution
    fi

    # 3. Build Release gulugulu-engine-host & production Electron desktop bundles
    echo "==> [3/7] Building Release gulugulu-engine-host & production desktop bundles..."
    make -C "${REPO_ROOT}" build-engine-host build-desktop
else
    echo "==> [2-3/7] Using pre-verified engine & desktop artifacts (PACKAGE_SKIP_REBUILD=1)..."
    verify_prebuilt_engine_distribution
fi
node --check "${REPO_ROOT}/desktop/dist/main/index.cjs"
node --check "${REPO_ROOT}/desktop/dist/preload/index.cjs"

if [[ ! -d "${ELECTRON_TEMPLATE_APP}" ]]; then
    echo "ERROR: Electron template bundle missing at ${ELECTRON_TEMPLATE_APP}" >&2
    exit 1
fi
if [[ ! -x "${ENGINE_HOST_RELEASE_BIN}" ]]; then
    echo "ERROR: Release gulugulu-engine-host binary missing at ${ENGINE_HOST_RELEASE_BIN}" >&2
    exit 1
fi
if [[ ! -x "${MIHOMO_BIN}" ]]; then
    echo "ERROR: Pinned mihomo binary missing at ${MIHOMO_BIN}" >&2
    exit 1
fi
if [[ ! -f "${THIRD_PARTY_LICENSES_SOURCE}" ]]; then
    echo "ERROR: THIRD_PARTY_LICENSES missing at ${THIRD_PARTY_LICENSES_SOURCE}" >&2
    exit 1
fi

# 4. Assemble standalone Apple Silicon arm64 `Gulugulu Cage.app`
echo "==> [4/7] Assembling standalone '${APP_DISPLAY_NAME}.app' bundle..."
rm -rf "${STAGED_APP}"
mkdir -p "${PACKAGE_BUILD_ROOT}"
ditto "${ELECTRON_TEMPLATE_APP}" "${STAGED_APP}"

# Remove default Electron starter app & default icon
rm -f "${STAGED_APP}/Contents/Resources/default_app.asar"
rm -f "${STAGED_APP}/Contents/Resources/electron.icns"
cp -f "${ICNS_SOURCE}" "${STAGED_APP}/Contents/Resources/${ICON_BASENAME}.icns"

# Rename main executable
mv "${STAGED_APP}/Contents/MacOS/Electron" "${STAGED_APP}/Contents/MacOS/${APP_DISPLAY_NAME}"
chmod 0755 "${STAGED_APP}/Contents/MacOS/${APP_DISPLAY_NAME}"

# Embed Release Swift virtualization daemon & pinned standalone mihomo core into Contents/Resources/bin/
mkdir -p "${STAGED_APP}/Contents/Resources/bin"
cp -f "${ENGINE_HOST_RELEASE_BIN}" "${STAGED_APP}/Contents/Resources/bin/gulugulu-engine-host"
chmod 0755 "${STAGED_APP}/Contents/Resources/bin/gulugulu-engine-host"
cp -f "${MIHOMO_BIN}" "${STAGED_APP}/Contents/Resources/bin/mihomo"
chmod 0755 "${STAGED_APP}/Contents/Resources/bin/mihomo"
if [[ -f "${MIHOMO_DIR}/manifest.json" ]]; then
    cp -f "${MIHOMO_DIR}/manifest.json" "${STAGED_APP}/Contents/Resources/bin/mihomo-manifest.json"
    chmod 0644 "${STAGED_APP}/Contents/Resources/bin/mihomo-manifest.json"
fi

# Bundle open-source compliance notices (MIT LICENSE + GPL-3.0 standalone subprocess THIRD_PARTY_LICENSES)
cp -f "${THIRD_PARTY_LICENSES_SOURCE}" "${STAGED_APP}/Contents/Resources/THIRD_PARTY_LICENSES"
chmod 0644 "${STAGED_APP}/Contents/Resources/THIRD_PARTY_LICENSES"
if [[ -f "${LICENSE_SOURCE}" ]]; then
    cp -f "${LICENSE_SOURCE}" "${STAGED_APP}/Contents/Resources/LICENSE"
    chmod 0644 "${STAGED_APP}/Contents/Resources/LICENSE"
fi

# Install production Electron app files into Contents/Resources/app/ (strip source maps & dev bloat)
APP_RESOURCES_DIR="${STAGED_APP}/Contents/Resources/app"
mkdir -p "${APP_RESOURCES_DIR}/dist/main" "${APP_RESOURCES_DIR}/dist/preload" "${APP_RESOURCES_DIR}/dist/renderer"

cat > "${APP_RESOURCES_DIR}/package.json" <<EOF
{
  "name": "gulugulu-cage",
  "productName": "${APP_DISPLAY_NAME}",
  "version": "${APP_VERSION}",
  "private": true,
  "description": "Gulugulu Cage — Apple Silicon Region-Locked Google Account & Antigravity AI Workbench",
  "main": "dist/main/index.cjs"
}
EOF

cp -f "${REPO_ROOT}/desktop/dist/main/index.cjs" "${APP_RESOURCES_DIR}/dist/main/index.cjs"
cp -f "${REPO_ROOT}/desktop/dist/preload/index.cjs" "${APP_RESOURCES_DIR}/dist/preload/index.cjs"
rsync -a --exclude='*.map' "${REPO_ROOT}/desktop/dist/renderer/" "${APP_RESOURCES_DIR}/dist/renderer/"

# Configure outer Info.plist & rename/configure all 4 Electron Helper .app bundles
python3 - "${STAGED_APP}" "${APP_DISPLAY_NAME}" "${APP_BUNDLE_ID}" "${APP_VERSION}" "${MIN_MACOS_VERSION}" "${ICON_BASENAME}" <<'PY'
import os
import plistlib
import shutil
import sys

staged_app, display_name, bundle_id, version, min_macos, icon_base = sys.argv[1:7]

outer_plist_path = os.path.join(staged_app, "Contents", "Info.plist")
with open(outer_plist_path, "rb") as rf:
    outer = plistlib.load(rf)

outer.pop("ElectronAsarIntegrity", None)
outer["CFBundleDisplayName"] = display_name
outer["CFBundleName"] = display_name
outer["CFBundleExecutable"] = display_name
outer["CFBundleIdentifier"] = bundle_id
outer["CFBundleShortVersionString"] = version
outer["CFBundleVersion"] = version
outer["LSMinimumSystemVersion"] = min_macos
outer["LSArchitecturePriority"] = ["arm64"]
outer["CFBundleIconFile"] = icon_base
outer["NSHumanReadableCopyright"] = "Copyright © 2026 Gulugulu Cage Contributors. MIT License."

with open(outer_plist_path, "wb") as wf:
    plistlib.dump(outer, wf, sort_keys=True)

frameworks_dir = os.path.join(staged_app, "Contents", "Frameworks")
helper_specs = [
    ("Electron Helper", f"{display_name} Helper", f"{bundle_id}.helper"),
    ("Electron Helper (GPU)", f"{display_name} Helper (GPU)", f"{bundle_id}.helper.gpu"),
    ("Electron Helper (Plugin)", f"{display_name} Helper (Plugin)", f"{bundle_id}.helper.plugin"),
    ("Electron Helper (Renderer)", f"{display_name} Helper (Renderer)", f"{bundle_id}.helper.renderer"),
]

for old_name, new_name, helper_id in helper_specs:
    old_app = os.path.join(frameworks_dir, f"{old_name}.app")
    new_app = os.path.join(frameworks_dir, f"{new_name}.app")
    if not os.path.isdir(old_app):
        raise RuntimeError(f"Expected Electron helper bundle missing: {old_app}")
    os.rename(old_app, new_app)

    old_exec = os.path.join(new_app, "Contents", "MacOS", old_name)
    new_exec = os.path.join(new_app, "Contents", "MacOS", new_name)
    os.rename(old_exec, new_exec)
    os.chmod(new_exec, 0o755)

    h_plist_path = os.path.join(new_app, "Contents", "Info.plist")
    with open(h_plist_path, "rb") as hrf:
        hp = plistlib.load(hrf)
    hp.pop("ElectronAsarIntegrity", None)
    hp["CFBundleDisplayName"] = new_name
    hp["CFBundleName"] = new_name
    hp["CFBundleExecutable"] = new_name
    hp["CFBundleIdentifier"] = helper_id
    hp["CFBundleShortVersionString"] = version
    hp["CFBundleVersion"] = version
    hp["LSMinimumSystemVersion"] = min_macos
    hp["LSArchitecturePriority"] = ["arm64"]
    with open(h_plist_path, "wb") as hwf:
        plistlib.dump(hp, hwf, sort_keys=True)
PY

# Strip stray Finder extended attributes before signing so codesign seal is 100% deterministic
xattr -cr "${STAGED_APP}"

# 5. Inside-Out Hierarchical Code Signing (Ad-hoc OR Developer ID Hardened Runtime)
echo "==> [5/7] Executing inside-out hierarchical codesign & strict verification..."
COMMON_SIGN_FLAGS=(--force --sign "${SIGNING_IDENTITY}")
if [[ "${IS_DEVELOPER_ID}" -eq 1 ]]; then
    COMMON_SIGN_FLAGS+=(--options runtime --timestamp)
fi

sign_and_verify() {
    local target="$1"
    shift
    /usr/bin/codesign "${COMMON_SIGN_FLAGS[@]}" "$@" "${target}"
    /usr/bin/codesign --verify --strict "${target}"
}

# 5a. Embedded Swift Virtualization Daemon (ONLY gulugulu-engine-host gets com.apple.security.virtualization!)
EMBEDDED_ENGINE_HOST="${STAGED_APP}/Contents/Resources/bin/gulugulu-engine-host"
sign_and_verify "${EMBEDDED_ENGINE_HOST}" --entitlements "${VZ_ENTITLEMENTS}"

# 5a-2. Embedded standalone mihomo subprocess binary (signed WITHOUT virtualization entitlements!)
EMBEDDED_MIHOMO="${STAGED_APP}/Contents/Resources/bin/mihomo"
sign_and_verify "${EMBEDDED_MIHOMO}"

# 5b. Nested Framework Mach-O libraries & helper executables
FW_DIR="${STAGED_APP}/Contents/Frameworks"
for nested_bin in \
    "${FW_DIR}/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib" \
    "${FW_DIR}/Electron Framework.framework/Versions/A/Libraries/libvk_swiftshader.dylib" \
    "${FW_DIR}/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler" \
    "${FW_DIR}/Electron Framework.framework/Versions/A/Helpers/app_shim_loader" \
    "${FW_DIR}/Squirrel.framework/Versions/A/Resources/ShipIt"; do
    if [[ -f "${nested_bin}" ]]; then
        sign_and_verify "${nested_bin}"
    fi
done

# 5c. Framework bundles
for fw in \
    "${FW_DIR}/Mantle.framework" \
    "${FW_DIR}/ReactiveObjC.framework" \
    "${FW_DIR}/Squirrel.framework" \
    "${FW_DIR}/Electron Framework.framework"; do
    if [[ -d "${fw}" ]]; then
        sign_and_verify "${fw}"
    fi
done

# 5d. Electron Helper .app bundles
for helper_app in \
    "${FW_DIR}/${APP_DISPLAY_NAME} Helper.app" \
    "${FW_DIR}/${APP_DISPLAY_NAME} Helper (GPU).app" \
    "${FW_DIR}/${APP_DISPLAY_NAME} Helper (Plugin).app" \
    "${FW_DIR}/${APP_DISPLAY_NAME} Helper (Renderer).app"; do
    sign_and_verify "${helper_app}" --entitlements "${ELECTRON_HELPER_ENTITLEMENTS}"
done

# 5e. Outer Gulugulu Cage.app bundle (NEVER --deep, preserving inner virtualization entitlement!)
/usr/bin/codesign "${COMMON_SIGN_FLAGS[@]}" --entitlements "${ELECTRON_APP_ENTITLEMENTS}" "${STAGED_APP}"
/usr/bin/codesign --verify --deep --strict "${STAGED_APP}"

# Confirm embedded gulugulu-engine-host retained com.apple.security.virtualization after outer seal
EMBEDDED_ENT_XML="$(/usr/bin/codesign -d --entitlements - --xml "${EMBEDDED_ENGINE_HOST}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${EMBEDDED_ENT_XML}"; then
    echo "FAIL: Embedded gulugulu-engine-host lost com.apple.security.virtualization entitlement!" >&2
    exit 1
fi

# Confirm embedded mihomo is strictly signed and NEVER carries com.apple.security.virtualization
/usr/bin/codesign --verify --strict "${EMBEDDED_MIHOMO}"
MIHOMO_ENT_XML="$(/usr/bin/codesign -d --entitlements - --xml "${EMBEDDED_MIHOMO}" 2>/dev/null || true)"
if grep -q "com.apple.security.virtualization" <<<"${MIHOMO_ENT_XML}"; then
    echo "FAIL: Embedded mihomo must NEVER carry com.apple.security.virtualization entitlement!" >&2
    exit 1
fi
echo "    PASS: Deep codesign verification, gulugulu-engine-host virtualization entitlement & mihomo least-privilege seal confirmed."

if [[ "${PACKAGE_SKIP_DMG}" == "1" ]]; then
    echo "======================================================================"
    echo " Standalone Signed App Ready at ${STAGED_APP} (PACKAGE_SKIP_DMG=1)"
    echo "======================================================================"
    exit 0
fi

# 6. Build Compressed macOS Installer DMG via native hdiutil (+ optional Notarization & Stapling)
echo "==> [6/7] Building installer disk image ${DMG_OUTPUT}..."
mkdir -p "${RELEASE_DIR}"
DMG_ROOT="${DMG_TMP_DIR}/dmg-root"
mkdir -p "${DMG_ROOT}"
ditto "${STAGED_APP}" "${DMG_ROOT}/${APP_DISPLAY_NAME}.app"
ln -s /Applications "${DMG_ROOT}/Applications"

rm -f "${DMG_OUTPUT}"
/usr/bin/hdiutil create \
    -volname "${APP_DISPLAY_NAME}" \
    -srcfolder "${DMG_ROOT}" \
    -ov \
    -format UDZO \
    -imagekey "zlib-level=${DMG_ZLIB_LEVEL}" \
    "${DMG_OUTPUT}" >/dev/null

if [[ "${IS_DEVELOPER_ID}" -eq 1 ]]; then
    echo "==> [6b/7] Signing DMG with Developer ID (${SIGNING_IDENTITY})..."
    /usr/bin/codesign --force --timestamp --sign "${SIGNING_IDENTITY}" "${DMG_OUTPUT}"
    /usr/bin/codesign --verify --strict "${DMG_OUTPUT}"

    if [[ -n "${APPLE_NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
        echo "==> [6c/7] Submitting DMG to Apple Notary Service (keychain profile: ${APPLE_NOTARY_KEYCHAIN_PROFILE})..."
        xcrun notarytool submit "${DMG_OUTPUT}" \
            --keychain-profile "${APPLE_NOTARY_KEYCHAIN_PROFILE}" \
            --wait
        xcrun stapler staple "${DMG_OUTPUT}"
        xcrun stapler validate "${DMG_OUTPUT}"
    elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
        echo "==> [6c/7] Submitting DMG to Apple Notary Service (APPLE_ID=${APPLE_ID}, TEAM=${APPLE_TEAM_ID})..."
        xcrun notarytool submit "${DMG_OUTPUT}" \
            --apple-id "${APPLE_ID}" \
            --team-id "${APPLE_TEAM_ID}" \
            --password "${APPLE_APP_SPECIFIC_PASSWORD}" \
            --wait
        xcrun stapler staple "${DMG_OUTPUT}"
        xcrun stapler validate "${DMG_OUTPUT}"
    else
        echo "    NOTE: Developer ID signature applied; notarization skipped (no APPLE_NOTARY_KEYCHAIN_PROFILE or APPLE_ID credentials provided)."
    fi
fi

# 7. Assemble Complete GitHub Release Asset Bundle & SHA256SUMS.txt
echo "==> [7/7] Assembling complete GitHub Release assets in ${RELEASE_DIR}..."
cp -f "${ENGINE_DIR}/gulugulu-engine-arm64.tar.zst" "${RELEASE_DIR}/gulugulu-engine-arm64.tar.zst"
cp -f "${ENGINE_DIR}/manifest.json" "${RELEASE_DIR}/manifest.json"

(
    cd "${RELEASE_DIR}"
    /usr/bin/shasum -a 256 \
        "${DMG_FILENAME}" \
        "gulugulu-engine-arm64.tar.zst" \
        "manifest.json" > SHA256SUMS.txt
    /usr/bin/shasum -a 256 -c SHA256SUMS.txt
)

echo "======================================================================"
echo " Release Assets Ready in ${RELEASE_DIR}:"
ls -lh \
    "${RELEASE_DIR}/${DMG_FILENAME}" \
    "${RELEASE_DIR}/gulugulu-engine-arm64.tar.zst" \
    "${RELEASE_DIR}/manifest.json" \
    "${RELEASE_DIR}/SHA256SUMS.txt"
echo "======================================================================"
