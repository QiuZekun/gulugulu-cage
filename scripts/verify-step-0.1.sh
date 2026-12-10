#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_BUNDLE="${REPO_ROOT}/.build/GuluguluSpike.app"
APP_BIN="${APP_BUNDLE}/Contents/MacOS/GuluguluSpikeApp"
GUEST_DIR="${REPO_ROOT}/.build/guest"
ROOTFS_PATH="${GUEST_DIR}/rootfs.ext4"

if [[ ! -x "${APP_BIN}" ]]; then
    echo "ERROR: Signed app binary not found at ${APP_BIN}. Run 'make build-app' first." >&2
    exit 1
fi

for artifact in "${GUEST_DIR}/vmlinuz" "${GUEST_DIR}/initrd.img" "${ROOTFS_PATH}"; do
    if [[ ! -f "${artifact}" ]]; then
        echo "ERROR: Missing guest artifact ${artifact}. Run 'make build-guest' first." >&2
        exit 1
    fi
done

echo "======================================================================"
echo " Gulugulu Cage - Step 0.1 Automated Verification"
echo "======================================================================"

echo "==> [1/5] Verifying .app bundle signature & virtualization entitlement..."
codesign --verify --strict "${APP_BUNDLE}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${APP_BUNDLE}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${APP_BUNDLE}" >&2
    exit 1
fi
echo "    PASS: com.apple.security.virtualization entitlement verified."

WORK_DIR="$(mktemp -d)"
APP_PID=""
cleanup() {
    if [[ -n "${APP_PID}" ]] && kill -0 "${APP_PID}" 2>/dev/null; then
        kill "${APP_PID}" 2>/dev/null || true
        wait "${APP_PID}" 2>/dev/null || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

CKPT_DIR="${WORK_DIR}/checkpoints"
REPORT_JSON="${WORK_DIR}/report.json"
mkdir -p "${CKPT_DIR}"

wait_for_file() {
    local target="$1"
    local timeout_iters="${2:-300}" # 300 * 0.05s = 15s
    local i=0
    while [[ ! -f "${target}" ]]; do
        if [[ -n "${APP_PID}" ]] && ! kill -0 "${APP_PID}" 2>/dev/null; then
            echo "FAIL: GuluguluSpikeApp exited prematurely before $(basename "${target}")" >&2
            wait "${APP_PID}" || true
            exit 1
        fi
        sleep 0.05
        i=$((i + 1))
        if (( i >= timeout_iters )); then
            echo "FAIL: Timed out waiting for checkpoint $(basename "${target}")" >&2
            exit 1
        fi
    done
}

extract_footprint_bytes_json() {
    local json_path="$1"
    python3 - "${json_path}" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = json.load(f)
procs = data.get("processes", [])
total = sum(int(p.get("footprint", 0)) for p in procs)
per = {p.get("name", "?"): int(p.get("footprint", 0)) for p in procs}
print(json.dumps({"total_bytes": total, "total_mb": round(total / (1024 * 1024), 2), "processes": per}))
PY
}

extract_vmmap_guest_dirty_mb() {
    local vz_pid="$1"
    vmmap -summary "${vz_pid}" 2>/dev/null | python3 -c '
import re, sys
def to_mb(token: str) -> float:
    m = re.match(r"^([0-9.]+)([KMGTP]?)(?:B)?$", token.strip())
    if not m:
        return 0.0
    val, unit = float(m.group(1)), m.group(2)
    scale = {"": 1.0 / (1024 * 1024), "K": 1.0 / 1024.0, "M": 1.0, "G": 1024.0}.get(unit, 0.0)
    return val * scale

for line in sys.stdin:
    if line.startswith("App-Specific Tag 1"):
        cols = line[len("App-Specific Tag 1"):].split()
        # Columns: VIRTUAL RESIDENT DIRTY SWAPPED ...
        if len(cols) >= 3:
            print(f"{to_mb(cols[2]):.2f}")
            sys.exit(0)
print("0.00")
'
}

echo "==> [2/5] Cold-booting zero-NAT Linux 6.12 arm64 micro-VM..."
"${APP_BIN}" \
    --headless-verify \
    --repo-root "${REPO_ROOT}" \
    --memory-mb 512 \
    --touch-burst-mb 280 \
    --shrink-target-mb 200 \
    --checkpoint-dir "${CKPT_DIR}" \
    --report-json "${REPORT_JSON}" &
APP_PID=$!

# Checkpoint 1: Idle Ready
wait_for_file "${CKPT_DIR}/1_idle.ready"
VZ_PID="$(lsof -t "${ROOTFS_PATH}" | tail -n 1)"
if [[ -z "${VZ_PID}" ]]; then
    echo "FAIL: Could not locate com.apple.Virtualization.VirtualMachine PID holding ${ROOTFS_PATH}" >&2
    exit 1
fi

echo "==> [3/5] Sampling idle host phys_footprint via /usr/bin/footprint (App PID=${APP_PID}, VZ PID=${VZ_PID})..."
/usr/bin/footprint --noCategories -p "${APP_PID}" -p "${VZ_PID}"
/usr/bin/footprint -j "${WORK_DIR}/fp_idle.json" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
IDLE_FP_INFO="$(extract_footprint_bytes_json "${WORK_DIR}/fp_idle.json")"
IDLE_DIRTY_MB="$(extract_vmmap_guest_dirty_mb "${VZ_PID}")"
touch "${CKPT_DIR}/1_idle.ack"

# Checkpoint 2: Pre-Balloon (after temporary +280MB Guest touch & release)
wait_for_file "${CKPT_DIR}/2_pre_balloon.ready"
/usr/bin/footprint -j "${WORK_DIR}/fp_pre.json" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
PRE_FP_INFO="$(extract_footprint_bytes_json "${WORK_DIR}/fp_pre.json")"
PRE_DIRTY_MB="$(extract_vmmap_guest_dirty_mb "${VZ_PID}")"
touch "${CKPT_DIR}/2_pre_balloon.ack"

# Checkpoint 3: Post-Balloon (shrunk to 200MB target)
wait_for_file "${CKPT_DIR}/3_post_balloon.ready"
echo "==> [4/5] Sampling post-Balloon host memory via /usr/bin/footprint & vmmap..."
/usr/bin/footprint -j "${WORK_DIR}/fp_post.json" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
POST_FP_INFO="$(extract_footprint_bytes_json "${WORK_DIR}/fp_post.json")"
POST_DIRTY_MB="$(extract_vmmap_guest_dirty_mb "${VZ_PID}")"
touch "${CKPT_DIR}/3_post_balloon.ack"

wait "${APP_PID}"
APP_PID=""

echo "==> [5/5] Evaluating Step 0.1 Go/No-Go assertions..."
python3 - "${REPORT_JSON}" "${IDLE_FP_INFO}" "${PRE_FP_INFO}" "${POST_FP_INFO}" "${IDLE_DIRTY_MB}" "${PRE_DIRTY_MB}" "${POST_DIRTY_MB}" <<'PY'
import json
import sys

report_path = sys.argv[1]
idle_fp = json.loads(sys.argv[2])
pre_fp = json.loads(sys.argv[3])
post_fp = json.loads(sys.argv[4])
idle_dirty_mb = float(sys.argv[5])
pre_dirty_mb = float(sys.argv[6])
post_dirty_mb = float(sys.argv[7])

with open(report_path, "r", encoding="utf-8") as f:
    rep = json.load(f)

errors: list[str] = []

# 1. Zero-NAT & Linux 6.12 arm64 posture
if rep["configuredNetworkDevices"] != 0:
    errors.append(f"Expected 0 configured VZ network devices, got {rep['configuredNetworkDevices']}")
if not rep["guestKernel"].startswith("6.12."):
    errors.append(f"Expected Linux 6.12.x kernel, got {rep['guestKernel']}")
if rep["guestArch"] != "aarch64":
    errors.append(f"Expected aarch64 guest, got {rep['guestArch']}")
if rep["guestNetInterfaces"] != ["lo"]:
    errors.append(f"Expected guest NICs == ['lo'] (Zero-NAT), got {rep['guestNetInterfaces']}")
if rep["guestVsockNsMode"] not in ("local", "unavailable"):
    errors.append(f"Expected net.vsock.ns_mode == 'local' (or 'unavailable' on <6.13), got {rep['guestVsockNsMode']}")

required_mods = {"virtio_balloon", "vmw_vsock_virtio_transport", "virtio_gpu", "tun"}
missing_mods = required_mods - set(rep["guestLoadedModules"])
if missing_mods:
    errors.append(f"Missing required kernel modules: {sorted(missing_mods)}")

if rep["guestUserProcs"] > 3:
    errors.append(f"Expected <= 3 idle guest userland processes, got {rep['guestUserProcs']}")

# 2. Cold boot to vsock:5000 ready < 3.0s
boot_s = float(rep["coldBootReadySeconds"])
if boot_s >= 3.0:
    errors.append(f"Cold boot ready time {boot_s:.3f}s exceeded 3.0s threshold")

# 3. Idle host phys_footprint in [180.0, 250.0] MB (/usr/bin/footprint external truth)
idle_total_mb = float(idle_fp["total_mb"])
idle_vz_mb = float(idle_fp["processes"].get("com.apple.Virtualization.VirtualMachine", 0)) / (1024 * 1024)
probe_idle_mb = (
    int(rep["idleHostMemory"]["appPhysFootprintBytes"])
    + int(rep["idleHostMemory"]["vmServicePhysFootprintBytes"])
) / (1024 * 1024)

if not (180.0 <= idle_total_mb <= 250.0):
    errors.append(
        f"/usr/bin/footprint idle total phys_footprint {idle_total_mb:.2f} MB outside [180, 250] MB target"
    )

# 4. Balloon real-time reclamation verification
# Note: On macOS XNU, Virtualization.framework unbacks Virtio-Balloon pages via madvise(MADV_FREE)
# on the Guest RAM region ("App-Specific Tag 1"). XNU clears hardware page-dirty state immediately
# (visible via /usr/bin/vmmap DIRTY column), while task ledger phys_footprint is debited lazily on pageout.
pre_total_mb = float(pre_fp["total_mb"])
post_total_mb = float(post_fp["total_mb"])
dirty_reclaimed_mb = pre_dirty_mb - post_dirty_mb

pre_guest_used_mb = rep["preBalloonGuestMemInfoKB"]["MemUsed"] / 1024.0
post_guest_used_mb = rep["postBalloonGuestMemInfoKB"]["MemUsed"] / 1024.0
balloon_inflated_mb = post_guest_used_mb - pre_guest_used_mb

if balloon_inflated_mb < 200.0:
    errors.append(
        f"Guest virtio_balloon only reserved {balloon_inflated_mb:.1f} MB (expected >= 200 MB)"
    )
if dirty_reclaimed_mb < 180.0:
    errors.append(
        f"Host Guest-RAM dirty pages only dropped by {dirty_reclaimed_mb:.2f} MB ({pre_dirty_mb:.2f} -> {post_dirty_mb:.2f} MB; expected >= 180 MB)"
    )
if post_dirty_mb > 220.0:
    errors.append(
        f"Post-Balloon Host Guest-RAM dirty pages {post_dirty_mb:.2f} MB did not fall back below 220 MB"
    )

vsock_ns_label = (
    rep["guestVsockNsMode"]
    if rep["guestVsockNsMode"] == "local"
    else "n/a (kernel <6.13; enforce root-only AF_VSOCK via seccomp/netns)"
)

print("----------------------------------------------------------------------")
print(f"  Guest Kernel          : {rep['guestKernel']} ({rep['guestArch']})")
print(f"  Zero-NAT Posture      : VZ NICs={rep['configuredNetworkDevices']}, Guest NICs={rep['guestNetInterfaces']}, vsock.ns_mode={vsock_ns_label}")
print(f"  Loaded Kernel Modules : {', '.join(rep['guestLoadedModules'])}")
print(f"  Idle Userland Procs   : {rep['guestUserProcs']} (limit <= 3)")
print(f"  Cold Boot -> vsock    : {boot_s:.3f}s (limit < 3.000s, ping RTT={rep['vsockHandshakeRttMs']:.2f}ms)")
print(f"  Idle /usr/bin/footprint: {idle_total_mb:.2f} MB total (VZ={idle_vz_mb:.2f} MB, Mach probe={probe_idle_mb:.2f} MB) [target 180-250 MB]")
print(f"  Idle Guest /proc/mem  : {rep['idleGuestMemInfoKB']['MemUsed']/1024.0:.2f} MB used / {rep['idleGuestMemInfoKB']['MemTotal']/1024.0:.2f} MB total (Host DIRTY={idle_dirty_mb:.2f} MB)")
print(f"  Balloon Shrink (200MB): Guest virtio_balloon inflated +{balloon_inflated_mb:.1f} MB")
print(f"                          Host Guest-RAM DIRTY (/usr/bin/vmmap): {pre_dirty_mb:.2f} MB -> {post_dirty_mb:.2f} MB (-{dirty_reclaimed_mb:.2f} MB reclaimed)")
print(f"                          Host ledger (/usr/bin/footprint)     : {pre_total_mb:.2f} MB -> {post_total_mb:.2f} MB (XNU lazy MADV_FREE ledger)")
print("----------------------------------------------------------------------")

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    sys.exit(1)

print("PASS: Step 0.1 Go/No-Go criteria ALL PASSED.")
PY
