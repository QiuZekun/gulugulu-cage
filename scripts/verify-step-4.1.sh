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
    echo " Gulugulu Cage - Milestone 4 (v1.0, PRD v1.3) Step 4.1 Verification"
    echo " Zero-Threshold Onboarding Downloader + Zero-Dep Zstd + 3-Principles (LIVE)"
else
    echo " Gulugulu Cage - Milestone 4 (v1.0, PRD v1.3) Step 4.1 Verification"
    echo " Zero-Threshold Onboarding Downloader + Zero-Dep Zstd + 3-Principles (MOCK)"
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

echo "==> [1/7] Syntax-checking bundles (node --check), entitlements & stripped PATH=/usr/bin:/bin zero-zstd precondition..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
if env -i PATH=/usr/bin:/bin command -v zstd >/dev/null 2>&1; then
    echo "FAIL: Unexpected zstd binary present in /usr/bin:/bin" >&2
    exit 1
fi
echo "    PASS: node --check, virtualization entitlements & stripped PATH=/usr/bin:/bin (no external zstd) verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-4.1.XXXXXX)"
SHARED_USERDATA="${WORK_DIR}/fresh-userdata"
POOL_CHAIN_USERDATA="${WORK_DIR}/pool-chain-userdata"
LEGACY_UPGRADE_USERDATA="${WORK_DIR}/legacy-upgrade-userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
SHARED_KEYCHAIN="${KEYCHAIN_DIR}/step41-verify.keychain-db"
PASS1_REPORT_JSON="${WORK_DIR}/step41-pass1-report.json"
PASS2_REPORT_JSON="${WORK_DIR}/step41-pass2-report.json"
POOL_CHAIN_REPORT_JSON="${WORK_DIR}/step41-pool-chain-report.json"
LEGACY_UPGRADE_REPORT_JSON="${WORK_DIR}/step41-legacy-upgrade-report.json"
export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify41.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify41-kc-$$"

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${SHARED_KEYCHAIN}" ]]; then
        security delete-keychain "${SHARED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${SHARED_USERDATA}" "${POOL_CHAIN_USERDATA}" "${LEGACY_UPGRADE_USERDATA}" "${KEYCHAIN_DIR}"

echo "==> [2/7] Running Step 4.1 Pass 1 under stripped PATH=/usr/bin:/bin (fresh install wizard, tampered SHA-256 block, HTTP 206 Range resume, zero-Homebrew streaming zstd/tar extract + tar-slip guard, offline import, 3-Principles card & first cage boot)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${SHARED_USERDATA}" "${SHARED_KEYCHAIN}" "${PASS1_REPORT_JSON}" "${LIVE_MODE}" <<'PY'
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
    "--verify-step-4.1",
    "--verify-phase",
    "pass1",
    "--simulate-fresh-install",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-output",
    report_json,
]
if int(live_mode_str) == 1:
    cmd.append("--live")

# Strictly strip Homebrew (/opt/homebrew/bin, /usr/local/bin) from PATH!
env = os.environ.copy()
env["PATH"] = "/usr/bin:/bin"
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "115000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=130.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.1 Pass 1 timed out after 130s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.1 Pass 1 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.1 Pass 1 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

assert rep["processPathEnv"] == "/usr/bin:/bin" and rep["externalZstdAbsentInPath"] is True
p1 = rep["pass1"]
fs_chk = p1["freshStart"]
tg = p1["tamperedArchiveGuard"]
rr = p1["rangeResumeAndZeroDepExtract"]
oi = p1["offlineImport"]
cl = p1["principlesAndFirstCageClosedLoop"]

assert fs_chk["onboardingActiveOnBoot"] and not fs_chk["engineInstalledOnBoot"]
assert fs_chk["daemonNotStartedBeforeOnboarding"] and fs_chk["webViewNotMountedDuringOnboarding"]
assert fs_chk["envCheckAllGreen"] and fs_chk["zeroDepCopyDisplayed"]
assert tg["interceptedSha256Mismatch"] and tg["corruptPartFileCleaned"] and tg["userDataEngineRemainedAbsent"]
assert rr["manifestRedirect302Count"] >= 1 and rr["cdnManifestBlobFetches"] >= 1
assert rr["forbiddenCdnSiblingRequests"] == []
assert rr["releaseArchiveRequests"] >= 3 and len(rr["releaseArchiveRangeHeaders"]) >= 2
assert rr["returned206Count"] >= 2 and len(rr["observedRangeHeaders"]) >= 2
assert rr["allFourSha256Verified"] and rr["stagingCleanedAfterInstall"]
assert rr["daemonStartedPointingToUserDataEngine"] and rr["headlessVmColdBootedWithoutRestart"]
assert rr["tarSlipTraversalBlocked"] and rr["tarAbsolutePathBlocked"] and rr["tarSymlinkBlocked"]
assert oi["tamperedOfflineArchiveBlocked"] and oi["cleanOfflineArchiveDeployed4of4Sha256"]
assert cl["threePrinciplesRenderedInOnboarding"] and cl["onboardingCompletedPersisted"]
assert cl["step2IdleDurationMs"] >= 1500
assert 1 <= cl["proxyPoolListCallsBeforeIdle"] <= 2 and cl["proxyPoolListCallsAfterIdle"] <= 2
assert cl["proxyPoolListIdleDelta"] == 0
assert cl["proxyPoolListCallsAfterParentRerender"] == cl["proxyPoolListCallsAfterIdle"]
assert cl["enteredWorkbenchWithoutRestart"] and cl["webViewMountedAfterOnboarding"]
assert cl["guideModalReopenedAndEngineReverified"] and cl["newCageModalPrinciplesExpandVerified"]

arch_mb = rr["archiveSizeBytes"] / (1024.0 * 1024.0)
drop_mb = rr["partPreservedAfterDisconnectBytes"] / (1024.0 * 1024.0)
pause_mb = rr["userPausedAtBytes"] / (1024.0 * 1024.0)

print("----------------------------------------------------------------------")
print(
    f"  Stripped Env & SelfChk: PATH={rep['processPathEnv']} (extZstd=Absent) | "
    f"daemonPreBoot=False | webViewPreMount=False | 4/4 EnvChecks=GREEN (free={fs_chk['availableDiskGB']}GB)"
)
print(
    f"  Tampered SHA-256 Guard: code={tg['errorCode']} | partCleaned={tg['corruptPartFileCleaned']} | "
    f"userDataEngineClean={tg['userDataEngineRemainedAbsent']} | uiBanner={tg['errorBannerRenderedInDom']}"
)
print(
    f"  HTTP 206 Range & Zstd : archive={arch_mb:.1f}MiB | 25%DropSaved={drop_mb:.1f}MiB | "
    f"userPausedAt={pause_mb:.1f}MiB | 206Count={rr['returned206Count']} ({rr['observedRangeHeaders']}) | "
    f"redirects={rr['redirectsFollowed']} | deploy+VM={rr['totalDeployAndVmBootElapsedMs']}ms (vmBoot={rr['vmColdBootSeconds']}s)"
)
print(
    f"  4/4 SHA-256 & TarGuard: 4/4_SHA256={rr['allFourSha256Verified']} | stagingCleaned={rr['stagingCleanedAfterInstall']} | "
    f"tarSlip/abs/symlinkBlocked={all([rr['tarSlipTraversalBlocked'], rr['tarAbsolutePathBlocked'], rr['tarSymlinkBlocked']])} | "
    f"offlineImport={oi['cleanOfflineArchiveDeployed4of4Sha256']} ({oi['offlineImportElapsedMs']}ms)"
)
print(
    f"  3-Principles & Cage 1 : principles3of3={cl['threePrinciplesRenderedInOnboarding']} | "
    f"firstCage={cl['createdCageId']}({cl['preflightPassedCountry']}) | inAppWorkbench={cl['enteredWorkbenchWithoutRestart']} | "
    f"guideModalReverify={cl['guideModalReopenedAndEngineReverified']} | newCageModalPrinciples={cl['newCageModalPrinciplesExpandVerified']}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/7] Running Step 4.1 Pass 2 (cold restart reusing identical --user-data-dir + --simulate-fresh-install to assert Onboarding skipped & instant Workbench boot)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${SHARED_USERDATA}" "${SHARED_KEYCHAIN}" "${PASS2_REPORT_JSON}" "${LIVE_MODE}" <<'PY'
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
    "--verify-step-4.1",
    "--verify-phase",
    "pass2",
    "--simulate-fresh-install",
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
env["PATH"] = "/usr/bin:/bin"
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "60000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=75.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.1 Pass 2 timed out after 75s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.1 Pass 2 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.1 Pass 2 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

p2 = rep["pass2"]
assert p2["skippedOnboardingOnColdRestart"] is True
assert p2["engineSource"] == "userdata-engine" and p2["activeEngineDirMatchesUserData"] is True
assert p2["daemonRunningOnUserDataEngine"] and p2["headlessVmRunning"]
assert p2["persistedFirstCageRestoredAndMounted"] is True

print("----------------------------------------------------------------------")
print(
    f"  Cold Restart Pass 2   : onboardingSkipped={p2['skippedOnboardingOnColdRestart']} | "
    f"engineSource={p2['engineSource']} | daemon&VM=ONLINE | "
    f"firstCageMounted={p2['persistedFirstCageRestoredAndMounted']} ({p2['coldRestartReadyCheckMs']}ms)"
)
print("----------------------------------------------------------------------")
PY

echo "==> [4/7] Running Step 4.1 Pass 3 (Onboarding Step 2 ProxyConfigSection: Clash/Stash client scan + subscription/share-link pool import + mihomo speedtest + 2-hop chain completeOnboarding)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${POOL_CHAIN_USERDATA}" "${SHARED_KEYCHAIN}" "${POOL_CHAIN_REPORT_JSON}" <<'PY'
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
) = sys.argv[1:7]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-4.1",
    "--verify-phase",
    "pool-chain",
    "--simulate-fresh-install",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-output",
    report_json,
]

env = os.environ.copy()
env["PATH"] = "/usr/bin:/bin"
env["GULUGULU_OFFLINE_PROBE_URL"] = "http://whoami.cage.test/json"
env["GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM"] = "1"
env["GULUGULU_MIHOMO_DISABLE_NIC_BIND"] = "1"
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "90000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=105.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.1 Pass 3 (pool-chain) timed out after 105s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.1 Pass 3 (pool-chain) exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.1 Pass 3 (pool-chain) report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}", file=sys.stderr)
    sys.exit(1)

pc = rep["poolChainOnboarding"]
assert pc["proxyConfigSectionRenderedInStep2"] is True
assert pc["step2IdleDurationMs"] >= 1500
assert 1 <= pc["proxyPoolListCallsBeforeIdle"] <= 2 and pc["proxyPoolListCallsAfterIdle"] <= 2
assert pc["proxyPoolListIdleDelta"] == 0
assert pc["proxyPoolListCallsAfterParentRerender"] == pc["proxyPoolListCallsAfterIdle"]
assert pc["proxyPoolListCallsAfterPoolMutations"] <= 2
assert pc["discoveredClashClientsDuringOnboarding"] >= 2
assert pc["importedClashNodeCount"] >= 1 and pc["importedSubscriptionNodeCount"] >= 1 and pc["importedShareLinkNodeCount"] >= 1
assert pc["latencyTestedDuringOnboardingOk"] is True
assert pc["autoMatchedRegionOnNodeSelect"] is True
assert pc["singlePoolNodePreflightOk"] is True and pc["hybridPoolManualChainPreflightOk"] is True
assert pc["poolToPoolChainFirstCageCreated"] is True and pc["mihomoRunningForFirstCage"] is True
assert pc["relayAuthenticatedTunnels"] >= 2 and pc["directBypassToGuardedExit"] == 0
assert pc["enteredWorkbenchWithMountedWebView"] is True
assert pc["webViewVerifiedChainExitIp"] == "103.21.244.79" and pc["webViewVerifiedTimezone"] == "Asia/Kolkata"

print("----------------------------------------------------------------------")
print(
    f"  Onboarding Pool+Chain : step2Idle={pc['step2IdleDurationMs']}ms (proxyPoolList={pc['proxyPoolListCallsBeforeIdle']}->{pc['proxyPoolListCallsAfterIdle']}, delta={pc['proxyPoolListIdleDelta']}) | "
    f"clientsScanned={pc['discoveredClashClientsDuringOnboarding']} | "
    f"imported(clash/sub/link)={pc['importedClashNodeCount']}/{pc['importedSubscriptionNodeCount']}/{pc['importedShareLinkNodeCount']} | "
    f"speedtest=OK | singlePoolProbe=OK | hybridProbe=OK | "
    f"chainCage={pc['createdCageId']} (relayTunnels={pc['relayAuthenticatedTunnels']}, directBypass={pc['directBypassToGuardedExit']}, ip={pc['webViewVerifiedChainExitIp']})"
)
print("----------------------------------------------------------------------")
PY

echo "==> [5/7] Running Step 4.1 Pass 4 (Existing User with 2 Cages + Legacy v0.2.0 Engine -> Step 1 Upgrade to v0.2.2 -> Auto-Exit Wizard Directly into Workbench without Step 2)..."
mkdir -p "${LEGACY_UPGRADE_USERDATA}/engine"
for artifact in vmlinuz initrd.img rootfs.ext4; do
    cp -c "${ENGINE_DIR}/${artifact}" "${LEGACY_UPGRADE_USERDATA}/engine/${artifact}" 2>/dev/null \
        || cp "${ENGINE_DIR}/${artifact}" "${LEGACY_UPGRADE_USERDATA}/engine/${artifact}"
done

python3 - "${ENGINE_DIR}/manifest.json" "${LEGACY_UPGRADE_USERDATA}" <<'PY'
import json, os, sys
src_manifest_path, legacy_userdata = sys.argv[1:3]
m = json.load(open(src_manifest_path, "r", encoding="utf-8"))
m["imageVersion"] = "0.2.0"
with open(os.path.join(legacy_userdata, "engine", "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(m, f, indent=2, ensure_ascii=False)
    f.write("\n")

profiles_doc = {
    "version": 1,
    "profiles": [
        {
            "id": "cage-legacy-in",
            "name": "印度老用户主力笼",
            "flag": "🇮🇳",
            "countryCode": "IN",
            "countryName": "India",
            "timezone": "Asia/Kolkata",
            "locale": "en-IN",
            "acceptLanguage": "en-IN,en;q=0.9",
            "startUrl": "http://whoami.cage.test/inspect",
            "proxy": {"mode": "single", "exitSource": "manual", "protocol": "mock", "host": "in", "port": 0},
            "workspaceMounts": [],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z",
        },
        {
            "id": "cage-legacy-us",
            "name": "美国老用户开发笼",
            "flag": "🇺🇸",
            "countryCode": "US",
            "countryName": "United States",
            "timezone": "America/Los_Angeles",
            "locale": "en-US",
            "acceptLanguage": "en-US,en;q=0.9",
            "startUrl": "http://whoami.cage.test/inspect",
            "proxy": {"mode": "single", "exitSource": "manual", "protocol": "mock", "host": "us", "port": 0},
            "workspaceMounts": [],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z",
        },
    ],
}
with open(os.path.join(legacy_userdata, "profiles.json"), "w", encoding="utf-8") as f:
    json.dump(profiles_doc, f, indent=2, ensure_ascii=False)
    f.write("\n")

with open(os.path.join(legacy_userdata, "onboarding-state.json"), "w", encoding="utf-8") as f:
    json.dump(
        {
            "schemaVersion": 1,
            "onboardingCompleted": True,
            "completedAt": "2026-01-01T00:00:00.000Z",
            "engineSource": "userdata-engine",
            "installedImageVersion": "0.2.0",
        },
        f,
        indent=2,
    )
    f.write("\n")
PY

python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${LEGACY_UPGRADE_USERDATA}" "${SHARED_KEYCHAIN}" "${LEGACY_UPGRADE_REPORT_JSON}" <<'PY'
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
) = sys.argv[1:7]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-4.1",
    "--verify-phase",
    "legacy-upgrade",
    "--simulate-fresh-install",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-output",
    report_json,
]

env = os.environ.copy()
env["PATH"] = "/usr/bin:/bin"
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "95000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=110.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.1 Pass 4 (legacy-upgrade) timed out after 110s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.1 Pass 4 (legacy-upgrade) exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.1 Pass 4 (legacy-upgrade) report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}", file=sys.stderr)
    sys.exit(1)

lu = rep["legacyUpgradeFastReturn"]
assert lu["bootDetectedLegacy020Engine"] is True and lu["bootErrorCode"] == "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED"
assert lu["existingCageCountOnBoot"] == 2 and lu["legacyEngineUpgradeFlagOnBoot"] is True
assert lu["daemonNotStartedOnLegacy020"] is True
assert lu["step1UpgradeCopyRendered"] is True
assert lu["step2NeverMountedDuringUpgrade"] is True
assert lu["autoExitedWizardIntoWorkbench"] is True
assert lu["headlessVmRunningWithDataDisk"] is True
assert lu["preservedCageCount"] == 2 and set(lu["preservedCageNames"]) == {"印度老用户主力笼", "美国老用户开发笼"}
assert lu["activeCageMountedAndLocked"] is True and lu["onboardingCompletedPersisted"] is True

print("----------------------------------------------------------------------")
print(
    f"  Legacy Upgrade Return : legacy020Detected={lu['bootDetectedLegacy020Engine']} (cages={lu['existingCageCountOnBoot']}) | "
    f"step2NeverShown={lu['step2NeverMountedDuringUpgrade']} | autoEnteredWorkbench={lu['autoExitedWizardIntoWorkbench']} | "
    f"upgradedVer=v{lu['upgradedImageVersion']} | preservedCages={lu['preservedCageNames']}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [6/7] Verifying zero orphan verification processes & pristine .build/engine manifest cache HIT..."
for check_dir in "${SHARED_USERDATA}" "${POOL_CHAIN_USERDATA}" "${LEGACY_UPGRADE_USERDATA}"; do
    if pgrep -f "${check_dir}" >/dev/null 2>&1; then
        echo "FAIL: Orphan Electron/daemon process detected referencing ${check_dir}" >&2
        pgrep -fl "${check_dir}" >&2 || true
        exit 1
    fi
done
make -C "${REPO_ROOT}" check-engine-cache

echo "==> [7/7] Step 4.1 verification complete."
echo "======================================================================"
echo " ALL STEP 4.1 (ZERO-DEP ONBOARDING, HTTP 206 & 3-PRINCIPLES) PASSED"
echo "======================================================================"
