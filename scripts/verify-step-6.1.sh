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

CUSTOM_SCREENSHOT_DIR="${GULUGULU_STEP61_SCREENSHOT_DIR:-}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --screenshot-dir)
            CUSTOM_SCREENSHOT_DIR="$2"
            shift 2
            ;;
        --screenshot-dir=*)
            CUSTOM_SCREENSHOT_DIR="${1#--screenshot-dir=}"
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo "======================================================================"
echo " Gulugulu Cage - Milestone 6 (v1.2) Step 6.1 Multi-AI-CLI Verification"
echo " Offline Mock npm Registry via Cage Proxy + Isolation + 3-Provider OAuth"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-6.1.XXXXXX)"
USERDATA_DIR="${WORK_DIR}/userdata"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN="${KEYCHAIN_DIR}/step61-verify.keychain-db"
REPORT_JSON="${WORK_DIR}/step61-report.json"

if [[ -n "${CUSTOM_SCREENSHOT_DIR}" ]]; then
    SCREENSHOT_DIR="${CUSTOM_SCREENSHOT_DIR}"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
fi

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify61.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify61-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${ISOLATED_KEYCHAIN}" ]]; then
        security delete-keychain "${ISOLATED_KEYCHAIN}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_DIR}" "${KEYCHAIN_DIR}" "${SCREENSHOT_DIR}"

echo "==> [1/4] Pre-checking JS bundles via node --check (Anti-Hang Hard Rule #1)..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
echo "    PASS: Main & Preload Electron bundles passed syntax pre-check."

echo "==> [2/4] Running Electron Step 6.1 Multi-AI-CLI Full-Chain E2E Verification..."
python3 - "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "${REPO_ROOT}" "${USERDATA_DIR}" "${ISOLATED_KEYCHAIN}" "${SCREENSHOT_DIR}" "${REPORT_JSON}" <<'PY'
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
    screenshot_dir,
    report_json,
) = sys.argv[1:8]

cmd = [
    electron_bin,
    desktop_dir,
    "--repo-root",
    repo_root,
    "--verify-step-6.1",
    "--user-data-dir",
    user_data_dir,
    "--keychain-path",
    keychain_path,
    "--screenshot-dir",
    screenshot_dir,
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
    print(
        "FAIL: Step 6.1 Electron verification timed out after 190s (process group killed).",
        file=sys.stderr,
    )
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_json):
    print(f"FAIL: Step 6.1 Electron verification exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_json, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(
        f"FAIL: Step 6.1 verification report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
        file=sys.stderr,
    )
    sys.exit(1)

reg = rep["registryAndInitialProbe"]
dsk = rep["diskCacheAndStatusbarAudit"]
px = rep["offlineProxyRegistryRouting"]
inst = rep["cageAInstallLaunchAndUpgrade"]
iso = rep["crossCageIsolationRedline"]
oauth = rep["multiProviderSameCageOAuth"]
uninst = rep["uninstallAndWorkspaceSafety"]
geo = rep["dualThemeAndGeometryAudit"]

assert reg["registeredToolIds"] == ["agy", "claude", "codex"]
assert reg["agyDisplayName"] == "Antigravity"
assert reg["agyTabTitle"] == "✦ Antigravity"
assert "Antigravity" in reg["agyButtonText"]
assert reg["agyMenuItemRenderedNoGemini"] is True
assert reg["agyInitialInstalled"] is True
assert reg["agyInitialPreinstalled"] is True
assert reg["agyInitialBinaryPath"] == "/usr/local/bin/agy"
assert reg["nonPreinstalledInitiallyUninstalled"] is True
assert reg["pathPersistedInShellRc"] is True

assert dsk["rootfsTotalMB"] >= 7500, dsk
assert dsk["tmpfsTotalMB"] >= 250, dsk
assert dsk["resolvConfHasTimeout10Attempts3"] is True, dsk
assert dsk["resolvConfOnlyCageGatewayNameserver"] is True, dsk
assert dsk["brokenOptionalDepSmokeIntercepted"] is True, dsk
assert dsk["brokenOptionalDepListToolsStayedFalse"] is True, dsk
assert dsk["zeroNpmCacheResidueAfterInstall"] is True
assert dsk["zeroNpmCacheResidueAfterUpgrade"] is True
assert dsk["zeroNpmCacheResidueAfterUninstall"] is True
assert dsk["reclaimMemoryRpcOk"] is True
assert dsk["balloonPulsed"] is True, dsk
assert dsk["reclaimedVmPhysFootprintDeltaMB"] >= 300, dsk
assert dsk["reclaimedGuestRamDirtyDeltaMB"] >= 300, dsk
assert dsk["statusbarMemoryCleanNo25Gb"] is True
assert "/ 2.5 GB" not in dsk["statusbarMemoryText"]

assert px["totalRegistryHttpRequests"] >= 6
assert px["requestsViaCageAProxy"] == px["totalRegistryHttpRequests"]
assert px["requestsViaCageBProxy"] == 0
assert px["directHostBypassRequests"] == 0
assert px["cageAAtypDomainRegistryConnects"] >= 1

assert inst["claudeInstalledViaUiClick"] is True
assert inst["claudeAutoLaunchedTui"] is True
assert inst["claudeBinaryOnDiskPath"] == "/data/cages/cage-a/home/.gulugulu-cli/bin/claude"
assert inst["claudeInitialVersion"] == "1.0.24"
assert inst["claudeUpgradedVersion"] == "1.0.25"
assert inst["claudeTabTitleReusedAfterClose"] is True
assert inst["codexInstalledViaUiClick"] is True
assert inst["codexAutoLaunchedTui"] is True
assert inst["codexBinaryOnDiskPath"] == "/data/cages/cage-a/home/.gulugulu-cli/bin/codex"
assert inst["codexInstalledVersion"] == "0.1.9"
assert "1.0.24" in inst["plainBashClaudeVersionOutput"]
assert "0.1.9" in inst["plainBashCodexVersionOutput"]
assert inst["plainBashPathContainsGuluguluCli"] is True
assert inst["uiMenuBadgeAutoRefreshed"] is True

assert iso["cageBListAllNonPreinstalledFalse"] is True
assert iso["cageBWhichClaudeEmpty"] is True
assert iso["cageBWhichCodexEmpty"] is True
assert iso["cageBClaudeCredentialsInvisible"] is True
assert iso["cageBCodexCredentialsInvisible"] is True
assert iso["cageADataDirMaskedInCageB"] is True

assert oauth["allThreeClosedLoopOk"] is True
assert oauth["totalBrowserWindows"] == 1
assert oauth["cageBTabCountDelta"] == 0
assert oauth["crossCageCallbackFromCageBBlocked"] is True

assert uninst["agyUninstallRejected"] is True
assert uninst["agyStillInstalledAfterReject"] is True
assert uninst["codexUninstalledOk"] is True
assert uninst["codexBinaryRemovedFromCageA"] is True
assert uninst["workspaceProjectFilePreserved"] is True

assert geo["allSamplesZeroWrapAndZeroOcclusion"] is True

shots = rep.get("screenshots", [])
assert len(shots) >= 6, f"Expected >= 6 screenshots, got {len(shots)}"
for shot in shots:
    assert os.path.isfile(shot) and os.path.getsize(shot) > 4096, f"Invalid screenshot: {shot}"
    with open(shot, "rb") as f:
        assert f.read(8) == b"\x89PNG\r\n\x1a\n", f"Not a valid PNG: {shot}"

print("----------------------------------------------------------------------")
print(
    f"  CLI Registry & Init      : tools={reg['registeredToolIds']} | Antigravity(agy)={reg['agyInitialVersion']} "
    f"({reg['agyInitialBinaryPath']}) | pathConfigured={reg['pathPersistedInShellRc']}"
)
print(
    f"  Engine v0.2.2 & Cache    : rootfs={dsk['rootfsTotalMB']}MB (avail={dsk['rootfsAvailMB']}MB) | "
    f"/tmp={dsk['tmpfsTotalMB']}MB | resolv='options timeout:10 attempts:3' | zeroCacheResidue=True | statusbar='{dsk['statusbarMemoryText']}'"
)
print(
    f"  Smoke & Balloon Reclaim  : brokenOptionalIntercepted={dsk['brokenOptionalDepSmokeIntercepted']} "
    f"(listToolsFalse={dsk['brokenOptionalDepListToolsStayedFalse']}) | balloonPulsed={dsk['balloonPulsed']} "
    f"(target={dsk['balloonPulseTargetMB']}MB, Guest-RAM DIRTY {dsk['beforeGuestRamDirtyMB']}MB -> "
    f"{dsk['afterGuestRamDirtyMB']}MB [-{dsk['reclaimedGuestRamDirtyDeltaMB']}MB], "
    f"phys_footprint {dsk['beforeReclaimVmPhysFootprintMB']}MB -> {dsk['afterReclaimVmPhysFootprintMB']}MB)"
)
print(
    f"  100% Proxy npm Install   : registryReqs={px['requestsViaCageAProxy']}/{px['totalRegistryHttpRequests']} "
    f"via Cage A proxy | directBypass={px['directHostBypassRequests']} | ATYP=domain({px['cageAAtypDomainRegistryConnects']})"
)
print(
    f"  Cage A Install/Upgrade   : claude=v{inst['claudeInitialVersion']}->v{inst['claudeUpgradedVersion']} "
    f"(titleReuse={inst['claudeTabTitleReusedAfterClose']}) | codex=v{inst['codexInstalledVersion']} | bashPath=OK"
)
print(
    f"  Cross-Cage Redline (B)   : listAllFalse={iso['cageBListAllNonPreinstalledFalse']} | "
    f"whichEmpty={iso['cageBWhichClaudeEmpty'] and iso['cageBWhichCodexEmpty']} | credsInvisible=OK"
)
print(
    f"  3-Provider Same-Cage OAuth: claude.ai + auth.openai.com + accounts.google.com -> 127.0.0.1 OK | "
    f"windows={oauth['totalBrowserWindows']} | cageBTabDelta={oauth['cageBTabCountDelta']}"
)
print(
    f"  Uninstall & Dual-Theme   : agyUninstallRejected={uninst['agyUninstallRejected']} | "
    f"codexRemoved={uninst['codexBinaryRemovedFromCageA']} | wsPreserved={uninst['workspaceProjectFilePreserved']} | shots={len(shots)}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/4] Verifying zero orphan gulugulu-engine-host / mihomo / Electron processes..."
sleep 0.3
if pgrep -f "${USERDATA_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/mihomo/daemon process detected referencing ${USERDATA_DIR}!" >&2
    pgrep -fl "${USERDATA_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache
echo "    PASS: Zero orphan processes & zero engine image bloat confirmed."

echo "==> [4/4] Step 6.1 verification complete."
echo "======================================================================"
echo " ALL STEP 6.1 (MULTI-AI-CLI ISOLATION, PROXY INSTALL & OAUTH) PASSED"
echo "======================================================================"
