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

ENGINE_DIR="${REPO_ROOT}/.build/engine"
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

if [[ "${PACKAGE_SKIP_REBUILD}" != "1" ]]; then
    echo "==> [2/7] Ensuring headless engine distribution package (${ENGINE_DIR})..."
    "${REPO_ROOT}/guest-image/engine/build-engine-image.sh" --ensure "${ENGINE_DIR}"

    # 3. Build Release gulugulu-engine-host & production Electron desktop bundles
    echo "==> [3/7] Building Release gulugulu-engine-host & production desktop bundles..."
    make -C "${REPO_ROOT}" build-engine-host build-desktop
else
    echo "==> [2-3/7] Using pre-verified engine & desktop artifacts (PACKAGE_SKIP_REBUILD=1)..."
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
