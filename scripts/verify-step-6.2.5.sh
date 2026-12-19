#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
MIHOMO_DIR="${REPO_ROOT}/.build/mihomo"
MIHOMO_BIN="${MIHOMO_DIR}/mihomo"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_NATIVE_BIN="${DESKTOP_DIR}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
MAIN_BUNDLE="${DESKTOP_DIR}/dist/main/index.cjs"
PRELOAD_BUNDLE="${DESKTOP_DIR}/dist/preload/index.cjs"

CUSTOM_SCREENSHOT_DIR="${GULUGULU_STEP625_SCREENSHOT_DIR:-}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --screenshot-dir)
            CUSTOM_SCREENSHOT_DIR="$2"
            shift 2
            ;;
        --screenshot-dir=*)
            CUSTOM_SCREENSHOT_DIR="${1#--screenshot-dir=}"
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo "======================================================================"
echo " Gulugulu Cage - Milestone 6 (v1.2) Step 6.2.5 Memory Reclaim Verify"
echo " Manual IPC/UI Cache Release + 60s Idle Auto-Reclaim + Empty-PTY 448MB"
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"
"${REPO_ROOT}/scripts/fetch-mihomo.sh" --check-cache "${MIHOMO_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi
if [[ ! -x "${MIHOMO_BIN}" ]]; then
    echo "ERROR: Bundled mihomo binary not found at ${MIHOMO_BIN}. Run 'make ensure-mihomo' first." >&2
    exit 1
fi
if [[ ! -x "${ELECTRON_NATIVE_BIN}" ]]; then
    echo "ERROR: Native Electron binary not found at ${ELECTRON_NATIVE_BIN}. Run 'make build-desktop' first." >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-6.2.5.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step625-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step625-report.json"

if [[ -n "${CUSTOM_SCREENSHOT_DIR}" ]]; then
    SCREENSHOT_DIR="${CUSTOM_SCREENSHOT_DIR}"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
fi

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify625.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify625-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}" "${SCREENSHOT_DIR}"

echo "==> [1/4] Pre-checking JS bundles via node --check (Anti-Hang Hard Rule #1)..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
echo "    PASS: Main & Preload Electron bundles passed syntax pre-check."

echo "==> [2/4] Running Electron Step 6.2.5 Auto & Manual Memory Reclaim E2E Verification..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${SCREENSHOT_DIR}" "${REPORT_JSON}" <<'PY'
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
) = sys.argv[1:8]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-6.2.5",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--screenshot-dir",
    screenshot_dir,
    "--verify-output",
    report_json,
]

env = os.environ.copy()
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "180000"
env["GULUGULU_IDLE_RECLAIM_MS"] = "3000"
env["GULUGULU_EMPTY_PTY_RECLAIM_DELAY_MS"] = "1000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=190.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print(
        "FAIL: Step 6.2.5 Electron verification timed out after 190s (process group killed).",
        file=sys.stderr,
    )
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 6.2.5 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(
        f"FAIL: Step 6.2.5 verification report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
        file=sys.stderr,
    )
    sys.exit(1)

cfg = rep["configuredTimers"]
sb = rep["standbyGuard"]
man = rep["manualReclaim"]
idl = rep["idleAutoReclaim"]
cls = rep["closeAllPtyAutoReclaim"]
tmr = rep["timerLifecycleCleanup"]
geo = rep["dualThemeGeometry"]

assert cfg["ptyIdleReclaimMs"] == 3000, cfg
assert cfg["emptyPtyReclaimDelayMs"] == 1000, cfg

assert sb["vmStayedStopped"] is True, sb
assert sb["ipcReturnedGracefulIdle"] is True, sb
assert sb["uiStandbyToastMatched"] is True, sb

assert man["reclaimed"] is True, man
assert man["balloonPulsed"] is True, man
assert man["afterMB"] < man["beforeMB"], man
assert man["reclaimedMB"] >= 300, man
assert man["uiToastMatched"] is True, man
assert man["statusbarEngineDropped"] is True, man
assert man["compactToastMatched"] is True, man

assert idl["triggeredAutomatically"] is True, idl
assert idl["afterMB"] < idl["beforeMB"], idl
assert idl["reclaimedMB"] >= 300, idl
assert idl["ptySessionSurvived"] is True, idl
assert idl["postIdleCommandOutputMatched"] is True, idl
assert idl["noRepeatThrashConfirmed"] is True, idl
assert idl["idleTriggerCountImmediatelyAfter"] == 1, idl
assert idl["idleTriggerCountAfterExtraWait"] == 1, idl

assert cls["triggeredAutomatically"] is True, cls
assert cls["closeTriggerCount"] == 1, cls
assert cls["balloonReturnedTo448MB"] is True, cls
assert cls["finalBalloonTargetMB"] == 448, cls
assert cls["afterVmFootprintMB"] < cls["beforeVmFootprintMB"], cls
assert cls["afterVmFootprintMB"] <= 540, cls

assert tmr["armedBeforeStopVm"] is True, tmr
assert tmr["clearedAfterStopVm"] is True, tmr

assert geo["bothThemesZeroOverflow"] is True, geo

shots = rep.get("screenshots", [])
assert len(shots) >= 2, f"Expected >= 2 dual-theme screenshots, got {len(shots)}"
for shot in shots:
    assert os.path.isfile(shot) and os.path.getsize(shot) > 4096, f"Invalid screenshot: {shot}"
    with open(shot, "rb") as f:
        assert f.read(8) == b"\x89PNG\r\n\x1a\n", f"Not a valid PNG: {shot}"

print("----------------------------------------------------------------------")
print(
    f"  Standby Guard (!vmRun)   : vmStayedStopped={sb['vmStayedStopped']} | "
    f"ipcIdleOk={sb['ipcReturnedGracefulIdle']} | toast='{sb['uiStandbyToastText']}'"
)
print(
    f"  Manual UI & IPC Reclaim  : {man['beforeMB']} MB -> {man['afterMB']} MB "
    f"(-{man['reclaimedMB']} MB, guestCache=-{man['reclaimedCachedMB']} MB, pulsed={man['balloonPulsed']}) | "
    f"statusbar='{man['statusbarEngineBeforeText']}' -> '{man['statusbarEngineAfterText']}'"
)
print(
    f"  Settings Inline Toast    : '{man['uiToastText']}' | compact='{man['compactToastText']}'"
)
print(
    f"  PTY Idle Auto-Reclaim    : {idl['beforeMB']} MB -> {idl['afterMB']} MB "
    f"(-{idl['reclaimedMB']} MB) | ptySurvived={idl['ptySessionSurvived']} | "
    f"count={idl['idleTriggerCountImmediatelyAfter']}->{idl['idleTriggerCountAfterExtraWait']} (noThrash={idl['noRepeatThrashConfirmed']})"
)
print(
    f"  All-PTY-Closed Reclaim   : VM {cls['beforeVmFootprintMB']} MB -> {cls['afterVmFootprintMB']} MB | "
    f"balloon={cls['finalBalloonTargetMB']} MB (448 MB target) | count={cls['closeTriggerCount']}"
)
print(
    f"  Timer Cleanup & Themes   : stopVmClearedTimers={tmr['clearedAfterStopVm']} | "
    f"dualTheme1080x680ZeroOverflow={geo['bothThemesZeroOverflow']} | shots={len(shots)}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/4] Verifying zero orphan gulugulu-engine-host / mihomo / Electron processes..."
sleep 0.3
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/mihomo/daemon process detected referencing ${USERDATA_DIR}!" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache
echo "    PASS: Zero orphan processes & zero engine image bloat confirmed."

echo "==> [4/4] Step 6.2.5 verification complete."
echo "======================================================================"
echo " ALL STEP 6.2.5 (AUTO IDLE RECLAIM & MANUAL CACHE RELEASE) PASSED"
echo "======================================================================"
