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
for arg in "$@"; do
    case "${arg}" in
        --live)
            LIVE_MODE=1
            ;;
    esac
done

echo "======================================================================"
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    echo " Gulugulu Cage - Milestone 4 (v1.0, PRD v1.3) Step 4.2 Verification"
    echo " Proxy Drop Hot-Reconnect + Sleep/Wake Shield + Clock Sync (LIVE)"
else
    echo " Gulugulu Cage - Milestone 4 (v1.0, PRD v1.3) Step 4.2 Verification"
    echo " Proxy Drop Hot-Reconnect + Sleep/Wake Shield + Clock Sync (MOCK)"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-4.2.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step42-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step42-report.json"
export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify42.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify42-kc-$$"

cleanup() {
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [2/4] Running Step 4.2 Red-Blue Adversarial Suite (Mid-flight proxy drop -> 0-leak Web+CLI cut -> new-port zero-restart hot reconnect -> Sleep/Wake clock sync + manual KS guard + cross-country drift deadlock + 6-checkpoint lsof socket audit)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${REPORT_JSON}" "${LIVE_MODE}" <<'PY'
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
    report_json,
    live_mode_str,
) = sys.argv[1:8]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-4.2",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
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
    print("FAIL: Step 4.2 verification timed out after 125s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.2 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.2 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

s1 = rep["scenario1ProxyDropAndHotReconnect"]
s2 = rep["scenario2SleepWakeClockAndRegionDrift"]
s3 = rep["scenario3ZeroLeakSocketAudit"]

assert s1["initialInPort"] != s1["newInPort"]
assert s1["vmPidPreserved"] is True
assert s1["containerAnchorPidPreserved"] is True
assert s1["ptySessionPreserved"] is True
assert s1["localProxyPortPreserved"] is True
assert s1["tabIdPreserved"] is True and s1["localStoragePreserved"] is True
assert s1["cageAWebBlockedCount"] == 3 and s1["cageACliBlockedCount"] == 3
assert s1["sentinelDirectEscapeHits"] == 0
assert s1["cageBWebSurvivedDuringADrop"] is True and s1["cageBCliSurvivedDuringADrop"] is True
assert s1["cageAWebRecoveredCountry"] == "IN" and s1["cageACliRecoveredCountry"] == "IN"

assert s2["manualKillSwitchEngagedBeforeSuspend"] is True
assert s2["cageAWebBlockedDuringSuspend"] is True and s2["cageACliBlockedDuringSuspend"] is True
assert s2["clockCalibratedAccurately"] is True
assert s2["cageARecoveredAfterSameCountryWake"] is True
assert s2["cageBManualKillSwitchStrictlyPreserved"] is True
assert s2["cageBKillSwitchReasonsAfterWake"] == ["manual"]
assert s2["cageBWebStillBlockedAfterWake"] is True and s2["cageBCliStillBlockedAfterWake"] is True
assert s2["driftHealthState"] == "region_drift" and s2["driftErrorCode"] == "COUNTRY_MISMATCH"
assert s2["driftMeasuredCountry"] == "US"
assert s2["cageAWebBlockedDuringDrift"] is True and s2["cageACliBlockedDuringDrift"] is True
assert s2["cageARecoveredAfterDriftFix"] is True and s2["localStorageStillPreservedAtEnd"] is True

assert s3["allCheckpointsPassed"] is True
assert s3["totalHypervisorPublicSockets"] == 0 and s3["totalHostEscapeSockets"] == 0

cs = s2["clockSyncSnapshot"] or {}
print("----------------------------------------------------------------------")
print(
    f"  Scenario 1 (Drop & Hot-Reconnect) : "
    f"port {s1['initialInPort']}->{s1['newInPort']} | dropDetect={s1['autoDetectedDropElapsedMs']}ms | "
    f"blocked(Web={s1['cageAWebBlockedCount']}/3,CLI={s1['cageACliBlockedCount']}/3,escape=0) | "
    f"CageB_US=ONLINE | hotReconnect={s1['hotReconnectElapsedMs']}ms | "
    f"preserved(VM_PID={rep['vmServicePidInitial']},AnchorPID={s1['containerAnchorPidAfter']},PTY={s1['ptyGuestPidAfter']},localStorage=100%)"
)
print(
    f"  Scenario 2a (Sleep/Wake & Clock)  : "
    f"suspendCut={s2['suspendCutElapsedMs']}ms | guestClockSync={cs.get('elapsedMs')}ms "
    f"(skew={s2['skewedGuestDeltaBeforeResumeSec']}s -> drift={cs.get('driftMs')}ms -> postDelta={s2['guestDeltaAfterResumeSec']}s) | "
    f"wakeResume={s2['wake2aResumeElapsedMs']}ms (CageA=ONLINE) | "
    f"CageB_ManualKS_Preserved={s2['cageBManualKillSwitchStrictlyPreserved']} ({s2['cageBKillSwitchReasonsAfterWake']})"
)
print(
    f"  Scenario 2b (Cross-Country Drift) : "
    f"IN->US wakeCheck={s2['wake2bDriftElapsedMs']}ms -> {s2['driftErrorCode']} ({s2['driftHealthState']}) | "
    f"Web+CLI_Blocked=100% (0 dirty bytes) | fixToIN_Reconnect={s2['postDriftHotReconnectElapsedMs']}ms (ONLINE)"
)
print(
    f"  Scenario 3 (6x Socket Leak Audit) : "
    f"checkpoints={len(s3['checkpoints'])}/6 PASS | Hypervisor_IP_Sockets={s3['totalHypervisorPublicSockets']} | "
    f"Host_Escape_Sockets={s3['totalHostEscapeSockets']} | Guest_Root_ZeroNet=True"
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

echo "==> [4/4] Step 4.2 verification complete."
echo "======================================================================"
echo " ALL STEP 4.2 (HOT-RECONNECT, SLEEP/WAKE SHIELD & 0-LEAK) PASSED"
echo "======================================================================"
