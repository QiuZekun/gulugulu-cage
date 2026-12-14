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
    echo " Gulugulu Cage - Milestone 3 (v0.3, PRD v1.3) Step 3.2 Verification"
    echo " Real-Time Project File Tree (macOS FSEvents + VirtioFS + Security) (LIVE)"
else
    echo " Gulugulu Cage - Milestone 3 (v0.3, PRD v1.3) Step 3.2 Verification"
    echo " Real-Time Project File Tree (macOS FSEvents + VirtioFS + Security) (MOCK)"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-3.2.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step32-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step32-report.json"
export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify32.$$"

cleanup() {
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}"

echo "==> [2/4] Running Step 3.2 verification (Guest VirtioFS -> macOS FSEvents -> DOM <300ms batch create/delete, UI CRUD + Finder + Editor slot linkage, cross-cage & symlink-escape redlines, 0 watcher leak)..."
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
    "--verify-step-3.2",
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
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "90000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=100.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 3.2 verification timed out after 100s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 3.2 verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 3.2 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

rt = rep["realtimeSync"]
cu = rep["crudAndUi"]
sw = rep["securityAndWatchers"]

assert rt["batchCreateSyncMs"] < 300, f"batchCreateSyncMs {rt['batchCreateSyncMs']} >= 300"
assert rt["batchDeleteSyncMs"] < 300, f"batchDeleteSyncMs {rt['batchDeleteSyncMs']} >= 300"
assert rt["expandedSrcPreservedAfterBatch"] and rt["expandedDocsPreservedAfterBatch"]

print("----------------------------------------------------------------------")
print(
    f"  VirtioFS -> FSEvents  : 5-file batch CREATE={rt['batchCreateSyncMs']}ms (<300ms, incl.exec={rt['batchCreateTotalWithExecMs']}ms) | "
    f"5-file batch DELETE={rt['batchDeleteSyncMs']}ms (<300ms, incl.exec={rt['batchDeleteTotalWithExecMs']}ms)"
)
print(
    f"  Tree Stability & Sort : srcExpanded={rt['expandedSrcPreservedAfterBatch']} | docsExpanded={rt['expandedDocsPreservedAfterBatch']} | "
    f"noiseFiltered={cu['noiseFilteredCleanly']} | naturalFolderFirstSort={cu['foldersFirstNaturalSortVerified']}"
)
print(
    f"  UI CRUD & Editor Link : mkdir={cu['inlineCreateDirVerified']} | touch={cu['inlineCreateFileVerified']} | "
    f"rename={cu['inlineRenameUpdatedHostDomAndEditor']} | revealInFinder={cu['revealInFinderRecordedExactPath']} | "
    f"rm={cu['inlineDeleteFileAndFolderVerified']} | editorBridge={cu['fileSelectionLinkedToEditorSlot']} | "
    f"WebViewDelta={cu['maxWebViewCoordDeltaPx']}px<=2px"
)
print(
    f"  Security Redlines     : crossCageBlocked={all([sw['crossCageListBlocked'], sw['crossCageCreateBlocked'], sw['crossCageRenameBlocked'], sw['crossCageDeleteBlocked'], sw['crossCageRevealBlocked']])} | "
    f"traversal/abs/nullBlocked={all([sw['pathTraversalBlocked'], sw['absolutePathBlocked'], sw['nullByteBlocked']])} | "
    f"symlinkEscapeBlocked={all([sw['symlinkEscapeListBlocked'], sw['symlinkEscapeRevealBlocked'], sw['symlinkEscapeWriteBlocked'], sw['symlinkEscapeRenameBlocked'], sw['symlinkEscapeDeleteBlocked'], sw['externalVictimIntact']])} | "
    f"mountRootDeleteBlocked={sw['deleteMountRootBlocked']}"
)
print(
    f"  Watcher Zero-Leak     : activeCageA={sw['watcherActiveForCageA']} -> switchCageB={sw['watcherSwitchedCleanlyToCageB']} -> "
    f"unmountB=0({sw['watcherZeroAfterUnmountCageB']}) -> unmountA=0({sw['watcherZeroAfterUnmountCageA']}) -> dispose=0({sw['watcherZeroAfterDispose']})"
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

echo "==> [4/4] Step 3.2 verification complete."
echo "======================================================================"
echo " ALL STEP 3.2 (REAL-TIME FSEVENTS WORKSPACE FILE TREE) CHECKS PASSED"
echo "======================================================================"
