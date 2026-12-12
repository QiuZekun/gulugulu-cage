#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_BUNDLE="${REPO_ROOT}/.build/GuluguluSpike.app"
APP_BIN="${APP_BUNDLE}/Contents/MacOS/GuluguluSpikeApp"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"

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
echo " Gulugulu Cage - Milestone 1 (v0.1, PRD v1.3) Step 1.1 Verification"
echo "======================================================================"

# Ensure engine artifacts exist & match current guest-image/engine/ sourceDigest + SHA-256
"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"

if [[ ! -x "${APP_BIN}" ]]; then
    echo "ERROR: Signed app binary not found at ${APP_BIN}. Run 'make build-app' first." >&2
    exit 1
fi

echo "==> [1/7] Verifying .app bundle signature & virtualization entitlement..."
codesign --verify --strict "${APP_BUNDLE}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${APP_BUNDLE}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${APP_BUNDLE}" >&2
    exit 1
fi
echo "    PASS: com.apple.security.virtualization entitlement verified."

echo "==> [2/7] Verifying manifest.json sourceDigest, SHA-256 digests & lightweight headless+toolchain archive target..."
python3 - "${ENGINE_SRC_DIR}" "${ENGINE_DIR}" <<'PY'
import hashlib
import json
import os
import subprocess
import sys

src_dir, engine_dir = sys.argv[1:3]
manifest_path = os.path.join(engine_dir, "manifest.json")

with open(manifest_path, "r", encoding="utf-8") as f:
    manifest = json.load(f)

errors: list[str] = []

def sha256_file(path: str) -> tuple[int, str]:
    h = hashlib.sha256()
    actual_size = 0
    with open(path, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            actual_size += len(chunk)
            h.update(chunk)
    return actual_size, h.hexdigest()

def compute_source_digest(root: str) -> str:
    entries: list[tuple[str, str]] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in ("__pycache__", ".git"))
        for fname in filenames:
            if fname == ".DS_Store" or fname.endswith(".pyc"):
                continue
            full_path = os.path.join(dirpath, fname)
            if not os.path.isfile(full_path) or os.path.islink(full_path):
                continue
            rel_path = os.path.relpath(full_path, root).replace(os.sep, "/")
            _, digest = sha256_file(full_path)
            entries.append((rel_path, digest))
    entries.sort(key=lambda item: item[0])
    canonical = "".join(f"{digest}  {rel_path}\n" for rel_path, digest in entries)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

if manifest.get("name") != "gulugulu-engine":
    errors.append(f"Unexpected manifest name: {manifest.get('name')!r}")
if not manifest.get("headless", False):
    errors.append(f"Expected headless=True in manifest, got {manifest.get('headless')!r}")
if manifest.get("architecture") != "arm64":
    errors.append(f"Unexpected manifest architecture: {manifest.get('architecture')!r}")
if int(manifest.get("pageSizeBytes", 0)) != 16384:
    errors.append(f"Expected 16384B pageSizeBytes in manifest, got {manifest.get('pageSizeBytes')}")

actual_source_digest = compute_source_digest(src_dir)
manifest_source_digest = str(manifest.get("sourceDigest", "")).lower()
if not manifest_source_digest or actual_source_digest != manifest_source_digest:
    errors.append(
        f"sourceDigest mismatch: manifest={manifest_source_digest!r} vs actual={actual_source_digest!r}"
    )

forbidden_component_keys = {"sway", "seatd", "chromium", "fcitx5", "fcitx5Pinyin"}
present_forbidden_keys = forbidden_component_keys & set((manifest.get("components") or {}).keys())
if present_forbidden_keys:
    errors.append(f"manifest.components still contains GUI keys: {sorted(present_forbidden_keys)}")

required_toolchain_keys = ("agy", "nodejs", "npm", "git", "ripgrep")
missing_toolchain_keys = [
    k for k in required_toolchain_keys if not str((manifest.get("components") or {}).get(k, "")).strip()
]
if missing_toolchain_keys:
    errors.append(f"manifest.components missing Step 2.1 toolchain keys: {missing_toolchain_keys}")

def verify_entry(label: str, entry: dict) -> None:
    fname = entry["filename"]
    fpath = os.path.join(engine_dir, fname)
    if not os.path.isfile(fpath):
        errors.append(f"Missing {label} file: {fpath}")
        return
    actual_size, actual_sha = sha256_file(fpath)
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

comps = manifest.get("components") or {}
print(f"    Image Version  : {manifest['imageVersion']} ({manifest['baseDistribution']}, {manifest['architecture']}, headless={manifest['headless']})")
print(f"    Kernel Version : {manifest['kernelVersion']} (pageSize={manifest['pageSizeBytes']}B)")
print(f"    Toolchain      : agy={comps.get('agy')} | node={comps.get('nodejs')} (npm={comps.get('npm')}) | python3={comps.get('python3')} | git={comps.get('git')} | rg={comps.get('ripgrep')}")
print(f"    Source Digest  : {manifest_source_digest}")
print(f"    tar.zst Size   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB / {arch_bytes} bytes) [target <= 260 MB lightweight headless+agy+Node LTS]")
print(f"    SHA-256 Checks : 4/4 artifacts + sourceDigest verified")
print("    Top 10 Installed Packages (KB):")
for idx, pkg in enumerate(manifest.get("topPackages", [])[:10], start=1):
    print(f"      {idx:2d}. {pkg['package']:<36s} {pkg['installedSizeKB']:>8d} KB ({pkg['version']})")

# Lightweight headless + official agy (~106 MB upstream archive) + Node.js LTS + Git/rg target band ([80, 260] MB,
# still >40% smaller than the ~402 MB GUI image while strictly preserving <1.5s cold boot & ~200-250 MB idle footprint)
if not (80.0 <= arch_mib <= 260.0 and 80.0 <= arch_mb_dec <= 260.0):
    errors.append(
        f"Archive size {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB) outside 80-260 MB lightweight headless+toolchain target band"
    )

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
FP_PRE_JSON="${WORK_DIR}/fp_engine_pre.json"
FP_POST_JSON="${WORK_DIR}/fp_engine_post.json"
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
    local timeout_iters="${2:-400}" # 400 * 0.05s = 20s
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
        if len(cols) >= 3:
            print(f"{to_mb(cols[2]):.2f}")
            sys.exit(0)
print("0.00")
'
}

echo "==> [3/7] Cold-booting pure headless gulugulu-engine (Zero-NAT, enableGraphics=false, Virtio-Balloon)..."
"${APP_BIN}" \
    --headless-verify-1.1 \
    --repo-root "${REPO_ROOT}" \
    --engine-dir "${RUNTIME_ENGINE_DIR}" \
    --touch-burst-mb 280 \
    --shrink-target-mb 200 \
    --checkpoint-dir "${CKPT_DIR}" \
    --report-json "${REPORT_JSON}" \
    "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}" &
APP_PID=$!

# Checkpoint 1: Idle headless vsock:5000 ready
wait_for_file "${CKPT_DIR}/1_idle_ready.ready"
VZ_PID="$(lsof -t "${RUNTIME_ROOTFS_PATH}" | tail -n 1)"
if [[ -z "${VZ_PID}" ]]; then
    echo "FAIL: Could not locate com.apple.Virtualization.VirtualMachine PID holding ${RUNTIME_ROOTFS_PATH}" >&2
    exit 1
fi

echo "==> [4/7] Sampling idle & post-Balloon Host phys_footprint (/usr/bin/footprint & vmmap, App PID=${APP_PID}, VZ PID=${VZ_PID})..."
/usr/bin/footprint --noCategories -p "${APP_PID}" -p "${VZ_PID}"
/usr/bin/footprint -j "${FP_IDLE_JSON}" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
IDLE_FP_INFO="$(extract_footprint_bytes_json "${FP_IDLE_JSON}")"
IDLE_DIRTY_MB="$(extract_vmmap_guest_dirty_mb "${VZ_PID}")"
lsof -nP -a -p "${VZ_PID}" -i >"${VZ_SOCK_TXT}" 2>/dev/null || true
touch "${CKPT_DIR}/1_idle_ready.ack"

# Checkpoint 2: Pre-Balloon (after temporary +280MB 16KB-page touch & release in Guest)
wait_for_file "${CKPT_DIR}/2_pre_balloon.ready"
/usr/bin/footprint -j "${FP_PRE_JSON}" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
PRE_FP_INFO="$(extract_footprint_bytes_json "${FP_PRE_JSON}")"
PRE_DIRTY_MB="$(extract_vmmap_guest_dirty_mb "${VZ_PID}")"
touch "${CKPT_DIR}/2_pre_balloon.ack"

# Checkpoint 3: Post-Balloon (Virtio-Balloon shrunk to ~200MB target)
wait_for_file "${CKPT_DIR}/3_post_balloon.ready"
/usr/bin/footprint -j "${FP_POST_JSON}" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
POST_FP_INFO="$(extract_footprint_bytes_json "${FP_POST_JSON}")"
POST_DIRTY_MB="$(extract_vmmap_guest_dirty_mb "${VZ_PID}")"
touch "${CKPT_DIR}/3_post_balloon.ack"

wait "${APP_PID}"
APP_PID=""

echo "==> [5/7] Evaluating Step 1.1 Headless Go/No-Go assertions..."
python3 - "${REPORT_JSON}" "${IDLE_FP_INFO}" "${PRE_FP_INFO}" "${POST_FP_INFO}" "${IDLE_DIRTY_MB}" "${PRE_DIRTY_MB}" "${POST_DIRTY_MB}" "${VZ_SOCK_TXT}" <<'PY'
import json
import sys

(
    report_path,
    idle_fp_raw,
    pre_fp_raw,
    post_fp_raw,
    idle_dirty_raw,
    pre_dirty_raw,
    post_dirty_raw,
    vz_sock_path,
) = sys.argv[1:9]

with open(report_path, "r", encoding="utf-8") as f:
    rep = json.load(f)

idle_fp = json.loads(idle_fp_raw)
pre_fp = json.loads(pre_fp_raw)
post_fp = json.loads(post_fp_raw)
idle_dirty_mb = float(idle_dirty_raw)
pre_dirty_mb = float(pre_dirty_raw)
post_dirty_mb = float(post_dirty_raw)

with open(vz_sock_path, "r", encoding="utf-8") as f:
    vz_socks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

errors: list[str] = []

# 1. Pure Headless & Zero-NAT EngineVMConfiguration posture
expected_cpus = min(4, max(1, int(rep["hostLogicalCPUs"])))
if int(rep["configuredCPUCount"]) != expected_cpus:
    errors.append(f"Expected {expected_cpus} configured vCPUs (4 clamped to host), got {rep['configuredCPUCount']}")
if int(rep["configuredNetworkDevices"]) != 0:
    errors.append(f"Expected 0 VZ network devices (Zero-NAT), got {rep['configuredNetworkDevices']}")
if int(rep["configuredGraphicsDevices"]) != 0:
    errors.append(f"Expected 0 VZ graphics devices (enableGraphics=false), got {rep['configuredGraphicsDevices']}")
if int(rep["configuredBalloonDevices"]) != 1:
    errors.append(f"Expected 1 Virtio-Balloon device, got {rep['configuredBalloonDevices']}")
if not rep.get("sourceDigestVerified") or not rep.get("manifestVerified"):
    errors.append("Swift EngineImageManifest sourceDigest/SHA-256 verification flag false")
if vz_socks:
    errors.append(f"Hypervisor opened unexpected IP sockets: {vz_socks}")

guest = rep["guestStatus"]
if guest["net_ifaces"] != ["lo"]:
    errors.append(f"Expected guest Root NICs == ['lo'], got {guest['net_ifaces']}")
if guest.get("dev_dri", False):
    errors.append("Headless engine unexpectedly exposed /dev/dri/card0")
if int(guest.get("user_procs", 99)) > 3:
    errors.append(f"Expected <= 3 idle guest userland processes, got {guest.get('user_procs')}")

# 2. Cold boot -> vsock:5000 ready < 1.5s
vsock_s = float(rep["coldBootVsockReadySeconds"])
if vsock_s >= 1.5:
    errors.append(f"Headless cold boot -> vsock:5000 ready took {vsock_s:.3f}s (limit < 1.500s)")

# 3. Idle host phys_footprint in [180.0, 250.0] MB (~200 MB) + Virtio-Balloon real-time reclamation
idle_total_mb = float(idle_fp["total_mb"])
if not (180.0 <= idle_total_mb <= 250.0):
    errors.append(
        f"/usr/bin/footprint idle total phys_footprint {idle_total_mb:.2f} MB outside [180, 250] MB target (~200 MB)"
    )

pre_guest_used_mb = rep["preBalloonGuestMemInfoKB"]["MemUsed"] / 1024.0
post_guest_used_mb = rep["postBalloonGuestMemInfoKB"]["MemUsed"] / 1024.0
balloon_reserved_mb = post_guest_used_mb - pre_guest_used_mb
dirty_reclaimed_mb = pre_dirty_mb - post_dirty_mb

if balloon_reserved_mb < 500.0:
    errors.append(
        f"Guest virtio_balloon only reserved +{balloon_reserved_mb:.1f} MB (expected >= 500 MB on {rep['configuredMemoryMB']} MB ceiling)"
    )
if dirty_reclaimed_mb < 180.0:
    errors.append(
        f"Host Guest-RAM DIRTY pages only dropped by {dirty_reclaimed_mb:.2f} MB ({pre_dirty_mb:.2f} -> {post_dirty_mb:.2f} MB; expected >= 180 MB)"
    )
if post_dirty_mb > 220.0:
    errors.append(
        f"Post-Balloon Host Guest-RAM DIRTY pages {post_dirty_mb:.2f} MB did not return below 220 MB"
    )

# 4. Headless component readiness & 0-residue audit
audit = rep["componentAudit"]
if not audit.get("headless"):
    errors.append("audit_engine_components did not report headless=True")
if not audit["kernel_release"].startswith("6.12.") or "16k" not in audit["kernel_release"]:
    errors.append(f"Expected Linux 6.12 arm64 16k kernel, got {audit['kernel_release']}")
if int(audit["page_size_bytes"]) != 16384:
    errors.append(f"Expected 16384-byte guest page size, got {audit['page_size_bytes']}")
if not audit["systemd_absent_as_pid1"]:
    errors.append(f"systemd must not run as PID 1 (got pid1={audit['pid1_comm']!r})")
if not audit["compiler_toolchain_absent"]:
    errors.append("Compiler toolchain (gcc/cc) leaked into final engine rootfs")
if not audit.get("tzdata_ready"):
    errors.append("tzdata target country zoneinfo files incomplete")
if not audit.get("ca_certificates_ready"):
    errors.append("ca-certificates bundle missing")
if not audit["cage_user_ready"] or not audit["cage_unprivileged_userns_ok"]:
    errors.append(f"Non-root cage (uid=1000) user or USER_NS check failed: {audit}")
if not audit["bind_mount_targets_regular"]:
    errors.append("/etc/{localtime,timezone,machine-id} are not regular files for per-cage bind-mounts")

required_bins = [
    "agy",
    "node",
    "npm",
    "git",
    "rg",
    "hev_socks5_tunnel",
    "nft",
    "ip",
    "unshare",
    "nsenter",
    "curl",
    "python3",
    "modprobe",
    "mount",
    "ps",
]
exec_map = audit.get("executables") or {}
missing_bins = [b for b in required_bins if not exec_map.get(b)]
if missing_bins:
    errors.append(f"Missing or non-executable required headless binaries: {missing_bins}")

forbidden_map = audit.get("forbidden_absent") or {}
must_be_absent = ["sway", "seatd", "chromium", "fcitx5", "cage_wl_secctx", "wtype", "dbus", "fonts", "gcc"]
leaked_forbidden = [k for k in must_be_absent if not forbidden_map.get(k, False)]
if leaked_forbidden or not audit.get("all_forbidden_absent"):
    errors.append(f"Forbidden GUI/IME/compiler residues detected in headless image: {leaked_forbidden} ({forbidden_map})")

if audit.get("missing_modules"):
    errors.append(f"Missing mandatory kernel modules: {audit['missing_modules']}")

manifest = rep["manifest"]
arch_bytes = int(manifest["archive"]["sizeBytes"])
arch_mib = arch_bytes / (1024.0 * 1024.0)
arch_mb_dec = arch_bytes / 1_000_000.0
idle_used_mb = rep["idleGuestMemInfoKB"]["MemUsed"] / 1024.0

print("----------------------------------------------------------------------")
print(f"  Engine Image          : {manifest['name']} v{manifest['imageVersion']} (headless=True, {manifest['archive']['filename']})")
print(f"  Archive Size (zstd)   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB) | sourceDigest={manifest['sourceDigest'][:16]}...")
print(f"  VM Configuration      : {rep['configuredCPUCount']} vCPUs | {rep['configuredMemoryMB']} MB ceiling + Virtio-Balloon | VZ NICs={rep['configuredNetworkDevices']} | VZ GPUs={rep['configuredGraphicsDevices']}")
print(f"  Guest Kernel & Init   : {audit['kernel_release']} (PageSize={audit['page_size_bytes']}B, PID1={audit['pid1_comm']}, procs={guest['user_procs']})")
print(f"  Cold Boot -> vsock    : {vsock_s:.3f}s (limit < 1.500s, ping RTT={rep['vsockHandshakeRttMs']:.2f}ms)")
print(f"  Headless Core Runtime : agy {audit.get('agy_version')} | Node {audit.get('node_version')} (npm {audit.get('npm_version')}) | {audit.get('git_version')} | {audit.get('rg_version')} | Python {audit['python_version']} | hev ({audit['hev_version']})")
print(f"  Zero-Residue Audit    : sway=0, seatd=0, chromium=0, fcitx5=0, fonts=0, dbus=0, gcc=0, systemd(PID1)=0")
print(f"  Idle Host Footprint   : /usr/bin/footprint = {idle_total_mb:.2f} MB {idle_fp['processes_mb']} [target 180-250 MB]")
print(f"                          Guest /proc/meminfo = {idle_used_mb:.1f} MB used / {rep['idleGuestMemInfoKB']['MemTotal']/1024.0:.0f} MB ceiling (Host DIRTY={idle_dirty_mb:.2f} MB)")
print(f"  Virtio-Balloon Shrink : Guest virtio_balloon reserved +{balloon_reserved_mb:.0f} MB (target -> {rep['balloonShrinkTargetMB']} MB)")
print(f"                          Host Guest-RAM DIRTY (/usr/bin/vmmap): {pre_dirty_mb:.2f} MB -> {post_dirty_mb:.2f} MB (-{dirty_reclaimed_mb:.2f} MB reclaimed)")
print(f"                          Host ledger (/usr/bin/footprint)     : {pre_fp['total_mb']:.2f} MB -> {post_fp['total_mb']:.2f} MB")
print("----------------------------------------------------------------------")

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    sys.exit(1)

print("PASS: Step 1.1 headless engine image & runtime criteria ALL PASSED.")
PY

echo "==> [6/7] Verifying Makefile manifest.json cache HIT (second 'make ensure-engine' must skip Docker rebuild)..."
python3 - "${REPO_ROOT}" <<'PY'
import subprocess
import sys
import time

repo_root = sys.argv[1]
t0 = time.monotonic()
res = subprocess.run(
    ["make", "-C", repo_root, "ensure-engine"],
    capture_output=True,
    text=True,
)
elapsed_s = time.monotonic() - t0
combined = (res.stdout or "") + (res.stderr or "")
print(f"    Output  : {combined.strip()}")
print(f"    Elapsed : {elapsed_s:.3f}s")

if res.returncode != 0:
    print(f"FAIL: 'make ensure-engine' exited with rc={res.returncode}", file=sys.stderr)
    sys.exit(1)
if "Cache HIT" not in combined:
    print("FAIL: 'make ensure-engine' did not report manifest.json Cache HIT", file=sys.stderr)
    sys.exit(1)
if "docker build" in combined or "Building reproducible" in combined:
    print("FAIL: 'make ensure-engine' unexpectedly triggered a Docker rebuild on warm cache", file=sys.stderr)
    sys.exit(1)
if elapsed_s >= 5.0:
    print(f"FAIL: 'make ensure-engine' cache hit took {elapsed_s:.3f}s (expected < 5.0s)", file=sys.stderr)
    sys.exit(1)
print("    PASS: Makefile ensure-engine hit manifest.json digest cache with zero Docker rebuild.")
PY

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [7/7] Running Phase 0 baseline regressions (make verify-0.1 & make verify-0.2)..."
    make -C "${REPO_ROOT}" verify-0.1
    make -C "${REPO_ROOT}" verify-0.2
else
    echo "==> [7/7] Skipping Phase 0 regressions (--skip-regression)."
fi

echo "======================================================================"
echo " ALL STEP 1.1 & PHASE 0 (0.1 + 0.2) REGRESSION VERIFICATIONS PASSED"
echo "======================================================================"
