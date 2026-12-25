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

echo "======================================================================"
echo " Gulugulu Cage - Milestone 6 (v1.2) Step 6.2.7 P0/P1 Workbench Verify"
echo " Trash/Encoding Safety + Draft/Monaco Guards + Sleep/Wake + PTY Reuse"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-6.2.7.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step627.keychain-db"
REPORT_JSON="${WORK_DIR}/step627-report.json"

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify627.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify627-kc-$$"

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [1/4] Pre-checking JS bundles via node --check..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
echo "    PASS: JS bundle syntax pre-check passed."

echo "==> [2/4] Running Step 6.2.7 Cross-Module Combination & P0/P1 Hardening Suite..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${REPORT_JSON}" <<'PY'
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
    report_path,
) = sys.argv[1:7]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-6.2.7",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-output",
    report_path,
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
        "FAIL: Step 6.2.7 Electron verification timed out after 190s (process group killed).",
        file=sys.stderr,
    )
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_path):
    print(f"FAIL: Step 6.2.7 Electron exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_path, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(
        f"FAIL: Step 6.2.7 report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
        file=sys.stderr,
    )
    sys.exit(1)
PY

echo "==> [3/4] Auditing full Step 6.2.7 assertions & verifying zero orphan processes..."
sleep 0.3
if pgrep -f "${WORK_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon/VM process detected referencing ${WORK_DIR}!" >&2
    pgrep -fl "${WORK_DIR}" >&2 || true
    exit 1
fi

python3 - "${REPORT_JSON}" <<'PY'
import json, sys

rep = json.load(open(sys.argv[1], "r", encoding="utf-8"))

tf = rep["trashFailureGuard"]
enc = rep["nonUtf8EncodingGuard"]
sw = rep["switchCageClearsPendingDelete"]
dg = rep["deleteCageAndUnsavedDraftGuards"]
mc = rep["monacoThreeEdgeCases"]
hb = rep["hibernationCreateTabAndOnlineCount"]
sr = rep["hibernateSuspendResumeAndFaultIsolation"]
pty = rep["exitedBashReuseSkip"]
sa = rep["socketAuditTriStateSelfTest"]

assert tf["rmCallsOnServiceTrashFail"] == 0 and tf["rmCallsOnUiTrashFail"] == 0, tf
assert tf["serviceReturnedTrashFailed"] is True and tf["dirIntactAfterServiceFail"] is True, tf
assert tf["uiEscalatedToPermanentConfirm"] is True and tf["uiCancelDefaultFocused"] is True, tf
assert tf["dirIntactAfterUiCancel"] is True and tf["explicitPermanentDeleteSucceeded"] is True, tf

assert enc["gbkReadContent"] == "中文\n" and enc["gbkNonUtf8ReadOnly"] is True, enc
assert enc["gbkServiceWriteBlocked"] is True and enc["gbkForceWriteBlocked"] is True, enc
assert enc["gbkHexAfterServiceWriteAttempts"] == "d6d0cec40a", enc
assert enc["gbkHexAfterUiAttempts"] == "d6d0cec40a" and "efbfbd" not in enc["gbkHexAfterUiAttempts"], enc
assert enc["gbkUiBannerShown"] is True and enc["gbkUiEditBlocked"] is True, enc
assert enc["utf16NonUtf8ReadOnly"] is True and enc["utf16BytesPreserved100Pct"] is True, enc
assert enc["utf8RoundTripLossless"] is True, enc

assert sw["confirmBarShownInCageA"] is True and sw["confirmBarIncludedCageAndMountAndPath"] is True, sw
assert sw["confirmBarClearedImmediatelyOnSwitchToB"] is True, sw
assert sw["cageANotesIntact"] is True and sw["cageBNotesIntact"] is True, sw

assert all(dg.values()), dg

assert mc["externalDeleteTabCloseKeptDraft"] is True, mc
assert mc["externalDeleteBannerCloseKeptDraft"] is True, mc
assert mc["externalDeleteResaveAndCloseRestoredToDisk"] is True, mc
assert mc["renameAToBThenNewANoModelCrossTalk"] is True, mc
assert mc["typingDuringSaveAndCloseKeptTabOpenAndDirty"] is True, mc
assert mc["typingDuringSavePreservedNewLine"] is True, mc

assert hb["tabsBeforeHibernate"] == 3 and hb["tabsAfterCreateTabWhileHibernated"] == 4, hb
assert hb["onlineCountBothAwake"] == "2 / 2" and hb["onlineCountWithOneHibernated"] == "1 / 2", hb
assert hb["restoredAndAppendedUrlsOrdered"] is True, hb

assert all(sr.values()), sr

assert pty["firstSessionExited"] is True and pty["freshSessionSpawnedAndDistinct"] is True, pty
assert pty["oldExitedTabPreservedWithHistory"] is True and pty["freshSessionEchoVerified"] is True, pty

assert all(sa.values()), sa

p003 = rep["p003AppUpdateAndQuitTimeoutGuards"]
p004 = rep["p004SaveAllExternalRecreatedFile"]
p105 = rep["p105DeleteCageFullPurgeAndMacSafety"]
p106 = rep["p106HibernatedProxyEditPreservesTabs"]

assert all(p003.values()), p003
assert p003["lateQuitCheckAfterTimeoutUnlockedAndEditableAndSavable"] is True, p003
assert all(p004.values()), p004
assert p004["cmdSShortcutBlockedOnExternalRecreatedFile"] is True, p004
assert p004["statusBarSaveBtnBlockedOnExternalRecreatedFile"] is True, p004
assert all(p105.values()), p105
assert p105["missingHomeDeletedVerifiedBlockedAndRetainedPendingPurge"] is True, p105
assert all(p106.values()), p106

print("----------------------------------------------------------------------")
print(
    f"  1. Trash Fail Guard (P0)      : rmCalls=0 (svc={tf['rmCallsOnServiceTrashFail']}, ui={tf['rmCallsOnUiTrashFail']}) | "
    f"dirIntact={tf['dirIntactAfterUiCancel']} | explicitPermOnly={tf['explicitPermanentDeleteSucceeded']}"
)
print(
    f"  2. GBK/UTF-16 Encoding Guard  : gbkHex={enc['gbkHexAfterUiAttempts']} (0 efbfbd) | "
    f"ro={enc['gbkNonUtf8ReadOnly']} | utf16Preserved={enc['utf16BytesPreserved100Pct']} | utf8Ok={enc['utf8RoundTripLossless']}"
)
print(
    f"  3. Switch-Cage Delete Guard   : clearedOnSwitch={sw['confirmBarClearedImmediatelyOnSwitchToB']} | "
    f"cageANotes={sw['cageANotesIntact']} | cageBNotes={sw['cageBNotesIntact']}"
)
print(
    f"  4. Delete-Cage & Draft Guards : rightClickModal={dg['confirmModalShowedNamePtyAndDraftCounts']} | "
    f"bgQuitIntercept={dg['quitInterceptedBackgroundCageDirtyDraft']} | saveFailStayed={dg['quitSaveFailureStayedOpenWithoutQuitting']} | "
    f"unmountSave={dg['unmountInterceptedAndSavedBeforeUnmount']} | delCageSave={dg['deleteCageInterceptedAndSavedToMacDirBeforePurge']}"
)
print(
    f"  5. Monaco 3 Edge-Case Bugs    : extDelKeepDraft={mc['externalDeleteBannerCloseKeptDraft']} | "
    f"renameAtoB+newA={mc['renameAToBThenNewANoModelCrossTalk']} | midSaveTypeKeptDirty={mc['typingDuringSaveAndCloseKeptTabOpenAndDirty']}"
)
print(
    f"  6. Hibernate + Cmd+T & Count  : tabs={hb['tabsBeforeHibernate']}->{hb['tabsAfterCreateTabWhileHibernated']} (ordered={hb['restoredAndAppendedUrlsOrdered']}) | "
    f"sidebarOnline={hb['onlineCountBothAwake']}->{hb['onlineCountWithOneHibernated']}"
)
print(
    f"  7. Sleep/Resume + Fault Isol  : cageAFaultIsolated={sr['injectedFaultOnCageACaughtWithoutAbort']} | "
    f"revalidatingReset={sr['powerStateRevalidatingResetToFalse']} | cageBWakeNetOk={sr['cageBWebFetchAfterWakeOk'] and sr['cageBCliCurlAfterWakeOk']} | "
    f"manualKsPreserved={sr['manualKillSwitchStrictlyPreservedAcrossHibernateAndSleep']}"
)
print(
    f"  8. Exited Bash & Socket Audit : oldHistory={pty['oldExitedTabPreservedWithHistory']} | "
    f"freshEcho={pty['freshSessionEchoVerified']} | socketP107={all(sa.values())} | orphans=0"
)
print(
    f"  9. P0-03/04 & P1-05/06/07 RC  : p003UpdateQuitGuard={all(p003.values())} | "
    f"p004EexistProtected={all(p004.values())} | p105FullPurge={all(p105.values())} | "
    f"p106HibProxyTabs={all(p106.values())}"
)
print("----------------------------------------------------------------------")
PY

make -C "${REPO_ROOT}" check-engine-cache
echo "==> [4/4] Step 6.2.7 verification complete."
echo "======================================================================"
echo " ALL STEP 6.2.7 (WORKBENCH SAFETY, ENCODING, MONACO & SLEEP/WAKE) PASSED"
echo "======================================================================"
