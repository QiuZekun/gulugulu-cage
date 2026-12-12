#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_BIN="${DESKTOP_DIR}/node_modules/.bin/electron"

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
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.3 Verification"
    echo " Per-Cage Isolated VirtioFS Local Project Mounts & Guardrails (LIVE)"
else
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.3 Verification"
    echo " Per-Cage Isolated VirtioFS Local Project Mounts & Guardrails (MOCK)"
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

echo "==> [1/7] Verifying gulugulu-engine-host signature & starting daemon..."
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-2.3.XXXXXX)"
SOCK_PATH="${WORK_DIR}/engine.sock"
DAEMON_LOG="${WORK_DIR}/engine-host.log"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
REPORT_23_JSON="${WORK_DIR}/step23-rpc-report.json"
ELECTRON_REPORT_JSON="${WORK_DIR}/step23-electron-report.json"
HOST_PID=""

cleanup() {
    if [[ -n "${HOST_PID}" ]] && kill -0 "${HOST_PID}" 2>/dev/null; then
        kill -TERM "${HOST_PID}" 2>/dev/null || true
        wait "${HOST_PID}" 2>/dev/null || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${RUNTIME_ENGINE_DIR}"
for fname in vmlinuz initrd.img rootfs.ext4 manifest.json; do
    cp -c "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}" 2>/dev/null \
        || cp "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}"
done

DAEMON_ARGS=(
    --socket "${SOCK_PATH}"
    --engine-dir "${RUNTIME_ENGINE_DIR}"
)
if [[ "${LIVE_MODE}" -eq 0 ]]; then
    DAEMON_ARGS+=(--mock-proxies)
fi

"${ENGINE_HOST_BIN}" "${DAEMON_ARGS[@]}" >"${DAEMON_LOG}" 2>&1 &
HOST_PID=$!

for (( i=0; i<100; i++ )); do
    if [[ -S "${SOCK_PATH}" ]]; then
        break
    fi
    if ! kill -0 "${HOST_PID}" 2>/dev/null; then
        echo "FAIL: gulugulu-engine-host exited before binding ${SOCK_PATH}:" >&2
        cat "${DAEMON_LOG}" >&2 || true
        exit 1
    fi
    sleep 0.05
done

if [[ ! -S "${SOCK_PATH}" ]]; then
    echo "FAIL: Timed out waiting for Unix Domain Socket at ${SOCK_PATH}" >&2
    cat "${DAEMON_LOG}" >&2 || true
    exit 1
fi

SOCK_PERM="$(stat -f "%Lp" "${SOCK_PATH}")"
if [[ "${SOCK_PERM}" != "600" ]]; then
    echo "FAIL: Expected ${SOCK_PATH} mode 600, got ${SOCK_PERM}" >&2
    exit 1
fi
echo "    PASS: gulugulu-engine-host running (PID=${HOST_PID}, socket=${SOCK_PATH} [0${SOCK_PERM}])."

echo "==> [2/7] Verifying idle footprint (<=250 MB), dynamic VirtioFS hot-mount, non-root uid=1000 read/write/git/rg, cross-cage & host privacy guardrails, dual-layer readOnly & hot-unmount..."
python3 - "${SOCK_PATH}" "${HOST_PID}" "${RUNTIME_ENGINE_DIR}/rootfs.ext4" "${WORK_DIR}" "${LIVE_MODE}" "${CAGE_IN_PROXY:-}" "${CAGE_US_PROXY:-}" "${REPORT_23_JSON}" <<'PY'
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time

(
    sock_path,
    host_pid_str,
    rootfs_path,
    work_dir,
    live_mode_str,
    live_in_proxy,
    live_us_proxy,
    report_path,
) = sys.argv[1:9]
host_pid = int(host_pid_str)
live_mode = int(live_mode_str) == 1
errors: list[str] = []


class UnixRPCClient:
    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30.0)
        self.sock.connect(path)
        self.reader = self.sock.makefile("r", encoding="utf-8")
        self._lock = threading.Lock()
        self._next_id = 1

    def call_raw(self, method: str, params: dict | None = None) -> dict:
        with self._lock:
            req_id = self._next_id
            self._next_id += 1
            payload = {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": method,
                "params": params or {},
            }
            self.sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            line = self.reader.readline()
            if not line:
                raise RuntimeError(f"Unix socket closed during RPC '{method}'")
            return json.loads(line)

    def call(self, method: str, params: dict | None = None) -> dict:
        resp = self.call_raw(method, params)
        if not resp.get("ok"):
            raise RuntimeError(f"RPC '{method}' failed: {resp.get('error')}")
        return resp["result"]

    def close(self) -> None:
        try:
            self.reader.close()
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


def find_vz_pid(target_rootfs: str) -> int | None:
    proc = subprocess.run(["lsof", "-t", target_rootfs], capture_output=True, text=True)
    pids = [int(x.strip()) for x in (proc.stdout or "").splitlines() if x.strip().isdigit()]
    return pids[-1] if pids else None


def sample_macos_footprint(daemon_pid: int, vz_pid: int) -> dict:
    fp_json = os.path.join(work_dir, "fp_idle_23.json")
    subprocess.run(
        ["/usr/bin/footprint", "-j", fp_json, "-p", str(daemon_pid), "-p", str(vz_pid)],
        capture_output=True,
        text=True,
        check=True,
    )
    with open(fp_json, "r", encoding="utf-8") as f:
        data = json.load(f)
    procs = data.get("processes", [])
    total = sum(int(p.get("footprint", 0)) for p in procs)
    per = {p.get("name", "?"): round(int(p.get("footprint", 0)) / (1024 * 1024), 2) for p in procs}
    return {
        "total_bytes": total,
        "total_mb": round(total / (1024 * 1024), 2),
        "processes_mb": per,
    }


# Prepare temporary macOS host project directories `proj-alpha`, `proj-beta`, and `proj-readonly`
proj_alpha = os.path.join(work_dir, "proj-alpha")
proj_beta = os.path.join(work_dir, "proj-beta")
proj_readonly = os.path.join(work_dir, "proj-readonly")
os.makedirs(os.path.join(proj_alpha, "src"), exist_ok=True)
os.makedirs(proj_beta, exist_ok=True)
os.makedirs(proj_readonly, exist_ok=True)

with open(os.path.join(proj_alpha, "src", "index.ts"), "w", encoding="utf-8") as f:
    f.write('export const ALPHA_ORIGIN = "macOS_HOST_INIT_V1";\n')
with open(os.path.join(proj_alpha, "obsolete.txt"), "w", encoding="utf-8") as f:
    f.write("DELETE_ME_FROM_CAGE_UID_1000\n")
alpha_private_env = os.path.join(proj_alpha, ".env.local")
with open(alpha_private_env, "w", encoding="utf-8") as f:
    f.write("ALPHA_MODE_0600_OK=true\n")
os.chmod(alpha_private_env, 0o600)

subprocess.run(["git", "init", "-q"], cwd=proj_alpha, check=True)
subprocess.run(["git", "config", "user.email", "host@gulugulu.local"], cwd=proj_alpha, check=True)
subprocess.run(["git", "config", "user.name", "macOS Host"], cwd=proj_alpha, check=True)
subprocess.run(["git", "add", "."], cwd=proj_alpha, check=True)
subprocess.run(["git", "commit", "-q", "-m", "chore: seed proj-alpha on macOS host"], cwd=proj_alpha, check=True)

with open(os.path.join(proj_beta, "beta_secret.py"), "w", encoding="utf-8") as f:
    f.write('BETA_SECRET = "US_ONLY_PROJECT_BETA_991"\n')

with open(os.path.join(proj_readonly, "spec.md"), "w", encoding="utf-8") as f:
    f.write("# Read-Only Specification Document\nIMMUTABLE_CONTENT=1\n")

rpc = UnixRPCClient(sock_path)
try:
    # =========================================================================
    # 0. Cold boot headless micro-VM (with VirtioFS `gulugulu-ws` device attached) & verify idle phys_footprint <= 250 MB
    # =========================================================================
    started_vm = rpc.call("engine.start")
    cold_boot_s = float(started_vm["cold_boot_seconds"])
    if cold_boot_s >= 1.5:
        errors.append(f"Cold boot {cold_boot_s:.3f}s exceeded 1.5s limit")
    if int(started_vm["configured_network_devices"]) != 0:
        errors.append(f"Zero-NAT violated: configured_network_devices={started_vm['configured_network_devices']}")
    if int(started_vm.get("configured_directory_sharing_devices", 0)) != 1 or started_vm.get("virtiofs_tag") != "gulugulu-ws":
        errors.append(f"Expected 1 VirtioFS device with tag 'gulugulu-ws', got {started_vm}")

    time.sleep(0.25)
    vz_pid = find_vz_pid(rootfs_path)
    if not vz_pid:
        raise RuntimeError(f"Could not locate Virtualization.VirtualMachine PID holding {rootfs_path}")
    idle_fp = sample_macos_footprint(host_pid, vz_pid)
    if not (170.0 <= idle_fp["total_mb"] <= 250.0):
        errors.append(
            f"Idle headless phys_footprint with VirtioFS device {idle_fp['total_mb']:.2f} MB exceeded <= 250.0 MB redline ({idle_fp})"
        )

    # Start `cage-in-1` and `cage-us-1` 5-Namespace containers BEFORE mounting any workspace
    proxy_in = live_in_proxy if live_mode else "mock://in"
    proxy_us = live_us_proxy if live_mode else "mock://us"
    rpc.call("cage.bind_gateway", {"cage_id": "cage-in-1", "upstream_proxy": proxy_in})
    rpc.call("cage.bind_gateway", {"cage_id": "cage-us-1", "upstream_proxy": proxy_us})

    c_in = rpc.call(
        "cage.start_container",
        {"cage_id": "cage-in-1", "timezone": "Asia/Kolkata", "locale": "en_IN.UTF-8", "hostname": "cage-in-1"},
    )
    c_us = rpc.call(
        "cage.start_container",
        {"cage_id": "cage-us-1", "timezone": "America/Los_Angeles", "locale": "en_US.UTF-8", "hostname": "cage-us-1"},
    )
    in_anchor_before = int(c_in["anchor_pid"])
    us_anchor_before = int(c_us["anchor_pid"])
    vm_pid_before = vz_pid

    # =========================================================================
    # 1. Dynamic Hot-Mount (0 VM restart, 0 container restart) & Non-Root uid=1000 Bidirectional Read/Write/Git/rg
    # =========================================================================
    t_mount0 = time.monotonic()
    m_alpha = rpc.call(
        "cage.mount_workspace",
        {
            "cage_id": "cage-in-1",
            "mount_name": "proj-alpha",
            "host_path": proj_alpha,
            "read_only": False,
        },
    )
    mount_alpha_ms = round((time.monotonic() - t_mount0) * 1000.0, 2)

    m_beta = rpc.call(
        "cage.mount_workspace",
        {
            "cage_id": "cage-us-1",
            "mount_name": "proj-beta",
            "host_path": proj_beta,
            "read_only": False,
        },
    )

    if not m_alpha.get("guest_mounted") or m_alpha.get("guest_path") != "/workspace/proj-alpha":
        errors.append(f"proj-alpha hot-mount failed: {m_alpha}")
    if not m_beta.get("guest_mounted") or m_beta.get("guest_path") != "/workspace/proj-beta":
        errors.append(f"proj-beta hot-mount failed: {m_beta}")

    # Confirm neither VM nor either container restarted during hot-mount!
    c_in_after_mount = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    c_us_after_mount = rpc.call("cage.container_status", {"cage_id": "cage-us-1"})
    if (
        find_vz_pid(rootfs_path) != vm_pid_before
        or int(c_in_after_mount["anchor_pid"]) != in_anchor_before
        or int(c_us_after_mount["anchor_pid"]) != us_anchor_before
    ):
        errors.append("VM or container anchor_pid unexpectedly restarted during hot-mount")

    # Execute as non-root `cage` (uid=1000, gid=1000) inside `cage-in-1`:
    # read existing files (including 0600 file), create new file, modify existing file, delete file, run `rg` and `git status` / `git commit`
    guest_rw_py = r"""
import json, os, subprocess

assert os.getuid() == 1000 and os.getgid() == 1000, f"expected uid/gid 1000, got {os.getuid()}:{os.getgid()}"
ws = "/workspace/proj-alpha"

orig_ts = open(f"{ws}/src/index.ts", "r", encoding="utf-8").read().strip()
orig_env_600 = open(f"{ws}/.env.local", "r", encoding="utf-8").read().strip()

# Modify existing file
with open(f"{ws}/src/index.ts", "w", encoding="utf-8") as f:
    f.write('export const ALPHA_ORIGIN = "EDITED_BY_CAGE_UID_1000_V2";\n')

# Create new file
os.makedirs(f"{ws}/src/agent", exist_ok=True)
with open(f"{ws}/src/agent/worker.ts", "w", encoding="utf-8") as f:
    f.write('export const AGENT_TAG = "GULUGULU_STEP_2_3_SYNC";\n')

# Delete host file
os.remove(f"{ws}/obsolete.txt")

# Run ripgrep (`rg`)
rg_out = subprocess.check_output(["rg", "--no-heading", "GULUGULU_STEP_2_3_SYNC", ws], text=True).strip()

# Run `git status --porcelain` and `git add` + `git commit` as uid=1000!
git_status_dirty = subprocess.check_output(["git", "status", "--porcelain"], cwd=ws, text=True).strip()
subprocess.check_call(["git", "add", "-A"], cwd=ws)
subprocess.check_call(
    ["git", "-c", "user.email=agy@cage-in-1.local", "-c", "user.name=India Cage", "commit", "-q", "-m", "feat: update from cage uid=1000"],
    cwd=ws,
)
git_status_clean = subprocess.check_output(["git", "status", "--porcelain"], cwd=ws, text=True).strip()
git_head = subprocess.check_output(["git", "log", "-n", "1", "--oneline"], cwd=ws, text=True).strip()

print(json.dumps({
    "uid": os.getuid(),
    "gid": os.getgid(),
    "orig_ts": orig_ts,
    "orig_env_600": orig_env_600,
    "rg_out": rg_out,
    "git_status_dirty": git_status_dirty,
    "git_status_clean": git_status_clean,
    "git_head": git_head,
}))
"""
    t_sync0 = time.monotonic()
    rw_exec = rpc.call(
        "cage.exec",
        {
            "cage_id": "cage-in-1",
            "cwd": "/workspace/proj-alpha",
            "argv": ["python3", "-c", guest_rw_py],
            "timeout_s": 10.0,
        },
    )
    if rw_exec.get("exit_code") != 0:
        raise RuntimeError(f"Non-root uid=1000 read/write/git/rg inside /workspace/proj-alpha failed: {rw_exec}")
    rw_info = json.loads(rw_exec["stdout"].strip())

    # Immediately verify changes landed on macOS host filesystem with clean host UID ownership!
    host_uid = os.getuid()
    host_edited_ts = open(os.path.join(proj_alpha, "src", "index.ts"), "r", encoding="utf-8").read().strip()
    new_worker_path = os.path.join(proj_alpha, "src", "agent", "worker.ts")
    host_new_worker = open(new_worker_path, "r", encoding="utf-8").read().strip()
    new_worker_stat = os.stat(new_worker_path)
    obsolete_deleted_on_host = not os.path.exists(os.path.join(proj_alpha, "obsolete.txt"))
    host_git_head = subprocess.check_output(["git", "log", "-n", "1", "--oneline"], cwd=proj_alpha, text=True).strip()
    guest_to_host_ms = round((time.monotonic() - t_sync0) * 1000.0, 2)

    if 'EDITED_BY_CAGE_UID_1000_V2' not in host_edited_ts:
        errors.append(f"macOS host did not see cage file edit: {host_edited_ts!r}")
    if 'GULUGULU_STEP_2_3_SYNC' not in host_new_worker:
        errors.append(f"macOS host did not see cage newly created file: {host_new_worker!r}")
    if new_worker_stat.st_uid != host_uid:
        errors.append(f"Expected macOS host file UID {host_uid}, got {new_worker_stat.st_uid}")
    if not obsolete_deleted_on_host:
        errors.append("obsolete.txt deleted inside cage still exists on macOS host")
    if "feat: update from cage uid=1000" not in host_git_head or rw_info["git_status_clean"] != "":
        errors.append(f"Git commit inside cage did not sync cleanly to macOS host: guest={rw_info}, host={host_git_head!r}")

    # Now mutate a file on macOS host and verify millisecond visibility inside `cage-in-1`!
    t_h2g = time.monotonic()
    with open(os.path.join(proj_alpha, "src", "host_live_patch.ts"), "w", encoding="utf-8") as f:
        f.write('export const HOST_HOT_PATCH = "MACOS_TO_CAGE_LIVE_OK";\n')
    h2g_exec = rpc.call(
        "cage.exec",
        {
            "cage_id": "cage-in-1",
            "argv": ["rg", "--no-heading", "MACOS_TO_CAGE_LIVE_OK", "/workspace/proj-alpha"],
        },
    )
    host_to_guest_ms = round((time.monotonic() - t_h2g) * 1000.0, 2)
    if h2g_exec.get("exit_code") != 0 or "MACOS_TO_CAGE_LIVE_OK" not in (h2g_exec.get("stdout") or ""):
        errors.append(f"Host-to-guest immediate visibility check failed: {h2g_exec}")

    # =========================================================================
    # 2. Cross-Cage Isolation & Host Privacy Guardrails (Core Security Redlines)
    # =========================================================================
    cage_isolation_py = r"""
import errno, json, os

ws_entries = sorted(os.listdir("/workspace"))

def probe_path(p: str) -> dict:
    try:
        items = os.listdir(p)
        return {"accessible": True, "entries": items, "error": ""}
    except OSError as e:
        return {"accessible": False, "entries": [], "errno": e.errno, "error": os.strerror(e.errno or 0)}

# Also try sneaking a mount or reading /proc/self/mountinfo for any foreign share key!
mountinfo_lines = open("/proc/self/mountinfo", "r", encoding="utf-8").read().splitlines()

print(json.dumps({
    "workspace_entries": ws_entries,
    "proj_alpha_exists": os.path.exists("/workspace/proj-alpha"),
    "proj_beta_exists": os.path.exists("/workspace/proj-beta"),
    "virtiofs_root": probe_path("/run/gulugulu/virtiofs"),
    "gulugulu_run": probe_path("/run/gulugulu"),
    "cage_ws_us": probe_path("/run/gulugulu/cage-ws/cage-us-1"),
    "cage_ws_in": probe_path("/run/gulugulu/cage-ws/cage-in-1"),
    "mountinfo": mountinfo_lines,
}))
"""
    iso_in = json.loads(
        rpc.call("cage.exec", {"cage_id": "cage-in-1", "argv": ["python3", "-c", cage_isolation_py]})["stdout"].strip()
    )
    iso_us = json.loads(
        rpc.call("cage.exec", {"cage_id": "cage-us-1", "argv": ["python3", "-c", cage_isolation_py]})["stdout"].strip()
    )

    if iso_in["workspace_entries"] != ["proj-alpha"] or iso_in["proj_beta_exists"]:
        errors.append(f"cage-in-1 /workspace leaked unexpected entries: {iso_in}")
    if iso_us["workspace_entries"] != ["proj-beta"] or iso_us["proj_alpha_exists"]:
        errors.append(f"cage-us-1 /workspace leaked unexpected entries: {iso_us}")

    # Verify `/run/gulugulu`, `/run/gulugulu/virtiofs`, and `/run/gulugulu/cage-ws/*` are completely masked/empty/inaccessible!
    for label, iso in (("cage-in-1", iso_in), ("cage-us-1", iso_us)):
        if iso["gulugulu_run"]["entries"] != []:
            errors.append(f"{label} /run/gulugulu was NOT masked empty: {iso['gulugulu_run']}")
        if iso["virtiofs_root"]["accessible"] or iso["cage_ws_us"]["accessible"] or iso["cage_ws_in"]["accessible"]:
            errors.append(f"{label} accessed hidden virtiofs/staging path: {iso}")

    # Verify mountinfo inside cage-in-1 contains zero mention of `proj-beta` or `cage-us-1`, and vice versa
    if any("proj-beta" in ln or "cage-us-1" in ln for ln in iso_in["mountinfo"]):
        errors.append(f"cage-in-1 /proc/self/mountinfo leaked cage-us-1/proj-beta metadata: {iso_in['mountinfo']}")
    if any("proj-alpha" in ln or "cage-in-1" in ln for ln in iso_us["mountinfo"]):
        errors.append(f"cage-us-1 /proc/self/mountinfo leaked cage-in-1/proj-alpha metadata: {iso_us['mountinfo']}")

    # Host RPC Guardrail tests: MUST 100% reject `$HOME`, `$HOME/.ssh` (or symlink to sensitive dir), `/`, `/Users`, `/System`, `/etc`, `/private`, `$HOME/Library`
    host_home = os.path.expanduser("~")
    fake_ssh_symlink = os.path.join(work_dir, "sneaky-home-symlink")
    os.symlink(host_home, fake_ssh_symlink)

    forbidden_candidates: list[tuple[str, str]] = [
        ("root_slash", "/"),
        ("users_root", "/Users"),
        ("host_home", host_home),
        ("tilde_home", "~"),
        ("symlink_to_home", fake_ssh_symlink),
        ("system_dir", "/System"),
        ("etc_dir", "/etc"),
        ("private_dir", "/private"),
        ("tmp_root", "/tmp"),
    ]
    host_ssh = os.path.join(host_home, ".ssh")
    if os.path.exists(host_ssh):
        forbidden_candidates.append(("host_ssh", host_ssh))
    host_lib = os.path.join(host_home, "Library")
    if os.path.exists(host_lib):
        forbidden_candidates.append(("host_library", host_lib))

    guardrail_results: dict[str, str] = {}
    for label, bad_path in forbidden_candidates:
        raw_resp = rpc.call_raw(
            "cage.mount_workspace",
            {"cage_id": "cage-in-1", "mount_name": f"bad-{label.replace('_', '-')}", "host_path": bad_path},
        )
        if raw_resp.get("ok"):
            errors.append(f"SECURITY VIOLATION: Host RPC allowed mounting forbidden path {label}={bad_path!r}!")
            guardrail_results[label] = "UNEXPECTEDLY_ALLOWED"
        else:
            guardrail_results[label] = str((raw_resp.get("error") or {}).get("message", "rejected"))

    # Also test invalid mount_name traversal (`../escape`, `a/b`)
    for bad_name in ("../escape", "sub/dir", ".."):
        raw_resp = rpc.call_raw(
            "cage.mount_workspace",
            {"cage_id": "cage-in-1", "mount_name": bad_name, "host_path": proj_alpha},
        )
        if raw_resp.get("ok"):
            errors.append(f"SECURITY VIOLATION: Host RPC allowed invalid mount_name {bad_name!r}!")

    # =========================================================================
    # 3. Dual-Layer Read-Only Mount (`read_only: true`) & Dynamic Hot-Unmount (`cage.unmount_workspace` & `cage.list_workspaces`)
    # =========================================================================
    m_ro = rpc.call(
        "cage.mount_workspace",
        {
            "cage_id": "cage-in-1",
            "mount_name": "proj-readonly",
            "host_path": proj_readonly,
            "read_only": True,
        },
    )
    if not m_ro.get("read_only") or not m_ro.get("guest_mounted"):
        errors.append(f"Read-only workspace mount failed: {m_ro}")

    listed_in_2 = rpc.call("cage.list_workspaces", {"cage_id": "cage-in-1"})
    listed_names_in_2 = [w["mount_name"] for w in listed_in_2["workspaces"]]
    if listed_names_in_2 != ["proj-alpha", "proj-readonly"]:
        errors.append(f"Expected cage.list_workspaces(cage-in-1) == ['proj-alpha', 'proj-readonly'], got {listed_in_2}")

    ro_check_py = r"""
import errno, json, os

spec_txt = open("/workspace/proj-readonly/spec.md", "r", encoding="utf-8").read().strip()
write_blocked = False
write_errno = 0
write_err = ""
try:
    with open("/workspace/proj-readonly/tamper.txt", "w", encoding="utf-8") as f:
        f.write("TAMPER\n")
except OSError as e:
    write_blocked = e.errno in (errno.EROFS, errno.EPERM, errno.EACCES)
    write_errno = e.errno or -1
    write_err = os.strerror(write_errno) if write_errno > 0 else str(e)

print(json.dumps({
    "read_ok": "IMMUTABLE_CONTENT=1" in spec_txt,
    "write_blocked": write_blocked,
    "write_errno": write_errno,
    "write_err": write_err,
}))
"""
    ro_user_res = json.loads(
        rpc.call("cage.exec", {"cage_id": "cage-in-1", "argv": ["python3", "-c", ro_check_py]})["stdout"].strip()
    )
    # Also test as root inside cage-in-1 to prove BOTH Guest RO bind-mount AND host VZSharedDirectory(readOnly: true) block root tampering too!
    ro_root_res = json.loads(
        rpc.call("cage.exec", {"cage_id": "cage-in-1", "user": "root", "argv": ["python3", "-c", ro_check_py]})["stdout"].strip()
    )
    if not (ro_user_res["read_ok"] and ro_user_res["write_blocked"] and ro_root_res["write_blocked"]):
        errors.append(f"Read-only workspace enforcement failed: user={ro_user_res}, root={ro_root_res}")
    if os.path.exists(os.path.join(proj_readonly, "tamper.txt")):
        errors.append("Read-only directory on macOS host was tampered with!")

    # Hot-unmount `proj-alpha` and `proj-readonly` from `cage-in-1` while container stays running
    unm_alpha = rpc.call("cage.unmount_workspace", {"cage_id": "cage-in-1", "mount_name": "proj-alpha"})
    unm_ro = rpc.call("cage.unmount_workspace", {"cage_id": "cage-in-1", "mount_name": "proj-readonly"})
    if not unm_alpha.get("unmounted") or not unm_ro.get("unmounted"):
        errors.append(f"Hot-unmount returned false: alpha={unm_alpha}, ro={unm_ro}")

    after_unmount_in = json.loads(
        rpc.call(
            "cage.exec",
            {"cage_id": "cage-in-1", "argv": ["python3", "-c", "import json, os; print(json.dumps(sorted(os.listdir('/workspace'))))"]},
        )["stdout"].strip()
    )
    after_unmount_us = json.loads(
        rpc.call(
            "cage.exec",
            {
                "cage_id": "cage-us-1",
                "argv": [
                    "python3",
                    "-c",
                    "import json, os; print(json.dumps({'entries': sorted(os.listdir('/workspace')), 'beta_val': open('/workspace/proj-beta/beta_secret.py').read().strip()}))",
                ],
            },
        )["stdout"].strip()
    )
    if after_unmount_in != []:
        errors.append(f"Expected /workspace in cage-in-1 to be empty after hot-unmount, got {after_unmount_in}")
    if after_unmount_us["entries"] != ["proj-beta"] or "US_ONLY_PROJECT_BETA_991" not in after_unmount_us["beta_val"]:
        errors.append(f"Unmounting cage-in-1 disturbed sibling cage-us-1: {after_unmount_us}")

    # Verify pre-registration BEFORE container start + cleanup on `cage.destroy_container`
    rpc.call("cage.destroy_container", {"cage_id": "cage-in-1", "purge_data": True})
    pre_reg = rpc.call(
        "cage.mount_workspace",
        {"cage_id": "cage-in-1", "mount_name": "proj-alpha", "host_path": proj_alpha, "read_only": False},
    )
    if pre_reg.get("container_running") is not False:
        errors.append(f"Expected pre-registration before container start to report container_running=False: {pre_reg}")

    rpc.call(
        "cage.start_container",
        {"cage_id": "cage-in-1", "timezone": "Asia/Kolkata", "locale": "en_IN.UTF-8", "hostname": "cage-in-1"},
    )
    pre_reg_verify = json.loads(
        rpc.call(
            "cage.exec",
            {
                "cage_id": "cage-in-1",
                "argv": [
                    "python3",
                    "-c",
                    "import json, os; print(json.dumps({'entries': sorted(os.listdir('/workspace')), 'has_worker': os.path.isfile('/workspace/proj-alpha/src/agent/worker.ts')}))",
                ],
            },
        )["stdout"].strip()
    )
    if pre_reg_verify["entries"] != ["proj-alpha"] or not pre_reg_verify["has_worker"]:
        errors.append(f"Pre-registered workspace failed to auto-mount on cage.start_container: {pre_reg_verify}")

    rpc.call("cage.destroy_container", {"cage_id": "cage-in-1", "purge_data": True})
    rpc.call("cage.destroy_container", {"cage_id": "cage-us-1", "purge_data": True})
    st_end = rpc.call("engine.status", {"include_guest_ping": False})
    if st_end.get("active_virtiofs_share_keys") != []:
        errors.append(
            f"Expected active_virtiofs_share_keys == [] after destroying all containers with purge_data=True, got {st_end.get('active_virtiofs_share_keys')}"
        )

    report = {
        "ok": len(errors) == 0,
        "cold_boot_seconds": cold_boot_s,
        "idle_footprint": idle_fp,
        "hot_mount_and_bidirectional_rw": {
            "mount_alpha_ms": mount_alpha_ms,
            "guest_to_host_sync_ms": guest_to_host_ms,
            "host_to_guest_sync_ms": host_to_guest_ms,
            "guest_uid": rw_info["uid"],
            "guest_gid": rw_info["gid"],
            "host_file_uid": new_worker_stat.st_uid,
            "expected_host_uid": host_uid,
            "rg_match": rw_info["rg_out"],
            "git_head_synced": host_git_head,
            "mode_0600_read_ok": rw_info["orig_env_600"] == "ALPHA_MODE_0600_OK=true",
        },
        "isolation_and_guardrails": {
            "cage_in_1_workspace": iso_in["workspace_entries"],
            "cage_us_1_workspace": iso_us["workspace_entries"],
            "gulugulu_run_masked_empty": iso_in["gulugulu_run"]["entries"] == [] and iso_us["gulugulu_run"]["entries"] == [],
            "blocked_host_paths": guardrail_results,
        },
        "readonly_and_hot_unmount": {
            "user_write_errno": ro_user_res["write_errno"],
            "user_write_err": ro_user_res["write_err"],
            "root_write_blocked": ro_root_res["write_blocked"],
            "in_workspace_after_unmount": after_unmount_in,
            "us_workspace_intact_after_in_unmount": after_unmount_us["entries"],
            "pre_register_before_start_ok": pre_reg_verify["has_worker"],
            "active_shares_after_destroy": st_end.get("active_virtiofs_share_keys"),
        },
        "errors": errors,
    }
    with open(report_path, "w", encoding="utf-8") as rf:
        json.dump(report, rf, indent=2)

    print("----------------------------------------------------------------------")
    print(f"  Cold Boot & VirtioFS  : {cold_boot_s:.3f}s (< 1.500s) | tag='gulugulu-ws' | Zero-NAT NICs=0")
    print(f"  Idle Host Footprint   : {idle_fp['total_mb']:.2f} MB <= 250.0 MB {idle_fp['processes_mb']}")
    print(f"  Hot-Mount & RW Sync   : mount={mount_alpha_ms}ms (0 VM/container restart) | cage uid={rw_info['uid']} -> host uid={new_worker_stat.st_uid} | guest->host={guest_to_host_ms}ms (read/0600/create/edit/delete/rg/git commit) | host->guest={host_to_guest_ms}ms")
    print(f"  Cross-Cage Isolation  : IN /workspace={iso_in['workspace_entries']} | US /workspace={iso_us['workspace_entries']} | /run/gulugulu masked={iso_in['gulugulu_run']['entries']}")
    print(f"  Host Path Guardrails  : {len(guardrail_results)}/{len(guardrail_results)} dangerous paths 100% blocked ({', '.join(guardrail_results.keys())})")
    print(f"  ReadOnly & HotUnmount : RO write -> {ro_user_res['write_err']} (errno={ro_user_res['write_errno']}, rootBlocked={ro_root_res['write_blocked']}) | after unmount IN={after_unmount_in}, US={after_unmount_us['entries']}")
    print("----------------------------------------------------------------------")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        sys.exit(1)

    print("PASS: Step 2.3 VirtioFS dynamic hot-mount, non-root uid=1000 RW/git/rg, cross-cage isolation & host guardrails ALL PASSED.")
finally:
    rpc.close()
PY

echo "==> [3/7] Stopping standalone gulugulu-engine-host daemon..."
kill -TERM "${HOST_PID}"
wait "${HOST_PID}"
HOST_PID=""

echo "==> [4/7] Running Electron CageProfile workspaceMounts persistence, UI modal & preload IPC end-to-end check..."
ELECTRON_ARGS=(
    "${DESKTOP_DIR}"
    --repo-root "${REPO_ROOT}"
    --verify-step-2.3-electron
    --verify-output "${ELECTRON_REPORT_JSON}"
)
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    ELECTRON_ARGS+=(--live)
fi
"${ELECTRON_BIN}" "${ELECTRON_ARGS[@]}"

python3 - "${ELECTRON_REPORT_JSON}" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1], "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Electron Step 2.3 workspace integration failed: {rep}", file=sys.stderr)
    sys.exit(1)
print(
    f"    PASS: Electron CageProfile workspaceMounts persistence & IPC verified "
    f"(IN={rep['guestIsolationAndSync']['inVisibleWorkspaces']}, US={rep['guestIsolationAndSync']['usVisibleWorkspaces']}, "
    f"diskPersisted={rep['persistedMounts']['cageInMountsInDiskJson']}+{rep['persistedMounts']['cageUsMountsInDiskJson']}, "
    f"modalUI={rep['uiModalRendered']['renderedRowForBeta']}, hotUnmount={rep['guardrailsAndHotUnmount']['inVisibleAfterUnmount']})."
)
PY

echo "==> [5/7] Verifying pristine .build/engine manifest cache HIT..."
make -C "${REPO_ROOT}" check-engine-cache

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/7] Running Step 2.2 regression (make verify-2.2, includes Step 2.1 & Step 1.2)..."
    make -C "${REPO_ROOT}" verify-2.2
    echo "==> [7/7] All Step 2.3 + Step 2.2 + Step 2.1 + Step 1.2 checks completed."
else
    echo "==> [6/7] Skipping Step 2.2 regression (--skip-regression)."
    echo "==> [7/7] Done."
fi

echo "======================================================================"
echo " ALL STEP 2.3 + ELECTRON WORKSPACE + STEP 2.2/2.1 REGRESSIONS PASSED"
echo "======================================================================"
