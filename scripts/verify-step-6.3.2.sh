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

CUSTOM_SCREENSHOT_DIR="${GULUGULU_STEP632_SCREENSHOT_DIR:-}"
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
echo " Gulugulu Cage - Step 6.3.2 (v1.2.2) Passkey Degradation & Assistant"
echo " WebAuthn Anti-Hang + [native code] Stealth + Fail-Closed Chrome Stub"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-6.3.2.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step632-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step632-report.json"

if [[ -n "${CUSTOM_SCREENSHOT_DIR}" ]]; then
    SCREENSHOT_DIR="${CUSTOM_SCREENSHOT_DIR}"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
fi

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify632.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify632-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

# Snapshot pre-existing /tmp/gulu-passkey-* dirs (if any) so we assert 0 newly leaked dirs
PRE_EXISTING_TMP_FILE="${WORK_DIR}/pre-existing-tmp.txt"
ls -1d /tmp/gulu-passkey-* 2>/dev/null | sort > "${PRE_EXISTING_TMP_FILE}" || true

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

echo "==> [2/4] Running Electron Step 6.3.2 E2E Verification..."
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
    "--verify-step-6.3.2",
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
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "150000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=165.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print(
        "FAIL: Step 6.3.2 Electron verification timed out after 165s (process group killed).",
        file=sys.stderr,
    )
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 6.3.2 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(
        f"FAIL: Step 6.3.2 verification report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
        file=sys.stderr,
    )
    sys.exit(1)
PY

echo "==> [3/4] Auditing Step 6.3.2 assertions, App-quit incineration & zero orphan processes..."
sleep 0.25
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon process detected referencing ${USERDATA_DIR}!" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi

POST_TMP_FILE="${WORK_DIR}/post-tmp.txt"
ls -1d /tmp/gulu-passkey-* 2>/dev/null | sort > "${POST_TMP_FILE}" || true
LEAKED_TMP_DIRS="$(comm -13 "${PRE_EXISTING_TMP_FILE}" "${POST_TMP_FILE}" || true)"
if [[ -n "${LEAKED_TMP_DIRS}" ]]; then
    echo "FAIL: Leaked /tmp/gulu-passkey-* temporary directories after exit:" >&2
    echo "${LEAKED_TMP_DIRS}" >&2
    rm -rf ${LEAKED_TMP_DIRS} >/dev/null 2>&1 || true
    exit 1
fi

python3 - "${REPORT_JSON}" <<'PY'
import errno
import json
import os
import sys

rep = json.load(open(sys.argv[1], "r", encoding="utf-8"))

pds = rep["passkeyDegradationAndStealth"]
ui = rep["uiTriggerAndBoundsSync"]
cag = rep["chromeAssistantGatesAndLifecycle"]
samples = rep["visualGeometrySamples"]
quit_target = rep["quitCleanupTarget"]

assert pds["isSecureContext"] is True, pds
assert pds["uvpaaFalse"] is True, pds
assert pds["conditionalMediationFalse"] is True, pds
assert pds["clientCapabilitiesAllFalse"] is True, pds
assert pds["credentialsGetRejectedNotAllowed"] is True and pds["credentialsGetUnder500Ms"] is True, pds
assert pds["credentialsCreateRejectedNotAllowed"] is True and pds["credentialsCreateUnder500Ms"] is True, pds
assert pds["nonPublicKeyPasswordUninterfered"] is True, pds
assert pds["nativeToStringAllCloaked"] is True, pds
assert pds["noConstructiblePrototypes"] is True, pds
assert pds["aboutBlankIframeConsistent"] is True, pds
assert pds["webdriverFalse"] is True and pds["debuggerAttachedFalse"] is True, pds
assert len(pds["leakedWindowGlobals"]) == 0, pds

assert all(
    v is True
    for k, v in ui.items()
    if isinstance(v, bool)
), ui

assert cag["userDataDirModeOctal"] == "0700", cag
assert all(
    v is True
    for k, v in cag.items()
    if isinstance(v, bool)
), cag

assert len(samples) == 8, f"Expected 8 visual geometry samples, got {len(samples)}"
for s in samples:
    assert s["bannerFound"] is True, s
    assert s["singleRowHeightOk"] is True, s
    assert s["labelNotTruncated"] is True, s
    assert s["allButtonsVisibleAndUnclipped"] is True, s
    assert s["noWindowHorizontalOverflow"] is True, s
    assert s["zeroWebViewOcclusion"] is True, s

shots = rep.get("screenshots", [])
assert len(shots) == 8, f"Expected 8 PNG screenshots, got {len(shots)}"
for shot in shots:
    assert os.path.isfile(shot) and os.path.getsize(shot) > 4096, f"Invalid screenshot: {shot}"
    with open(shot, "rb") as f:
        assert f.read(8) == b"\x89PNG\r\n\x1a\n", f"Not a valid PNG: {shot}"

assert quit_target is not None and quit_target["pid"] > 0, quit_target
quit_pid_alive = False
try:
    os.kill(quit_target["pid"], 0)
    quit_pid_alive = True
except OSError as exc:
    quit_pid_alive = exc.errno == errno.EPERM
assert quit_pid_alive is False, f"App quit failed to kill temporary Chrome stub PID {quit_target['pid']}"
assert not os.path.exists(quit_target["tempDir"]), f"App quit failed to delete tempDir {quit_target['tempDir']}"

print("----------------------------------------------------------------------")
print(
    f"  1. Passkey Graceful Degrade   : uvpaa=false | condMed=false | capsAllFalse=true | "
    f"get={pds['credentialsGetElapsedMs']}ms (<500ms NotAllowedError) | create={pds['credentialsCreateElapsedMs']}ms | "
    f"nativeToString={pds['nativeToStringAllCloaked']} | windowLeaks=0"
)
print(
    f"  2. UI Banner & Bounds Sync    : y={ui['baselineViewY']}px -> +{ui['jsChallengeBannerHeight']}px ({ui['jsChallengeViewY']}px) -> "
    f"dismissRestored={ui['restoredViewY']}px | routePk={ui['appearedOnChallengePkRoute']} | autoCollapse={ui['autoCollapsedOnNonChallengeNavigation']}"
)
print(
    f"  3. Fail-Closed Gates          : ksBlocked={cag['rejectedWhenKillSwitchEngaged']} | "
    f"hibBlocked={cag['rejectedWhenCageHibernated']} | mismatchBlocked={cag['rejectedWhenCageBlocked']} | "
    f"urlWhitelist(file/http/js/chrome)=BLOCKED | missingChromeNoSafari={cag['missingChromeForbidsSafariFallback']}"
)
print(
    f"  4. Zero-Leak Args & Cleanup   : mode={cag['userDataDirModeOctal']} | proxy+MAP~NOTFOUND+noQuic+noDoH+TZ=OK | "
    f"selfExitClean={cag['childExitAutoCleanedTempDir']} | uiCloseClean={cag['uiCloseBtnKilledAndCleanedTempDir']} | "
    f"hibClean={cag['hibernateCageKilledAndCleanedTempDir']} | delClean={cag['deleteCageKilledAndCleanedTempDir']} | appQuitClean=True"
)
print(
    f"  5. Dual-Theme Visual Matrix   : 8/8 PNGs (Light/Dark x 1440x900 & 1080x680 x Prompt/Running) zero truncation & zero occlusion"
)
print("----------------------------------------------------------------------")
PY

make -C "${REPO_ROOT}" check-engine-cache
echo "==> [4/4] Step 6.3.2 verification complete."
echo "======================================================================"
echo " ALL STEP 6.3.2 (PASSKEY DEGRADATION & LOCKED CHROME ASSISTANT) PASSED"
echo "======================================================================"
