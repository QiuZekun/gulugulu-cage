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

echo "======================================================================"
echo " Gulugulu Cage - Step 4.3b Per-Cage Browser Fingerprint Isolation"
echo " Canvas 2D + WebGL/WebGL2 + AudioContext (Main Frame + iframe + Cold Restart)"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-fp.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/fp-verify.keychain-db"
STATE_JSON="${WORK_DIR}/pass1-state.json"
REPORT_PASS1="${WORK_DIR}/pass1-report.json"
REPORT_PASS2="${WORK_DIR}/pass2-report.json"

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verifyfp.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verifyfp-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

cleanup() {
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [2/5] Running Pass 1: 3-Cage (IN / US / FR) Uniqueness + Intra-Session Reload + iframe Sync + UI Reset & Toggle + Stealth Audit..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${STATE_JSON}" "${REPORT_PASS1}" <<'PY'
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
    "--verify-fingerprint",
    "--verify-phase",
    "pass1",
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
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "95000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=110.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: verify-fingerprint pass1 timed out after 110s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: verify-fingerprint pass1 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: verify-fingerprint pass1 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

assert rep["legacyMigrationVerified"] is True
assert rep["preloadModeOctal"] == "0600"
assert rep["preloadSigVersion"] == 5
assert rep["sameCageStability"]["cageARun1EqualsRun2Reload"] is True
for key, val in rep["crossCageUniqueness"].items():
    assert val is True, f"crossCageUniqueness.{key} failed"
for key, val in rep["iframeConsistency"].items():
    assert val is True, f"iframeConsistency.{key} failed"
for key, val in rep["toggleAndResetAudit"].items():
    if isinstance(val, bool):
        assert val is True, f"toggleAndResetAudit.{key} failed"

print("    PASS: 3-Cage mutual uniqueness, reload invariance, iframe lock & UI seed reset verified.")
PY

echo "==> [3/5] Running Pass 2: Cold-Restart Permanence Verification (Reusing --user-data-dir -> Run #3 === Run #2 === Run #1)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${STATE_JSON}" "${REPORT_PASS1}" "${REPORT_PASS2}" <<'PY'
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
    report_pass1,
    report_pass2,
) = sys.argv[1:9]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-fingerprint",
    "--verify-phase",
    "pass2",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-expected-layout",
    state_json,
    "--verify-output",
    report_pass2,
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
    print("FAIL: verify-fingerprint pass2 timed out after 105s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_pass2):
    print(f"FAIL: verify-fingerprint pass2 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

r1 = json.load(open(report_pass1, "r", encoding="utf-8"))
r2 = json.load(open(report_pass2, "r", encoding="utf-8"))
if not r2.get("ok"):
    print(f"FAIL: verify-fingerprint pass2 report failed:\n{json.dumps(r2, indent=2)}", file=sys.stderr)
    sys.exit(1)

st = r2["sameCageStability"]
assert st["cageARun1EqualsRun2Reload"] is True
assert st["cageARun2EqualsRun3ColdRestart"] is True
assert st["cageBRun1EqualsRun3ColdRestart"] is True
assert st["cageCResetEqualsRun3ColdRestart"] is True

ca = r1["cages"]["cageA_IN"]
cb = r1["cages"]["cageB_US"]
cc_init = r1["cages"]["cageC_FR_initial"]
cc_reset = r1["cages"]["cageC_FR_afterReset"]
ca3 = r2["coldRestartSamples"]["cageA_IN_run3"]

print("----------------------------------------------------------------------")
print("  3-Cage Hardware Fingerprint Isolation Summary (SHA-256):")
print(f"  - Cage A (IN · {ca['timezone']} · {ca['locale']}):")
print(f"      Seed         : {ca['fingerprintSeed'][:16]}... (CPU Cores={ca['hardwareConcurrency']}, Worker Cores={ca['workerHardwareConcurrency']})")
print(f"      Canvas 2D    : {ca['canvas2dToDataUrlHash']} (Run1==Reload==Restart: {ca['canvas2dToDataUrlHash'] == ca3['canvas2dToDataUrlHash']})")
print(f"      WebGL GPU    : {ca['webglRenderer']}")
print(f"      WebGL Meta   : {ca['webglMetaHash']} (ip.net.coffee 4-tuple, Run1==Reload==Restart: {ca['webglMetaHash'] == ca3['webglMetaHash']})")
print(f"      WebGL Pixels : {ca['webglReadPixelsHash'][:24]}... | toDataURL: {ca['webglToDataUrlHash'][:24]}...")
print(f"      AudioContext : {ca['audioChannelHash']} (sum[4500..4999]={ca['audioWindowSum']})")
print(f"      iframe Match : {ca['iframeNavigated']['webglMetaHash'] == ca['webglMetaHash'] and ca['iframeNavigated']['canvas2dToDataUrlHash'] == ca['canvas2dToDataUrlHash']} (about:blank steal blocked: {ca['iframeAboutBlankStolenWebglRenderer'] == ca['webglRenderer']})")
print(f"  - Cage B (US · {cb['timezone']} · {cb['locale']}):")
print(f"      Seed         : {cb['fingerprintSeed'][:16]}... (CPU Cores={cb['hardwareConcurrency']}, Worker Cores={cb['workerHardwareConcurrency']})")
print(f"      Canvas 2D    : {cb['canvas2dToDataUrlHash']}")
print(f"      WebGL GPU    : {cb['webglRenderer']}")
print(f"      WebGL Meta   : {cb['webglMetaHash']} (ip.net.coffee 4-tuple)")
print(f"      WebGL Pixels : {cb['webglReadPixelsHash'][:24]}... | toDataURL: {cb['webglToDataUrlHash'][:24]}...")
print(f"      AudioContext : {cb['audioChannelHash']} (sum[4500..4999]={cb['audioWindowSum']})")
print(f"  - Cage C (FR · {cc_init['timezone']} · {cc_init['locale']}):")
print(f"      Seed (Init)  : {cc_init['fingerprintSeed'][:16]}... (Cores={cc_init['hardwareConcurrency']}) -> GPU='{cc_init['webglRenderer']}' | Meta={cc_init['webglMetaHash'][:20]}... | Canvas={cc_init['canvas2dToDataUrlHash'][:16]}...")
print(f"      Seed (Reset) : {cc_reset['fingerprintSeed'][:16]}... (Cores={cc_reset['hardwareConcurrency']}) -> GPU='{cc_reset['webglRenderer']}' | Meta={cc_reset['webglMetaHash']} | Canvas={cc_reset['canvas2dToDataUrlHash'][:16]}... | Audio={cc_reset['audioChannelHash'][:16]}...")
print(f"  - Stealth & Redlines: webdriver={ca['stealthAudit']['webdriver']} | native fn.toString={ca['stealthAudit']['functionToStringIsNative']} | debuggerAttached={ca['stealthAudit']['debuggerAttached']} | windowLeaks={len(ca['stealthAudit']['leakedWindowGlobals'])}")
print("----------------------------------------------------------------------")
PY

echo "==> [4/5] Verifying zero orphan Electron/daemon processes & pristine .build/engine manifest cache HIT..."
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon process detected referencing ${USERDATA_DIR}" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache

echo "==> [5/5] Step 4.3b fingerprint isolation verification complete."
echo "======================================================================"
echo " ALL STEP 4.3B PER-CAGE FINGERPRINT ISOLATION VERIFICATIONS PASSED"
echo "======================================================================"
