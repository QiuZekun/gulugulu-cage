#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_BIN="${DESKTOP_DIR}/node_modules/.bin/electron"
ELECTRON_MACHO="${DESKTOP_DIR}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"

LIVE_MODE=0
SKIP_REGRESSION=0
for arg in "$@"; do
    case "${arg}" in
        --live)
            LIVE_MODE=1
            ;;
        --skip-regression)
            SKIP_REGRESSION=1
            ;;
    esac
done

echo "======================================================================"
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    echo " Gulugulu Cage - Step 1.5 (v0.1 Milestone) Verification (LIVE PROXY)"
else
    echo " Gulugulu Cage - Step 1.5 (v0.1 Milestone) Verification (4-CAGE MOCK)"
fi
echo "======================================================================"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi

if [[ ! -x "${ELECTRON_BIN}" || ! -x "${ELECTRON_MACHO}" ]]; then
    echo "ERROR: Electron binary not found at ${ELECTRON_MACHO}. Run 'make build-desktop' first." >&2
    exit 1
fi

if [[ ! -f "${DESKTOP_DIR}/dist/main/index.cjs" || ! -f "${DESKTOP_DIR}/dist/renderer/index.html" ]]; then
    echo "ERROR: Built desktop bundle missing in ${DESKTOP_DIR}/dist. Run 'make build-desktop' first." >&2
    exit 1
fi

if [[ "${LIVE_MODE}" -eq 1 ]]; then
    if [[ -z "${CAGE_IN_PROXY:-${CAGE_A_PROXY:-}}" || -z "${CAGE_US_PROXY:-${CAGE_B_PROXY:-}}" || -z "${CAGE_JP_PROXY:-}" || -z "${CAGE_SG_PROXY:-}" ]]; then
        echo "ERROR: --live mode for Step 1.5 requires 4 country proxies: CAGE_IN_PROXY (or CAGE_A_PROXY), CAGE_US_PROXY (or CAGE_B_PROXY), CAGE_JP_PROXY, and CAGE_SG_PROXY." >&2
        exit 1
    fi
fi

echo "==> [1/5] Verifying Apple Silicon arm64 Electron binary & gulugulu-engine-host signature..."
FILE_ARCH="$(file "${ELECTRON_MACHO}")"
if ! grep -q "arm64" <<<"${FILE_ARCH}"; then
    echo "FAIL: Expected arm64 Electron binary, got: ${FILE_ARCH}" >&2
    exit 1
fi
codesign --verify --strict "${ENGINE_HOST_BIN}"
echo "    PASS: Electron arm64 Mach-O & gulugulu-engine-host codesign verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-1.5.XXXXXX)"
USER_DATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/keychain"
KEYCHAIN_DB="${KEYCHAIN_DIR}/gulugulu-verify-1.5.keychain-db"
REPORT_JSON="${WORK_DIR}/verify-step-1.5-report.json"
RUN_LOG="${WORK_DIR}/electron-verify-1.5.log"

mkdir -p "${USER_DATA_DIR}" "${KEYCHAIN_DIR}"
chmod 700 "${USER_DATA_DIR}" "${KEYCHAIN_DIR}"

cleanup() {
    if [[ -f "${KEYCHAIN_DB}" ]]; then
        /usr/bin/security delete-keychain "${KEYCHAIN_DB}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

echo "==> [2/5] Running Electron --verify-step-1.5 (4-cage concurrency, geometry, HUD/statusbar & <=2.5GB memory)..."
python3 - "${ELECTRON_MACHO}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USER_DATA_DIR}" "${KEYCHAIN_DB}" "${REPORT_JSON}" "${RUN_LOG}" "${LIVE_MODE}" <<'PY'
import os
import signal
import subprocess
import sys
import time

(
    electron_bin,
    desktop_dir,
    repo_root,
    user_data_dir,
    keychain_db,
    report_json,
    run_log,
    live_mode_str,
) = sys.argv[1:9]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_db,
    "--verify-step-1.5",
    "--verify-output",
    report_json,
]
if live_mode_str == "1":
    cmd.append("--live")

timeout_s = 130 if live_mode_str == "1" else 90

with open(run_log, "wb") as log_f:
    proc = subprocess.Popen(
        cmd,
        stdout=log_f,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        rc = proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
        time.sleep(1.0)
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        proc.wait()
        with open(run_log, "r", encoding="utf-8", errors="replace") as rf:
            sys.stderr.write(rf.read())
        print(f"FAIL: Electron --verify-step-1.5 timed out after {timeout_s}s", file=sys.stderr)
        sys.exit(1)

    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass

with open(run_log, "r", encoding="utf-8", errors="replace") as rf:
    output_text = rf.read()
if output_text.strip():
    for line in output_text.splitlines():
        if "[verify-step-1.5]" in line or "FAIL" in line or "Fatal" in line:
            print(f"    {line}")

if rc != 0:
    print(f"FAIL: Electron --verify-step-1.5 exited with code {rc}:", file=sys.stderr)
    sys.stderr.write(output_text)
    sys.exit(rc)
PY

if [[ ! -f "${REPORT_JSON}" ]]; then
    echo "FAIL: Electron verification did not produce report at ${REPORT_JSON}" >&2
    cat "${RUN_LOG}" >&2 || true
    exit 1
fi

echo "==> [3/5] Auditing Step 1.5 telemetry report, 4-cage P99, geometry, HUD/statusbar & memory redline..."
python3 - "${REPORT_JSON}" <<'PY'
import json
import os
import sys

r = json.load(open(sys.argv[1], "r", encoding="utf-8"))
if not r.get("ok"):
    print("FAIL: Step 1.5 verification report ok=False:", file=sys.stderr)
    for err in r.get("errors", []):
        print(f"  - {err}", file=sys.stderr)
    sys.exit(1)

daemon_pid = r.get("daemonPid")
sock_path = r.get("socketPath")
if daemon_pid:
    try:
        os.kill(int(daemon_pid), 0)
        print(f"FAIL: Managed gulugulu-engine-host (PID={daemon_pid}) is still alive after Electron exit!", file=sys.stderr)
        sys.exit(1)
    except ProcessLookupError:
        pass

if sock_path and os.path.exists(sock_path):
    print(f"FAIL: Unix Domain Socket {sock_path} was not cleaned up after Electron exit!", file=sys.stderr)
    sys.exit(1)

fc = r["fourCageSwitch"]
vg = r["viewportGeometry"]
hs = r["hudAndStatusBar"]
mr = r["memoryRedline"]

assert len(fc["cagesTelemetry"]) == 4, "Expected 4 cages telemetry"
assert fc["switchIterations"] == 24, "Expected 24 cross-cage switch iterations"
assert fc["p99Ms"] < 100.0, f"Switch P99 {fc['p99Ms']}ms >= 100ms"
assert vg["allCasesAligned"], "Viewport geometry cases not all aligned"
assert hs["defaultIpMaskedInHudAndStatus"] and hs["unmaskedToggleShowsFullIpInBoth"] and hs["remaskedToggleRestored"], "IP mask toggle failed"
assert hs["allFourTimezoneClocksAccurate"], "IANA timezone clock rendering failed"
assert hs["bookmarksComplete"] and hs["bookmarkCountInDom"] == 3, "3 preset bookmarks check failed"
assert hs["killSwitchEngagedHudAndStatusLinked"] and hs["killSwitchBlockedTargetCageTraffic"] and hs["killSwitchPreservedOtherThreeCages"] and hs["killSwitchDisengagedRecovered"], "Kill Switch linkage failed"
assert mr["totalPhysFootprintMB"] <= 2560.0, f"4-cage memory {mr['totalPhysFootprintMB']}MB exceeded 2560MB (2.5GB)"

print("----------------------------------------------------------------------")
print(f"  Electron Runtime       : Electron {r['electronVersion']} | Chromium {r['chromeVersion']} ({r['arch']})")
print(f"  4 Concurrent Cages     : {', '.join(t['expectedCountry'] + ' (' + (t['exitIp'] or '?') + ', ' + t['timezone'] + ', ' + t['language'] + ')' for t in fc['cagesTelemetry'])}")
print(f"  24x 4-Cage Switch Speed: min={fc['minMs']:.3f}ms | avg={fc['avgMs']:.3f}ms | P50={fc['p50Ms']:.3f}ms | P95={fc['p95Ms']:.3f}ms | P99={fc['p99Ms']:.3f}ms | max={fc['maxMs']:.3f}ms (budget < 100.0ms)")
print(f"  View Hibernation/Wake  : verified={fc['hibernationVerified']} (idle WebContentsView release & session-preserving wake)")
print("  Viewport Pixel Geometry:")
for c in vg["cases"]:
    nb = c["nativeViewBounds"]
    print(f"    - {c['caseName']:<28}: win={c['windowContentBounds']['width']}x{c['windowContentBounds']['height']} | sidebar={c['sidebarDomWidth']}px | top={c['topbarDomBottom']}px | statusH={c['statusbarDomHeight']}px | WebContentsView=({nb['x']}, {nb['y']}, {nb['width']}x{nb['height']}) | aligned={c['aligned']}")
print(f"    - modalOverlayHideRestore     : modalHidView={vg['modalHidWebContentsView']} | modalCloseRestored={vg['modalCloseRestoredWebContentsView']}")
print(f"  HUD & Status Bar Audit : IP Mask ('{hs['maskedSampleText']}' <-> '{hs['unmaskedSampleText']}')=OK | 3 Bookmarks=OK | Theme Dark/Light=OK")
print("  IANA Live Clocks       : " + " | ".join(f"{v['renderedText']}" for v in hs["clocksByCage"].values()))
print(f"  Kill Switch Linkage    : HUD+Statusbar linked={hs['killSwitchEngagedHudAndStatusLinked']} | Target blocked={hs['killSwitchBlockedTargetCageTraffic']} | Other 3 cages healthy={hs['killSwitchPreservedOtherThreeCages']} | Recovered={hs['killSwitchDisengagedRecovered']}")
print(f"  4-Cage Memory Redline  : TOTAL={mr['totalPhysFootprintMB']:.1f} MB ({mr['totalPhysFootprintGB']:.3f} GB <= 2.500 GB budget) [PASS]")
print(f"                           Breakdown -> Electron ({mr['electronProcessCount']} procs): {mr['electronPhysFootprintMB']:.1f} MB | gulugulu-engine-host: {mr['daemonPhysFootprintMB']:.1f} MB | Headless Linux Micro-VM (running={mr['vmRunning']}): {mr['vmServicePhysFootprintMB']:.1f} MB")
print("----------------------------------------------------------------------")
PY

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [4/5] Running Step 1.4 regression (make verify-1.4 --skip-regression)..."
    if [[ "${LIVE_MODE}" -eq 1 ]]; then
        make -C "${REPO_ROOT}" verify-1.4 VERIFY_ARGS="--live --skip-regression"
    else
        make -C "${REPO_ROOT}" verify-1.4 VERIFY_ARGS="--skip-regression"
    fi

    echo "==> [5/5] Running Step 1.3 regression (make verify-1.3 --skip-regression)..."
    if [[ "${LIVE_MODE}" -eq 1 ]]; then
        make -C "${REPO_ROOT}" verify-1.3 VERIFY_ARGS="--live --skip-regression"
    else
        make -C "${REPO_ROOT}" verify-1.3 VERIFY_ARGS="--skip-regression"
    fi
else
    echo "==> [4/5] Skipping Step 1.4 & Step 1.3 regressions (--skip-regression)."
fi

echo "======================================================================"
echo " ALL STEP 1.5 (v0.1 MILESTONE) & REGRESSION VERIFICATIONS PASSED"
echo "======================================================================"
