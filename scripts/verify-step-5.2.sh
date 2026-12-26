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

CUSTOM_SCREENSHOT_DIR="${GULUGULU_STEP52_SCREENSHOT_DIR:-}"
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
echo " Gulugulu Cage - Step 5.2 Subscription Import, Node Pool & Hybrid Chain UI"
echo " Dual-Theme (Light + Dark) x Dual-Resolution (1080x680 + 1440x900) E2E"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-5.2.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step52-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step52-report.json"

if [[ -n "${CUSTOM_SCREENSHOT_DIR}" ]]; then
    SCREENSHOT_DIR="${CUSTOM_SCREENSHOT_DIR}"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
fi

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify52.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify52-kc-$$"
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

echo "==> [2/4] Running Electron Step 5.2 UI + Backend Full-Chain Verification..."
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
    "--verify-step-5.2",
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

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=190.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print(
        "FAIL: Step 5.2 Electron verification timed out after 190s (process group killed).",
        file=sys.stderr,
    )
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 5.2 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(
        f"FAIL: Step 5.2 verification report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
        file=sys.stderr,
    )
    sys.exit(1)

ver_parts = [int(x) for x in str(rep.get("appVersion", "0.0.0")).split("-")[0].split(".")[:2]]
assert tuple(ver_parts) >= (1, 1), f"Unexpected appVersion: {rep.get('appVersion')}"

ms = rep["modalSegmentedAndScanner"]
hyb = rep["hybridChainCreationAndOnline"]
st = rep["settingsAndStandalonePoolModal"]
kc = rep["keychainMinus25308Polish"]
cg = rep["chainGuardSmartTip"]
geo = rep["dualThemeAndGeometryAudit"]

assert cg["serverFingerprintAndVisionMetadataVerified"] is True
assert cg["legacyPoolDiskBackwardCompatVerified"] is True
assert cg["sameEntryServerTipVerified"] is True
assert cg["poolVsManualSameIpFingerprintMatchVerified"] is True
assert cg["doubleVlessVisionTipVerified"] is True
assert cg["probeHandshakeErrorHintLinkageVerified"] is True
assert cg["sameSourceTipVerified"] is True
assert cg["differentSourcePoolRelayManualExitNoFalseTip"] is True
assert cg["quickSwitchToSingleExitPreservedNode"] is True

assert ms["segmentedTabsVerified"] is True
assert ms["wizardStepOrderVerified"] is True
assert ms["discoveredTotalCount"] >= 2
assert ms["clashVergeImportedCount"] == 7
assert ms["encryptedClientDisabledWithChineseHint"] is True
assert ms["subscriptionRefreshVerified"] is True
assert ms["countryCapsulesVerified"] is True
assert ms["fuzzySearchVerified"] is True
assert ms["batchLatencyTestedCount"] == 7
assert ms["mihomoAutoHibernatedAfterIdleSpeedTest"] is True
assert ms["clickNodeUpdatedTopologyPreview"] is True

assert hyb["setAsRelayShortcutJumpedToChain"] is True
assert hyb["autoMatchedCountry"] == "IN"
assert hyb["autoMatchedTimezone"] == "Asia/Kolkata"
assert hyb["autoMatchedLocale"] == "en-IN"
assert hyb["activatedOnline"] is True
assert hyb["webExitIp"] == "103.21.244.77"
assert hyb["webBrowserTimezone"] == "Asia/Kolkata"
assert hyb["cliExitIp"] == "103.21.244.77"
assert hyb["cliAtypDomainVerified"] is True
assert hyb["directBypassToExitCount"] == 0
assert "CHAIN" in hyb["sidebarBadgeText"]
assert "CHAIN" in hyb["statusbarTunnelText"]
assert hyb["keychainZeroPlaintextLeak"] is True

assert "按需休眠 (0 MB)" in st["idleStatusTextBeforeActivation"]
assert "运行中 · 独立端口" in st["runningStatusTextAfterActivation"]
assert "1 条活跃路由" in st["runningStatusTextAfterActivation"]
assert st["egressNicAutoLabelVerified"] is True
assert st["egressNicSwitchRoundtripOk"] is True
assert st["standaloneModalOpenedFromSettings"] is True
assert st["webViewUnmountedDuringStandaloneModal"] is True
assert st["webViewRestoredAfterStandaloneModalClose"] is True
assert st["shareLinkAddedAndDeletedInStandaloneModal"] is True
assert st["deletedPoolNodeAmberWarningVerified"] is True

assert kc["guidanceCardRendered"] is True
assert kc["chineseGuidanceVerified"] is True
assert kc["copiedCommandExactMatch"] is True

assert 40 <= geo["topbarSingleLine45PxMax"] <= 46
assert geo["zeroHorizontalOverflowAllStates"] is True
assert geo["zeroSidebarCardOverflow"] is True

shots = rep.get("screenshots", [])
assert len(shots) >= 17, f"Expected >= 17 screenshots, got {len(shots)}"
for shot in shots:
    assert os.path.isfile(shot) and os.path.getsize(shot) > 4096, f"Invalid screenshot: {shot}"
    with open(shot, "rb") as f:
        assert f.read(8) == b"\x89PNG\r\n\x1a\n", f"Not a valid PNG: {shot}"

print("----------------------------------------------------------------------")
print(
    f"  App Version & Geometry   : v{rep['appVersion']} | topbarMax={geo['topbarSingleLine45PxMax']}px | "
    f"zeroOverflow={geo['zeroHorizontalOverflowAllStates']} | zeroCardOverflow={geo['zeroSidebarCardOverflow']}"
)
print(
    f"  Client Scanner & Pool UI : discovered={ms['discoveredTotalCount']} | imported={ms['clashVergeImportedCount']} | "
    f"encryptedFLENDisabled=OK | refresh=OK | flags/search=OK | speedTest={ms['batchLatencyTestedCount']}/7 (idleHibernate=OK)"
)
print(
    f"  Hybrid Chain (PoolxISP)  : setRelayJump=OK | autoMatch={hyb['autoMatchedCountry']} ({hyb['autoMatchedTimezone']}) | "
    f"Web={hyb['webExitIp']} | CLI={hyb['cliExitIp']} (ATYP=domain) | directBypass={hyb['directBypassToExitCount']}"
)
print(
    f"  Settings & Modal Yield   : idle='{st['idleStatusTextBeforeActivation']}' -> "
    f"live='{st['runningStatusTextAfterActivation']}' | modalZeroOcclusion={st['webViewUnmountedDuringStandaloneModal']} | "
    f"deletedNodeAmberWarn={st['deletedPoolNodeAmberWarningVerified']}"
)
print(
    f"  Keychain -25308 & Badges : guideCard={kc['guidanceCardRendered']} | copyCmd=OK | "
    f"sidebar='{hyb['sidebarBadgeText']}' | statusbar='{hyb['statusbarTunnelText']}' | shots={len(shots)}"
)
print(
    f"  Chain Guard Smart Tip    : meta={cg['serverFingerprintAndVisionMetadataVerified']} | "
    f"sameEntry={cg['sameEntryServerTipVerified']} | doubleVision={cg['doubleVlessVisionTipVerified']} | "
    f"sameSource={cg['sameSourceTipVerified']} | errHint={cg['probeHandshakeErrorHintLinkageVerified']} | "
    f"quickSwitch={cg['quickSwitchToSingleExitPreservedNode']} | noFalseTip={cg['differentSourcePoolRelayManualExitNoFalseTip']}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/4] Verifying zero orphan mihomo / gulugulu-engine-host / Electron processes..."
sleep 0.3
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/mihomo/daemon process detected referencing ${USERDATA_DIR}!" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache
echo "    PASS: Zero orphan mihomo / gulugulu-engine-host / Electron processes confirmed."

echo "==> [4/4] Step 5.2 verification complete."
echo "======================================================================"
echo " ALL STEP 5.2 (SUBSCRIPTION IMPORT, NODE POOL & HYBRID CHAIN UI) PASSED"
echo "======================================================================"
