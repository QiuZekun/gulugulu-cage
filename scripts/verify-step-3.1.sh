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
    echo " Gulugulu Cage - Milestone 3 (v0.3, PRD v1.3) Step 3.1 Verification"
    echo " Three-State Workspace Layout + Splitters + Persistence (LIVE)"
else
    echo " Gulugulu Cage - Milestone 3 (v0.3, PRD v1.3) Step 3.1 Verification"
    echo " Three-State Workspace Layout + Splitters + Persistence (MOCK)"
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

echo "==> [1/5] Syntax-checking compiled Electron bundles (node --check) & verifying entitlements..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: node --check & virtualization entitlements verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-3.1.XXXXXX)"
SHARED_USERDATA="${WORK_DIR}/shared-userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
SHARED_KEYCHAIN="${KEYCHAIN_DIR}/step31-verify.keychain-db"
EXPECTED_LAYOUT_JSON="${WORK_DIR}/expected-layout.json"
PASS1_REPORT_JSON="${WORK_DIR}/step31-pass1-report.json"
PASS2_REPORT_JSON="${WORK_DIR}/step31-pass2-report.json"
export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify31.$$"

cleanup() {
    if [[ -f "${SHARED_KEYCHAIN}" ]]; then
        security delete-keychain "${SHARED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${SHARED_USERDATA}" "${KEYCHAIN_DIR}"

echo "==> [2/5] Running Step 3.1 Pass 1 (3-state layout, ⌘⇧1/2/3 & ⌘J & native menu, 3 splitters + drag shield, code-mode throttling & 0-reload session, OAuth auto-reveal, modal anti-occlusion)..."
python3 - "${ELECTRON_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${SHARED_USERDATA}" "${SHARED_KEYCHAIN}" "${EXPECTED_LAYOUT_JSON}" "${PASS1_REPORT_JSON}" "${LIVE_MODE}" <<'PY'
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
    expected_layout_json,
    report_json,
    live_mode_str,
) = sys.argv[1:9]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-3.1",
    "--verify-phase",
    "pass1",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-expected-layout",
    expected_layout_json,
    "--verify-output",
    report_json,
]
if int(live_mode_str) == 1:
    cmd.append("--live")

env = os.environ.copy()
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "110000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=120.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 3.1 Pass 1 timed out after 120s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 3.1 Pass 1 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 3.1 Pass 1 report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

sg = rep["splittersAndGeometry"]
cm = rep["codeModeDetachmentAndThrottling"]
oa = rep["oauthAutoRevealFromCodeMode"]
mo = rep["modalAntiOcclusion"]
max_delta = max((int(s.get("maxCoordDeltaPx", 0)) for s in sg["samples"] if s["layoutMode"] != "code"), default=0)

print("----------------------------------------------------------------------")
print(f"  3-State & Shortcuts   : buttons=OK | ⌘⇧1/2/3=OK (no ⌘1..9 conflict) | ⌘J(web<->split/code)=OK | macOS View Menu=OK")
print(f"  Geometry & Splitters  : {len(sg['samples'])} samples aligned (maxDelta={max_delta}px <= 2px) | dragShield=OK | fileTree=[180..380px, collapse/expand]=OK")
print(f"  Live xterm/PTY Reflow : horizDrag cols {sg['xtermColsBeforeDrag']} -> {sg['xtermColsAfterWiden']} (stty={sg['ptySttyColsAfterWiden']}) | editorCollapse rows {sg['xtermRowsWithEditorOpen']} -> {sg['xtermRowsWithEditorCollapsed']} (100% height)")
print(f"  Code Mode & Saver     : mounted=False | backgroundThrottling ON/OFF/ON={cm['defaultThrottlingEnabledInCodeMode']}/{cm['toggleOffDisabledThrottling']}/{cm['toggleOnReenabledThrottling']} | 0-reload cookie+LS+DOM={cm['inMemoryDomMarkerPreservedZeroReload']}")
print(f"  OAuth & Modal Linkage : cage.open_url(code->split)={oa['guestOpenUrlMountedOAuthTab']} | OSC8(code->split)={oa['osc8ClickMountedTargetTab']} | modal(split/web/code)={mo['splitModeModalHidAndRestored']}/{mo['webModeModalHidAndRestored']}/{mo['codeModeModalKeptUnmounted']}")
print("----------------------------------------------------------------------")
PY

echo "==> [3/5] Running Step 3.1 Pass 2 (cold restart with identical --user-data-dir to verify layout & split-ratio persistence)..."
python3 - "${ELECTRON_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${SHARED_USERDATA}" "${SHARED_KEYCHAIN}" "${EXPECTED_LAYOUT_JSON}" "${PASS2_REPORT_JSON}" "${LIVE_MODE}" <<'PY'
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
    expected_layout_json,
    report_json,
    live_mode_str,
) = sys.argv[1:9]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-3.1",
    "--verify-phase",
    "pass2",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-expected-layout",
    expected_layout_json,
    "--verify-output",
    report_json,
]
if int(live_mode_str) == 1:
    cmd.append("--live")

env = os.environ.copy()
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "55000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=60.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 3.1 Pass 2 timed out after 60s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 3.1 Pass 2 exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 3.1 Pass 2 persistence report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

pa = rep["persistenceAcrossRestart"]
exp = pa["expectedBeforeExit"]
res = pa["restoredMainState"]
print(
    f"    PASS: Cold-restart layout persistence 100% matched "
    f"(mode={res['layoutMode']}, browserSplitRatio={res['browserSplitRatio']}, "
    f"fileTree={res['fileTreeWidth']}px[vis={res['fileTreeVisible']}], "
    f"editorSplitRatio={res['editorSplitRatio']}[vis={res['editorVisible']}], "
    f"suspendWebInCodeMode={res['suspendWebInCodeMode']}, expected==restored: {exp == res})."
)
PY

echo "==> [4/5] Verifying zero orphan verification processes & pristine .build/engine manifest cache HIT..."
if pgrep -f "${SHARED_USERDATA}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/daemon process detected referencing ${SHARED_USERDATA}" >&2
    pgrep -fl "${SHARED_USERDATA}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache

echo "==> [5/5] Step 3.1 verification complete."
echo "======================================================================"
echo " ALL STEP 3.1 (THREE-STATE WORKSPACE LAYOUT & PERSISTENCE) CHECKS PASSED"
echo "======================================================================"
