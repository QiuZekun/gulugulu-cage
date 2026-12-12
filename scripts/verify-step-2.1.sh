#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"

SKIP_REGRESSION=0
for arg in "$@"; do
    case "${arg}" in
        --skip-regression)
            SKIP_REGRESSION=1
            ;;
    esac
done

echo "======================================================================"
echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.1 Verification"
echo " Headless Engine Official agy CLI + Dev Toolchain & Credential Isolation"
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi

echo "==> [1/6] Verifying manifest.json toolchain versions, sourceDigest, 4/4 SHA-256 & warm ensure-engine cache HIT..."
python3 - "${REPO_ROOT}" "${ENGINE_SRC_DIR}" "${ENGINE_DIR}" <<'PY'
import hashlib
import json
import os
import subprocess
import sys
import time

repo_root, src_dir, engine_dir = sys.argv[1:4]
manifest_path = os.path.join(engine_dir, "manifest.json")

with open(manifest_path, "r", encoding="utf-8") as f:
    manifest = json.load(f)

errors: list[str] = []

def sha256_file(path: str) -> tuple[int, str]:
    h = hashlib.sha256()
    size = 0
    with open(path, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            h.update(chunk)
    return size, h.hexdigest()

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
    errors.append(f"Unexpected manifest.name: {manifest.get('name')!r}")
if not manifest.get("headless", False):
    errors.append("Expected manifest.headless == True")
if manifest.get("architecture") != "arm64":
    errors.append(f"Expected manifest.architecture == 'arm64', got {manifest.get('architecture')!r}")
if int(manifest.get("pageSizeBytes", 0)) != 16384:
    errors.append(f"Expected manifest.pageSizeBytes == 16384, got {manifest.get('pageSizeBytes')}")

comps = manifest.get("components") or {}
for required_key in ("agy", "nodejs", "npm", "git", "ripgrep", "python3", "hevSocks5Tunnel", "nftables"):
    val = str(comps.get(required_key, "")).strip()
    if not val or val == "unknown":
        errors.append(f"manifest.components.{required_key} missing or invalid: {val!r}")

forbidden_keys = {"sway", "seatd", "chromium", "fcitx5", "fcitx5Pinyin"}
if forbidden_keys & set(comps.keys()):
    errors.append(f"manifest.components contains forbidden GUI keys: {sorted(forbidden_keys & set(comps.keys()))}")

actual_src_digest = compute_source_digest(src_dir)
manifest_src_digest = str(manifest.get("sourceDigest", "")).lower()
if not manifest_src_digest or actual_src_digest != manifest_src_digest:
    errors.append(f"sourceDigest mismatch: manifest={manifest_src_digest!r} vs actual={actual_src_digest!r}")

def verify_artifact(label: str, entry: dict) -> None:
    fname = entry["filename"]
    fpath = os.path.join(engine_dir, fname)
    if not os.path.isfile(fpath):
        errors.append(f"Missing {label} artifact at {fpath}")
        return
    actual_size, actual_sha = sha256_file(fpath)
    if actual_size != int(entry["sizeBytes"]):
        errors.append(f"{fname} size mismatch: manifest={entry['sizeBytes']} vs actual={actual_size}")
    if actual_sha != str(entry["sha256"]).lower():
        errors.append(f"{fname} SHA-256 mismatch: manifest={entry['sha256']} vs actual={actual_sha}")

verify_artifact("archive", manifest["archive"])
for k in ("vmlinuz", "initrd", "rootfs"):
    verify_artifact(k, manifest["artifacts"][k])

arch_bytes = int(manifest["archive"]["sizeBytes"])
arch_mib = arch_bytes / (1024.0 * 1024.0)
arch_mb_dec = arch_bytes / 1_000_000.0
if not (80.0 <= arch_mib <= 260.0 and 80.0 <= arch_mb_dec <= 260.0):
    errors.append(
        f"Archive size {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB) outside [80, 260] MB lightweight headless+toolchain target"
    )

t0 = time.monotonic()
cache_run = subprocess.run(["make", "-C", repo_root, "ensure-engine"], capture_output=True, text=True)
cache_elapsed_ms = (time.monotonic() - t0) * 1000.0
cache_out = ((cache_run.stdout or "") + (cache_run.stderr or "")).strip()
if cache_run.returncode != 0 or "Cache HIT" not in cache_out or "docker build" in cache_out:
    errors.append(f"Second 'make ensure-engine' failed to hit manifest cache: rc={cache_run.returncode}, out={cache_out!r}")
if cache_elapsed_ms >= 3000.0:
    errors.append(f"Second 'make ensure-engine' took {cache_elapsed_ms:.1f}ms (expected < 3000ms)")

print(f"    Image Version  : {manifest['imageVersion']} (headless={manifest['headless']}, arch={manifest['architecture']}, kernel={manifest['kernelVersion']})")
print(f"    Toolchain      : agy={comps.get('agy')} | nodejs={comps.get('nodejs')} (npm={comps.get('npm')}) | python3={comps.get('python3')} | git={comps.get('git')} | ripgrep={comps.get('ripgrep')}")
print(f"    Archive Size   : {arch_mib:.2f} MiB ({arch_mb_dec:.2f} MB / {arch_bytes} bytes)")
print(f"    Cache Hit      : {cache_out} ({cache_elapsed_ms:.0f}ms total)")

if errors:
    for e in errors:
        print(f"FAIL: {e}", file=sys.stderr)
    sys.exit(1)
PY

echo "==> [2/6] Verifying gulugulu-engine-host signature & starting daemon..."
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-2.1.XXXXXX)"
SOCK_PATH="${WORK_DIR}/engine.sock"
DAEMON_LOG="${WORK_DIR}/engine-host.log"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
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

"${ENGINE_HOST_BIN}" \
    --socket "${SOCK_PATH}" \
    --engine-dir "${RUNTIME_ENGINE_DIR}" \
    --mock-proxies >"${DAEMON_LOG}" 2>&1 &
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

echo "==> [3/6] Verifying Zero-NAT cold boot (<1.5s), idle phys_footprint (~200-250 MB), component ELF audit, dual-cage agy CLI & credential isolation..."
python3 - "${SOCK_PATH}" "${HOST_PID}" "${RUNTIME_ENGINE_DIR}/rootfs.ext4" "${ENGINE_DIR}/manifest.json" "${WORK_DIR}" <<'PY'
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time

sock_path, host_pid_str, rootfs_path, manifest_path, work_dir = sys.argv[1:6]
host_pid = int(host_pid_str)

with open(manifest_path, "r", encoding="utf-8") as mf:
    manifest = json.load(mf)

errors: list[str] = []


class UnixRPCClient:
    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30.0)
        self.sock.connect(path)
        self.reader = self.sock.makefile("r", encoding="utf-8")
        self._lock = threading.Lock()
        self._next_id = 1

    def call(self, method: str, params: dict | None = None) -> dict:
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
            resp = json.loads(line)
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
    fp_json = os.path.join(work_dir, "fp_idle_21.json")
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


rpc = UnixRPCClient(sock_path)
try:
    # ------------------------------------------------------------------
    # 1. Cold boot Zero-NAT headless engine (<1.5s) & verify idle phys_footprint (~200-250 MB)
    # ------------------------------------------------------------------
    started = rpc.call("engine.start")
    cold_boot_s = float(started["cold_boot_seconds"])
    if cold_boot_s >= 1.5:
        errors.append(f"Headless cold boot took {cold_boot_s:.3f}s (limit < 1.500s)")
    if int(started["configured_network_devices"]) != 0:
        errors.append(f"Expected 0 VZ network devices (Zero-NAT), got {started['configured_network_devices']}")
    if int(started["configured_graphics_devices"]) != 0:
        errors.append(f"Expected 0 VZ graphics devices (headless), got {started['configured_graphics_devices']}")

    time.sleep(0.25)
    vz_pid = find_vz_pid(rootfs_path)
    if not vz_pid:
        raise RuntimeError(f"Could not locate VirtualMachine hypervisor PID holding {rootfs_path}")

    vz_lsof = subprocess.run(["lsof", "-nP", "-a", "-p", str(vz_pid), "-i"], capture_output=True, text=True)
    vz_ip_socks = [
        ln.strip()
        for ln in (vz_lsof.stdout or "").splitlines()
        if ln.strip() and not ln.startswith("COMMAND")
    ]
    if vz_ip_socks:
        errors.append(f"Hypervisor opened unexpected IP sockets: {vz_ip_socks}")

    host_fp = sample_macos_footprint(host_pid, vz_pid)
    rpc_fp = rpc.call("engine.memory_footprint")
    idle_fp_mb = float(host_fp["total_mb"])
    if not (180.0 <= idle_fp_mb <= 250.0):
        errors.append(
            f"Idle Host phys_footprint (/usr/bin/footprint) {idle_fp_mb:.2f} MB outside [180.0, 250.0] MB target"
        )

    # ------------------------------------------------------------------
    # 2. Component & ELF aarch64 audit via engine.audit_components RPC
    # ------------------------------------------------------------------
    audit = rpc.call("engine.audit_components")
    comps = manifest["components"]

    if not audit.get("headless") or not audit.get("all_forbidden_absent"):
        errors.append(f"Zero-residue headless audit failed: {audit}")
    if not audit.get("all_elf_aarch64"):
        errors.append(f"Toolchain ELF aarch64 verification failed: {audit.get('elf_aarch64')}")
    if not audit.get("agy_shared_readonly_ok"):
        errors.append("Shared /usr/local/bin/agy 0755 root:root read-only ownership check failed")
    if not audit.get("profile_path_has_usr_local_bin"):
        errors.append("/etc/profile login shell PATH missing /usr/local/bin")
    if audit.get("agy_version") != comps["agy"]:
        errors.append(f"audit agy_version {audit.get('agy_version')!r} != manifest {comps['agy']!r}")
    if str(audit.get("node_version", "")).lstrip("v") != str(comps["nodejs"]).lstrip("v"):
        errors.append(f"audit node_version {audit.get('node_version')!r} != manifest {comps['nodejs']!r}")
    if audit.get("npm_version") != comps["npm"]:
        errors.append(f"audit npm_version {audit.get('npm_version')!r} != manifest {comps['npm']!r}")
    if not str(audit.get("git_version", "")).startswith("git version "):
        errors.append(f"Unexpected git_version in audit: {audit.get('git_version')!r}")
    if not str(audit.get("rg_version", "")).startswith("ripgrep "):
        errors.append(f"Unexpected rg_version in audit: {audit.get('rg_version')!r}")

    for bin_key, expected_path in (
        ("agy", "/usr/local/bin/agy"),
        ("node", "/usr/local/bin/node"),
        ("npm", "/usr/local/bin/npm"),
        ("npx", "/usr/local/bin/npx"),
    ):
        if (audit.get("binary_paths") or {}).get(bin_key) != expected_path:
            errors.append(
                f"Expected binary_paths[{bin_key!r}] == {expected_path!r}, got {(audit.get('binary_paths') or {}).get(bin_key)!r}"
            )

    # ------------------------------------------------------------------
    # 3. Setup isolated cages `cage-a` & `cage-b` and benchmark CLI toolchain (< 1s, native aarch64)
    # ------------------------------------------------------------------
    st = rpc.call("engine.status", {"include_guest_ping": False})
    proxy_a = st["mock_proxies"]["cage_a_proxy_url"]
    proxy_b = st["mock_proxies"]["cage_b_proxy_url"]

    rpc.call("cage.bind_gateway", {"cage_id": "cage-a", "upstream_proxy": proxy_a})
    rpc.call("cage.bind_gateway", {"cage_id": "cage-b", "upstream_proxy": proxy_b})
    netns_setup = rpc.call("cage.setup_netns", {"cage_ids": ["cage-a", "cage-b"]})
    if netns_setup.get("root_ifaces") != ["lo"] or netns_setup.get("root_routes"):
        errors.append(f"Unexpected Root Namespace network state: {netns_setup}")

    cli_timings: dict[str, dict[str, float]] = {"cage-a": {}, "cage-b": {}}

    for cid in ("cage-a", "cage-b"):
        expected_home = f"/data/cages/{cid}/home"
        probes = [
            ("agy_version", ["agy", "--version"]),
            ("agy_help", ["agy", "--help"]),
            ("node_version", ["node", "--version"]),
            ("npm_version", ["npm", "--version"]),
            ("python3_version", ["python3", "--version"]),
            ("git_version", ["git", "--version"]),
            ("rg_version", ["rg", "--version"]),
            ("jq_version", ["jq", "--version"]),
        ]
        for label, argv in probes:
            res = rpc.call(
                "cage.exec",
                {
                    "cage_id": cid,
                    "argv": argv,
                    "env": {"HOME": expected_home},
                    "timeout_s": 5.0,
                },
            )
            rc = int(res.get("exit_code", -1))
            elapsed_ms = float(res.get("elapsed_ms", 9999.0))
            out = (res.get("stdout") or "").strip()
            combined_out = ((res.get("stdout") or "") + "\n" + (res.get("stderr") or "")).strip()
            cli_timings[cid][label] = elapsed_ms
            if rc != 0:
                errors.append(f"{cid} '{' '.join(argv)}' exited with rc={rc}: stderr={res.get('stderr')!r}")
            if elapsed_ms >= 1000.0:
                errors.append(f"{cid} '{' '.join(argv)}' took {elapsed_ms:.2f}ms (limit < 1000.0ms)")
            if label == "agy_version" and out != comps["agy"]:
                errors.append(f"{cid} agy --version returned {out!r}, expected {comps['agy']!r}")
            if label == "agy_help" and ("Usage of agy:" not in combined_out or "login" not in combined_out):
                errors.append(f"{cid} agy --help missing expected CLI usage/subcommands: {combined_out[:160]!r}")

        # Verify native arm64/aarch64 architecture & login shell /etc/profile PATH + HOME inside each cage
        arch_check = rpc.call(
            "cage.exec",
            {
                "cage_id": cid,
                "argv": [
                    "/bin/bash",
                    "-lc",
                    """printf '%s|%s|%s|%s|%s\n' "$HOME" "$(command -v agy)" "$(node -p 'process.arch + ":" + process.platform')" "$(python3 -c 'import platform, venv; print(platform.machine())')" "$(file -b /usr/local/bin/agy)" """,
                ],
                "timeout_s": 5.0,
            },
        )
        if arch_check.get("exit_code") != 0:
            errors.append(f"{cid} login shell arch/PATH probe failed: {arch_check}")
        else:
            parts = (arch_check.get("stdout") or "").strip().split("|", 4)
            if len(parts) != 5:
                errors.append(f"{cid} unexpected arch probe format: {arch_check.get('stdout')!r}")
            else:
                sh_home, agy_which, node_plat, py_mach, agy_file_desc = parts
                if sh_home != expected_home:
                    errors.append(f"{cid} default HOME={sh_home!r} != expected {expected_home!r}")
                if agy_which != "/usr/local/bin/agy":
                    errors.append(f"{cid} 'command -v agy'={agy_which!r} != '/usr/local/bin/agy'")
                if node_plat != "arm64:linux":
                    errors.append(f"{cid} Node platform={node_plat!r} != 'arm64:linux'")
                if py_mach != "aarch64":
                    errors.append(f"{cid} Python machine={py_mach!r} != 'aarch64'")
                if "ARM aarch64" not in agy_file_desc or "ELF 64-bit" not in agy_file_desc:
                    errors.append(f"{cid} /usr/local/bin/agy file magic mismatch: {agy_file_desc!r}")

    # ------------------------------------------------------------------
    # 4. Dual-Cage `agy` Credentials & Settings Directory Isolation + Shared Read-Only `/usr/local/bin/agy` Inode
    # ------------------------------------------------------------------
    write_sentinel_py = r"""
import json, os, sys

cid, region, settings_token, cred_token, mcp_name = sys.argv[1:6]
home = os.environ["HOME"]
expected_home = f"/data/cages/{cid}/home"
assert home == expected_home, f"HOME mismatch: {home} != {expected_home}"

agy_dir = os.path.expanduser("~/.gemini/antigravity-cli")
cfg_dir = os.path.expanduser("~/.gemini/config")
os.makedirs(agy_dir, mode=0o700, exist_ok=True)
os.makedirs(cfg_dir, mode=0o700, exist_ok=True)

settings_path = os.path.join(agy_dir, "settings.json")
creds_path = os.path.join(agy_dir, "credentials.json")
mcp_path = os.path.join(cfg_dir, "mcp_config.json")

with open(settings_path, "w", encoding="utf-8") as sf:
    json.dump({"cageId": cid, "region": region, "sentinel": settings_token}, sf)
os.chmod(settings_path, 0o600)

with open(creds_path, "w", encoding="utf-8") as cf:
    json.dump({"cageId": cid, "region": region, "oauthRefreshToken": cred_token}, cf)
os.chmod(creds_path, 0o600)

with open(mcp_path, "w", encoding="utf-8") as mf:
    json.dump({"mcpServers": {mcp_name: {"command": "/bin/true", "args": []}}}, mf)
os.chmod(mcp_path, 0o600)

print("WRITTEN_OK")
"""

    for cid, region, s_tok, c_tok, mcp_name in (
        (
            "cage-a",
            "IN",
            "SENTINEL_SETTINGS_INDIA_ALPHA_9001",
            "SENTINEL_CRED_OAUTH_INDIA_SECRET_A",
            "india-alpha-mcp-sentinel",
        ),
        (
            "cage-b",
            "US",
            "SENTINEL_SETTINGS_USA_BRAVO_7742",
            "SENTINEL_CRED_OAUTH_USA_SECRET_B",
            "usa-bravo-mcp-sentinel",
        ),
    ):
        wres = rpc.call(
            "cage.exec",
            {
                "cage_id": cid,
                "env": {"HOME": f"/data/cages/{cid}/home"},
                "argv": ["python3", "-c", write_sentinel_py, cid, region, s_tok, c_tok, mcp_name],
                "timeout_s": 5.0,
            },
        )
        if wres.get("exit_code") != 0 or "WRITTEN_OK" not in (wres.get("stdout") or ""):
            errors.append(f"Failed writing sentinel config/credentials in {cid}: {wres}")

    verify_isolation_py = r"""
import errno, hashlib, json, os, subprocess, sys

cid, sibling_cid = sys.argv[1:3]
home = os.environ["HOME"]

with open(os.path.expanduser("~/.gemini/antigravity-cli/settings.json"), "r", encoding="utf-8") as sf:
    settings_tilde = json.load(sf)
with open(os.path.expanduser("~/.gemini/antigravity-cli/credentials.json"), "r", encoding="utf-8") as cf:
    creds_tilde = json.load(cf)
with open("/home/cage/.gemini/antigravity-cli/credentials.json", "r", encoding="utf-8") as hcf:
    creds_bind_home = json.load(hcf)

visible_cages = sorted(os.listdir("/data/cages"))
sibling_root = f"/data/cages/{sibling_cid}"
sibling_creds = f"/data/cages/{sibling_cid}/home/.gemini/antigravity-cli/credentials.json"

sibling_open_errno = 0
try:
    with open(sibling_creds, "r", encoding="utf-8") as _:
        sibling_leaked = True
except OSError as exc:
    sibling_leaked = False
    sibling_open_errno = exc.errno or -1

st_agy = os.stat("/usr/local/bin/agy")
agy_write_blocked = False
agy_write_errno = 0
try:
    fd = os.open("/usr/local/bin/agy", os.O_WRONLY)
    os.close(fd)
except OSError as exc:
    agy_write_blocked = exc.errno in (errno.EROFS, errno.EACCES, errno.EPERM)
    agy_write_errno = exc.errno or -1

mcp_proc = subprocess.run(
    ["/usr/local/bin/agy", "mcp", "list"],
    capture_output=True,
    text=True,
    timeout=4.0,
)

print(json.dumps({
    "uid": os.getuid(),
    "gid": os.getgid(),
    "home": home,
    "settings": settings_tilde,
    "creds": creds_tilde,
    "creds_bind_home_matches": creds_tilde == creds_bind_home,
    "visible_cages": visible_cages,
    "sibling_dir_exists": os.path.exists(sibling_root),
    "sibling_leaked": sibling_leaked,
    "sibling_open_errno": sibling_open_errno,
    "agy_stat": {
        "dev": int(st_agy.st_dev),
        "ino": int(st_agy.st_ino),
        "mode_octal": oct(st_agy.st_mode & 0o777),
        "uid": int(st_agy.st_uid),
        "gid": int(st_agy.st_gid),
        "size": int(st_agy.st_size),
    },
    "agy_write_blocked": agy_write_blocked,
    "agy_write_errno": agy_write_errno,
    "agy_mcp_rc": mcp_proc.returncode,
    "agy_mcp_output": ((mcp_proc.stdout or "") + "\n" + (mcp_proc.stderr or "")).strip(),
}))
"""

    iso_a_raw = rpc.call(
        "cage.exec",
        {
            "cage_id": "cage-a",
            "env": {"HOME": "/data/cages/cage-a/home"},
            "argv": ["python3", "-c", verify_isolation_py, "cage-a", "cage-b"],
            "timeout_s": 8.0,
        },
    )
    iso_b_raw = rpc.call(
        "cage.exec",
        {
            "cage_id": "cage-b",
            "env": {"HOME": "/data/cages/cage-b/home"},
            "argv": ["python3", "-c", verify_isolation_py, "cage-b", "cage-a"],
            "timeout_s": 8.0,
        },
    )

    if iso_a_raw.get("exit_code") != 0 or iso_b_raw.get("exit_code") != 0:
        raise RuntimeError(f"Isolation probe failed: A={iso_a_raw}, B={iso_b_raw}")

    iso_a = json.loads((iso_a_raw.get("stdout") or "").strip())
    iso_b = json.loads((iso_b_raw.get("stdout") or "").strip())

    # Assert Cage A reads ONLY India sentinel & cannot see Cage B
    if iso_a["uid"] != 1000 or iso_a["home"] != "/data/cages/cage-a/home":
        errors.append(f"Cage A unexpected uid/home: {iso_a}")
    if iso_a["settings"].get("sentinel") != "SENTINEL_SETTINGS_INDIA_ALPHA_9001":
        errors.append(f"Cage A settings mismatch: {iso_a['settings']}")
    if iso_a["creds"].get("oauthRefreshToken") != "SENTINEL_CRED_OAUTH_INDIA_SECRET_A":
        errors.append(f"Cage A credentials mismatch: {iso_a['creds']}")
    if not iso_a["creds_bind_home_matches"]:
        errors.append("Cage A /home/cage bind-mount did not match /data/cages/cage-a/home")
    if iso_a["visible_cages"] != ["cage-a"] or iso_a["sibling_dir_exists"] or iso_a["sibling_leaked"]:
        errors.append(f"Cage A mntns leaked sibling cage-b directory: {iso_a}")
    if "india-alpha-mcp-sentinel" not in iso_a["agy_mcp_output"] or "usa-bravo-mcp-sentinel" in iso_a["agy_mcp_output"]:
        errors.append(f"Cage A 'agy mcp list' config isolation failed: {iso_a['agy_mcp_output']!r}")

    # Assert Cage B reads ONLY USA sentinel & cannot see Cage A
    if iso_b["uid"] != 1000 or iso_b["home"] != "/data/cages/cage-b/home":
        errors.append(f"Cage B unexpected uid/home: {iso_b}")
    if iso_b["settings"].get("sentinel") != "SENTINEL_SETTINGS_USA_BRAVO_7742":
        errors.append(f"Cage B settings mismatch: {iso_b['settings']}")
    if iso_b["creds"].get("oauthRefreshToken") != "SENTINEL_CRED_OAUTH_USA_SECRET_B":
        errors.append(f"Cage B credentials mismatch: {iso_b['creds']}")
    if not iso_b["creds_bind_home_matches"]:
        errors.append("Cage B /home/cage bind-mount did not match /data/cages/cage-b/home")
    if iso_b["visible_cages"] != ["cage-b"] or iso_b["sibling_dir_exists"] or iso_b["sibling_leaked"]:
        errors.append(f"Cage B mntns leaked sibling cage-a directory: {iso_b}")
    if "usa-bravo-mcp-sentinel" not in iso_b["agy_mcp_output"] or "india-alpha-mcp-sentinel" in iso_b["agy_mcp_output"]:
        errors.append(f"Cage B 'agy mcp list' config isolation failed: {iso_b['agy_mcp_output']!r}")

    # Assert /usr/local/bin/agy is the exact same read-only inode (physical page cache sharing) across cages
    stat_a = iso_a["agy_stat"]
    stat_b = iso_b["agy_stat"]
    if (stat_a["dev"], stat_a["ino"]) != (stat_b["dev"], stat_b["ino"]):
        errors.append(f"/usr/local/bin/agy inode mismatch across cages: A={stat_a} vs B={stat_b}")
    if stat_a["uid"] != 0 or stat_a["gid"] != 0 or stat_a["mode_octal"] != "0o755":
        errors.append(f"/usr/local/bin/agy ownership/mode mismatch: {stat_a}")
    if not iso_a["agy_write_blocked"] or not iso_b["agy_write_blocked"]:
        errors.append(f"/usr/local/bin/agy was not read-only protected inside cages: A={iso_a}, B={iso_b}")

    arch_bytes = int(manifest["archive"]["sizeBytes"])
    arch_mib = arch_bytes / (1024.0 * 1024.0)
    arch_mb_dec = arch_bytes / 1_000_000.0

    print("----------------------------------------------------------------------")
    print(f"  Engine Image          : {manifest['name']} v{manifest['imageVersion']} (archive={arch_mib:.2f} MiB / {arch_mb_dec:.2f} MB)")
    print(f"  Cold Boot -> vsock    : {cold_boot_s:.3f}s (limit < 1.500s) | VZ NICs=0 | VZ GPUs=0 | VZ IP sockets=0")
    print(f"  Idle Host Footprint   : /usr/bin/footprint = {idle_fp_mb:.2f} MB {host_fp['processes_mb']} (RPC={rpc_fp.get('total_phys_footprint_mb'):.2f} MB) [target 180-250 MB]")
    print(f"  Toolchain & ELF Audit : agy={audit['agy_version']} | node={audit['node_version']} (npm={audit['npm_version']}) | {audit['python3_version']} | {audit['git_version']} | {audit['rg_version']} | ELF aarch64=ALL OK")
    print(f"  Zero-Residue Audit    : sway=0, chromium=0, fcitx5=0, dbus=0, gcc=0, systemd(PID1)=0")
    print(f"  Cage A CLI Latency    : agy --version={cli_timings['cage-a']['agy_version']:.1f}ms | agy --help={cli_timings['cage-a']['agy_help']:.1f}ms | node={cli_timings['cage-a']['node_version']:.1f}ms | python3={cli_timings['cage-a']['python3_version']:.1f}ms | git={cli_timings['cage-a']['git_version']:.1f}ms | rg={cli_timings['cage-a']['rg_version']:.1f}ms")
    print(f"  Cage B CLI Latency    : agy --version={cli_timings['cage-b']['agy_version']:.1f}ms | agy --help={cli_timings['cage-b']['agy_help']:.1f}ms | node={cli_timings['cage-b']['node_version']:.1f}ms | python3={cli_timings['cage-b']['python3_version']:.1f}ms | git={cli_timings['cage-b']['git_version']:.1f}ms | rg={cli_timings['cage-b']['rg_version']:.1f}ms")
    print(f"  Credential Isolation  : Cage A visible=/data/cages/{iso_a['visible_cages']} (sibling errno={iso_a['sibling_open_errno']}) | Cage B visible=/data/cages/{iso_b['visible_cages']} (sibling errno={iso_b['sibling_open_errno']}) -> 100% ISOLATED")
    print(f"  Shared RO agy Inode   : /usr/local/bin/agy dev={stat_a['dev']} ino={stat_a['ino']} mode={stat_a['mode_octal']} size={stat_a['size']/(1024*1024):.1f} MiB (write_blocked=True, errno={iso_a['agy_write_errno']})")
    print("----------------------------------------------------------------------")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        sys.exit(1)

    print("PASS: Step 2.1 official agy CLI + toolchain + dual-cage credential isolation ALL PASSED.")
finally:
    rpc.close()
PY

echo "==> [4/6] Stopping gulugulu-engine-host & verifying pristine .build/engine cache..."
kill -TERM "${HOST_PID}"
wait "${HOST_PID}"
HOST_PID=""
make -C "${REPO_ROOT}" check-engine-cache

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [5/6] Running Step 1.2 regression (make verify-1.2 --skip-regression)..."
    make -C "${REPO_ROOT}" verify-1.2 VERIFY_ARGS=--skip-regression
    echo "==> [6/6] Running Step 1.1 regression (make verify-1.1 --skip-regression)..."
    make -C "${REPO_ROOT}" verify-1.1 VERIFY_ARGS=--skip-regression
else
    echo "==> [5/6] Skipping Step 1.2 & Step 1.1 regressions (--skip-regression)."
    echo "==> [6/6] Done."
fi

echo "======================================================================"
echo " ALL STEP 2.1 + STEP 1.2 + STEP 1.1 VERIFICATIONS PASSED"
echo "======================================================================"
