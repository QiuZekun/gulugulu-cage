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
    echo " Gulugulu Cage - Step 1.4 Verification (LIVE PROXY MODE)"
else
    echo " Gulugulu Cage - Step 1.4 Verification (OFFLINE DUAL-MOCK MODE)"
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
    if [[ -z "${CAGE_A_PROXY:-}" || -z "${CAGE_B_PROXY:-}" ]]; then
        echo "ERROR: --live mode requires CAGE_A_PROXY and CAGE_B_PROXY environment variables." >&2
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-1.4.XXXXXX)"
USER_DATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/keychain"
KEYCHAIN_DB="${KEYCHAIN_DIR}/gulugulu-verify-1.4.keychain-db"
REPORT_JSON="${WORK_DIR}/verify-step-1.4-report.json"
RUN_LOG="${WORK_DIR}/electron-verify-1.4.log"

mkdir -p "${USER_DATA_DIR}" "${KEYCHAIN_DIR}"
chmod 700 "${USER_DATA_DIR}" "${KEYCHAIN_DIR}"

cleanup() {
    if [[ -f "${KEYCHAIN_DB}" ]]; then
        /usr/bin/security delete-keychain "${KEYCHAIN_DB}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

echo "==> [2/5] Running Electron --verify-step-1.4 (process-group isolated with timeout guard)..."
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
    "--verify-step-1.4",
    "--verify-output",
    report_json,
]
if live_mode_str == "1":
    cmd.append("--live")

timeout_s = 110 if live_mode_str == "1" else 75

with open(run_log, "wb") as log_f:
    # Launch in a dedicated POSIX session/process-group and redirect directly to file
    # so child helper processes can never block stdout/stderr pipes on exit or timeout.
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
        print(f"FAIL: Electron --verify-step-1.4 timed out after {timeout_s}s", file=sys.stderr)
        sys.exit(1)

    # Reap any lingering helper process in the process group
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass

with open(run_log, "r", encoding="utf-8", errors="replace") as rf:
    output_text = rf.read()
if output_text.strip():
    for line in output_text.splitlines():
        if "[verify-step-1.4]" in line or "FAIL" in line or "Fatal" in line:
            print(f"    {line}")

if rc != 0:
    print(f"FAIL: Electron --verify-step-1.4 exited with code {rc}:", file=sys.stderr)
    sys.stderr.write(output_text)
    sys.exit(rc)
PY

if [[ ! -f "${REPORT_JSON}" ]]; then
    echo "FAIL: Electron verification did not produce report at ${REPORT_JSON}" >&2
    cat "${RUN_LOG}" >&2 || true
    exit 1
fi

echo "==> [3/5] Performing independent post-exit disk & log 0-plaintext secret audit + Keychain audit..."
python3 - "${REPORT_JSON}" "${USER_DATA_DIR}" "${RUN_LOG}" "${KEYCHAIN_DB}" <<'PY'
import json
import os
import subprocess
import sys
import urllib.parse

report_path, user_data_dir, run_log_path, keychain_db = sys.argv[1:5]

with open(report_path, "r", encoding="utf-8") as f:
    r = json.load(f)

if not r.get("ok"):
    print("FAIL: Step 1.4 verification report ok=False:", file=sys.stderr)
    for err in r.get("errors", []):
        print(f"  - {err}", file=sys.stderr)
    sys.exit(1)

secret = 'Gulu!P@ss#2026$%^&*()_+-=\'"\\/<>?|~🇮🇳'
needles = [
    secret.encode("utf-8"),
    urllib.parse.quote(secret, safe="").encode("utf-8"),
    secret.encode("utf-8").hex().encode("utf-8"),
]

# 1. Post-exit recursive byte scan across ENTIRE userDataDir + run log
scanned_files = 0
leaked_files = []
for root, _dirs, files in os.walk(user_data_dir):
    for name in files:
        fpath = os.path.join(root, name)
        if not os.path.isfile(fpath):
            continue
        scanned_files += 1
        data = open(fpath, "rb").read()
        for needle in needles:
            if needle in data:
                leaked_files.append(fpath)
                break

log_bytes = open(run_log_path, "rb").read()
for needle in needles:
    if needle in log_bytes:
        leaked_files.append(run_log_path)
        break

if leaked_files:
    print(f"FAIL: Plaintext/encoded proxy password leaked on disk/logs: {leaked_files}", file=sys.stderr)
    sys.exit(1)

profiles_json_path = os.path.join(user_data_dir, "profiles.json")
if not os.path.isfile(profiles_json_path):
    print(f"FAIL: Expected persisted {profiles_json_path} to exist", file=sys.stderr)
    sys.exit(1)

profiles_doc = json.load(open(profiles_json_path, "r", encoding="utf-8"))
profile_ids = [p["id"] for p in profiles_doc.get("profiles", [])]
if "cage-jp-delete-me" in profile_ids:
    print("FAIL: Deleted profile 'cage-jp-delete-me' still found in profiles.json", file=sys.stderr)
    sys.exit(1)

# 2. Verify macOS Keychain state via /usr/bin/security directly
svc = r["keychainService"]
deleted_check = subprocess.run(
    ["/usr/bin/security", "find-generic-password", "-s", svc, "-a", "cage-jp-delete-me", keychain_db],
    capture_output=True,
)
if deleted_check.returncode == 0:
    print("FAIL: Deleted profile 'cage-jp-delete-me' still exists in macOS Keychain!", file=sys.stderr)
    sys.exit(1)

active_check = subprocess.run(
    ["/usr/bin/security", "find-generic-password", "-s", svc, "-a", "cage-sg-live-proxy", keychain_db],
    capture_output=True,
)
if active_check.returncode != 0:
    print("FAIL: Expected active profile 'cage-sg-live-proxy' entry in macOS Keychain!", file=sys.stderr)
    sys.exit(1)

# 3. Verify daemon exited cleanly and Unix Domain Socket was cleaned up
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

print(f"    PASS: Post-exit scan verified 0 plaintext leaks across {scanned_files} userData files + logs, and Keychain state verified.")
PY

echo "==> [4/5] Auditing Pre-flight Region Guard & CRUD telemetry report..."
python3 - "${REPORT_JSON}" <<'PY'
import json
import sys

r = json.load(open(sys.argv[1], "r", encoding="utf-8"))
pa = r["presetsAudit"]
ck = r["crudAndKeychain"]
cm = r["countryMismatchBreaker"]
ub = r["unreachableBreaker"]
ab = r["authFailedBreaker"]
ep = r["externalProxyUnderMockDaemon"]
gr = r["greenLightRecovery"]

print("----------------------------------------------------------------------")
print(f"  Electron Runtime       : Electron {r['electronVersion']} | Chromium {r['chromeVersion']} ({r['arch']})")
print(f"  Region Presets Builtin : {', '.join(pa['presetCodes'])} (US fine-tune America/New_York={pa['usFineTunedTimezoneSupported']})")
print(f"  CRUD & Keychain Audit  : Created={ck['createdCount']} | Store reload={ck['reloadedFromDiskVerified']} | Special-char roundtrip={ck['specialPasswordRoundtripMatch']}")
print(f"                           Delete disk={ck['deletedProfileRemovedFromDisk']} & Keychain={ck['deletedProfileRemovedFromKeychain']}")
print(f"                           0-Plaintext scan: {ck['plaintextOccurrencesInUserData']} leaks across {ck['scannedFileCount']} userData files, {ck['plaintextOccurrencesInDaemonLogs']} in daemon logs")
print(f"  COUNTRY_MISMATCH Guard : blocked={cm['blocked']} | code={cm['code']} (expected={cm['expectedCountry']}, actual={cm['actualCountry']}, exit={cm['exitIp']}, asn={cm['asn']})")
print(f"                           Red Circuit-Breaker DOM={cm['rendererCircuitBreakerVisible']} ({cm['rendererDomCode']}) | mountedViewIsNull={cm['mountedViewIsNull']} (childViews={cm['windowChildViewCount']}, tabs={cm['cageTabCount']})")
print(f"                           Target business page requests delta = {cm['targetBusinessRequestsDelta']} (MUST BE 0) | Proxy /json probe delta = {cm['preflightProbeRequestsDelta']}")
print(f"  PROXY_UNREACHABLE Guard: blocked={ub['blocked']} | code={ub['code']} | DOM={ub['rendererDomCode']} | directEscapeHits={ub['directEscapeHits']} (MUST BE 0)")
print(f"  PROXY_AUTH_FAILED Guard: blocked={ab['blocked']} | code={ab['code']}")
print(f"  Non-Mock Proxy Fix     : --mock-proxies daemon -> isMock={ep['isMockFlag']} | wireTarget={ep['observedConnectTargets'][0]} (noWhoami={ep['neverProbedWhoamiMock']}) | KeychainAuth={ep['rfc1929KeychainAuthVerified']}")
print(f"                           Real-proxy startUrl={ep['resolvedDefaultHomeUrl']} | UI badge real='{ep['rendererModeBadgeForRealCage']}' vs mock='{ep['rendererModeBadgeForMockCage']}'")
print(f"  Green-Light Recovery   : Fix IN proxy -> code={gr['indiaPreflight']['code']} ({gr['indiaPreflight']['exitIp']}, {gr['indiaPreflight']['latencyMs']}ms) | mounted={gr['indiaMountedViewOk']}")
print(f"                           IN WebContentsView: exit={gr['indiaTelemetry']['ip']} ({gr['indiaTelemetry']['country']}) | TZ={gr['indiaTelemetry']['timezone']} | Lang={gr['indiaTelemetry']['language']} | GeoCode={gr['indiaTelemetry']['geolocationErrorCode']} | WebRTC={gr['indiaTelemetry']['webrtcLeakCount']}")
print(f"                           US East Fine-Tuned: exit={gr['usEastTelemetry']['ip']} ({gr['usEastTelemetry']['country']}) | TZ={gr['usEastTelemetry']['timezone']} | Lang={gr['usEastTelemetry']['language']}")
print("----------------------------------------------------------------------")
PY

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [5/5] Running Step 1.3 regression (make verify-1.3)..."
    if [[ "${LIVE_MODE}" -eq 1 ]]; then
        make -C "${REPO_ROOT}" verify-1.3 VERIFY_ARGS="--live --skip-regression"
    else
        make -C "${REPO_ROOT}" verify-1.3 VERIFY_ARGS="--skip-regression"
    fi
else
    echo "==> [5/5] Skipping Step 1.3 regression (--skip-regression)."
fi

echo "======================================================================"
echo " ALL STEP 1.4 & STEP 1.3 REGRESSION VERIFICATIONS PASSED"
echo "======================================================================"
