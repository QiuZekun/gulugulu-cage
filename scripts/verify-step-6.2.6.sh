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
RELEASE_WORKFLOW="${REPO_ROOT}/.github/workflows/release.yml"

echo "======================================================================"
echo " Gulugulu Cage - Milestone 6 (v1.2) Step 6.2.6 P0/P1 Hardening Verify"
echo " /dev/vdb Persistent /data + Transactional Rollback + NodePool + CI"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-6.2.6.XXXXXX)"
USERDATA_MAIN="${WORK_DIR}/userdata-main"
USERDATA_ONBOARDING="${WORK_DIR}/userdata-onboarding"
KEYCHAIN_DIR="${WORK_DIR}/kc"
ISOLATED_KEYCHAIN_MAIN="${KEYCHAIN_DIR}/step626-main.keychain-db"
ISOLATED_KEYCHAIN_OB="${KEYCHAIN_DIR}/step626-ob.keychain-db"
HANDOFF_JSON="${WORK_DIR}/pass1-handoff.json"
PASS1_REPORT="${WORK_DIR}/pass1-report.json"
PASS2_REPORT="${WORK_DIR}/pass2-report.json"
OB_REPORT="${WORK_DIR}/onboarding-report.json"
SAMPLE_REPO_DIR="${WORK_DIR}/release-workflow-sample"

export GULUGULU_KEYCHAIN_SERVICE="com.gulugulu.cage.proxy.verify626.$$"
export GULUGULU_KEYCHAIN_PASSPHRASE="gulu-verify626-kc-$$"
export GULUGULU_OFFLINE_PROBE_URL="http://whoami.cage.test/json"

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    for kc in "${ISOLATED_KEYCHAIN_MAIN}" "${ISOLATED_KEYCHAIN_OB}"; do
        if [[ -f "${kc}" ]]; then
            security delete-keychain "${kc}" >/dev/null 2>&1 || true
        fi
    done
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${USERDATA_MAIN}/engine" "${USERDATA_ONBOARDING}" "${KEYCHAIN_DIR}" "${SAMPLE_REPO_DIR}/dist/release"

echo "==> [1/6] Pre-checking JS bundles via node --check & verifying release.yml + PACKAGE_SKIP_ENGINE_REBUILD=1 (P1-08)..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"

if ! grep -Fq '(cd dist/release && shasum -a 256 -c SHA256SUMS.txt)' "${RELEASE_WORKFLOW}"; then
    echo "FAIL: ${RELEASE_WORKFLOW} missing '(cd dist/release && shasum -a 256 -c SHA256SUMS.txt)'" >&2
    exit 1
fi
if grep -Fq 'shasum -a 256 -c dist/release/SHA256SUMS.txt' "${RELEASE_WORKFLOW}"; then
    echo "FAIL: ${RELEASE_WORKFLOW} still contains broken root-cwd 'shasum -a 256 -c dist/release/SHA256SUMS.txt'" >&2
    exit 1
fi

/usr/bin/ruby -ryaml -rjson -e '
  wf = YAML.load_file(ARGV[0])
  raw = File.read(ARGV[0])
  raise "Found retired macos-14 in release.yml" if raw.include?("macos-14")
  raise "Found nested-virt colima in release.yml" if raw.downcase.include?("colima")
  jobs = wf.fetch("jobs")
  b = jobs.fetch("build-engine-arm64")
  pk = jobs.fetch("package-macos-arm64")
  raise "build-engine-arm64 must run on ubuntu-24.04-arm" unless b["runs-on"] == "ubuntu-24.04-arm"
  raise "package-macos-arm64 must run on macos-15" unless pk["runs-on"] == "macos-15"
  needs = Array(pk["needs"])
  raise "package-macos-arm64 must depend on build-engine-arm64" unless needs.include?("build-engine-arm64")
  raise "package-macos-arm64 must invoke PACKAGE_SKIP_ENGINE_REBUILD=1" unless raw.include?("PACKAGE_SKIP_ENGINE_REBUILD=1 make package-dmg")
' "${RELEASE_WORKFLOW}"

# P1-08 Local End-to-End Verification of PACKAGE_SKIP_ENGINE_REBUILD=1 (CI Prebuilt Mode without rootfs.ext4/vmlinuz/initrd.img)
PREBUILT_ONLY_ENGINE_DIR="${WORK_DIR}/ci-prebuilt-engine"
PREBUILT_PKG_BUILD_ROOT="${WORK_DIR}/ci-pkg-build"
mkdir -p "${PREBUILT_ONLY_ENGINE_DIR}" "${PREBUILT_PKG_BUILD_ROOT}"
cp -c "${ENGINE_DIR}/gulugulu-engine-arm64.tar.zst" "${PREBUILT_ONLY_ENGINE_DIR}/gulugulu-engine-arm64.tar.zst" 2>/dev/null \
    || cp "${ENGINE_DIR}/gulugulu-engine-arm64.tar.zst" "${PREBUILT_ONLY_ENGINE_DIR}/gulugulu-engine-arm64.tar.zst"
cp "${ENGINE_DIR}/manifest.json" "${PREBUILT_ONLY_ENGINE_DIR}/manifest.json"

ENGINE_DIR="${PREBUILT_ONLY_ENGINE_DIR}" \
PACKAGE_BUILD_ROOT="${PREBUILT_PKG_BUILD_ROOT}" \
PACKAGE_SKIP_REBUILD=1 \
PACKAGE_SKIP_ENGINE_REBUILD=1 \
PACKAGE_SKIP_DMG=1 \
    "${REPO_ROOT}/scripts/package-dmg.sh" >/dev/null

# Tamper 1 hex character in prebuilt manifest.archive.sha256 -> MUST fail closed!
TAMPERED_ENGINE_DIR="${WORK_DIR}/ci-prebuilt-tampered"
mkdir -p "${TAMPERED_ENGINE_DIR}"
ln "${PREBUILT_ONLY_ENGINE_DIR}/gulugulu-engine-arm64.tar.zst" "${TAMPERED_ENGINE_DIR}/gulugulu-engine-arm64.tar.zst"
python3 - "${PREBUILT_ONLY_ENGINE_DIR}/manifest.json" "${TAMPERED_ENGINE_DIR}/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], "r", encoding="utf-8"))
old = m["archive"]["sha256"]
m["archive"]["sha256"] = ("b" if old[0] == "a" else "a") + old[1:]
json.dump(m, open(sys.argv[2], "w", encoding="utf-8"), indent=2)
PY

if ENGINE_DIR="${TAMPERED_ENGINE_DIR}" \
   PACKAGE_BUILD_ROOT="${WORK_DIR}/ci-pkg-tampered" \
   PACKAGE_SKIP_REBUILD=1 \
   PACKAGE_SKIP_ENGINE_REBUILD=1 \
   PACKAGE_SKIP_DMG=1 \
   "${REPO_ROOT}/scripts/package-dmg.sh" >/dev/null 2>&1; then
    echo "FAIL: scripts/package-dmg.sh (PACKAGE_SKIP_ENGINE_REBUILD=1) accepted tampered archive SHA-256!" >&2
    exit 1
fi
rm -rf "${PREBUILT_ONLY_ENGINE_DIR}" "${PREBUILT_PKG_BUILD_ROOT}" "${TAMPERED_ENGINE_DIR}" "${WORK_DIR}/ci-pkg-tampered"

printf 'sample-dmg-payload-arm64\n' > "${SAMPLE_REPO_DIR}/dist/release/Gulugulu-Cage-1.2.0-arm64.dmg"
printf 'sample-engine-archive-zst\n' > "${SAMPLE_REPO_DIR}/dist/release/gulugulu-engine-arm64.tar.zst"
printf '{"name":"gulugulu-engine","imageVersion":"0.2.2"}\n' > "${SAMPLE_REPO_DIR}/dist/release/manifest.json"
(
    cd "${SAMPLE_REPO_DIR}/dist/release"
    /usr/bin/shasum -a 256 \
        "Gulugulu-Cage-1.2.0-arm64.dmg" \
        "gulugulu-engine-arm64.tar.zst" \
        "manifest.json" > SHA256SUMS.txt
)
(
    cd "${SAMPLE_REPO_DIR}"
    (cd dist/release && shasum -a 256 -c SHA256SUMS.txt) >/dev/null
)
echo "    PASS: JS syntax pre-check & release.yml '(cd dist/release && shasum -a 256 -c SHA256SUMS.txt)' verified (rc=0)."

SIM_ENGINE_023_DIR="${WORK_DIR}/sim-engine-023"
python3 "${REPO_ROOT}/scripts/make-test-engine-bump-fixture.py" "${ENGINE_DIR}" "${SIM_ENGINE_023_DIR}" "0.2.3"
export GULUGULU_SIM_ENGINE_023_DIR="${SIM_ENGINE_023_DIR}"

echo "==> [2/6] Seeding baseline 0.2.2 <userData>/engine via APFS CoW & running Pass 1..."
for fname in vmlinuz initrd.img rootfs.ext4; do
    cp -c "${ENGINE_DIR}/${fname}" "${USERDATA_MAIN}/engine/${fname}" 2>/dev/null \
        || cp "${ENGINE_DIR}/${fname}" "${USERDATA_MAIN}/engine/${fname}"
done
python3 - "${ENGINE_DIR}/manifest.json" "${USERDATA_MAIN}/engine/manifest.json" "${USERDATA_MAIN}/onboarding-state.json" <<'PY'
import json, sys

src_manifest, dst_manifest, state_path = sys.argv[1:4]
manifest = json.load(open(src_manifest, "r", encoding="utf-8"))
manifest["imageVersion"] = "0.2.2"
with open(dst_manifest, "w", encoding="utf-8") as wf:
    json.dump(manifest, wf, indent=2)
    wf.write("\n")

with open(state_path, "w", encoding="utf-8") as sf:
    json.dump(
        {
            "schemaVersion": 1,
            "onboardingCompleted": True,
            "completedAt": "2026-01-01T00:00:00.000Z",
            "engineSource": "userdata-engine",
            "installedImageVersion": "0.2.2",
        },
        sf,
        indent=2,
    )
    sf.write("\n")
PY

run_electron_phase() {
    local phase_label="$1"
    local report_path="$2"
    shift 2
    python3 - "${phase_label}" "${report_path}" "${ELECTRON_NATIVE_BIN}" "${DESKTOP_DIR}" "$@" <<'PY'
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys

phase_label, report_path, electron_bin, desktop_dir = sys.argv[1:5]
extra_args = sys.argv[5:]

cmd = [electron_bin, desktop_dir, *extra_args]
env = os.environ.copy()
env["GULUGULU_VERIFY_TIMEOUT_MS"] = "240000"

proc = subprocess.Popen(cmd, env=env, start_new_session=True)
try:
    rc = proc.wait(timeout=250.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    print(
        f"FAIL: Step 6.2.6 ({phase_label}) timed out after 250s (process group killed).",
        file=sys.stderr,
    )
    sys.exit(1)
finally:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

if rc != 0 or not os.path.isfile(report_path):
    print(f"FAIL: Step 6.2.6 ({phase_label}) exited with rc={rc}", file=sys.stderr)
    sys.exit(1)

rep = json.load(open(report_path, "r", encoding="utf-8"))
if not rep.get("ok"):
    print(
        f"FAIL: Step 6.2.6 ({phase_label}) report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
        file=sys.stderr,
    )
    sys.exit(1)
PY
}

run_electron_phase "pass1" "${PASS1_REPORT}" \
    --repo-root "${REPO_ROOT}" \
    --verify-step-6.2.6 \
    --verify-phase pass1 \
    --user-data-dir "${USERDATA_MAIN}" \
    --keychain-path "${ISOLATED_KEYCHAIN_MAIN}" \
    --verify-expected-layout "${HANDOFF_JSON}" \
    --verify-output "${PASS1_REPORT}"

echo "==> [3/6] Auditing post-quit VM/ephemeral-rootfs cleanup & running Pass 2 (/dev/vdb persistence)..."
sleep 0.3
python3 - "${HANDOFF_JSON}" <<'PY'
import json, os, sys

handoff = json.load(open(sys.argv[1], "r", encoding="utf-8"))
eph = handoff.get("pass1FinalEphemeralRootfsPath")
assert eph and not os.path.exists(eph), f"Expected Pass 1 ephemeral rootfs {eph!r} to be deleted after exit"
for label in ("pass1FinalDaemonPid", "pass1FinalVmServicePid"):
    pid = handoff.get(label)
    assert isinstance(pid, int) and pid > 0, f"Missing {label} in handoff: {handoff}"
    alive = False
    try:
        os.kill(pid, 0)
        alive = True
    except ProcessLookupError:
        alive = False
    except PermissionError:
        alive = True
    assert not alive, f"Expected {label}={pid} to have exited cleanly after Pass 1"
PY

run_electron_phase "pass2" "${PASS2_REPORT}" \
    --repo-root "${REPO_ROOT}" \
    --verify-step-6.2.6 \
    --verify-phase pass2 \
    --user-data-dir "${USERDATA_MAIN}" \
    --keychain-path "${ISOLATED_KEYCHAIN_MAIN}" \
    --verify-expected-layout "${HANDOFF_JSON}" \
    --verify-output "${PASS2_REPORT}"

echo "==> [4/6] Running Pass 3 (Onboarding disk-space recheck + boot-failure zero-redownload retry)..."
run_electron_phase "onboarding" "${OB_REPORT}" \
    --repo-root "${REPO_ROOT}" \
    --simulate-fresh-install \
    --verify-step-6.2.6 \
    --verify-phase onboarding \
    --user-data-dir "${USERDATA_ONBOARDING}" \
    --keychain-path "${ISOLATED_KEYCHAIN_OB}" \
    --verify-output "${OB_REPORT}"

echo "==> [5/6] Auditing full Step 6.2.6 report assertions & verifying zero orphan processes..."
sleep 0.3
if pgrep -f "${WORK_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/mihomo/daemon process detected referencing ${WORK_DIR}!" >&2
    pgrep -fl "${WORK_DIR}" >&2 || true
    exit 1
fi

python3 - "${PASS1_REPORT}" "${PASS2_REPORT}" "${OB_REPORT}" <<'PY'
import json, sys

p1 = json.load(open(sys.argv[1], "r", encoding="utf-8"))
p2 = json.load(open(sys.argv[2], "r", encoding="utf-8"))
ob = json.load(open(sys.argv[3], "r", encoding="utf-8"))

dd = p1["dataDiskInit"]
can = p1["cancelAtomicityDuringVerify"]
art = p1["artifactMismatchCachePurge"]
rb = p1["bootFailureTransactionalRollback"]
up = p1["hotUpgradeTo021"]
np = p1["nodePoolSurvivalThreeStates"]
cr = p2["crossRestartPersistence"]
sp = ob["spaceRecheckFlow"]
fb = ob["firstBootStateMachineAndRetry"]

assert dd["exists"] is True and dd["modeOctal"] == "0600", dd
assert dd["logicalSizeBytes"] == 8 * 1024 * 1024 * 1024, dd
assert dd["configuredStorageDevices"] == 2, dd
assert dd["dataDiskAttached"] is True and dd["dataDiskMounted"] is True, dd
assert dd["corruptDataDiskFailClosedVerified"] is True, dd

assert can["triggeredInVerifyingArtifacts"] is True, can
assert can["bootHookCallsForCancelled021"] == 0, can
assert can["diskVersionAfterCancel"] == "0.2.2", can
assert can["uiMatchesDisk100Pct"] is True, can

assert art["firstAttemptErrorCode"] == "ARTIFACT_SHA256_MISMATCH", art
assert art["firstAttemptUpdaterErrorCode"] == "ARTIFACT_SHA256_MISMATCH", art
assert art["firstAttemptCanResume"] is False, art
assert art["partDeletedAfterMismatch"] is True and art["partMetaDeletedAfterMismatch"] is True, art
assert art["retryHttpArchiveRequests"] >= 2, art

assert rb["prevBackupExistedDuringNewBoot"] is True, rb
assert rb["persistedStateUncommittedDuringNewBoot"] is True, rb
assert rb["rolledBackDiskVersion"] == "0.2.2", rb
assert rb["leftoverBackupOrBrokenDirs"] == [], rb
assert rb["oldEngineRebootedAndRunning"] is True, rb
assert rb["dataDiskMountedAfterRollback"] is True, rb
assert rb["cageADataSurvivedRollback"] is True and rb["cageBDataSurvivedRollback"] is True, rb

assert up["upgradedDiskVersion"] == "0.2.3", up
assert up["vmRunningAfterUpgrade"] is True and up["dataDiskMountedAfterUpgrade"] is True, up
assert up["cageADataSurvivedUpgrade"] is True and up["cageBDataSurvivedUpgrade"] is True, up

p001 = p1["p001LegacyGuestBlocked"]
p002 = p1["p002HeadZeroTailSentinelProtected"]
p1hard = p1["p101To04EngineUpgradeHardening"]
assert p001["legacy020ManifestRejectedOnResolve"] is True, p001
assert p001["legacy020OnboardingErrorCode"] == "ENGINE_PERSISTENT_DATA_DISK_UNSUPPORTED", p001
assert p001["legacyGuestEnsurePtyBlocked"] is True and p001["legacyGuestManagerPtyBlocked"] is True, p001
assert p001["legacyGuestCliContainerBlocked"] is True, p001
assert p001["legacyGuestExportBlocked"] is True and p001["legacyGuestImportBlocked"] is True, p001
assert p001["zeroEphemeralRootfsFallbackWrites"] is True, p001
assert p001["attachedTrueMountedUndefinedClassifiedUnsupported"] is True, p001
assert p001["attachedUndefinedMountedTrueClassifiedUnsupported"] is True, p001
assert p001["bothMissingClassifiedUnsupported"] is True, p001
assert p001["attachedTrueMountedFalseClassifiedMountFault"] is True, p001

assert p002["sha256Identical100Pct"] is True and p002["sha256BeforeBoot"] == p002["sha256AfterBoot"], p002
assert p002["createdNewDataDiskFlagFalse"] is True and p002["kernelCmdlineForbidFormatNew"] is True, p002
assert p002["formattedOnBootFalse"] is True and p002["mountedFalseAndCorruptReported"] is True, p002
assert p002["tailSentinelIntact"] is True and p002["cageStartRejectedFailClosed"] is True, p002
assert p002["preBoot021ManifestRejectedBeforeVmStart"] is True, p002
assert p002["preBootMissingVersionRejectedBeforeVmStart"] is True, p002
assert p002["preBootFormatCallsZeroAndSha256Unchanged"] is True, p002

assert all(p1hard.values()), p1hard

rc3 = p1["rc3FinalSealP101AndP002"]
assert all(rc3.values()), rc3

rc4 = p1["rc4CanonicalArtifactPathSeal"]
assert rc4["nonCanonicalKernelInitrdRootfsManifestsRejected"] is True, rc4
assert rc4["mixedDirTrustCachePrewarmedForRootfsNew"] is True, rc4
assert rc4["electronPreflightAndStartRejectedBeforeBoot"] is True, rc4
assert rc4["onboardingResolveAndOfflineImportRejected"] is True, rc4
assert rc4["swiftRawDisklessAndDataDiskStartRejectedBeforeBoot"] is True, rc4
assert rc4["dataDiskStartRpcCalls"] == 0, rc4
assert rc4["disklessVmBoots"] == 0, rc4
assert rc4["dataDiskAttachedVmBoots"] == 0, rc4
assert rc4["totalVmBoots"] == 0, rc4
assert rc4["userDiskSha256Before"] == rc4["userDiskSha256After"], rc4
assert rc4["userDiskSha256Unchanged100Pct"] is True, rc4
assert rc4["poisonedSchemaV1IgnoredByElectronAndSwift"] is True, rc4
assert rc4["poisonedSchemaV1TriggeredDisklessPreflightAndRejected"] is True, rc4
assert rc4["poisonedSchemaV1DataDiskStartRpcCalls"] == 0, rc4
assert rc4["poisonedSchemaV1DataDiskAttachedVmBoots"] == 0, rc4
assert rc4["poisonedSchemaV1UserDiskSha256Unchanged100Pct"] is True, rc4

assert np["afterIdleCancel"]["ok"] is True, np
assert np["afterErrorRollback"]["ok"] is True, np
assert np["afterReadyUpgrade"]["ok"] is True, np
assert np["mihomoLazyStartProbeOk"] is True, np

assert cr["oldDaemonExited"] is True and cr["oldVmServiceExited"] is True, cr
assert cr["oldEphemeralRootfsDeleted"] is True, cr
assert cr["dataDiskAttached"] is True and cr["dataDiskMounted"] is True, cr
assert cr["dataDiskFormattedOnBoot"] is False, cr
assert cr["cageASurvived100Pct"] is True and cr["cageBSurvived100Pct"] is True, cr
assert cr["zeroCrossCageContamination"] is True, cr
assert cr["sourceRootfsSha256Unchanged"] is True and cr["userEngineRootfsSha256Unchanged"] is True, cr
assert cr["secondColdBootTrustedCacheHitZeroDisklessBoots"] is True, cr

assert sp["lockedWhenLowSpace"] is True and sp["downloadButtonUnlockedWithoutRestart"] is True, sp
assert fb["sawFilesVerifiedPhase"] is True and fb["sawStartingEnginePhase"] is True, fb
assert fb["neverFalselyEnteredReadyOnBootFailure"] is True, fb
assert fb["zeroRedownloadOnInPlaceRetry"] is True and fb["finalPhaseReady"] is True, fb
assert fb["vmRunningAndDataDiskMounted"] is True, fb

print("----------------------------------------------------------------------")
print(
    f"  1. /dev/vdb Cross-VM Persistence : mounted={cr['dataDiskMounted']} (fsck_rc={cr['dataDiskFsckRc']}, mode={dd['modeOctal']}, alloc={dd['allocatedBytes'] // (1024*1024)}MB/8192MB) | "
    f"cageA={cr['cageASurvived100Pct']} | cageB={cr['cageBSurvived100Pct']} | rootfsShaUnchanged={cr['sourceRootfsSha256Unchanged']} | corruptFailClosed={dd['corruptDataDiskFailClosedVerified']}"
)
print(
    f"  2. Boot-Fail True Rollback       : backupHeldDuringBoot={rb['prevBackupExistedDuringNewBoot']} | "
    f"rolledBackTo={rb['rolledBackDiskVersion']} | oldVmRunning={rb['oldEngineRebootedAndRunning']} | leftovers={len(rb['leftoverBackupOrBrokenDirs'])} | dataPreserved={rb['cageADataSurvivedRollback'] and rb['cageBDataSurvivedRollback']}"
)
print(
    f"  3. Verify-Phase Cancel Atomicity : triggered={can['triggeredInVerifyingArtifacts']} | "
    f"bootCalls={can['bootHookCallsForCancelled021']} | diskVer={can['diskVersionAfterCancel']} | uiMatchesDisk={can['uiMatchesDisk100Pct']}"
)
print(
    f"  4. Artifact SHA-256 Cache Purge  : code={art['firstAttemptErrorCode']} (updater={art['firstAttemptUpdaterErrorCode']}) | "
    f"canResume={art['firstAttemptCanResume']} | partPurged={art['partDeletedAfterMismatch']} | httpDownloads={art['retryHttpArchiveRequests']}"
)
print(
    f"  5. NodePool & mihomo 3-State     : idle={np['afterIdleCancel']['ok']} ({np['afterIdleCancel']['poolNodeCount']} nodes) | "
    f"error={np['afterErrorRollback']['ok']} ({np['afterErrorRollback']['poolNodeCount']} nodes) | "
    f"ready={np['afterReadyUpgrade']['ok']} ({np['afterReadyUpgrade']['poolNodeCount']} nodes) | mihomoLease={np['mihomoLazyStartProbeOk']}"
)
print(
    f"  6. Onboarding Recheck & Retry    : spaceRecheckUnlocked={sp['downloadButtonUnlockedWithoutRestart']} | "
    f"phases={fb['observedPhasesOnFirstAttempt']} | archiveDownloads={fb['archiveHttpRequestsBeforeRetry']}->{fb['archiveHttpRequestsAfterRetry']} | finalReady={fb['finalPhaseReady']}"
)
print(
    "  7. release.yml & Orphan Check    : ubuntu-24.04-arm + macos-15 + PACKAGE_SKIP_ENGINE_REBUILD=1 + SHA256SUMS.txt rc=0 | orphans=0"
)
print(
    f"  8. P0-01/P0-02/P1-01..04 Hardening: p001Blocked={p001['zeroEphemeralRootfsFallbackWrites']} | "
    f"p002ShaUnchanged={p002['sha256Identical100Pct']} | p1Mutex={p1hard['p101BashBlockedDuringUpgradeMutex']} | "
    f"p1StopFaultyVm={p1hard['p102FaultyNewVmStoppedBeforeBackupRestore']} | p1StopCancel0Http={p1hard['p103StopPhaseCancelZeroHttpDownloads']} | "
    f"p1SyncAbort={p1hard['p104SyncFailureAbortedUpgradeBeforeSwap']}"
)
print(
    f"  9. RC3 Final Seal (P1-01 & P0-02) : p101UnitNull={rc3['p101OfflineMissingFilesReturnedNullNot022']} | "
    f"p101LiveNull={rc3['p101LiveVmMissingBakedVersionReturnedNullAndError']} | "
    f"p002Spoof021ZeroMounts={rc3['p002Spoofed021DataDiskAttachedBootsStrictlyZero']} | "
    f"p002SpoofSha100Pct={rc3['p002Spoofed021HeadZeroDiskSha256Unchanged100Pct']} | "
    f"p002ColdTrustHit0ExtraBoot={rc3['p002Genuine022SecondColdBootDirectTrustHitZeroExtraReboot'] and cr['secondColdBootTrustedCacheHitZeroDisklessBoots']}"
)
print(
    f" 10. RC4 Canonical Path Seal (P0-02): electronRejected={rc4['electronPreflightAndStartRejectedBeforeBoot']} | "
    f"swiftRejected={rc4['swiftRawDisklessAndDataDiskStartRejectedBeforeBoot']} | "
    f"schemaV1Invalidated={rc4['poisonedSchemaV1IgnoredByElectronAndSwift'] and rc4['poisonedSchemaV1TriggeredDisklessPreflightAndRejected']} "
    f"(v1RpcCalls={rc4['poisonedSchemaV1DataDiskStartRpcCalls']}, v1DataDiskBoots={rc4['poisonedSchemaV1DataDiskAttachedVmBoots']}) | "
    f"dataDiskStartRpcCalls={rc4['dataDiskStartRpcCalls']} | "
    f"data_disk_attached_vm_boots={rc4['dataDiskAttachedVmBoots']} | "
    f"diskSha256Unchanged={rc4['userDiskSha256Unchanged100Pct'] and rc4['poisonedSchemaV1UserDiskSha256Unchanged100Pct']} ({rc4['userDiskSha256After'][:12]}…)"
)
print("----------------------------------------------------------------------")
PY

make -C "${REPO_ROOT}" check-engine-cache
echo "==> [6/6] Step 6.2.6 verification complete."
echo "======================================================================"
echo " ALL STEP 6.2.6 (P0/P1 PERSISTENCE, ROLLBACK & NODEPOOL) PASSED"
echo "======================================================================"
