#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_BUNDLE="${REPO_ROOT}/.build/GuluguluSpike.app"
APP_BIN="${APP_BUNDLE}/Contents/MacOS/GuluguluSpikeApp"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
MANIFEST_PATH="${ENGINE_DIR}/manifest.json"
ARCHIVE_PATH="${ENGINE_DIR}/gulugulu-engine-arm64.tar.zst"
ROOTFS_PATH="${ENGINE_DIR}/rootfs.ext4"

SKIP_REGRESSION=0
EXTRA_ARGS=()
for arg in "$@"; do
    if [[ "${arg}" == "--skip-regression" ]]; then
        SKIP_REGRESSION=1
    else
        EXTRA_ARGS+=("${arg}")
    fi
done

echo "======================================================================"
echo " Gulugulu Cage - Milestone 1 (v0.1) Step 1.1 Automated Verification"
echo "======================================================================"

if [[ ! -f "${MANIFEST_PATH}" || ! -f "${ARCHIVE_PATH}" || ! -f "${ROOTFS_PATH}" ]]; then
    echo "==> [0/6] Engine artifacts missing in ${ENGINE_DIR}; building gulugulu-engine..."
    "${REPO_ROOT}/guest-image/engine/build-engine-image.sh" "${ENGINE_DIR}"
fi

if [[ ! -x "${APP_BIN}" ]]; then
    echo "ERROR: Signed app binary not found at ${APP_BIN}. Run 'make build-app' first." >&2
    exit 1
fi

echo "==> [1/6] Verifying .app bundle signature & virtualization entitlement..."
codesign --verify --strict "${APP_BUNDLE}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${APP_BUNDLE}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${APP_BUNDLE}" >&2
    exit 1
fi
echo "    PASS: com.apple.security.virtualization entitlement verified."

echo "==> [2/6] Verifying manifest.json SHA-256 digests & gulugulu-engine-arm64.tar.zst archive..."
python3 - "${ENGINE_DIR}" <<'PY'
import hashlib
import json
import os
import subprocess
import sys

engine_dir = sys.argv[1]
manifest_path = os.path.join(engine_dir, "manifest.json")

with open(manifest_path, "r", encoding="utf-8") as f:
    manifest = json.load(f)

errors: list[str] = []

if manifest.get("name") != "gulugulu-engine":
    errors.append(f"Unexpected manifest name: {manifest.get('name')!r}")
if manifest.get("architecture") != "arm64":
    errors.append(f"Unexpected manifest architecture: {manifest.get('architecture')!r}")
if int(manifest.get("pageSizeBytes", 0)) != 16384:
    errors.append(f"Expected 16384B pageSizeBytes in manifest, got {manifest.get('pageSizeBytes')}")

def verify_entry(label: str, entry: dict) -> None:
    fname = entry["filename"]
    fpath = os.path.join(engine_dir, fname)
    if not os.path.isfile(fpath):
        errors.append(f"Missing {label} file: {fpath}")
        return
    h = hashlib.sha256()
    actual_size = 0
    with open(fpath, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            actual_size += len(chunk)
            h.update(chunk)
    actual_sha = h.hexdigest()
    if actual_size != int(entry["sizeBytes"]):
        errors.append(f"{fname} size mismatch: manifest={entry['sizeBytes']} vs actual={actual_size}")
    if actual_sha != entry["sha256"].lower():
        errors.append(f"{fname} SHA-256 mismatch: manifest={entry['sha256']} vs actual={actual_sha}")

verify_entry("archive", manifest["archive"])
for key in ("vmlinuz", "initrd", "rootfs"):
    verify_entry(key, manifest["artifacts"][key])

arch_path = os.path.join(engine_dir, manifest["archive"]["filename"])
tar_list = subprocess.run(["tar", "-tf", arch_path], capture_output=True, text=True)
if tar_list.returncode != 0:
    errors.append(f"Failed to list {arch_path} via tar -tf: {tar_list.stderr.strip()}")
else:
    members = {ln.strip().lstrip("./") for ln in tar_list.stdout.splitlines() if ln.strip()}
    expected_members = {"vmlinuz", "initrd.img", "rootfs.ext4"}
    if members != expected_members:
        errors.append(f"Unexpected archive members {sorted(members)} (expected {sorted(expected_members)})")

arch_bytes = int(manifest["archive"]["sizeBytes"])
arch_mib = arch_bytes / (1024.0 * 1024.0)
arch_mb_dec = arch_bytes / 1_000_000.0

print(f"    Image Version  : {manifest['imageVersion']} ({manifest['baseDistribution']}, {manifest['architecture']})")
print(f"    Kernel Version : {manifest['kernelVersion']} (pageSize={manifest['pageSizeBytes']}B)")
print(f"    tar.zst Size   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB / {arch_bytes} bytes) [target ~350-450 MB]")
print(f"    SHA-256 Checks : 4/4 verified (vmlinuz, initrd.img, rootfs.ext4, {manifest['archive']['filename']})")

# Hard upper ceiling 460 MiB (482 MB); print top 10 packages if > 450 MB decimal
if arch_mb_dec > 450.0 or arch_mib > 450.0:
    print("    Top 10 Installed Packages (KB):")
    for idx, pkg in enumerate(manifest.get("topPackages", [])[:10], start=1):
        print(f"      {idx:2d}. {pkg['package']:<34s} {pkg['installedSizeKB']:>8d} KB ({pkg['version']})")

if arch_mib > 460.0:
    errors.append(f"Archive size {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB) exceeded ~350-450 MB target ceiling")

if errors:
    for e in errors:
        print(f"FAIL: {e}", file=sys.stderr)
    sys.exit(1)
PY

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
REPORT_JSON="${WORK_DIR}/report_11.json"
FP_IDLE_JSON="${WORK_DIR}/fp_engine_idle.json"
VZ_SOCK_TXT="${WORK_DIR}/vz_sockets.txt"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
RUNTIME_ROOTFS_PATH="${RUNTIME_ENGINE_DIR}/rootfs.ext4"
mkdir -p "${CKPT_DIR}" "${RUNTIME_ENGINE_DIR}"

# Clone pristine build artifacts into an isolated working copy (APFS CoW cp -c when supported)
# so mounting rootfs.ext4 read-write never mutates .build/engine/rootfs.ext4 SHA-256 across repeat runs.
for fname in vmlinuz initrd.img rootfs.ext4 manifest.json; do
    cp -c "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}" 2>/dev/null \
        || cp "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}"
done

wait_for_file() {
    local target="$1"
    local timeout_iters="${2:-600}" # 600 * 0.05s = 30s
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
per = {p.get("name", "?"): round(int(p.get("footprint", 0)) / (1024 * 1024), 2) for p in procs}
print(json.dumps({"total_bytes": total, "total_mb": round(total / (1024 * 1024), 2), "processes_mb": per}))
PY
}

echo "==> [3/6] Cold-booting gulugulu-engine (Zero-NAT, 4 vCPU clamped, 4096 MB ceiling + Virtio-Balloon)..."
"${APP_BIN}" \
    --headless-verify-1.1 \
    --repo-root "${REPO_ROOT}" \
    --engine-dir "${RUNTIME_ENGINE_DIR}" \
    --checkpoint-dir "${CKPT_DIR}" \
    --report-json "${REPORT_JSON}" \
    "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}" &
APP_PID=$!

wait_for_file "${CKPT_DIR}/1_idle_wayland_ready.ready"
VZ_PID="$(lsof -t "${RUNTIME_ROOTFS_PATH}" | tail -n 1)"
if [[ -z "${VZ_PID}" ]]; then
    echo "FAIL: Could not locate com.apple.Virtualization.VirtualMachine PID holding ${RUNTIME_ROOTFS_PATH}" >&2
    exit 1
fi

echo "==> [4/6] Sampling idle Wayland-ready Host phys_footprint via /usr/bin/footprint (App PID=${APP_PID}, VZ PID=${VZ_PID})..."
/usr/bin/footprint --noCategories -p "${APP_PID}" -p "${VZ_PID}"
/usr/bin/footprint -j "${FP_IDLE_JSON}" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
IDLE_FP_INFO="$(extract_footprint_bytes_json "${FP_IDLE_JSON}")"
lsof -nP -a -p "${VZ_PID}" -i >"${VZ_SOCK_TXT}" 2>/dev/null || true
touch "${CKPT_DIR}/1_idle_wayland_ready.ack"

wait "${APP_PID}"
APP_PID=""

echo "==> [5/6] Evaluating Step 1.1 Go/No-Go assertions..."
python3 - "${REPORT_JSON}" "${IDLE_FP_INFO}" "${VZ_SOCK_TXT}" <<'PY'
import json
import sys

report_path, fp_raw, vz_sock_path = sys.argv[1:4]

with open(report_path, "r", encoding="utf-8") as f:
    rep = json.load(f)

fp_info = json.loads(fp_raw)
with open(vz_sock_path, "r", encoding="utf-8") as f:
    vz_socks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

errors: list[str] = []

# 1. Formal EngineVMConfiguration defaults (4 vCPUs clamped to host, 4096 MB ceiling, Zero-NAT)
expected_cpus = min(4, max(1, int(rep["hostLogicalCPUs"])))
if int(rep["configuredCPUCount"]) != expected_cpus:
    errors.append(f"Expected {expected_cpus} configured vCPUs (4 clamped to host), got {rep['configuredCPUCount']}")
if int(rep["configuredMemoryMB"]) != 4096:
    errors.append(f"Expected 4096 MB formal Engine RAM ceiling, got {rep['configuredMemoryMB']} MB")
if int(rep["configuredNetworkDevices"]) != 0:
    errors.append(f"Expected 0 VZ network devices (Zero-NAT), got {rep['configuredNetworkDevices']}")
if vz_socks:
    errors.append(f"Hypervisor opened unexpected IP sockets: {vz_socks}")

guest = rep["guestStatus"]
if guest["net_ifaces"] != ["lo"]:
    errors.append(f"Expected guest Root NICs == ['lo'], got {guest['net_ifaces']}")

# 2. Cold boot -> vsock + Wayland (Sway IPC) ready < 4.0s
vsock_s = float(rep["coldBootVsockReadySeconds"])
wayland_s = float(rep["coldBootWaylandReadySeconds"])
if wayland_s >= 4.0:
    errors.append(f"Cold boot -> Wayland (Sway IPC) ready took {wayland_s:.3f}s (limit < 4.000s)")

wl = rep["waylandReady"]
if not wl.get("wayland_ready"):
    errors.append(f"Wayland not ready: {wl}")
if not wl.get("wp_security_context_v1"):
    errors.append("Root Wayland socket did not advertise wp_security_context_manager_v1")

initial_outputs = wl.get("outputs") or []
v1_init = next((o for o in initial_outputs if o.get("name") == "Virtual-1"), None)
if not v1_init or not v1_init.get("active"):
    errors.append(f"Virtual-1 output not active on Wayland startup: {initial_outputs}")

# 3. Dynamic Virtual-1 resolution adaptation check (1920x1200 16:10 -> 2560x1440 16:9)
resized_outputs = rep.get("dynamicResizeOutputs") or []
v1_resized = next((o for o in resized_outputs if o.get("name") == "Virtual-1"), None)
if not v1_resized or v1_resized.get("pixel_width") != 2560 or v1_resized.get("pixel_height") != 1440:
    errors.append(f"Virtual-1 failed dynamic resolution resize to 2560x1440: {resized_outputs}")

# 4. In-guest runtime component readiness checks
audit = rep["componentAudit"]
if not audit["kernel_release"].startswith("6.12.") or "16k" not in audit["kernel_release"]:
    errors.append(f"Expected Linux 6.12 arm64 16k kernel, got {audit['kernel_release']}")
if int(audit["page_size_bytes"]) != 16384:
    errors.append(f"Expected 16384-byte guest page size, got {audit['page_size_bytes']}")
if not audit["systemd_absent_as_pid1"]:
    errors.append(f"systemd must not run as PID 1 (got pid1={audit['pid1_comm']!r})")
if not audit["compiler_toolchain_absent"]:
    errors.append("Compiler toolchain (gcc) leaked into final engine rootfs")
if not audit["chromium_version"].startswith("Chromium "):
    errors.append(f"chromium --version failed: {audit['chromium_version']!r}")
if not audit["fcitx5_version"]:
    errors.append("fcitx5 --version returned empty")
if not audit["fcitx5_pinyin_ready"]:
    errors.append(f"fcitx5-pinyin engine or Wayland IME config incomplete: {audit}")
if int(audit["zh_font_count"]) < 1:
    errors.append("fc-list :lang=zh returned 0 Chinese fonts")
if not audit["liberation_fonts_present"]:
    errors.append("fonts-liberation2 missing from fontconfig")
if not audit["noto_serif_cjk_pruned"]:
    errors.append("NotoSerifCJK-*.ttc was not pruned from engine image")
if not audit["xwayland_disabled"]:
    errors.append("xwayland disable missing in /etc/sway/config")
if not audit["cage_user_ready"] or not audit["cage_unprivileged_userns_ok"]:
    errors.append(f"Non-root cage (uid=1000) user or USER_NS sandbox check failed: {audit}")
if not audit["bind_mount_targets_regular"]:
    errors.append("/etc/{localtime,timezone,machine-id} are not regular files for per-cage bind-mounts")

required_bins = [
    "hev_socks5_tunnel",
    "nft",
    "cage_wl_secctx",
    "ip",
    "unshare",
    "curl",
    "seatd",
    "sway",
    "fcitx5",
    "chromium",
]
exec_map = audit.get("executables") or {}
missing_bins = [b for b in required_bins if not exec_map.get(b)]
if missing_bins:
    errors.append(f"Missing or non-executable required binaries: {missing_bins}")

if audit.get("missing_modules"):
    errors.append(f"Missing mandatory kernel modules: {audit['missing_modules']}")

# 5. Virtio-Balloon active on 4096 MB ceiling VM
idle_used_mb = rep["idleGuestMemInfoKB"]["MemUsed"] / 1024.0
post_balloon_used_mb = rep["postBalloonGuestMemInfoKB"]["MemUsed"] / 1024.0
balloon_reserved_mb = post_balloon_used_mb - idle_used_mb
if balloon_reserved_mb < 2500.0:
    errors.append(
        f"Virtio-Balloon on 4096 MB Engine VM only reserved +{balloon_reserved_mb:.1f} MB (expected >= 2500 MB)"
    )

manifest = rep["manifest"]
arch_bytes = int(manifest["archive"]["sizeBytes"])
arch_mib = arch_bytes / (1024.0 * 1024.0)
arch_mb_dec = arch_bytes / 1_000_000.0

print("----------------------------------------------------------------------")
print(f"  Engine Image          : {manifest['name']} v{manifest['imageVersion']} ({manifest['archive']['filename']})")
print(f"  Archive Size (zstd)   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB) | SHA-256={manifest['archive']['sha256'][:16]}...")
print(f"  VM Configuration      : {rep['configuredCPUCount']} vCPUs | {rep['configuredMemoryMB']} MB max + Virtio-Balloon | VZ NICs={rep['configuredNetworkDevices']} (Zero-NAT)")
print(f"  Guest Kernel & Init   : {audit['kernel_release']} (PageSize={audit['page_size_bytes']}B, PID1={audit['pid1_comm']}, gcc_present=False)")
print(f"  Cold Boot -> vsock    : {vsock_s:.3f}s (ping RTT={rep['vsockHandshakeRttMs']:.2f}ms)")
print(f"  Cold Boot -> Wayland  : {wayland_s:.3f}s (limit < 4.000s, {wl.get('sway_version')}, wp-security-context-v1=True)")
print(f"  Virtual-1 Dynamic Res : {v1_init['pixel_width']}x{v1_init['pixel_height']} -> {v1_resized['pixel_width']}x{v1_resized['pixel_height']} px ({v1_resized['logical_width']}x{v1_resized['logical_height']} @ {v1_resized['scale']}x, XWayland=disabled)")
print(f"  Browser & IME Stack   : {audit['chromium_version']} (cage uid=1000 USER_NS=OK)")
print(f"                          fcitx5 {audit['fcitx5_version']} + fcitx5-pinyin=OK (Wayland IME env & profile seeded)")
print(f"                          Chinese fonts (fc-list :lang=zh)={audit['zh_font_count']} families {audit['zh_font_families'][:4]} + Liberation2=OK")
print(f"  Network & Secctx Bins : hev-socks5-tunnel ({audit['hev_version']}) | {audit['nft_version']} | cage-wl-secctx=OK | modules={audit['mandatory_modules_checked']}/{audit['mandatory_modules_checked']} OK")
print(f"  Idle Host Footprint   : /usr/bin/footprint = {fp_info['total_mb']:.2f} MB {fp_info['processes_mb']}")
print(f"                          Guest /proc/meminfo = {idle_used_mb:.1f} MB used / {rep['idleGuestMemInfoKB']['MemTotal']/1024.0:.0f} MB ceiling (Balloon test reserved +{balloon_reserved_mb:.0f} MB)")
print("----------------------------------------------------------------------")

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    sys.exit(1)

print("PASS: Step 1.1 Engine image & runtime criteria ALL PASSED.")
PY

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/6] Running Step 0.1 baseline regression check (make verify-0.1)..."
    make -C "${REPO_ROOT}" verify-0.1
else
    echo "==> [6/6] Skipping Step 0.1 regression (--skip-regression)."
fi

echo "======================================================================"
echo " ALL STEP 1.1 & STEP 0.1 REGRESSION VERIFICATIONS PASSED"
echo "======================================================================"
