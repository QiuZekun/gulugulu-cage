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

LIVE_MODE=0
KEEP_SCREENSHOT_DIR="${GULUGULU_STEP43_SCREENSHOT_DIR:-}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --live)
            LIVE_MODE=1
            shift
            ;;
        --screenshot-dir)
            KEEP_SCREENSHOT_DIR="$2"
            shift 2
            ;;
        --screenshot-dir=*)
            KEEP_SCREENSHOT_DIR="${1#*=}"
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo "======================================================================"
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    echo " Gulugulu Cage - Milestone 4 (v1.0, PRD v1.3) Step 4.3 Verification"
    echo " Unified macOS UI/UX Polish + 6D Security Visualizer + Captures (LIVE)"
else
    echo " Gulugulu Cage - Milestone 4 (v1.0, PRD v1.3) Step 4.3 Verification"
    echo " Unified macOS UI/UX Polish + 6D Security Visualizer + Captures (MOCK)"
fi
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

if [[ "${LIVE_MODE}" -eq 1 ]]; then
    export CAGE_IN_PROXY="${CAGE_IN_PROXY:-${CAGE_A_PROXY:-}}"
    export CAGE_US_PROXY="${CAGE_US_PROXY:-${CAGE_B_PROXY:-}}"
    export CAGE_A_PROXY="${CAGE_A_PROXY:-${CAGE_IN_PROXY}}"
    export CAGE_B_PROXY="${CAGE_B_PROXY:-${CAGE_US_PROXY}}"
    if [[ -z "${CAGE_IN_PROXY}" || -z "${CAGE_US_PROXY}" ]]; then
        echo "ERROR: --live mode requires CAGE_IN_PROXY (or CAGE_A_PROXY) and CAGE_US_PROXY (or CAGE_B_PROXY)." >&2
        exit 1
    fi
fi

echo "==> [1/4] Syntax-checking bundles (node --check) & verifying virtualization entitlements..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: node --check & com.apple.security.virtualization entitlement verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-4.3.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step43-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step43-report.json"
if [[ -n "${KEEP_SCREENSHOT_DIR}" ]]; then
    mkdir -p "${KEEP_SCREENSHOT_DIR}"
    SCREENSHOT_DIR="$(cd "${KEEP_SCREENSHOT_DIR}" && pwd)"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
    mkdir -p "${SCREENSHOT_DIR}"
fi

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify43.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify43-kc-$$"

cleanup() {
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [2/4] Running Step 4.3 Multi-Viewport (1440x900 & 1280x800) Dual-Theme (Obsidian & Daylight) UI/UX & 6D Visualizer Suite..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${SCREENSHOT_DIR}" "${REPORT_JSON}" "${LIVE_MODE}" <<'PY'
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys

(
    electron_bin,
    desktop_dir,
    repo_root,
    user_data_dir,
    keychain_path,
    screenshot_dir,
    report_json,
    live_mode_str,
) = sys.argv[1:9]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-4.3",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--screenshot-dir",
    screenshot_dir,
    "--verify-output",
    report_json,
]
if int(live_mode_str) == 1:
    cmd.append("--live")

env = os.environ.copy()
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "110000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=125.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.3 verification timed out after 125s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.3 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.3 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

css = rep["cssHygiene"]
ft = rep["fileTreeAudit"]
pfv = rep["preflightVisualizerAudit"]
pop = rep["popoverZeroOcclusionAudit"]
ob = rep["onboardingVisualAudit"]
shots = rep["screenshots"]
tb_samples = rep["topbarSamples"]

assert css["transitionAllCount"] == 0
assert css["hasPrefersReducedMotion"] is True
assert len(shots) >= 16
assert all(s["topbarHeightPx"] <= 56 and s["noHorizontalOverflow"] is True and s["hasLegacySecondModeBar"] is False for s in tb_samples)
assert ft["atDefault200Px"]["renderedText"] == "Test" and ft["atDefault200Px"]["isTruncated"] is False
assert ft["atMin180Px"]["renderedText"] == "Test" and ft["atMin180Px"]["isTruncated"] is False
assert ft["atDefault200Px"]["hasGreenRwBadge"] is False and ft["atDefault200Px"]["rootActionsRestOpacity"] == "0"
assert pfv["sixItemsRenderedOnCeremony"] is True and pfv["itemCount"] == 6
assert pfv["webViewUnmountedDuringHold"] is True and pfv["webViewMountedAfterSkipOrFinish"] is True
assert pfv["circuitBreakerHaltedRedOnMismatch"] is True
assert pfv["onlineSwitchMaxMs"] < 50.0 and pfv["visualizerTriggeredDuringOnlineSwitch"] is False
assert pop["shieldPopoverUnmountedWebView"] is True and pop["shieldPopoverRestoredWebView"] is True
assert pop["settingsPopoverUnmountedWebView"] is True and pop["settingsPopoverRestoredWebView"] is True
assert pop["settingsPopoverToggledSuspendWeb"] is True and pop["settingsPopoverToggledTheme"] is True
assert ob["step1RenderedCleanly"] is True and ob["step2RenderedCleanly"] is True
assert ob["hasDecorativeHeroEyebrowBadge"] is False and ob["noOverflowAt1280x800"] is True

print("----------------------------------------------------------------------")
print(
    f"  Single-Line Topbar Audit : samples={len(tb_samples)} (1440x900 & 1280x800 x Dark/Light) | "
    f"height={max(s['topbarHeightPx'] for s in tb_samples)}px<=56px | overflow=0 | legacy2ndRow=False"
)
print(
    f"  FileTree 'Test' Audit    : 208px(w={ft['atDefault200Px']['clientWidth']}px,sw={ft['atDefault200Px']['scrollWidth']}px,trunc=False) | "
    f"180px(w={ft['atMin180Px']['clientWidth']}px,sw={ft['atMin180Px']['scrollWidth']}px,trunc=False) | greenRW=False | hoverOpacity=0"
)
print(
    f"  6D Security Visualizer   : items={pfv['itemCount']}/6 | heading='{pfv['passedHoldHeadingText']}' | "
    f"circuitBreaker={pfv['circuitBreakerCode']} | 10xOnlineSwitchMax={pfv['onlineSwitchMaxMs']:.2f}ms<50ms (0 interrupt)"
)
print(
    f"  Popover Zero-Occlusion   : shieldYield={pop['shieldPopoverUnmountedWebView']}->restore={pop['shieldPopoverRestoredWebView']} | "
    f"settingsYield={pop['settingsPopoverUnmountedWebView']}->restore={pop['settingsPopoverRestoredWebView']} (suspend+theme=OK)"
)
print(
    f"  CSS & Captures Matrix    : transition:all={css['transitionAllCount']} | prefers-reduced-motion={css['hasPrefersReducedMotion']} | "
    f"capturedPNGs={len(shots)} (dir={screenshot_dir})"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/4] Verifying zero orphan Electron/daemon processes & pristine .build/engine manifest cache HIT..."
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon process detected referencing ${USERDATA_DIR}" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache

echo "==> [4/4] Step 4.3 verification complete."
echo "======================================================================"
echo " ALL STEP 4.3 (UNIFIED UI/UX, 6D VISUALIZER & VISUAL MATRIX) PASSED"
echo "======================================================================"
