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
    echo " Gulugulu Cage - Step 1.3 Verification (LIVE PROXY MODE)"
else
    echo " Gulugulu Cage - Step 1.3 Verification (OFFLINE DUAL-MOCK MODE)"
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

echo "==> [1/4] Verifying Apple Silicon arm64 Electron binary & gulugulu-engine-host signature..."
FILE_ARCH="$(file "${ELECTRON_MACHO}")"
if ! grep -q "arm64" <<<"${FILE_ARCH}"; then
    echo "FAIL: Expected arm64 Electron binary, got: ${FILE_ARCH}" >&2
    exit 1
fi
codesign --verify --strict "${ENGINE_HOST_BIN}"
echo "    PASS: Electron arm64 Mach-O & gulugulu-engine-host codesign verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-1.3.XXXXXX)"
REPORT_JSON="${WORK_DIR}/verify-step-1.3-report.json"
cleanup() {
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

ELECTRON_ARGS=(
    "${DESKTOP_DIR}"
    --repo-root "${REPO_ROOT}"
    --verify-step-1.3
    --verify-output "${REPORT_JSON}"
)
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    ELECTRON_ARGS+=(--live)
fi

echo "==> [2/4] Running Electron + WebContentsView Gate-before-Navigate runtime self-verification..."
"${ELECTRON_BIN}" "${ELECTRON_ARGS[@]}"

if [[ ! -f "${REPORT_JSON}" ]]; then
    echo "FAIL: Electron verification did not produce report at ${REPORT_JSON}" >&2
    exit 1
fi

echo "==> [3/4] Auditing runtime telemetry report & SIGTERM daemon cleanup..."
python3 - "${REPORT_JSON}" <<'PY'
import json
import os
import sys

report_path = sys.argv[1]
with open(report_path, "r", encoding="utf-8") as f:
    r = json.load(f)

if not r.get("ok"):
    print("FAIL: Step 1.3 verification report ok=False:", file=sys.stderr)
    for err in r.get("errors", []):
        print(f"  - {err}", file=sys.stderr)
    sys.exit(1)

daemon_pid = r.get("daemonPid")
sock_path = r.get("socketPath")

# Verify managed gulugulu-engine-host exited cleanly on SIGTERM when Electron quit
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

gw_a = r["gateways"]["cage-a"]
gw_b = r["gateways"]["cage-b"]
pa = r["probes"]["cage-a"]
pb = r["probes"]["cage-b"]
si = r["storageIsolation"]
ks = r["killSwitch"]
tb = r["tabsAndBookmarks"]
sw = r["switchLatencyMs"]

print("----------------------------------------------------------------------")
print(f"  Electron Runtime      : Electron {r['electronVersion']} | Chromium {r['chromeVersion']} ({r['arch']})")
print(f"  Managed Engine Daemon : PID={daemon_pid} (SIGTERM exited cleanly) | Socket {r['socketMode']} ({sock_path})")
print(f"  Chromium Anti-Leak CLI: --lang={r['cliSwitches'].get('lang')} | --disable-quic={r['cliSwitches']['disable-quic']} | WebRTC={r['cliSwitches']['force-webrtc-ip-handling-policy']}")
print(f"                          --disable-features={r['cliSwitches']['disable-features']} | --disable-blink-features={r['cliSwitches']['disable-blink-features']}")
print(f"  Gate-before-Navigate  : Cage A={gw_a['gateBeforeNavigateSatisfied']} ({gw_a['partition']} -> {gw_a['proxyRules']})")
print(f"                          Cage B={gw_b['gateBeforeNavigateSatisfied']} ({gw_b['partition']} -> {gw_b['proxyRules']})")
print(f"  Storage Isolation     : Origin={si['sameOriginTested']} | A->B leak=(cookie:{si['cageACookieVisibleInB']}, ls:{si['cageALocalStorageVisibleInB']}) | B->A leak=(cookie:{si['cageBCookieVisibleInA']}, ls:{si['cageBLocalStorageVisibleInA']})")
print(f"  Cage A (IN) Telemetry : Exit={pa['fetchData']['ip']} ({pa['fetchData'].get('country')}) | TZ={pa['timezone']} | Lang={pa['language']} | Header Accept-Language={gw_a['observedAcceptLanguage']}")
print(f"                          Intl 8x ()/([])={pa['localeAudit']['intlConstructors']['DateTimeFormat']['emptyArrayCall']} | Number={pa['localeAudit']['formatting']['numberEmptyArray']} | Worker={pa['localeAudit']['worker']['language']}/{pa['localeAudit']['worker']['intlDateTimeFormatLocale']} | iframe={pa['localeAudit']['iframe']['language']}")
print(f"                          Geo=(perm:{pa['geolocationPermissionState']}, code:{pa['geolocationErrorCode']}) | WebRTC leaks={len(pa['webrtcLeakedCandidates'])} | webdriver={pa['webdriver']}")
print(f"  Cage B (US) Telemetry : Exit={pb['fetchData']['ip']} ({pb['fetchData'].get('country')}) | TZ={pb['timezone']} | Lang={pb['language']} | Header Accept-Language={gw_b['observedAcceptLanguage']}")
print(f"                          Intl 8x ()/([])={pb['localeAudit']['intlConstructors']['DateTimeFormat']['emptyArrayCall']} | Number={pb['localeAudit']['formatting']['numberEmptyArray']} | Worker={pb['localeAudit']['worker']['language']}/{pb['localeAudit']['worker']['intlDateTimeFormatLocale']} | iframe={pb['localeAudit']['iframe']['language']}")
print(f"                          Geo=(perm:{pb['geolocationPermissionState']}, code:{pb['geolocationErrorCode']}) | WebRTC leaks={len(pb['webrtcLeakedCandidates'])} | webdriver={pb['webdriver']}")
print(f"  Spoofed Chrome UA     : {pa['userAgent']}")
print(f"  Kill Switch Linkage   : Engage A -> A blocked={ks['cageABlockedWhenEngaged']} ({ks['cageABlockError']}) | B healthy={ks['cageBHealthyDuringCageAKillSwitch']} | Disengage A -> A recovered={ks['cageARecoveredAfterDisengage']}")
print(f"  Tabs & 4 Bookmarks    : Bookmarks={tb['bookmarkCount']} ({tb['bookmarksVerified']}) | New/Switch/Close Tab=OK | Same-Cage window.open=OK (cross-cage={tb['crossCagePopupCount']}) | Cmd+W window safe={tb['lastTabClosePreservedWindow']}")
print(f"  20x Cage Switch Speed : min={sw['min']:.3f}ms | avg={sw['avg']:.3f}ms | P50={sw['p50']:.3f}ms | P95={sw['p95']:.3f}ms | P99={sw['p99']:.3f}ms | max={sw['max']:.3f}ms (budget < 100.0ms)")
print("----------------------------------------------------------------------")
PY

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [4/4] Running Step 1.2 regression (make verify-1.2)..."
    if [[ "${LIVE_MODE}" -eq 1 ]]; then
        make -C "${REPO_ROOT}" verify-1.2 VERIFY_ARGS="--live --skip-regression"
    else
        make -C "${REPO_ROOT}" verify-1.2 VERIFY_ARGS="--skip-regression"
    fi
else
    echo "==> [4/4] Skipping Step 1.2 regression (--skip-regression)."
fi

echo "======================================================================"
echo " ALL STEP 1.3 & REGRESSION VERIFICATIONS PASSED"
echo "======================================================================"
