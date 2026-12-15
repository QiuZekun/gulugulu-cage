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

KEEP_SCREENSHOT_DIR="${GULUGULU_CHAIN_SCREENSHOT_DIR:-}"

while [[ $# -gt 0 ]]; do
    case "$1" in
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
echo " Gulugulu Cage - Step 4.3 Chain Proxy & Node-First Wizard Verification"
echo " 2-Hop Chain (Relay -> Exit) + Timezone Auto-Match + Custom Region"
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

echo "==> [1/5] Syntax-checking bundles (node --check) & verifying virtualization entitlements..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: node --check & com.apple.security.virtualization entitlement verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-4.3-chain.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step43-chain-verify.keychain-db"
STATE_JSON="${WORK_DIR}/pass1-state.json"
REPORT_PASS1="${WORK_DIR}/pass1-report.json"
REPORT_PASS2="${WORK_DIR}/pass2-report.json"

if [[ -n "${KEEP_SCREENSHOT_DIR}" ]]; then
    mkdir -p "${KEEP_SCREENSHOT_DIR}"
    SCREENSHOT_DIR="$(cd "${KEEP_SCREENSHOT_DIR}" && pwd)"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
    mkdir -p "${SCREENSHOT_DIR}"
fi

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify43chain.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify43chain-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

cleanup() {
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [2/5] Running Pass 1: 2-Hop Chain Proxy (Web + CLI + TCP-DNS + ATYP=0x03 + <100ms Kill Switch + Hop Drop + Dual Keychain + Wizard UI + Dual-Theme Captures)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${SCREENSHOT_DIR}" "${STATE_JSON}" "${REPORT_PASS1}" <<'PY'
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
    state_json,
    report_json,
) = sys.argv[1:9]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-4.3-chain",
    "--verify-phase",
    "pass1",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--screenshot-dir",
    screenshot_dir,
    "--verify-expected-layout",
    state_json,
    "--verify-output",
    report_json,
]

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
    print("FAIL: Step 4.3-chain pass1 timed out after 125s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.3-chain pass1 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.3-chain pass1 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

cp = rep["chainProxyBackend"]
kc = rep["keychainSecurity"]
ui = rep["wizardUiAndCustomRegion"]
shots = rep["screenshots"]

assert cp["socksRelayAutoProbeOk"] is True
assert cp["httpRelayAutoProbeOk"] is True
assert cp["socksRelayHitsAfterProbes"] >= 3 and cp["httpRelayHitsAfterProbes"] >= 1
assert cp["exitUsChicagoTimezone"] == "America/Chicago"
assert cp["exitInKolkataTimezone"] == "Asia/Kolkata"
assert cp["wrongRelayAuthCode"] == "PROXY_AUTH_FAILED"
assert cp["wrongExitAuthCode"] == "PROXY_AUTH_FAILED"
assert cp["autoRejectedOnReconnectGateway"] is True
assert cp["webViaChainOk"] is True
assert cp["webTimezoneInBrowser"] == "America/Chicago"
assert cp["webSocksAtyp"] == "domain"
assert "ORD-Chicago-Chain" in cp["cliDnsTxtViaChain"]
assert cp["cliCurlViaChainOk"] is True
assert cp["cliSocksAtypUpgradedToDomain"] is True
assert cp["cliObservedTargetDomain"] == "daily-cloudcode-pa.googleapis.com"
assert cp["directBypassToExitCount"] == 0
assert cp["killSwitchSeverWebMs"] < 100.0 and cp["killSwitchSeverCliMs"] < 100.0
assert cp["relayDropBlockedWebAndCli"] is True and cp["exitDropBlockedWebAndCli"] is True

assert kc["relaySecretStoredInKeychain"] is True and kc["exitSecretStoredInKeychain"] is True
assert kc["plaintextLeaksOnDiskOrIpc"] == 0
assert kc["relaySecretCleanedOnSwitchToSingle"] is True
assert kc["bothSecretsCleanedOnDelete"] is True

assert ui["stepOrderTopToBottomVerified"] is True
assert ui["chainAutoMatchFilledCountry"] == "US"
assert ui["chainAutoMatchFilledTimezone"] == "America/Chicago"
assert ui["chainAutoMatchFilledLocale"] == "en-US"
assert "Chicago" in ui["chainAutoMatchSuggestedName"]
assert ui["autoMatchedTagRendered"] is True
assert ui["customCaActivatedOk"] is True
assert ui["noHorizontalOverflowInAnyThemeState"] is True
assert len(shots) == 6

print("----------------------------------------------------------------------")
print(
    f"  2-Hop Chain E2E (Pass 1) : socksRelayHits={cp['socksRelayHitsAfterProbes']} | "
    f"httpRelayHits={cp['httpRelayHitsAfterProbes']} | directBypass={cp['directBypassToExitCount']} | "
    f"tz=({cp['exitUsChicagoTimezone']},{cp['exitInKolkataTimezone']}) | "
    f"Web+CLI+DNS_ATYP=domain({cp['cliObservedTargetDomain']}) | "
    f"KS=({cp['killSwitchSeverWebMs']}ms/{cp['killSwitchSeverCliMs']}ms) | hopDropCut=100%"
)
print(
    f"  Dual Keychain Security   : scannedFiles={kc['scannedFilesCount']} | "
    f"plaintextLeaks={kc['plaintextLeaksOnDiskOrIpc']} | "
    f"cleanOnSingle={kc['relaySecretCleanedOnSwitchToSingle']} | "
    f"cleanOnDelete={kc['bothSecretsCleanedOnDelete']}"
)
print(
    f"  Node-First Wizard & CA   : stepOrder={ui['stepTopsPx']} | "
    f"autoMatch=({ui['chainAutoMatchFilledCountry']},{ui['chainAutoMatchFilledTimezone']},{ui['chainAutoMatchFilledLocale']},name={ui['chainAutoMatchSuggestedName']}) | "
    f"customCA={ui['customCaCageId']}(ONLINE) | PNGs={len(shots)} ({screenshot_dir})"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/5] Running Pass 2: Cold-Restart Persistence Verification for Custom Region CA + 2-Hop Chain Proxy + Keychain Secrets..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${STATE_JSON}" "${REPORT_PASS2}" <<'PY'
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
    state_json,
    report_json,
) = sys.argv[1:8]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-4.3-chain",
    "--verify-phase",
    "pass2",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-expected-layout",
    state_json,
    "--verify-output",
    report_json,
]

env = os.environ.copy()
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "90000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=105.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.3-chain pass2 timed out after 105s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.3-chain pass2 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.3-chain pass2 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

rp = rep["restartPersistence"]
assert rp["restoredCountryCode"] == "CA"
assert rp["restoredTimezone"] == "America/Toronto"
assert rp["restoredLocale"] == "en-CA"
assert rp["restoredProxyMode"] == "chain"
assert rp["restoredRelayKeychainPresent"] is True and rp["restoredExitKeychainPresent"] is True
assert rp["reactivatedOver2HopChainOk"] is True

print(
    f"    PASS: Cold-restart restored custom region {rp['restoredCaCageId']} "
    f"({rp['restoredCountryCode']} · {rp['restoredTimezone']} · {rp['restoredLocale']} · mode={rp['restoredProxyMode']}) "
    f"& re-activated over 2-hop chain with dual Keychain secrets intact."
)
PY

echo "==> [4/5] Verifying zero orphan Electron/daemon processes & pristine .build/engine manifest cache HIT..."
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon process detected referencing ${USERDATA_DIR}" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache

echo "==> [5/5] Step 4.3-chain verification complete."
echo "======================================================================"
echo " ALL STEP 4.3-CHAIN (2-HOP PROXY, AUTO-MATCH & CUSTOM REGION) PASSED"
echo "======================================================================"
