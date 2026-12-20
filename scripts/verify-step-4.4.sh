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

KEEP_REPORT_DIR="${GULUGULU_STEP44_REPORT_DIR:-}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --report-dir)
            KEEP_REPORT_DIR="$2"
            shift 2
            ;;
        --report-dir=*)
            KEEP_REPORT_DIR="${1#*=}"
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo "======================================================================"
echo " Gulugulu Cage — Milestone 4 (v1.0, PRD v1.3) Step 4.4 Final Red-Blue"
echo " 4-Country Concurrent Stress (UK Host) + Standalone .dmg Smoke Suite"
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
/usr/bin/codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(/usr/bin/codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: node --check & com.apple.security.virtualization entitlement verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-4.4.XXXXXX)"
STANDALONE_DIR="$(mktemp -d /tmp/gulu-standalone-app-test.XXXXXX)"
DMG_MOUNT_DIR="${WORK_DIR}/dmg-mount"
REDBLUE_USERDATA="${WORK_DIR}/redblue-userdata"
SMOKE_USERDATA="${WORK_DIR}/standalone-userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
REDBLUE_KEYCHAIN="${KEYCHAIN_DIR}/step44-redblue.keychain-db"
SMOKE_KEYCHAIN="${KEYCHAIN_DIR}/step44-smoke.keychain-db"
REDBLUE_REPORT_JSON="${WORK_DIR}/step44-redblue-report.json"
SMOKE_REPORT_JSON="${WORK_DIR}/step44-standalone-smoke-report.json"

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify44.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify44-kc-$$"

cleanup() {
    if [[ -d "${DMG_MOUNT_DIR}" ]] && mount | grep -Fq "${DMG_MOUNT_DIR}"; then
        /usr/bin/hdiutil detach "${DMG_MOUNT_DIR}" -force >/dev/null 2>&1 || true
    fi
    if [[ -f "${REDBLUE_KEYCHAIN}" ]]; then
        security delete-keychain "${REDBLUE_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    if [[ -f "${SMOKE_KEYCHAIN}" ]]; then
        security delete-keychain "${SMOKE_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    if [[ -n "${KEEP_REPORT_DIR}" ]]; then
        mkdir -p "${KEEP_REPORT_DIR}"
        [[ -f "${REDBLUE_REPORT_JSON}" ]] && cp -f "${REDBLUE_REPORT_JSON}" "${KEEP_REPORT_DIR}/" || true
        [[ -f "${SMOKE_REPORT_JSON}" ]] && cp -f "${SMOKE_REPORT_JSON}" "${KEEP_REPORT_DIR}/" || true
    fi
    rm -rf "${STANDALONE_DIR}" "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${REDBLUE_USERDATA}" "${SMOKE_USERDATA}" "${KEYCHAIN_DIR}"

echo "==> [2/5] Running 4-Country (IN/US/JP/FR) Concurrent Red-Blue Stress Test under Non-Target Host (TZ=Europe/London LANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8)..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${REDBLUE_USERDATA}" "${REDBLUE_KEYCHAIN}" "${REDBLUE_REPORT_JSON}" <<'PY'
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
    "--verify-step-4.4",
    "--verify-phase",
    "red-blue",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-output",
    report_json,
]

env = os.environ.copy()
env["TZ"] = "Europe/London"
env["LANG"] = "en_GB.UTF-8"
env["LC_ALL"] = "en_GB.UTF-8"
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "150000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=165.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print("FAIL: Step 4.4 Red-Blue test timed out after 165s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 4.4 Red-Blue Electron exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Step 4.4 Red-Blue report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

rb = rep["redBlue"]
assert rb["hostEnv"]["verifiedNonTargetUkHost"] is True
assert rb["concurrentOnlineCages"] == 4
assert rb["activePtySessionCount"] >= 4
pw = rb["pairwiseUniqueness"]
assert all(pw.values()), f"Pairwise uniqueness failed: {pw}"
mem = rb["memoryAudit"]
assert mem["withinBudget"] is True and mem["strictMaxTotalFootprintMB"] <= 2867.2
sock = rb["socketAudit"]
assert sock["passed"] is True
assert sock["auditStatus"] == "collected_zero_leak", sock
assert sock["collectionOk"] is True and len(sock["collectionErrors"]) == 0, sock
assert sock["inspectedLiveElectronCount"] >= 2 and sock["daemonTotalIpSocketCount"] >= 1, sock
assert len(sock["hypervisorIpSockets"]) == 0
assert len(sock["electronEscapeSockets"]) == 0
assert len(sock["daemonEscapeSockets"]) == 0
assert sock["guestRootZeroNetOk"] is True

print("----------------------------------------------------------------------")
print(
    f"  Host Env (Non-Target) : TZ={rb['hostEnv']['TZ']} | LANG={rb['hostEnv']['LANG']} | "
    f"LC_ALL={rb['hostEnv']['LC_ALL']} | 0-Host-Leak={pw['zeroHostLeakAcrossAll4']}"
)
for c in rb["cages"]:
    w = c["web"]
    g = c["guest"]
    print(
        f"  [{c['expectedCountry']}] {c['cageId']:<10s} : IP={w['ip']}=={g['ip']} | DNS={w['dnsPop']}(tcpQ={g['tcpDnsQueries']}) | "
        f"TZ={w['timezoneDefault']}/{g['dateZoneAbbr']} | Locale={w['navigatorLanguage']}(8xIntl[]+Worker+Iframe=OK) | "
        f"WebRTC=0 | Geo=DENIED(1) | 5-NS={g['inFiveNamespaces']} | WS={g['visibleWorkspaces']}"
    )
print(
    f"  4x4 Pairwise Distinct : IP=4/4 | DNS=4/4 | Canvas2D=4/4 | WebGL=4/4 | WebGL2=4/4 | Audio=4/4 | machine-id=4/4"
)
print(
    f"  4-Cage Memory Redline : Total={mem['strictMaxTotalFootprintMB']:.2f} MB <= {mem['budgetLimitMB']:.1f} MB (2.8 GB) "
    f"[Electron={mem['electronFootprintMB']:.2f} MB + Daemon={mem['daemonFootprintMB']:.2f} MB + VM={mem['vmServiceFootprintMB']:.2f} MB]"
)
print(
    f"  Zero-Escape Socket    : HypervisorSockets={len(sock['hypervisorIpSockets'])} | "
    f"ElectronEscapes={len(sock['electronEscapeSockets'])} | DaemonEscapes={len(sock['daemonEscapeSockets'])} | "
    f"GuestRootZeroNet={sock['guestRootZeroNetOk']}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/5] Building Release .dmg ('make package-dmg'), mounting image & extracting standalone 'Gulugulu Cage.app' outside Git repo..."
make -C "${REPO_ROOT}" package-dmg

RELEASE_DIR="${REPO_ROOT}/dist/release"
EXPECTED_APP_VERSION="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"].strip())' "${REPO_ROOT}/desktop/package.json")"
DMG_PATH="${RELEASE_DIR}/Gulugulu-Cage-${EXPECTED_APP_VERSION}-arm64.dmg"
for required_asset in \
    "${DMG_PATH}" \
    "${RELEASE_DIR}/gulugulu-engine-arm64.tar.zst" \
    "${RELEASE_DIR}/manifest.json" \
    "${RELEASE_DIR}/SHA256SUMS.txt"; do
    if [[ ! -f "${required_asset}" ]]; then
        echo "FAIL: Missing expected release asset ${required_asset}" >&2
        exit 1
    fi
done
(cd "${RELEASE_DIR}" && /usr/bin/shasum -a 256 -c SHA256SUMS.txt >/dev/null)

mkdir -p "${DMG_MOUNT_DIR}"
/usr/bin/hdiutil attach "${DMG_PATH}" -nobrowse -readonly -mountpoint "${DMG_MOUNT_DIR}" >/dev/null

if [[ ! -d "${DMG_MOUNT_DIR}/Gulugulu Cage.app" ]]; then
    echo "FAIL: Mounted DMG missing 'Gulugulu Cage.app'" >&2
    exit 1
fi
if [[ ! -L "${DMG_MOUNT_DIR}/Applications" ]]; then
    echo "FAIL: Mounted DMG missing '/Applications' drag-install symlink" >&2
    exit 1
fi

STANDALONE_APP="${STANDALONE_DIR}/Gulugulu Cage.app"
ditto "${DMG_MOUNT_DIR}/Gulugulu Cage.app" "${STANDALONE_APP}"
/usr/bin/hdiutil detach "${DMG_MOUNT_DIR}" >/dev/null

# Verify standalone .app Info.plist, custom .icns, deep signature & embedded virtualization entitlement
python3 - "${STANDALONE_APP}" "${EXPECTED_APP_VERSION}" <<'PY'
import os
import plistlib
import sys

app_path, expected_ver = sys.argv[1:3]
plist_path = os.path.join(app_path, "Contents", "Info.plist")
with open(plist_path, "rb") as rf:
    pl = plistlib.load(rf)

assert pl.get("CFBundleDisplayName") == "Gulugulu Cage", pl.get("CFBundleDisplayName")
assert pl.get("CFBundleName") == "Gulugulu Cage", pl.get("CFBundleName")
assert pl.get("CFBundleIdentifier") == "com.gulugulu.cage", pl.get("CFBundleIdentifier")
assert pl.get("CFBundleShortVersionString") == expected_ver, pl.get("CFBundleShortVersionString")
assert pl.get("LSMinimumSystemVersion") == "14.0", pl.get("LSMinimumSystemVersion")
assert pl.get("LSArchitecturePriority") == ["arm64"], pl.get("LSArchitecturePriority")
assert pl.get("CFBundleIconFile") == "GuluguluCage", pl.get("CFBundleIconFile")

icns_path = os.path.join(app_path, "Contents", "Resources", "GuluguluCage.icns")
assert os.path.isfile(icns_path) and os.path.getsize(icns_path) > 50_000, f"Invalid .icns at {icns_path}"
PY

STANDALONE_ENGINE_HOST="${STANDALONE_APP}/Contents/Resources/bin/gulugulu-engine-host"
/usr/bin/codesign --verify --strict "${STANDALONE_ENGINE_HOST}"
STANDALONE_ENT_XML="$(/usr/bin/codesign -d --entitlements - --xml "${STANDALONE_ENGINE_HOST}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${STANDALONE_ENT_XML}"; then
    echo "FAIL: Standalone embedded gulugulu-engine-host missing com.apple.security.virtualization!" >&2
    exit 1
fi
/usr/bin/codesign --verify --deep --strict "${STANDALONE_APP}"
echo "    PASS: Standalone '${STANDALONE_APP}' extracted outside repo; Info.plist, .icns & codesign verified."

echo "==> [4/5] Running Standalone 'Gulugulu Cage.app' Smoke Test (cwd=/tmp, PATH=/usr/bin:/bin, ZERO --repo-root, local HTTP engine mirror)..."
python3 - "${STANDALONE_APP}/Contents/MacOS/Gulugulu Cage" "${RELEASE_DIR}" "${SMOKE_USERDATA}" "${SMOKE_KEYCHAIN}" "${SMOKE_REPORT_JSON}" <<'PY'
from __future__ import annotations

import http.server
import json
import os
import re
import signal
import socketserver
import subprocess
import sys
import threading

(
    standalone_exec,
    release_dir,
    user_data_dir,
    keychain_path,
    report_json,
) = sys.argv[1:6]


class RangeHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=release_dir, **kwargs)

    def log_message(self, fmt, *args):
        pass

    def send_head(self):
        path = self.translate_path(self.path)
        if not os.path.isfile(path):
            self.send_error(404, "File not found")
            return None
        ctype = self.guess_type(path)
        file_size = os.path.getsize(path)
        range_hdr = self.headers.get("Range")
        if range_hdr:
            m = re.match(r"bytes=(\d+)-(\d*)", range_hdr.strip())
            if m:
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else file_size - 1
                if start < file_size and start <= end < file_size:
                    f = open(path, "rb")
                    f.seek(start)
                    self.send_response(206)
                    self.send_header("Content-type", ctype)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
                    self.send_header("Content-Length", str(end - start + 1))
                    self.end_headers()
                    self._range_remaining = end - start + 1
                    return f
        f = open(path, "rb")
        self.send_response(200)
        self.send_header("Content-type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(file_size))
        self.end_headers()
        self._range_remaining = None
        return f

    def copyfile(self, source, outputfile):
        rem = getattr(self, "_range_remaining", None)
        if rem is None:
            super().copyfile(source, outputfile)
            return
        while rem > 0:
            chunk = source.read(min(1024 * 1024, rem))
            if not chunk:
                break
            outputfile.write(chunk)
            rem -= len(chunk)


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


httpd = ThreadedTCPServer(("127.0.0.1", 0), RangeHTTPRequestHandler)
port = httpd.server_address[1]
srv_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
srv_thread.start()

# Notice: ZERO --repo-root argument, cwd="/tmp", stripped PATH="/usr/bin:/bin"!
cmd = [
    standalone_exec,
    "--verify-step-4.4",
    "--verify-phase",
    "standalone-smoke",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--verify-output",
    report_json,
]

env = os.environ.copy()
env["PATH"] = "/usr/bin:/bin"
env["GULUGULU_ENGINE_MANIFEST_URL"] = f"http://127.0.0.1:{port}/manifest.json"
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "150000"

proc = subprocess.Popen(cmd, cwd="/tmp", env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=165.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    httpd.shutdown()
    print("FAIL: Standalone .dmg smoke test timed out after 165s (process group killed).", file=sys.stderr)
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    httpd.shutdown()
    httpd.server_close()

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Standalone Gulugulu Cage.app exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Standalone smoke report failed:\n{json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)

sm = rep["standaloneSmoke"]
assert sm["isPackaged"] is True
assert sm["hasExplicitRepoRoot"] is False
assert sm["outsideGitRepoVerified"] is True
assert sm["processPathEnv"] == "/usr/bin:/bin"
fb = sm["freshOnboardingBoot"]
assert fb["onboardingRequiredOnBoot"] and fb["onboardingActiveOnBoot"] and not fb["engineInstalledOnBoot"]
assert fb["daemonNotStartedBeforeInstall"] is True
assert fb["envCheck4of4Green"] is True and fb["hasVirtualizationEntitlement"] is True
assert fb["resolvedEngineHostBin"] == fb["expectedEmbeddedEngineHostBin"]
ed = sm["engineDeployAndBoot"]
assert ed["engineInstalledToUserData"] and ed["all4ArtifactsPresent"] and ed["stagingCleaned"]
assert ed["vmRunningWithoutRestart"] and ed["vmColdBootUnder2Seconds"]
wb = sm["workbenchClosedLoop"]
assert wb["enteredWorkbenchWithoutRestart"] and wb["webViewMountedAndLockedIndia"]
assert wb["monacoDiagnosticsPresent"] is True and wb["monacoRenderedLines"] >= 3 and wb["monacoWorkerCount"] >= 1, wb
assert wb["ptySameSessionEchoVerified"] is True and len(wb["ptyAgyVersionOutput"]) > 0 and wb["ptyTimezoneOutput"] == "IST", wb
assert len(wb["rendererConsoleErrors"]) == 0

print("----------------------------------------------------------------------")
print(
    f"  Standalone Packaged   : isPackaged={sm['isPackaged']} | hasRepoRootArg={sm['hasExplicitRepoRoot']} | "
    f"PATH={sm['processPathEnv']} | outsideRepo={sm['outsideGitRepoVerified']}"
)
print(
    f"  Onboarding 4/4 Green  : embeddedBin={fb['resolvedEngineHostBin']} | "
    f"vzEntitlement={fb['hasVirtualizationEntitlement']} | dom4Green={fb['domRendered4GreenChecks']}"
)
print(
    f"  Zero-Dep Engine Deploy: dir={ed['installedEngineDir']} | 4/4_Artifacts={ed['all4ArtifactsPresent']} | "
    f"vmColdBoot={ed['vmColdBootSeconds']}s (<2.0s) | totalDeploy+Boot={ed['deployAndBootElapsedMs']}ms"
)
print(
    f"  First Cage & Workbench: cage={wb['firstCageId']}({wb['webCountry']}/{wb['webTimezone']}) | "
    f"MonacoLines={wb['monacoRenderedLines']}(workers={wb['monacoWorkerCount']}) | "
    f"PTY_agy={wb['ptyAgyVersionOutput']}({wb['ptyTimezoneOutput']}) | consoleErrs=0"
)
print("----------------------------------------------------------------------")
PY

echo "==> [5/5] Verifying zero orphan Electron / standalone .app / daemon processes..."
for marker in "${REDBLUE_USERDATA}" "${SMOKE_USERDATA}" "${STANDALONE_DIR}"; do
    if pgrep -f "${marker}" >/dev/null 2>&1; then
        echo "FAIL: Orphan process detected referencing ${marker}!" >&2
        pgrep -fl "${marker}" >&2 || true
        exit 1
    fi
done
make -C "${REPO_ROOT}" check-engine-cache

echo "======================================================================"
echo " ALL STEP 4.4 (4-COUNTRY RED-BLUE, .DMG BUILD & STANDALONE SMOKE) PASSED"
echo "======================================================================"
