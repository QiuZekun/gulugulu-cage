#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
MIHOMO_DIR="${REPO_ROOT}/.build/mihomo"
MIHOMO_BIN="${MIHOMO_DIR}/mihomo"
MIHOMO_MANIFEST="${MIHOMO_DIR}/manifest.json"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_NATIVE_BIN="${DESKTOP_DIR}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
MAIN_BUNDLE="${DESKTOP_DIR}/dist/main/index.cjs"
PRELOAD_BUNDLE="${DESKTOP_DIR}/dist/preload/index.cjs"

echo "======================================================================"
echo " Gulugulu Cage - Step 5.1 Bundled mihomo Core, Client Scanner & Node Pool"
echo " Lazy Single-Instance IN-USER + Anti-TUN NIC + Hybrid 2-Hop Chain E2E"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-5.1.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step51-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step51-report.json"
PKG_STAGE_DIR="${WORK_DIR}/pkg-stage"

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify51.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify51-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [1/5] Verifying fetch-mihomo.sh cache hit, SHA-256 tamper rejection & THIRD_PARTY_LICENSES..."
CACHE_OUT="$("${REPO_ROOT}/scripts/fetch-mihomo.sh" "${MIHOMO_DIR}")"
if [[ "${CACHE_OUT}" != *"Cache HIT"* ]]; then
    echo "FAIL: Expected fetch-mihomo.sh second run to hit SHA-256 cache, got: ${CACHE_OUT}" >&2
    exit 1
fi
"${REPO_ROOT}/scripts/fetch-mihomo.sh" --check-cache "${MIHOMO_DIR}"
"${MIHOMO_BIN}" -v >/dev/null

# Verify tampered binary is 100% rejected by fetch-mihomo.sh SHA-256 verification
TAMPER_BIN="${WORK_DIR}/tampered-mihomo"
TAMPER_OUT_DIR="${WORK_DIR}/tamper-out"
cp -f "${MIHOMO_BIN}" "${TAMPER_BIN}"
printf '\x00' >> "${TAMPER_BIN}"
if GULUGULU_MIHOMO_LOCAL_BIN="${TAMPER_BIN}" "${REPO_ROOT}/scripts/fetch-mihomo.sh" "${TAMPER_OUT_DIR}" >/dev/null 2>&1; then
    echo "FAIL: fetch-mihomo.sh accepted a tampered mihomo binary!" >&2
    exit 1
fi

if [[ ! -f "${REPO_ROOT}/THIRD_PARTY_LICENSES" ]] || ! grep -q "MetaCubeX/mihomo" "${REPO_ROOT}/THIRD_PARTY_LICENSES" || ! grep -q "GPL-3.0" "${REPO_ROOT}/THIRD_PARTY_LICENSES"; then
    echo "FAIL: THIRD_PARTY_LICENSES missing required mihomo GPL-3.0 attribution!" >&2
    exit 1
fi
echo "    PASS: fetch-mihomo.sh cache HIT, SHA-256 tamper defense & THIRD_PARTY_LICENSES verified."

echo "==> [2/5] Auditing standalone .app bundle assembly (mihomo signing, zero VZ entitlement & THIRD_PARTY_LICENSES)..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"

PACKAGE_SKIP_REBUILD="1" \
PACKAGE_SKIP_DMG="1" \
PACKAGE_BUILD_ROOT="${PKG_STAGE_DIR}" \
    "${REPO_ROOT}/scripts/package-dmg.sh" >/dev/null

STAGED_APP="${PKG_STAGE_DIR}/Gulugulu Cage.app"
BUNDLED_MIHOMO="${STAGED_APP}/Contents/Resources/bin/mihomo"
BUNDLED_ENGINE_HOST="${STAGED_APP}/Contents/Resources/bin/gulugulu-engine-host"
BUNDLED_LICENSES="${STAGED_APP}/Contents/Resources/THIRD_PARTY_LICENSES"

if [[ ! -x "${BUNDLED_MIHOMO}" || ! -f "${BUNDLED_LICENSES}" ]]; then
    echo "FAIL: Packaged .app missing Contents/Resources/bin/mihomo or THIRD_PARTY_LICENSES!" >&2
    exit 1
fi
/usr/bin/codesign --verify --deep --strict "${STAGED_APP}"
/usr/bin/codesign --verify --strict "${BUNDLED_MIHOMO}"
MIHOMO_ENT="$(/usr/bin/codesign -d --entitlements - --xml "${BUNDLED_MIHOMO}" 2>/dev/null || true)"
if grep -q "com.apple.security.virtualization" <<<"${MIHOMO_ENT}"; then
    echo "FAIL: Bundled mihomo MUST NOT have com.apple.security.virtualization entitlement!" >&2
    exit 1
fi
HOST_ENT="$(/usr/bin/codesign -d --entitlements - --xml "${BUNDLED_ENGINE_HOST}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${HOST_ENT}"; then
    echo "FAIL: Bundled gulugulu-engine-host missing com.apple.security.virtualization entitlement!" >&2
    exit 1
fi
rm -rf "${PKG_STAGE_DIR}"
echo "    PASS: Standalone .app embeds signed mihomo (0 virtualization entitlement) & THIRD_PARTY_LICENSES."

echo "==> [3/5] Running Electron Step 5.1 E2E Suite (Idle 0-Proc + Multi-Client Scanner + Sanitizer + Multi-Format Pool + Physical NIC + Keychain -25308 + IN-USER Dual-Cage + Hybrid 2-Hop Chain + <100ms Kill Switch)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${REPORT_JSON}" <<'PY'
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys

electron_bin, desktop_dir, repo_root, user_data_dir, keychain_path, report_json = sys.argv[1:7]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-5.1",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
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
    print("FAIL: Step 5.1 Electron verification timed out after 190s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 5.1 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 5.1 verification report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}", file=sys.stderr)
    sys.exit(1)

bi = rep["binaryIntegrity"]
idle = rep["idleLazyLoad"]
sc = rep["clientScanner"]
pool = rep["multiFormatPool"]
nic = rep["physicalNicFilter"]
kc = rep["keychainTranslation"]
iso = rep["mihomoDualCageIsolation"]
hyb = rep["hybridTwoHopChain"]

assert bi["sha256Verified"] is True and bi["machOArm64"] is True
assert idle["mihomoRunningWhenAllManual"] is False and idle["mihomoPidWhenAllManual"] is None
assert idle["stoppedAfterLatencyTestWithZeroPoolCages"] is True
assert idle["stoppedAfterAllPoolCagesReleased"] is True

assert sc["dangerousFieldsStripped100Pct"] is True
assert sc["wsPathPreserved"] is True
assert sc["loopbackRejected100Pct"] is True
assert sc["proprietaryProtocolSkipped"] is True
assert sc["encryptedClientsDetectedWithChineseGuide"] is True
assert sc["sourceFilesZeroMutationAndMtimeUnchanged"] is True
assert sc["overrideJsNeverExecuted"] is True
assert sc["ipcZeroPathAndSecretLeak"] is True

assert pool["countryHintCasesPassed"] == pool["countryHintTotalCases"]
assert pool["subscriptionBase64ImportedCount"] == 7
assert pool["refreshPreservedNodeIds"] is True
assert pool["surgeConfImportedCount"] == 2
assert pool["shareLinksImportedCount"] == 6
assert pool["poolFileModeOctal"] == "0600"
assert pool["ipcZeroSecretLeak"] is True

assert nic["syntheticVirtualFiltered100Pct"] is True
assert nic["defaultRoutePrioritized"] is True
assert nic["hostLiveCandidatesVirtualCount"] == 0
assert nic["setVirtualNicRejected"] is True

assert kc["minus25308Detected"] is True
assert kc["chineseUnlockGuidanceVerified"] is True
assert kc["liveLockedKeychainTranslated"] is True

assert iso["runtimeYamlModeOctal"] == "0600" and iso["ctlSockModeOctal"] == "0600"
assert iso["matchRejectTerminalRuleVerified"] is True
assert iso["noAuthBlocked"] is True and iso["wrongAuthBlocked"] is True
assert iso["isolatedOk"] is True

assert hyb["ssAeAdDraftProbeOk"] is True
assert hyb["socksRelayChainActivatedOk"] is True
assert hyb["directBypassToExitCount"] == 0
assert hyb["cliAtypUpgradedToDomain"] is True
assert hyb["killSwitchWebSeverMs"] < 100.0 and hyb["killSwitchCliSeverMs"] < 100.0
assert hyb["deletedPoolNodeGracefulChineseError"] is True
assert hyb["endToEndOk"] is True

print("----------------------------------------------------------------------")
print(
    f"  Lazy mihomo Lifecycle    : manualIdleRunning={idle['mihomoRunningWhenAllManual']} | "
    f"singlePid={iso['singleInstancePid']} | yaml/sock={iso['runtimeYamlModeOctal']}/{iso['ctlSockModeOctal']} | "
    f"stopOnRelease={idle['stoppedAfterAllPoolCagesReleased']}"
)
print(
    f"  Read-Only Client Scanner : clients={sc['clientsFound']} ({sc['discoveredCount']} configs) | "
    f"dangerousStripped=100% | loopbackBlocked=100% | mtimeUnchanged={sc['sourceFilesZeroMutationAndMtimeUnchanged']} | "
    f"zeroIpcLeak={sc['ipcZeroPathAndSecretLeak']}"
)
print(
    f"  Multi-Format Node Pool   : totalNodes={pool['totalImportedNodes']} (sub={pool['subscriptionBase64ImportedCount']}->8, "
    f"surge={pool['surgeConfImportedCount']}, links={pool['shareLinksImportedCount']}) | "
    f"countryHints={pool['countryHintCasesPassed']}/{pool['countryHintTotalCases']} | mode={pool['poolFileModeOctal']}"
)
print(
    f"  Anti-TUN NIC & Keychain  : virtualFiltered=100% (liveVirtual={nic['hostLiveCandidatesVirtualCount']}) | "
    f"keychain25308Translated={kc['liveLockedKeychainTranslated']}"
)
print(
    f"  IN-USER Dual Isolation   : CageA=({iso['cageAExitIp']}/{iso['cageACliIp']}) vs "
    f"CageB=({iso['cageBExitIp']}/{iso['cageBCliIp']}) | noAuth/wrongAuthBlocked=100% | MATCH,REJECT=OK"
)
print(
    f"  Hybrid 2-Hop Chain E2E   : SS_AEAD_Draft=OK | PoolRelay->ManualExit=({hyb['webExitIp']}, tz={hyb['webTimezone']}, "
    f"CLI_ATYP=domain:{hyb['cliObservedDomain']}, directBypass={hyb['directBypassToExitCount']}) | "
    f"KS=({hyb['killSwitchWebSeverMs']}ms/{hyb['killSwitchCliSeverMs']}ms) | deletedNodeGraceful=OK"
)
print("----------------------------------------------------------------------")
PY

echo "==> [4/5] Verifying zero orphan mihomo / gulugulu-engine-host / Electron processes..."
sleep 0.3
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/mihomo/daemon process detected referencing ${USERDATA_DIR}!" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
if pgrep -f "gulu-51-mockss-" >/dev/null 2>&1; then
    echo "FAIL: Orphan test Shadowsocks mihomo process detected!" >&2
    pgrep -fl "gulu-51-mockss-" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache
echo "    PASS: Zero orphan mihomo / gulugulu-engine-host / Electron processes confirmed."

echo "==> [5/5] Step 5.1 verification complete."
echo "======================================================================"
echo " ALL STEP 5.1 (BUNDLED MIHOMO, CLIENT SCANNER & NODE POOL E2E) PASSED"
echo "======================================================================"
