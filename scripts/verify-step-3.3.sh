#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_BIN="${DESKTOP_DIR}/node_modules/.bin/electron"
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
    echo " Gulugulu Cage - Milestone 3 (v0.3, PRD v1.3) Step 3.3 Verification"
    echo " Built-in Offline Monaco Editor + Guest agy Sync & Conflict Guard (LIVE)"
else
    echo " Gulugulu Cage - Milestone 3 (v0.3, PRD v1.3) Step 3.3 Verification"
    echo " Built-in Offline Monaco Editor + Guest agy Sync & Conflict Guard (MOCK)"
fi
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi

if [[ ! -x "${ELECTRON_BIN}" ]]; then
    echo "ERROR: Electron binary not found at ${ELECTRON_BIN}. Run 'make build-desktop' first." >&2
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

echo "==> [1/4] Syntax-checking compiled Electron bundles (node --check) & verifying entitlements..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: node --check & virtualization entitlements verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-3.3.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step33-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step33-report.json"
export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify33.$$"

cleanup() {
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [2/4] Running Step 3.3 verification (100% offline Monaco + 1,500-line TS scroll/edit/Cmd+S, Guest VirtioFS <500ms hot-reload + dirty conflict/delete/rename protection, multi-tab/binary/5MB guards & cross-cage/symlink redlines)..."
python3 - "${ELECTRON_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${REPORT_JSON}" "${LIVE_MODE}" <<'PY'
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
    "--verify-step-3.3",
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
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "95000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=110.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 3.3 verification timed out after 110s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 3.3 verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 3.3 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

lf = rep["largeFileAndShortcuts"]
gc = rep["guestCollaboration"]
ms = rep["multiTabAndSecurity"]

assert lf["offlineZeroExternalRequests"] and len(lf["externalRendererRequestUrls"]) == 0
assert lf["zeroRendererConsoleErrors"] and len(lf["rendererConsoleErrors"]) == 0
assert lf["renderedLineCount"] == 1500 and lf["detectedLanguageId"] == "typescript"
assert lf["scrolledToBottomLine1200Plus"] and lf["scrolledBackToTopLine1"]
assert lf["monacoKeystrokesIsolatedFromWebView"] and lf["leakedWebViewKeyCount"] == 0
assert lf["cmdSSavedHostAndGuestIdentical"] and lf["selfSaveZeroFalseConflictOrToast"]
assert gc["cleanHotReloadLatencyMs"] < 500, f"cleanHotReloadLatencyMs {gc['cleanHotReloadLatencyMs']} >= 500"
assert gc["dirtyConflictPreservedUnsavedCode"] and gc["dirtyConflictBannerDisplayed"]
assert gc["loadDiskLatestSyncedGuestContent"] and gc["forceOverwriteSavedToHostAndGuest"]
assert gc["externalDeleteBannerDisplayed"] and gc["externalDeleteResaveRestoredToGuest"] and gc["externalDeleteCloseTabSucceeded"]

print("----------------------------------------------------------------------")
print(
    f"  Offline Monaco 1500L  : lang={lf['detectedLanguageId']} | lines={lf['renderedLineCount']} | "
    f"workers={lf['spawnedWorkerCount']}{lf['spawnedWorkerLabels']} | extCDNReqs={len(lf['externalRendererRequestUrls'])} | "
    f"consoleErrs={len(lf['rendererConsoleErrors'])}"
)
print(
    f"  Scroll, Focus & Cmd+S : autoExpand={lf['collapsedEditorAutoExpandedOnFileClick']} | "
    f"scrollBottomEndLine={lf['bottomVisibleEndLine']}(>=1200)->topLine={lf['topVisibleStartLine']} | "
    f"leakedWebKeys={lf['leakedWebViewKeyCount']} | CmdF/AltCmdF/WebCmdF="
    f"{all([lf['cmdFOpenedMonacoFindWithoutBrowserFind'], lf['altCmdFOpenedMonacoReplace'], lf['webViewCmdFPreservedBrowserFind']])} | "
    f"CmdS_Host&GuestSync={lf['cmdSSavedHostAndGuestIdentical']}"
)
print(
    f"  Guest agy Co-Editing  : cleanHotReload={gc['cleanHotReloadLatencyMs']}ms (<500ms, scrollPreserved={gc['cleanHotReloadPreservedScrollLine']}) | "
    f"dirtyConflictProtected={gc['dirtyConflictPreservedUnsavedCode']} | ignoreKeptLock={gc['ignoreKeptOptimisticLockOnCmdS']} | "
    f"loadDisk={gc['loadDiskLatestSyncedGuestContent']} | forceOverwrite={gc['forceOverwriteSavedToHostAndGuest']} | "
    f"extDelete(resave/close)={gc['externalDeleteResaveRestoredToGuest']}/{gc['externalDeleteCloseTabSucceeded']} | "
    f"renameSync={gc['fileTreeRenameUpdatedOpenTab']}"
)
print(
    f"  Multi-Tab & Guards    : 3LangTabs={ms['observedLanguages']} | dirtyCloseConfirm={ms['unsavedCloseInlineConfirmVerified']} | "
    f"middleClickClose={ms['middleClickCloseVerified']} | perCageIsolated={ms['perCageOpenTabsIsolated']} | "
    f"themeSync={ms['themeDarkLightSyncedLive']} | binaryNulGuard={ms['binaryFileNulGuardVerified']} | "
    f"5MBGuard={ms['oversizedFile5MbGuardVerified']} | WebViewDelta={ms['maxWebViewCoordDeltaPx']}px<=2px"
)
print(
    f"  Security Redlines     : crossCageRead/WriteBlocked={all([ms['crossCageReadBlocked'], ms['crossCageWriteBlocked']])} | "
    f"traversal/abs/nullBlocked={all([ms['pathTraversalReadWriteBlocked'], ms['absoluteAndNullPathBlocked']])} | "
    f"symlinkEscape(read/write/force)Blocked={all([ms['symlinkEscapeReadBlocked'], ms['symlinkEscapeWriteBlocked'], ms['symlinkEscapeForceWriteBlocked'], ms['externalVictimIntact']])}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/4] Verifying zero orphan verification processes & pristine .build/engine manifest cache HIT..."
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon process detected referencing ${USERDATA_DIR}" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache

echo "==> [4/4] Step 3.3 verification complete."
echo "======================================================================"
echo " ALL STEP 3.3 (BUILT-IN OFFLINE MONACO EDITOR & AGY SYNC) CHECKS PASSED"
echo "======================================================================"
